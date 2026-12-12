package app

import (
	"archive/zip"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	wailsRuntime "github.com/wailsapp/wails/v2/pkg/runtime"

	"rockoon/internal/fsutil"
	"rockoon/internal/netcfg"
)

type GameInstallProgressPayload struct {
	ID         string `json:"id"`
	Phase      string `json:"phase"`
	Percent    uint64 `json:"percent"`
	Downloaded uint64 `json:"downloaded"`
	Total      uint64 `json:"total"`
}

type GameInstallCompletePayload struct {
	ID      string  `json:"id"`
	Success bool    `json:"success"`
	Error   *string `json:"error,omitempty"`
	Target  *string `json:"target,omitempty"`
}

func (a *App) StartGameInstall(url string, expectedSha256 string, targetDir string) (string, error) {
	id := fmt.Sprintf("game-%d-%d", os.Getpid(), time.Now().UnixNano())
	flag := &atomic.Bool{}
	a.gameCancelMu.Lock()
	a.gameCancels[id] = flag
	a.gameCancelMu.Unlock()

	go func() {
		res := a.installGame(id, url, expectedSha256, targetDir, flag)
		a.gameCancelMu.Lock()
		delete(a.gameCancels, id)
		a.gameCancelMu.Unlock()
		if a.ctx != nil {
			wailsRuntime.EventsEmit(a.ctx, "game-install:complete", res)
		}
	}()
	return id, nil
}

func (a *App) StartPatchInstall(url string, targetDir string, stripTopLevel bool) (string, error) {
	id := fmt.Sprintf("game-%d-%d", os.Getpid(), time.Now().UnixNano())
	flag := &atomic.Bool{}
	a.gameCancelMu.Lock()
	a.gameCancels[id] = flag
	a.gameCancelMu.Unlock()

	go func() {
		res := a.downloadAndExtractPatch(id, url, targetDir, flag, stripTopLevel)
		a.gameCancelMu.Lock()
		delete(a.gameCancels, id)
		a.gameCancelMu.Unlock()
		if a.ctx != nil {
			wailsRuntime.EventsEmit(a.ctx, "game-install:complete", res)
		}
	}()
	return id, nil
}

func (a *App) CancelGameInstall(id string) {
	a.gameCancelMu.Lock()
	if flag, ok := a.gameCancels[id]; ok {
		flag.Store(true)
	}
	a.gameCancelMu.Unlock()
}

func (a *App) emitGameProgress(id, phase string, percent, downloaded, total uint64) {
	if a.ctx == nil {
		return
	}
	wailsRuntime.EventsEmit(a.ctx, "game-install:progress", GameInstallProgressPayload{
		ID:         id,
		Phase:      phase,
		Percent:    percent,
		Downloaded: downloaded,
		Total:      total,
	})
}

func gameFail(id, msg string) GameInstallCompletePayload {
	return GameInstallCompletePayload{ID: id, Success: false, Error: &msg}
}

func percentOf(done, total uint64) uint64 {
	if total == 0 {
		return 0
	}
	if done > total {
		done = total
	}
	p := done * 100 / total
	if p > 100 {
		return 100
	}
	return p
}

func parseContentRange(val string) (start, total uint64, ok bool) {
	rest, found := strings.CutPrefix(strings.TrimSpace(val), "bytes")
	if !found {
		return 0, 0, false
	}
	rest = strings.TrimSpace(rest)
	slash := strings.LastIndexByte(rest, '/')
	if slash == -1 {
		return 0, 0, false
	}
	rng := rest[:slash]
	totStr := strings.TrimSpace(rest[slash+1:])
	dash := strings.IndexByte(rng, '-')
	if dash == -1 {
		return 0, 0, false
	}
	s, err := strconv.ParseUint(strings.TrimSpace(rng[:dash]), 10, 64)
	if err != nil {
		return 0, 0, false
	}
	t, _ := strconv.ParseUint(totStr, 10, 64)
	return s, t, true
}

func (a *App) downloadResumable(id, targetURL, tmp string, cancel *atomic.Bool) (uint64, uint64, error) {
	client := netcfg.ClientFor(netcfg.Current(), 30*time.Second, 15*time.Second)

	const maxAttempts = 8
	const maxIdleRounds = 2

	var downloaded uint64
	var total uint64
	lastEmit := time.Now()
	var idleRounds uint32
	lastErr := "下载失败"

	for attempt := 1; attempt <= maxAttempts; attempt++ {
		if cancel.Load() {
			return 0, 0, fmt.Errorf("已取消")
		}
		before := downloaded
		err := a.downloadAttempt(id, client, targetURL, tmp, cancel, &downloaded, &total, &lastEmit)
		if err == nil {
			a.emitGameProgress(id, "downloading", percentOf(downloaded, total), downloaded, total)
			return downloaded, total, nil
		}
		if errors.Is(err, errTransferCancelled) {
			return 0, 0, fmt.Errorf("已取消")
		}
		var status httpStatusError
		if errors.As(err, &status) && !status.retryable() {
			return 0, 0, status
		}
		lastErr = err.Error()
		if downloaded > before {
			idleRounds = 0
		} else {
			idleRounds++
		}
		if idleRounds >= maxIdleRounds && attempt >= 3 {
			break
		}
		if attempt < maxAttempts {
			time.Sleep(time.Duration(500*attempt) * time.Millisecond)
		}
	}
	return 0, 0, fmt.Errorf("%s", lastErr)
}

