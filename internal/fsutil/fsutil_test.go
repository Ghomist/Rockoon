package fsutil

import (
	"os"
	"path/filepath"
	"testing"
)

func TestStageAbortRestoresFolder(t *testing.T) {
	dir := t.TempDir()
	keep := filepath.Join(dir, "keep.txt")
	_ = os.WriteFile(keep, []byte("original"), 0o644)

	var s Stage
	f, err := s.Create(keep)
	if err != nil {
		t.Fatal(err)
	}
	_, _ = f.WriteString("half")
	f.Close()
	g, err := s.Create(filepath.Join(dir, "new", "deep", "file.txt"))
	if err != nil {
		t.Fatal(err)
	}
	g.Close()
	s.Abort()

	if b, _ := os.ReadFile(keep); string(b) != "original" {
		t.Fatalf("overwritten file changed: %q", b)
	}
	entries, _ := os.ReadDir(dir)
	if len(entries) != 1 {
		t.Fatalf("leftovers after abort: %d entries", len(entries))
	}
}

func TestStageCommit(t *testing.T) {
	dir := t.TempDir()
	target := filepath.Join(dir, "a", "b.txt")
	var s Stage
	f, _ := s.Create(target)
	_, _ = f.WriteString("done")
	f.Close()
	if err := s.Commit(); err != nil {
		t.Fatal(err)
	}
	s.Abort() // no-op after commit
	if b, _ := os.ReadFile(target); string(b) != "done" {
		t.Fatalf("got %q", b)
	}
}

func TestPreserveCorrupt(t *testing.T) {
	p := filepath.Join(t.TempDir(), "config.json")
	_ = os.WriteFile(p, []byte("{broken"), 0o644)
	moved := PreserveCorrupt(p)
	if moved == "" {
		t.Fatal("not moved")
	}
	if b, _ := os.ReadFile(moved); string(b) != "{broken" {
		t.Fatal("content lost")
	}
}
