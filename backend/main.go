package main

import (
	"context"
	"database/sql"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/google/uuid"
	"github.com/labstack/echo/v4"
	"github.com/labstack/echo/v4/middleware"
	_ "modernc.org/sqlite"
)

type ImageRecord struct {
	ID           string    `json:"id"`
	OriginalName string    `json:"original_name"`
	Path         string    `json:"path"`
	Size         int64     `json:"size"`
	Expiry       time.Time `json:"expiry"`
}

var db *sql.DB
var Daemon *DaemonManager

func initDB() {
	var err error
	os.MkdirAll("data", 0755)
	db, err = sql.Open("sqlite", "data/kbimage.db")
	if err != nil {
		log.Fatal(err)
	}

	_, err = db.Exec(`
		CREATE TABLE IF NOT EXISTS images (
			id TEXT PRIMARY KEY,
			original_name TEXT,
			path TEXT,
			size INTEGER,
			expiry DATETIME
		)
	`)
	if err != nil {
		log.Printf("Warning: error creating schema (might already exist): %v", err)
	}
	fmt.Println("Database initialized at data/kbimage.db")
}

func main() {
	initDB()
	os.MkdirAll("uploads", 0777)

	// Start processing daemon
	Daemon = NewDaemonManager()
	if err := Daemon.Start(); err != nil {
		log.Fatalf("Failed to start processing daemon: %v", err)
	}
	defer Daemon.Shutdown()

	// Daemon health monitor (runs in background)
	monitorCtx, monitorCancel := context.WithCancel(context.Background())
	defer monitorCancel()
	go Daemon.Monitor(monitorCtx)

	e := echo.New()
	e.Use(middleware.Logger())
	e.Use(middleware.Recover())
	e.Use(middleware.CORS())

	// Static files
	e.Static("/", "dist")
	e.Static("/uploads", "uploads")

	// API Routes
	e.POST("/api/upload", handleUpload)
	e.POST("/api/convert", handleConvert)
	e.POST("/api/compress", handleCompress)
	e.POST("/api/cutout", handleCutout)
	e.POST("/api/aspect", handleAspect)
	e.POST("/api/thumbnail", handleThumbnail)
	e.GET("/api/images/:id", handleGetImage)

	// Background task for cleanup
	go func() {
		for {
			time.Sleep(1 * time.Hour)
			cleanupExpiredImages()
		}
	}()

	// Graceful shutdown
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	go func() {
		if err := e.Start(":8080"); err != nil && err != http.ErrServerClosed {
			e.Logger.Fatal(err)
		}
	}()

	<-ctx.Done()
	log.Println("Shutting down server...")
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := e.Shutdown(shutdownCtx); err != nil {
		e.Logger.Fatal(err)
	}
}

func handleThumbnail(c echo.Context) error {
	file, err := c.FormFile("file")
	if err != nil {
		return c.JSON(http.StatusBadRequest, "No file uploaded")
	}

	src, err := file.Open()
	if err != nil {
		return c.JSON(http.StatusInternalServerError, "Failed to open file")
	}
	defer src.Close()

	tempID := uuid.New().String()
	tempIn := filepath.Join("uploads", tempID+filepath.Ext(file.Filename))
	tempOut := filepath.Join("uploads", tempID+"_thumb.jpg")

	dst, err := os.Create(tempIn)
	if err != nil {
		return c.JSON(http.StatusInternalServerError, "Failed to create temp file")
	}
	io.Copy(dst, src)
	dst.Close()
	defer os.Remove(tempIn)
	defer os.Remove(tempOut)

	// Generate thumbnail using ffmpeg
	cmd := exec.Command("ffmpeg", "-y", "-i", tempIn, "-vf", "scale=200:-1", "-frames:v", "1", "-q:v", "5", tempOut)
	if err := cmd.Run(); err != nil {
		log.Printf("Thumbnail generation failed: %v", err)
		return c.JSON(http.StatusInternalServerError, "Thumbnail generation failed")
	}

	return c.File(tempOut)
}

