package recording

import (
	"encoding/binary"
	"errors"
	"io"
	"os"
)

// box is one ISO-BMFF box inside a byte slice: data[start:end], payload after the header.
type box struct {
	typ     string
	start   int
	payload int
	end     int
}

// boxes lists the boxes in data[from:to].
func boxes(data []byte, from, to int) []box {
	var out []box
	for p := from; p+8 <= to; {
		size := int(binary.BigEndian.Uint32(data[p:]))
		hdr := 8
		if size == 1 {
			if p+16 > to {
				break
			}
			size = int(binary.BigEndian.Uint64(data[p+8:]))
			hdr = 16
		}
		if size < hdr || p+size > to {
			break
		}
		out = append(out, box{typ: string(data[p+4 : p+8]), start: p, payload: p + hdr, end: p + size})
		p += size
	}
	return out
}

func child(data []byte, parent box, typ string) (box, bool) {
	for _, b := range boxes(data, parent.payload, parent.end) {
		if b.typ == typ {
			return b, true
		}
	}
	return box{}, false
}

// patchMehd writes the total duration (ms) into moov/mvex/mehd.
func patchMehd(init []byte, durationMs uint64) {
	for _, top := range boxes(init, 0, len(init)) {
		if top.typ != "moov" {
			continue
		}
		mvex, ok := child(init, top, "mvex")
		if !ok {
			return
		}
		mehd, ok := child(init, mvex, "mehd")
		if !ok || mehd.end-mehd.payload < 4 {
			return
		}
		if init[mehd.payload] == 1 && mehd.end-mehd.payload >= 12 {
			binary.BigEndian.PutUint64(init[mehd.payload+4:], durationMs)
		} else if mehd.end-mehd.payload >= 8 {
			binary.BigEndian.PutUint32(init[mehd.payload+4:], uint32(durationMs))
		}
	}
}

// trackTimescales reads trackID → mdhd timescale from an init segment.
func trackTimescales(init []byte) map[uint32]uint32 {
	out := map[uint32]uint32{}
	for _, top := range boxes(init, 0, len(init)) {
		if top.typ != "moov" {
			continue
		}
		for _, trak := range boxes(init, top.payload, top.end) {
			if trak.typ != "trak" {
				continue
			}
			tkhd, ok1 := child(init, trak, "tkhd")
			mdia, ok2 := child(init, trak, "mdia")
			if !ok1 || !ok2 {
				continue
			}
			mdhd, ok := child(init, mdia, "mdhd")
			if !ok {
				continue
			}
			var id, ts uint32
			if init[tkhd.payload] == 1 {
				id = binary.BigEndian.Uint32(init[tkhd.payload+20:])
			} else {
				id = binary.BigEndian.Uint32(init[tkhd.payload+12:])
			}
			if init[mdhd.payload] == 1 {
				ts = binary.BigEndian.Uint32(init[mdhd.payload+20:])
			} else {
				ts = binary.BigEndian.Uint32(init[mdhd.payload+12:])
			}
			if ts > 0 {
				out[id] = ts
			}
		}
	}
	return out
}

// commonShift turns the first fragment's per-track start times into one shift
// per track that removes the SAME amount of time from every track (the
// earliest start), so audio and video stay in sync after rebasing.
func commonShift(first map[uint32]uint64, timescales map[uint32]uint32) map[uint32]uint64 {
	minSec := -1.0
	for id, t := range first {
		ts := timescales[id]
		if ts == 0 {
			continue
		}
		if sec := float64(t) / float64(ts); minSec < 0 || sec < minSec {
			minSec = sec
		}
	}
	out := map[uint32]uint64{}
	if minSec < 0 {
		return first // no timescales: fall back to per-track bases
	}
	for id := range first {
		out[id] = uint64(minSec*float64(timescales[id]) + 0.5)
	}
	return out
}

// fragmentTimes returns trackID → baseMediaDecodeTime of a moof+mdat fragment.
func fragmentTimes(frag []byte) map[uint32]uint64 {
	out := map[uint32]uint64{}
	for _, top := range boxes(frag, 0, len(frag)) {
		if top.typ != "moof" {
			continue
		}
		for _, traf := range boxes(frag, top.payload, top.end) {
			if traf.typ != "traf" {
				continue
			}
			tfhd, ok1 := child(frag, traf, "tfhd")
			tfdt, ok2 := child(frag, traf, "tfdt")
			if !ok1 || !ok2 || tfhd.end-tfhd.payload < 8 {
				continue
			}
			id := binary.BigEndian.Uint32(frag[tfhd.payload+4:])
			if frag[tfdt.payload] == 1 {
				out[id] = binary.BigEndian.Uint64(frag[tfdt.payload+4:])
			} else {
				out[id] = uint64(binary.BigEndian.Uint32(frag[tfdt.payload+4:]))
			}
		}
	}
	return out
}

// shiftFragment renumbers mfhd and adds delta[track] to every track's tfdt
// (clamped at 0). Box sizes don't change, so offsets in the file stay valid.
func shiftFragment(frag []byte, seq uint32, delta map[uint32]int64) {
	for _, top := range boxes(frag, 0, len(frag)) {
		if top.typ != "moof" {
			continue
		}
		for _, b := range boxes(frag, top.payload, top.end) {
			switch b.typ {
			case "mfhd":
				if b.end-b.payload >= 8 {
					binary.BigEndian.PutUint32(frag[b.payload+4:], seq)
				}
			case "traf":
				tfhd, ok1 := child(frag, b, "tfhd")
				tfdt, ok2 := child(frag, b, "tfdt")
				if !ok1 || !ok2 || tfhd.end-tfhd.payload < 8 {
					continue
				}
				id := binary.BigEndian.Uint32(frag[tfhd.payload+4:])
				shift := func(v int64) int64 {
					v += delta[id]
					if v < 0 {
						v = 0
					}
					return v
				}
				if frag[tfdt.payload] == 1 {
					v := int64(binary.BigEndian.Uint64(frag[tfdt.payload+4:]))
					binary.BigEndian.PutUint64(frag[tfdt.payload+4:], uint64(shift(v)))
				} else {
					v := int64(binary.BigEndian.Uint32(frag[tfdt.payload+4:]))
					binary.BigEndian.PutUint32(frag[tfdt.payload+4:], uint32(shift(v)))
				}
			}
		}
	}
}

