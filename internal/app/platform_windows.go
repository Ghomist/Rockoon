//go:build windows

package app

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"rockoon/internal/win32"
)

func platformAppDir() (string, error) {
	exe, err := os.Executable()
	if err != nil {
		return "", err
	}
	return filepath.Dir(exe), nil
}

func platformIsPortable() bool {
	exe, err := os.Executable()
	if err != nil {
		return false
	}
	// Never overwrite wails dev temporary binary
	if strings.HasSuffix(strings.ToLower(filepath.Base(exe)), "-dev.exe") {
		return false
	}
	return true
}

func platformRestartApp() error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	pid := os.Getpid()
	escapedExe := strings.ReplaceAll(exe, "'", "''")
	psScript := fmt.Sprintf(
		"Wait-Process -Id %d -Timeout 10 -ErrorAction SilentlyContinue; Start-Process -FilePath '%s'",
		pid, escapedExe,
	)
	cmd := exec.Command("powershell.exe", "-NoProfile", "-WindowStyle", "Hidden", "-Command", psScript)
	cmd.Dir = filepath.Dir(exe)
	win32.HideWindow(cmd)
	if err := cmd.Start(); err != nil {
		fallback := exec.Command("cmd", "/c", fmt.Sprintf(`ping -n 2 127.0.0.1 >nul & start "" "%s"`, exe))
		fallback.Dir = filepath.Dir(exe)
		win32.HideWindow(fallback)
		if err2 := fallback.Start(); err2 != nil {
			return err2
		}
	}
	os.Exit(0)
	return nil
}

func platformOpenInExplorer(path string) error {
	st, err := os.Stat(path)
	arg := "/select,"
	if err == nil && st.IsDir() {
		arg = "/e,"
	}
	return exec.Command("explorer.exe", arg, path).Start()
}

func platformOpenPath(path string) error {
	if st, err := os.Stat(path); err == nil && st.IsDir() {
		return platformOpenInExplorer(path)
	}
	return exec.Command("explorer.exe", path).Start()
}

func platformCommonDirs() []string {
	dirs := make([]string, 0)
	if v := os.Getenv("LocalAppData"); v != "" {
		dirs = append(dirs, filepath.Join(v, "Programs"))
	}
	if v := os.Getenv("ProgramFiles"); v != "" {
		dirs = append(dirs, v)
	}
	if v := os.Getenv("ProgramFiles(x86)"); v != "" {
		dirs = append(dirs, v)
	}
	if home, err := os.UserHomeDir(); err == nil {
		dirs = append(dirs, filepath.Join(home, "Downloads"))
		dirs = append(dirs, filepath.Join(home, "Desktop"))
	}
	for drive := 'A'; drive <= 'Z'; drive++ {
		root := fmt.Sprintf(`%c:\`, drive)
		if _, err := os.Stat(root); err == nil {
			dirs = append(dirs, root)
		}
	}
	return dirs
}

func platformBlenderCandidates() []string {
	var candidates []string
	for _, d := range win32.BlenderRegistryInstallDirs() {
		candidates = append(candidates, filepath.Join(d, "blender.exe"))
	}
	for _, envVar := range []string{"ProgramFiles", "ProgramFiles(x86)"} {
		if pf := os.Getenv(envVar); pf != "" {
			base := filepath.Join(pf, "Blender Foundation")
			if entries, err := os.ReadDir(base); err == nil {
				for _, e := range entries {
					candidates = append(candidates, filepath.Join(base, e.Name(), "blender.exe"))
				}
			}
			candidates = append(candidates, filepath.Join(pf, "Steam", "steamapps", "common", "Blender", "blender.exe"))
		}
	}
	for _, d := range filepath.SplitList(os.Getenv("PATH")) {
		if d != "" {
			candidates = append(candidates, filepath.Join(d, "blender.exe"))
		}
	}
	return candidates
}

func platformBbpKeyword() string {
	return "windows"
}

func platformExtraLogs() []GameLogSource {
	return nil
}

func platformTrash(path string) error {
	return win32.MoveToRecycleBin(path)
}
