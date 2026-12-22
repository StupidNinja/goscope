// HiDPI Canvas Gantt Timeline for GC phases, P0..Pn processors, Goroutine swimlanes,
// causal spawn/unblock arrows, stdout pins, zoom/pan/scrub, and rich hover tooltips.

import { formatMs } from './gmp_stage.js';
import { isEn } from './i18n.js';

function getThemeColors() {
  const cs = getComputedStyle(document.documentElement);
  const g = (v) => cs.getPropertyValue(v).trim();
  return {
    bg: g('--bg-surface') || '#FFFFFF',
    bgAlt: g('--bg-elevated') || '#FAFAF7',
    bgHead: g('--bg-recessed') || '#F1EFE9',
    border: g('--border-subtle') || '#E5E3DC',
    borderStrong: g('--border-strong') || '#D2CFC4',
    ink: g('--ink-primary') || '#18191D',
    inkSec: g('--ink-secondary') || '#4D515B',
    inkMuted: g('--ink-muted') || '#767A85',
    accent: g('--accent') || '#007A6E',
    running: g('--rt-running') || '#00897B',
    runnable: g('--rt-runnable') || '#D97706',
    waitChan: g('--rt-wait-chan') || '#0284C7',
    waitMutex: g('--rt-wait-mutex') || '#EA580C',
    waitSleep: g('--rt-wait-sleep') || '#64748B',
    syscall: g('--rt-syscall') || '#0F766E',
    gcMark: g('--rt-gc-mark') || '#0D9488',
    gcSweep: g('--rt-gc-sweep') || '#0891B2',
    gcSTW: g('--rt-gc-stw') || '#DC2626',
    gcAssist: g('--rt-gc-assist') || '#B45309',
  };
}

function spanColor(state, reason, colors) {
  if (state === 'running') return colors.running;
  if (state === 'gc_assist') return colors.gcAssist;
  if (state === 'runnable') return colors.runnable;
  if (state === 'syscall') return colors.syscall;
  if (state === 'waiting') {
    const r = reason || '';
    if (r.includes('chan') || r.includes('select')) return colors.waitChan;
    if (r.includes('Mutex') || r.includes('mutex') || r.includes('WaitGroup') || r.includes('Cond')) return colors.waitMutex;
    return colors.waitSleep;
  }
  return colors.waitSleep;
}

export class TimelineView {
  constructor({ wrap, canvas, zoomLabel, onSeek, onFocusGoroutine, showTooltip, hideTooltip }) {
    this.wrap = wrap;
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.zoomLabel = zoomLabel;
    this.onSeek = onSeek;
    this.onFocusGoroutine = onFocusGoroutine;
    this.showTooltip = showTooltip;
    this.hideTooltip = hideTooltip;

    this.trace = null;
    this.tNs = 0;
    this.zoom = 1.0;
    this.showSystem = false;
    this.showEdges = true;
    this.selectedGoId = null;

    this.labelW = 166;
    this.rulerH = 28;
    this.rowH = 26;
    this.rowGap = 4;

    this.hitRects = [];
    this.rowMap = new Map();
    this.trackWidth = 600;

    this._bindEvents();
  }

