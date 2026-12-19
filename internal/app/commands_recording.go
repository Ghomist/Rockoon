package app

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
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
	closePreviews() // 预览开着缓冲文件，Windows 上删不掉
	return recording.ClearRing(outputDir)
}

// ── 回放时间轴：预览与导出 ─────────────────────────────────
// 页面打开回放缓冲时拿一份「拼接时间轴」快照（各次游戏会话首尾相接）。每组参数相同的会话
// 拼成一个虚拟 MP4，由 127.0.0.1 上的小 HTTP 服务按 Range 提供给 <video>（地址带随机 token）；
// 导出也按同一份快照、同一套拼接规则写文件，所见即所得。只留最近两份快照，旧的关掉（释放缓冲文件句柄）。

type RecordingTimelineGroup struct {
	recording.SnapshotGroup
	URL string `json:"url"`
}

type RecordingTimeline struct {
	Token    string                      `json:"token"`
	TotalMs  int64                       `json:"totalMs"`
	WindowMs int64                       `json:"windowMs"`
	Sessions []recording.SnapshotSession `json:"sessions"`
	Groups   []RecordingTimelineGroup    `json:"groups"`
}

var snapshots struct {
	sync.Mutex
	base     string
	items    map[string]*recording.Snapshot
	previews map[string]*recording.Preview // "<token>-<group>"
	order    []string
}

func previewServer() (string, error) {
	if snapshots.base != "" {
		return snapshots.base, nil
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return "", fmt.Errorf("启动预览服务失败: %w", err)
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/preview/", func(w http.ResponseWriter, r *http.Request) {
		key := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/preview/"), ".mp4")
		snapshots.Lock()
		p := snapshots.previews[key]
		snapshots.Unlock()
		if p == nil {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "video/mp4")
		w.Header().Set("Cache-Control", "no-store")
		http.ServeContent(w, r, "", time.Time{}, io.NewSectionReader(p, 0, p.Size()))
	})
	go func() { _ = http.Serve(ln, mux) }()
	snapshots.base = "http://" + ln.Addr().String()
	return snapshots.base, nil
}

func dropSnapshot(token string) {
	if s := snapshots.items[token]; s != nil {
		s.Close()
	}
	delete(snapshots.items, token)
	for key := range snapshots.previews {
		if strings.HasPrefix(key, token+"-") {
			delete(snapshots.previews, key)
		}
	}
}

func closePreviews() {
	snapshots.Lock()
	defer snapshots.Unlock()
	for _, t := range snapshots.order {
		dropSnapshot(t)
	}
	snapshots.order = nil
}

// RecordingTimeline snapshots the replay buffer as a stitched timeline with
// one playable URL per group. Exists=false (empty token) when there is no buffer.
func (a *App) RecordingTimeline(outputDir string) (RecordingTimeline, error) {
	out := RecordingTimeline{Sessions: []recording.SnapshotSession{}, Groups: []RecordingTimelineGroup{}}
	snap, err := recording.OpenSnapshot(outputDir)
	if errors.Is(err, recording.ErrNoRing) {
		return out, nil
	}
	if err != nil {
		return out, err
	}
	snapshots.Lock()
	defer snapshots.Unlock()
	base, err := previewServer()
	if err != nil {
		snap.Close()
		return out, err
	}
	if snapshots.items == nil {
		snapshots.items = map[string]*recording.Snapshot{}
		snapshots.previews = map[string]*recording.Preview{}
	}
	var raw [12]byte
	_, _ = rand.Read(raw[:])
	token := hex.EncodeToString(raw[:])
	snapshots.items[token] = snap
	snapshots.order = append(snapshots.order, token)
	for len(snapshots.order) > 2 {
		dropSnapshot(snapshots.order[0])
		snapshots.order = snapshots.order[1:]
	}

	out.Token, out.TotalMs, out.WindowMs, out.Sessions = token, snap.TotalMs, snap.WindowMs, snap.Sessions
	for g, grp := range snap.Groups {
		item := RecordingTimelineGroup{SnapshotGroup: grp}
		if p, err := snap.Preview(g); err == nil {
			key := fmt.Sprintf("%s-%d", token, g)
			snapshots.previews[key] = p
			item.URL = base + "/preview/" + key + ".mp4"
		}
		out.Groups = append(out.Groups, item)
	}
	return out, nil
}

// StartRecordingExport exports [fromMs, toMs) of a timeline snapshot (content
// time) to MP4 in the output folder; parts without footage are ignored.
// Progress: recording-export:progress; result: recording-export:complete.
func (a *App) StartRecordingExport(outputDir, token string, fromMs, toMs int64) (string, error) {
	snapshots.Lock()
	snap := snapshots.items[token]
	snapshots.Unlock()
	if snap == nil {
		return "", errors.New("回放时间轴已过期，请刷新后再导出")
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
		res, err := snap.ExportClip(ctx, outputDir, fromMs, toMs, func(done, total int64) {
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
