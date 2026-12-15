// Package recording reads what RockoonIO's in-game recorder writes: the
// replay ring buffer (<output>/.replay/replay.ring) and the fragmented MP4
// files it produces. The ring layout is documented in
// src-bmodp/src/rec/Sinks.h — change both sides together.
package recording

import (
	"encoding/binary"
	"errors"
	"fmt"
	"hash/crc32"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strconv"
)

const (
	ringHeaderSize   = 4096
	recordHeaderSize = 64
	recordMagic      = 0x43524B52 // "RKRC"
	typeFragment     = 1
	typeWrap         = 2
)

// ReplayDirName is the hidden folder inside the output folder.
const ReplayDirName = ".replay"

// Fragment is one ring record (one GOP of video plus its audio).
type Fragment struct {
	Seq        uint64
	Session    int64
	StartMs    int64
	DurationMs uint32
	// offset of the payload in the ring file
	offset int64
	size   uint32
	crc    uint32
}

// EndMs is the wall-clock end of the fragment.
func (f Fragment) EndMs() int64 { return f.StartMs + int64(f.DurationMs) }

// Session groups the fragments of one game launch (one init segment).
type Session struct {
	ID        int64 `json:"id"`
	StartMs   int64 `json:"startMs"`
	EndMs     int64 `json:"endMs"`
	Fragments int   `json:"fragments"`
	Bytes     int64 `json:"bytes"`
	// HasInit is false when the init segment is gone; such a session can't be exported.
	HasInit bool `json:"hasInit"`
}

// RingInfo summarises the replay buffer for the launcher page.
type RingInfo struct {
	Exists   bool      `json:"exists"`
	Path     string    `json:"path"`
	FileSize int64     `json:"fileSize"`
	Capacity int64     `json:"capacity"`
	Used     int64     `json:"used"`
	WindowMs int64     `json:"windowMs"`
	StartMs  int64     `json:"startMs"`
	EndMs    int64     `json:"endMs"`
	Sessions []Session `json:"sessions"`
}

// Ring is an opened replay buffer.
type Ring struct {
	Dir       string
	Capacity  int64
	WindowMs  int64
	Fragments []Fragment
	file      *os.File
	fileSize  int64
}

// RingDir returns the replay folder for an output folder.
func RingDir(outputDir string) string { return filepath.Join(outputDir, ReplayDirName) }

// CapacityFor mirrors RingSink::CapacityFor in the mod (bytes of the data area).
func CapacityFor(videoKbps int, audio bool, minutes int) int64 {
	kbps := float64(videoKbps)
	if audio {
		kbps += 192
	}
	bytes := kbps * 1000 / 8 * float64(minutes) * 60 * 1.2
	const minBytes = 64 * 1024 * 1024
	if bytes < minBytes {
		bytes = minBytes
	}
	return (int64(bytes) + 0xFFFF) &^ 0xFFFF
}

// FileSizeFor is the size of replay.ring on disk for the given settings.
func FileSizeFor(videoKbps int, audio bool, minutes int) int64 {
	return ringHeaderSize + CapacityFor(videoKbps, audio, minutes)
}

// ErrNoRing means the output folder has no replay buffer yet.
var ErrNoRing = errors.New("没有回放缓冲")

// OpenRing reads the header and walks every record from the oldest to the
// newest. The game may be writing at the same time; records whose header does
// not validate end the walk (payload checksums are checked when exporting).
func OpenRing(dir string) (*Ring, error) {
	f, err := os.Open(filepath.Join(dir, "replay.ring"))
	if err != nil {
		if os.IsNotExist(err) {
			return nil, ErrNoRing
		}
		return nil, fmt.Errorf("打开回放缓冲失败: %w", err)
	}
	st, err := f.Stat()
	if err != nil {
		f.Close()
		return nil, err
	}
	r := &Ring{Dir: dir, file: f, fileSize: st.Size()}
	if err := r.load(); err != nil {
		f.Close()
		return nil, err
	}
	return r, nil
}

func (r *Ring) Close() error { return r.file.Close() }