func handleUpload(c echo.Context) error {
	file, err := c.FormFile("file")
	if err != nil {
		return c.JSON(http.StatusBadRequest, map[string]interface{}{"success": false, "message": "No file uploaded"})
	}

	expiryStr := c.FormValue("expiry")
	var expiry sql.NullTime
	if expiryStr != "" && expiryStr != "permanent" {
		duration, err := time.ParseDuration(expiryStr)
		if err == nil {
			expiry = sql.NullTime{Time: time.Now().Add(duration), Valid: true}
		}
	}

	src, err := file.Open()
	if err != nil {
		log.Printf("Upload error: failed to open source file: %v", err)
		return c.JSON(http.StatusInternalServerError, map[string]interface{}{"success": false, "message": "Failed to open source file"})
	}
	defer src.Close()

	id := uuid.New().String()
	ext := filepath.Ext(file.Filename)
	filename := id + ext
	path := filepath.Join("uploads", filename)

	dst, err := os.Create(path)
	if err != nil {
		log.Printf("Upload error: failed to create destination file %s: %v", path, err)
		return c.JSON(http.StatusInternalServerError, map[string]interface{}{"success": false, "message": "Failed to create destination file"})
	}
	defer dst.Close()

	if _, err = io.Copy(dst, src); err != nil {
		log.Printf("Upload error: failed to copy file to %s: %v", path, err)
		return c.JSON(http.StatusInternalServerError, map[string]interface{}{"success": false, "message": "Failed to save file"})
	}

	_, err = db.Exec("INSERT INTO images (id, original_name, path, size, expiry) VALUES (?, ?, ?, ?, ?)",
		id, file.Filename, path, file.Size, expiry)
	if err != nil {
		log.Printf("Upload error: database insertion failed for %s: %v", id, err)
		return c.JSON(http.StatusInternalServerError, map[string]interface{}{"success": false, "message": "Database error"})
	}

	return c.JSON(http.StatusOK, map[string]interface{}{
		"success": true,
		"data": map[string]interface{}{
			"id":  id,
			"url": fmt.Sprintf("/uploads/%s", filename),
		},
	})
}

func handleConvert(c echo.Context) error {
	file, err := c.FormFile("file")
	if err != nil {
		return c.JSON(http.StatusBadRequest, "No file uploaded")
	}

	format := c.FormValue("format")
	if format == "" {
		format = "jpg"
	}

	src, err := file.Open()
	if err != nil {
		return c.JSON(http.StatusInternalServerError, "Failed to open uploaded file")
	}
	defer src.Close()

	tempID := uuid.New().String()
	tempPath := filepath.Join("uploads", tempID+filepath.Ext(file.Filename))
	
	tmp, err := os.Create(tempPath)
	if err != nil {
		return c.JSON(http.StatusInternalServerError, "Failed to create temp file")
	}
	if _, err = io.Copy(tmp, src); err != nil {
		tmp.Close()
		os.Remove(tempPath)
		return c.JSON(http.StatusInternalServerError, "Failed to write temp file")
	}
	tmp.Close()

	defer os.Remove(tempPath)

	outPath, err := processImage(tempPath, ProcessOptions{
		Format: format,
	})
	if err != nil {
		log.Printf("Conversion error for %s to %s: %v", file.Filename, format, err)
		return c.JSON(http.StatusInternalServerError, fmt.Sprintf("Processing failed: %v", err))
	}
	defer os.Remove(outPath)

	return c.File(outPath)
}

func handleCompress(c echo.Context) error {
	file, err := c.FormFile("file")
	if err != nil {
		return c.JSON(http.StatusBadRequest, "No file uploaded")
	}

	quality, _ := strconv.Atoi(c.FormValue("quality"))
	scale, _ := strconv.ParseFloat(c.FormValue("scale"), 64)
	maxSize, _ := strconv.ParseInt(c.FormValue("max_size"), 10, 64)

	src, err := file.Open()
	if err != nil {
		return c.JSON(http.StatusInternalServerError, "Failed to open uploaded file")
	}
	defer src.Close()

	tempID := uuid.New().String()
	tempPath := filepath.Join("uploads", tempID+filepath.Ext(file.Filename))
	
	tmp, err := os.Create(tempPath)
	if err != nil {
		return c.JSON(http.StatusInternalServerError, "Failed to create temp file")
	}
	if _, err = io.Copy(tmp, src); err != nil {
		tmp.Close()
		os.Remove(tempPath)
		return c.JSON(http.StatusInternalServerError, "Failed to write temp file")
	}
	tmp.Close()

	defer os.Remove(tempPath)

	ext := strings.TrimPrefix(filepath.Ext(file.Filename), ".")
	if ext == "" {
		ext = "jpg"
	}

	outPath, err := processImage(tempPath, ProcessOptions{
		Format:  ext,
		Quality: quality,
		Scale:   scale,
		MaxSize: maxSize,
	})
	if err != nil {
		log.Printf("Compression error for %s: %v", file.Filename, err)
		return c.JSON(http.StatusInternalServerError, fmt.Sprintf("Processing failed: %v", err))
	}
	defer os.Remove(outPath)

	return c.File(outPath)
}

