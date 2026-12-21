// Package report renders saved test results as a printable HTML report
// (save as PDF from the browser) and as CSV.
package report

import (
	_ "embed"
	"fmt"
	"html/template"
	"io"
	"math"
	"strings"
	"time"

	"github.com/kimjongoh80/Traffic-Test/internal/engine"
)

// Input is everything a report needs.
type Input struct {
	ID       string
	Target   string
	Stopped  bool
	Result   *engine.Result
	Criteria engine.Criteria
	Verdict  engine.Verdict
	Version  string
}

//go:embed report.html.tmpl
var tmplText string

var tmpl = template.Must(template.New("report").Funcs(template.FuncMap{
	"bits":  func(v float64) string { return engine.FormatBits(v) },
	"bytes": func(v uint64) string { return engine.FormatBytes(v) },
	"ms":    func(v float64) string { return fmt.Sprintf("%.2f ms", v) },
	"ms3":   func(v float64) string { return fmt.Sprintf("%.3f ms", v) },
	"pct":   func(v float64) string { return fmtPct(v) },
	"int":   func(v uint64) string { return groupInt(int64(v)) },
	"inti":  func(v int) string { return groupInt(int64(v)) },
	"f1":    func(v float64) string { return fmt.Sprintf("%.1f", v) },
	"f2":    func(v float64) string { return fmt.Sprintf("%.2f", v) },
	"add":   func(a, b int) int { return a + b },
	"sub":   func(a, b int) int { return a - b },
	"lost":  func(s engine.StreamInterval) uint64 { return s.Packets + s.Lost },
	"sent":  func(r streamRow) uint64 { return r.Packets + r.Lost },
	"n":     func(v int) string { return groupInt(int64(v)) },
	"check": func(n string) string { return checkNames[n] },
	"upper": strings.ToUpper,
	"f0":    func(v float64) string { return trim(fmt.Sprintf("%.1f", v)) },
}).Parse(tmplText))

var checkNames = map[string]string{"bandwidth": "평균 대역폭", "loss": "패킷 손실률", "rtt": "평균 RTT", "jitter": "지터",
	"retrans": "TCP 재전송률", "target": "목표 대비 수신 대역폭"}

func fmtPct(v float64) string {
	switch {
	case v == 0:
		return "0%"
	case v < 0.01:
		return fmt.Sprintf("%.4f%%", v)
	case v < 1:
		return fmt.Sprintf("%.3f%%", v)
	}
	return fmt.Sprintf("%.2f%%", v)
}

func groupInt(n int64) string {
	s := fmt.Sprint(n)
	neg := strings.HasPrefix(s, "-")
	if neg {
		s = s[1:]
	}
	var out []byte
	for i, c := range []byte(s) {
		if i > 0 && (len(s)-i)%3 == 0 {
			out = append(out, ',')
		}
		out = append(out, c)
	}
	if neg {
		return "-" + string(out)
	}
	return string(out)
}

func axisBits(v float64) string {
	switch {
	case v == 0:
		return "0"
	case v >= 1e9:
		return trim(fmt.Sprintf("%.2f", v/1e9)) + "G"
	case v >= 1e6:
		return trim(fmt.Sprintf("%.1f", v/1e6)) + "M"
	case v >= 1e3:
		return trim(fmt.Sprintf("%.1f", v/1e3)) + "K"
	}
	return fmt.Sprintf("%.0f", v)
}

func trim(s string) string {
	if strings.Contains(s, ".") {
		s = strings.TrimRight(strings.TrimRight(s, "0"), ".")
	}
	return s
}

type kv struct{ K, V string }

type streamRow struct {
	Name               string
	Bytes              uint64
	Bps                float64
	Packets, Lost, OOO uint64
	LossPct, Jitter    float64
	Sum                bool
}

