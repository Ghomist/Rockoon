package recording

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"math"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"time"
)

// 回放缓冲的「拼接时间轴」：把缓冲里的各次游戏会话首尾相接（去掉中间没录的空档），
// 预览与导出共用这一份快照和同一套拼接规则，所见即所得。
//
// - 内容时间（content ms）：从缓冲里最早的内容算起，各次会话依次往后排。
// - 分组：相邻会话的初始化段逐字节相同（同分辨率、同编码参数）就拼成一个连续的视频；
//   参数变了另起一组（播放时自动接着放下一组，导出时一组一个文件）。
// - 每个分片在快照里定好它的内容时间与各轨的时间戳偏移，预览和导出都按它改写 tfdt。

// SnapshotSession is one game session on the stitched timeline.
type SnapshotSession struct {
	ID             int64 `json:"id"`
	Group          int   `json:"group"`
	ContentStartMs int64 `json:"contentStartMs"`
	DurationMs     int64 `json:"durationMs"`
	WallStartMs    int64 `json:"wallStartMs"`
	WallEndMs      int64 `json:"wallEndMs"`
}

// SnapshotGroup is a run of sessions that plays as one continuous video.
type SnapshotGroup struct {
	ContentStartMs int64 `json:"contentStartMs"`
	DurationMs     int64 `json:"durationMs"`
}

type snapFrag struct {
	Fragment
	contentMs int64             // 内容时间（毫秒）
	delta     map[uint32]float64 // 内容时间轴上的秒数 = (tfdt + 这里的偏移 ticks) / timescale
}

// Snapshot is a frozen view of the replay buffer; preview and export read
// fragments through it (fragments the game overwrote later fail their CRC
// and are skipped).
type Snapshot struct {
	ring       *Ring
	Sessions   []SnapshotSession
	Groups     []SnapshotGroup
	TotalMs    int64
	WindowMs   int64
	frags      []snapFrag // content order
	groupOf    []int      // per frag
	groupInit  [][]byte
	timescales []map[uint32]uint32
}

// OpenSnapshot builds the stitched timeline of the buffer in outputDir.
func OpenSnapshot(outputDir string) (*Snapshot, error) {
	r, err := OpenRing(RingDir(outputDir))
	if err != nil {
		return nil, err
	}
	s := &Snapshot{ring: r, WindowMs: r.WindowMs, Sessions: []SnapshotSession{}, Groups: []SnapshotGroup{}}

	// 按会话切开（环里的分片本来就是从旧到新、同一会话连续）
	var runs [][]Fragment
	for _, f := range r.Fragments {
		if n := len(runs); n > 0 && runs[n-1][0].Session == f.Session {
			runs[n-1] = append(runs[n-1], f)
		} else {
			runs = append(runs, []Fragment{f})
		}
	}

	offSec := 0.0
	var prevInit []byte
	for _, run := range runs {
		init, err := os.ReadFile(r.initPath(run[0].Session))
		if err != nil {
			continue // 没有初始化段：放不了也导不出，直接不进时间轴
		}
		// 前面几个分片可能正被覆盖：从第一个能读的开始
		var first []byte
		for len(run) > 0 {
			if first, err = r.payload(run[0]); err == nil {
				break
			}
			run = run[1:]
		}
		if len(run) == 0 {
			continue
		}
		last := first
		if len(run) > 1 {
			if last, err = r.payload(run[len(run)-1]); err != nil {
				last = nil
			}
		}
		ts := trackTimescales(init)
		base := commonShift(fragmentTimes(first), ts)
		baseSec := minSeconds(fragmentTimes(first), ts)

		// 会话长度：最后一个分片里各轨真正结束的时刻（取最晚的一轨），接缝处音频不会和下一局重叠
		durSec := float64(run[len(run)-1].EndMs()-run[0].StartMs) / 1000
		if last != nil {
			if end := maxSeconds(fragmentEnds(last), ts) - baseSec; end > 0 {
				durSec = end
			}
		}

		if prevInit == nil || !bytes.Equal(prevInit, init) {
			s.Groups = append(s.Groups, SnapshotGroup{ContentStartMs: int64(math.Round(offSec * 1000))})
			s.groupInit = append(s.groupInit, init)
			s.timescales = append(s.timescales, ts)
		}
		prevInit = init
		g := len(s.Groups) - 1

		delta := map[uint32]float64{}
		for id, t := range ts {
			// 新时间戳 = tfdt - base + offSec*timescale
			delta[id] = offSec*float64(t) - float64(base[id])
		}
		for _, f := range run {
			s.frags = append(s.frags, snapFrag{
				Fragment:  f,
				contentMs: int64(math.Round(offSec*1000)) + (f.StartMs - run[0].StartMs),
				delta:     delta,
			})
			s.groupOf = append(s.groupOf, g)
		}
		s.Sessions = append(s.Sessions, SnapshotSession{
			ID:             run[0].Session,
			Group:          g,
			ContentStartMs: int64(math.Round(offSec * 1000)),
			DurationMs:     int64(math.Round(durSec * 1000)),
			WallStartMs:    run[0].StartMs,
			WallEndMs:      run[len(run)-1].EndMs(),
		})
		offSec += durSec
	}
	s.TotalMs = int64(math.Round(offSec * 1000))
	for i := range s.Groups {
		end := s.TotalMs
		if i+1 < len(s.Groups) {
			end = s.Groups[i+1].ContentStartMs
		}
		s.Groups[i].DurationMs = end - s.Groups[i].ContentStartMs
	}
	return s, nil
}

