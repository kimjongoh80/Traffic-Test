package engine

import (
	"context"
	"crypto/rand"
	"encoding/binary"
	"errors"
	"fmt"
	"math"
	mrand "math/rand"
	"net"
	"os"
	"sort"
	"sync"
	"time"
)

// Ping mode: one PC sends ICMP echo requests to any host that answers ping
// (switch, router, server, PC) and measures RTT, jitter and loss. No peer
// program is needed. Bandwidth here is only the echoed payload rate, not the
// capacity of the path.

const (
	PingTimeout        = time.Second // no reply within this time = lost
	pingMaxInflight    = 128         // outstanding requests per stream
	pingHandlePool     = 1024        // Windows: idle ICMP handles kept
	pingDefaultSize    = 56          // payload bytes (same as Linux/macOS ping)
	pingMinSize        = 16          // nonce(8) + seq(2) + stream(2) + pad
	pingMaxSize        = 65500       // Windows IcmpSendEcho limit
	pingDefaultEveryMs = 100
	pingReservoir      = 200_000 // RTT samples kept for the p95
)

var errPingTimeout = errors.New("timeout")

// icmpPinger sends one echo request and waits for its reply. Ping may be
// called from several goroutines at once. The payload starts with an 8-byte
// nonce, then the sequence (2 bytes) and stream number (2 bytes).
type icmpPinger interface {
	Ping(seq uint16, payload []byte, timeout time.Duration) (time.Duration, error)
	Close() error
}

// normalizePing fills defaults for Protocol "icmp". LatencyMs is the ping
// interval per stream and Length the ICMP payload size.
func (p *TestParams) normalizePing() {
	p.Reverse = false
	p.Bandwidth = 0
	if p.Length <= 0 {
		p.Length = pingDefaultSize
	}
	if p.Length < pingMinSize {
		p.Length = pingMinSize
	}
	if p.Length > pingMaxSize {
		p.Length = pingMaxSize
	}
	if p.LatencyMs <= 0 {
		p.LatencyMs = pingDefaultEveryMs
	}
	if p.LatencyMs > 60000 {
		p.LatencyMs = 60000
	}
	if p.Streams > 64 {
		p.Streams = 64
	}
}

// ResolvePingTarget returns the IPv4 address to ping for host.
func ResolvePingTarget(ctx context.Context, host string) (net.IP, error) {
	if ip := net.ParseIP(host); ip != nil {
		if v4 := ip.To4(); v4 != nil {
			return v4, nil
		}
		return nil, fmt.Errorf("IPv4 주소만 지원합니다: %s", host)
	}
	rctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	addrs, err := net.DefaultResolver.LookupIPAddr(rctx, host)
	if err != nil {
		return nil, fmt.Errorf("주소를 찾을 수 없습니다: %s", host)
	}
	for _, a := range addrs {
		if v4 := a.IP.To4(); v4 != nil {
			return v4, nil
		}
	}
	return nil, fmt.Errorf("IPv4 주소가 없습니다: %s", host)
}

// pingWindow collects completed pings of one stream for the current interval.
type pingWindow struct {
	sent, recv uint64
	bytes      uint64
	rtts       []float64
	jsum       float64
	jn         int
}

type pingStream struct {
	mu      sync.Mutex
	win     pingWindow
	tot     pingWindow // rtts unused here
	last    float64
	hasLast bool
	totJsum float64
	totJn   int
}

func (s *pingStream) record(rtt time.Duration, ok bool, size int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.win.sent++
	s.tot.sent++
	if !ok {
		return
	}
	ms := float64(rtt) / float64(time.Millisecond)
	s.win.recv++
	s.tot.recv++
	s.win.bytes += uint64(size)
	s.tot.bytes += uint64(size)
	s.win.rtts = append(s.win.rtts, ms)
	if s.hasLast {
		d := math.Abs(ms - s.last)
		s.win.jsum += d
		s.win.jn++
		s.totJsum += d
		s.totJn++
	}
	s.last, s.hasLast = ms, true
}

func (s *pingStream) take() pingWindow {
	s.mu.Lock()
	defer s.mu.Unlock()
	w := s.win
	s.win = pingWindow{}
	return w
}