type view struct {
	In        Input
	DocID     string
	Version   string
	Guide     *guideView
	Setting   string // short test settings (combined report)
	Key       string // key results (combined report)
	R         *engine.Result
	S         engine.Summary
	UDP       bool
	Ping      bool // icmp: this PC only, pinging a host
	Title     string
	Generated string
	Started   string
	Sender    string
	Receiver  string
	Mode      string
	Info      []kv
	Summary   []kv
	Charts    []template.HTML
	Streams   []streamRow
	Intervals []engine.Interval
}

// HTML writes a self-contained report page. Use the browser's print dialog
// ("Save as PDF") to produce a PDF.
func HTML(w io.Writer, in Input) error {
	v, err := buildView(in)
	if err != nil {
		return err
	}
	return tmpl.Execute(w, v)
}

// Combined writes one report for the tests of a TCP+UDP preset run: an
// overall verdict (every part must pass), the normal-range guide once, then
// each test in full.
func Combined(w io.Writer, ins []Input) error {
	if len(ins) == 0 {
		return fmt.Errorf("no results")
	}
	cv := combinedView{Title: "트래픽 스트레스 테스트 통합 보고서", Pass: true,
		Generated: time.Now().Format("2006-01-02 15:04:05")}
	var protos []string
	for _, in := range ins {
		v, err := buildView(in)
		if err != nil {
			return err
		}
		v.Guide = nil
		cv.Parts = append(cv.Parts, v)
		protos = append(protos, strings.ToUpper(v.R.Params.Protocol))
		if !in.Verdict.Evaluated || !in.Verdict.Pass {
			cv.Pass = false
		}
	}
	first := cv.Parts[0]
	cv.DocID = first.In.ID
	cv.Version = first.Version
	cv.Started = first.Started
	cv.Sender, cv.Receiver = first.Sender, first.Receiver
	cv.Protocols = strings.Join(protos, " + ")
	cv.Title += " (" + cv.Protocols + ")"
	cv.Guide = newGuide(first.In.Criteria)
	return tmpl.ExecuteTemplate(w, "combined", cv)
}

type combinedView struct {
	Title, DocID, Version, Generated, Started string
	Sender, Receiver, Protocols               string
	Pass                                      bool
	Parts                                     []view
	Guide                                     *guideView
}

type guideRow struct{ Speed, Expected, Normal, Fail, UDP string }

type guideView struct {
	BG   float64
	R    engine.LiveNetRange
	Rows []guideRow
}

func newGuide(c engine.Criteria) *guideView {
	bg := c.Background()
	g := &guideView{BG: bg, R: engine.LiveNet(bg)}
	at := func(line, pct float64) string { return speedVal(line * pct / 100) }
	for _, sp := range []struct {
		name string
		line float64
	}{{"100M", 100e6}, {"1G", 1e9}, {"10G", 10e9}, {"25G", 25e9}} {
		udp := at(sp.line, g.R.UDPRate)
		if sp.line >= 25e9 {
			udp += " (점보 패킷)"
		}
		g.Rows = append(g.Rows, guideRow{Speed: sp.name,
			Expected: at(sp.line, g.R.TCPLow) + "~" + at(sp.line, g.R.TCPHigh),
			Normal:   at(sp.line, g.R.TCPLow), Fail: at(sp.line, g.R.TCPFail), UDP: udp})
	}
	return g
}

// speedVal formats a rate as Mbps below 1 Gbps and Gbps above.
func speedVal(bps float64) string {
	if bps >= 1e9 {
		return trim(fmt.Sprintf("%.2f", bps/1e9)) + " Gbps"
	}
	return trim(fmt.Sprintf("%.1f", bps/1e6)) + " Mbps"
}

