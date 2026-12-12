//go:build windows

package win32

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

const (
	createNoWindow     = 0x08000000
	highPriorityClass  = 0x00000080
	stillActive        = 259
	seeMaskNoCloseProc = 0x00000040
	seeMaskNoAsync     = 0x00000100
	swShowNormal       = 1
	errorElevationReq  = 740
	errorCancelled     = 1223
)

var (
	procSetPriorityClass = kernel32.NewProc("SetPriorityClass")
	procGetProcessId     = kernel32.NewProc("GetProcessId")
	procShellExecuteExW  = shell32.NewProc("ShellExecuteExW")
)

type shellExecuteInfoW struct {
	cbSize         uint32
	fMask          uint32
	hwnd           uintptr
	lpVerb         *uint16
	lpFile         *uint16
	lpParameters   *uint16
	lpDirectory    *uint16
	nShow          int32
	hInstApp       uintptr
	lpIDList       uintptr
	lpClass        *uint16
	hkeyClass      uintptr
	dwHotKey       uint32
	hIconOrMonitor uintptr
	hProcess       windows.Handle
}

func Execute(cwd, bin string, env map[string]string, args []string, highPriority bool) (uint32, error) {
	cmd := exec.Command(bin, args...)
	cmd.Dir = cwd
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: createNoWindow}
	if len(env) > 0 {
		e := os.Environ()
		for k, v := range env {
			e = append(e, k+"="+v)
		}
		cmd.Env = e
	}

	err := cmd.Start()
	if err != nil {
		var errno syscall.Errno
		if errors.As(err, &errno) && int(errno) == errorElevationReq {
			return spawnElevated(cwd, bin, env, args, highPriority)
		}
		return 0, err
	}

	pid := uint32(cmd.Process.Pid)
	if highPriority {
		if h, openErr := windows.OpenProcess(windows.PROCESS_SET_INFORMATION, false, pid); openErr == nil {
			procSetPriorityClass.Call(uintptr(h), highPriorityClass)
			windows.CloseHandle(h)
		}
	}
	// Release handle in background so child is reaped without blocking
	go func() {
		_ = cmd.Wait()
	}()
	return pid, nil
}