func (s *Snapshot) Close() error { return s.ring.Close() }

func minSeconds(t map[uint32]uint64, ts map[uint32]uint32) float64 {
	m := math.Inf(1)
	for id, v := range t {
		if ts[id] > 0 {
			m = math.Min(m, float64(v)/float64(ts[id]))
		}
	}
	if math.IsInf(m, 1) {
		return 0
	}
	return m
}

func maxSeconds(t map[uint32]uint64, ts map[uint32]uint32) float64 {
	m := 0.0
	for id, v := range t {
		if ts[id] > 0 {
			m = math.Max(m, float64(v)/float64(ts[id]))
		}
	}
	return m
}

// ── 虚拟文件（预览）与导出 ─────────────────────────────────

// clip is a list of fragments of one group laid out as an MP4:
// init (mehd patched) + sidx + fragments, timestamps moved so the clip starts at 0.
type clip struct {
	snap     *Snapshot
	group    int
	parts    []clipPart
	header   []byte
	size     int64
	startMs  int64 // content ms of t = 0
	durMs    int64
	sidxAt   int // offset of sidx in header
	sidxRefs int
}

type clipPart struct {
	idx   int // index into snap.frags
	off   int64
	seq   uint32
	delta map[uint32]int64
}

// newClip selects the fragments of group g overlapping [fromMs, toMs) (content ms).
func (s *Snapshot) newClip(g int, fromMs, toMs int64) *clip {
	c := &clip{snap: s, group: g}
	var sel []int
	for i, f := range s.frags {
		if s.groupOf[i] != g {
			continue
		}
		end := f.contentMs + int64(f.DurationMs)
		if end > fromMs && f.contentMs < toMs {
			sel = append(sel, i)
		}
	}
	if len(sel) == 0 {
		return nil
	}
	c.startMs = s.frags[sel[0]].contentMs
	lastF := s.frags[sel[len(sel)-1]]
	c.durMs = lastF.contentMs + int64(lastF.DurationMs) - c.startMs

	ts := s.timescales[g]
	originSec := float64(c.startMs) / 1000
	init := append([]byte(nil), s.groupInit[g]...)
	patchMehd(init, uint64(c.durMs))
	c.sidxAt = len(init)
	c.header = append(init, buildSidx(s, sel)...)
	c.sidxRefs = len(sel)

	off := int64(len(c.header))
	for n, i := range sel {
		d := map[uint32]int64{}
		for id, v := range s.frags[i].delta {
			d[id] = int64(math.Round(v - originSec*float64(ts[id])))
		}
		c.parts = append(c.parts, clipPart{idx: i, off: off, seq: uint32(n + 1), delta: d})
		off += int64(s.frags[i].size)
	}
	c.size = off
	return c
}

// buildSidx indexes the given fragments (track 1 = video, 90 kHz) so players
// can seek without scanning the file.
func buildSidx(s *Snapshot, sel []int) []byte {
	n := len(sel)
	b := make([]byte, 0, 32+12*n)
	b = binary.BigEndian.AppendUint32(b, uint32(32+12*n))
	b = append(b, "sidx"...)
	b = append(b, 0, 0, 0, 0)
	b = binary.BigEndian.AppendUint32(b, 1)
	b = binary.BigEndian.AppendUint32(b, 90000)
	b = binary.BigEndian.AppendUint32(b, 0) // earliest_presentation_time
	b = binary.BigEndian.AppendUint32(b, 0) // first_offset
	b = binary.BigEndian.AppendUint16(b, 0)
	b = binary.BigEndian.AppendUint16(b, uint16(n))
	for k, i := range sel {
		f := s.frags[i]
		dur := int64(f.DurationMs)
		if k+1 < n {
			dur = s.frags[sel[k+1]].contentMs - f.contentMs
		}
		if dur < 1 {
			dur = 1
		}
		b = binary.BigEndian.AppendUint32(b, f.size&0x7FFFFFFF)
		b = binary.BigEndian.AppendUint32(b, uint32(dur*90))
		b = binary.BigEndian.AppendUint32(b, 0x90000000) // starts_with_SAP, SAP type 1
	}
	return b
}

func (c *clip) fragment(p clipPart) ([]byte, error) {
	data, err := c.snap.ring.payload(c.snap.frags[p.idx].Fragment)
	if err != nil {
		return nil, err
	}
	shiftFragment(data, p.seq, p.delta)
	return data, nil
}

