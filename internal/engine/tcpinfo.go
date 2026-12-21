package engine

import "net"

// tcpRetrans reports how many bytes a TCP connection has retransmitted and
// how many it has sent, as the operating system counts them. ok is false when
// the OS does not expose these counters (for example Windows before 10 1703).
func tcpRetrans(c net.Conn) (retrans, sent uint64, ok bool) {
	tc, isTCP := c.(*net.TCPConn)
	if !isTCP {
		return 0, 0, false
	}
	rc, err := tc.SyscallConn()
	if err != nil {
		return 0, 0, false
	}
	if cerr := rc.Control(func(fd uintptr) { retrans, sent, ok = sockRetrans(fd) }); cerr != nil {
		return 0, 0, false
	}
	return
}