func handleCutout(c echo.Context) error {
	file, err := c.FormFile("file")
	if err != nil {
		return c.JSON(http.StatusBadRequest, "No file uploaded")
	}

	background := c.FormValue("background")
	model := c.FormValue("model")

	src, err := file.Open()
	if err != nil {
		return c.JSON(http.StatusInternalServerError, "Failed to open uploaded file")
	}
	defer src.Close()

	tempID := uuid.New().String()
	tempPath := filepath.Join("uploads", tempID+filepath.Ext(file.Filename))

	tmp, err := os.Create(tempPath)
	if err != nil {
		return c.JSON(http.StatusInternalServerError, "Failed to create temp file")
	}
	if _, err = io.Copy(tmp, src); err != nil {
		tmp.Close()
		os.Remove(tempPath)
		return c.JSON(http.StatusInternalServerError, "Failed to write temp file")
	}
	tmp.Close()

	defer os.Remove(tempPath)

	outPath, err := removeBackground(tempPath, CutoutOptions{
		Background: background,
		Model:      model,
	})
	if err != nil {
		log.Printf("Cutout error for %s: %v", file.Filename, err)
		return c.JSON(http.StatusInternalServerError, fmt.Sprintf("Processing failed: %v", err))
	}
	defer os.Remove(outPath)

	c.Response().Header().Set(echo.HeaderContentType, "image/png")
	return c.File(outPath)
}

func handleAspect(c echo.Context) error {
	file, err := c.FormFile("file")
	if err != nil {
		return c.JSON(http.StatusBadRequest, "No file uploaded")
	}

	ratioWidth, _ := strconv.ParseFloat(c.FormValue("ratio_width"), 64)
	ratioHeight, _ := strconv.ParseFloat(c.FormValue("ratio_height"), 64)
	outputWidth, _ := strconv.Atoi(c.FormValue("output_width"))
	outputHeight, _ := strconv.Atoi(c.FormValue("output_height"))
	quality, _ := strconv.Atoi(c.FormValue("quality"))
	format := c.FormValue("format")
	background := c.FormValue("background")

	src, err := file.Open()
	if err != nil {
		return c.JSON(http.StatusInternalServerError, "Failed to open uploaded file")
	}
	defer src.Close()

	tempID := uuid.New().String()
	tempPath := filepath.Join("uploads", tempID+filepath.Ext(file.Filename))

	tmp, err := os.Create(tempPath)
	if err != nil {
		return c.JSON(http.StatusInternalServerError, "Failed to create temp file")
	}
	if _, err = io.Copy(tmp, src); err != nil {
		tmp.Close()
		os.Remove(tempPath)
		return c.JSON(http.StatusInternalServerError, "Failed to write temp file")
	}
	tmp.Close()

	defer os.Remove(tempPath)

	outPath, err := padImageAspect(tempPath, AspectOptions{
		RatioWidth:   ratioWidth,
		RatioHeight:  ratioHeight,
		OutputWidth:  outputWidth,
		OutputHeight: outputHeight,
		Background:   background,
		Format:       format,
		Quality:      quality,
	})
	if err != nil {
		log.Printf("Aspect padding error for %s: %v", file.Filename, err)
		return c.JSON(http.StatusInternalServerError, fmt.Sprintf("Processing failed: %v", err))
	}
	defer os.Remove(outPath)

	c.Response().Header().Set(echo.HeaderContentType, contentTypeForImageFormat(format))
	return c.File(outPath)
}

func handleGetImage(c echo.Context) error {
	id := c.Param("id")
	var path string
	err := db.QueryRow("SELECT path FROM images WHERE id = ?", id).Scan(&path)
	if err != nil {
		return c.JSON(http.StatusNotFound, map[string]interface{}{"success": false, "message": "Image not found"})
	}
	return c.File(path)
}

func cleanupExpiredImages() {
	rows, err := db.Query("SELECT id, path FROM images WHERE expiry < ? AND expiry IS NOT NULL", time.Now())
	if err != nil {
		return
	}
	defer rows.Close()

	for rows.Next() {
		var id, path string
		if err := rows.Scan(&id, &path); err == nil {
			os.Remove(path)
			db.Exec("DELETE FROM images WHERE id = ?", id)
		}
	}
}
