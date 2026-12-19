package recording

import (
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

// ExportResult lists the files written by Snapshot.ExportClip (one per group of
// sessions the range touched — groups differ in resolution / encoding).
type ExportResult struct {
	Files   []string `json:"files"`
	Skipped int      `json:"skipped"` // fragments overwritten by the game mid-export
}

func uniquePath(path string) string {
	if _, err := os.Stat(path); os.IsNotExist(err) {
		return path
	}
	ext := filepath.Ext(path)
	stem := path[:len(path)-len(ext)]
	for i := 2; ; i++ {
		p := fmt.Sprintf("%s_%d%s", stem, i, ext)
		if _, err := os.Stat(p); os.IsNotExist(err) {
			return p
		}
	}
}

// RecordingFile is one finished recording in the output folder.
type RecordingFile struct {
	Name       string `json:"name"`
	Path       string `json:"path"`
	Size       int64  `json:"size"`
	ModTime    int64  `json:"modTime"` // Unix ms
	DurationMs int64  `json:"durationMs"`
}

// ListRecordings lists the MP4 files directly in outputDir, newest first.
func ListRecordings(outputDir string) ([]RecordingFile, error) {
	out := []RecordingFile{}
	entries, err := os.ReadDir(outputDir)
	if err != nil {
		if os.IsNotExist(err) {
			return out, nil
		}
		return out, err
	}
	for _, e := range entries {
		if e.IsDir() || !e.Type().IsRegular() || !strings.EqualFold(filepath.Ext(e.Name()), ".mp4") {
			continue
		}
		info, err := e.Info()
		if err != nil {
			continue
		}
		path := filepath.Join(outputDir, e.Name())
		dur, _ := ProbeDurationMs(path)
		out = append(out, RecordingFile{
			Name:       e.Name(),
			Path:       path,
			Size:       info.Size(),
			ModTime:    info.ModTime().UnixMilli(),
			DurationMs: dur,
		})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ModTime > out[j].ModTime })
	return out, nil
}
