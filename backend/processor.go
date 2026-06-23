package main

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

type ProcessOptions struct {
	Format  string  `json:"format"`
	Quality int     `json:"quality"`
	Scale   float64 `json:"scale"`
	Width   int     `json:"width"`
	Height  int     `json:"height"`
	MaxSize int64   `json:"max_size"`
}

type CutoutOptions struct {
	Background string `json:"background"`
	Model      string `json:"model"`
}

type AspectOptions struct {
	RatioWidth   float64 `json:"ratio_width"`
	RatioHeight  float64 `json:"ratio_height"`
	OutputWidth  int     `json:"output_width"`
	OutputHeight int     `json:"output_height"`
	Background   string  `json:"background"`
	Format       string  `json:"format"`
	Quality      int     `json:"quality"`
}

func processImage(srcPath string, opts ProcessOptions) (string, error) {
	fmt.Printf("Processing image: %s -> %s\n", srcPath, opts.Format)

	outID := filepath.Base(srcPath)
	ext := filepath.Ext(outID)
	outID = outID[:len(outID)-len(ext)]
	format := strings.ToLower(opts.Format)
	outFilename := fmt.Sprintf("%s_proc.%s", outID, format)
	outPath := filepath.Join(filepath.Dir(srcPath), outFilename)

	// Context with longer timeout for large files (3 minutes)
	ctx, cancel := context.WithTimeout(context.Background(), 180*time.Second)
	defer cancel()

	workPath := srcPath
	if opts.Scale > 0 && opts.Scale < 1.0 {
		tempScale := srcPath + ".scaled.png"
		err := exec.CommandContext(ctx, "vips", "resize", srcPath, tempScale, fmt.Sprintf("%f", opts.Scale)).Run()
		if err == nil {
			workPath = tempScale
			defer os.Remove(tempScale)
		}
	}

	// Specialized path for PNG (Lossy Quantization + Lossless Optimization)
	if format == "png" {
		err := processPNG(ctx, workPath, outPath, opts.Quality)
		return outPath, err
	}

	// Perceptual Search Loop for JPG, WebP, AVIF
	targetSSIM := 0.992 // Slightly relaxed for better compression
	low := 20
	high := 95
	if opts.Quality > 0 && opts.Quality < 100 {
		high = opts.Quality
	}
	
	bestPath := ""
	currentBestQ := high

	for i := 0; i < 4; i++ {
		q := (low + high) / 2
		tempOut := fmt.Sprintf("%s.q%d.tmp", outPath, q)
		
		err := compressWithQuality(ctx, workPath, tempOut, format, q)
		if err != nil {
			fmt.Printf("Compression failed Q=%d: %v\n", q, err)
			break
		}

		ssim, err := calculateSSIM(ctx, workPath, tempOut)
		if err != nil {
			fmt.Printf("SSIM failed: %v\n", err)
			if bestPath == "" { bestPath = tempOut } else { os.Remove(tempOut) }
			break
		}

		fmt.Printf("Iter %d: Q=%d, SSIM=%.4f\n", i, q, ssim)

		if ssim >= targetSSIM {
			if bestPath != "" && bestPath != tempOut { os.Remove(bestPath) }
			bestPath = tempOut
			currentBestQ = q
			high = q - 1
		} else {
			os.Remove(tempOut)
			low = q + 1
		}
		
		if low > high { break }
	}

	if bestPath == "" {
		err := compressWithQuality(ctx, workPath, outPath, format, 80)
		return outPath, err
	}

	err := os.Rename(bestPath, outPath)
	fmt.Printf("Final result: Q=%d, Path=%s\n", currentBestQ, outPath)
	return outPath, err
}

func processPNG(ctx context.Context, input, output string, quality int) error {
	// TinyPNG strategy: pngquant (lossy) -> oxipng (lossless)
	tempQuant := output + ".quant.png"
	
	// 1. Pngquant
	// quality range: e.g. 65-80
	qRange := "60-90"
	if quality > 0 {
		qRange = fmt.Sprintf("%d-%d", quality-10, quality+10)
		if quality < 20 { qRange = "10-30" }
	}
	
	err := exec.CommandContext(ctx, "pngquant", "--quality", qRange, "--speed", "4", "--output", tempQuant, input).Run()
	if err != nil {
		fmt.Printf("pngquant failed or skipped: %v\n", err)
		// Fallback to lossless only
		err = copyFile(input, output)
		if err != nil {
			return err
		}
	} else {
		defer os.Remove(tempQuant)
		err = copyFile(tempQuant, output)
		if err != nil {
			return err
		}
	}

	// 2. Oxipng (Lossless cleanup)
	if err := exec.CommandContext(ctx, "oxipng", "-o", "1", "--strip", "all", output).Run(); err != nil {
		fmt.Printf("oxipng failed or skipped: %v\n", err)
	}

	return nil
}

