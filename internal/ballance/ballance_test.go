package ballance

import (
	"archive/zip"
	"bytes"
	"encoding/binary"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestTdbByteCodecBijection(t *testing.T) {
	seen := make(map[byte]bool, 256)
	for i := 0; i < 256; i++ {
		b := byte(i)
		enc := encodeByte(b)
		if seen[enc] {
			t.Fatalf("encodeByte collision at 0x%02x -> 0x%02x", b, enc)
		}
		seen[enc] = true
		if dec := decodeByte(enc); dec != b {
			t.Fatalf("decodeByte(encodeByte(0x%02x)) = 0x%02x", b, dec)
		}
		if re := encodeByte(decodeByte(b)); re != b {
			t.Fatalf("encodeByte(decodeByte(0x%02x)) = 0x%02x", b, re)
		}
	}
}

func TestTdbRoundTrip(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "Database.tdb")

	opts := NewBallanceOptions()
	opts.Volume = 0.736 // should round to 0.74 on write
	opts.SyncToScreen = true
	opts.KeyForward = 17
	opts.KeyBackward = 31
	opts.KeyLeft = 30
	opts.KeyRight = 32
	opts.KeyRotateCam = 42
	opts.KeyLiftCam = 57
	opts.InvertCamRotation = true
	opts.CloudLayer = true
	opts.LastPlayer = "TestPlayer"
	opts.LevelLock[0] = true
	opts.LevelLock[5] = true
	opts.LevelLock[11] = true
	opts.Highscores[0][0] = BallanceHighscore{Player: "Ace", Score: 12345}
	opts.Highscores[12][9] = BallanceHighscore{Player: "End", Score: 99999}

	if err := SaveOptions(path, opts); err != nil {
		t.Fatalf("SaveOptions: %v", err)
	}
	raw1, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("ReadFile: %v", err)
	}

	got, err := ReadOptions(path)
	if err != nil {
		t.Fatalf("ReadOptions: %v", err)
	}
	if got.Volume != 0.74 || !got.SyncToScreen || got.KeyForward != 17 || got.KeyLiftCam != 57 || !got.InvertCamRotation || !got.CloudLayer || got.LastPlayer != "TestPlayer" {
		t.Fatalf("unexpected options: %+v", got)
	}
	if !got.LevelLock[0] || !got.LevelLock[5] || !got.LevelLock[11] || got.LevelLock[1] {
		t.Fatalf("unexpected levelLock: %+v", got.LevelLock)
	}
	if got.Highscores[0][0] != (BallanceHighscore{Player: "Ace", Score: 12345}) {
		t.Fatalf("unexpected highscore[0][0]: %+v", got.Highscores[0][0])
	}
	if got.Highscores[12][9] != (BallanceHighscore{Player: "End", Score: 99999}) {
		t.Fatalf("unexpected highscore[12][9]: %+v", got.Highscores[12][9])
	}

	// Second save must be byte-for-byte identical
	path2 := filepath.Join(dir, "Database2.tdb")
	if err := SaveOptions(path2, got); err != nil {
		t.Fatalf("SaveOptions 2: %v", err)
	}
	raw2, _ := os.ReadFile(path2)
	if !bytes.Equal(raw1, raw2) {
		t.Fatalf("second SaveOptions output differs (%d vs %d bytes)", len(raw1), len(raw2))
	}
}

