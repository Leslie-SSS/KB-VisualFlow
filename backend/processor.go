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
		if err != nil { return err }
	} else {
		defer os.Remove(tempQuant)
		err = copyFile(tempQuant, output)
		if err != nil { return err }
	}

	// 2. Oxipng (Lossless cleanup)
	return exec.CommandContext(ctx, "oxipng", "-o", "1", "--strip", "all", output).Run()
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