func compressWithQuality(ctx context.Context, input, output, format string, quality int) error {
	var cmd *exec.Cmd
	switch format {
	case "jpg", "jpeg":
		// FFmpeg -q:v range is 1-31 (lower is better). Map 100-0 to 1-31.
		// q = 1 + (100-quality) * 30 / 100
		q := 1 + (100-quality)*30/100
		cmd = exec.CommandContext(ctx, "ffmpeg", "-y", "-i", input, "-q:v", strconv.Itoa(q), "-pix_fmt", "yuv420p", output)
	case "webp":
		cmd = exec.CommandContext(ctx, "ffmpeg", "-y", "-i", input, "-compression_level", "6", "-q:v", strconv.Itoa(quality), output)
	case "avif":
		// Using libavif via ffmpeg if available, or fallback to avifenc
		cmd = exec.CommandContext(ctx, "avifenc", "-q", strconv.Itoa(quality), "--jobs", "all", input, output)
	default:
		cmd = exec.CommandContext(ctx, "ffmpeg", "-y", "-i", input, output)
	}
	
	out, err := cmd.CombinedOutput()
	if err != nil {
		return fmt.Errorf("command failed: %v, output: %s", err, string(out))
	}
	return nil
}

var ssimRegex = regexp.MustCompile(`All:(\d+\.\d+)`)

func calculateSSIM(ctx context.Context, ref, test string) (float64, error) {
	cmd := exec.CommandContext(ctx, "ffmpeg", "-i", test, "-i", ref, "-filter_complex", "ssim", "-f", "null", "-")
	out, err := cmd.CombinedOutput()
	if err != nil {
		return 0, fmt.Errorf("ffmpeg failed: %v", err)
	}
	
	matches := ssimRegex.FindStringSubmatch(string(out))
	if len(matches) > 1 {
		return strconv.ParseFloat(matches[1], 64)
	}
	
	return 0, fmt.Errorf("no SSIM found")
}

func copyFile(src, dst string) error {
	input, err := os.ReadFile(src)
	if err != nil { return err }
	return os.WriteFile(dst, input, 0644)
}

func removeBackground(srcPath string, opts CutoutOptions) (string, error) {
	background := strings.ToLower(opts.Background)
	if background != "white" {
		background = "transparent"
	}

	model := normalizeCutoutModel(opts.Model)
	outID := filepath.Base(srcPath)
	ext := filepath.Ext(outID)
	outID = outID[:len(outID)-len(ext)]
	outPath := filepath.Join(filepath.Dir(srcPath), fmt.Sprintf("%s_cutout_%s.png", outID, background))

	workPath, cleanup, err := prepareCutoutInput(context.Background(), srcPath)
	if cleanup != nil {
		defer cleanup()
	}
	if err != nil {
		return "", err
	}

	opts.Background = background
	opts.Model = model

	// Run via daemon with timeout
	type result struct {
		err error
	}
	done := make(chan result, 1)
	go func() {
		err := Daemon.Cutout(workPath, outPath, opts)
		done <- result{err}
	}()
	select {
	case r := <-done:
		if r.err != nil {
			return "", fmt.Errorf("cutout failed: %w", r.err)
		}
	case <-time.After(10 * time.Minute):
		return "", fmt.Errorf("cutout timed out after 10 minutes")
	}

	return outPath, nil
}

func normalizeCutoutModel(model string) string {
	switch strings.ToLower(strings.TrimSpace(model)) {
	case "birefnet-general", "birefnet-general-lite", "birefnet-portrait", "isnet-general-use":
		return strings.ToLower(strings.TrimSpace(model))
	case "portrait":
		return "birefnet-portrait"
	case "fast":
		return "isnet-general-use"
	case "balanced":
		return "birefnet-general-lite"
	default:
		return "isnet-general-use" // safer default for memory-constrained servers
	}
}

