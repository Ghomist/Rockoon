// Package fsutil holds the crash-safe file primitives shared by the backend:
// atomic single-file writes and staged multi-file installs.
package fsutil

import (
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// WriteFileAtomic writes data to a sibling temp file, fsyncs it and renames it
// over path, so a crash or power loss leaves either the old or the new file —
// never a half-written one.
func WriteFileAtomic(path string, data []byte, perm os.FileMode) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, ".rockoon-tmp-*")
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()
	committed := false
	defer func() {
		if !committed {
			_ = os.Remove(tmpPath)
		}
	}()
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	_ = os.Chmod(tmpPath, perm)
	if err := os.Rename(tmpPath, path); err != nil {
		return err
	}
	committed = true
	return nil
}

// PreserveCorrupt renames a file that could not be parsed to
// `<name>.broken-<timestamp>` so that regenerating it never destroys the only
// copy of the user's data. Returns the new path ("" if nothing was moved).
func PreserveCorrupt(path string) string {
	if _, err := os.Stat(path); err != nil {
		return ""
	}
	dst := fmt.Sprintf("%s.broken-%s", path, time.Now().Format("20060102-150405"))
	if err := os.Rename(path, dst); err != nil {
		return ""
	}
	return dst
}

// Stage writes a set of files next to their final location and only swaps them
// in on Commit. Abort (or a failed Commit) removes every temp file and every
// directory the stage created, leaving pre-existing files untouched — so a
// cancelled or broken install never leaves truncated files behind.
type Stage struct {
	files []stagedFile
	dirs  []string // directories created by this stage
}

type stagedFile struct{ tmp, final string }

const partSuffix = ".rockoon-part"

// MkdirAll creates dir (and parents), remembering the ones that did not exist.
func (s *Stage) MkdirAll(dir string) error {
	var missing []string
	for d := filepath.Clean(dir); ; d = filepath.Dir(d) {
		if _, err := os.Stat(d); err == nil {
			break
		}
		missing = append(missing, d)
		if parent := filepath.Dir(d); parent == d {
			break
		}
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	s.dirs = append(s.dirs, missing...)
	return nil
}

// Create opens a temp file that will become final on Commit.
func (s *Stage) Create(final string) (*os.File, error) {
	if err := s.MkdirAll(filepath.Dir(final)); err != nil {
		return nil, err
	}
	tmp := final + partSuffix
	f, err := os.Create(tmp)
	if err != nil {
		return nil, err
	}
	s.files = append(s.files, stagedFile{tmp: tmp, final: final})
	return f, nil
}

// Commit renames every staged file into place. On error the files not yet
// moved are discarded.
func (s *Stage) Commit() error {
	for i, f := range s.files {
		if err := os.Rename(f.tmp, f.final); err != nil {
			s.files = s.files[i:]
			s.Abort()
			return err
		}
	}
	s.files = nil
	s.dirs = nil
	return nil
}

// Abort removes the temp files and the directories this stage created (when
// they are empty).
func (s *Stage) Abort() {
	for _, f := range s.files {
		_ = os.Remove(f.tmp)
	}
	s.files = nil
	// deepest first so parents are empty by the time we reach them
	sort.Slice(s.dirs, func(i, j int) bool {
		return strings.Count(s.dirs[i], string(os.PathSeparator)) >
			strings.Count(s.dirs[j], string(os.PathSeparator))
	})
	for _, d := range s.dirs {
		_ = os.Remove(d) // fails (harmlessly) when not empty
	}
	s.dirs = nil
}