func TestRealDatabaseTdbIfProvided(t *testing.T) {
	realTdb := os.Getenv("ROCKOON_TEST_TDB")
	if realTdb == "" {
		t.Skip("set ROCKOON_TEST_TDB to run real Database.tdb byte-for-byte test")
	}
	origBytes, err := os.ReadFile(realTdb)
	if err != nil {
		t.Fatalf("read real tdb: %v", err)
	}

	// 1. Low-level TDB load -> dump must be 100% byte-for-byte identical to vanilla Database.tdb
	rawDb := newTdb(realTdb)
	if err := rawDb.load(); err != nil {
		t.Fatalf("tdb.load(real): %v", err)
	}
	tableNames := make([]string, len(rawDb.tables))
	for i, tbl := range rawDb.tables {
		tableNames[i] = tbl.name
	}
	t.Logf("Vanilla Database.tdb tables (%d): %v", len(tableNames), tableNames)

	rawCopy := filepath.Join(t.TempDir(), "RawCopy.tdb")
	rawDb.dbPath = rawCopy
	if err := rawDb.dump(); err != nil {
		t.Fatalf("tdb.dump(real): %v", err)
	}
	rawCopyBytes, err := os.ReadFile(rawCopy)
	if err != nil {
		t.Fatalf("read RawCopy.tdb: %v", err)
	}
	if !bytes.Equal(origBytes, rawCopyBytes) {
		for i := 0; i < len(origBytes) && i < len(rawCopyBytes); i++ {
			if origBytes[i] != rawCopyBytes[i] {
				t.Fatalf("raw TDB round-trip mismatch at byte %d: orig=0x%02x got=0x%02x", i, origBytes[i], rawCopyBytes[i])
			}
		}
		t.Fatalf("raw TDB round-trip length mismatch: orig=%d got=%d", len(origBytes), len(rawCopyBytes))
	}
	t.Logf("VERIFIED: low-level TDB load->dump is 100%% byte-for-byte identical (%d/%d bytes)", len(rawCopyBytes), len(origBytes))

	// 2. High-level ReadOptions -> SaveOptions -> ReadOptions must preserve every single field
	opts, err := ReadOptions(realTdb)
	if err != nil {
		t.Fatalf("ReadOptions(real): %v", err)
	}
	outPath := filepath.Join(t.TempDir(), "Database.tdb")
	if err := SaveOptions(outPath, opts); err != nil {
		t.Fatalf("SaveOptions(real): %v", err)
	}
	reread, err := ReadOptions(outPath)
	if err != nil {
		t.Fatalf("ReadOptions(written): %v", err)
	}
	b1, _ := json.Marshal(opts)
	b2, _ := json.Marshal(reread)
	if !bytes.Equal(b1, b2) {
		t.Fatalf("high-level options round-trip mismatch:\nwant=%s\ngot=%s", string(b1), string(b2))
	}

	// Verify every table present in vanilla Database.tdb has identical column names/types/values in SaveOptions output
	savedDb := newTdb(outPath)
	if err := savedDb.load(); err != nil {
		t.Fatalf("tdb.load(saved): %v", err)
	}
	for _, origTbl := range rawDb.tables {
		gotTbl, err := savedDb.getTable(origTbl.name)
		if err != nil {
			t.Fatalf("saved DB missing table %s", origTbl.name)
		}
		if len(gotTbl.cols) != len(origTbl.cols) {
			t.Fatalf("table %s col count mismatch: got %d want %d", origTbl.name, len(gotTbl.cols), len(origTbl.cols))
		}
		for ci := range origTbl.cols {
			oc, gc := origTbl.cols[ci], gotTbl.cols[ci]
			if oc.name != gc.name || oc.valueType != gc.valueType || len(oc.values) != len(gc.values) {
				t.Fatalf("table %s col %d schema mismatch: got (%s,%d,%d) want (%s,%d,%d)",
					origTbl.name, ci, gc.name, gc.valueType, len(gc.values), oc.name, oc.valueType, len(oc.values))
			}
			for ri := range oc.values {
				if !bytes.Equal(oc.values[ri].data, gc.values[ri].data) {
					t.Fatalf("table %s col %s row %d value bytes mismatch: got %x want %x",
						origTbl.name, oc.name, ri, gc.values[ri].data, oc.values[ri].data)
				}
			}
		}
	}
	t.Logf("VERIFIED: all %d vanilla tables have 100%% identical schema and value bytes after SaveOptions", len(rawDb.tables))

	// 3. Also verify mutated write + re-read
	opts.Volume = 0.5
	opts.LastPlayer = "RockoonGo"
	opts.LevelLock[3] = true
	opts.Highscores[2][0] = BallanceHighscore{Player: "RockoonGo", Score: 7777}
	mutPath := filepath.Join(t.TempDir(), "Mutated.tdb")
	if err := SaveOptions(mutPath, opts); err != nil {
		t.Fatalf("SaveOptions(mutated): %v", err)
	}
	got2, err := ReadOptions(mutPath)
	if err != nil {
		t.Fatalf("ReadOptions(mutated): %v", err)
	}
	if got2.Volume != 0.5 || got2.LastPlayer != "RockoonGo" || !got2.LevelLock[3] || got2.Highscores[2][0].Score != 7777 {
		t.Fatalf("mutated readback mismatch: %+v", got2)
	}
}