func prepareCutoutInput(ctx context.Context, srcPath string) (string, func(), error) {
	ext := strings.ToLower(filepath.Ext(srcPath))
	switch ext {
	case ".jpg", ".jpeg", ".png", ".webp", ".bmp", ".tif", ".tiff":
		return srcPath, nil, nil
	}

	outPath := srcPath + ".cutout-input.png"
	cleanup := func() { _ = os.Remove(outPath) }

	if err := exec.CommandContext(ctx, "vips", "copy", srcPath, outPath).Run(); err == nil {
		return outPath, cleanup, nil
	}

	cmd := exec.CommandContext(ctx, "ffmpeg", "-y", "-i", srcPath, "-frames:v", "1", outPath)
	if out, err := cmd.CombinedOutput(); err != nil {
		cleanup()
		return "", nil, fmt.Errorf("failed to normalize image for cutout: %v, output: %s", err, string(out))
	}

	return outPath, cleanup, nil
}

func padImageAspect(srcPath string, opts AspectOptions) (string, error) {
	format := normalizeOutputFormat(opts.Format)
	if opts.Quality <= 0 {
		opts.Quality = 95
	}
	if opts.Background == "" {
		opts.Background = "#ffffff"
	}
	if opts.RatioWidth <= 0 && opts.OutputWidth > 0 {
		opts.RatioWidth = float64(opts.OutputWidth)
	}
	if opts.RatioHeight <= 0 && opts.OutputHeight > 0 {
		opts.RatioHeight = float64(opts.OutputHeight)
	}
	if opts.RatioWidth <= 0 || opts.RatioHeight <= 0 {
		return "", fmt.Errorf("target ratio is required")
	}
	if opts.OutputWidth < 0 || opts.OutputHeight < 0 {
		return "", fmt.Errorf("output size cannot be negative")
	}
	if (opts.OutputWidth == 0) != (opts.OutputHeight == 0) {
		return "", fmt.Errorf("output width and height must be set together")
	}
	if opts.OutputWidth > 30000 || opts.OutputHeight > 30000 {
		return "", fmt.Errorf("output size is too large")
	}

	outID := filepath.Base(srcPath)
	ext := filepath.Ext(outID)
	outID = outID[:len(outID)-len(ext)]
	outPath := filepath.Join(filepath.Dir(srcPath), fmt.Sprintf("%s_aspect.%s", outID, format))

	opts.Format = format

	// Normalize HEIC/HEIF input for daemon compatibility
	workPath := srcPath
	switch strings.ToLower(ext) {
	case ".heic", ".heif":
		tempPath := srcPath + ".aspect-input.png"
		cleanup := func() { os.Remove(tempPath) }
		defer cleanup()
		if err := exec.CommandContext(context.Background(), "vips", "copy", srcPath, tempPath).Run(); err == nil {
			workPath = tempPath
		} else if out, err := exec.CommandContext(context.Background(), "ffmpeg", "-y", "-i", srcPath, "-frames:v", "1", tempPath).CombinedOutput(); err != nil {
			return "", fmt.Errorf("failed to normalize aspect input: %v, output: %s", err, string(out))
		} else {
			workPath = tempPath
		}
	}

	// Run via daemon with timeout
	type aspectResult struct {
		err error
	}
	done := make(chan aspectResult, 1)
	go func() {
		err := Daemon.Aspect(workPath, outPath, opts)
		done <- aspectResult{err}
	}()
	select {
	case r := <-done:
		if r.err != nil {
			return "", fmt.Errorf("aspect padding failed: %w", r.err)
		}
	case <-time.After(5 * time.Minute):
		return "", fmt.Errorf("aspect padding timed out after 5 minutes")
	}

	return outPath, nil
}

func normalizeOutputFormat(format string) string {
	switch strings.ToLower(strings.TrimPrefix(strings.TrimSpace(format), ".")) {
	case "jpeg":
		return "jpg"
	case "jpg", "png", "webp":
		return strings.ToLower(strings.TrimPrefix(strings.TrimSpace(format), "."))
	default:
		return "jpg"
	}
}

func contentTypeForImageFormat(format string) string {
	switch normalizeOutputFormat(format) {
	case "png":
		return "image/png"
	case "webp":
		return "image/webp"
	default:
		return "image/jpeg"
	}
}

