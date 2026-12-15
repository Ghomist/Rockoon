package ballance

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const sampleCfg = "# Configuration File for Mod: Ballance TAS - 2.0.0\r\n\r\n# \r\nTAS {\r\n\r\n\t# Enables TAS features.\r\n\tB Enable 1\r\n\r\n\t# Project name\r\n\tS Project\r\n\r\n\t# Title\r\n\tS Title My Great Run\r\n\r\n}\r\n\r\n"

// Values that are empty or contain spaces used to be dropped on save, and the
// header line / order / CRLF were lost.
func TestModConfigRoundTripPreservesFile(t *testing.T) {
	p := filepath.Join(t.TempDir(), "BallanceTAS.cfg")
	if err := os.WriteFile(p, []byte(sampleCfg), 0o644); err != nil {
		t.Fatal(err)
	}
	cfg, err := ReadModConfig(p)
	if err != nil {
		t.Fatal(err)
	}
	got := cfg.Entries["TAS"]
	if len(got) != 3 || got[1].Name != "Project" || got[1].Value != "" || got[2].Value != "My Great Run" {
		t.Fatalf("parse: %+v", got)
	}
	if got[0].Description != "Enables TAS features." {
		t.Fatalf("description: %q", got[0].Description)
	}

	// unchanged save → byte-identical
	if err := SaveModConfig(p, cfg); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(p); string(b) != sampleCfg {
		t.Fatalf("unchanged save rewrote the file:\n%q", b)
	}

	// change one value → only that line changes
	cfg.Entries["TAS"][0].Value = "0"
	cfg.Entries["TAS"][2].Value = "Another Run"
	if err := SaveModConfig(p, cfg); err != nil {
		t.Fatal(err)
	}
	b, _ := os.ReadFile(p)
	want := strings.Replace(strings.Replace(sampleCfg, "B Enable 1", "B Enable 0", 1), "My Great Run", "Another Run", 1)
	if string(b) != want {
		t.Fatalf("patched file:\n%q\nwant\n%q", b, want)
	}
}

// A file that is not in BML's format must not be emptied by a save.
func TestModConfigUnknownFormatUntouched(t *testing.T) {
	p := filepath.Join(t.TempDir(), "other.ini")
	body := "[Section]\nkey=value with spaces\n"
	_ = os.WriteFile(p, []byte(body), 0o644)
	cfg, _ := ReadModConfig(p)
	if err := SaveModConfig(p, cfg); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(p); string(b) != body {
		t.Fatalf("unknown file changed: %q", b)
	}
}

func TestLaunchConfigPatchesInPlace(t *testing.T) {
	p := filepath.Join(t.TempDir(), "Player.ini")
	body := "; Player settings\r\n[Startup]\r\nWidth=1024\r\nHeight=768\r\n\r\n[Graphics]\r\nFullScreen=0\r\n"
	_ = os.WriteFile(p, []byte(body), 0o644)
	cfg, _ := ReadLaunchConfig(p)
	cfg["Startup"]["Width"] = "1920"
	cfg["Startup"]["Bpp"] = "32"
	cfg["New"] = map[string]string{"A": "1"}
	if err := SaveLaunchConfig(p, cfg); err != nil {
		t.Fatal(err)
	}
	b, _ := os.ReadFile(p)
	want := "; Player settings\r\n[Startup]\r\nWidth=1920\r\nHeight=768\r\nBpp=32\r\n\r\n[Graphics]\r\nFullScreen=0\r\n[New]\r\nA=1\r\n"
	if string(b) != want {
		t.Fatalf("got\n%q\nwant\n%q", b, want)
	}
}

// SaveOptions must keep tables it does not manage.
func TestSaveOptionsKeepsUnknownTables(t *testing.T) {
	p := filepath.Join(t.TempDir(), "Database.tdb")
	if err := SaveOptions(p, NewBallanceOptions()); err != nil {
		t.Fatal(err)
	}
	db := newTdb(p)
	if err := db.load(); err != nil {
		t.Fatal(err)
	}
	db.getTableMut("DB_Custom").cols = []vtColumn{{name: "X", valueType: vtTypeInt, values: []vtValue{newVtInt(7)}}}
	if err := db.dump(); err != nil {
		t.Fatal(err)
	}
	opts := NewBallanceOptions()
	opts.Volume = 0.5
	opts.Highscores[0][0] = BallanceHighscore{Player: "A", Score: 42}
	if err := SaveOptions(p, opts); err != nil {
		t.Fatal(err)
	}
	db = newTdb(p)
	if err := db.load(); err != nil {
		t.Fatal(err)
	}
	tb, err := db.getTable("DB_Custom")
	if err != nil || tb.cols[0].values[0].toInt() != 7 {
		t.Fatalf("custom table lost: %v", err)
	}
	got, _ := ReadOptions(p)
	if got.Volume != 0.5 || got.Highscores[0][0].Score != 42 {
		t.Fatalf("options not saved: %+v", got)
	}
}

