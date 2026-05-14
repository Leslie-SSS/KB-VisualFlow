# KB VisualFlow 2.0 - Studio Grade Image Processing Engine

![KB VisualFlow Home](./home.png)

KB VisualFlow is a professional-grade online image processing tool designed for high-resolution photography and creative workflows. It leverages "Dimensional Reduction" optimization strategies via structural similarity (SSIM) algorithms to achieve extreme file size compression while maintaining visually lossless quality.

## ✨ Core Features

- **Perceptual Compression**: Iterative search logic based on SSIM (Structural Similarity) that automatically finds the threshold for "indistinguishable" quality.
- **Dual-Engine PNG Optimization**: Integrates `pngquant` for quantization and `oxipng` for lossless optimization, achieving compression results comparable to TinyPNG.
- **Studio-Grade Puzzle Tool**: Quick grid creation with interactive drag-and-drop reordering, adjustable spacing, and rounded corners.
- **Multi-Format Support**: Native support for JPG, PNG, WebP, AVIF, and high-res HEIC formats.
- **High-Performance Architecture**: Go-based backend scheduling low-level C/C++ toolchains (MozJPEG, FFmpeg, Libvips) for maximum execution speed.
- **Large File Mastery**: Optimized for 30MB+ high-definition photography with extended 3-minute processing windows.
- **Modern Studio UI**: Responsive design built with React + Tailwind CSS, featuring real-time size estimation and concurrent processing limits.

## 🛠 Tech Stack

- **Frontend**: React 18, Vite, Tailwind CSS, Framer Motion, Axios
- **Backend**: Go 1.22+ (Echo Framework), SQLite (Local Metadata)
- **Engine Tools**: FFmpeg (SSIM), MozJPEG, Pngquant, Oxipng, Libvips

## 🚀 Deployment

### Prerequisites
- Docker & Docker Compose
- Nginx (for SSL and large file upload configurations)

### Local Development
1. Clone the repository
2. Install frontend dependencies: `cd frontend && npm install`
3. Run dev server: `npm run dev`
4. Start backend: `cd backend && go run main.go`

### Production Build
We provide a comprehensive deployment template in `deploy_prod_build.sh.example`.
1. Configure your server and registry details in the script.
2. Run the script to automate the build, sync, and container restart.

## 📐 Architecture Overview

1. **Upload**: User uploads high-res assets to `/api/upload`.
2. **Process**: Backend dispatches tasks to the specialized `processor.go` engine.
3. **Iterative Search**: 
   - Backend tests multiple quality levels.
   - Calculates SSIM via FFmpeg for each iteration.
   - Stops at the optimal `0.992` target (Indistinguishable from original).
4. **Final Delivery**: Returns optimized file stream with real-time savings feedback.

## 📄 License

MIT License - feel free to use for personal or commercial projects.

---
*Built for the high-speed web.*