// Preview serves one group of a snapshot as a seekable virtual MP4.
type Preview struct {
	c      *clip
	mu     sync.Mutex
	cached int
	cache  []byte
}

// ErrNoSession means the requested part is no longer in the buffer.
var ErrNoSession = errors.New("这段录像已不在回放缓冲中")

// Preview opens group g for playback.
func (s *Snapshot) Preview(g int) (*Preview, error) {
	if g < 0 || g >= len(s.Groups) {
		return nil, ErrNoSession
	}
	c := s.newClip(g, math.MinInt64, math.MaxInt64)
	if c == nil {
		return nil, ErrNoSession
	}
	return &Preview{c: c, cached: -1}, nil
}

func (p *Preview) Size() int64 { return p.c.size }

// ReadAt implements io.ReaderAt over the virtual file.
func (p *Preview) ReadAt(buf []byte, off int64) (int, error) {
	c := p.c
	if off >= c.size {
		return 0, io.EOF
	}
	n := 0
	for n < len(buf) && off < c.size {
		var src []byte
		var base int64
		if off < int64(len(c.header)) {
			src, base = c.header, 0
		} else {
			i := sort.Search(len(c.parts), func(i int) bool { return c.parts[i].off > off }) - 1
			data, err := p.fragment(i)
			if err != nil {
				return n, err
			}
			src, base = data, c.parts[i].off
		}
		k := copy(buf[n:], src[off-base:])
		n += k
		off += int64(k)
	}
	if n < len(buf) {
		return n, io.EOF
	}
	return n, nil
}

// fragment caches the last one: a player reads a fragment in several ranges.
func (p *Preview) fragment(i int) ([]byte, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.cached == i {
		return p.cache, nil
	}
	data, err := p.c.fragment(p.c.parts[i])
	if err != nil {
		return nil, ErrNoSession
	}
	p.cached, p.cache = i, data
	return data, nil
}

// ExportClip writes [fromMs, toMs) (content ms, clamped to what was recorded)
// to MP4 files in outputDir: one file per group the range touches.
func (s *Snapshot) ExportClip(ctx context.Context, outputDir string, fromMs, toMs int64, progress func(done, total int64)) (ExportResult, error) {
	res := ExportResult{Files: []string{}}
	if fromMs < 0 {
		fromMs = 0
	}
	if toMs > s.TotalMs {
		toMs = s.TotalMs
	}
	if toMs <= fromMs {
		return res, errors.New("所选范围内没有录像")
	}
	var clips []*clip
	var total int64
	for g := range s.Groups {
		if c := s.newClip(g, fromMs, toMs); c != nil {
			clips = append(clips, c)
			total += c.size
		}
	}
	if len(clips) == 0 {
		return res, errors.New("所选范围内没有录像")
	}
	var done int64
	for _, c := range clips {
		first := s.frags[c.parts[0].idx]
		name := "Replay_" + time.UnixMilli(first.StartMs).Format("2006-01-02_15-04-05")
		path := uniquePath(filepath.Join(outputDir, name+".mp4"))
		written, skipped, err := c.writeTo(ctx, path, func(n int64) {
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
		return res, errors.New("所选范围的录像已被覆盖")
	}
	return res, nil
}

// writeTo streams the clip to path. Fragments that fail their checksum (the
// game overwrote them meanwhile) are skipped; the sidx is rewritten at the end
// with the fragments actually written, the unused tail becomes a `free` box.
func (c *clip) writeTo(ctx context.Context, path string, step func(int64)) (bool, int, error) {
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
	if _, err := out.Write(c.header); err != nil {
		return false, 0, fmt.Errorf("写入导出文件失败: %w", err)
	}

	var kept []int
	skipped := 0
	seq := uint32(0)
	for _, p := range c.parts {
		if err := ctx.Err(); err != nil {
			return false, skipped, err
		}
		size := int64(c.snap.frags[p.idx].size)
		seq++
		p.seq = seq
		data, err := c.fragment(p)
		if err != nil {
			skipped++
			seq--
			step(size)
			continue
		}
		if _, err := out.Write(data); err != nil {
			return false, skipped, fmt.Errorf("写入导出文件失败: %w", err)
		}
		kept = append(kept, p.idx)
		step(size)
	}
	if len(kept) == 0 {
		return false, skipped, nil
	}
	if skipped > 0 {
		// sidx 按实际写入的分片重写，空出来的位置用 free 盒子占住（free 本身也算进 first_offset）
		sidx := buildSidx(c.snap, kept)
		pad := 12 * (c.sidxRefs - len(kept))
		binary.BigEndian.PutUint32(sidx[24:], uint32(pad))
		free := make([]byte, pad)
		binary.BigEndian.PutUint32(free, uint32(pad))
		copy(free[4:], "free")
		if _, err := out.WriteAt(append(sidx, free...), int64(c.sidxAt)); err != nil {
			return false, skipped, err
		}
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
