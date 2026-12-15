//go:build windows

package recording

import "golang.org/x/sys/windows"

// DiskFree returns the bytes available to the user on the volume holding path
// (the nearest existing parent is used when path doesn't exist yet).
func DiskFree(path string) (int64, error) {
	p, err := windows.UTF16PtrFromString(existingParent(path))
	if err != nil {
		return 0, err
	}
	var free, total, totalFree uint64
	if err := windows.GetDiskFreeSpaceEx(p, &free, &total, &totalFree); err != nil {
		return 0, err
	}
	return int64(free), nil
}