// rttStats builds latency stats from samples; jitter is given separately
// because it is computed per stream.
func rttStats(sent uint64, samples []float64, jitter float64) *LatencyStats {
	ls := &LatencyStats{Sent: int(sent), Received: len(samples), JitterMs: jitter}
	if sent > 0 {
		ls.LossPct = float64(int(sent)-len(samples)) * 100 / float64(sent)
	}
	if len(samples) == 0 {
		return ls
	}
	sorted := append([]float64(nil), samples...)
	sort.Float64s(sorted)
	ls.MinMs, ls.MaxMs = sorted[0], sorted[len(sorted)-1]
	var sum float64
	for _, v := range sorted {
		sum += v
	}
	ls.AvgMs = sum / float64(len(sorted))
	ls.P95Ms = sorted[int(math.Ceil(0.95*float64(len(sorted))))-1]
	return ls
}

// RunPing pings host from this PC only. p.Streams parallel pingers each send
// one request every p.LatencyMs with p.Length payload bytes. onInterval
// (optional) is called for each report interval. Cancelling ctx ends the test
// early and still returns the results gathered so far.
func RunPing(ctx context.Context, host string, p TestParams, onInterval func(Interval)) (*Result, error) {
	p.Protocol = "icmp"
	if err := p.Normalize(); err != nil {
		return nil, err
	}
	ip, err := ResolvePingTarget(ctx, host)
	if err != nil {
		return nil, err
	}
	// One pinger (socket) serves every stream: replies are told apart by the
	// stream number and sequence in the payload.
	pinger, err := newPinger(ip)
	if err != nil {
		return nil, fmt.Errorf("ICMP를 열 수 없습니다: %w", err)
	}
	defer pinger.Close()

	clientHost, _ := os.Hostname()
	res := &Result{Params: p, Server: ip.String(), ServerHost: host, ClientHost: clientHost}
	if host == ip.String() {
		res.ServerHost = ""
	}

	streams := make([]*pingStream, p.Streams)
	for i := range streams {
		streams[i] = &pingStream{}
	}
	// Overall RTT samples for avg/min/max (exact) and p95 (reservoir).
	var allMu sync.Mutex
	var all []float64
	var allN int
	var allSum, allMin, allMax float64
	addAll := func(v []float64) {
		allMu.Lock()
		defer allMu.Unlock()
		for _, x := range v {
			if allN == 0 || x < allMin {
				allMin = x
			}
			if allN == 0 || x > allMax {
				allMax = x
			}
			allN++
			allSum += x
			if len(all) < pingReservoir {
				all = append(all, x)
			} else if j := mrand.Intn(allN); j < pingReservoir {
				all[j] = x
			}
		}
	}

	start := time.Now()
	res.StartedAt = start
	duration := time.Duration(p.DurationSec * float64(time.Second))
	planned := start.Add(duration)
	every := time.Duration(p.LatencyMs) * time.Millisecond
	size := p.Length

	sendCtx, stopSend := context.WithCancel(ctx)
	defer stopSend()
	var inflight sync.WaitGroup
	var senders sync.WaitGroup
	for i := 0; i < p.Streams; i++ {
		senders.Add(1)
		go func(i int) {
			defer senders.Done()
			pg, st := pinger, streams[i]
			sem := make(chan struct{}, pingMaxInflight)
			var nonce [8]byte
			_, _ = rand.Read(nonce[:])
			// Spread the streams over one interval so they do not fire together.
			if p.Streams > 1 {
				select {
				case <-time.After(every * time.Duration(i) / time.Duration(p.Streams)):
				case <-sendCtx.Done():
					return
				}
			}
			t := time.NewTicker(every)
			defer t.Stop()
			var seq uint16
			for {
				select {
				case sem <- struct{}{}:
					payload := make([]byte, size)
					copy(payload, nonce[:])
					binary.BigEndian.PutUint16(payload[8:], seq)
					binary.BigEndian.PutUint16(payload[10:], uint16(i))
					for k := 12; k < size; k++ {
						payload[k] = byte(k)
					}
					inflight.Add(1)
					go func(seq uint16) {
						defer inflight.Done()
						rtt, err := pg.Ping(seq, payload, PingTimeout)
						st.record(rtt, err == nil, size)
						<-sem
					}(seq)
					seq++
				default:
					// Too many outstanding requests: skip this tick.
				}
				select {
				case <-t.C:
				case <-sendCtx.Done():
					return
				}
			}
		}(i)
	}

	idx := 0
	last := start
	var bpsFull []float64
	emit := func(end time.Time) {
		iv := Interval{Index: idx, Start: last.Sub(start).Seconds(), End: end.Sub(start).Seconds(), Sum: StreamInterval{Stream: -1}}
		dt := end.Sub(last).Seconds()
		idx++
		last = end
		var sent uint64
		var rtts []float64
		var jsum float64
		var jn int
		for i, st := range streams {
			w := st.take()
			si := StreamInterval{Stream: i, Bytes: w.bytes, Packets: w.recv, Lost: w.sent - w.recv}
			if dt > 0 {
				si.BitsPerSec = float64(w.bytes) * 8 / dt
			}
			if w.sent > 0 {
				si.LossPct = float64(si.Lost) * 100 / float64(w.sent)
			}
			if w.jn > 0 {
				si.JitterMs = w.jsum / float64(w.jn)
				jsum += si.JitterMs
				jn++
			}
			iv.Streams = append(iv.Streams, si)
			iv.Sum.Bytes += si.Bytes
			iv.Sum.BitsPerSec += si.BitsPerSec
			iv.Sum.Packets += si.Packets
			iv.Sum.Lost += si.Lost
			sent += w.sent
			rtts = append(rtts, w.rtts...)
		}
		if sent > 0 {
			iv.Sum.LossPct = float64(iv.Sum.Lost) * 100 / float64(sent)
		}
		if jn > 0 {
			iv.Sum.JitterMs = jsum / float64(jn)
		}
		iv.Latency = rttStats(sent, rtts, iv.Sum.JitterMs)
		addAll(rtts)
		if dt >= 0.5*p.IntervalSec {
			bpsFull = append(bpsFull, iv.Sum.BitsPerSec)
		}
		res.Intervals = append(res.Intervals, iv)
		if onInterval != nil {
			onInterval(iv)
		}
	}

	tick := time.NewTicker(time.Duration(p.IntervalSec * float64(time.Second)))
	defer tick.Stop()
	endAt := planned
loop:
	for {
		select {
		case now := <-tick.C:
			if planned.Sub(now) < 50*time.Millisecond {
				break loop // the final interval is emitted after the drain
			}
			emit(now)
		case <-time.After(time.Until(planned)):
			break loop
		case <-ctx.Done():
			endAt = time.Now()
			break loop
		}
	}
	stopSend()
	senders.Wait()
	inflight.Wait() // every request ends within PingTimeout
	if endAt.After(planned) {
		endAt = planned
	}
	if endAt.Sub(last) > 0 || idx == 0 {
		emit(endAt)
	}

	// Summary.
	s := &res.Summary
	s.DurationSec = endAt.Sub(start).Seconds()
	var jsum float64
	var jn int
	for i, st := range streams {
		st.mu.Lock()
		t := st.tot
		sj := 0.0
		if st.totJn > 0 {
			sj = st.totJsum / float64(st.totJn)
			jsum += sj
			jn++
		}
		st.mu.Unlock()
		si := StreamInterval{Stream: i, Bytes: t.bytes, Packets: t.recv, Lost: t.sent - t.recv, JitterMs: sj}
		if s.DurationSec > 0 {
			si.BitsPerSec = float64(t.bytes) * 8 / s.DurationSec
		}
		if t.sent > 0 {
			si.LossPct = float64(si.Lost) * 100 / float64(t.sent)
		}
		s.Streams = append(s.Streams, si)
		s.Bytes += t.bytes
		s.SentBytes += t.sent * uint64(size)
		s.PacketsSent += t.sent
		s.PacketsReceived += t.recv
	}
	s.Lost = s.PacketsSent - s.PacketsReceived
	if s.PacketsSent > 0 {
		s.LossPct = float64(s.Lost) * 100 / float64(s.PacketsSent)
	}
	if jn > 0 {
		s.JitterMs = jsum / float64(jn)
	}
	if s.DurationSec > 0 {
		s.BitsPerSec = float64(s.Bytes) * 8 / s.DurationSec
	}
	if len(bpsFull) > 0 {
		s.MinBitsPerSec, s.MaxBitsPerSec = bpsFull[0], bpsFull[0]
		for _, v := range bpsFull {
			s.MinBitsPerSec = math.Min(s.MinBitsPerSec, v)
			s.MaxBitsPerSec = math.Max(s.MaxBitsPerSec, v)
		}
	}
	lat := rttStats(s.PacketsSent, nil, s.JitterMs)
	lat.Received = int(s.PacketsReceived)
	if allN > 0 {
		sorted := append([]float64(nil), all...)
		sort.Float64s(sorted)
		lat.MinMs, lat.MaxMs, lat.AvgMs = allMin, allMax, allSum/float64(allN)
		lat.P95Ms = sorted[int(math.Ceil(0.95*float64(len(sorted))))-1]
	}
	if lat.Sent > 0 {
		lat.LossPct = s.LossPct
	}
	s.Latency = lat
	return res, nil
}
