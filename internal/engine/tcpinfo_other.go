//go:build !linux && !darwin && !windows

package engine

func sockRetrans(fd uintptr) (retrans, sent uint64, ok bool) { return 0, 0, false }