func quoteWinArg(arg string) string {
	if arg != "" && !strings.ContainsAny(arg, " \t\"") {
		return arg
	}
	var b strings.Builder
	b.WriteByte('"')
	backslashes := 0
	for _, r := range arg {
		switch r {
		case '\\':
			backslashes++
		case '"':
			b.WriteString(strings.Repeat(`\`, backslashes*2+1))
			b.WriteByte('"')
			backslashes = 0
		default:
			if backslashes > 0 {
				b.WriteString(strings.Repeat(`\`, backslashes))
				backslashes = 0
			}
			b.WriteRune(r)
		}
	}
	if backslashes > 0 {
		b.WriteString(strings.Repeat(`\`, backslashes*2))
	}
	b.WriteByte('"')
	return b.String()
}

func spawnElevated(cwd, bin string, env map[string]string, args []string, highPriority bool) (uint32, error) {
	exeName := filepath.Base(bin)
	exePath := bin
	if !filepath.IsAbs(bin) {
		exePath = filepath.Join(cwd, bin)
	}
	quotedArgs := make([]string, len(args))
	for i, a := range args {
		quotedArgs[i] = quoteWinArg(a)
	}

	var wrapperPath string
	if len(env) > 0 {
		var sb strings.Builder
		// The wrapper is written as UTF-8: switch cmd to that code page first, or
		// non-ASCII map paths / install folders are mangled on their way to the game.
		sb.WriteString("@echo off\r\nchcp 65001 >nul\r\n")
		for k, v := range env {
			fmt.Fprintf(&sb, "set \"%s=%s\"\r\n", k, strings.ReplaceAll(v, "%", "%%"))
		}
		fmt.Fprintf(&sb, "start \"\" \"%s\"", exePath)
		for _, qa := range quotedArgs {
			sb.WriteByte(' ')
			sb.WriteString(qa)
		}
		sb.WriteString("\r\n")
		wrapperPath = filepath.Join(os.TempDir(), fmt.Sprintf("rockoon-launch-%d.cmd", os.Getpid()))
		if err := os.WriteFile(wrapperPath, []byte(sb.String()), 0o600); err != nil {
			return 0, err
		}
		defer os.Remove(wrapperPath)
	}

	file := exePath
	params := strings.Join(quotedArgs, " ")
	var before []uint32
	if wrapperPath != "" {
		file = "cmd.exe"
		params = fmt.Sprintf(`/c "%s"`, wrapperPath)
		before = FindProcesses(exeName)
	}

	verbW, _ := syscall.UTF16PtrFromString("runas")
	fileW, _ := syscall.UTF16PtrFromString(file)
	paramsW, _ := syscall.UTF16PtrFromString(params)
	cwdW, _ := syscall.UTF16PtrFromString(cwd)

	info := shellExecuteInfoW{
		cbSize:       uint32(unsafe.Sizeof(shellExecuteInfoW{})),
		fMask:        seeMaskNoCloseProc | seeMaskNoAsync,
		lpVerb:       verbW,
		lpFile:       fileW,
		lpParameters: paramsW,
		lpDirectory:  cwdW,
		nShow:        swShowNormal,
	}

	r, _, lastErr := procShellExecuteExW.Call(uintptr(unsafe.Pointer(&info)))
	if r == 0 {
		if errno, ok := lastErr.(syscall.Errno); ok && int(errno) == errorCancelled {
			return 0, fmt.Errorf("elevation-cancelled")
		}
		return 0, fmt.Errorf("elevation-failed: ShellExecuteEx(runas) failed: %v", lastErr)
	}
	if info.hProcess != 0 {
		defer windows.CloseHandle(info.hProcess)
		if highPriority {
			procSetPriorityClass.Call(uintptr(info.hProcess), highPriorityClass)
		}
	}

	if wrapperPath == "" && info.hProcess != 0 {
		pid, _, _ := procGetProcessId.Call(uintptr(info.hProcess))
		return uint32(pid), nil
	}

	for i := 0; i < 150; i++ {
		for _, pid := range FindProcesses(exeName) {
			if !slices.Contains(before, pid) {
				return pid, nil
			}
		}
		time.Sleep(100 * time.Millisecond)
	}
	return 0, fmt.Errorf("elevation-failed: the game process did not show up within 15s")
}

func KillProcess(pid uint32) error {
	cmd := exec.Command("taskkill", "/pid", strconv.FormatUint(uint64(pid), 10), "/f")
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: createNoWindow}
	out, err := cmd.CombinedOutput()
	if err != nil {
		return fmt.Errorf("kill-failed: %s", strings.TrimSpace(string(out)))
	}
	return nil
}

func IsAlivePlayer(pid uint32) bool {
	h, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, pid)
	if err != nil {
		return false
	}
	defer windows.CloseHandle(h)

	var exitCode uint32
	if err := windows.GetExitCodeProcess(h, &exitCode); err != nil || exitCode != stillActive {
		return false
	}
	var buf [1024]uint16
	size := uint32(len(buf))
	if err := windows.QueryFullProcessImageName(h, 0, &buf[0], &size); err != nil {
		return false
	}
	imagePath := windows.UTF16ToString(buf[:size])
	return strings.Contains(imagePath, "Player")
}

func FindProcesses(image string) []uint32 {
	out := make([]uint32, 0)
	snap, err := windows.CreateToolhelp32Snapshot(windows.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		return out
	}
	defer windows.CloseHandle(snap)

	var entry windows.ProcessEntry32
	entry.Size = uint32(unsafe.Sizeof(entry))
	if err := windows.Process32First(snap, &entry); err != nil {
		return out
	}
	for {
		name := windows.UTF16ToString(entry.ExeFile[:])
		if strings.EqualFold(name, image) {
			out = append(out, entry.ProcessID)
		}
		if err := windows.Process32Next(snap, &entry); err != nil {
			break
		}
	}
	return out
}