func TestLaunchAndModConfig(t *testing.T) {
	dir := t.TempDir()
	iniPath := filepath.Join(dir, "Player.ini")
	in := map[string]map[string]string{
		"Graphics": {"Width": "1280", "Height": "720", "FullScreen": "0"},
		"Game":     {"SkipOpening": "1"},
	}
	if err := SaveLaunchConfig(iniPath, in); err != nil {
		t.Fatalf("SaveLaunchConfig: %v", err)
	}
	gotIni, err := ReadLaunchConfig(iniPath)
	if err != nil {
		t.Fatalf("ReadLaunchConfig: %v", err)
	}
	if gotIni["Graphics"]["Width"] != "1280" || gotIni["Game"]["SkipOpening"] != "1" {
		t.Fatalf("unexpected ini: %+v", gotIni)
	}

	if realIni := os.Getenv("ROCKOON_TEST_INI"); realIni != "" {
		parsed, err := ReadLaunchConfig(realIni)
		if err != nil {
			t.Fatalf("ReadLaunchConfig(real): %v", err)
		}
		if len(parsed) == 0 {
			t.Fatalf("real Player.ini parsed empty")
		}
	}

	cfgPath := filepath.Join(dir, "Sample.cfg")
	modCfg := ModConfig{
		Categories: map[string]string{"General": "General settings"},
		Entries: map[string][]ConfigEntry{
			"General": {
				{Name: "Enabled", Description: "Enable mod", Datatype: "B", Value: "1"},
				{Name: "Speed", Description: "Speed mult", Datatype: "F", Value: "1.5"},
			},
		},
	}
	if err := SaveModConfig(cfgPath, modCfg); err != nil {
		t.Fatalf("SaveModConfig: %v", err)
	}
	gotMod, err := ReadModConfig(cfgPath)
	if err != nil {
		t.Fatalf("ReadModConfig: %v", err)
	}
	if gotMod.Categories["General"] != "General settings" || len(gotMod.Entries["General"]) != 2 {
		t.Fatalf("unexpected mod config: %+v", gotMod)
	}
}

func makeFakePE(prefix []byte, v [4]uint16) []byte {
	out := append([]byte(nil), prefix...)
	var b [4]byte
	binary.LittleEndian.PutUint32(b[:], 0xFEEF04BD)
	out = append(out, b[:]...)
	binary.LittleEndian.PutUint32(b[:], 0x00010000)
	out = append(out, b[:]...)
	binary.LittleEndian.PutUint32(b[:], (uint32(v[0])<<16)|uint32(v[1]))
	out = append(out, b[:]...)
	binary.LittleEndian.PutUint32(b[:], (uint32(v[2])<<16)|uint32(v[3]))
	out = append(out, b[:]...)
	return append(out, make([]byte, 32)...)
}

func TestDetectComponents(t *testing.T) {
	root := t.TempDir()
	_ = os.MkdirAll(filepath.Join(root, "Bin"), 0o755)
	_ = os.MkdirAll(filepath.Join(root, "BuildingBlocks"), 0o755)
	_ = os.MkdirAll(filepath.Join(root, "ModLoader"), 0o755)

	_ = os.WriteFile(filepath.Join(root, "Bin", "Player.exe"), makeFakePE([]byte("MZ..Player.ini..DisableDithering.."), [4]uint16{0, 3, 8, 0}), 0o644)
	_ = os.WriteFile(filepath.Join(root, "BuildingBlocks", "BMLPlus.dll"), makeFakePE([]byte("MZ"), [4]uint16{0, 3, 14, 0}), 0o644)
	_ = os.WriteFile(filepath.Join(root, "BuildingBlocks", "BML.dll.disable"), makeFakePE([]byte("MZ"), [4]uint16{0, 3, 0, 30}), 0o644)

	c := DetectComponents(root)
	if !c.Player.NewPlayer || !c.Player.RenderOptions || c.Player.Version == nil || *c.Player.Version != "0.3.8" {
		t.Fatalf("unexpected player: %+v", c.Player)
	}
	if c.BMLP == nil || !c.BMLP.Enabled || c.BMLP.Version == nil || *c.BMLP.Version != "0.3.14" {
		t.Fatalf("unexpected bmlp: %+v", c.BMLP)
	}
	if c.BML == nil || c.BML.Enabled || c.BML.Version == nil || *c.BML.Version != "0.3.31" {
		t.Fatalf("unexpected bml: %+v", c.BML)
	}

	// Vanilla Player.exe with same size & version info must NOT be detected as newPlayer
	_ = os.WriteFile(filepath.Join(root, "Bin", "Player.exe"), makeFakePE(make([]byte, 155000), [4]uint16{1, 0, 0, 0}), 0o644)
	c2 := DetectComponents(root)
	if c2.Player.NewPlayer || c2.Player.RenderOptions || c2.Player.Version != nil {
		t.Fatalf("vanilla player misdetected: %+v", c2.Player)
	}
}

