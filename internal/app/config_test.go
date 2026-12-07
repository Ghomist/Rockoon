package app

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestLauncherConfigReadWriteResetAndAtomicOverwrite(t *testing.T) {
	tmpDir := t.TempDir()
	t.Setenv("ROCKOON_CONFIG_DIR", tmpDir)

	a := NewApp(nil)

	gotDir, err := a.GetConfigDir()
	if err != nil {
		t.Fatalf("GetConfigDir: %v", err)
	}
	if gotDir != tmpDir {
		t.Fatalf("GetConfigDir = %q, want %q", gotDir, tmpDir)
	}

	gotPath, err := a.GetConfigPath()
	if err != nil {
		t.Fatalf("GetConfigPath: %v", err)
	}
	wantPath := filepath.Join(tmpDir, "config.json")
	if gotPath != wantPath {
		t.Fatalf("GetConfigPath = %q, want %q", gotPath, wantPath)
	}

	// Missing file returns empty string without error.
	raw, err := a.ReadLauncherConfig()
	if err != nil || raw != "" {
		t.Fatalf("ReadLauncherConfig(missing) = (%q, %v), want (\"\", nil)", raw, err)
	}

	// Invalid JSON must be rejected without writing a file.
	if err := a.WriteLauncherConfig("{not json"); err == nil {
		t.Fatal("expected error for invalid JSON, got nil")
	}
	if _, err := os.Stat(wantPath); !os.IsNotExist(err) {
		t.Fatalf("config.json should not exist after invalid write, stat err=%v", err)
	}

	// Valid JSON writes atomically with trailing newline.
	first := "{\n  \"theme\": \"dark\"\n}"
	if err := a.WriteLauncherConfig(first); err != nil {
		t.Fatalf("WriteLauncherConfig(first): %v", err)
	}
	raw, err = a.ReadLauncherConfig()
	if err != nil {
		t.Fatalf("ReadLauncherConfig(first): %v", err)
	}
	if raw != first+"\n" {
		t.Fatalf("ReadLauncherConfig = %q, want %q", raw, first+"\n")
	}

	// Second write atomically replaces the first and leaves no temp files.
	second := "{\n  \"theme\": \"light\",\n  \"language\": \"zh\"\n}\n"
	if err := a.WriteLauncherConfig(second); err != nil {
		t.Fatalf("WriteLauncherConfig(second): %v", err)
	}
	raw, err = a.ReadLauncherConfig()
	if err != nil {
		t.Fatalf("ReadLauncherConfig(second): %v", err)
	}
	if raw != second {
		t.Fatalf("ReadLauncherConfig(second) = %q, want %q", raw, second)
	}

	entries, err := os.ReadDir(tmpDir)
	if err != nil {
		t.Fatalf("ReadDir: %v", err)
	}
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), ".rockoon-tmp-") {
			t.Fatalf("leftover atomic temp file: %s", e.Name())
		}
	}

	// Reset removes config.json and is idempotent.
	if err := a.ResetLauncherConfig(); err != nil {
		t.Fatalf("ResetLauncherConfig(1): %v", err)
	}
	if err := a.ResetLauncherConfig(); err != nil {
		t.Fatalf("ResetLauncherConfig(2): %v", err)
	}
	raw, err = a.ReadLauncherConfig()
	if err != nil || raw != "" {
		t.Fatalf("ReadLauncherConfig(after reset) = (%q, %v), want (\"\", nil)", raw, err)
	}
}

func TestWriteTextFileAtomicOverwrite(t *testing.T) {
	tmpDir := t.TempDir()
	a := NewApp(nil)
	target := filepath.Join(tmpDir, ".rockoon", "profiles.json")

	if err := a.WriteTextFile(target, "{\"a\":1}\n"); err != nil {
		t.Fatalf("WriteTextFile(1): %v", err)
	}
	if err := a.WriteTextFile(target, "{\"a\":2}\n"); err != nil {
		t.Fatalf("WriteTextFile(2): %v", err)
	}
	got, err := a.ReadTextFile(target)
	if err != nil {
		t.Fatalf("ReadTextFile: %v", err)
	}
	if got != "{\"a\":2}\n" {
		t.Fatalf("ReadTextFile = %q, want %q", got, "{\"a\":2}\n")
	}
	entries, err := os.ReadDir(filepath.Dir(target))
	if err != nil {
		t.Fatalf("ReadDir: %v", err)
	}
	if len(entries) != 1 || entries[0].Name() != "profiles.json" {
		t.Fatalf("unexpected files in .rockoon: %+v", entries)
	}
}
