package recording

import (
	"encoding/binary"
	"errors"
	"io"
	"os"
	"sort"
	"sync"
)

// Preview is one session of the replay buffer exposed as a virtual MP4
// (init + sidx + fragments) that can be served with Range requests, so the
// launcher's <video> can play / seek it without copying the buffer.
//
// The fragments are read from the ring on demand and rebased exactly like an
// export (same common shift, renumbered mfhd). The `sidx` box lists every
// fragment with its size and duration, which is what lets the player seek
// without scanning the whole file.
type Preview struct {
	ring    *Ring
	header  []byte
	parts   []previewPart
	size    int64
	shift   map[uint32]uint64
	StartMs int64 // wall clock of t = 0
	DurMs   int64

	mu     sync.Mutex
	cached int
	cache  []byte
}

type previewPart struct {
	off  int64
	frag Fragment
	seq  uint32
}

// ErrNoSession means the session is no longer in the buffer.
var ErrNoSession = errors.New("这段录像已不在回放缓冲中")

// OpenPreview snapshots the fragments of one session. The game may keep
// writing; fragments overwritten later read back as an error.
func OpenPreview(outputDir string, session int64) (*Preview, error) {
	r, err := OpenRing(RingDir(outputDir))
	if err != nil {
		return nil, err
	}
	var frags []Fragment
	for _, f := range r.Fragments {
		if f.Session == session {
			frags = append(frags, f)
		}
	}
	if len(frags) == 0 {
		r.Close()
		return nil, ErrNoSession
	}
	init, err := os.ReadFile(r.initPath(session))
	if err != nil {
		r.Close()
		return nil, ErrNoSession
	}
	first, err := r.payload(frags[0])
	if err != nil {
		r.Close()
		return nil, ErrNoSession
	}

	p := &Preview{
		ring:    r,
		shift:   commonShift(fragmentTimes(first), trackTimescales(init)),
		StartMs: frags[0].StartMs,
		DurMs:   frags[len(frags)-1].EndMs() - frags[0].StartMs,
		cached:  -1,
	}
	init = append([]byte(nil), init...)
	patchMehd(init, uint64(p.DurMs))
	sidx := buildSidx(frags)
	p.header = append(init, sidx...)

	off := int64(len(p.header))
	for i, f := range frags {
		p.parts = append(p.parts, previewPart{off: off, frag: f, seq: uint32(i + 1)})
		off += int64(f.size)
	}
	p.size = off
	return p, nil
}

// buildSidx writes one segment index for track 1 (video, 90 kHz) whose
// references are the fragments that follow it back to back.
func buildSidx(frags []Fragment) []byte {
	n := len(frags)
	b := make([]byte, 0, 32+12*n)
	b = binary.BigEndian.AppendUint32(b, uint32(32+12*n))
	b = append(b, "sidx"...)
	b = append(b, 0, 0, 0, 0)                       // version 0, flags
	b = binary.BigEndian.AppendUint32(b, 1)         // reference_ID = video track
	b = binary.BigEndian.AppendUint32(b, 90000)     // timescale
	b = binary.BigEndian.AppendUint32(b, 0)         // earliest_presentation_time
	b = binary.BigEndian.AppendUint32(b, 0)         // first_offset: fragments follow directly
	b = binary.BigEndian.AppendUint16(b, 0)         // reserved
	b = binary.BigEndian.AppendUint16(b, uint16(n)) // reference_count
	for i, f := range frags {
		dur := uint32(f.DurationMs) * 90
		if i+1 < n {
			// use wall-clock starts so rounding doesn't accumulate
			dur = uint32(frags[i+1].StartMs-f.StartMs) * 90
		}
		b = binary.BigEndian.AppendUint32(b, f.size&0x7FFFFFFF) // reference_type 0 (media)
		b = binary.BigEndian.AppendUint32(b, dur)
		b = binary.BigEndian.AppendUint32(b, 0x90000000) // starts_with_SAP = 1, SAP_type = 1
	}
	return b
}

func (p *Preview) Size() int64 { return p.size }

func (p *Preview) Close() error { return p.ring.Close() }

// ReadAt implements io.ReaderAt over the virtual file.
func (p *Preview) ReadAt(buf []byte, off int64) (int, error) {
	if off >= p.size {
		return 0, io.EOF
	}
	n := 0
	for n < len(buf) && off < p.size {
		var src []byte
		var base int64
		if off < int64(len(p.header)) {
			src, base = p.header, 0
		} else {
			i := sort.Search(len(p.parts), func(i int) bool { return p.parts[i].off > off }) - 1
			data, err := p.fragment(i)
			if err != nil {
				return n, err
			}
			src, base = data, p.parts[i].off
		}
		c := copy(buf[n:], src[off-base:])
		n += c
		off += int64(c)
	}
	if n < len(buf) {
		return n, io.EOF
	}
	return n, nil
}

// fragment returns the rebased bytes of part i (the last one is cached:
// a player reads a fragment in several small ranges).
func (p *Preview) fragment(i int) ([]byte, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.cached == i {
		return p.cache, nil
	}
	data, err := p.ring.payload(p.parts[i].frag)
	if err != nil {
		return nil, ErrNoSession
	}
	rebaseFragment(data, p.parts[i].seq, p.shift)
	p.cached, p.cache = i, data
	return data, nil
}