func (r *Ring) load() error {
	var h [68]byte
	// the header is rewritten after every record; retry a torn read
	for attempt := 0; ; attempt++ {
		if _, err := r.file.ReadAt(h[:], 0); err != nil {
			return fmt.Errorf("读取回放缓冲失败: %w", err)
		}
		if string(h[:8]) != "RKRING01" || binary.LittleEndian.Uint32(h[8:]) != 1 {
			return errors.New("回放缓冲文件格式不对")
		}
		if crc32.ChecksumIEEE(h[:64]) == binary.LittleEndian.Uint32(h[64:]) {
			break
		}
		if attempt >= 20 {
			return errors.New("回放缓冲文件头损坏")
		}
	}
	if binary.LittleEndian.Uint32(h[12:]) != ringHeaderSize {
		return errors.New("回放缓冲文件格式不对")
	}
	r.Capacity = int64(binary.LittleEndian.Uint64(h[16:]))
	tail := int64(binary.LittleEndian.Uint64(h[24:]))
	count := binary.LittleEndian.Uint64(h[40:])
	r.WindowMs = int64(binary.LittleEndian.Uint64(h[56:]))
	if r.Capacity <= 0 || r.fileSize < ringHeaderSize+r.Capacity || tail > r.Capacity {
		return errors.New("回放缓冲文件大小不对")
	}

	off := tail
	var rec [recordHeaderSize]byte
	for i := uint64(0); i < count; {
		if r.Capacity-off < recordHeaderSize {
			off = 0
		}
		if _, err := r.file.ReadAt(rec[:], ringHeaderSize+off); err != nil {
			break
		}
		if binary.LittleEndian.Uint32(rec[0:]) != recordMagic ||
			crc32.ChecksumIEEE(rec[:60]) != binary.LittleEndian.Uint32(rec[60:]) {
			break
		}
		if binary.LittleEndian.Uint32(rec[4:]) == typeWrap {
			if off == 0 {
				break // a wrap marker at the start would loop forever
			}
			off = 0
			continue
		}
		size := binary.LittleEndian.Uint32(rec[36:])
		if off+recordHeaderSize+int64(size) > r.Capacity {
			break
		}
		r.Fragments = append(r.Fragments, Fragment{
			Seq:        binary.LittleEndian.Uint64(rec[8:]),
			Session:    int64(binary.LittleEndian.Uint64(rec[16:])),
			StartMs:    int64(binary.LittleEndian.Uint64(rec[24:])),
			DurationMs: binary.LittleEndian.Uint32(rec[32:]),
			offset:     ringHeaderSize + off + recordHeaderSize,
			size:       size,
			crc:        binary.LittleEndian.Uint32(rec[40:]),
		})
		off += recordHeaderSize + int64(size)
		i++
	}
	return nil
}

// payload reads a fragment and verifies its checksum (it may have been
// overwritten by the game since the walk).
func (r *Ring) payload(f Fragment) ([]byte, error) {
	buf := make([]byte, f.size)
	if _, err := r.file.ReadAt(buf, f.offset); err != nil && !errors.Is(err, io.EOF) {
		return nil, err
	}
	if crc32.ChecksumIEEE(buf) != f.crc {
		return nil, errors.New("fragment was overwritten")
	}
	return buf, nil
}

func (r *Ring) initPath(session int64) string {
	return filepath.Join(r.Dir, "sessions", strconv.FormatInt(session, 10)+".init")
}

// Info summarises the ring for the UI.
func (r *Ring) Info() RingInfo {
	info := RingInfo{
		Exists:   true,
		Path:     filepath.Join(r.Dir, "replay.ring"),
		FileSize: r.fileSize,
		Capacity: r.Capacity,
		WindowMs: r.WindowMs,
		Sessions: []Session{},
	}
	byID := map[int64]*Session{}
	var order []int64
	for _, f := range r.Fragments {
		info.Used += recordHeaderSize + int64(f.size)
		s := byID[f.Session]
		if s == nil {
			s = &Session{ID: f.Session, StartMs: f.StartMs, EndMs: f.EndMs()}
			byID[f.Session] = s
			order = append(order, f.Session)
		}
		if f.StartMs < s.StartMs {
			s.StartMs = f.StartMs
		}
		if f.EndMs() > s.EndMs {
			s.EndMs = f.EndMs()
		}
		s.Fragments++
		s.Bytes += int64(f.size)
	}
	for _, id := range order {
		s := byID[id]
		if _, err := os.Stat(r.initPath(id)); err == nil {
			s.HasInit = true
		}
		info.Sessions = append(info.Sessions, *s)
	}
	sort.Slice(info.Sessions, func(i, j int) bool { return info.Sessions[i].StartMs < info.Sessions[j].StartMs })
	if n := len(info.Sessions); n > 0 {
		info.StartMs = info.Sessions[0].StartMs
		info.EndMs = info.Sessions[n-1].EndMs
	}
	return info
}

// ReadRingInfo opens, summarises and closes the ring of an output folder.
// A missing ring is not an error (Exists = false).
func ReadRingInfo(outputDir string) (RingInfo, error) {
	r, err := OpenRing(RingDir(outputDir))
	if errors.Is(err, ErrNoRing) {
		return RingInfo{Sessions: []Session{}}, nil
	}
	if err != nil {
		return RingInfo{Sessions: []Session{}}, err
	}
	defer r.Close()
	return r.Info(), nil
}

// ClearRing deletes the replay buffer (the game must not be running).
func ClearRing(outputDir string) error {
	dir := RingDir(outputDir)
	if err := os.RemoveAll(dir); err != nil {
		return fmt.Errorf("删除回放缓冲失败: %w", err)
	}
	return nil
}

func existingParent(path string) string {
	for p := path; ; {
		if _, err := os.Stat(p); err == nil {
			return p
		}
		parent := filepath.Dir(p)
		if parent == p {
			return p
		}
		p = parent
	}
}
