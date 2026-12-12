package app

import (
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"rockoon/internal/fsutil"
	"strings"
)

const launcherConfigFileName = "config.json"

// launcherConfigDir resolves the OS-standard per-user Rockoon config directory:
//   - Override: $ROCKOON_CONFIG_DIR
//   - Windows:  %APPDATA%\Rockoon
//   - macOS:    ~/Library/Application Support/Rockoon
//   - Linux:    $XDG_CONFIG_HOME/Rockoon (default ~/.config/Rockoon)
func launcherConfigDir() (string, error) {
	if override := strings.TrimSpace(os.Getenv("ROCKOON_CONFIG_DIR")); override != "" {
		return filepath.Clean(override), nil
	}
	if cfgDir, err := os.UserConfigDir(); err == nil && cfgDir != "" {
		return filepath.Join(cfgDir, "Rockoon"), nil
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "", fmt.Errorf("无法定位用户配置目录：%w", err)
	}
	return filepath.Join(home, ".rockoon"), nil
}

func launcherConfigPath() (string, error) {
	dir, err := launcherConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, launcherConfigFileName), nil
}

// GetConfigDir returns the OS-standard directory holding Rockoon's global config.
func (a *App) GetConfigDir() (string, error) {
	dir, err := launcherConfigDir()
	if err != nil {
		return "", err
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	return dir, nil
}

// GetConfigPath returns the absolute path of Rockoon's global config.json.
func (a *App) GetConfigPath() (string, error) {
	return launcherConfigPath()
}

// ReadLauncherConfig reads the global launcher config.json.
// Returns an empty string (with nil error) when the file does not exist yet so
// the frontend can perform a one-time migration from legacy WebView storage.
func (a *App) ReadLauncherConfig() (string, error) {
	path, err := launcherConfigPath()
	if err != nil {
		return "", err
	}
	data, err := os.ReadFile(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return "", nil
		}
		return "", err
	}
	if len(strings.TrimSpace(string(data))) > 0 && !json.Valid(data) {
		// Corrupt (e.g. truncated by a crash): keep it aside instead of letting
		// the defaults silently overwrite the user's settings.
		if moved := fsutil.PreserveCorrupt(path); moved != "" {
			log.Printf("launcher config.json is corrupt, moved to %s", moved)
		}
		return "", nil
	}
	return string(data), nil
}

// WriteLauncherConfig validates and atomically writes the global config.json.
func (a *App) WriteLauncherConfig(content string) error {
	if !json.Valid([]byte(content)) {
		return errors.New("launcher config is not valid JSON")
	}
	path, err := launcherConfigPath()
	if err != nil {
		return err
	}
	if !strings.HasSuffix(content, "\n") {
		content += "\n"
	}
	return writeFileAtomic(path, []byte(content), 0o644)
}

// ResetLauncherConfig deletes the global config.json file (idempotent).
func (a *App) ResetLauncherConfig() error {
	path, err := launcherConfigPath()
	if err != nil {
		return err
	}
	if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}

// ReadLegacyTauriPref attempts a one-time read of Tauri 2.x's WebView2 localStorage
// (`rockoon-pref`) on Windows so 2.x users keep all their settings after upgrading to 3.0.
// Returns an empty string when not found or on non-Windows platforms.
func (a *App) ReadLegacyTauriPref() string {
	return readLegacyTauriPref()
}
