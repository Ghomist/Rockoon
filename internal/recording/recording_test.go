package recording

import (
	"context"
	"encoding/binary"
	"hash/crc32"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

// ── tiny MP4 builders (same box layout the mod writes) ─────

func mkBox(typ string, payload ...[]byte) []byte {
	size := 8
	for _, p := range payload {
		size += len(p)
	}
	out := make([]byte, 8, size)
	binary.BigEndian.PutUint32(out, uint32(size))
	copy(out[4:], typ)
	for _, p := range payload {
		out = append(out, p...)
	}
	return out
}

func u32(v uint32) []byte { b := make([]byte, 4); binary.BigEndian.PutUint32(b, v); return b }
func u64(v uint64) []byte { b := make([]byte, 8); binary.BigEndian.PutUint64(b, v); return b }

func testInit() []byte {
	mehd := mkBox("mehd", []byte{1, 0, 0, 0}, u64(0))
	mvhd := make([]byte, 100)
	binary.BigEndian.PutUint32(mvhd[12:], 1000) // timescale
	return append(mkBox("ftyp", []byte("isom"), u32(0x200)), mkBox("moov",
		mkBox("mvhd", mvhd),
		mkBox("mvex", mehd))...)
}

// testFragment: moof(mfhd, traf video, traf audio) + mdat.
func testFragment(seq uint32, videoTime, audioTime uint64) []byte {
	traf := func(id uint32, t uint64) []byte {
		return mkBox("traf",
			mkBox("tfhd", []byte{0, 2, 0, 0}, u32(id)),
			mkBox("tfdt", []byte{1, 0, 0, 0}, u64(t)))
	}
	moof := mkBox("moof", mkBox("mfhd", []byte{0, 0, 0, 0}, u32(seq)), traf(1, videoTime), traf(2, audioTime))
	return append(moof, mkBox("mdat", []byte("frame-data"))...)
}

// ── ring writer mirroring RingSink ─────────────────────────

type testRing struct {
	t        *testing.T
	dir      string
	f        *os.File
	capacity uint64
	head     uint64
	seq      uint64
	recs     []struct{ off, size uint64 }
}

func newTestRing(t *testing.T, capacity uint64) *testRing {
	dir := filepath.Join(t.TempDir(), "out")
	rdir := RingDir(dir)
	if err := os.MkdirAll(filepath.Join(rdir, "sessions"), 0o755); err != nil {
		t.Fatal(err)
	}
	f, err := os.Create(filepath.Join(rdir, "replay.ring"))
	if err != nil {
		t.Fatal(err)
	}
	if err := f.Truncate(int64(ringHeaderSize + capacity)); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { f.Close() })
	r := &testRing{t: t, dir: dir, f: f, capacity: capacity, seq: 1}
	r.header()
	return r
}

func (r *testRing) header() {
	h := make([]byte, 68)
	copy(h, "RKRING01")
	binary.LittleEndian.PutUint32(h[8:], 1)
	binary.LittleEndian.PutUint32(h[12:], ringHeaderSize)
	binary.LittleEndian.PutUint64(h[16:], r.capacity)
	tail := r.head
	if len(r.recs) > 0 {
		tail = r.recs[0].off
	}
	binary.LittleEndian.PutUint64(h[24:], tail)
	binary.LittleEndian.PutUint64(h[32:], r.head)
	binary.LittleEndian.PutUint64(h[40:], uint64(len(r.recs)))
	binary.LittleEndian.PutUint64(h[48:], r.seq)
	binary.LittleEndian.PutUint32(h[64:], crc32.ChecksumIEEE(h[:64]))
	if _, err := r.f.WriteAt(h, 0); err != nil {
		r.t.Fatal(err)
	}
}

func (r *testRing) session(id int64) {
	path := filepath.Join(RingDir(r.dir), "sessions", strconv.FormatInt(id, 10)+".init")
	if err := os.WriteFile(path, testInit(), 0o644); err != nil {
		r.t.Fatal(err)
	}
}

