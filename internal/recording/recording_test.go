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

func testTrak(id, timescale uint32) []byte {
	tkhd := make([]byte, 84)
	binary.BigEndian.PutUint32(tkhd[12:], id)
	mdhd := make([]byte, 24)
	binary.BigEndian.PutUint32(mdhd[12:], timescale)
	return mkBox("trak", mkBox("tkhd", tkhd), mkBox("mdia", mkBox("mdhd", mdhd)))
}

// testInitWidth builds an init segment; width only makes inits differ (another group).
func testInitWidth(width uint32) []byte {
	mehd := mkBox("mehd", []byte{1, 0, 0, 0}, u64(0))
	mvhd := make([]byte, 100)
	binary.BigEndian.PutUint32(mvhd[12:], 1000) // timescale
	binary.BigEndian.PutUint32(mvhd[96:], width)
	return append(mkBox("ftyp", []byte("isom"), u32(0x200)), mkBox("moov",
		mkBox("mvhd", mvhd), testTrak(1, 90000), testTrak(2, 48000),
		mkBox("mvex", mehd))...)
}

func testInit() []byte { return testInitWidth(1024) }

// testFragment: 2 s of video (120 samples x 1500 @ 90 kHz) and 94 AAC frames
// (2.005 s @ 48 kHz: audio runs a little past the video, like the real mux).
func testFragment(seq uint32, videoTime, audioTime uint64) []byte {
	trun := func(n int, dur uint32) []byte {
		b := []byte{0, 0, 1, 0} // flags 0x100: sample duration
		b = append(b, u32(uint32(n))...)
		for i := 0; i < n; i++ {
			b = append(b, u32(dur)...)
		}
		return mkBox("trun", b)
	}
	traf := func(id uint32, t uint64, n int, dur uint32) []byte {
		return mkBox("traf",
			mkBox("tfhd", []byte{0, 2, 0, 0}, u32(id)),
			mkBox("tfdt", []byte{1, 0, 0, 0}, u64(t)),
			trun(n, dur))
	}
	moof := mkBox("moof", mkBox("mfhd", []byte{0, 0, 0, 0}, u32(seq)),
		traf(1, videoTime, 120, 1500), traf(2, audioTime, 94, 1024))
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

func (r *testRing) session(id int64) { r.sessionInit(id, testInit()) }

func (r *testRing) sessionInit(id int64, init []byte) {
	path := filepath.Join(RingDir(r.dir), "sessions", strconv.FormatInt(id, 10)+".init")
	if err := os.WriteFile(path, init, 0o644); err != nil {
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

// readClip reads a virtual file in odd-sized chunks, as a player would.
func readClip(t *testing.T, p *Preview) []byte {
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
	return all
}

func topTypes(data []byte) string {
	var types []string
	for _, b := range boxes(data, 0, len(data)) {
		types = append(types, b.typ)
	}
	return strings.Join(types, " ")
}

// fragTimes lists each moof's per-track tfdt in file order.
func fragTimes(data []byte) []map[uint32]uint64 {
	var out []map[uint32]uint64
	top := boxes(data, 0, len(data))
	for i, b := range top {
		if b.typ == "moof" && i+1 < len(top) {
			out = append(out, fragmentTimes(data[b.start:top[i+1].end]))
		}
	}
	return out
}

// three game sessions with gaps in between: 1 and 2 share the init (one
// continuous video), 3 was recorded at another resolution (its own group).
func stitchedRing(t *testing.T) *testRing {
	r := newTestRing(t, 1<<20)
	r.session(1)
	r.session(2)
	r.sessionInit(3, testInitWidth(1920))
	for i := 0; i < 3; i++ { // session 1: 6 s, media time starts at 10 s
		r.append(1, 10_000+int64(i)*2000, 2000, testFragment(uint32(i+1), 900_000+uint64(i)*180000, 480_000+uint64(i)*96000))
	}
	for i := 0; i < 2; i++ { // session 2: 4 s, an hour later
		r.append(2, 3_600_000+int64(i)*2000, 2000, testFragment(uint32(i+1), uint64(i)*180000, uint64(i)*96000))
	}
	r.append(3, 7_200_000, 2000, testFragment(1, 0, 0)) // session 3: 2 s
	return r
}

func TestSnapshotStitchesSessions(t *testing.T) {
	r := stitchedRing(t)
	s, err := OpenSnapshot(r.dir)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()

	// sessions are laid end to end; each one lasts until its latest track ends
	// (the audio's 94 x 1024 samples = 2.00533 s in the last fragment)
	if len(s.Sessions) != 3 || len(s.Groups) != 2 {
		t.Fatalf("sessions %d groups %d", len(s.Sessions), len(s.Groups))
	}
	if s.Sessions[0].ContentStartMs != 0 || s.Sessions[0].DurationMs != 6005 {
		t.Fatalf("session 1 = %+v", s.Sessions[0])
	}
	if s.Sessions[1].ContentStartMs != 6005 || s.Sessions[1].Group != 0 {
		t.Fatalf("session 2 = %+v", s.Sessions[1])
	}
	if s.Sessions[2].Group != 1 || s.Groups[1].ContentStartMs != s.Sessions[2].ContentStartMs {
		t.Fatalf("session 3 = %+v groups %+v", s.Sessions[2], s.Groups)
	}
	if s.TotalMs != s.Sessions[2].ContentStartMs+s.Sessions[2].DurationMs {
		t.Fatalf("total %d", s.TotalMs)
	}

	// group 0 plays as one video: session 2 continues right after session 1
	p, err := s.Preview(0)
	if err != nil {
		t.Fatal(err)
	}
	all := readClip(t, p)
	if got := topTypes(all); got != "ftyp moov sidx moof mdat moof mdat moof mdat moof mdat moof mdat" {
		t.Fatalf("layout %q", got)
	}
	times := fragTimes(all)
	if times[0][1] != 0 || times[0][2] != 0 {
		t.Fatalf("first fragment %v", times[0])
	}
	// session 2 starts at 6.00533 s on both tracks (no overlap with session 1's audio)
	if v, a := times[3][1], times[3][2]; v != 540_480 || a != 288_256 {
		t.Fatalf("session 2 starts at video %d audio %d", v, a)
	}
	if dur, _ := moovDurationFromBytes(all); dur != 10_005 {
		t.Fatalf("mehd %d", dur)
	}
}

func moovDurationFromBytes(data []byte) (int64, error) {
	for _, b := range boxes(data, 0, len(data)) {
		if b.typ == "moov" {
			return moovDurationMs(data[b.start:b.end]), nil
		}
	}
	return 0, nil
}

func TestExportClipTrimsAndIgnoresEmptyRange(t *testing.T) {
	r := stitchedRing(t)
	s, err := OpenSnapshot(r.dir)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	out := filepath.Join(t.TempDir(), "exports")
	if err := os.MkdirAll(out, 0o755); err != nil {
		t.Fatal(err)
	}

	// from the middle of session 1 to far past the end (the empty part is ignored)
	res, err := s.ExportClip(context.Background(), out, 3000, s.TotalMs+3_600_000, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Files) != 2 {
		t.Fatalf("files %v", res.Files)
	}
	data, _ := os.ReadFile(res.Files[0])
	times := fragTimes(data)
	// session 1 fragments 2-3 (2 s..6 s) + session 2 (2 fragments): rebased to start at 0
	if len(times) != 4 || times[0][1] != 0 || times[0][2] != 0 || times[2][1] != 360_480 {
		t.Fatalf("times %v", times)
	}

	// a range with nothing recorded is an error, not an empty file
	if _, err := s.ExportClip(context.Background(), out, s.TotalMs+1000, s.TotalMs+5000, nil); err == nil {
		t.Fatal("empty range exported")
	}
}

func TestExportClipSkipsOverwrittenFragment(t *testing.T) {
	r := newTestRing(t, 1<<20)
	r.session(1)
	for i := 0; i < 3; i++ {
		r.append(1, int64(i)*2000+1, 2000, testFragment(uint32(i+1), uint64(i)*180000, uint64(i)*96000))
	}
	s, err := OpenSnapshot(r.dir)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	// the game overwrites the second record after the snapshot was taken
	second := int64(ringHeaderSize + 2*recordHeaderSize + len(testFragment(1, 0, 0)) + 20)
	if _, err := r.f.WriteAt([]byte("XXXX"), second); err != nil {
		t.Fatal(err)
	}
	out := t.TempDir()
	res, err := s.ExportClip(context.Background(), out, 0, s.TotalMs, nil)
	if err != nil {
		t.Fatal(err)
	}
	if res.Skipped != 1 || len(res.Files) != 1 {
		t.Fatalf("res %+v", res)
	}
	data, _ := os.ReadFile(res.Files[0])
	// sidx now lists the 2 fragments written, a free box keeps the layout valid
	if got := topTypes(data); got != "ftyp moov sidx free moof mdat moof mdat" {
		t.Fatalf("layout %q", got)
	}
	top := boxes(data, 0, len(data))
	if binary.BigEndian.Uint16(data[top[2].payload+22:]) != 2 {
		t.Fatal("sidx reference_count")
	}
}
