// A/B Run Comparison view: compare Baseline Run A vs Current Run B across
// runtime duration, GC cycles, STW pauses, heap allocations, escape analysis, and Heap Live curves.

import { formatBytes, formatMs } from './gmp_stage.js';
import { isEn } from './i18n.js';

function escapeHtml(s) {
  return String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function getThemeColors() {
  const cs = getComputedStyle(document.documentElement);
  const g = (v) => cs.getPropertyValue(v).trim();
  return {
    bg: g('--bg-surface') || '#FFFFFF',
    border: g('--border-subtle') || '#E5E3DC',
    ink: g('--ink-primary') || '#18191D',
    inkMuted: g('--ink-muted') || '#767A85',
    runA: g('--rt-wait-chan') || '#0284C7',
    runB: g('--rt-running') || '#00897B',
  };
}

function extractMetrics(snap) {
  if (!snap || !snap.resp) return null;
  const r = snap.resp;
  const tr = r.trace || {};
  const ms = r.memSummary || {};
  const userGs = (tr.goroutines || []).filter((g) => !g.isSystem);
  const leaks = userGs.filter((g) => g.leaked).length;
  const heapEscapes = (r.escapeNotes || []).filter((n) => n.kind === 'heap').length;
  let peakHeap = ms.heapAlloc || 0;
  for (const s of tr.memSamples || []) {
    if ((s.heapLive || 0) > peakHeap) peakHeap = s.heapLive;
  }
  return {
    label: snap.label,
    goMaxProcs: r.goMaxProcs,
    goGC: r.goGC,
    race: Boolean(r.raceEnabled),
    durationNs: tr.durationNs || r.durationNs || 0,
    goroutines: userGs.length,
    numGC: ms.numGC ?? (tr.gcCycles?.length || 0),
    stwNs: ms.pauseTotalNs || (tr.gcCycles || []).reduce((a, c) => a + (c.stwNs || 0), 0),
    totalAlloc: ms.totalAlloc || 0,
    peakHeap,
    mallocs: ms.mallocs || 0,
    heapEscapes,
    leaks,
    races: (r.raceFindings || []).length,
    samples: tr.memSamples || [],
  };
}

function formatDelta(valA, valB, lowerIsBetter = true, formatter = String) {
  if (valA === valB) {
    return `<span class="delta-pill neutral">${isEn() ? '0% (unchanged)' : '0% (без изменений)'}</span>`;
  }
  const diff = valB - valA;
  let pctStr = '';
  if (valA > 0) {
    const pct = ((valB - valA) / valA) * 100;
    pctStr = ` (${pct > 0 ? '+' : ''}${pct.toFixed(1)}%)`;
  }
  const sign = diff > 0 ? '+' : '−';
  const absFmt = formatter(Math.abs(diff));
  const improved = lowerIsBetter ? diff < 0 : diff > 0;
  const cls = improved ? 'good' : 'bad';
  return `<span class="delta-pill ${cls}">${sign}${absFmt}${pctStr}</span>`;
}

export function renderCompareView(root, baselineSnap, currentSnap, callbacks) {
  const en = isEn();
  const mA = extractMetrics(baselineSnap);
  const mB = extractMetrics(currentSnap);

  if (!mB) {
    root.innerHTML = `<div class="empty-state">${en ? 'Run your program first to collect metrics for comparison.' : 'Сначала запустите программу, чтобы собрать метрики для сравнения.'}</div>`;
    return;
  }

  if (!mA) {
    root.innerHTML = `
      <div class="panel-surface">
        <div class="panel-title-row">
          <h2 class="panel-title">${en ? 'A / B Run Comparison' : 'Сравнение запусков A / B'}</h2>
          <span class="panel-subtitle">${en ? 'Baseline A not pinned' : 'Эталон A не закреплён'}</span>
        </div>
        <div class="explainer-box" style="margin-bottom:12px;">
          ${en
            ? 'Pin the current run as <b>Baseline A</b>, then change <code>GOMAXPROCS</code>, <code>GOGC</code>, or optimize your code and click <b>Run</b> to compare duration, GC pauses, allocations, and overlaid Heap Live curves.'
            : 'Закрепите текущий запуск как <b>Эталон A</b>, затем измените <code>GOMAXPROCS</code>, <code>GOGC</code> или оптимизируйте код и нажмите <b>Запустить</b> — здесь появится точное сравнение метрик и графиков кучи.'}
        </div>
        <button type="button" class="btn btn-primary" id="cmp-pin-now-btn">📌 ${en ? 'Pin Current Run as Baseline A' : 'Закрепить текущий запуск как Эталон A'}</button>
      </div>
    `;
    const btn = root.querySelector('#cmp-pin-now-btn');
    if (btn && callbacks?.onPin) btn.addEventListener('click', () => callbacks.onPin());
    return;
  }

  const rows = [
    { name: en ? 'Execution Duration' : 'Время выполнения', a: formatMs(mA.durationNs), b: formatMs(mB.durationNs), delta: formatDelta(mA.durationNs, mB.durationNs, true, formatMs) },
    { name: en ? 'Total Heap Allocated (TotalAlloc)' : 'Всего выделено в куче (TotalAlloc)', a: formatBytes(mA.totalAlloc), b: formatBytes(mB.totalAlloc), delta: formatDelta(mA.totalAlloc, mB.totalAlloc, true, formatBytes) },
    { name: en ? 'Peak Heap Live' : 'Пик живой кучи (Peak Heap Live)', a: formatBytes(mA.peakHeap), b: formatBytes(mB.peakHeap), delta: formatDelta(mA.peakHeap, mB.peakHeap, true, formatBytes) },
    { name: en ? 'Heap Allocations (Mallocs)' : 'Число аллокаций (Mallocs)', a: String(mA.mallocs), b: String(mB.mallocs), delta: formatDelta(mA.mallocs, mB.mallocs, true, String) },
    { name: en ? 'GC Cycles' : 'Циклов GC', a: String(mA.numGC), b: String(mB.numGC), delta: formatDelta(mA.numGC, mB.numGC, true, String) },
    { name: en ? 'Total STW Pause' : 'Суммарная пауза STW', a: formatMs(mA.stwNs), b: formatMs(mB.stwNs), delta: formatDelta(mA.stwNs, mB.stwNs, true, formatMs) },
    { name: en ? 'Variables Escaping to Heap' : 'Побегов в кучу (Escape to Heap)', a: String(mA.heapEscapes), b: String(mB.heapEscapes), delta: formatDelta(mA.heapEscapes, mB.heapEscapes, true, String) },
    { name: en ? 'User Goroutines / Leaks' : 'Польз. горутин / Утечек', a: `${mA.goroutines} / ${mA.leaks}`, b: `${mB.goroutines} / ${mB.leaks}`, delta: formatDelta(mA.leaks, mB.leaks, true, String) },
    { name: en ? 'Data Races (-race)' : 'Гонок данных (-race)', a: mA.race ? String(mA.races) : 'off', b: mB.race ? String(mB.races) : 'off', delta: (mA.race && mB.race) ? formatDelta(mA.races, mB.races, true, String) : '<span class="delta-pill neutral">—</span>' },
  ];

  const cfgTag = (m) => `P=${m.goMaxProcs} · GOGC=${m.goGC === -1 ? 'off' : m.goGC + '%'}${m.race ? ' · -race' : ''}`;

  root.innerHTML = `
    <div class="panel-surface">
      <div class="panel-title-row">
        <div>
          <h2 class="panel-title">${en ? 'Run Comparison: Baseline A vs Current B' : 'Сравнение прогонов: Эталон A vs Текущий B'}</h2>
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <button type="button" class="btn btn-sm" id="cmp-replace-btn">${en ? 'Replace A with Current' : 'Обновить A текущим'}</button>
          <button type="button" class="btn btn-sm" id="cmp-clear-btn">${en ? 'Clear A' : 'Сбросить A'}</button>
        </div>
      </div>

      <div class="cmp-cards-row">
        <div class="cmp-badge-card run-a">
          <div class="kpi-label">${en ? 'Baseline A' : 'Эталон A'} · ${escapeHtml(mA.label || '')}</div>
          <div class="mono" style="font-weight:700;">${escapeHtml(cfgTag(mA))}</div>
        </div>
        <div class="cmp-badge-card run-b">
          <div class="kpi-label">${en ? 'Current Run B' : 'Текущий запуск B'}</div>
          <div class="mono" style="font-weight:700;">${escapeHtml(cfgTag(mB))}</div>
        </div>
      </div>

      <div class="data-table-wrap" style="margin-top:10px;">
        <table class="data-table tabular">
          <thead>
            <tr>
              <th>${en ? 'Metric' : 'Метрика'}</th>
              <th>${en ? 'Baseline A' : 'Эталон A'}</th>
              <th>${en ? 'Current B' : 'Текущий B'}</th>
              <th>${en ? 'Delta (B − A)' : 'Разница (B − A)'}</th>
            </tr>
          </thead>
          <tbody>
            ${rows.map((r) => `
              <tr>
                <td style="font-weight:500;">${escapeHtml(r.name)}</td>
                <td class="mono">${escapeHtml(r.a)}</td>
                <td class="mono" style="font-weight:600;">${escapeHtml(r.b)}</td>
                <td class="mono">${r.delta}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>

    <div class="panel-surface">
      <div class="panel-title-row">
        <h2 class="panel-title">${en ? 'Heap Live Overlay (A vs B)' : 'Наложение кривых Heap Live (A vs B)'}</h2>
        <span class="panel-subtitle">${en ? 'Aligned on shared time axis' : 'Нормализовано по общей шкале времени'}</span>
      </div>
      <div class="gc-chart-wrap" style="height:220px;">
        <canvas id="cmp-heap-canvas"></canvas>
      </div>
      <div class="stage-legend" style="margin-top:8px;">
        <span class="legend-item"><span class="legend-swatch" style="background:var(--rt-wait-chan)"></span>${en ? 'Baseline A' : 'Эталон A'} (${escapeHtml(cfgTag(mA))})</span>
        <span class="legend-item"><span class="legend-swatch" style="background:var(--rt-running)"></span>${en ? 'Current B' : 'Текущий B'} (${escapeHtml(cfgTag(mB))})</span>
      </div>
    </div>
  `;

  const repBtn = root.querySelector('#cmp-replace-btn');
  if (repBtn && callbacks?.onPin) repBtn.addEventListener('click', () => callbacks.onPin());
  const clrBtn = root.querySelector('#cmp-clear-btn');
  if (clrBtn && callbacks?.onClear) clrBtn.addEventListener('click', () => callbacks.onClear());

  drawCompareHeapChart(root.querySelector('#cmp-heap-canvas'), mA, mB);
}

export function drawCompareHeapChart(canvas, mA, mB) {
  if (!canvas || !mA || !mB) return;
  const rect = canvas.parentElement.getBoundingClientRect();
  const w = Math.max(300, Math.round(rect.width));
  const h = Math.max(170, Math.round(rect.height || 220));
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  canvas.style.width = `${w}px`;
  canvas.style.height = `${h}px`;

  const ctx = canvas.getContext('2d');
  ctx.save();
  ctx.scale(dpr, dpr);

  const colors = getThemeColors();
  const padL = 62;
  const padR = 16;
  const padT = 14;
  const padB = 26;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const maxDur = Math.max(1, mA.durationNs, mB.durationNs);
  let maxHeap = 1024;
  for (const s of mA.samples) if (s.heapLive > maxHeap) maxHeap = s.heapLive;
  for (const s of mB.samples) if (s.heapLive > maxHeap) maxHeap = s.heapLive;
  maxHeap *= 1.15;

  const xOf = (t) => padL + (t / maxDur) * plotW;
  const yOf = (v) => padT + plotH - (v / maxHeap) * plotH;

  ctx.fillStyle = colors.bg;
  ctx.fillRect(0, 0, w, h);

  ctx.font = '10.5px "JetBrains Mono", monospace';
  ctx.textBaseline = 'middle';
  for (let i = 0; i <= 4; i++) {
    const val = (maxHeap * i) / 4;
    const y = yOf(val);
    ctx.strokeStyle = colors.border;
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(w - padR, y);
    ctx.stroke();

    ctx.fillStyle = colors.inkMuted;
    ctx.textAlign = 'right';
    ctx.fillText(formatBytes(val), padL - 6, y);
  }

  ctx.textBaseline = 'top';
  for (let i = 0; i <= 4; i++) {
    const t = (maxDur * i) / 4;
    const x = xOf(t);
    ctx.fillStyle = colors.inkMuted;
    ctx.textAlign = i === 0 ? 'left' : i === 4 ? 'right' : 'center';
    ctx.fillText(formatMs(t), x, h - padB + 7);
  }

  const drawCurve = (samples, stroke, dashed) => {
    if (!samples || samples.length === 0) return;
    ctx.beginPath();
    samples.forEach((s, idx) => {
      const x = xOf(s.timeNs);
      const y = yOf(s.heapLive);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 2;
    ctx.setLineDash(dashed ? [5, 3] : []);
    ctx.stroke();
    ctx.setLineDash([]);
  };

  drawCurve(mA.samples, colors.runA, true);
  drawCurve(mB.samples, colors.runB, false);

  ctx.restore();
}