func (r *testRing) append(session, startMs int64, durMs uint32, payload []byte) {
	size := uint64(recordHeaderSize + len(payload))
	if r.head+size > r.capacity {
		for len(r.recs) > 0 && r.recs[0].off >= r.head {
			r.recs = r.recs[1:]
		}
		if r.capacity-r.head >= recordHeaderSize {
			w := make([]byte, recordHeaderSize)
			binary.LittleEndian.PutUint32(w, recordMagic)
			binary.LittleEndian.PutUint32(w[4:], typeWrap)
			binary.LittleEndian.PutUint32(w[60:], crc32.ChecksumIEEE(w[:60]))
			r.f.WriteAt(w, int64(ringHeaderSize+r.head))
		}
		r.head = 0
	}
	for len(r.recs) > 0 && r.recs[0].off >= r.head && r.recs[0].off < r.head+size {
		r.recs = r.recs[1:]
	}
	rec := make([]byte, size)
	binary.LittleEndian.PutUint32(rec, recordMagic)
	binary.LittleEndian.PutUint32(rec[4:], typeFragment)
	binary.LittleEndian.PutUint64(rec[8:], r.seq)
	r.seq++
	binary.LittleEndian.PutUint64(rec[16:], uint64(session))
	binary.LittleEndian.PutUint64(rec[24:], uint64(startMs))
	binary.LittleEndian.PutUint32(rec[32:], durMs)
	binary.LittleEndian.PutUint32(rec[36:], uint32(len(payload)))
	binary.LittleEndian.PutUint32(rec[40:], crc32.ChecksumIEEE(payload))
	binary.LittleEndian.PutUint32(rec[60:], crc32.ChecksumIEEE(rec[:60]))
	copy(rec[recordHeaderSize:], payload)
	if _, err := r.f.WriteAt(rec, int64(ringHeaderSize+r.head)); err != nil {
		r.t.Fatal(err)
	}
	r.recs = append(r.recs, struct{ off, size uint64 }{r.head, size})
	r.head += size
	r.header()
}

// ── tests ──────────────────────────────────────────────────

func TestRingWrapKeepsNewest(t *testing.T) {
	frag := testFragment(1, 0, 0)
	recSize := uint64(recordHeaderSize + len(frag))
	// room for 5 records plus a little slack, so the wrap marker gets written
	r := newTestRing(t, recSize*5+100)
	r.session(1000)
	for i := 0; i < 12; i++ {
		r.append(1000, 1000+int64(i)*2000, 2000, testFragment(uint32(i+1), uint64(i)*180000, uint64(i)*96000))
	}

	info, err := ReadRingInfo(r.dir)
	if err != nil {
		t.Fatal(err)
	}
	if !info.Exists || len(info.Sessions) != 1 {
		t.Fatalf("info = %+v", info)
	}
	s := info.Sessions[0]
	if s.Fragments != 5 || !s.HasInit {
		t.Fatalf("session = %+v, want 5 fragments with init", s)
	}
	// newest 5 of 12: i = 7..11
	if s.StartMs != 1000+7*2000 || s.EndMs != 1000+12*2000 {
		t.Fatalf("range = %d..%d", s.StartMs, s.EndMs)
	}
}

func TestExportRebasesAndSplitsSessions(t *testing.T) {
	r := newTestRing(t, 1<<20)
	r.session(1)
	r.session(2)
	for i := 0; i < 4; i++ {
		r.append(1, 10_000+int64(i)*2000, 2000, testFragment(uint32(i+1), uint64(i)*180000, uint64(i)*96000))
	}
	for i := 0; i < 3; i++ {
		r.append(2, 100_000+int64(i)*2000, 2000, testFragment(uint32(i+1), uint64(i)*180000, uint64(i)*96000))
	}

	// from the middle of session 1 to the middle of session 2
	res, err := Export(context.Background(), r.dir, 13_000, 102_500, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Files) != 2 {
		t.Fatalf("files = %v", res.Files)
	}

	data, err := os.ReadFile(res.Files[0])
	if err != nil {
		t.Fatal(err)
	}
	init := testInit()
	if dur, _ := ProbeDurationMs(res.Files[0]); dur != 3*2000 {
		t.Fatalf("duration = %d, want 6000", dur)
	}
	frags := data[len(init):]
	var times []map[uint32]uint64
	var seqs []uint32
	for len(frags) > 0 {
		moof := boxes(frags, 0, len(frags))
		if len(moof) < 2 {
			t.Fatal("bad fragment layout")
		}
		end := moof[1].end
		times = append(times, fragmentTimes(frags[:end]))
		mfhd, _ := child(frags, moof[0], "mfhd")
		seqs = append(seqs, binary.BigEndian.Uint32(frags[mfhd.payload+4:]))
		frags = frags[end:]
	}
	// session 1 fragments i = 1..3 (12000..18000 overlaps 13000+), rebased to start at 0
	if len(times) != 3 || times[0][1] != 0 || times[0][2] != 0 || times[1][1] != 180000 || times[2][2] != 2*96000 {
		t.Fatalf("times = %v", times)
	}
	if seqs[0] != 1 || seqs[2] != 3 {
		t.Fatalf("seqs = %v", seqs)
	}
}

func TestExportSkipsOverwrittenFragment(t *testing.T) {
	r := newTestRing(t, 1<<20)
	r.session(1)
	for i := 0; i < 3; i++ {
		r.append(1, int64(i)*2000+1, 2000, testFragment(uint32(i+1), uint64(i)*180000, 0))
	}
	// corrupt the payload of the first record (as if the game overwrote it mid-export)
	if _, err := r.f.WriteAt([]byte("XXXX"), int64(ringHeaderSize+recordHeaderSize+20)); err != nil {
		t.Fatal(err)
	}
	res, err := Export(context.Background(), r.dir, 0, 10_000, nil)
	if err != nil {
		t.Fatal(err)
	}
	if res.Skipped != 1 || len(res.Files) != 1 {
		t.Fatalf("res = %+v", res)
	}
}

