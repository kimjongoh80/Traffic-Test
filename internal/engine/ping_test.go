package engine

import (
	"context"
	"testing"
)

func TestPingLoopback(t *testing.T) {
	p := TestParams{Protocol: "icmp", DurationSec: 1.5, Streams: 2, LatencyMs: 20, Length: 200}
	var n int
	res, err := RunPing(context.Background(), "127.0.0.1", p, func(Interval) { n++ })
	if err != nil {
		t.Skipf("ICMP not available here: %v", err)
	}
	s := res.Summary
	if s.PacketsSent < 100 || s.PacketsReceived == 0 {
		t.Fatalf("sent %d received %d", s.PacketsSent, s.PacketsReceived)
	}
	if s.Latency == nil || s.Latency.AvgMs <= 0 || s.Latency.AvgMs > 50 {
		t.Fatalf("bad latency %+v", s.Latency)
	}
	if n != len(res.Intervals) || n != 2 {
		t.Fatalf("intervals: callback %d, result %d", n, len(res.Intervals))
	}
	if res.Intervals[len(res.Intervals)-1].End != 1.5 {
		t.Fatalf("last interval ends at %v", res.Intervals[len(res.Intervals)-1].End)
	}
	v := Evaluate(res, Criteria{CheckLoss: true, MaxLossPct: 5, MaxRTTMs: 50, MaxJitterMs: 50})
	if !v.Evaluated || len(v.Checks) != 3 {
		t.Fatalf("verdict %+v", v)
	}
}

func TestPingNormalize(t *testing.T) {
	p := TestParams{Protocol: "icmp", Length: 5, Streams: 500, Bandwidth: 1e9, Reverse: true}
	if err := p.Normalize(); err == nil {
		t.Fatal("expected too many streams error")
	}
	p = TestParams{Protocol: "icmp", Length: 5, Streams: 100, Bandwidth: 1e9, Reverse: true}
	if err := p.Normalize(); err != nil {
		t.Fatal(err)
	}
	if p.Length != pingMinSize || p.Streams != 64 || p.Bandwidth != 0 || p.Reverse || p.LatencyMs != pingDefaultEveryMs {
		t.Fatalf("normalize: %+v", p)
	}
}