func buildView(in Input) (view, error) {
	r := in.Result
	if r == nil {
		return view{}, fmt.Errorf("no result")
	}
	s := r.Summary
	p := r.Params
	udp := p.Protocol == "udp"
	v := view{In: in, R: r, S: s, UDP: udp, DocID: in.ID, Version: in.Version,
		Title:     "트래픽 스트레스 테스트 보고서",
		Generated: time.Now().Format("2006-01-02 15:04:05"),
		Started:   r.StartedAt.Local().Format("2006-01-02 15:04:05"),
		Intervals: r.Intervals,
	}
	client, server := nz(r.ClientHost, "Client PC")+" (Client)", nz(r.ServerHost, "Server PC")+" (Server)"
	if p.Reverse {
		v.Sender, v.Receiver, v.Mode = server, client, "Server 송신 → Client 수신"
	} else {
		v.Sender, v.Receiver, v.Mode = client, server, "Client 송신 → Server 수신"
	}
	target := "최대"
	if p.Bandwidth > 0 {
		target = engine.FormatBits(float64(p.Bandwidth))
	}
	lenName := "버퍼 크기"
	if udp {
		lenName = "패킷 크기"
	}
	v.Info = []kv{
		{"송신 PC → 수신 PC", v.Sender + " → " + v.Receiver},
		{"연결 대상", in.Target},
		{"Mode", v.Mode},
		{"프로토콜", strings.ToUpper(p.Protocol)},
		{"병렬 스트림", fmt.Sprint(p.Streams)},
		{"설정 시간", fmt.Sprintf("%g 초", p.DurationSec)},
		{"목표 대역폭", target},
		{lenName, groupInt(int64(p.Length)) + " 바이트"},
		{"RTT 측정 간격", rttInterval(p.LatencyMs)},
		{"시작 시각", v.Started},
	}
	v.Summary = []kv{
		{"평균 대역폭", engine.FormatBits(s.BitsPerSec)},
		{"최소 / 최대", engine.FormatBits(s.MinBitsPerSec) + " / " + engine.FormatBits(s.MaxBitsPerSec)},
		{"수신량 (송신량)", engine.FormatBytes(s.Bytes) + " (" + engine.FormatBytes(s.SentBytes) + ")"},
		{"측정 시간", fmt.Sprintf("%.2f 초", s.DurationSec)},
	}
	if p.Protocol == "tcp" {
		re := "측정 불가 (송신 PC OS가 제공하지 않음)"
		if s.RetransKnown {
			re = fmt.Sprintf("%s (%s)", fmtPct(s.RetransPct), engine.FormatBytes(s.RetransBytes))
		}
		v.Summary = append(v.Summary, kv{"TCP 재전송", re})
	}
	if udp && p.Bandwidth > 0 {
		v.Summary = append(v.Summary, kv{"목표 대비 수신", fmt.Sprintf("%.1f%% (목표 %s)", s.BitsPerSec*100/float64(p.Bandwidth), engine.FormatBits(float64(p.Bandwidth)))})
	}
	if udp {
		v.Summary = append(v.Summary,
			kv{"패킷 손실", fmt.Sprintf("%s (%s / %s)", fmtPct(s.LossPct), groupInt(int64(s.Lost)), groupInt(int64(s.PacketsSent)))},
			kv{"UDP 지터", fmt.Sprintf("%.3f ms", s.JitterMs)},
			kv{"순서 뒤바뀜", groupInt(int64(s.OutOfOrder))})
	}
	if l := s.Latency; l != nil && l.Received > 0 {
		v.Summary = append(v.Summary,
			kv{"RTT 평균 / p95", fmt.Sprintf("%.2f ms / %.2f ms", l.AvgMs, l.P95Ms)},
			kv{"RTT 최소 / 최대", fmt.Sprintf("%.2f ms / %.2f ms", l.MinMs, l.MaxMs)},
			kv{"RTT 지터", fmt.Sprintf("%.2f ms", l.JitterMs)},
			kv{"RTT 프로브 손실", fmt.Sprintf("%s (%d / %d)", fmtPct(l.LossPct), l.Sent-l.Received, l.Sent)})
	}
	if p.Protocol == "icmp" {
		pingView(&v, in)
	}
	v.Charts = buildCharts(r, in.Criteria)
	v.Streams = buildStreams(r)
	if !v.Ping {
		v.Guide = newGuide(in.Criteria)
	}
	v.Setting = fmt.Sprintf("스트림 %d · %g초 · 목표 %s", p.Streams, p.DurationSec, target)
	v.Key = "평균 " + engine.FormatBits(s.BitsPerSec)
	if udp {
		v.Key += fmt.Sprintf(" · 손실 %s · 지터 %.3f ms", fmtPct(s.LossPct), s.JitterMs)
	} else if s.RetransKnown {
		v.Key += " · 재전송 " + fmtPct(s.RetransPct)
	}
	return v, nil
}

