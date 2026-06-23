package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"os"
	"os/exec"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/google/uuid"
)

// ---------------------------------------------------------------------------
// JSON protocol types
// ---------------------------------------------------------------------------

// DaemonRequest is sent from Go to the Python daemon (one JSON line).
type DaemonRequest struct {
	ID   string `json:"id"`
	Type string `json:"type"` // cutout | aspect | ping | shutdown

	// Cutout fields
	Input              string `json:"input,omitempty"`
	Output             string `json:"output,omitempty"`
	Background         string `json:"background,omitempty"`
	Model              string `json:"model,omitempty"`
	MaxMaskSide        int    `json:"max_mask_side,omitempty"`
	AlphaMatting       *bool  `json:"alpha_matting,omitempty"`
	ForegroundThreshold int   `json:"foreground_threshold,omitempty"`
	BackgroundThreshold int   `json:"background_threshold,omitempty"`
	ErodeSize          int    `json:"erode_size,omitempty"`

	// Aspect fields
	RatioWidth   float64 `json:"ratio_width,omitempty"`
	RatioHeight  float64 `json:"ratio_height,omitempty"`
	OutputWidth  int     `json:"output_width,omitempty"`
	OutputHeight int     `json:"output_height,omitempty"`
	Format       string  `json:"format,omitempty"`
	Quality      int     `json:"quality,omitempty"`
}

// DaemonResponse is received from the Python daemon (one JSON line).
type DaemonResponse struct {
	ID      string `json:"id"`
	Success bool   `json:"success"`
	Error   string `json:"error,omitempty"`
	Type    string `json:"type,omitempty"` // "pong" for ping responses
}

// ---------------------------------------------------------------------------
// DaemonManager
// ---------------------------------------------------------------------------

// DaemonManager manages the lifecycle of a persistent Python processing daemon.
// Communication happens via stdin/stdout JSON Lines.
// Only one request is processed at a time (mutex-guarded).
type DaemonManager struct {
	cmd    *exec.Cmd
	stdin  io.WriteCloser
	reader *bufio.Reader
	mu     sync.Mutex

	pythonPath string
	scriptPath string
	modelsDir  string

	stopped bool // set to true on Shutdown(), prevents auto-restart
}

// NewDaemonManager creates a manager with sensible defaults.
func NewDaemonManager() *DaemonManager {
	return &DaemonManager{}
}

// Start forks the Python daemon process, waits for the "ready" signal,
// and returns nil on success.
func (d *DaemonManager) Start() error {
	d.resolvePaths()

	cmd := exec.Command(d.pythonPath, d.scriptPath, "--models-dir", d.modelsDir)

	stdin, err := cmd.StdinPipe()
	if err != nil {
		return fmt.Errorf("daemon stdin pipe: %w", err)
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return fmt.Errorf("daemon stdout pipe: %w", err)
	}
	cmd.Stderr = os.Stderr // Python logs (model loading, etc.) go to our stderr

	cmd.Env = append(os.Environ(),
		"U2NET_HOME="+d.modelsDir,
		"OMP_NUM_THREADS=2",
	)

	if err := cmd.Start(); err != nil {
		return fmt.Errorf("daemon start: %w", err)
	}

	d.cmd = cmd
	d.stdin = stdin
	d.reader = bufio.NewReader(stdout)

	// Wait for "ready" signal with timeout
	ready := make(chan error, 1)
	go func() {
		for {
			line, err := d.reader.ReadString('\n')
			if err != nil {
				ready <- fmt.Errorf("reading ready signal: %w", err)
				return
			}
			line = strings.TrimSpace(line)
			if line == "" {
				continue
			}
			var msg DaemonResponse
			if err := json.Unmarshal([]byte(line), &msg); err != nil {
				continue
			}
			if msg.Type == "ready" {
				ready <- nil
				return
			}
		}
	}()

	select {
	case err := <-ready:
		if err != nil {
			d.cmd.Process.Kill()
			d.cmd.Wait()
			return fmt.Errorf("daemon not ready: %w", err)
		}
	case <-time.After(120 * time.Second):
		d.cmd.Process.Kill()
		d.cmd.Wait()
		return fmt.Errorf("daemon ready timeout after 120s")
	}

	log.Printf("[daemon] Started (pid %d)", d.cmd.Process.Pid)
	return nil
}

