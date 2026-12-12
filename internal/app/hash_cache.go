package app

import (
	"encoding/json"
	"os"
	"path/filepath"

	"rockoon/internal/fsutil"
)

// The sha256 of every map / mod is cached on disk (keyed by path, invalidated
// by size + modification time), so the update check at startup only hashes
// files that are new or changed instead of every map again.
const hashCacheFileName = "resource-hashes.json"

func hashCachePath() (string, error) {
	dir, err := launcherConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, hashCacheFileName), nil
}

// loadHashCacheLocked reads the cache file once; callers hold hashCacheMu.
func (a *App) loadHashCacheLocked() {
	if a.hashCacheLoaded {
		return
	}
	a.hashCacheLoaded = true
	path, err := hashCachePath()
	if err != nil {
		return
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return
	}
	var stored map[string]hashCacheEntry
	if json.Unmarshal(data, &stored) != nil {
		return // corrupt cache: just rebuild it
	}
	for k, v := range stored {
		if _, ok := a.hashCache[k]; !ok {
			a.hashCache[k] = v
		}
	}
}

// saveHashCache writes the cache back when it changed, dropping entries whose
// file no longer exists.
func (a *App) saveHashCache() {
	a.hashCacheMu.Lock()
	defer a.hashCacheMu.Unlock()
	for k := range a.hashCache {
		if _, err := os.Stat(k); err != nil {
			delete(a.hashCache, k)
			a.hashCacheDirty = true
		}
	}
	if !a.hashCacheDirty {
		return
	}
	path, err := hashCachePath()
	if err != nil {
		return
	}
	data, err := json.Marshal(a.hashCache)
	if err != nil {
		return
	}
	if fsutil.WriteFileAtomic(path, data, 0o644) == nil {
		a.hashCacheDirty = false
	}
}
