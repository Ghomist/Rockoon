//go:build windows

package win32

import (
	"os/exec"
	"syscall"
)

// HideWindow suppresses the console window flash when spawning child commands on Windows.
func HideWindow(cmd *exec.Cmd) {
	if cmd == nil {
		return
	}
	if cmd.SysProcAttr == nil {
		cmd.SysProcAttr = &syscall.SysProcAttr{}
	}
	cmd.SysProcAttr.CreationFlags |= createNoWindow
}