func writeZipFiles(t *testing.T, zipPath string, files map[string][]byte) {
	t.Helper()
	f, err := os.Create(zipPath)
	if err != nil {
		t.Fatal(err)
	}
	zw := zip.NewWriter(f)
	for name, data := range files {
		w, err := zw.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write(data); err != nil {
			t.Fatal(err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	_ = f.Close()
}

func TestBrpSkyModAndValidation(t *testing.T) {
	dir := t.TempDir()

	// 1. Sky BRP with placeholder replacement
	skyZip := filepath.Join(dir, "sky.brp")
	writeZipFiles(t, skyZip, map[string][]byte{
		"manifest.json":           []byte(`{"manifest_version":1,"category":"sky","name":"test"}`),
		"content/Sky_X_Back.bmp":  []byte("BM"),
		"content/Sky_X_Down.bmp":  []byte("BM"),
		"content/Sky_X_Front.bmp": []byte("BM"),
		"content/Sky_X_Left.bmp":  []byte("BM"),
		"content/Sky_X_Right.bmp": []byte("BM"),
	})
	inst := filepath.Join(dir, "inst")
	res, err := InstallBrp(skyZip, inst, "l")
	if err != nil {
		t.Fatalf("InstallBrp sky: %v", err)
	}
	if len(res.InstalledPaths) != 5 {
		t.Fatalf("expected 5 files, got %d", len(res.InstalledPaths))
	}
	if _, err := os.Stat(filepath.Join(inst, "Textures", "Sky", "Sky_L_Front.bmp")); err != nil {
		t.Fatalf("expected Sky_L_Front.bmp: %v", err)
	}
	if _, err := InstallBrp(skyZip, inst, "Z"); err == nil || !strings.Contains(err.Error(), "非法") {
		t.Fatalf("expected invalid sky letter error, got %v", err)
	}

	// 1b. 6-face Sky BRP (with optional Up) installs Up, and a subsequent 5-face install deletes it
	skyFullZip := filepath.Join(dir, "sky-full.brp")
	writeZipFiles(t, skyFullZip, map[string][]byte{
		"manifest.json":           []byte(`{"manifest_version":1,"category":"sky","name":"full"}`),
		"content/Sky_X_Back.bmp":  []byte("BM"),
		"content/Sky_X_Down.bmp":  []byte("BM"),
		"content/Sky_X_Front.bmp": []byte("BM"),
		"content/Sky_X_Left.bmp":  []byte("BM"),
		"content/Sky_X_Right.bmp": []byte("BM"),
		"content/Sky_X_Up.bmp":    []byte("BM-UP"),
	})
	fullRes, err := InstallBrp(skyFullZip, inst, "l")
	if err != nil {
		t.Fatalf("InstallBrp 6-face sky: %v", err)
	}
	if len(fullRes.InstalledPaths) != 6 {
		t.Fatalf("expected 6 files, got %d", len(fullRes.InstalledPaths))
	}
	upL := filepath.Join(inst, "Textures", "Sky", "Sky_L_Up.bmp")
	if _, err := os.Stat(upL); err != nil {
		t.Fatalf("expected Sky_L_Up.bmp: %v", err)
	}
	// Also install 6-face to another slot A to verify slot isolation when clearing L
	if _, err := InstallBrp(skyFullZip, inst, "a"); err != nil {
		t.Fatalf("InstallBrp 6-face sky slot A: %v", err)
	}
	upA := filepath.Join(inst, "Textures", "Sky", "Sky_A_Up.bmp")
	if _, err := os.Stat(upA); err != nil {
		t.Fatalf("expected Sky_A_Up.bmp: %v", err)
	}
	// Now install the 5-face skybox onto slot L -> Sky_L_Up.bmp must be deleted, Sky_A_Up.bmp preserved
	if _, err := InstallBrp(skyZip, inst, "l"); err != nil {
		t.Fatalf("InstallBrp 5-face sky over 6-face: %v", err)
	}
	if _, err := os.Stat(upL); !os.IsNotExist(err) {
		t.Fatalf("expected Sky_L_Up.bmp to be removed after 5-face install, stat err=%v", err)
	}
	if _, err := os.Stat(upA); err != nil {
		t.Fatalf("expected Sky_A_Up.bmp to remain intact: %v", err)
	}

	// 2. Mod BRP loader selection & mismatch
	modZip := filepath.Join(dir, "mod.brp")
	writeZipFiles(t, modZip, map[string][]byte{
		"manifest.json":   []byte(`{"manifest_version":1,"category":"mod","name":"dual"}`),
		"content/A.bmod":  []byte("bml"),
		"content/A.bmodp": []byte("bmlp"),
	})
	instBmlp := filepath.Join(dir, "inst-bmlp")
	_ = os.MkdirAll(filepath.Join(instBmlp, "BuildingBlocks"), 0o755)
	_ = os.WriteFile(filepath.Join(instBmlp, "BuildingBlocks", "BMLPlus.dll"), []byte("dll"), 0o644)

	mRes, err := InstallBrp(modZip, instBmlp, "")
	if err != nil {
		t.Fatalf("InstallBrp mod: %v", err)
	}
	if mRes.ModLoader != "bmlp" || mRes.ModVariantMismatch || len(mRes.InstalledPaths) != 1 || !strings.HasSuffix(mRes.InstalledPaths[0], "A.bmodp") {
		t.Fatalf("unexpected mod install result: %+v", mRes)
	}

	// Mismatch case: only .bmod in package, instance has BMLPlus
	onlyBml := filepath.Join(dir, "only-bml.brp")
	writeZipFiles(t, onlyBml, map[string][]byte{
		"manifest.json":  []byte(`{"manifest_version":1,"category":"mod","name":"old"}`),
		"content/O.bmod": []byte("bml"),
	})
	mmRes, err := InstallBrp(onlyBml, instBmlp, "")
	if err != nil || !mmRes.ModVariantMismatch {
		t.Fatalf("expected modVariantMismatch=true, got err=%v res=%+v", err, mmRes)
	}

	// 3. Reject path traversal (V7)
	evilZip := filepath.Join(dir, "evil.brp")
	writeZipFiles(t, evilZip, map[string][]byte{
		"manifest.json":    []byte(`{"manifest_version":1,"category":"x-patch"}`),
		"content/../x.txt": []byte("boom"),
	})
	if _, err := ValidateBrp(evilZip, inst); err == nil || !strings.Contains(err.Error(), "V7") {
		t.Fatalf("expected V7 error, got %v", err)
	}
}

func TestBrpTasInstallsIntoTasDir(t *testing.T) {
	dir := t.TempDir()
	tasZip := filepath.Join(dir, "tas.brp")
	writeZipFiles(t, tasZip, map[string][]byte{
		"manifest.json":     []byte(`{"manifest_version":1,"category":"tas","name":"run"}`),
		"content/SR_01.tas": []byte("tas1"),
		"content/SR_02.tas": []byte("tas2"),
	})
	inst := filepath.Join(dir, "inst")
	res, err := InstallBrp(tasZip, inst, "")
	if err != nil {
		t.Fatalf("InstallBrp tas: %v", err)
	}
	if len(res.InstalledPaths) != 2 || res.TargetDescription != "ModLoader/TAS/" {
		t.Fatalf("unexpected tas install result: %+v", res)
	}
	if b, err := os.ReadFile(filepath.Join(inst, "ModLoader", "TAS", "SR_02.tas")); err != nil || string(b) != "tas2" {
		t.Fatalf("expected ModLoader/TAS/SR_02.tas: %v %q", err, b)
	}

	bad := filepath.Join(dir, "bad.brp")
	writeZipFiles(t, bad, map[string][]byte{
		"manifest.json":     []byte(`{"manifest_version":1,"category":"tas"}`),
		"content/notes.txt": []byte("x"),
	})
	if _, err := ValidateBrp(bad, inst); err == nil || !strings.Contains(err.Error(), "V22") {
		t.Fatalf("expected V22 error, got %v", err)
	}
}
