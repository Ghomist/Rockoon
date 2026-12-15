//go:build !windows

package win32

import "errors"

// AudioDevice is one active recording endpoint.
type AudioDevice struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Default bool   `json:"default"`
}

var errNoAudio = errors.New("当前系统不支持麦克风检测")

func ListCaptureDevices() ([]AudioDevice, error) { return []AudioDevice{}, nil }
func StartMicMeter(string) error                 { return errNoAudio }
func MicLevel() (float64, error)                 { return 0, errNoAudio }
func StopMicMeter()                              {}
