package app

import (
	"context"
	"errors"
	"fmt"
	"os"
	"sync"
	"time"

	wailsRuntime "github.com/wailsapp/wails/v2/pkg/runtime"

	"rockoon/internal/recording"
	"rockoon/internal/win32"
)

// 游戏录制页（/recording）：录制本身在游戏里由 RockoonIO 完成，这里只读它写下的文件。

var (
	recExportMu      sync.Mutex
	recExportCancels = map[string]context.CancelFunc{}
)

type RecordingExportProgress struct {
	ID    string `json:"id"`
	Done  int64  `json:"done"`
	Total int64  `json:"total"`
}

type RecordingExportComplete struct {
	ID      string   `json:"id"`
	Success bool     `json:"success"`
	Files   []string `json:"files"`
	Skipped int      `json:"skipped"`
	Error   string   `json:"error,omitempty"`
}

// RecordingStorage is what the page needs to show the replay buffer's disk use.
type RecordingStorage struct {
	// BufferSize: replay.ring size for the given settings
	BufferSize int64 `json:"bufferSize"`
	// DiskFree: free bytes on the output folder's volume (-1 = unknown)
	DiskFree int64 `json:"diskFree"`
}

// RecordingList lists finished recordings (MP4) in the output folder, newest first.
func (a *App) RecordingList(outputDir string) ([]recording.RecordingFile, error) {
	return recording.ListRecordings(outputDir)
}

// RecordingRingInfo summarises the replay buffer in the output folder.
func (a *App) RecordingRingInfo(outputDir string) (recording.RingInfo, error) {
	return recording.ReadRingInfo(outputDir)
}

// RecordingStorageInfo computes the replay buffer size for the settings and the free space.
func (a *App) RecordingStorageInfo(outputDir string, videoKbps int, audio bool, minutes int) RecordingStorage {
	free, err := recording.DiskFree(outputDir)
	if err != nil {
		free = -1
	}
	return RecordingStorage{
		BufferSize: recording.FileSizeFor(videoKbps, audio, minutes),
		DiskFree:   free,
	}
}

// ClearRecordingRing deletes the replay buffer (the page refuses while the game runs).
func (a *App) ClearRecordingRing(outputDir string) error {
	return recording.ClearRing(outputDir)
}

// StartRecordingExport exports [startMs, endMs) of the replay buffer to MP4 in
// the output folder. Progress: recording-export:progress; result: recording-export:complete.
func (a *App) StartRecordingExport(outputDir string, startMs, endMs int64) (string, error) {
	if _, err := os.Stat(recording.RingDir(outputDir)); err != nil {
		return "", errors.New("还没有回放缓冲：先在游戏里用自动回放模式录一段")
	}
	id := fmt.Sprintf("rec-export-%d", time.Now().UnixNano())
	ctx, cancel := context.WithCancel(context.Background())
	recExportMu.Lock()
	recExportCancels[id] = cancel
	recExportMu.Unlock()

	go func() {
		defer func() {
			recExportMu.Lock()
			delete(recExportCancels, id)
			recExportMu.Unlock()
			cancel()
		}()
		last := time.Time{}
		res, err := recording.Export(ctx, outputDir, startMs, endMs, func(done, total int64) {
			if a.ctx == nil || (time.Since(last) < 100*time.Millisecond && done < total) {
				return
			}
			last = time.Now()
			wailsRuntime.EventsEmit(a.ctx, "recording-export:progress", RecordingExportProgress{ID: id, Done: done, Total: total})
		})
		out := RecordingExportComplete{ID: id, Success: err == nil, Files: res.Files, Skipped: res.Skipped}
		if err != nil {
			if errors.Is(err, context.Canceled) {
				out.Error = "已取消"
			} else {
				out.Error = err.Error()
			}
		}
		if a.ctx != nil {
			wailsRuntime.EventsEmit(a.ctx, "recording-export:complete", out)
		}
	}()
	return id, nil
}

func (a *App) CancelRecordingExport(id string) {
	recExportMu.Lock()
	defer recExportMu.Unlock()
	if cancel, ok := recExportCancels[id]; ok {
		cancel()
	}
}

// RecordingMicDevices lists the recording devices (system default first).
func (a *App) RecordingMicDevices() ([]win32.AudioDevice, error) {
	return win32.ListCaptureDevices()
}

// RecordingMicTestStart opens the device ("" = default) and starts the level meter.
func (a *App) RecordingMicTestStart(id string) error { return win32.StartMicMeter(id) }

// RecordingMicLevel returns the meter's peak (0..1); the meter stops by itself 5 s after the last call.
func (a *App) RecordingMicLevel() (float64, error) { return win32.MicLevel() }

func (a *App) RecordingMicTestStop() { win32.StopMicMeter() }
