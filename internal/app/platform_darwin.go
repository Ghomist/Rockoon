//go:build !windows

package app

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
)

// macAppBundlePath returns the enclosing `.app` bundle path when running inside a macOS app bundle
// (e.g. `/Applications/Rockoon.app/Contents/MacOS/Rockoon` -> `/Applications/Rockoon.app`).
func macAppBundlePath() (string, bool) {
	exe, err := os.Executable()
	if err != nil {
		return "", false
	}
	if resolved, err := filepath.EvalSymlinks(exe); err == nil {
		exe = resolved
	}
	dir := filepath.Dir(exe)
	for i := 0; i < 3; i++ {
		base := filepath.Base(dir)
		if strings.HasSuffix(base, ".app") {
			return dir, true
		}
		if base == "MacOS" || base == "Contents" {
			parent := filepath.Dir(dir)
			if parent == dir {
				break
			}
			dir = parent
			continue
		}
		break
	}
	return "", false
}

func platformAppDir() (string, error) {
	if bundle, ok := macAppBundlePath(); ok {
		return filepath.Dir(bundle), nil
	}
	exe, err := os.Executable()
	if err != nil {
		return "", err
	}
	return filepath.Dir(exe), nil
}

func platformIsPortable() bool {
	if runtime.GOOS != "darwin" {
		return false
	}
	// Enable self-update when running from a packaged `.app` bundle (not `wails dev`).
	bundle, ok := macAppBundlePath()
	if !ok {
		return false
	}
	return !strings.HasSuffix(strings.ToLower(filepath.Base(bundle)), "-dev.app")
}

func platformRestartApp() error {
	pid := os.Getpid()
	if bundle, ok := macAppBundlePath(); ok {
		script := fmt.Sprintf(
			`while kill -0 %d 2>/dev/null; do sleep 0.1; done; /usr/bin/open -n %q`,
			pid, bundle,
		)
		cmd := exec.Command("/bin/sh", "-c", script)
		if err := cmd.Start(); err != nil {
			return err
		}
		os.Exit(0)
		return nil
	}
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	script := fmt.Sprintf(`while kill -0 %d 2>/dev/null; do sleep 0.1; done; %q &`, pid, exe)
	cmd := exec.Command("/bin/sh", "-c", script)
	if err := cmd.Start(); err != nil {
		return err
	}
	os.Exit(0)
	return nil
}

func platformOpenInExplorer(path string) error {
	if runtime.GOOS == "darwin" {
		st, err := os.Stat(path)
		if err == nil && st.IsDir() {
			return exec.Command("/usr/bin/open", path).Start()
		}
		return exec.Command("/usr/bin/open", "-R", path).Start()
	}
	return exec.Command("xdg-open", path).Start()
}

func platformOpenPath(path string) error {
	if runtime.GOOS == "darwin" {
		return exec.Command("/usr/bin/open", path).Start()
	}
	return exec.Command("xdg-open", path).Start()
}

func platformCommonDirs() []string {
	dirs := make([]string, 0)
	if home, err := os.UserHomeDir(); err == nil {
		for _, sub := range []string{"Games", "Downloads", "Desktop", "Documents"} {
			p := filepath.Join(home, sub)
			if st, err := os.Stat(p); err == nil && st.IsDir() {
				dirs = append(dirs, p)
			}
		}
		dirs = append(dirs, home)
	}
	if runtime.GOOS == "darwin" {
		if st, err := os.Stat("/Applications"); err == nil && st.IsDir() {
			dirs = append(dirs, "/Applications")
		}
	}
	return dirs
}

func platformBlenderCandidates() []string {
	var candidates []string
	if runtime.GOOS == "darwin" {
		roots := []string{"/Applications"}
		if home, err := os.UserHomeDir(); err == nil {
			roots = append(roots, filepath.Join(home, "Applications"))
		}
		for _, root := range roots {
			entries, err := os.ReadDir(root)
			if err != nil {
				continue
			}
			for _, e := range entries {
				name := e.Name()
				if strings.HasPrefix(name, "Blender") && strings.HasSuffix(name, ".app") {
					candidates = append(candidates, filepath.Join(root, name))
				}
			}
		}
	}
	for _, d := range filepath.SplitList(os.Getenv("PATH")) {
		if d != "" {
			candidates = append(candidates, filepath.Join(d, "blender"))
		}
	}
	return candidates
}

func platformBbpKeyword() string {
	if runtime.GOOS == "darwin" {
		return "macos"
	}
	return "linux"
}

func platformExtraLogs() []GameLogSource {
	if runtime.GOOS != "darwin" {
		return nil
	}
	p := wineLogPath()
	src := GameLogSource{
		ID:       "wine",
		Name:     "wine.log",
		Category: "wine",
		Path:     p,
		RelPath:  "wine.log",
	}
	if st, err := os.Stat(p); err == nil && !st.IsDir() {
		src.Exists = true
		src.Size = st.Size()
		src.ModTime = st.ModTime().UnixMilli()
	}
	return []GameLogSource{src}
}

// platformTrash moves path into ~/.Trash (renaming on name clashes, like Finder).
func platformTrash(path string) error {
	home, err := os.UserHomeDir()
	if err != nil {
		return err
	}
	trash := filepath.Join(home, ".Trash")
	if err := os.MkdirAll(trash, 0o755); err != nil {
		return err
	}
	base := filepath.Base(path)
	ext := filepath.Ext(base)
	stem := strings.TrimSuffix(base, ext)
	dst := filepath.Join(trash, base)
	for i := 2; ; i++ {
		if _, err := os.Lstat(dst); os.IsNotExist(err) {
			break
		}
		dst = filepath.Join(trash, fmt.Sprintf("%s %d%s", stem, i, ext))
	}
	return os.Rename(path, dst)
}