// resolvePaths sets the python/script/model paths using environment or defaults.
func (d *DaemonManager) resolvePaths() {
	d.pythonPath = os.Getenv("REMBG_PYTHON")
	if d.pythonPath == "" {
		d.pythonPath = "/opt/rembg-venv/bin/python"
		if _, err := os.Stat(d.pythonPath); err != nil {
			d.pythonPath = "python3"
		}
	}

	d.scriptPath = os.Getenv("DAEMON_SCRIPT")
	if d.scriptPath == "" {
		d.scriptPath = "/app/rembg_daemon.py"
		if _, err := os.Stat(d.scriptPath); err != nil {
			d.scriptPath = "rembg_daemon.py"
		}
	}

	d.modelsDir = os.Getenv("U2NET_HOME")
	if d.modelsDir == "" {
		d.modelsDir = "/app/models"
	}
}

// SendRequest sends a JSON request to the daemon and returns the response.
// Only one request can be in flight at a time (mutex-protected).
func (d *DaemonManager) SendRequest(req *DaemonRequest) (*DaemonResponse, error) {
	d.mu.Lock()
	defer d.mu.Unlock()

	if d.stdin == nil || d.reader == nil {
		return nil, fmt.Errorf("daemon not running")
	}

	// Serialize and send
	data, err := json.Marshal(req)
	if err != nil {
		return nil, fmt.Errorf("daemon marshal request: %w", err)
	}

	if _, err := fmt.Fprintln(d.stdin, string(data)); err != nil {
		// Process likely died – mark stopped
		return nil, fmt.Errorf("daemon write failed (process dead?): %w", err)
	}

	// Read response
	line, err := d.reader.ReadString('\n')
	if err != nil {
		return nil, fmt.Errorf("daemon read response: %w", err)
	}

	line = strings.TrimSpace(line)
	var resp DaemonResponse
	if err := json.Unmarshal([]byte(line), &resp); err != nil {
		return nil, fmt.Errorf("daemon parse response: %w, raw: %s", err, line)
	}

	if !resp.Success {
		return &resp, fmt.Errorf("daemon error: %s", resp.Error)
	}

	return &resp, nil
}

// Ping sends a health-check ping to the daemon.
func (d *DaemonManager) Ping() error {
	resp, err := d.SendRequest(&DaemonRequest{
		ID:   uuid.New().String(),
		Type: "ping",
	})
	if err != nil {
		return err
	}
	if resp.Type != "pong" {
		return fmt.Errorf("unexpected ping response type: %s", resp.Type)
	}
	return nil
}

// isDaemonCrashError returns true if the error indicates the daemon process died.
// These errors are recoverable — the monitor will restart the daemon.
func isDaemonCrashError(err error) bool {
	if err == nil {
		return false
	}
	msg := err.Error()
	return strings.Contains(msg, "EOF") ||
		strings.Contains(msg, "broken pipe") ||
		strings.Contains(msg, "daemon not running")
}

// Cutout sends a background-removal request to the daemon.
// If the daemon crashes, immediately restarts and retries once.
// P0.1: if the crashed request was for the HQ model, retry with Fast (isnet) after restart.
func (d *DaemonManager) Cutout(input, output string, opts CutoutOptions) error {
	alphaMatting := true
	req := &DaemonRequest{
		ID:                  uuid.New().String(),
		Type:                "cutout",
		Input:               input,
		Output:              output,
		Background:          opts.Background,
		Model:               opts.Model,
		AlphaMatting:        &alphaMatting,
		ForegroundThreshold: 240,
		BackgroundThreshold: 10,
		ErodeSize:           4,
	}

	isHQ := strings.Contains(strings.ToLower(opts.Model), "birefnet")

	_, err := d.SendRequest(req)
	if isDaemonCrashError(err) {
		log.Printf("[daemon] Cutout: daemon crashed, restarting immediately and retrying...")

		if isHQ {
			// P0.1: HQ crashed → retry with Fast model (isnet)
			log.Printf("[daemon] Cutout: HQ model crashed, retrying with Fast (isnet-general-use) after restart.")
		}

		d.Restart()

		if isHQ {
			req.Model = "isnet-general-use"
			req.ForegroundThreshold = 240
			req.BackgroundThreshold = 10
			req.ErodeSize = 4
		}

		_, err = d.SendRequest(req)
		if err == nil && isHQ {
			log.Printf("[daemon] Cutout: HQ→Fast fallback succeeded.")
		}
	}
	return err
}

