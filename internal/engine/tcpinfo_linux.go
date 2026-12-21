package engine

import "golang.org/x/sys/unix"

func sockRetrans(fd uintptr) (retrans, sent uint64, ok bool) {
	ti, err := unix.GetsockoptTCPInfo(int(fd), unix.IPPROTO_TCP, unix.TCP_INFO)
	if err != nil {
		return 0, 0, false
	}
	retrans, sent = ti.Bytes_retrans, ti.Bytes_sent
	// Kernels before 4.19 lack the byte counters: estimate from segments.
	if retrans == 0 && ti.Total_retrans > 0 {
		retrans = uint64(ti.Total_retrans) * uint64(ti.Snd_mss)
	}
	return retrans, sent, true
}
