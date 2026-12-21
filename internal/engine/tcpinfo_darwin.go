package engine

import "golang.org/x/sys/unix"

func sockRetrans(fd uintptr) (retrans, sent uint64, ok bool) {
	ti, err := unix.GetsockoptTCPConnectionInfo(int(fd), unix.IPPROTO_TCP, unix.TCP_CONNECTION_INFO)
	if err != nil {
		return 0, 0, false
	}
	return ti.Txretransmitbytes, ti.Txbytes, true
}
