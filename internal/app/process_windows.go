//go:build windows

package app

import "rockoon/internal/win32"

func (a *App) Execute(cwd, bin string, env map[string]string, args []string, highPriority bool) (uint32, error) {
	return win32.Execute(cwd, bin, env, args, highPriority)
}

func (a *App) Kill(pid uint32) error {
	return win32.KillProcess(pid)
}

func (a *App) Check(pid uint32) bool {
	return win32.IsAlivePlayer(pid)
}

func (a *App) FindProcesses(image string) []uint32 {
	return win32.FindProcesses(image)
}