// downloadAttempt runs one request, resuming at *downloaded when the server
// honours Range. Returns nil once the file is complete.
func (a *App) downloadAttempt(id string, client *http.Client, targetURL, tmp string, cancel *atomic.Bool, downloaded, total *uint64, lastEmit *time.Time) error {
	tr := newTransfer(cancel)
	defer tr.close()

	header := http.Header{}
	if *downloaded > 0 {
		header.Set("Range", fmt.Sprintf("bytes=%d-", *downloaded))
	}
	resp, err := tr.get(client, targetURL, header)
	if err != nil {
		return fmt.Errorf("连接下载站失败：%w", tr.cause(err))
	}
	defer resp.Body.Close()
	if err := checkStatus(resp); err != nil {
		return err
	}

	crStart, crTotal, crOK := parseContentRange(resp.Header.Get("Content-Range"))
	resuming := resp.StatusCode == http.StatusPartialContent && crOK && *downloaded > 0 && crStart == *downloaded

	var f *os.File
	if resuming {
		f, err = os.OpenFile(tmp, os.O_WRONLY|os.O_APPEND, 0o644)
	} else {
		*downloaded = 0
		f, err = os.Create(tmp)
	}
	if err != nil {
		return fmt.Errorf("无法写入临时文件：%v", err)
	}
	defer f.Close()

	if *total == 0 {
		if crOK && crTotal > 0 {
			*total = crTotal
		} else if cl := resp.Header.Get("Content-Length"); cl != "" {
			if n, err := strconv.ParseUint(cl, 10, 64); err == nil && n > 0 {
				*total = n + *downloaded
			}
		}
	}

	buf := make([]byte, 64*1024)
	for {
		n, rErr := resp.Body.Read(buf)
		if n > 0 {
			tr.touch()
			if _, wErr := f.Write(buf[:n]); wErr != nil {
				return fmt.Errorf("写入临时文件失败：%v", wErr)
			}
			*downloaded += uint64(n)
			if time.Since(*lastEmit) >= 100*time.Millisecond {
				a.emitGameProgress(id, "downloading", percentOf(*downloaded, *total), *downloaded, *total)
				*lastEmit = time.Now()
			}
		}
		if rErr == io.EOF {
			break
		}
		if rErr != nil {
			if tr.cancelled() {
				return errTransferCancelled
			}
			return fmt.Errorf("下载中断（已下载 %d 字节）：%v", *downloaded, tr.cause(rErr))
		}
	}
	if *total > 0 && *downloaded < *total {
		return fmt.Errorf("下载不完整：%d/%d 字节", *downloaded, *total)
	}
	return nil
}

