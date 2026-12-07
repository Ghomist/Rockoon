//go:build !windows

package app

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

func portableManifestName() string {
	return "macos.json"
}

func macUpdateCacheDir() (string, error) {
	base, err := os.UserCacheDir()
	if err != nil || base == "" {
		base = os.TempDir()
	}
	dir := filepath.Join(base, "Rockoon", "updates")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	return dir, nil
}

func stagedUpdatePath(version string) (string, error) {
	dir, err := macUpdateCacheDir()
	if err != nil {
		return "", err
	}
	safeVer := strings.Map(func(r rune) rune {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '.' || r == '-' || r == '_' {
			return r
		}
		return '_'
	}, version)
	return filepath.Join(dir, fmt.Sprintf("rockoon-%s.app.tar.gz", safeVer)), nil
}

func findAppBundle(dir string) (string, bool) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return "", false
	}
	for _, e := range entries {
		if e.IsDir() && strings.HasSuffix(e.Name(), ".app") {
			candidate := filepath.Join(dir, e.Name())
			if st, err := os.Stat(filepath.Join(candidate, "Contents", "MacOS")); err == nil && st.IsDir() {
				return candidate, true
			}
		}
	}
	return "", false
}

func applyStagedUpdate(stagedArchive string) error {
	bundle, ok := macAppBundlePath()
	if !ok {
		return fmt.Errorf("未运行在 .app 应用包中，无法原地升级")
	}
	parentDir := filepath.Dir(bundle)

	// Extract inside the same parent directory so os.Rename is an atomic same-filesystem move.
	stagingDir, err := os.MkdirTemp(parentDir, ".rockoon-update-*")
	if err != nil {
		return fmt.Errorf("无法在应用目录创建临时目录（可能没有写权限）：%v", err)
	}
	cleanupStaging := func() {
		_ = os.RemoveAll(stagingDir)
	}

	out, err := exec.Command("/usr/bin/tar", "-xzf", stagedArchive, "-C", stagingDir).CombinedOutput()
	if err != nil {
		cleanupStaging()
		msg := strings.TrimSpace(string(out))
		if msg == "" {
			msg = err.Error()
		}
		return fmt.Errorf("解压新版本失败：%s", msg)
	}

	newApp, ok := findAppBundle(stagingDir)
	if !ok {
		cleanupStaging()
		return fmt.Errorf("更新包里没有找到有效的 .app 应用包")
	}

	// Clear quarantine attribute so relaunching the updated bundle does not trigger Gatekeeper again.
	_ = exec.Command("/usr/bin/xattr", "-rd", "com.apple.quarantine", newApp).Run()

	backupApp := bundle + ".old"
	_ = os.RemoveAll(backupApp)

	if err := os.Rename(bundle, backupApp); err != nil {
		cleanupStaging()
		return fmt.Errorf("无法替换当前应用（可能没有写权限）：%v", err)
	}
	if err := os.Rename(newApp, bundle); err != nil {
		_ = os.Rename(backupApp, bundle)
		cleanupStaging()
		return fmt.Errorf("升级失败，已回退到原版本：%v", err)
	}
	cleanupStaging()
	_ = os.Remove(stagedArchive)

	// Wait for current PID to exit (releases SingleInstanceLock), clean backup, then launch the new bundle.
	pid := os.Getpid()
	script := fmt.Sprintf(
		`while kill -0 %d 2>/dev/null; do sleep 0.1; done; rm -rf %q; /usr/bin/open -n %q`,
		pid, backupApp, bundle,
	)
	cmd := exec.Command("/bin/sh", "-c", script)
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("新版本已替换，但重启失败：%v", err)
	}
	os.Exit(0)
	return nil
}

func cleanupOldUpdateFiles() {
	if bundle, ok := macAppBundlePath(); ok {
		_ = os.RemoveAll(bundle + ".old")
	}
	if dir, err := macUpdateCacheDir(); err == nil {
		if entries, err := os.ReadDir(dir); err == nil {
			for _, e := range entries {
				if strings.HasSuffix(e.Name(), ".part") {
					_ = os.Remove(filepath.Join(dir, e.Name()))
				}
			}
		}
	}
}
