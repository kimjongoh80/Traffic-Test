//go:build windows

package engine

import (
	"encoding/binary"
	"errors"
	"fmt"
	"net"
	"syscall"
	"time"
	"unsafe"
)

// Windows: IcmpSendEcho from iphlpapi.dll works without administrator rights.
// Each call blocks until the reply or the timeout, so a small pool of handles
// lets several requests be outstanding at once.

var (
	iphlpapi         = syscall.NewLazyDLL("iphlpapi.dll")
	procIcmpCreate   = iphlpapi.NewProc("IcmpCreateFile")
	procIcmpClose    = iphlpapi.NewProc("IcmpCloseHandle")
	procIcmpSendEcho = iphlpapi.NewProc("IcmpSendEcho")
)

const invalidHandle = ^uintptr(0)

type winPinger struct {
	addr  uint32 // IPAddr (in_addr in network byte order, read as little endian)
	pool  chan uintptr
	close chan struct{}
}

func newPinger(ip net.IP) (icmpPinger, error) {
	if err := procIcmpSendEcho.Find(); err != nil {
		return nil, err
	}
	v4 := ip.To4()
	if v4 == nil {
		return nil, errors.New("IPv4 only")
	}
	p := &winPinger{addr: binary.LittleEndian.Uint32(v4), pool: make(chan uintptr, pingHandlePool), close: make(chan struct{})}
	h, err := icmpCreate()
	if err != nil {
		return nil, err
	}
	p.pool <- h
	return p, nil
}

func icmpCreate() (uintptr, error) {
	h, _, err := procIcmpCreate.Call()
	if h == invalidHandle || h == 0 {
		return 0, fmt.Errorf("IcmpCreateFile: %v", err)
	}
	return h, nil
}

func (p *winPinger) get() (uintptr, error) {
	select {
	case h := <-p.pool:
		return h, nil
	default:
		return icmpCreate()
	}
}

func (p *winPinger) put(h uintptr) {
	select {
	case p.pool <- h:
	default:
		procIcmpClose.Call(h)
	}
}

func (p *winPinger) Ping(seq uint16, payload []byte, timeout time.Duration) (time.Duration, error) {
	h, err := p.get()
	if err != nil {
		return 0, err
	}
	defer p.put(h)
	// ICMP_ECHO_REPLY (up to 32 bytes on 64-bit) + echoed data + ICMP error room.
	reply := make([]byte, 64+len(payload)+8+256)
	t0 := time.Now()
	n, _, _ := procIcmpSendEcho.Call(h, uintptr(p.addr),
		uintptr(unsafe.Pointer(&payload[0])), uintptr(len(payload)), 0,
		uintptr(unsafe.Pointer(&reply[0])), uintptr(len(reply)), uintptr(timeout/time.Millisecond))
	rtt := time.Since(t0)
	if n == 0 {
		return 0, errPingTimeout
	}
	// ICMP_ECHO_REPLY: Address uint32, Status uint32 (0 = IP_SUCCESS), ...
	if status := binary.LittleEndian.Uint32(reply[4:8]); status != 0 {
		return 0, fmt.Errorf("icmp status %d", status)
	}
	if binary.LittleEndian.Uint32(reply[0:4]) != p.addr {
		return 0, errors.New("reply from another host")
	}
	return rtt, nil
}

func (p *winPinger) Close() error {
	for {
		select {
		case h := <-p.pool:
			procIcmpClose.Call(h)
		default:
			return nil
		}
	}
}