  _bindEvents() {
    this.canvas.addEventListener('mousemove', (e) => this._handleHover(e));
    this.canvas.addEventListener('mouseleave', () => this.hideTooltip());
    this.canvas.addEventListener('click', (e) => this._handleClick(e));
    this.wrap.addEventListener('wheel', (e) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.25 : 0.8;
        this.setZoom(this.zoom * factor);
      }
    }, { passive: false });
  }

  setData(trace) {
    this.trace = trace;
    this.render();
  }

  setTime(tNs) {
    this.tNs = tNs;
    this.render();
  }

  setZoom(z) {
    this.zoom = Math.max(1, Math.min(20, z));
    if (this.zoomLabel) {
      this.zoomLabel.textContent = `${this.zoom.toFixed(1)}×`;
    }
    this.render();
  }

  setShowSystem(v) {
    this.showSystem = v;
    this.render();
  }

  setShowEdges(v) {
    this.showEdges = v;
    this.render();
  }

  _xToNs(x) {
    if (!this.trace || this.trackWidth <= 0) return 0;
    const rel = Math.max(0, Math.min(1, (x - this.labelW) / this.trackWidth));
    return rel * this.trace.durationNs;
  }

  _nsToX(ns) {
    if (!this.trace || this.trace.durationNs <= 0) return this.labelW;
    return this.labelW + (ns / this.trace.durationNs) * this.trackWidth;
  }

  _buildRows() {
    const rows = [];
    if (!this.trace) return rows;
    const en = isEn();

    rows.push({ kind: 'gc', label: en ? 'GC Phases' : 'GC Фазы', sub: 'STW / Mark / Sweep' });
    if ((this.trace.userTasks || []).length > 0) {
      rows.push({ kind: 'tasks', label: en ? 'Trace Tasks' : 'Задачи (Tasks)', sub: 'runtime/trace' });
    }

    const numProcs = Math.max(1, this.trace.numProcs || 1);
    for (let p = 0; p < numProcs; p++) {
      rows.push({ kind: 'proc', proc: p, label: `Proc P${p}`, sub: en ? 'Threads M' : 'Потоки M' });
    }

    for (const g of this.trace.goroutines || []) {
      if (g.isSystem && !this.showSystem) continue;
      rows.push({
        kind: 'g',
        g,
        label: g.name,
        sub: g.leaked ? (en ? '⚠ Leak' : '⚠ Утечка') : g.isSystem ? 'system' : `${formatMs(g.execNs)} cpu`,
      });
    }
    return rows;
  }

  render() {
    if (!this.trace) {
      this.canvas.width = 400;
      this.canvas.height = 120;
      this.canvas.style.width = '400px';
      this.canvas.style.height = '120px';
      return;
    }

    const colors = getThemeColors();
    const rows = this._buildRows();
    const wrapW = Math.max(460, this.wrap.clientWidth - 2);
    const totalW = Math.max(wrapW, Math.round(this.labelW + (wrapW - this.labelW) * this.zoom));
    this.trackWidth = Math.max(120, totalW - this.labelW - 14);

    const totalH = this.rulerH + rows.length * (this.rowH + this.rowGap) + 22;
    const dpr = Math.min(2, window.devicePixelRatio || 1);

    this.canvas.width = Math.round(totalW * dpr);
    this.canvas.height = Math.round(totalH * dpr);
    this.canvas.style.width = `${totalW}px`;
    this.canvas.style.height = `${totalH}px`;

    const ctx = this.ctx;
    ctx.save();
    ctx.scale(dpr, dpr);

    // Background
    ctx.fillStyle = colors.bg;
    ctx.fillRect(0, 0, totalW, totalH);

    // Top ruler
    ctx.fillStyle = colors.bgHead;
    ctx.fillRect(0, 0, totalW, this.rulerH);
    ctx.strokeStyle = colors.border;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, this.rulerH - 0.5);
    ctx.lineTo(totalW, this.rulerH - 0.5);
    ctx.stroke();

    // Time ticks
    const dur = Math.max(1, this.trace.durationNs);
    const targetTicks = Math.max(4, Math.min(24, Math.floor(this.trackWidth / 90)));
    ctx.font = '11px "JetBrains Mono", monospace';
    ctx.textBaseline = 'middle';
    for (let i = 0; i <= targetTicks; i++) {
      const frac = i / targetTicks;
      const t = frac * dur;
      const x = this.labelW + frac * this.trackWidth;
      ctx.strokeStyle = colors.border;
      ctx.beginPath();
      ctx.moveTo(x + 0.5, this.rulerH);
      ctx.lineTo(x + 0.5, totalH - 8);
      ctx.stroke();

      ctx.fillStyle = colors.inkMuted;
      ctx.textAlign = i === targetTicks ? 'right' : i === 0 ? 'left' : 'center';
      ctx.fillText(formatMs(t), x, this.rulerH / 2);
    }

    // Label header
    ctx.fillStyle = colors.inkSec;
    ctx.textAlign = 'left';
    ctx.font = '600 11px Inter, sans-serif';
    ctx.fillText(isEn() ? 'Resource / Goroutine' : 'Ресурс / Горутина', 10, this.rulerH / 2);

    this.hitRects = [];
    this.rowMap.clear();

    // Draw rows
    rows.forEach((row, idx) => {
      const y = this.rulerH + 6 + idx * (this.rowH + this.rowGap);
      const cy = y + this.rowH / 2;

      if (idx % 2 === 1) {
        ctx.fillStyle = colors.bgAlt;
        ctx.fillRect(this.labelW, y, totalW - this.labelW, this.rowH);
      }

      if (row.kind === 'g') {
        this.rowMap.set(row.g.id, cy);
        if (this.selectedGoId === row.g.id) {
          ctx.fillStyle = 'rgba(0, 122, 110, 0.08)';
          ctx.fillRect(0, y, totalW, this.rowH);
        }
      }

      // Label cell
      ctx.fillStyle = row.kind === 'g' && row.g.leaked ? colors.gcSTW : colors.ink;
      ctx.font = `${row.kind === 'g' ? '500' : '600'} 11.5px "JetBrains Mono", monospace`;
      ctx.textAlign = 'left';
      ctx.fillText(truncateText(row.label, 20), 10, y + 10);

      ctx.fillStyle = row.kind === 'g' && row.g.leaked ? colors.gcSTW : colors.inkMuted;
      ctx.font = '10px Inter, sans-serif';
      ctx.fillText(row.sub, 10, y + 21);

      if (row.kind === 'g') {
        this.hitRects.push({
          x: 0, y, w: this.labelW, h: this.rowH,
          title: row.g.name,
          detail: isEn() ? 'Click to open Goroutine Focus' : 'Клик открывает карточку горутины',
          line: row.g.createFile === 'main.go' ? (row.g.createLine || 0) : 0,
          tNs: row.g.startNs,
          goId: row.g.id,
        });
      }

      // Draw row bars
      if (row.kind === 'gc') {
        for (const ph of this.trace.gcPhases || []) {
          const x1 = this._nsToX(ph.startNs);
          const x2 = Math.max(x1 + 2, this._nsToX(ph.endNs));
          if (ph.kind === 'mark') {
            ctx.fillStyle = colors.gcMark;
            ctx.globalAlpha = 0.78;
            ctx.fillRect(x1, y + 4, x2 - x1, this.rowH - 8);
            ctx.globalAlpha = 1;
          } else if (ph.kind === 'sweep') {
            ctx.fillStyle = colors.gcSweep;
            ctx.globalAlpha = 0.45;
            ctx.fillRect(x1, y + this.rowH - 9, x2 - x1, 5);
            ctx.globalAlpha = 1;
          } else if (ph.kind === 'stw') {
            ctx.fillStyle = colors.gcSTW;
            ctx.fillRect(x1, y + 1, Math.max(2.5, x2 - x1), this.rowH - 2);
          } else if (ph.kind === 'assist') {
            ctx.fillStyle = colors.gcAssist;
            ctx.fillRect(x1, y + 6, Math.max(2, x2 - x1), this.rowH - 12);
          }
          this.hitRects.push({
            x: x1, y, w: Math.max(3, x2 - x1), h: this.rowH,
            title: ph.name,
            detail: `${formatMs(ph.startNs)} → ${formatMs(ph.endNs)} (${formatMs(ph.endNs - ph.startNs)})` +
              (ph.reclaimedBytes ? `<br/>Освобождено: ${(ph.reclaimedBytes / 1024).toFixed(1)} КБ` : ''),
            line: 0,
            tNs: ph.startNs,
          });
        }
      } else if (row.kind === 'tasks') {
        const tasks = this.trace.userTasks || [];
        const lanePalette = ['#0284C7', '#007A6E', '#D97706', '#0F766E'];
        tasks.forEach((tk, tidx) => {
          const x1 = this._nsToX(tk.startNs);
          const x2 = Math.max(x1 + 4, this._nsToX(tk.endNs));
          const col = lanePalette[tidx % lanePalette.length];
          ctx.fillStyle = col;
          ctx.globalAlpha = 0.22;
          ctx.fillRect(x1, y + 3, x2 - x1, this.rowH - 6);
          ctx.globalAlpha = 1;
          ctx.strokeStyle = col;
          ctx.lineWidth = 1.4;
          ctx.strokeRect(x1 + 0.5, y + 3.5, Math.max(3, x2 - x1 - 1), this.rowH - 7);
          if (x2 - x1 > 34) {
            ctx.fillStyle = colors.ink;
            ctx.font = '600 10px "JetBrains Mono", monospace';
            ctx.textAlign = 'left';
            ctx.fillText(truncateText(`#${tk.id} ${tk.name}`, Math.max(4, Math.floor((x2 - x1 - 8) / 6))), x1 + 4, y + this.rowH / 2 + 0.5);
          }
          this.hitRects.push({
            x: x1, y, w: Math.max(5, x2 - x1), h: this.rowH,
            title: `Task #${tk.id} · ${tk.name}`,
            detail: `${formatMs(tk.startNs)} → ${formatMs(tk.endNs)} (${formatMs(tk.endNs - tk.startNs)}) · G${tk.goId}` +
              (tk.file && tk.line ? `<br/>${tk.file}:${tk.line}` : ''),
            line: tk.file === 'main.go' ? (tk.line || 0) : 0,
            tNs: tk.startNs,
            goId: tk.goId,
          });
        });
      } else if (row.kind === 'proc') {
        for (const ps of this.trace.procSpans || []) {
          if (ps.proc !== row.proc) continue;
          const x1 = this._nsToX(ps.startNs);
          const x2 = Math.max(x1 + 1.5, this._nsToX(ps.endNs));
          ctx.fillStyle = ps.isGCAssist
            ? colors.gcAssist
            : ps.isGCWorker
              ? colors.gcMark
              : ps.isSystem
                ? colors.waitSleep
                : colors.running;
          ctx.fillRect(x1, y + 3, x2 - x1, this.rowH - 6);
          this.hitRects.push({
            x: x1, y, w: Math.max(2, x2 - x1), h: this.rowH,
            title: `P${ps.proc} (M${ps.thread}): ${ps.goName}`,
            detail: `${formatMs(ps.startNs)} → ${formatMs(ps.endNs)} (${formatMs(ps.endNs - ps.startNs)})`,
            line: 0,
            tNs: ps.startNs,
          });
        }
      } else if (row.kind === 'g') {
        for (const sp of row.g.spans || []) {
          const x1 = this._nsToX(sp.startNs);
          const x2 = Math.max(x1 + 1.2, this._nsToX(sp.endNs));
          ctx.fillStyle = spanColor(sp.state, sp.reason, colors);
          const barY = sp.state === 'waiting' ? y + 6 : sp.state === 'runnable' ? y + 5 : y + 3;
          const barH = sp.state === 'waiting' ? this.rowH - 12 : sp.state === 'runnable' ? this.rowH - 10 : this.rowH - 6;
          ctx.fillRect(x1, barY, x2 - x1, barH);
          this.hitRects.push({
            x: x1, y, w: Math.max(2, x2 - x1), h: this.rowH,
            title: `${row.g.name} · ${sp.state}`,
            detail: `${formatMs(sp.startNs)} → ${formatMs(sp.endNs)} (${formatMs(sp.endNs - sp.startNs)})` +
              (sp.reason ? `<br/>Причина: ${sp.reason}` : '') +
              (sp.proc >= 0 ? `<br/>P${sp.proc} / M${sp.thread}` : '') +
              (sp.file ? `<br/>${sp.file}:${sp.line}` : ''),
            line: sp.file === 'main.go' ? sp.line : 0,
            tNs: sp.startNs,
            goId: row.g.id,
          });
        }
        // Overlay runtime/trace UserRegion ribbons & UserLog diamond pins on goroutine lane.
        for (const reg of this.trace.userRegions || []) {
          if (reg.goId !== row.g.id) continue;
          const x1 = this._nsToX(reg.startNs);
          const x2 = Math.max(x1 + 3, this._nsToX(reg.endNs));
          const depthOff = Math.min(reg.depth || 0, 2) * 3;
          const ry = y + 1 + depthOff;
          const rh = Math.max(5, 6 - (reg.depth || 0));
          ctx.fillStyle = reg.depth > 0 ? '#D97706' : '#0284C7';
          ctx.fillRect(x1, ry, x2 - x1, rh);
          ctx.strokeStyle = colors.bg;
          ctx.lineWidth = 0.75;
          ctx.strokeRect(x1, ry, x2 - x1, rh);
          this.hitRects.push({
            x: x1, y: ry - 1, w: Math.max(4, x2 - x1), h: rh + 4,
            title: `Region: ${reg.name}`,
            detail: `${formatMs(reg.startNs)} → ${formatMs(reg.endNs)} (${formatMs(reg.endNs - reg.startNs)})` +
              (reg.taskId ? `<br/>Task #${reg.taskId}` : '') +
              (reg.file && reg.line ? `<br/>${reg.file}:${reg.line}` : ''),
            line: reg.file === 'main.go' ? (reg.line || 0) : 0,
            tNs: reg.startNs,
            goId: row.g.id,
          });
        }
        for (const ul of this.trace.userLogs || []) {
          if (ul.goId !== row.g.id) continue;
          const lx = this._nsToX(ul.timeNs);
          const ly = y + this.rowH - 4;
          ctx.fillStyle = '#B45309';
          ctx.beginPath();
          ctx.moveTo(lx, ly - 4);
          ctx.lineTo(lx + 4, ly);
          ctx.lineTo(lx, ly + 4);
          ctx.lineTo(lx - 4, ly);
          ctx.closePath();
          ctx.fill();
          this.hitRects.push({
            x: lx - 5, y: ly - 5, w: 10, h: 10,
            title: `trace.Log [${ul.category}]`,
            detail: `${escapeHtml(ul.message)}<br/>${formatMs(ul.timeNs)}`,
            line: ul.file === 'main.go' ? (ul.line || 0) : 0,
            tNs: ul.timeNs,
            goId: row.g.id,
          });
        }
      }

      // Row divider
      ctx.strokeStyle = colors.border;
      ctx.beginPath();
      ctx.moveTo(0, y + this.rowH + this.rowGap / 2 + 0.5);
      ctx.lineTo(totalW, y + this.rowH + this.rowGap / 2 + 0.5);
      ctx.stroke();
    });

    // Draw stdout log pins along ruler bottom
    for (const log of this.trace.logs || []) {
      const x = this._nsToX(log.timeNs);
      ctx.fillStyle = log.stream === 'stderr' ? colors.gcSTW : colors.accent;
      ctx.beginPath();
      ctx.arc(x, this.rulerH - 3, 3, 0, Math.PI * 2);
      ctx.fill();
      this.hitRects.push({
        x: x - 4, y: this.rulerH - 8, w: 8, h: 10,
        title: `${log.stream} (${formatMs(log.timeNs)})`,
        detail: log.text,
        line: 0,
        tNs: log.timeNs,
      });
    }

    // Draw causal spawn/unblock arrows
    if (this.showEdges) {
      ctx.lineWidth = 1.25;
      for (const edge of this.trace.edges || []) {
        const y1 = this.rowMap.get(edge.fromG);
        const y2 = this.rowMap.get(edge.toG);
        if (y1 === undefined || y2 === undefined) continue;
        const x = this._nsToX(edge.timeNs);
        ctx.strokeStyle = edge.kind === 'spawn' ? colors.running : colors.waitChan;
        ctx.globalAlpha = 0.52;
        ctx.setLineDash(edge.kind === 'unblock' ? [3, 2] : []);
        ctx.beginPath();
        ctx.moveTo(x, y1);
        ctx.quadraticCurveTo(x + 12, (y1 + y2) / 2, x, y2);
        ctx.stroke();

        // Tiny arrowhead
        ctx.setLineDash([]);
        const dir = y2 > y1 ? 1 : -1;
        ctx.fillStyle = ctx.strokeStyle;
        ctx.beginPath();
        ctx.moveTo(x, y2);
        ctx.lineTo(x - 3, y2 - 5 * dir);
        ctx.lineTo(x + 3, y2 - 5 * dir);
        ctx.closePath();
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      ctx.setLineDash([]);
    }

    // Vertical label separator
    ctx.strokeStyle = colors.borderStrong;
    ctx.beginPath();
    ctx.moveTo(this.labelW - 0.5, 0);
    ctx.lineTo(this.labelW - 0.5, totalH);
    ctx.stroke();

    // Playhead cursor
    const px = this._nsToX(this.tNs);
    ctx.strokeStyle = colors.accent;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(px, 0);
    ctx.lineTo(px, totalH);
    ctx.stroke();

    ctx.fillStyle = colors.accent;
    ctx.beginPath();
    ctx.moveTo(px - 5, 0);
    ctx.lineTo(px + 5, 0);
    ctx.lineTo(px, 7);
    ctx.closePath();
    ctx.fill();

    ctx.restore();
  }

  _getHit(e) {
    const rect = this.canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    for (let i = this.hitRects.length - 1; i >= 0; i--) {
      const r = this.hitRects[i];
      if (mx >= r.x && mx <= r.x + r.w && my >= r.y && my <= r.y + r.h) {
        return { hit: r, mx, my };
      }
    }
    return { hit: null, mx, my };
  }

  _handleHover(e) {
    const { hit } = this._getHit(e);
    if (!hit) {
      this.hideTooltip();
      this.canvas.style.cursor = 'crosshair';
      return;
    }
    this.canvas.style.cursor = 'pointer';
    this.showTooltip(
      e.clientX,
      e.clientY,
      `<div class="tooltip-title">${escapeHtml(hit.title)}</div><div>${hit.detail}</div>`
    );
  }

  _handleClick(e) {
    const { hit, mx } = this._getHit(e);
    if (hit) {
      if (hit.goId) {
        this.selectedGoId = hit.goId;
        if (this.onFocusGoroutine) this.onFocusGoroutine(hit.goId);
      }
      this.onSeek(hit.tNs, hit.line || 0);
    } else if (mx >= this.labelW) {
      this.onSeek(this._xToNs(mx), 0);
    }
  }
}

function truncateText(s, max) {
  return s.length <= max ? s : s.slice(0, max - 1) + '…';
}

function escapeHtml(s) {
  return String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}