func TestCapacityMatchesMod(t *testing.T) {
	// 12000 kbps + audio, 120 min: (12192 * 1000 / 8) * 7200 * 1.2, 64 KB aligned
	got := CapacityFor(12000, true, 120)
	if got%0x10000 != 0 || got < 13_167_360_000 || got > 13_167_360_000+0x10000 {
		t.Fatalf("capacity = %d", got)
	}
	if CapacityFor(500, false, 1) != 64*1024*1024 {
		t.Fatal("minimum capacity not applied")
	}
}

func TestNoRing(t *testing.T) {
	info, err := ReadRingInfo(t.TempDir())
	if err != nil || info.Exists {
		t.Fatalf("info = %+v, err = %v", info, err)
	}
	list, err := ListRecordings(filepath.Join(t.TempDir(), "missing"))
	if err != nil || len(list) != 0 {
		t.Fatalf("list = %v, err = %v", list, err)
	}
}

// Rebasing must remove the same amount of time from every track, otherwise an
// export from the middle of the buffer shifts the audio against the video.
func TestCommonShiftKeepsTracksInSync(t *testing.T) {
	first := map[uint32]uint64{1: 900_000, 2: 480_512} // video 10 s @ 90 kHz, audio 10.0107 s @ 48 kHz
	shift := commonShift(first, map[uint32]uint32{1: 90000, 2: 48000})
	if shift[1] != 900_000 || shift[2] != 480_000 {
		t.Fatalf("shift = %v", shift)
	}
	// audio keeps its 512-sample (10.7 ms) offset relative to the video
	if first[2]-shift[2] != 512 {
		t.Fatal("audio offset lost")
	}
}

func TestTrackTimescales(t *testing.T) {
	trak := func(id, ts uint32) []byte {
		tkhd := make([]byte, 84)
		binary.BigEndian.PutUint32(tkhd[12:], id)
		mdhd := make([]byte, 24)
		binary.BigEndian.PutUint32(mdhd[12:], ts)
		return mkBox("trak", mkBox("tkhd", tkhd), mkBox("mdia", mkBox("mdhd", mdhd)))
	}
	init := mkBox("moov", trak(1, 90000), trak(2, 48000))
	got := trackTimescales(init)
	if got[1] != 90000 || got[2] != 48000 {
		t.Fatalf("timescales = %v", got)
	}
}

func TestPreviewVirtualFile(t *testing.T) {
	r := newTestRing(t, 1<<20)
	r.session(7)
	for i := 0; i < 3; i++ {
		r.append(7, 50_000+int64(i)*2000, 2000, testFragment(uint32(i+1), 900_000+uint64(i)*180000, 480_000+uint64(i)*96000))
	}
	p, err := OpenPreview(r.dir, 7)
	if err != nil {
		t.Fatal(err)
	}
	defer p.Close()
	if p.StartMs != 50_000 || p.DurMs != 6000 {
		t.Fatalf("start %d dur %d", p.StartMs, p.DurMs)
	}

	// read the whole virtual file in odd-sized chunks, as a player would
	all := make([]byte, 0, p.Size())
	buf := make([]byte, 37)
	for off := int64(0); off < p.Size(); {
		n, err := p.ReadAt(buf, off)
		all = append(all, buf[:n]...)
		off += int64(n)
		if err != nil && off < p.Size() {
			t.Fatal(err)
		}
	}
	top := boxes(all, 0, len(all))
	var types []string
	for _, b := range top {
		types = append(types, b.typ)
	}
	want := "ftyp moov sidx moof mdat moof mdat moof mdat"
	if got := strings.Join(types, " "); got != want {
		t.Fatalf("layout %q, want %q", got, want)
	}
	// sidx: 3 references whose sizes match each moof+mdat pair
	sidx := top[2]
	if binary.BigEndian.Uint16(all[sidx.payload+22:]) != 3 {
		t.Fatal("reference_count")
	}
	for i := 0; i < 3; i++ {
		ref := all[sidx.payload+24+12*i:]
		size := int(binary.BigEndian.Uint32(ref) & 0x7FFFFFFF)
		frag := top[3+2*i].end - top[3+2*i].start + top[4+2*i].end - top[4+2*i].start
		if size != frag {
			t.Fatalf("ref %d size %d, fragment %d", i, size, frag)
		}
	}
	// fragments are rebased: the first starts at 0 on both tracks
	if ft := fragmentTimes(all[top[3].start:top[4].end]); ft[1] != 0 || ft[2] != 0 {
		t.Fatalf("first fragment times %v", ft)
	}
}
