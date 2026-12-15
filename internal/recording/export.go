package recording

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// ExportResult lists the files written by Export (one per game session the
// range touched — sessions may differ in resolution, so they are not joined).
type ExportResult struct {
	Files   []string `json:"files"`
	Skipped int      `json:"skipped"` // fragments overwritten by the game mid-export
}

// Export copies the replay buffer's fragments overlapping [startMs, endMs)
// (Unix ms) into MP4 files in outputDir. Fragments are whole GOPs (~2 s), so
// the clip may start / end up to one GOP outside the requested range.
func Export(ctx context.Context, outputDir string, startMs, endMs int64, progress func(done, total int64)) (ExportResult, error) {
	res := ExportResult{Files: []string{}}
	if endMs <= startMs {
		return res, errors.New("时间段无效")
	}
	r, err := OpenRing(RingDir(outputDir))
	if err != nil {
		return res, err
	}
	defer r.Close()

	type group struct {
		session int64
		frags   []Fragment
	}
	var groups []*group
	var total int64
	for _, f := range r.Fragments {
		if f.EndMs() <= startMs || f.StartMs >= endMs {
			continue
		}
		if len(groups) == 0 || groups[len(groups)-1].session != f.Session {
			groups = append(groups, &group{session: f.Session})
		}
		g := groups[len(groups)-1]
		g.frags = append(g.frags, f)
		total += int64(f.size)
	}
	if len(groups) == 0 {
		return res, errors.New("这个时间段没有录像")
	}

	var done int64
	for _, g := range groups {
		init, err := os.ReadFile(r.initPath(g.session))
		if err != nil {
			res.Skipped += len(g.frags)
			continue
		}
		first := g.frags[0]
		name := "Replay_" + time.UnixMilli(first.StartMs).Format("2006-01-02_15-04-05")
		path := uniquePath(filepath.Join(outputDir, name+".mp4"))
		written, skipped, err := writeClip(ctx, r, init, g.frags, path, func(n int64) {
			done += n
			if progress != nil {
				progress(done, total)
			}
		})
		res.Skipped += skipped
		if err != nil {
			return res, err
		}
		if written {
			res.Files = append(res.Files, path)
		}
	}
	if len(res.Files) == 0 {
		return res, errors.New("这个时间段的录像已被覆盖")
	}
	return res, nil
}

func writeClip(ctx context.Context, r *Ring, init []byte, frags []Fragment, path string, step func(int64)) (bool, int, error) {
	part := path + ".part"
	out, err := os.Create(part)
	if err != nil {
		return false, 0, fmt.Errorf("创建导出文件失败: %w", err)
	}
	ok := false
	defer func() {
		out.Close()
		if !ok {
			os.Remove(part)
		}
	}()

	init = append([]byte(nil), init...)
	last := frags[len(frags)-1]
	patchMehd(init, uint64(last.EndMs()-frags[0].StartMs))
	if _, err := out.Write(init); err != nil {
		return false, 0, fmt.Errorf("写入导出文件失败: %w", err)
	}

	var base map[uint32]uint64
	var seq uint32
	skipped := 0
	for _, f := range frags {
		if err := ctx.Err(); err != nil {
			return false, skipped, err
		}
		data, err := r.payload(f)
		if err != nil {
			skipped++
			step(int64(f.size))
			continue
		}
		if base == nil {
			base = commonShift(fragmentTimes(data), trackTimescales(init))
		}
		seq++
		rebaseFragment(data, seq, base)
		if _, err := out.Write(data); err != nil {
			return false, skipped, fmt.Errorf("写入导出文件失败: %w", err)
		}
		step(int64(f.size))
	}
	if seq == 0 {
		return false, skipped, nil
	}
	if err := out.Sync(); err != nil {
		return false, skipped, err
	}
	if err := out.Close(); err != nil {
		return false, skipped, err
	}
	if err := os.Rename(part, path); err != nil {
		return false, skipped, fmt.Errorf("保存导出文件失败: %w", err)
	}
	ok = true
	return true, skipped, nil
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