// pingView replaces the two-PC wording with Ping-mode information.
func pingView(v *view, in Input) {
	r, s, p := in.Result, in.Result.Summary, in.Result.Params
	v.Ping = true
	v.Title = "Ping 측정 보고서"
	target := r.Server
	if r.ServerHost != "" {
		target = r.ServerHost + " (" + r.Server + ")"
	}
	v.Sender, v.Receiver = nz(r.ClientHost, "이 PC"), target
	v.Mode = "Ping (이 PC 단독 측정)"
	v.Info = []kv{
		{"측정 PC → 대상", v.Sender + " → " + v.Receiver},
		{"Mode", v.Mode},
		{"동시 ping 수", fmt.Sprint(p.Streams)},
		{"ping 간격", fmt.Sprintf("%d ms", p.LatencyMs)},
		{"패킷 크기", groupInt(int64(p.Length)) + " 바이트"},
		{"응답 대기", fmt.Sprintf("%d ms (넘으면 손실)", engine.PingTimeout.Milliseconds())},
		{"설정 시간", fmt.Sprintf("%g 초", p.DurationSec)},
		{"시작 시각", v.Started},
	}
	v.Summary = []kv{
		{"보냄 / 응답", groupInt(int64(s.PacketsSent)) + " / " + groupInt(int64(s.PacketsReceived))},
		{"손실", fmt.Sprintf("%s (%s / %s)", fmtPct(s.LossPct), groupInt(int64(s.Lost)), groupInt(int64(s.PacketsSent)))},
	}
	if l := s.Latency; l != nil && l.Received > 0 {
		v.Summary = append(v.Summary,
			kv{"RTT 평균 / p95", fmt.Sprintf("%.2f ms / %.2f ms", l.AvgMs, l.P95Ms)},
			kv{"RTT 최소 / 최대", fmt.Sprintf("%.2f ms / %.2f ms", l.MinMs, l.MaxMs)},
			kv{"지터 (RTT 변동)", fmt.Sprintf("%.3f ms", l.JitterMs)})
	}
	v.Summary = append(v.Summary,
		kv{"응답 데이터량 (참고)", engine.FormatBytes(s.Bytes) + " · " + engine.FormatBits(s.BitsPerSec)},
		kv{"측정 시간", fmt.Sprintf("%.2f 초", s.DurationSec)})
}

func rttInterval(ms int) string {
	if ms <= 0 {
		return "측정 안 함"
	}
	return fmt.Sprintf("%d ms", ms)
}

func nz(s, d string) string {
	if s == "" {
		return d
	}
	return s
}

