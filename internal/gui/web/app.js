(() => {
  'use strict';
  const $ = id => document.getElementById(id);

  // ---------- formatting ----------
  const fmtBits = (b, precise) => {
    if (b == null || !isFinite(b)) return '-';
    const d = precise ? 2 : (b >= 100e9 || (b >= 100e6 && b < 1e9) ? 0 : 1);
    if (b >= 1e9) return (b / 1e9).toFixed(d === 0 && b < 10e9 ? 1 : d) + ' Gbps';
    if (b >= 1e6) return (b / 1e6).toFixed(d) + ' Mbps';
    if (b >= 1e3) return (b / 1e3).toFixed(d) + ' Kbps';
    return Math.round(b) + ' bps';
  };
  const fmtAxisBits = v => v === 0 ? '0' : v >= 1e9 ? +(v / 1e9).toFixed(2) + 'G' : v >= 1e6 ? +(v / 1e6).toFixed(1) + 'M' : v >= 1e3 ? +(v / 1e3).toFixed(1) + 'K' : String(Math.round(v));
  const fmtMs = (v, digits = 2) => v == null || !isFinite(v) ? '-' : v.toFixed(v >= 100 ? 0 : digits) + ' ms';
  const fmtPct = v => v == null || !isFinite(v) ? '-' : (v === 0 ? '0' : v < 0.01 ? v.toFixed(4) : v.toFixed(v < 1 ? 3 : 2)) + '%';
  const fmtBytes = b => b >= 2 ** 30 ? (b / 2 ** 30).toFixed(2) + ' GiB' : b >= 2 ** 20 ? (b / 2 ** 20).toFixed(1) + ' MiB' : b >= 1024 ? (b / 1024).toFixed(1) + ' KiB' : b + ' B';
  const fmtInt = n => (n ?? 0).toLocaleString('ko-KR');
  const fmtTime = t => new Date(t).toLocaleString('ko-KR', { hour12: false });
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const store = {
    get(k, d) { try { const v = localStorage.getItem('ttest.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem('ttest.' + k, JSON.stringify(v)); } catch { } },
  };

  function toast(msg, ms = 3500) {
    const t = $('toast');
    t.textContent = msg; t.hidden = false;
    clearTimeout(toast._t); toast._t = setTimeout(() => t.hidden = true, ms);
  }

  async function api(path, body, method) {
    const opt = body !== undefined
      ? { method: method || 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
      : { method: method || 'GET' };
    const r = await fetch(path, opt);
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || r.statusText);
    return j;
  }

  // ---------- presets ----------
  // Criteria are tuned for a live internal network: idle PCs on both ends and
  // other users taking bg percent of the link (default 10%, editable).
  // TCP goodput tops out near 94% of line rate; minus the other users and
  // 1-3% PC background traffic and spread gives the expected range. Only a
  // result clearly below it (85 - bg %) fails. UDP presets send at
  // 90 - bg % (max 85%) so they do not collide with the other users.
  // Same formula as engine.LiveNet (criteria.go), which the reports use.
  const liveNet = bg => ({
    low: Math.max(10, 91 - bg), high: Math.max(12, 93 - bg),
    fail: Math.max(10, 85 - bg), udp: Math.max(10, Math.min(85, 90 - bg)),
  });
  const r1 = v => Math.round(v * 10) / 10, r2 = v => Math.round(v * 100) / 100;
  const SPEEDS = [
    { speed: '100M', mbps: 100, tcpStreams: 2, udpStreams: 1, udpLen: 1460, unit: '1e6', retrans: 2, target: 95, jit: 2 },
    { speed: '1G', mbps: 1000, tcpStreams: 4, udpStreams: 1, udpLen: 1460, unit: '1e6', retrans: 2, target: 95, jit: 2 },
    { speed: '10G', mbps: 10000, tcpStreams: 8, udpStreams: 8, udpLen: 1460, unit: '1e9', retrans: 3, target: 90, jit: 2 },
    { speed: '25G', mbps: 25000, tcpStreams: 8, udpStreams: 8, udpLen: 8972, unit: '1e9', retrans: 3, target: 90 },
  ];
  function buildPresets(bg) {
    const L = liveNet(bg), out = [];
    SPEEDS.forEach(sp => {
      const udpMbps = sp.mbps * L.udp / 100;
      const tcp = { p: { proto: 'tcp', streams: sp.tcpStreams, bw: '', duration: 30, length: '' }, c: { bw: r1(sp.mbps * L.fail / 100), retrans: sp.retrans } };
      const udp = { p: { proto: 'udp', streams: sp.udpStreams, bw: sp.unit === '1e9' ? r2(udpMbps / 1000) : r1(udpMbps), unit: sp.unit, duration: 30, length: sp.udpLen },
        c: { loss: 1, target: sp.target, ...(sp.jit ? { jit: sp.jit } : {}) } };
      out.push({ name: `${sp.speed} TCP`, speed: sp.speed, ...tcp });
      out.push({ name: `${sp.speed} UDP`, speed: sp.speed, ...udp });
      out.push({ name: `${sp.speed} TCP+UDP`, speed: sp.speed, seq: [{ name: `${sp.speed} TCP`, ...tcp }, { name: `${sp.speed} UDP`, ...udp }] });
    });
    out.push(
      { name: '지연 측정', p: { proto: 'udp', streams: 1, bw: 10, unit: '1e6', duration: 60, length: 1460, latency: 50 }, c: { loss: 1, rtt: 5, jit: 2, target: 95 } },
      { name: '장시간 안정성', p: { proto: 'tcp', streams: 4, bw: r1(10 * L.udp), unit: '1e6', duration: 600, length: '' }, c: { bw: r1(10 * Math.max(5, L.fail - 5)), retrans: 1 } },
    );
    return out;
  }
  const bgPct = () => { const v = parseFloat($('bgPct').value); return isFinite(v) ? Math.max(0, Math.min(60, v)) : 10; };
  let PRESETS = buildPresets(10);

  // Switches and routers answer ping from their CPU and rate-limit it, so the
  // ping limits are looser than the limits for traffic through the network.
  const PING_PRESETS = [
    { name: '기본 (1초 간격)', p: { streams: 1, every: 1000, size: 56, duration: 60 }, c: { loss: 1, rtt: 10, jit: 5 } },
    { name: '빠른 ping (10ms)', p: { streams: 1, every: 10, size: 56, duration: 60 }, c: { loss: 2, rtt: 10, jit: 5 } },
    { name: '대용량 1472B', p: { streams: 1, every: 100, size: 1472, duration: 60 }, c: { loss: 1, rtt: 10, jit: 5 } },
    { name: '부하 ping', p: { streams: 8, every: 1, size: 1472, duration: 30 }, c: { loss: 5, rtt: 20 } },
    { name: '장시간 (10분)', p: { streams: 1, every: 200, size: 56, duration: 600 }, c: { loss: 1, rtt: 10, jit: 5 } },
  ];

  // Tooltip text for a preset chip: what the preset passes on.
  function criteriaText(c) {
    const t = [];
    if (c.bw) t.push(`대역폭 ${c.bw >= 1000 ? (c.bw / 1000) + ' Gbps' : c.bw + ' Mbps'} 이상`);
    if (c.loss != null) t.push(`손실 ${c.loss}% 이하`);
    if (c.rtt) t.push(`RTT ${c.rtt} ms 이하`);
    if (c.jit) t.push(`지터 ${c.jit} ms 이하`);
    if (c.retrans) t.push(`TCP 재전송 ${c.retrans}% 이하`);
    if (c.target) t.push(`수신 대역폭 목표의 ${c.target}% 이상`);
    return t.length ? '합격 기준 (운영 내부망): ' + t.join(', ') : '';
  }

  // ---------- form ----------
  const seg = (id, v) => {
    const el = $(id);
    if (v !== undefined) el.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.v === v));
    return el.querySelector('button.on').dataset.v;
  };
  document.querySelectorAll('.seg').forEach(el => el.addEventListener('click', ev => {
    // The click can land on the <small> caption inside a button.
    const btn = ev.target.closest('button');
    if (!btn || !el.contains(btn)) return;
    const e = { target: btn };
    if (el.id === 'mode' && view && view.live) { toast('테스트가 끝난 뒤 Mode를 바꿀 수 있습니다.'); return; }
    seg(el.id, e.target.dataset.v);
    if (el.id === 'mode') {
      applyMode();
      if (isClientMode() && state.server && state.server.running) api('/api/server/stop', {}).catch(() => { });
    }
    if (el.id === 'proto') {
      // buffer sizes do not carry over between TCP and UDP
      const len = parseInt($('length').value, 10);
      if (e.target.dataset.v === 'tcp' && len > 0 && len < 16384) $('length').value = '';
      if (e.target.dataset.v === 'udp' && len > 65507) $('length').value = '';
    }
    updateFormHints(); saveForm();
  }));
  const isClientMode = () => seg('mode') === 'client';
  const isPingMode = () => seg('mode') === 'ping';
  function applyMode() {
    const mode = seg('mode');
    $('serverPane').hidden = mode !== 'server';
    $('clientPane').hidden = mode !== 'client';
    $('pingPane').hidden = mode !== 'ping';
    $('formErr').textContent = '';
    if (!view || (!view.live && !view.record)) {
      $('stateSub').textContent = mode === 'client'
        ? 'Server PC에서 서버를 시작한 뒤, Server 주소를 입력하고 테스트 시작을 누르세요.'
        : mode === 'ping'
          ? '이 PC 한 대로 측정합니다. ping에 응답하는 대상 주소를 입력하고 Ping 시작을 누르세요.'
          : '서버 시작을 누르면 Client PC가 테스트를 시작할 때까지 트래픽 없이 대기합니다.';
    }
  }

  function updateFormHints() {
    const udp = seg('proto') === 'udp';
    $('bwHint').textContent = udp ? '비우면 1 Gbps' : '비우면 최대 속도';
    $('lenLabel').textContent = udp ? '패킷 크기 (바이트)' : '버퍼 크기 (바이트)';
    $('length').placeholder = udp ? '1460' : '128K';
  }

  const formFields = ['srvPort', 'host', 'port', 'duration', 'streams', 'bw', 'bwUnit', 'length', 'latency', 'cBw', 'cLoss', 'cRtt', 'cJit', 'cRetrans', 'cTarget', 'bgPct',
    'pHost', 'pDuration', 'pStreams', 'pEvery', 'pSize', 'pcLoss', 'pcRtt', 'pcJit'];
  function saveForm() {
    const f = { proto: seg('proto'), mode: seg('mode') };
    formFields.forEach(k => f[k] = $(k).value);
    store.set('form', f);
  }
  function loadForm() {
    const f = store.get('form', null);
    if (!f) return;
    formFields.forEach(k => { if (f[k] != null) $(k).value = f[k]; });
    if (f.proto) seg('proto', f.proto);
    if (f.mode) seg('mode', f.mode);
    else if (f.dir) seg('mode', f.dir === 'down' ? 'client' : 'server');
  }
  formFields.forEach(k => $(k).addEventListener('change', saveForm));
  $('duration').addEventListener('input', () => { if (seqRun) setSeq(seqRun); });

  // TCP+UDP: the TCP part runs first, then the UDP part starts by itself.
  // seqRun holds the plan while it is armed or running.
  let seqRun = null;
  function setSeq(plan) {
    seqRun = plan;
    const el = $('seqNote');
    el.hidden = !plan;
    if (plan) el.innerHTML = `<b>${esc(plan.name)}</b> 연속 실행: ${plan.steps.map((st, i) =>
      `<span class="${i === plan.idx && plan.running ? 'cur' : ''}">${i + 1}. ${esc(st.name.split(' ').pop())}</span>`).join(' → ')} (각 ${esc($('duration').value)}초)
      <button class="link" id="seqCancel" title="연속 실행 취소">취소</button>`;
    if (plan) $('seqCancel').onclick = () => { setSeq(null); toast('연속 실행을 취소했습니다. 지금 설정만 한 번 실행합니다.'); };
  }

  function fillForm(pr) {
    const p = pr.p, c = pr.c || {};
    seg('proto', p.proto);
    $('streams').value = p.streams;
    $('bw').value = p.bw;
    if (p.unit) $('bwUnit').value = p.unit;
    $('duration').value = p.duration;
    $('length').value = p.length;
    $('latency').value = p.latency || 100;
    $('cBw').value = c.bw ?? ''; $('cLoss').value = c.loss ?? ''; $('cRtt').value = c.rtt ?? ''; $('cJit').value = c.jit ?? '';
    $('cRetrans').value = c.retrans ?? ''; $('cTarget').value = c.target ?? '';
    if (Object.keys(c).length) $('criteriaBox').open = true;
    updateFormHints(); saveForm();
  }

  let lastPreset = null; // name of the preset last applied
  function applyPreset(pr) {
    if (view && view.live) { toast('테스트가 끝난 뒤 프리셋을 바꿀 수 있습니다.'); return false; }
    lastPreset = pr.name;
    if (pr.seq) {
      fillForm(pr.seq[0]);
      setSeq({ name: pr.name, steps: pr.seq, idx: 0, running: false, records: [] });
    } else {
      fillForm(pr);
      setSeq(null);
    }
    toast(`프리셋 적용: ${pr.name}`, 1800);
    return true;
  }

  const presetTip = pr => pr.seq
    ? `TCP 다음에 UDP를 이어서 실행하고 둘 다 PASS여야 종합 PASS\nTCP ${criteriaText(pr.seq[0].c)}\nUDP ${criteriaText(pr.seq[1].c)}`
    : criteriaText(pr.c || {});
  const presetSelects = [];
  SPEEDS.forEach(sp => {
    const sel = document.createElement('select');
    sel.className = 'chip chip-select';
    sel.innerHTML = `<option value="" selected>${sp.speed} ▾</option>` +
      PRESETS.filter(pr => pr.speed === sp.speed).map(pr => `<option value="${esc(pr.name)}">${esc(pr.name)}</option>`).join('');
    sel.title = `${sp.speed} 프리셋: TCP, UDP, TCP+UDP 중에서 고르세요`;
    sel.onchange = () => {
      const pr = PRESETS.find(x => x.name === sel.value);
      presetSelects.forEach(o => { if (o !== sel) { o.value = ''; o.classList.remove('on'); } });
      if (!pr || !applyPreset(pr)) { sel.value = ''; sel.classList.remove('on'); return; }
      sel.classList.add('on'); sel.title = presetTip(pr);
    };
    presetSelects.push(sel);
    $('presets').appendChild(sel);
  });
  const presetChips = [];
  PRESETS.filter(pr => !pr.speed).forEach(pr => {
    const b = document.createElement('button');
    b.className = 'chip'; b.textContent = pr.name; b.dataset.name = pr.name;
    b.onclick = () => { if (applyPreset(PRESETS.find(x => x.name === pr.name))) presetSelects.forEach(o => { o.value = ''; o.classList.remove('on'); }); };
    presetChips.push(b);
    $('presets').appendChild(b);
  });

  // Other users' share of the link: recompute the presets, the hint and the
  // rate fields of the preset in use (other edits in the form are kept).
  function onBackgroundChange(apply) {
    const bg = bgPct(), L = liveNet(bg);
    PRESETS = buildPresets(bg);
    $('bgHint').textContent = `TCP 정상 ${L.low}~${L.high}% · ${L.fail}% 미만 FAIL · UDP ${L.udp}%로 송신`;
    presetSelects.forEach(sel => { if (sel.value) sel.title = presetTip(PRESETS.find(x => x.name === sel.value)); });
    presetChips.forEach(b => { b.title = criteriaText(PRESETS.find(x => x.name === b.dataset.name).c); });
    if (!apply || !lastPreset || (view && view.live)) return;
    const pr = PRESETS.find(x => x.name === lastPreset);
    if (!pr) return;
    if (seqRun && pr.seq) seqRun.steps = pr.seq;
    const step = pr.seq ? pr.seq[seqRun ? seqRun.idx : 0] : pr;
    $('bw').value = step.p.bw; if (step.p.unit) $('bwUnit').value = step.p.unit;
    $('cBw').value = step.c.bw ?? '';
    saveForm();
  }
  $('bgPct').addEventListener('input', () => onBackgroundChange(true));
  PING_PRESETS.forEach(pr => {
    const b = document.createElement('button');
    b.className = 'chip'; b.textContent = pr.name; b.title = criteriaText(pr.c || {});
    b.onclick = () => {
      const c = pr.c || {};
      $('pStreams').value = pr.p.streams; $('pEvery').value = pr.p.every;
      $('pSize').value = pr.p.size; $('pDuration').value = pr.p.duration;
      $('pcLoss').value = c.loss ?? ''; $('pcRtt').value = c.rtt ?? ''; $('pcJit').value = c.jit ?? '';
      if (Object.keys(c).length) $('pCriteriaBox').open = true;
      saveForm();
      toast(`프리셋 적용: ${pr.name}`, 1800);
    };
    $('pingPresets').appendChild(b);
  });

  function readPingForm() {
    const num = id => { const v = parseFloat($(id).value); return isFinite(v) ? v : 0; };
    return {
      host: $('pHost').value.trim(),
      params: {
        protocol: 'icmp',
        duration_sec: num('pDuration') || 60,
        streams: Math.max(1, Math.round(num('pStreams')) || 1),
        length: Math.round(num('pSize')) || 56,
        interval_sec: 1,
        latency_ms: Math.max(1, Math.round(num('pEvery')) || 100),
      },
      criteria: {
        max_loss_pct: num('pcLoss'),
        check_loss: $('pcLoss').value.trim() !== '',
        max_rtt_ms: num('pcRtt'),
        max_jitter_ms: num('pcJit'),
      },
    };
  }

  function readForm() {
    const num = id => { const v = parseFloat($(id).value); return isFinite(v) ? v : 0; };
    const params = {
      protocol: seg('proto'),
      reverse: true, // the Server PC sends, this Client PC receives
      duration_sec: num('duration') || 10,
      streams: Math.max(1, Math.round(num('streams')) || 1),
      bandwidth: Math.round(num('bw') * parseFloat($('bwUnit').value)),
      length: Math.round(num('length')),
      interval_sec: 1,
      latency_ms: Math.round(num('latency')),
    };
    const criteria = {
      min_bits_per_sec: num('cBw') * 1e6,
      max_loss_pct: num('cLoss'),
      check_loss: $('cLoss').value.trim() !== '',
      max_rtt_ms: num('cRtt'),
      max_jitter_ms: num('cJit'),
      max_retrans_pct: num('cRetrans'),
      min_target_pct: num('cTarget'),
      background_pct: bgPct(),
    };
    if (seqRun && seqRun.running) params.group = seqRun.group;
    return { host: $('host').value.trim(), port: Math.round(num('port')) || 5210, params, criteria };
  }

  // ---------- charts ----------
  const charts = {
    bw: new LineChart($('chBw'), { series: [{ name: '합계', color: '--s1' }], yFormat: (v, tip) => tip ? fmtBits(v, true) : fmtAxisBits(v) }),
    rtt: new LineChart($('chRtt'), { series: [{ name: '평균', color: '--s1' }, { name: '최대', color: '--s2', width: 1.5 }], yFormat: (v, tip) => tip ? fmtMs(v) : +v.toFixed(2) + '' }),
    jit: new LineChart($('chJit'), { series: [{ name: '지터', color: '--s3' }], yFormat: (v, tip) => tip ? fmtMs(v, 3) : +v.toFixed(3) + '' }),
    loss: new LineChart($('chLoss'), { series: [{ name: '손실률', color: '--s4' }], yFormat: (v, tip) => tip ? fmtPct(v) : +v.toFixed(3) + '%' }),
  };

  // ---------- theme and UI size ----------
  // The UI is drawn at 70% of its design size when the window is 1440 px wide
  // or more, and shrinks with the window below that. The size menu multiplies it.
  const BASE_ZOOM = 0.7, REF_WIDTH = 1440;
  const ui = { theme: store.get('theme', 'system'), scale: store.get('scale', 1), font: store.get('font', 1) };
  const FONT_MIN = 0.7, FONT_MAX = 2, FONT_STEP = 0.1;
  function applyView() {
    const root = document.documentElement;
    if (ui.theme === 'light' || ui.theme === 'dark') root.dataset.theme = ui.theme; else delete root.dataset.theme;
    const w = window.innerWidth || REF_WIDTH;
    const z = Math.min(1.6, Math.max(0.4, BASE_ZOOM * ui.scale * Math.min(1, w / REF_WIDTH)));
    root.style.zoom = z;
    root.style.setProperty('--fs', ui.font);
    $('fontVal').textContent = Math.round(ui.font * 100) + '%';
    $('fontDown').disabled = ui.font <= FONT_MIN + 1e-9;
    $('fontUp').disabled = ui.font >= FONT_MAX - 1e-9;
    const eff = w / z; // layout width in CSS px after zoom
    root.classList.toggle('w-narrow', eff < 900);
    root.classList.toggle('w-mid', eff >= 900 && eff < 1250);
    $('themeSel').value = ui.theme;
    $('scaleSel').value = String(ui.scale);
    requestAnimationFrame(() => Object.values(charts).forEach(c => c.draw()));
    // Match the native title bar to what the page shows.
    const dark = ui.theme === 'dark' || (ui.theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    const key = ui.theme + dark;
    if (applyView.last !== key) {
      applyView.last = key;
      api('/api/window/theme', { theme: ui.theme, dark }).catch(() => { });
    }
  }
  function saveView() {
    store.set('theme', ui.theme); store.set('scale', ui.scale); store.set('font', ui.font);
    api('/api/settings', { theme: ui.theme, ui_scale: ui.scale, font_scale: ui.font }).catch(() => { });
  }
  $('themeSel').addEventListener('change', e => { ui.theme = e.target.value; applyView(); saveView(); });
  $('scaleSel').addEventListener('change', e => { ui.scale = parseFloat(e.target.value) || 1; applyView(); saveView(); });
  const setFont = f => { ui.font = Math.round(Math.min(FONT_MAX, Math.max(FONT_MIN, f)) * 10) / 10; applyView(); saveView(); };
  $('fontDown').addEventListener('click', () => setFont(ui.font - FONT_STEP));
  $('fontUp').addEventListener('click', () => setFont(ui.font + FONT_STEP));
  $('fontVal').addEventListener('click', () => setFont(1));
  let resizeRaf = 0;
  window.addEventListener('resize', () => { cancelAnimationFrame(resizeRaf); resizeRaf = requestAnimationFrame(applyView); });
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', applyView);
  applyView();
  api('/api/settings').then(st => {
    ui.theme = st.theme || 'system'; ui.scale = st.ui_scale || 1; ui.font = st.font_scale || 1;
    store.set('theme', ui.theme); store.set('scale', ui.scale); store.set('font', ui.font);
    applyView();
  }).catch(() => { });

  // ---------- view state ----------
  let view = null; // {id, params, criteria, intervals, startedAt, live, record}
  let liveTimer = null;

  function resetView(id, params, criteria, startedAt, live) {
    view = { id, params, criteria: criteria || {}, intervals: [], startedAt: startedAt ? new Date(startedAt) : new Date(), live, record: null };
    const udp = params.protocol === 'udp';
    const icmp = params.protocol === 'icmp';
    charts.bw.setSeries([{ name: icmp ? '응답 데이터량' : '합계', color: '--s1' }]);
    charts.rtt.setSeries([{ name: '평균', color: '--s1' }, { name: '최대', color: '--s2', width: 1.5 }]);
    charts.jit.setSeries(udp
      ? [{ name: 'UDP 지터', color: '--s3' }, { name: 'RTT 지터', color: '--s2', width: 1.5, dash: [4, 3] }]
      : [{ name: 'RTT 지터', color: '--s3' }]);
    charts.loss.setSeries(udp
      ? [{ name: '패킷 손실률', color: '--s4' }]
      : [{ name: icmp ? 'Ping 손실률' : 'RTT 프로브 손실률', color: '--s4' }]);
    $('chBwTitle').textContent = icmp ? '응답 데이터량 (참고용, 대역폭 아님)' : '대역폭';
    $('chRttTitle').textContent = icmp ? '지연시간 (Ping RTT)' : '지연시간 (RTT)';
    $('chJitTitle').textContent = udp ? '지터 (UDP · RTT)' : '지터 (RTT 변동)';
    $('chLossTitle').textContent = udp ? '패킷 손실' : icmp ? 'Ping 손실 (1초 안에 응답 없음)' : '프로브 손실 (TCP는 재전송으로 손실이 보정됨)';
    $('kBw').querySelector('.k-label').textContent = icmp ? '응답 데이터량 (참고)' : '대역폭';
    Object.values(charts).forEach(c => c.opts.xMax = params.duration_sec);
    const c = view.criteria;
    charts.bw.setThreshold(c.min_bits_per_sec > 0 ? { value: c.min_bits_per_sec, label: '최소 ' + fmtBits(c.min_bits_per_sec) } : null);
    charts.rtt.setThreshold(c.max_rtt_ms > 0 ? { value: c.max_rtt_ms, label: '최대 ' + fmtMs(c.max_rtt_ms) } : null);
    charts.jit.setThreshold(c.max_jitter_ms > 0 ? { value: c.max_jitter_ms, label: '최대 ' + fmtMs(c.max_jitter_ms, 3) } : null);
    charts.loss.setThreshold((udp || icmp) && c.check_loss && c.max_loss_pct > 0 ? { value: c.max_loss_pct, label: '최대 ' + fmtPct(c.max_loss_pct) } : null);
    $('summaryBox').hidden = true;
    $('verdict').hidden = true;
    $('intervalTable').querySelector('tbody').innerHTML = '';
    buildTableHeads(params.protocol);
    renderStreams();
    renderKpis();
    setProgress(0);
  }

  function buildTableHeads(proto) {
    const udp = proto === 'udp';
    if (proto === 'icmp') {
      $('streamTable').querySelector('thead').innerHTML = '<tr><th>ping</th><th>보냄</th><th>응답</th><th>손실</th><th>손실률</th><th>지터</th><th>응답 데이터</th></tr>';
      $('intervalTable').querySelector('thead').innerHTML = '<tr><th>구간</th><th>보냄</th><th>응답</th><th>손실률</th><th>RTT 평균</th><th>RTT 최소</th><th>RTT 최대</th><th>지터</th></tr>';
      return;
    }
    $('streamTable').querySelector('thead').innerHTML = udp
      ? '<tr><th>스트림</th><th>현재 대역폭</th><th>평균 대역폭</th><th>수신량</th><th>수신 패킷</th><th>손실</th><th>손실률</th><th>지터</th><th>순서 뒤바뀜</th></tr>'
      : '<tr><th>스트림</th><th>현재 대역폭</th><th>평균 대역폭</th><th>수신량</th></tr>';
    $('intervalTable').querySelector('thead').innerHTML = udp
      ? '<tr><th>구간</th><th>전송량</th><th>대역폭</th><th>지터</th><th>손실/전체</th><th>손실률</th><th>RTT 평균</th><th>RTT 최대</th></tr>'
      : '<tr><th>구간</th><th>전송량</th><th>대역폭</th><th>RTT 평균</th><th>RTT 최대</th><th>RTT 지터</th></tr>';
  }

  function fullIntervals() {
    // exclude a short trailing partial interval from min/max
    const ivs = view.intervals;
    if (ivs.length > 1) {
      const last = ivs[ivs.length - 1];
      if (last.end - last.start < 0.5 * (view.params.interval_sec || 1)) return ivs.slice(0, -1);
    }
    return ivs;
  }

  function addInterval(iv) {
    view.intervals.push(iv);
    const udp = view.params.protocol === 'udp';
    const lat = iv.latency;
    const hasLat = lat && lat.received > 0;
    charts.bw.push(iv.end, [iv.sum.bits_per_sec]);
    charts.rtt.push(iv.end, [hasLat ? lat.avg_ms : null, hasLat ? lat.max_ms : null]);
    charts.jit.push(iv.end, udp ? [iv.sum.jitter_ms || 0, hasLat ? lat.jitter_ms : null] : [hasLat ? lat.jitter_ms : null]);
    charts.loss.push(iv.end, [udp ? (iv.sum.loss_pct || 0) : (lat ? lat.loss_pct : null)]);
    appendIntervalRow(iv);
    renderStreams();
    renderKpis();
    if (view.live) setProgress(iv.end / view.params.duration_sec);
  }

  function appendIntervalRow(iv) {
    const udp = view.params.protocol === 'udp';
    const l = iv.latency && iv.latency.received > 0 ? iv.latency : null;
    const s = iv.sum;
    const tr = document.createElement('tr');
    if (view.params.protocol === 'icmp') {
      const L = iv.latency || { sent: 0, received: 0, loss_pct: 0 };
      tr.innerHTML = `<td>${iv.start.toFixed(1)}–${iv.end.toFixed(1)}s</td><td>${fmtInt(L.sent)}</td><td>${fmtInt(L.received)}</td><td>${fmtPct(L.loss_pct || 0)}</td><td>${l ? fmtMs(l.avg_ms) : '-'}</td><td>${l ? fmtMs(l.min_ms) : '-'}</td><td>${l ? fmtMs(l.max_ms) : '-'}</td><td>${l && l.received > 1 ? fmtMs(l.jitter_ms, 3) : '-'}</td>`;
      $('intervalTable').querySelector('tbody').appendChild(tr);
      return;
    }
    tr.innerHTML = udp
      ? `<td>${iv.start.toFixed(1)}–${iv.end.toFixed(1)}s</td><td>${fmtBytes(s.bytes)}</td><td>${fmtBits(s.bits_per_sec, true)}</td><td>${fmtMs(s.jitter_ms || 0, 3)}</td><td>${fmtInt(s.lost || 0)}/${fmtInt((s.packets || 0) + (s.lost || 0))}</td><td>${fmtPct(s.loss_pct || 0)}</td><td>${l ? fmtMs(l.avg_ms) : '-'}</td><td>${l ? fmtMs(l.max_ms) : '-'}</td>`
      : `<td>${iv.start.toFixed(1)}–${iv.end.toFixed(1)}s</td><td>${fmtBytes(s.bytes)}</td><td>${fmtBits(s.bits_per_sec, true)}</td><td>${l ? fmtMs(l.avg_ms) : '-'}</td><td>${l ? fmtMs(l.max_ms) : '-'}</td><td>${l ? fmtMs(l.jitter_ms) : '-'}</td>`;
    $('intervalTable').querySelector('tbody').appendChild(tr);
  }

  function aggregate() {
    const ivs = view.intervals, full = fullIntervals();
    const udp = view.params.protocol === 'udp';
    const a = { cur: null, avg: null, min: null, max: null, rttCur: null, rttAvg: null, rttMax: null, jitCur: null, jitAvg: null, lossCur: null, lost: 0, total: 0 };
    if (!ivs.length) return a;
    const last = ivs[ivs.length - 1];
    let bytes = 0, dur = 0;
    ivs.forEach(iv => { bytes += iv.sum.bytes; dur += iv.end - iv.start; });
    a.avg = dur > 0 ? bytes * 8 / dur : 0;
    const bps = full.map(iv => iv.sum.bits_per_sec);
    a.min = Math.min(...bps); a.max = Math.max(...bps);
    a.cur = (full[full.length - 1] || last).sum.bits_per_sec;
    let rs = 0, rn = 0;
    ivs.forEach(iv => {
      const l = iv.latency;
      if (l && l.received > 0) { rs += l.avg_ms * l.received; rn += l.received; a.rttMax = Math.max(a.rttMax ?? 0, l.max_ms); a.rttCur = l.avg_ms; }
    });
    a.rttAvg = rn ? rs / rn : null;
    if (udp) {
      const js = ivs.filter(iv => iv.sum.packets > 0).map(iv => iv.sum.jitter_ms || 0);
      a.jitCur = js.length ? js[js.length - 1] : 0;
      a.jitAvg = js.length ? js.reduce((x, y) => x + y, 0) / js.length : 0;
      ivs.forEach(iv => { a.lost += iv.sum.lost || 0; a.total += (iv.sum.packets || 0) + (iv.sum.lost || 0); });
      a.lossCur = a.total ? a.lost * 100 / a.total : 0;
    } else {
      const js = ivs.filter(iv => iv.latency && iv.latency.received > 1).map(iv => iv.latency.jitter_ms);
      a.jitCur = js.length ? js[js.length - 1] : null;
      a.jitAvg = js.length ? js.reduce((x, y) => x + y, 0) / js.length : null;
      ivs.forEach(iv => { if (iv.latency) { a.total += iv.latency.sent; a.lost += Math.max(0, iv.latency.sent - iv.latency.received); } });
      a.lossCur = a.total ? a.lost * 100 / a.total : null;
    }
    return a;
  }

  function kpi(id, val, sub, state) {
    const el = $(id);
    el.querySelector('.k-val').textContent = val;
    el.querySelector('.k-sub').textContent = sub;
    el.classList.toggle('good', state === true);
    el.classList.toggle('bad', state === false);
  }

  function renderKpis() {
    if (!view) return;
    const udp = view.params.protocol === 'udp';
    const c = view.criteria;
    const done = view.record && view.record.result;
    const S = done ? view.record.result.summary : null;
    const a = aggregate();
    const judge = (enabled, ok) => enabled ? ok : undefined;

    const bwMain = done ? S.bits_per_sec : a.cur;
    kpi('kBw', fmtBits(bwMain, true),
      `평균 ${fmtBits(done ? S.bits_per_sec : a.avg)} · 최소 ${fmtBits(done ? S.min_bits_per_sec : a.min)} · 최대 ${fmtBits(done ? S.max_bits_per_sec : a.max)}`,
      bwMain != null ? judge(c.min_bits_per_sec > 0, (done ? S.bits_per_sec : a.avg) >= c.min_bits_per_sec) : undefined);

    const L = done ? S.latency : null;
    const rttMain = done ? (L && L.received ? L.avg_ms : null) : a.rttCur;
    kpi('kRtt', fmtMs(rttMain),
      done && L && L.received ? `최소 ${fmtMs(L.min_ms)} · p95 ${fmtMs(L.p95_ms)} · 최대 ${fmtMs(L.max_ms)}` : `평균 ${fmtMs(a.rttAvg)} · 최대 ${fmtMs(a.rttMax)}`,
      rttMain != null ? judge(c.max_rtt_ms > 0, (done ? rttMain : a.rttAvg) <= c.max_rtt_ms) : undefined);

    let jit = done ? (udp ? S.jitter_ms : (L ? L.jitter_ms : null)) : a.jitCur;
    kpi('kJit', fmtMs(jit, 3), (udp ? 'UDP 도착 간격 지터' : 'RTT 변동') + (done ? '' : ` · 평균 ${fmtMs(a.jitAvg, 3)}`),
      jit != null ? judge(c.max_jitter_ms > 0, (done ? jit : a.jitAvg) <= c.max_jitter_ms) : undefined);

    if (udp) {
      const lossPct = done ? S.loss_pct || 0 : a.lossCur;
      const lost = done ? S.lost || 0 : a.lost;
      const total = done ? S.packets_sent || 0 : a.total;
      kpi('kLoss', fmtPct(lossPct), `${fmtInt(lost)} / ${fmtInt(total)} 패킷` + (done && S.out_of_order ? ` · 순서 뒤바뀜 ${fmtInt(S.out_of_order)}` : ''),
        lossPct != null ? judge(c.check_loss, lossPct <= c.max_loss_pct) : undefined);
    } else if (view.params.protocol === 'icmp') {
      const lp = done ? (S.loss_pct || 0) : a.lossCur;
      const lost = done ? S.lost || 0 : a.lost, total = done ? S.packets_sent || 0 : a.total;
      kpi('kLoss', lp == null ? '-' : fmtPct(lp), `${fmtInt(lost)} / ${fmtInt(total)} ping 응답 없음`,
        lp != null ? judge(c.check_loss, lp <= c.max_loss_pct) : undefined);
    } else {
      const lp = done ? (L ? L.loss_pct : null) : a.lossCur;
      kpi('kLoss', lp == null ? '-' : fmtPct(lp), 'TCP: RTT 프로브 손실률', undefined);
    }
  }

  function renderStreams() {
    const tb = $('streamTable').querySelector('tbody');
    if (!view || !view.intervals.length) { tb.innerHTML = '<tr><td colspan="9" class="muted">데이터 없음</td></tr>'; return; }
    const udp = view.params.protocol === 'udp';
    const ivs = view.intervals, full = fullIntervals();
    const lastFull = full[full.length - 1];
    if (view.params.protocol === 'icmp') {
      const final = view.record && view.record.result ? view.record.result.summary.streams : null;
      const n = ivs[0].streams.length, rows = [], tot = { recv: 0, lost: 0, bytes: 0 };
      for (let i = 0; i < n; i++) {
        let recv = 0, lost = 0, bytes = 0, js = [];
        ivs.forEach(iv => { const s = iv.streams[i]; if (!s) return; recv += s.packets || 0; lost += s.lost || 0; bytes += s.bytes; if (s.jitter_ms) js.push(s.jitter_ms); });
        let jit = js.length ? js.reduce((a, b) => a + b, 0) / js.length : null;
        if (final && final[i]) { recv = final[i].packets || 0; lost = final[i].lost || 0; bytes = final[i].bytes; jit = final[i].jitter_ms ?? jit; }
        tot.recv += recv; tot.lost += lost; tot.bytes += bytes;
        const sent = recv + lost;
        rows.push(`<tr><td>#${i + 1}</td><td>${fmtInt(sent)}</td><td>${fmtInt(recv)}</td><td>${fmtInt(lost)}</td><td>${fmtPct(sent ? lost * 100 / sent : 0)}</td><td>${jit == null ? '-' : fmtMs(jit, 3)}</td><td>${fmtBytes(bytes)}</td></tr>`);
      }
      if (n > 1) {
        const sent = tot.recv + tot.lost;
        rows.push(`<tr class="sum"><td>합계</td><td>${fmtInt(sent)}</td><td>${fmtInt(tot.recv)}</td><td>${fmtInt(tot.lost)}</td><td>${fmtPct(sent ? tot.lost * 100 / sent : 0)}</td><td></td><td>${fmtBytes(tot.bytes)}</td></tr>`);
      }
      tb.innerHTML = rows.join('');
      return;
    }
    const n = ivs[0].streams.length;
    const dur = ivs.reduce((s, iv) => s + iv.end - iv.start, 0);
    const final = view.record && view.record.result ? view.record.result.summary.streams : null;
    const rows = [];
    const tot = { bytes: 0, packets: 0, lost: 0, ooo: 0, cur: 0 };
    for (let i = 0; i < n; i++) {
      let bytes = 0, packets = 0, lost = 0, ooo = 0, js = [];
      ivs.forEach(iv => { const s = iv.streams[i]; if (!s) return; bytes += s.bytes; packets += s.packets || 0; lost += s.lost || 0; ooo += s.out_of_order || 0; if (s.packets) js.push(s.jitter_ms || 0); });
      if (final && final[i]) { bytes = final[i].bytes; if (udp) { packets = final[i].packets || 0; lost = final[i].lost || 0; } }
      const cur = lastFull.streams[i] ? lastFull.streams[i].bits_per_sec : 0;
      const avg = dur > 0 ? bytes * 8 / dur : 0;
      const jit = js.length ? js.reduce((a, b) => a + b, 0) / js.length : 0;
      tot.bytes += bytes; tot.packets += packets; tot.lost += lost; tot.ooo += ooo; tot.cur += cur;
      rows.push(udp
        ? `<tr><td>#${i + 1}</td><td>${fmtBits(cur, true)}</td><td>${fmtBits(avg, true)}</td><td>${fmtBytes(bytes)}</td><td>${fmtInt(packets)}</td><td>${fmtInt(lost)}</td><td>${fmtPct(packets + lost ? lost * 100 / (packets + lost) : 0)}</td><td>${fmtMs(jit, 3)}</td><td>${fmtInt(ooo)}</td></tr>`
        : `<tr><td>#${i + 1}</td><td>${fmtBits(cur, true)}</td><td>${fmtBits(avg, true)}</td><td>${fmtBytes(bytes)}</td></tr>`);
    }
    if (n > 1) {
      const avg = dur > 0 ? tot.bytes * 8 / dur : 0;
      rows.push(udp
        ? `<tr class="sum"><td>합계</td><td>${fmtBits(tot.cur, true)}</td><td>${fmtBits(avg, true)}</td><td>${fmtBytes(tot.bytes)}</td><td>${fmtInt(tot.packets)}</td><td>${fmtInt(tot.lost)}</td><td>${fmtPct(tot.packets + tot.lost ? tot.lost * 100 / (tot.packets + tot.lost) : 0)}</td><td></td><td>${fmtInt(tot.ooo)}</td></tr>`
        : `<tr class="sum"><td>합계</td><td>${fmtBits(tot.cur, true)}</td><td>${fmtBits(avg, true)}</td><td>${fmtBytes(tot.bytes)}</td></tr>`);
    }
    tb.innerHTML = rows.join('');
  }

  function setProgress(f) { $('progressBar').style.width = Math.max(0, Math.min(1, f)) * 100 + '%'; }

  const dirLabel = (p, role) => role === 'server'
    ? (p.reverse ? 'Server 모드 · 이 PC → Client' : 'Server 모드 · Client → 이 PC')
    : (p.reverse ? 'Client 모드 · Server → 이 PC' : 'Client 모드 · 이 PC → Server');
  const describe = (p, role) => p.protocol === 'icmp'
    ? `Ping (이 PC 단독) · 동시 ${p.streams} · 간격 ${p.latency_ms} ms · ${fmtInt(p.length)} 바이트 · ${p.duration_sec}초`
    : `${p.protocol.toUpperCase()} · ${dirLabel(p, role)} · 스트림 ${p.streams} · ${p.duration_sec}초` + (p.bandwidth ? ` · 목표 ${fmtBits(p.bandwidth)}` : '');

  const CHECK_NAMES = { bandwidth: '평균 대역폭', loss: '패킷 손실률', rtt: '평균 RTT', jitter: '지터', retrans: 'TCP 재전송률', target: '목표 대비 수신 대역폭' };
  const checkTag = c => c.skipped ? '<span class="tag none">측정 불가</span>' : `<span class="tag ${c.pass ? 'pass' : 'fail'}">${c.pass ? 'PASS' : 'FAIL'}</span>`;

  function finishView(rec) {
    view.record = rec; view.live = false;
    stopLiveTimer();
    setProgress(1);
    const r = rec.result, s = r.summary, udp = r.params.protocol === 'udp';
    $('stateText').textContent = rec.stopped ? '중지됨 (부분 결과)' : '테스트 완료';
    $('stateSub').textContent = `${rec.target} · ${describe(r.params, rec.role)} · ${fmtTime(rec.created_at)}`;
    const v = rec.verdict, vd = $('verdict');
    vd.hidden = false;
    vd.className = 'verdict ' + (!v.evaluated ? 'none' : v.pass ? 'pass' : 'fail'); vd.title = '';
    vd.textContent = !v.evaluated ? '판정 기준 없음' : v.pass ? 'PASS' : 'FAIL';

    const L0 = s.latency;
    const items = r.params.protocol === 'icmp' ? [
      ['보냄 / 응답', `${fmtInt(s.packets_sent || 0)} / ${fmtInt(s.packets_received || 0)}`],
      ['손실', `${fmtPct(s.loss_pct || 0)} (${fmtInt(s.lost || 0)}/${fmtInt(s.packets_sent || 0)})`],
      ['RTT 평균 / p95', L0 && L0.received ? `${fmtMs(L0.avg_ms)} / ${fmtMs(L0.p95_ms)}` : '-'],
      ['RTT 최소 / 최대', L0 && L0.received ? `${fmtMs(L0.min_ms)} / ${fmtMs(L0.max_ms)}` : '-'],
      ['지터 (RTT 변동)', L0 && L0.received > 1 ? fmtMs(L0.jitter_ms, 3) : '-'],
      ['응답 데이터량 (참고)', `${fmtBytes(s.bytes)} · ${fmtBits(s.bits_per_sec, true)}`],
      ['측정 시간', s.duration_sec.toFixed(2) + ' 초'],
    ] : [
      ['평균 대역폭', fmtBits(s.bits_per_sec, true)],
      ['최소 / 최대', `${fmtBits(s.min_bits_per_sec)} / ${fmtBits(s.max_bits_per_sec)}`],
      ['수신량 (송신량)', `${fmtBytes(s.bytes)} (${fmtBytes(s.sent_bytes)})`],
      ['측정 시간', s.duration_sec.toFixed(2) + ' 초'],
    ];
    if (r.params.protocol === 'tcp') items.push(['TCP 재전송', s.retrans_known
      ? `${fmtPct(s.retrans_pct || 0)} (${fmtBytes(s.retrans_bytes || 0)})` : '측정 불가']);
    if (udp && r.params.bandwidth) items.push(['목표 대비 수신', `${(s.bits_per_sec * 100 / r.params.bandwidth).toFixed(1)}% (목표 ${fmtBits(r.params.bandwidth)})`]);
    if (udp) items.push(
      ['패킷 손실', `${fmtPct(s.loss_pct || 0)} (${fmtInt(s.lost || 0)}/${fmtInt(s.packets_sent || 0)})`],
      ['UDP 지터', fmtMs(s.jitter_ms || 0, 3)],
      ['순서 뒤바뀜', fmtInt(s.out_of_order || 0)]);
    const L = s.latency;
    if (r.params.protocol !== 'icmp' && L && L.received) items.push(
      ['RTT 평균 / p95', `${fmtMs(L.avg_ms)} / ${fmtMs(L.p95_ms)}`],
      ['RTT 최소 / 최대', `${fmtMs(L.min_ms)} / ${fmtMs(L.max_ms)}`],
      ['RTT 지터', fmtMs(L.jitter_ms)],
      ['프로브 손실', `${fmtPct(L.loss_pct)} (${L.sent - L.received}/${L.sent})`]);
    $('summaryGrid').innerHTML = items.map(([k, val]) => `<div><span>${k}</span><b>${val}</b></div>`).join('');
    $('summaryMeta').textContent = r.params.protocol === 'icmp'
      ? `${r.client_host || '이 PC'} → ${r.server_host ? r.server_host + ' (' + r.server + ')' : r.server}`
      : r.client_host && r.server_host
      ? (r.params.reverse ? `${r.server_host} → ${r.client_host}` : `${r.client_host} → ${r.server_host}`) : '';
    $('checks').innerHTML = v.evaluated
      ? `<table><thead><tr><th>판정 항목</th><th>기준</th><th>측정값</th><th>결과</th></tr></thead><tbody>${v.checks.map(c =>
        `<tr><td>${CHECK_NAMES[c.name] || c.name}</td><td>${esc(c.limit)}</td><td>${esc(c.measured)}</td><td>${checkTag(c)}</td></tr>`).join('')}</tbody></table>`
      : '';
    $('dlJson').onclick = () => { location.href = `/api/results/${rec.id}?download=1`; };
    $('dlCsv').onclick = () => { location.href = `/api/results/${rec.id}/csv`; };
    $('openReport').textContent = '보고서 보기 / PDF';
    $('dlReport').textContent = '보고서 HTML 저장';
    $('dlReport').onclick = () => { location.href = `/api/results/${rec.id}/report?download=1`; };
    $('openReport').onclick = () => { window.open(`/api/results/${rec.id}/report`, '_blank'); };
    $('summaryBox').hidden = false;
    renderStreams();
    renderKpis();
  }

  function startLiveTimer() {
    stopLiveTimer();
    liveTimer = setInterval(() => {
      if (!view || !view.live) return;
      const el = (Date.now() - view.startedAt.getTime()) / 1000;
      const total = view.params.duration_sec;
      setProgress(el / total);
      const rem = Math.max(0, total - el);
      $('stateSub').textContent = `${view.target} · ${describe(view.params, view.role)} · 남은 시간 ${rem.toFixed(0)}초`;
    }, 250);
  }
  function stopLiveTimer() { clearInterval(liveTimer); liveTimer = null; }

  function setRunning(running) {
    [['startBtn', '테스트'], ['pingBtn', 'Ping']].forEach(([id, label]) => {
      const b = $(id);
      b.textContent = running ? `${label} 중지` : `${label} 시작`;
      b.className = 'btn big ' + (running ? 'danger' : 'primary');
      b.dataset.running = running ? '1' : '';
    });
  }

  function beginLive(lt) {
    resetView(lt.id, lt.params, lt.criteria, lt.started_at, true);
    view.target = lt.target;
    view.role = lt.role;
    $('stateText').textContent = lt.role === 'server' ? 'Client 요청으로 트래픽 송신 중' : lt.role === 'ping' ? 'Ping 측정 중' : '테스트 진행 중';
    (lt.intervals || []).forEach(addInterval);
    if (lt.role === 'server') renderServer(state.server || {});
    else setRunning(true);
    startLiveTimer();
  }

  // ---------- actions ----------
  async function startOrStop(btnId, req, hostId, missing) {
    $('formErr').textContent = '';
    if ($(btnId).dataset.running) {
      try { await api('/api/test/stop', {}); } catch (e) { toast(e.message); }
      return;
    }
    if (!req.host) { $('formErr').textContent = missing; $(hostId).focus(); return; }
    saveForm();
    $(btnId).disabled = true;
    try {
      const lt = await api('/api/test/start', req);
      if (!view || view.id !== lt.id) beginLive(lt);
      return lt;
    } catch (e) {
      $('formErr').textContent = e.message;
      return null;
    } finally {
      $(btnId).disabled = false;
    }
  }
  async function runSeqStep() {
    seqRun.running = true; setSeq(seqRun);
    const plan = seqRun;
    const lt = await startOrStop('startBtn', readForm(), 'host', '상대 PC 주소를 입력하세요.');
    if (seqRun !== plan) return;
    if (lt) plan.curId = lt.id; else setSeq(null);
  }
  $('startBtn').onclick = () => {
    if (seqRun && !seqRun.running && !$('startBtn').dataset.running) {
      if (!$('host').value.trim()) { $('formErr').textContent = '상대 PC 주소를 입력하세요.'; $('host').focus(); return; }
      seqRun.idx = 0; seqRun.records = [];
      seqRun.group = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      runSeqStep();
      return;
    }
    startOrStop('startBtn', readForm(), 'host', '상대 PC 주소를 입력하세요.');
  };

  // Called when a test of a running TCP+UDP plan ends: start the next part,
  // or show the combined verdict after the last one.
  function seqDone(rec) {
    const plan = seqRun;
    plan.records.push(rec);
    if (rec.stopped) { setSeq(null); toast('테스트를 중지해서 연속 실행을 멈췄습니다.'); return; }
    if (plan.idx + 1 < plan.steps.length) {
      plan.idx++;
      // The UDP part keeps the test time the user set for the TCP part.
      const dur = $('duration').value;
      fillForm(plan.steps[plan.idx]);
      $('duration').value = dur; saveForm();
      setSeq(plan);
      $('stateSub').textContent += ` · 잠시 후 ${plan.steps[plan.idx].name} 시작`;
      setTimeout(() => { if (seqRun === plan) runSeqStep(); }, 2000);
      return;
    }
    const parts = plan.records.map(r => {
      const v = r.verdict;
      return { proto: r.result.params.protocol.toUpperCase(), ok: v.evaluated && v.pass, txt: !v.evaluated ? '판정 없음' : v.pass ? 'PASS' : 'FAIL' };
    });
    const ok = parts.every(x => x.ok);
    const vd = $('verdict');
    vd.hidden = false;
    vd.className = 'verdict ' + (ok ? 'pass' : 'fail');
    vd.textContent = (ok ? 'PASS' : 'FAIL');
    vd.title = '종합 판정 (TCP와 UDP 모두 PASS여야 PASS)';
    $('stateText').textContent = `${plan.name} 완료 · 종합 ${ok ? 'PASS' : 'FAIL'}`;
    $('stateSub').textContent = parts.map(x => `${x.proto} ${x.txt}`).join(' · ') + ' — 아래는 마지막(UDP) 결과입니다. TCP 결과는 테스트 이력에서 열 수 있습니다.';
    const first = plan.records[0].id;
    $('openReport').textContent = '통합 보고서 보기 / PDF';
    $('dlReport').textContent = '통합 보고서 HTML 저장';
    $('dlReport').onclick = () => { location.href = `/api/results/${first}/report?combined=1&download=1`; };
    $('openReport').onclick = () => { window.open(`/api/results/${first}/report?combined=1`, '_blank'); };
    plan.running = false; plan.idx = 0; plan.records = [];
    const dur = $('duration').value;
    fillForm(plan.steps[0]);
    $('duration').value = dur; saveForm();
    setSeq(plan);
    toast(`${plan.name} 종합 ${ok ? 'PASS' : 'FAIL'}`, 4000);
  }
  $('pingBtn').onclick = () => startOrStop('pingBtn', readPingForm(), 'pHost', 'ping을 보낼 대상 주소를 입력하세요.');

  $('srvStartBtn').onclick = async () => {
    $('formErr').textContent = '';
    try {
      if (state.server && state.server.running) {
        if (view && view.live && view.role === 'server') { toast('Client의 테스트가 끝난 뒤 서버를 중지할 수 있습니다.'); return; }
        await api('/api/server/stop', {});
      } else {
        await api('/api/server/start', { port: parseInt($('srvPort').value, 10) || 5210 });
      }
    } catch (e) { $('formErr').textContent = '서버: ' + e.message; }
    saveForm();
    refreshStatus();
  };

  $('quitBtn').onclick = async () => {
    const b = $('quitBtn');
    if (!b.dataset.armed) {
      b.dataset.armed = '1'; b.textContent = '정말 종료?'; b.classList.add('danger');
      setTimeout(() => { delete b.dataset.armed; b.textContent = '종료'; b.classList.remove('danger'); }, 3000);
      return;
    }
    try { await api('/api/quit', {}); } catch { }
    quitting = true;
    $('quitOverlay').hidden = false;
  };
  let quitting = false;

  // ---------- server status / history ----------
  const state = { server: null };
  function renderServer(s) {
    state.server = s;
    const serving = view && view.live && view.role === 'server';
    $('srvDot').className = 'dot ' + (s.running ? 'on' : 'off');
    $('srvText').textContent = s.running ? `서버 실행 중 (포트 ${s.port})` : '서버 꺼짐';
    const b = $('srvStartBtn');
    b.textContent = s.running ? '서버 중지' : '서버 시작';
    b.className = 'btn big ' + (s.running ? 'danger' : 'primary');
    const st = $('srvState');
    st.className = 'srv-state' + (serving ? ' busy' : s.running ? ' on' : '');
    st.textContent = serving ? `${view.target}로 트래픽 송신 중`
      : s.running ? `Client 연결 대기 중 (포트 ${s.port}). Client PC에서 테스트를 시작하면 트래픽을 보냅니다.`
      : (s.error ? `서버 시작 실패: ${s.error}` : '서버가 꺼져 있습니다.');
  }

  // ---------- this PC's addresses ----------
  // A PC with VMware/VirtualBox/Hyper-V/VPN adapters can have many addresses.
  // Show the one in use (default route) up front and fold the rest away.
  let lastIfKey = '';
  function renderAddrs(list) {
    const key = JSON.stringify(list);
    if (key === lastIfKey) return;
    lastIfKey = key;
    const v4 = list.filter(n => !n.v6);
    const main = v4.find(n => n.primary) || v4.find(n => !n.virtual) || v4[0];
    const phys = v4.filter(n => !n.virtual), virt = v4.filter(n => n.virtual), v6 = list.filter(n => n.v6);

    // top bar: one chip + "+N" button with a popover listing everything
    const chip = $('addrs'), more = $('addrMore');
    if (main) {
      chip.innerHTML = `<b>${esc(main.ip)}</b><span>${esc(main.name)}</span>`;
      chip.title = main.primary ? '기본 경로(인터넷)에 쓰이는 주소' : '';
      chip.hidden = false;
    } else chip.hidden = true;
    const others = list.length - (main ? 1 : 0);
    more.hidden = others <= 0;
    more.textContent = '+' + others;
    const item = n => `<li${n === main ? ' class="main"' : ''}><b>${esc(n.ip)}</b><span>${esc(n.name)}</span></li>`;
    const group = (title, arr) => arr.length ? `<h4>${title} <small>${arr.length}</small></h4><ul>${arr.map(item).join('')}</ul>` : '';
    $('addrPop').innerHTML = group('물리 어댑터', phys) + group('가상 어댑터 (VM·VPN 등)', virt) + group('IPv6', v6) ||
      '<p class="muted">네트워크 연결 없음</p>';

    // Server pane: physical addresses big, virtual ones folded
    const row = n => `<div class="${n.primary ? 'primary' : ''}"><b>${esc(n.ip)}</b><span>${n.primary ? '<i class="pill">사용 중</i>' : ''}${esc(n.name)}</span></div>`;
    const fold = (label, arr, cls) => arr.length ? `<details class="ip-fold ${cls}"><summary>${label} ${arr.length}개</summary>${arr.map(row).join('')}</details>` : '';
    const top = phys.length ? phys : virt.slice(0, 1);
    const rest = phys.length ? virt : virt.slice(1);
    const open = new Set([...document.querySelectorAll('#ipList details[open]')].map(d => d.className));
    $('ipList').innerHTML = list.length
      ? top.map(row).join('') + fold('가상 어댑터', rest, 'virt') + fold('IPv6 주소', v6, 'v6')
      : '<span class="muted">네트워크 연결 없음</span>';
    document.querySelectorAll('#ipList details').forEach(d => { if (open.has(d.className)) d.open = true; });
  }
  (function initAddrPop() {
    const pop = $('addrPop'), btn = $('addrMore');
    const show = on => { pop.hidden = !on; btn.setAttribute('aria-expanded', on); };
    btn.addEventListener('click', e => { e.stopPropagation(); show(pop.hidden); });
    pop.addEventListener('click', e => e.stopPropagation());
    document.addEventListener('click', () => show(false));
    document.addEventListener('keydown', e => { if (e.key === 'Escape') show(false); });
  })();

  async function refreshStatus() {
    try {
      const st = await api('/api/status');
      $('hostname').textContent = st.hostname;
      $('version').textContent = 'v' + st.version;
      renderAddrs(st.interfaces || []);
      if (document.activeElement !== $('resultsDir')) $('resultsDir').value = st.results_dir;
      renderServer(st.server);
      if (st.live && (!view || view.id !== st.live.id)) beginLive(st.live);
      if (!st.live && view && view.live) { setRunning(false); }
    } catch (e) { /* server not reachable */ }
  }

  async function refreshHistory() {
    let list = [];
    try { list = await api('/api/results'); } catch { }
    const tb = $('historyTable').querySelector('tbody');
    if (!list.length) { tb.innerHTML = '<tr><td colspan="9" class="muted">아직 저장된 결과가 없습니다.</td></tr>'; return; }
    tb.innerHTML = list.map(r => {
      const tag = !r.evaluated ? '<span class="tag none">-</span>' : r.pass ? '<span class="tag pass">PASS</span>' : '<span class="tag fail">FAIL</span>';
      return `<tr data-id="${esc(r.id)}"><td>${fmtTime(r.created_at)}${r.stopped ? ' <span class="muted small">(중지)</span>' : ''}</td><td>${esc(r.target)}</td>` +
        `<td>${r.protocol === 'icmp' ? 'Ping 단독' : r.protocol.toUpperCase() + ' ' + (r.role === 'server' ? 'Server(송신)' : 'Client(수신)')} ×${r.streams} · ${r.duration_sec.toFixed(0)}s</td>` +
        `<td>${r.protocol === 'icmp' ? '-' : fmtBits(r.bits_per_sec, true)}</td><td>${r.protocol === 'udp' || r.protocol === 'icmp' ? fmtPct(r.loss_pct || 0) : '-'}</td><td>${r.rtt_ms ? fmtMs(r.rtt_ms) : '-'}</td>` +
        `<td>${tag}</td><td><a class="link" href="/api/results/${esc(r.id)}/report" target="_blank">보기</a>${r.group ? ` · <a class="link" href="/api/results/${esc(r.id)}/report?combined=1" target="_blank" title="같이 실행한 TCP+UDP 결과를 하나의 보고서로">통합</a>` : ''} · <a class="link" href="/api/results/${esc(r.id)}/csv">CSV</a></td>` +
        `<td><button class="icon-btn" data-del="${esc(r.id)}" title="삭제">✕</button></td></tr>`;
    }).join('');
  }

  // ---------- history folder ----------
  async function setResultsDir(dir) {
    try {
      const r = await api('/api/results-dir', { dir });
      $('resultsDir').value = r.results_dir;
      toast('저장 위치를 바꿨습니다: ' + r.results_dir);
      refreshHistory();
    } catch (err) { toast(err.message, 6000); }
  }
  $('dirApplyBtn').addEventListener('click', () => setResultsDir($('resultsDir').value.trim()));
  $('resultsDir').addEventListener('keydown', e => { if (e.key === 'Enter') setResultsDir(e.target.value.trim()); });
  $('dirPickBtn').addEventListener('click', async () => {
    const b = $('dirPickBtn');
    b.disabled = true;
    try {
      const r = await api('/api/results-dir/pick', {});
      if (r.dir) setResultsDir(r.dir);
    } catch (err) { toast('폴더 선택 창을 열 수 없습니다. 경로를 직접 입력하고 적용을 누르세요.', 6000); }
    finally { b.disabled = false; }
  });
  $('dirOpenBtn').addEventListener('click', () => api('/api/results-dir/open', {}).catch(err => toast(err.message)));

  $('historyTable').addEventListener('click', async e => {
    if (e.target.closest('a')) return;
    const del = e.target.closest('[data-del]');
    if (del) {
      e.stopPropagation();
      if (del.dataset.armed) {
        try { await api('/api/results/' + del.dataset.del, undefined, 'DELETE'); } catch (err) { toast(err.message); }
        refreshHistory();
      } else {
        del.dataset.armed = '1'; del.textContent = '삭제?';
        setTimeout(() => { if (del.isConnected) { delete del.dataset.armed; del.textContent = '✕'; } }, 3000);
      }
      return;
    }
    const tr = e.target.closest('tr[data-id]');
    if (!tr) return;
    if (view && view.live) { toast('테스트 진행 중에는 이력을 열 수 없습니다.'); return; }
    try {
      const rec = await api('/api/results/' + tr.dataset.id);
      showRecord(rec);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) { toast(err.message); }
  });

  function showRecord(rec) {
    const r = rec.result;
    resetView(rec.id, r.params, rec.criteria, rec.created_at, false);
    view.role = rec.role || 'client';
    r.intervals.forEach(addInterval);
    finishView(rec);
  }

  // ---------- events ----------
  function connectEvents() {
    const es = new EventSource('/api/events');
    const on = (name, fn) => es.addEventListener(name, e => { try { fn(JSON.parse(e.data)); } catch (err) { console.error(err); } });
    on('server', renderServer);
    on('history', () => { refreshHistory(); refreshStatus(); });
    on('log', m => {
      const el = $('log');
      el.textContent += `[${new Date(m.time).toLocaleTimeString('ko-KR', { hour12: false })}] ${m.message}\n`;
      el.scrollTop = el.scrollHeight;
    });
    on('test_start', lt => { if (!view || view.id !== lt.id) beginLive(lt); });
    on('interval', m => { if (view && view.id === m.id && view.live) addInterval(m.interval); });
    on('test_done', rec => {
      setRunning(false);
      setTimeout(() => renderServer(state.server || {}), 0);
      if (view && view.id === rec.id) finishView(rec);
      if (seqRun && seqRun.running && seqRun.curId === rec.id) seqDone(rec);
      refreshHistory();
    });
    on('test_error', m => {
      setRunning(false);
      if (seqRun && seqRun.running) setSeq(null);
      if (view && view.id === m.id) {
        view.live = false; stopLiveTimer();
        renderServer(state.server || {});
        $('stateText').textContent = '테스트 실패';
        $('stateSub').textContent = m.error;
      }
      $('formErr').textContent = m.error;
    });
    es.onopen = () => refreshStatus();
    es.onerror = () => { if (quitting) es.close(); };
  }

  // ---------- init ----------
  loadForm();
  onBackgroundChange(false);
  applyMode();
  updateFormHints();
  buildTableHeads(isPingMode() ? 'icmp' : seg('proto'));
  renderStreams();
  refreshStatus();
  refreshHistory();
  connectEvents();
})();
