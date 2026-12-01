//go:build !windows

package engine

import (
	"bytes"
	"encoding/binary"
	"errors"
	"net"
	"os"
	"sync"
	"time"

	"golang.org/x/net/icmp"
	"golang.org/x/net/ipv4"
)

// macOS and Linux: an unprivileged ICMP datagram socket ("udp4") where the OS
// allows it, otherwise a raw socket (needs root). Replies are matched by the
// stream/sequence numbers and the per-stream nonce at the start of the payload.

type unixPinger struct {
	conn  *icmp.PacketConn
	dst   net.Addr
	id    int
	mu    sync.Mutex
	wait  map[uint32]pingWaiter
	done  chan struct{}
	close sync.Once
}

type pingWaiter struct {
	nonce []byte
	ch    chan time.Time
}

func newPinger(ip net.IP) (icmpPinger, error) {
	var conn *icmp.PacketConn
	var dst net.Addr
	c, err := icmp.ListenPacket("udp4", "0.0.0.0")
	if err == nil {
		conn, dst = c, &net.UDPAddr{IP: ip}
	} else {
		c, err2 := icmp.ListenPacket("ip4:icmp", "0.0.0.0")
		if err2 != nil {
			return nil, errors.Join(err, err2)
		}
		conn, dst = c, &net.IPAddr{IP: ip}
	}
	_ = conn.IPv4PacketConn().SetTTL(64)
	p := &unixPinger{conn: conn, dst: dst, id: os.Getpid() & 0xffff, wait: map[uint32]pingWaiter{}, done: make(chan struct{})}
	go p.readLoop()
	return p, nil
}

func (p *unixPinger) readLoop() {
	buf := make([]byte, 70000)
	for {
		n, _, err := p.conn.ReadFrom(buf)
		now := time.Now()
		if err != nil {
			select {
			case <-p.done:
				return
			default:
			}
			var ne net.Error
			if errors.As(err, &ne) && ne.Timeout() {
				continue
			}
			return
		}
		m, err := icmp.ParseMessage(1, buf[:n])
		if err != nil || m.Type != ipv4.ICMPTypeEchoReply {
			continue
		}
		echo, ok := m.Body.(*icmp.Echo)
		if !ok || len(echo.Data) < 12 {
			continue
		}
		key := binary.BigEndian.Uint32(echo.Data[8:12])
		p.mu.Lock()
		w, ok := p.wait[key]
		if ok && bytes.Equal(echo.Data[:8], w.nonce) {
			delete(p.wait, key)
		} else {
			ok = false
		}
		p.mu.Unlock()
		if ok {
			w.ch <- now
		}
	}
}

func (p *unixPinger) Ping(seq uint16, payload []byte, timeout time.Duration) (time.Duration, error) {
	msg := icmp.Message{Type: ipv4.ICMPTypeEcho, Body: &icmp.Echo{ID: p.id, Seq: int(seq), Data: payload}}
	b, err := msg.Marshal(nil)
	if err != nil {
		return 0, err
	}
	w := pingWaiter{nonce: append([]byte(nil), payload[:8]...), ch: make(chan time.Time, 1)}
	key := binary.BigEndian.Uint32(payload[8:12])
	p.mu.Lock()
	p.wait[key] = w
	p.mu.Unlock()
	t0 := time.Now()
	if _, err := p.conn.WriteTo(b, p.dst); err != nil {
		p.mu.Lock()
		delete(p.wait, key)
		p.mu.Unlock()
		// Pace the failure like a timeout so an unreachable host does not spin.
		time.Sleep(time.Until(t0.Add(timeout)))
		return 0, err
	}
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	select {
	case t := <-w.ch:
		return t.Sub(t0), nil
	case <-timer.C:
		p.mu.Lock()
		delete(p.wait, key)
		p.mu.Unlock()
		return 0, errPingTimeout
	}
}

func (p *unixPinger) Close() error {
	p.close.Do(func() { close(p.done) })
	return p.conn.Close()
}