func buildCharts(r *engine.Result, c engine.Criteria) []template.HTML {
	udp := r.Params.Protocol == "udp"
	ping := r.Params.Protocol == "icmp"
	n := len(r.Intervals)
	xs := make([]float64, n)
	bw, ravg, rmax, rj, uj, loss := mk(n), mk(n), mk(n), mk(n), mk(n), mk(n)
	for i, iv := range r.Intervals {
		xs[i] = iv.End
		bw[i] = iv.Sum.BitsPerSec
		if l := iv.Latency; l != nil && l.Received > 0 {
			ravg[i], rmax[i] = l.AvgMs, l.MaxMs
			if l.Received > 1 {
				rj[i] = l.JitterMs
			}
		}
		if udp {
			uj[i], loss[i] = iv.Sum.JitterMs, iv.Sum.LossPct
		} else if l := iv.Latency; l != nil {
			loss[i] = l.LossPct
		}
	}
	const c1, c2, c3, c4 = "#4f46e5", "#db2777", "#059669", "#d97706"
	msFmt := func(v float64) string { return trim(fmt.Sprintf("%.3f", v)) }
	out := []template.HTML{}
	bwTitle, bwName := "대역폭", "대역폭 (bps)"
	if ping {
		bwTitle, bwName = "응답 데이터량 (참고)", "응답 데이터 (bps)"
	}
	bwSpec := chartSpec{Title: bwTitle, Xs: xs, XMax: r.Params.DurationSec, YFmt: axisBits,
		Series: []series{{Name: bwName, Color: c1, Ys: bw}}}
	if c.MinBitsPerSec > 0 {
		bwSpec.Threshold, bwSpec.ThLabel = c.MinBitsPerSec, "최소 "+engine.FormatBits(c.MinBitsPerSec)
	}
	out = append(out, renderChart(bwSpec))
	rttSpec := chartSpec{Title: "지연시간", Xs: xs, XMax: r.Params.DurationSec, YFmt: msFmt,
		Series: []series{{Name: "RTT 평균 (ms)", Color: c1, Ys: ravg}, {Name: "RTT 최대 (ms)", Color: c2, Ys: rmax}}}
	if c.MaxRTTMs > 0 {
		rttSpec.Threshold, rttSpec.ThLabel = c.MaxRTTMs, fmt.Sprintf("최대 %.2f ms", c.MaxRTTMs)
	}
	out = append(out, renderChart(rttSpec))
	jitSeries := []series{{Name: "RTT 지터 (ms)", Color: c3, Ys: rj}}
	if udp {
		jitSeries = []series{{Name: "UDP 지터 (ms)", Color: c3, Ys: uj}, {Name: "RTT 지터 (ms)", Color: c2, Ys: rj, Dash: true}}
	}
	jitSpec := chartSpec{Title: "지터", Xs: xs, XMax: r.Params.DurationSec, YFmt: msFmt, Series: jitSeries}
	if c.MaxJitterMs > 0 {
		jitSpec.Threshold, jitSpec.ThLabel = c.MaxJitterMs, fmt.Sprintf("최대 %.3f ms", c.MaxJitterMs)
	}
	out = append(out, renderChart(jitSpec))
	lossName := "RTT 프로브 손실률 (%)"
	if udp {
		lossName = "패킷 손실률 (%)"
	} else if ping {
		lossName = "Ping 손실률 (%)"
	}
	lossSpec := chartSpec{Title: "손실", Xs: xs, XMax: r.Params.DurationSec,
		YFmt:   func(v float64) string { return trim(fmt.Sprintf("%.3f", v)) + "%" },
		Series: []series{{Name: lossName, Color: c4, Ys: loss}}}
	if (udp || ping) && c.CheckLoss && c.MaxLossPct > 0 {
		lossSpec.Threshold, lossSpec.ThLabel = c.MaxLossPct, "최대 "+fmtPct(c.MaxLossPct)
	}
	out = append(out, renderChart(lossSpec))
	return out
}

func mk(n int) []float64 {
	s := make([]float64, n)
	for i := range s {
		s[i] = math.NaN()
	}
	return s
}

func buildStreams(r *engine.Result) []streamRow {
	s := r.Summary
	var rows []streamRow
	var tot streamRow
	tot.Name, tot.Sum = "합계", true
	for i, st := range s.Streams {
		row := streamRow{Name: fmt.Sprintf("#%d", i+1), Bytes: st.Bytes, Bps: st.BitsPerSec,
			Packets: st.Packets, Lost: st.Lost, LossPct: st.LossPct, OOO: st.OutOfOrder, Jitter: st.JitterMs}
		rows = append(rows, row)
		tot.Bytes += st.Bytes
		tot.Bps += st.BitsPerSec
		tot.Packets += st.Packets
		tot.Lost += st.Lost
		tot.OOO += st.OutOfOrder
	}
	if len(rows) > 1 {
		tot.LossPct = s.LossPct
		tot.Jitter = s.JitterMs
		rows = append(rows, tot)
	}
	return rows
}
