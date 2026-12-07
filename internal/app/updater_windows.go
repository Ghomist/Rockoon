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

func portableManifestName() string {
	return "portable.json"
}

func stagedUpdatePath(_ string) (string, error) {
	exe, err := os.Executable()
	if err != nil {
		return "", err
	}
	return exe + ".new", nil
}

func applyStagedUpdate(stagedPath string) error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	oldExe := exe + ".old"
	_ = os.Remove(oldExe)
	if err := os.Rename(exe, oldExe); err != nil {
		return fmt.Errorf("换不掉启动器（可能没有写权限）：%v", err)
	}
	if err := os.Rename(stagedPath, exe); err != nil {
		_ = os.Rename(oldExe, exe)
		return fmt.Errorf("升级失败，已回退到原来的启动器：%v", err)
	}

	// Wait for the current PID to exit (releases Wails SingleInstanceLock immediately) then launch the new exe.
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
		_ = fallback.Start()
	}
	os.Exit(0)
	return nil
}

func cleanupOldUpdateFiles() {
	if exe, err := os.Executable(); err == nil {
		_ = os.Remove(exe + ".old")
		_ = os.Remove(exe + ".new.part")
	}
}
