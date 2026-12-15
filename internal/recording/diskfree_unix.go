//go:build !windows

package recording

import "syscall"

// DiskFree returns the bytes available to the user on the volume holding path
// (the nearest existing parent is used when path doesn't exist yet).
func DiskFree(path string) (int64, error) {
	var st syscall.Statfs_t
	if err := syscall.Statfs(existingParent(path), &st); err != nil {
		return 0, err
	}
	return int64(st.Bavail) * int64(st.Bsize), nil
}