// Aspect sends an aspect-ratio padding request to the daemon.
// If the daemon crashes, immediately restarts and retries once.
func (d *DaemonManager) Aspect(input, output string, opts AspectOptions) error {
	req := &DaemonRequest{
		ID:           uuid.New().String(),
		Type:         "aspect",
		Input:        input,
		Output:       output,
		RatioWidth:   opts.RatioWidth,
		RatioHeight:  opts.RatioHeight,
		OutputWidth:  opts.OutputWidth,
		OutputHeight: opts.OutputHeight,
		Background:   opts.Background,
		Format:       opts.Format,
		Quality:      opts.Quality,
	}

	_, err := d.SendRequest(req)
	if isDaemonCrashError(err) {
		log.Printf("[daemon] Aspect: daemon crashed, restarting immediately and retrying...")
		d.Restart()
		_, err = d.SendRequest(req)
	}
	return err
}

// Shutdown sends a graceful shutdown command to the daemon and waits for it to exit.
func (d *DaemonManager) Shutdown() {
	d.stopped = true

	d.mu.Lock()
	stdin := d.stdin
	cmd := d.cmd
	d.mu.Unlock()

	if stdin == nil || cmd == nil {
		return
	}

	req := DaemonRequest{ID: uuid.New().String(), Type: "shutdown"}
	data, _ := json.Marshal(req)
	fmt.Fprintln(stdin, string(data))

	// Wait for process exit (with timeout)
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()

	select {
	case <-done:
		log.Printf("[daemon] Shut down gracefully (pid %d)", cmd.Process.Pid)
	case <-time.After(5 * time.Second):
		log.Printf("[daemon] Shutdown timeout, killing pid %d", cmd.Process.Pid)
		cmd.Process.Kill()
		cmd.Wait()
	}

	d.stdin = nil
	d.reader = nil
	d.cmd = nil
}

// Restart kills the current daemon process and starts a new one.
func (d *DaemonManager) Restart() error {
	d.mu.Lock()
	defer d.mu.Unlock()

	if d.cmd != nil && d.cmd.Process != nil {
		log.Printf("[daemon] Restarting (pid %d)", d.cmd.Process.Pid)
		d.cmd.Process.Kill()
		d.cmd.Wait()
	}
	d.stdin = nil
	d.reader = nil
	d.cmd = nil
	return d.Start()
}

// Monitor runs a periodic health-check loop. If the daemon dies,
// it automatically restarts (unless Shutdown was called).
// Blocks until ctx is cancelled.
func (d *DaemonManager) Monitor(ctx context.Context) {
	ticker := time.NewTicker(30 * time.Second)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if d.stopped {
				return
			}
			if err := d.Ping(); err != nil {
				log.Printf("[daemon] Health check failed: %v", err)
				if d.stopped {
					return
				}
				log.Printf("[daemon] Attempting restart...")
				if err := d.Restart(); err != nil {
					log.Printf("[daemon] Restart failed: %v", err)
				} else {
					log.Printf("[daemon] Restarted successfully")
				}
			}
		}
	}
}

// IsRunning returns whether the daemon process is alive.
func (d *DaemonManager) IsRunning() bool {
	if d.cmd == nil || d.cmd.Process == nil {
		return false
	}
	return d.cmd.Process.Signal(syscall.Signal(0)) == nil
}