// fragmentEnds returns trackID → decode time right after the fragment's last
// sample (tfdt + sum of the trun sample durations).
func fragmentEnds(frag []byte) map[uint32]uint64 {
	out := map[uint32]uint64{}
	for _, top := range boxes(frag, 0, len(frag)) {
		if top.typ != "moof" {
			continue
		}
		for _, traf := range boxes(frag, top.payload, top.end) {
			if traf.typ != "traf" {
				continue
			}
			tfhd, ok1 := child(frag, traf, "tfhd")
			tfdt, ok2 := child(frag, traf, "tfdt")
			if !ok1 || !ok2 || tfhd.end-tfhd.payload < 8 {
				continue
			}
			id := binary.BigEndian.Uint32(frag[tfhd.payload+4:])
			var t uint64
			if frag[tfdt.payload] == 1 {
				t = binary.BigEndian.Uint64(frag[tfdt.payload+4:])
			} else {
				t = uint64(binary.BigEndian.Uint32(frag[tfdt.payload+4:]))
			}
			// tfhd 的默认时长（flag 0x08）
			var defDur uint32
			tf := binary.BigEndian.Uint32(frag[tfhd.payload:]) & 0xFFFFFF
			p := tfhd.payload + 8
			if tf&0x01 != 0 {
				p += 8
			}
			if tf&0x02 != 0 {
				p += 4
			}
			if tf&0x08 != 0 && p+4 <= tfhd.end {
				defDur = binary.BigEndian.Uint32(frag[p:])
			}
			for _, trun := range boxes(frag, traf.payload, traf.end) {
				if trun.typ != "trun" || trun.end-trun.payload < 8 {
					continue
				}
				flags := binary.BigEndian.Uint32(frag[trun.payload:]) & 0xFFFFFF
				count := int(binary.BigEndian.Uint32(frag[trun.payload+4:]))
				q := trun.payload + 8
				if flags&0x001 != 0 {
					q += 4
				}
				if flags&0x004 != 0 {
					q += 4
				}
				stride := 0
				for _, bit := range []uint32{0x100, 0x200, 0x400, 0x800} {
					if flags&bit != 0 {
						stride += 4
					}
				}
				for k := 0; k < count; k++ {
					d := defDur
					if flags&0x100 != 0 && q+4 <= trun.end {
						d = binary.BigEndian.Uint32(frag[q:])
					}
					t += uint64(d)
					q += stride
				}
			}
			out[id] = t
		}
	}
	return out
}

// ProbeDurationMs reads an MP4's duration from moov (mvex/mehd for fragmented
// files, mvhd otherwise). Returns 0 when it can't tell (e.g. a recording that
// was cut off by a crash before the duration was written).
func ProbeDurationMs(path string) (int64, error) {
	f, err := os.Open(path)
	if err != nil {
		return 0, err
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return 0, err
	}
	var hdr [16]byte
	for off := int64(0); off+8 <= st.Size(); {
		if _, err := f.ReadAt(hdr[:8], off); err != nil {
			return 0, err
		}
		size := int64(binary.BigEndian.Uint32(hdr[:]))
		typ := string(hdr[4:8])
		hlen := int64(8)
		if size == 1 {
			if _, err := f.ReadAt(hdr[:16], off); err != nil {
				return 0, err
			}
			size = int64(binary.BigEndian.Uint64(hdr[8:]))
			hlen = 16
		} else if size == 0 {
			size = st.Size() - off
		}
		if size < hlen {
			break
		}
		if typ == "moov" {
			if size > 64<<20 {
				return 0, errors.New("moov too large")
			}
			moov := make([]byte, size)
			if _, err := f.ReadAt(moov, off); err != nil && !errors.Is(err, io.EOF) {
				return 0, err
			}
			return moovDurationMs(moov), nil
		}
		off += size
	}
	return 0, nil
}

func moovDurationMs(moov []byte) int64 {
	top := box{typ: "moov", start: 0, payload: 8, end: len(moov)}
	var timescale uint64 = 1000
	var duration uint64
	if mvhd, ok := child(moov, top, "mvhd"); ok && mvhd.end-mvhd.payload >= 32 {
		p := moov[mvhd.payload:]
		if p[0] == 1 {
			timescale = uint64(binary.BigEndian.Uint32(p[20:]))
			duration = binary.BigEndian.Uint64(p[24:])
		} else {
			timescale = uint64(binary.BigEndian.Uint32(p[12:]))
			duration = uint64(binary.BigEndian.Uint32(p[16:]))
		}
	}
	if mvex, ok := child(moov, top, "mvex"); ok {
		if mehd, ok := child(moov, mvex, "mehd"); ok && mehd.end-mehd.payload >= 8 {
			p := moov[mehd.payload:]
			if p[0] == 1 && mehd.end-mehd.payload >= 12 {
				duration = binary.BigEndian.Uint64(p[4:])
			} else {
				duration = uint64(binary.BigEndian.Uint32(p[4:]))
			}
		}
	}
	if timescale == 0 {
		return 0
	}
	return int64(duration * 1000 / timescale)
}
