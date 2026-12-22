// Memory & Garbage Collector visualizer: Heap Live vs GC Goal sawtooth chart,
// CPU split bar, GC Cycles table, and GOGC educational summary.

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
    accent: g('--accent') || '#007A6E',
    live: g('--rt-running') || '#00897B',
    goal: g('--rt-gc-stw') || '#DC2626',
    markSoft: g('--rt-gc-mark-soft') || 'rgba(13, 148, 136, 0.14)',
    assist: g('--rt-gc-assist') || '#B45309',
  };
}

export function renderGCView(root, trace, memSummary, goGC, tNs, onSeek) {
  const en = isEn();
  if (!trace) {
    root.innerHTML = `<div class="empty-state">${en ? 'Run code to inspect memory metrics and GC cycles.' : 'Запустите код, чтобы увидеть метрики памяти и циклы сборки мусора.'}</div>`;
    return;
  }

  const ms = memSummary || {};
  const cycles = trace.gcCycles || [];
  const totalPauseNs = ms.pauseTotalNs || cycles.reduce((acc, c) => acc + (c.stwNs || 0), 0);
  const avgPauseNs = ms.numGC > 0 ? totalPauseNs / ms.numGC : (cycles.length > 0 ? totalPauseNs / cycles.length : 0);

  const userCPU = ms.userCPUSec || 0;
  const gcCPU = ms.gcCPUSec || 0;
  const assistCPU = ms.gcAssistCPUSec || 0;
  const pauseCPU = ms.gcPauseCPUSec || 0;
  const totalCPU = Math.max(1e-9, userCPU + gcCPU + assistCPU + pauseCPU);

  const userPct = (userCPU / totalCPU) * 100;
  const bgGcPct = (Math.max(0, gcCPU - assistCPU - pauseCPU) / totalCPU) * 100;
  const assistPct = (assistCPU / totalCPU) * 100;
  const pausePct = (pauseCPU / totalCPU) * 100;

  const gogcText = goGC === -1
    ? (en ? 'GC disabled (GOGC=off): heap grows without automatic garbage collection.' : 'GC отключён (GOGC=off): куча будет расти без автоматической сборки мусора.')
    : (en
      ? `Current <b>GOGC=${goGC}%</b>: after each cycle, the next <code>GC Goal</code> is set to roughly <code>Live × (1 + ${goGC}/100)</code>. Lower GOGC to 20–50% to observe frequent cycles and Mark Assist.`
      : `Текущий <b>GOGC=${goGC}%</b>: после каждого цикла новый порог <code>GC Goal</code> задаётся примерно как <code>Live × (1 + ${goGC}/100)</code>. Уменьшите GOGC до 20–50%, чтобы увидеть более частые циклы и работу Mark Assist.`);

  const tracedNote = ms.numGC && ms.numGC !== cycles.length
    ? (en ? ` (traced: ${cycles.length})` : ` (в трассе: ${cycles.length})`)
    : '';

  root.innerHTML = `
    <div class="gc-kpis">
      <div class="kpi-tile">
        <div class="kpi-label">${en ? 'GC Cycles' : 'Циклов GC'}${tracedNote}</div>
        <div class="kpi-val">${ms.numGC ?? cycles.length}</div>
      </div>
      <div class="kpi-tile">
        <div class="kpi-label">${en ? 'Total STW Pause' : 'Сумм. STW пауза'}</div>
        <div class="kpi-val">${formatMs(totalPauseNs)}</div>
      </div>
      <div class="kpi-tile">
        <div class="kpi-label">${en ? 'Avg STW Pause' : 'Средняя пауза'}</div>
        <div class="kpi-val">${formatMs(avgPauseNs)}</div>
      </div>
      <div class="kpi-tile">
        <div class="kpi-label">${en ? 'Total Allocated' : 'Всего выделено'}</div>
        <div class="kpi-val">${formatBytes(ms.totalAlloc || 0)}</div>
      </div>
      <div class="kpi-tile">
        <div class="kpi-label">${en ? 'Final Heap' : 'Финальная куча'}</div>
        <div class="kpi-val">${formatBytes(ms.heapAlloc || 0)}</div>
      </div>
      <div class="kpi-tile">
        <div class="kpi-label">Mallocs / Frees</div>
        <div class="kpi-val" style="font-size:12.5px;">${formatCompact(ms.mallocs || 0)} / ${formatCompact(ms.frees || 0)}</div>
      </div>
    </div>

    <div class="panel-surface">
      <div class="panel-title-row">
        <h2 class="panel-title">${en ? 'Heap Live vs GC Goal' : 'Heap Live против GC Goal'}</h2>
        <span class="panel-subtitle">${en ? 'Click chart to seek' : 'Кликните по графику для перемотки'}</span>
      </div>
      <div class="gc-chart-wrap">
        <canvas id="gc-heap-canvas"></canvas>
      </div>
      <div class="stage-legend" style="margin-top:8px;">
        <span class="legend-item"><span class="legend-swatch" style="background:var(--rt-running)"></span>${en ? 'Heap Live (reachable objects)' : 'Heap Live (живые объекты)'}</span>
        <span class="legend-item"><span class="legend-swatch" style="background:var(--rt-gc-stw)"></span>${en ? 'GC Goal (trigger threshold)' : 'GC Goal (порог запуска GC)'}</span>
        <span class="legend-item"><span class="legend-swatch" style="background:var(--rt-gc-mark-soft);border:1px solid var(--rt-gc-mark)"></span>${en ? 'Concurrent Mark phase' : 'Фаза Concurrent Mark'}</span>
      </div>
    </div>

    <div class="panel-surface">
      <div class="panel-title-row">
        <h2 class="panel-title">${en ? 'CPU Time Split (User vs GC)' : 'Распределение процессорного времени (User vs GC)'}</h2>
        <span class="panel-subtitle">${(userCPU + gcCPU).toFixed(4)} CPU-s</span>
      </div>
      <div class="cpu-split-bar">
        <div class="cpu-seg" style="width:${userPct.toFixed(1)}%;background:var(--rt-running)" title="User code"></div>
        <div class="cpu-seg" style="width:${bgGcPct.toFixed(1)}%;background:var(--rt-wait-chan)" title="GC background mark"></div>
        <div class="cpu-seg" style="width:${assistPct.toFixed(1)}%;background:var(--rt-gc-assist)" title="GC mark assist"></div>
        <div class="cpu-seg" style="width:${pausePct.toFixed(1)}%;background:var(--rt-gc-stw)" title="STW pause"></div>
      </div>
      <div class="cpu-legend tabular">
        <span><b style="color:var(--rt-running)">●</b> ${en ? 'User' : 'Код (User)'}: ${userPct.toFixed(1)}%</span>
        <span><b style="color:var(--rt-wait-chan)">●</b> GC Mark: ${bgGcPct.toFixed(1)}%</span>
        <span><b style="color:var(--rt-gc-assist)">●</b> Mark Assist: ${assistPct.toFixed(1)}%</span>
        <span><b style="color:var(--rt-gc-stw)">●</b> STW Pause: ${pausePct.toFixed(1)}%</span>
      </div>
      <div class="explainer-box" style="margin-top:10px;">
        ${gogcText}
      </div>
    </div>

    <div class="panel-surface">
      <div class="panel-title-row">
        <h2 class="panel-title">${en ? `Garbage Collection Cycles (${cycles.length})` : `Циклы сборки мусора (${cycles.length})`}</h2>
        <span class="panel-subtitle">${en ? 'Click a cycle to jump to its start' : 'Нажмите на цикл, чтобы перейти к его началу'}</span>
      </div>
      ${cycles.length === 0
        ? `<div class="pool-empty">${en ? 'No GC cycles occurred during this run. Try the "Garbage Collector (GC)" preset or set <code>GOGC=20%</code>.' : 'Во время этого запуска циклы GC не сработали. Попробуйте пример «Сборщик мусора (GC) и рост кучи» или установите <code>GOGC=20%</code>.'}</div>`
        : `<div class="data-table-wrap">
            <table class="data-table tabular">
              <thead>
                <tr>
                  <th>#</th>
                  <th>${en ? 'Start' : 'Начало'}</th>
                  <th>Mark</th>
                  <th>STW</th>
                  <th>${en ? 'Heap Before' : 'Heap до'}</th>
                  <th>${en ? 'Heap After' : 'Heap после'}</th>
                  <th>GC Goal</th>
                </tr>
              </thead>
              <tbody>
                ${cycles.map((c) => `
                  <tr data-gc-seek="${c.startNs}">
                    <td class="mono"><b>#${c.cycle}</b></td>
                    <td class="mono">${formatMs(c.startNs)}</td>
                    <td class="mono">${formatMs(c.markNs)}</td>
                    <td class="mono" style="color:var(--rt-gc-stw)">${formatMs(c.stwNs)}</td>
                    <td class="mono">${formatBytes(c.heapBefore)}</td>
                    <td class="mono">${formatBytes(c.heapAfter)}</td>
                    <td class="mono">${formatBytes(c.heapGoal)}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>`
      }
    </div>
  `;

  drawHeapChart(root.querySelector('#gc-heap-canvas'), trace, tNs, onSeek);

  root.querySelectorAll('[data-gc-seek]').forEach((row) => {
    row.addEventListener('click', () => {
      onSeek(Number(row.dataset.gcSeek), 0);
    });
  });
}

export function drawHeapChart(canvas, trace, tNs, onSeek) {
  if (!canvas || !trace) return;
  const rect = canvas.parentElement.getBoundingClientRect();
  const w = Math.max(300, Math.round(rect.width));
  const h = Math.max(180, Math.round(rect.height || 240));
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

  const samples = trace.memSamples || [];
  const dur = Math.max(1, trace.durationNs || 1);

  let maxVal = 1024;
  for (const s of samples) {
    if (s.heapLive > maxVal) maxVal = s.heapLive;
    if (s.heapGoal > maxVal) maxVal = s.heapGoal;
  }
  maxVal *= 1.15;

  const xOf = (t) => padL + (t / dur) * plotW;
  const yOf = (v) => padT + plotH - (v / maxVal) * plotH;

  ctx.fillStyle = colors.bg;
  ctx.fillRect(0, 0, w, h);

  // Horizontal grid lines
  ctx.font = '10.5px "JetBrains Mono", monospace';
  ctx.textBaseline = 'middle';
  for (let i = 0; i <= 4; i++) {
    const val = (maxVal * i) / 4;
    const y = yOf(val);
    ctx.strokeStyle = colors.border;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(w - padR, y);
    ctx.stroke();

    ctx.fillStyle = colors.inkMuted;
    ctx.textAlign = 'right';
    ctx.fillText(formatBytes(val), padL - 6, y);
  }

  // Time axis labels
  ctx.textBaseline = 'top';
  for (let i = 0; i <= 4; i++) {
    const t = (dur * i) / 4;
    const x = xOf(t);
    ctx.fillStyle = colors.inkMuted;
    ctx.textAlign = i === 0 ? 'left' : i === 4 ? 'right' : 'center';
    ctx.fillText(formatMs(t), x, h - padB + 7);
  }

  // Shaded GC Mark bands & STW ticks
  for (const ph of trace.gcPhases || []) {
    if (ph.kind === 'mark') {
      const x1 = xOf(ph.startNs);
      const x2 = Math.max(x1 + 1.5, xOf(ph.endNs));
      ctx.fillStyle = colors.markSoft;
      ctx.fillRect(x1, padT, x2 - x1, plotH);
    } else if (ph.kind === 'stw') {
      const x = xOf(ph.startNs);
      ctx.strokeStyle = colors.goal;
      ctx.lineWidth = 1;
      ctx.globalAlpha = 0.45;
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + plotH);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
  }

  if (samples.length > 0) {
    // Filled area for Heap Live
    ctx.beginPath();
    ctx.moveTo(xOf(samples[0].timeNs), yOf(0));
    for (const s of samples) {
      ctx.lineTo(xOf(s.timeNs), yOf(s.heapLive));
    }
    ctx.lineTo(xOf(samples[samples.length - 1].timeNs), yOf(0));
    ctx.closePath();
    ctx.fillStyle = 'rgba(0, 137, 123, 0.14)';
    ctx.fill();

    // Heap Live line
    ctx.beginPath();
    samples.forEach((s, i) => {
      const x = xOf(s.timeNs);
      const y = yOf(s.heapLive);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = colors.live;
    ctx.lineWidth = 2;
    ctx.stroke();

    // GC Goal dashed line
    ctx.beginPath();
    let started = false;
    samples.forEach((s) => {
      if (!s.heapGoal) return;
      const x = xOf(s.timeNs);
      const y = yOf(s.heapGoal);
      if (!started) {
        ctx.moveTo(x, y);
        started = true;
      } else {
        ctx.lineTo(x, y);
      }
    });
    ctx.strokeStyle = colors.goal;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([5, 4]);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // Playhead vertical line
  const px = xOf(tNs);
  ctx.strokeStyle = colors.accent;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(px, padT);
  ctx.lineTo(px, padT + plotH);
  ctx.stroke();

  ctx.restore();

  canvas.onclick = (e) => {
    const r = canvas.getBoundingClientRect();
    const mx = e.clientX - r.left;
    const frac = Math.max(0, Math.min(1, (mx - padL) / plotW));
    if (onSeek) onSeek(frac * dur, 0);
  };
}

function formatCompact(n) {
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return String(n);
}
