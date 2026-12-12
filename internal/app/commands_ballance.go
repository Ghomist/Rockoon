package app

import (
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	wailsRuntime "github.com/wailsapp/wails/v2/pkg/runtime"

	"rockoon/internal/ballance"
	"rockoon/internal/netcfg"
)

type BrpImportProgressPayload struct {
	ID         string `json:"id"`
	Phase      string `json:"phase"`
	Percent    uint64 `json:"percent"`
	Downloaded uint64 `json:"downloaded"`
	Total      uint64 `json:"total"`
}

type BrpImportCompletePayload struct {
	ID       string                     `json:"id"`
	Success  bool                       `json:"success"`
	Error    *string                    `json:"error,omitempty"`
	Manifest *ballance.BrpInstallResult `json:"manifest,omitempty"`
}

func (a *App) ReadOptions(path string) (ballance.BallanceOptions, error) {
	return ballance.ReadOptions(path)
}

func (a *App) SaveOptions(path string, options ballance.BallanceOptions) error {
	return ballance.SaveOptions(path, options)
}

func (a *App) ReadLaunchConfig(path string) (map[string]map[string]string, error) {
	return ballance.ReadLaunchConfig(path)
}

func (a *App) SaveLaunchConfig(path string, config map[string]map[string]string) error {
	return ballance.SaveLaunchConfig(path, config)
}

func (a *App) ReadModConfig(path string) (ballance.ModConfig, error) {
	return ballance.ReadModConfig(path)
}

func (a *App) SaveModConfig(path string, config ballance.ModConfig) error {
	return ballance.SaveModConfig(path, config)
}

func (a *App) GameComponents(instancePath string) ballance.GameComponents {
	return ballance.DetectComponents(instancePath)
}

func (a *App) ValidateBrp(archivePath, instancePath string) (ballance.BrpInfo, error) {
	return ballance.ValidateBrp(archivePath, instancePath)
}

func (a *App) ImportBrp(archivePath, instancePath, skyLetter string) (ballance.BrpInstallResult, error) {
	return ballance.InstallBrp(archivePath, instancePath, skyLetter)
}

func (a *App) StartBrpImport(url, instancePath, skyLetter string) (string, error) {
	id := fmt.Sprintf("%x", time.Now().UnixNano())
	flag := &atomic.Bool{}
	a.brpCancelMu.Lock()
	a.brpCancels[id] = flag
	a.brpCancelMu.Unlock()

	go func() {
		res := a.downloadAndInstallBrp(id, url, instancePath, skyLetter, flag)
		a.brpCancelMu.Lock()
		delete(a.brpCancels, id)
		a.brpCancelMu.Unlock()
		if a.ctx != nil {
			wailsRuntime.EventsEmit(a.ctx, "brp-import:complete", res)
		}
	}()
	return id, nil
}

func (a *App) CancelBrpImport(id string) {
	a.brpCancelMu.Lock()
	if flag, ok := a.brpCancels[id]; ok {
		flag.Store(true)
	}
	a.brpCancelMu.Unlock()
}

func (a *App) downloadAndInstallBrp(id, url, instancePath, skyLetter string, cancel *atomic.Bool) BrpImportCompletePayload {
	fail := func(msg string) BrpImportCompletePayload {
		return BrpImportCompletePayload{ID: id, Success: false, Error: &msg}
	}

	ext := "brp"
	cleanURL := strings.SplitN(url, "?", 2)[0]
	if idx := strings.LastIndexByte(cleanURL, '.'); idx != -1 {
		e := strings.ToLower(cleanURL[idx+1:])
		if e == "brp" || e == "zip" {
			ext = e
		}
	}
	tmp := filepath.Join(os.TempDir(), fmt.Sprintf("rockoon-brp-%s.%s", id, ext))

	tr := newTransfer(cancel)
	defer tr.close()
	failTransfer := func(err error) BrpImportCompletePayload {
		os.Remove(tmp)
		if tr.cancelled() {
			return fail("Download cancelled")
		}
		return fail(fmt.Sprintf("下载失败：%v", tr.cause(err)))
	}

	resp, err := tr.get(netcfg.ClientFor(netcfg.Current(), 30*time.Second, 30*time.Second), url, nil)
	if err != nil {
		return failTransfer(err)
	}
	defer resp.Body.Close()
	// A 404 / 502 page is not a package: say so instead of a cryptic zip error.
	if err := checkStatus(resp); err != nil {
		return failTransfer(err)
	}

	var total uint64
	if cl := resp.Header.Get("Content-Length"); cl != "" {
		if n, err := strconv.ParseUint(cl, 10, 64); err == nil {
			total = n
		}
	}

	f, err := os.Create(tmp)
	if err != nil {
		return fail(fmt.Sprintf("Cannot create temp file: %v", err))
	}

	buf := make([]byte, 32*1024)
	var downloaded uint64
	lastEmit := time.Now()
	for {
		n, readErr := resp.Body.Read(buf)
		if n > 0 {
			tr.touch()
			if _, wErr := f.Write(buf[:n]); wErr != nil {
				f.Close()
				os.Remove(tmp)
				return fail(fmt.Sprintf("写入临时文件失败：%v", wErr))
			}
			downloaded += uint64(n)
			if time.Since(lastEmit) >= 100*time.Millisecond && a.ctx != nil {
				var percent uint64
				if total > 0 {
					percent = downloaded * 100 / total
				}
				wailsRuntime.EventsEmit(a.ctx, "brp-import:progress", BrpImportProgressPayload{
					ID:         id,
					Phase:      "downloading",
					Percent:    percent,
					Downloaded: downloaded,
					Total:      total,
				})
				lastEmit = time.Now()
			}
		}
		if readErr == io.EOF {
			break
		}
		if readErr != nil {
			f.Close()
			return failTransfer(readErr)
		}
	}
	f.Close()
	if total > 0 && downloaded < total {
		os.Remove(tmp)
		return fail(fmt.Sprintf("下载不完整：%d/%d 字节", downloaded, total))
	}
	if total == 0 {
		total = downloaded
	}

	if a.ctx != nil {
		wailsRuntime.EventsEmit(a.ctx, "brp-import:progress", BrpImportProgressPayload{
			ID:         id,
			Phase:      "importing",
			Percent:    100,
			Downloaded: total,
			Total:      total,
		})
	}

	if cancel.Load() {
		os.Remove(tmp)
		return fail("Download cancelled")
	}

	res, err := ballance.InstallBrp(tmp, instancePath, skyLetter)
	os.Remove(tmp)
	if err != nil {
		return fail(fmt.Sprintf("Import failed: %v", err))
	}
	return BrpImportCompletePayload{
		ID:       id,
		Success:  true,
		Manifest: &res,
	}
}