func sha256File(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	buf := make([]byte, 256*1024)
	if _, err := io.CopyBuffer(h, f, buf); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

func (a *App) installGame(id, url, wantSha256, targetDir string, cancel *atomic.Bool) GameInstallCompletePayload {
	if err := os.MkdirAll(targetDir, 0o755); err != nil {
		return gameFail(id, fmt.Sprintf("无法创建目标文件夹：%v", err))
	}
	tmp := filepath.Join(os.TempDir(), fmt.Sprintf("rockoon-game-%s.zip", id))
	a.emitGameProgress(id, "connecting", 0, 0, 0)
	if _, _, err := a.downloadResumable(id, url, tmp, cancel); err != nil {
		os.Remove(tmp)
		return gameFail(id, err.Error())
	}
	if want := strings.TrimSpace(wantSha256); want != "" {
		got, err := sha256File(tmp)
		if err != nil {
			os.Remove(tmp)
			return gameFail(id, fmt.Sprintf("无法校验下载的游戏包：%v", err))
		}
		if !strings.EqualFold(got, want) {
			os.Remove(tmp)
			return gameFail(id, "下载的游戏包校验不通过（文件不完整或被篡改），请重试")
		}
	}

	a.emitGameProgress(id, "importing", 0, 0, 0)
	lastEmit := time.Now()
	var done, total uint64
	cancelled, err := extractZipWith(tmp, targetDir, false, cancel, func(proc, all uint64) {
		done = proc
		total = all
		if time.Since(lastEmit) >= 100*time.Millisecond || proc >= all {
			a.emitGameProgress(id, "importing", percentOf(proc, all), proc, all)
			lastEmit = time.Now()
		}
	})
	os.Remove(tmp)
	if err != nil {
		return gameFail(id, fmt.Sprintf("解压失败：%v", err))
	}
	if cancelled {
		return gameFail(id, "已取消")
	}

	if _, err := os.Stat(filepath.Join(targetDir, "Bin", "Player.exe")); err != nil {
		return gameFail(id, "游戏包解压后没找到 Bin/Player.exe，可能不是原版游戏包")
	}
	if total < done {
		total = done
	}
	a.emitGameProgress(id, "done", 100, done, total)
	return GameInstallCompletePayload{
		ID:      id,
		Success: true,
		Target:  &targetDir,
	}
}

func (a *App) downloadAndExtractPatch(id, url, targetDir string, cancel *atomic.Bool, stripTopLevel bool) GameInstallCompletePayload {
	if err := os.MkdirAll(targetDir, 0o755); err != nil {
		return gameFail(id, fmt.Sprintf("无法创建目标文件夹：%v", err))
	}
	tmp := filepath.Join(os.TempDir(), fmt.Sprintf("rockoon-game-%s.zip", id))
	a.emitGameProgress(id, "connecting", 0, 0, 0)
	downloaded, total, err := a.downloadResumable(id, url, tmp, cancel)
	if err != nil {
		os.Remove(tmp)
		return gameFail(id, err.Error())
	}

	a.emitGameProgress(id, "importing", 100, downloaded, total)
	cancelled, err := extractZipWith(tmp, targetDir, stripTopLevel, cancel, func(uint64, uint64) {})
	os.Remove(tmp)
	if err != nil {
		return gameFail(id, fmt.Sprintf("解压失败：%v", err))
	}
	if cancelled {
		return gameFail(id, "已取消")
	}
	a.emitGameProgress(id, "done", 100, downloaded, downloaded)
	return GameInstallCompletePayload{
		ID:      id,
		Success: true,
		Target:  &targetDir,
	}
}

// extractZipWith extracts archivePath into target. Files are staged next to
// their destinations and swapped in only after the whole archive extracted, so
// a cancel or an error leaves the folder exactly as it was (overwritten files
// included). Returns cancelled=true when the cancel flag stopped it.
func extractZipWith(archivePath, target string, stripTopLevel bool, cancel *atomic.Bool, progress func(uint64, uint64)) (bool, error) {
	zr, err := zip.OpenReader(archivePath)
	if err != nil {
		return false, err
	}
	defer zr.Close()

	var total uint64
	for _, f := range zr.File {
		if !f.FileInfo().IsDir() {
			total += f.UncompressedSize64
		}
	}

	var stage fsutil.Stage
	defer stage.Abort()
	var processed uint64
	progress(0, total)
	buf := make([]byte, 128*1024)
	isCancelled := func() bool { return cancel != nil && cancel.Load() }

	for _, entry := range zr.File {
		if isCancelled() {
			return true, nil
		}
		raw := strings.ReplaceAll(entry.Name, `\`, "/")
		segs := make([]string, 0)
		for _, s := range strings.Split(raw, "/") {
			if s != "" && s != "." {
				segs = append(segs, s)
			}
		}
		if stripTopLevel && len(segs) > 0 {
			segs = segs[1:]
		}
		outPath := target
		for _, seg := range segs {
			if seg == ".." || strings.Contains(seg, ":") {
				return false, fmt.Errorf("压缩包含非法路径：%s", raw)
			}
			outPath = filepath.Join(outPath, seg)
		}
		if outPath == target {
			continue
		}
		if entry.FileInfo().IsDir() {
			if err := stage.MkdirAll(outPath); err != nil {
				return false, err
			}
			continue
		}
		if err := extractEntry(&stage, entry, outPath, buf, isCancelled, func(n int) {
			processed += uint64(n)
			progress(processed, total)
		}); err != nil {
			if errors.Is(err, errTransferCancelled) {
				return true, nil
			}
			return false, err
		}
	}
	if isCancelled() {
		return true, nil
	}
	if err := stage.Commit(); err != nil {
		return false, err
	}

	if total < processed {
		total = processed
	}
	progress(processed, total)
	return false, nil
}

func extractEntry(stage *fsutil.Stage, entry *zip.File, outPath string, buf []byte, cancelled func() bool, onWrite func(int)) error {
	rc, err := entry.Open()
	if err != nil {
		return err
	}
	defer rc.Close()
	f, err := stage.Create(outPath)
	if err != nil {
		return err
	}
	defer f.Close()
	for {
		if cancelled() {
			return errTransferCancelled
		}
		n, rErr := rc.Read(buf)
		if n > 0 {
			if _, wErr := f.Write(buf[:n]); wErr != nil {
				return wErr
			}
			onWrite(n)
		}
		if rErr == io.EOF {
			return nil
		}
		if rErr != nil {
			return rErr
		}
	}
}
