//go:build !windows

package app

import (
	"fmt"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"

	"rockoon/internal/ballance"
)

type unixProcEntry struct {
	pid     uint32
	command string
}

func unixProcesses() ([]unixProcEntry, error) {
	out, err := exec.Command("ps", "-axo", "pid=,stat=,command=").Output()
	if err != nil {
		return nil, err
	}
	var res []unixProcEntry
	for _, line := range strings.Split(string(out), "\n") {
		line = strings.TrimLeft(line, " \t")
		if line == "" {
			continue
		}
		fields := strings.Fields(line)
		if len(fields) < 3 {
			continue
		}
		pid64, err := strconv.ParseUint(fields[0], 10, 32)
		if err != nil {
			continue
		}
		stat := fields[1]
		if strings.HasPrefix(stat, "Z") {
			continue
		}
		// Extract raw command preserving spaces after stat column
		rest := strings.TrimLeft(line[len(fields[0]):], " \t")
		rest = strings.TrimLeft(rest[len(stat):], " \t")
		res = append(res, unixProcEntry{pid: uint32(pid64), command: rest})
	}
	return res, nil
}

func imageBaseName(exe string) string {
	idx := strings.LastIndexAny(exe, `/\`)
	if idx == -1 {
		return exe
	}
	return exe[idx+1:]
}

func unixRunsImage(command, image string) bool {
	cmdLow := strings.ToLower(command)
	imgLow := strings.ToLower(image)
	if imgLow == "" {
		return false
	}
	searchFrom := 0
	for {
		idx := strings.Index(cmdLow[searchFrom:], imgLow)
		if idx == -1 {
			return false
		}
		pos := searchFrom + idx
		end := pos + len(imgLow)
		beforeOK := pos == 0 || cmdLow[pos-1] == '/' || cmdLow[pos-1] == '\\'
		afterOK := end == len(cmdLow) || cmdLow[end] == ' ' || cmdLow[end] == '\t' || cmdLow[end] == '\r' || cmdLow[end] == '\n'
		if beforeOK && afterOK {
			return true
		}
		searchFrom = pos + 1
	}
}

func unixPidsRunning(exe string) []uint32 {
	img := imageBaseName(exe)
	procs, err := unixProcesses()
	if err != nil {
		return nil
	}
	var out []uint32
	for _, p := range procs {
		if unixRunsImage(p.command, img) {
			out = append(out, p.pid)
		}
	}
	return out
}

func findNewWineGame(exe string, before []uint32, skip uint32) (uint32, bool, error) {
	winPath := strings.ToLower(ToWindowsPath(exe))
	img := imageBaseName(exe)
	procs, err := unixProcesses()
	if err != nil {
		return 0, false, err
	}
	var fresh []unixProcEntry
	for _, p := range procs {
		if p.pid != skip && !slices.Contains(before, p.pid) && unixRunsImage(p.command, img) {
			fresh = append(fresh, p)
		}
	}
	for _, p := range fresh {
		if strings.HasPrefix(strings.ToLower(p.command), winPath) {
			return p.pid, true, nil
		}
	}
	if len(fresh) > 0 {
		return fresh[0].pid, true, nil
	}
	return 0, false, nil
}

func waitForLauncher(cmd *exec.Cmd, logFile *os.File, exe string, before []uint32) (uint32, error) {
	done := make(chan error, 1)
	go func() {
		err := cmd.Wait()
		if logFile != nil {
			logFile.Close()
		}
		done <- err
	}()

	select {
	case err := <-done:
		if err != nil {
			return 0, fmt.Errorf("游戏启动失败（已自动重试 8 次），请再试一次；详见启动器日志目录里的 wine.log")
		}
		pid, found, findErr := findNewWineGame(exe, before, 0)
		if findErr != nil {
			return 0, findErr
		}
		if !found {
			return 0, fmt.Errorf("游戏启动后马上退出了，详见启动器日志目录里的 wine.log")
		}
		return pid, nil
	case <-time.After(300 * time.Second):
		log.Printf("[WARN] Timed out waiting for launcher of %s", exe)
		if cmd.Process != nil {
			_ = cmd.Process.Kill()
		}
		return 0, fmt.Errorf("游戏启动超时")
	}
}

func waitForWineGame(cmd *exec.Cmd, logFile *os.File, exe string, before []uint32) (uint32, error) {
	done := make(chan error, 1)
	go func() {
		err := cmd.Wait()
		if logFile != nil {
			logFile.Close()
		}
		done <- err
	}()

	deadline := time.Now().Add(20 * time.Second)
	var childPid uint32
	if cmd.Process != nil {
		childPid = uint32(cmd.Process.Pid)
	}
	exited := false
	for {
		if pid, found, err := findNewWineGame(exe, before, childPid); err == nil && found {
			return pid, nil
		}
		if !exited {
			select {
			case err := <-done:
				exited = true
				if err != nil {
					return 0, fmt.Errorf("游戏启动失败（Wine 退出：%v），详见启动器日志目录里的 wine.log", err)
				}
			default:
			}
		}
		if time.Now().After(deadline) {
			log.Printf("[WARN] Timed out waiting for game process of %s", exe)
			return childPid, nil
		}
		time.Sleep(100 * time.Millisecond)
	}
}

func (a *App) Execute(cwd, bin string, env map[string]string, args []string, _ bool) (uint32, error) {
	isExe := strings.HasSuffix(strings.ToLower(bin), ".exe")
	var (
		cmd         *exec.Cmd
		logFile     *os.File
		viaLauncher bool
		err         error
	)
	if isExe {
		cmd, logFile, viaLauncher, err = gameWineCommand(bin)
		if err != nil {
			return 0, err
		}
	} else {
		cmd = exec.Command(bin)
		cmd.Env = os.Environ()
	}

	if len(env) > 0 {
		for k, v := range env {
			cmd.Env = append(cmd.Env, k+"="+ToWindowsPath(v))
		}
	}
	cmd.Dir = cwd
	if len(args) > 0 {
		cmd.Args = append(cmd.Args, args...)
	}

	runningBefore := unixPidsRunning(bin)

	// Patch stock Managers/Dx5InputManager.dll before launching on macOS
	root := filepath.Dir(filepath.Dir(bin))
	if _, fixErr := ballance.FixInputManager(root); fixErr != nil {
		log.Printf("[WARN] Patching input manager failed: %v", fixErr)
	}

	if err := cmd.Start(); err != nil {
		if logFile != nil {
			logFile.Close()
		}
		return 0, err
	}

	var pid uint32
	switch {
	case viaLauncher:
		pid, err = waitForLauncher(cmd, logFile, bin, runningBefore)
	case isExe:
		pid, err = waitForWineGame(cmd, logFile, bin, runningBefore)
	default:
		pid = uint32(cmd.Process.Pid)
		go func() {
			_ = cmd.Wait()
			if logFile != nil {
				logFile.Close()
			}
		}()
	}
	if err != nil {
		return 0, err
	}

	log.Printf("[INFO] Started %s (pid: %d)", filepath.Join(cwd, bin), pid)
	return pid, nil
}

func (a *App) Kill(pid uint32) error {
	if err := exec.Command("kill", "-9", strconv.FormatUint(uint64(pid), 10)).Run(); err != nil {
		return fmt.Errorf("kill-failed: %v", err)
	}
	log.Printf("[INFO] Killed process %d", pid)
	return nil
}

func (a *App) Check(pid uint32) bool {
	out, err := exec.Command("ps", "-o", "stat=,command=", "-p", strconv.FormatUint(uint64(pid), 10)).Output()
	if err != nil {
		return false
	}
	line := strings.TrimSpace(string(out))
	return line != "" && !strings.HasPrefix(line, "Z") && strings.Contains(line, "Player")
}

func (a *App) FindProcesses(image string) []uint32 {
	procs, err := unixProcesses()
	if err != nil {
		return []uint32{}
	}
	out := make([]uint32, 0)
	for _, p := range procs {
		if unixRunsImage(p.command, image) {
			out = append(out, p.pid)
		}
	}
	return out
}