// Restoring an original sound must work even when the file was deleted, and
// names match case-insensitively.
func TestSoundValidationUsesVanillaManifest(t *testing.T) {
	dir := t.TempDir()
	_ = os.MkdirAll(filepath.Join(dir, "Sounds"), 0o755)
	var anyVanilla string
	for name := range vanillaManifestNames()["Sounds"] {
		anyVanilla = name
		break
	}
	if anyVanilla == "" {
		t.Fatal("manifest has no sounds")
	}
	if err := validateSound([]string{strings.ToUpper(anyVanilla[:1]) + anyVanilla[1:]}, dir); err != nil {
		t.Fatalf("missing vanilla sound rejected: %v", err)
	}
	if err := validateSound([]string{"NotAGameSound.wav"}, dir); err == nil {
		t.Fatal("unknown sound accepted")
	}
}

// Installing a map the user disabled updates the .disable file instead of
// adding an enabled duplicate; no staging leftovers remain.
func TestInstallBrpKeepsDisabledState(t *testing.T) {
	dir := t.TempDir()
	inst := filepath.Join(dir, "game")
	maps := filepath.Join(inst, "ModLoader", "Maps")
	_ = os.MkdirAll(maps, 0o755)
	_ = os.WriteFile(filepath.Join(maps, "Level.nmo.disable"), []byte("old"), 0o644)

	zp := filepath.Join(dir, "map.brp")
	writeZipFiles(t, zp, map[string][]byte{
		"manifest.json":     []byte(`{"manifest_version":1,"category":"map","name":"Level"}`),
		"content/Level.nmo": []byte("new"),
	})
	if _, err := InstallBrp(zp, inst, ""); err != nil {
		t.Fatalf("InstallBrp: %v", err)
	}
	entries, _ := os.ReadDir(maps)
	if len(entries) != 1 || entries[0].Name() != "Level.nmo.disable" {
		names := []string{}
		for _, e := range entries {
			names = append(names, e.Name())
		}
		t.Fatalf("unexpected files: %v", names)
	}
	if b, _ := os.ReadFile(filepath.Join(maps, "Level.nmo.disable")); string(b) != "new" {
		t.Fatalf("disabled map not updated: %q", b)
	}
}

// Entries / categories the file doesn't have yet are added in BML's layout,
// without touching what is already there.
func TestModConfigAppendsMissingEntries(t *testing.T) {
	p := filepath.Join(t.TempDir(), "BallanceTAS.cfg")
	if err := os.WriteFile(p, []byte(sampleCfg), 0o644); err != nil {
		t.Fatal(err)
	}
	cfg, err := ReadModConfig(p)
	if err != nil {
		t.Fatal(err)
	}
	cfg.Entries["TAS"] = append(cfg.Entries["TAS"], ConfigEntry{Name: "Speed", Description: "Speed", Datatype: "F", Value: "1"})
	cfg.Categories["Recording"] = "Game recording"
	cfg.Order = append(cfg.Order, "Recording")
	cfg.Entries["Recording"] = []ConfigEntry{
		{Name: "Mode", Description: "Mode", Datatype: "I", Value: "2"},
		{Name: "OutputDir", Description: "Folder", Datatype: "S", Value: ""},
	}
	if err := SaveModConfig(p, cfg); err != nil {
		t.Fatal(err)
	}
	b, _ := os.ReadFile(p)
	want := strings.Replace(sampleCfg, "}\r\n", "\t# Speed\r\n\tF Speed 1\r\n\r\n}\r\n", 1) +
		"# Game recording\r\nRecording {\r\n\r\n\t# Mode\r\n\tI Mode 2\r\n\r\n\t# Folder\r\n\tS OutputDir\r\n\r\n}\r\n"
	want = strings.Replace(want, "}\r\n\r\n# Game", "}\r\n\r\n# Game", 1)
	if string(b) != want {
		t.Fatalf("got\n%q\nwant\n%q", b, want)
	}

	// reading it back sees every entry; saving again changes nothing
	again, err := ReadModConfig(p)
	if err != nil {
		t.Fatal(err)
	}
	if len(again.Entries["Recording"]) != 2 || len(again.Entries["TAS"]) != 4 {
		t.Fatalf("read back: %+v", again.Entries)
	}
	if err := SaveModConfig(p, again); err != nil {
		t.Fatal(err)
	}
	if b2, _ := os.ReadFile(p); string(b2) != string(b) {
		t.Fatalf("second save changed the file:\n%q", b2)
	}
}
