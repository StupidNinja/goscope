// Interactive Goroutine Interaction Graph: hierarchical/radial HiDPI canvas
// visualizing goroutine nodes (live state at tNs, CPU time, leak ring) and
// aggregated spawn / unblock directed edges (with drag-to-reposition & tooltips).

import { formatMs } from './gmp_stage.js';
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
    bgAlt: g('--bg-elevated') || '#FAFAF7',
    border: g('--border-subtle') || '#E5E3DC',
    borderStrong: g('--border-strong') || '#D2CFC4',
    ink: g('--ink-primary') || '#18191D',
    inkSec: g('--ink-secondary') || '#4D515B',
    inkMuted: g('--ink-muted') || '#767A85',
    running: g('--rt-running') || '#00897B',
    runnable: g('--rt-runnable') || '#D97706',
    waitChan: g('--rt-wait-chan') || '#0284C7',
    waitMutex: g('--rt-wait-mutex') || '#EA580C',
    waitSleep: g('--rt-wait-sleep') || '#64748B',
    gcSTW: g('--rt-gc-stw') || '#DC2626',
    gcAssist: g('--rt-gc-assist') || '#B45309',
  };
}

function findSpanAt(spans, tNs) {
  if (!spans || spans.length === 0) return null;
  let lo = 0;
  let hi = spans.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const sp = spans[mid];
    if (tNs < sp.startNs) hi = mid - 1;
    else if (tNs >= sp.endNs) lo = mid + 1;
    else return sp;
  }
  return null;
}

export class GoroutineGraphView {
  constructor({ root, onSeek, onFocusGoroutine, showTooltip, hideTooltip }) {
    this.root = root;
    this.onSeek = onSeek;
    this.onFocusGoroutine = onFocusGoroutine;
    this.showTooltip = showTooltip;
    this.hideTooltip = hideTooltip;

    this.trace = null;
    this.tNs = 0;
    this.showSystem = false;
    this.nodes = [];
    this.edges = [];
    this.customPos = new Map();
    this.draggingNode = null;
    this.selectedId = null;
    this.canvas = null;
  }

  setData(trace) {
    this.trace = trace;
    this.customPos.clear();
    this.selectedId = null;
    this._buildMount();
    this._computeGraph();
    this.renderCanvas();
  }

  setTime(tNs) {
    this.tNs = tNs;
    this.renderCanvas();
  }

  refreshLocale() {
    this._buildMount();
    this._computeGraph();
    this.renderCanvas();
  }

  _buildMount() {
    const en = isEn();
    if (!this.trace) {
      this.root.innerHTML = `<div class="empty-state">${en ? 'Run code to inspect the goroutine interaction topology.' : 'Запустите код, чтобы увидеть топологию связей горутин.'}</div>`;
      this.canvas = null;
      return;
    }

    const allGs = this.trace.goroutines || [];
    const sysCount = allGs.filter((g) => g.isSystem).length;

    this.root.innerHTML = `
      <div class="timeline-toolbar">
        <div class="toolbar-inline">
          <span class="panel-title" style="margin:0;">${en ? 'Goroutine Interaction Graph' : 'Граф взаимодействия горутин'}</span>
          <span class="panel-subtitle" id="gg-stats-label"></span>
        </div>
        <div class="toolbar-inline">
          <label class="check-label">
            <input type="checkbox" id="gg-show-system" ${this.showSystem ? 'checked' : ''} />
            ${en ? 'System' : 'Системные'} (${sysCount})
          </label>
          <button type="button" class="btn btn-sm" id="gg-reset-layout">${en ? 'Reset layout' : 'Сбросить раскладку'}</button>
        </div>
      </div>

      <div class="panel-surface" style="padding:0;overflow:hidden;flex:1;min-height:320px;display:flex;flex-direction:column;">
        <div style="flex:1;min-height:310px;position:relative;" id="gg-canvas-box">
          <canvas id="gg-canvas" style="width:100%;height:100%;display:block;"></canvas>
        </div>
      </div>

      <div class="stage-legend">
        <span class="legend-item"><span class="legend-swatch" style="background:var(--rt-running)"></span>${en ? 'Solid arrow: spawn (go func)' : 'Сплошная стрелка: spawn (go func)'}</span>
        <span class="legend-item"><span class="legend-swatch" style="background:var(--rt-wait-chan)"></span>${en ? 'Dashed arc: unblock (channel / Mutex / WG)' : 'Пунктирная дуга: unblock (канал / Mutex / WG)'}</span>
        <span class="legend-item"><span class="legend-swatch" style="background:var(--rt-gc-stw)"></span>${en ? 'Red ring: leaked goroutine' : 'Красный контур: утечка горутины'}</span>
        <span class="legend-item">${en ? 'Drag nodes to rearrange' : 'Узлы можно перетаскивать мышью'}</span>
      </div>
    `;

    this.canvas = this.root.querySelector('#gg-canvas');
    const sysChk = this.root.querySelector('#gg-show-system');
    if (sysChk) {
      sysChk.addEventListener('change', () => {
        this.showSystem = sysChk.checked;
        this._computeGraph();
        this.renderCanvas();
      });
    }
    const resetBtn = this.root.querySelector('#gg-reset-layout');
    if (resetBtn) {
      resetBtn.addEventListener('click', () => {
        this.customPos.clear();
        this._computeGraph();
        this.renderCanvas();
      });
    }

    this._bindCanvasEvents();
  }

  _computeGraph() {
    if (!this.trace || !this.canvas) return;
    const gs = (this.trace.goroutines || []).filter((g) => this.showSystem || !g.isSystem);
    const idSet = new Set(gs.map((g) => g.id));

    // Compute tree depth from spawn edges / createdBy
    const depth = new Map();
    const mainId = this.trace.mainGoId || (gs[0] && gs[0].id) || 1;
    depth.set(mainId, 0);

    for (let pass = 0; pass < 5; pass++) {
      for (const g of gs) {
        if (g.id === mainId) {
          depth.set(g.id, 0);
        } else if (g.createdBy >= 0 && depth.has(g.createdBy)) {
          depth.set(g.id, Math.min(4, depth.get(g.createdBy) + 1));
        } else if (g.isSystem) {
          depth.set(g.id, 0);
        }
      }
    }
    for (const g of gs) {
      if (!depth.has(g.id)) depth.set(g.id, 1);
    }

    const box = this.canvas.parentElement.getBoundingClientRect();
    const w = Math.max(460, box.width || 640);
    const h = Math.max(310, box.height || 360);

    // Group by depth layer
    const layers = new Map();
    for (const g of gs) {
      const d = depth.get(g.id) || 0;
      if (!layers.has(d)) layers.set(d, []);
      layers.get(d).push(g);
    }
    const sortedDepths = Array.from(layers.keys()).sort((a, b) => a - b);
    const numLayers = Math.max(1, sortedDepths.length);

    this.nodes = [];
    sortedDepths.forEach((d, layerIdx) => {
      const list = layers.get(d);
      const y = numLayers === 1
        ? h / 2
        : 56 + (layerIdx / (numLayers - 1)) * (h - 112);
      list.forEach((g, idx) => {
        const x = ((idx + 1) / (list.length + 1)) * w;
        const saved = this.customPos.get(g.id);
        this.nodes.push({
          id: g.id,
          g,
          x: saved ? saved.x : x,
          y: saved ? saved.y : y,
          r: g.id === mainId ? 25 : 21,
        });
      });
    });

    // Aggregate directed edges between visible goroutines
    const edgeMap = new Map();
    for (const e of this.trace.edges || []) {
      if (!idSet.has(e.fromG) || !idSet.has(e.toG)) continue;
      const key = `${e.kind}:${e.fromG}->${e.toG}`;
      if (!edgeMap.has(key)) {
        edgeMap.set(key, {
          kind: e.kind,
          fromG: e.fromG,
          toG: e.toG,
          count: 0,
          firstNs: e.timeNs,
          lastNs: e.timeNs,
          reasons: new Set(),
          line: e.file === 'main.go' ? (e.line || 0) : 0,
        });
      }
      const item = edgeMap.get(key);
      item.count++;
      if (e.timeNs < item.firstNs) item.firstNs = e.timeNs;
      if (e.timeNs > item.lastNs) item.lastNs = e.timeNs;
      if (e.reason) item.reasons.add(e.reason);
    }
    this.edges = Array.from(edgeMap.values());

    const lbl = this.root.querySelector('#gg-stats-label');
    if (lbl) {
      lbl.textContent = isEn()
        ? `Nodes: ${this.nodes.length} · Edges: ${this.edges.length}`
        : `Узлов: ${this.nodes.length} · Связей: ${this.edges.length}`;
    }
  }

  _bindCanvasEvents() {
    if (!this.canvas) return;
    let moved = false;

    const getPos = (e) => {
      const r = this.canvas.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };

    const hitNode = (mx, my) => {
      for (let i = this.nodes.length - 1; i >= 0; i--) {
        const n = this.nodes[i];
        const dx = mx - n.x;
        const dy = my - n.y;
        if (dx * dx + dy * dy <= (n.r + 4) * (n.r + 4)) return n;
      }
      return null;
    };

    this.canvas.addEventListener('mousedown', (e) => {
      const { x, y } = getPos(e);
      const n = hitNode(x, y);
      if (n) {
        this.draggingNode = n;
        moved = false;
      }
    });

    this.canvas.addEventListener('mousemove', (e) => {
      const { x, y } = getPos(e);
      if (this.draggingNode) {
        moved = true;
        this.draggingNode.x = Math.max(28, Math.min(this.canvas.clientWidth - 28, x));
        this.draggingNode.y = Math.max(28, Math.min(this.canvas.clientHeight - 28, y));
        this.customPos.set(this.draggingNode.id, { x: this.draggingNode.x, y: this.draggingNode.y });
        this.renderCanvas();
        return;
      }

      const n = hitNode(x, y);
      if (n) {
        this.canvas.style.cursor = 'grab';
        const g = n.g;
        const sp = findSpanAt(g.spans, this.tNs);
        const stText = sp ? `${sp.state}${sp.reason ? ' (' + sp.reason + ')' : ''}` : (g.exited && this.tNs > g.endNs ? 'завершена' : 'не создана');
        this.showTooltip(
          e.clientX,
          e.clientY,
          `<div class="tooltip-title">${escapeHtml(g.name)}</div>` +
          `<div>Функция: <code>${escapeHtml(g.entryFunc)}</code></div>` +
          `<div>В момент ${formatMs(this.tNs)}: <b>${escapeHtml(stText)}</b></div>` +
          `<div>CPU: ${formatMs(g.execNs)} · Wait: ${formatMs(g.waitNs)}</div>` +
          (g.leaked ? `<div style="color:#FCA5A5;font-weight:700;">⚠ Возможная утечка горутины</div>` : '')
        );
      } else {
        this.canvas.style.cursor = 'default';
        this.hideTooltip();
      }
    });

    window.addEventListener('mouseup', () => {
      if (this.draggingNode) {
        const clicked = this.draggingNode;
        this.draggingNode = null;
        if (!moved) {
          this.selectedId = clicked.id;
          const ln = clicked.g.createFile === 'main.go' ? (clicked.g.createLine || 0) : 0;
          if (this.onSeek) this.onSeek(clicked.g.startNs, ln);
          if (this.onFocusGoroutine) this.onFocusGoroutine(clicked.id);
          this.renderCanvas();
        }
      }
    });

    this.canvas.addEventListener('mouseleave', () => this.hideTooltip());
  }

  renderCanvas() {
    if (!this.canvas || !this.trace) return;
    const box = this.canvas.parentElement.getBoundingClientRect();
    const w = Math.max(460, Math.round(box.width || 640));
    const h = Math.max(310, Math.round(box.height || 360));
    if (this.nodes.length === 0 && (this.trace.goroutines || []).length > 0) {
      this._computeGraph();
    }

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.canvas.width = w * dpr;
    this.canvas.height = h * dpr;

    const ctx = this.ctx || (this.ctx = this.canvas.getContext('2d'));
    ctx.save();
    ctx.scale(dpr, dpr);

    const colors = getThemeColors();
    ctx.fillStyle = colors.bg;
    ctx.fillRect(0, 0, w, h);

    const nodeById = new Map(this.nodes.map((n) => [n.id, n]));

    // Draw edges
    for (const e of this.edges) {
      const a = nodeById.get(e.fromG);
      const b = nodeById.get(e.toG);
      if (!a || !b) continue;

      const activeYet = e.firstNs <= this.tNs;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dist = Math.max(1, Math.hypot(dx, dy));
      const nx = -dy / dist;
      const ny = dx / dist;
      const curveOffset = e.kind === 'unblock' ? 24 : -10;
      const cx = (a.x + b.x) / 2 + nx * curveOffset;
      const cy = (a.y + b.y) / 2 + ny * curveOffset;

      // Shorten endpoint to stop at target circle border
      const endAng = Math.atan2(b.y - cy, b.x - cx);
      const ex = b.x - Math.cos(endAng) * (b.r + 4);
      const ey = b.y - Math.sin(endAng) * (b.r + 4);

      ctx.strokeStyle = e.kind === 'spawn' ? colors.running : colors.waitChan;
      ctx.globalAlpha = activeYet ? 0.85 : 0.24;
      ctx.lineWidth = Math.min(3.5, 1.4 + Math.log2(e.count + 1) * 0.6);
      ctx.setLineDash(e.kind === 'unblock' ? [5, 3] : []);

      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.quadraticCurveTo(cx, cy, ex, ey);
      ctx.stroke();
      ctx.setLineDash([]);

      // Arrowhead
      ctx.fillStyle = ctx.strokeStyle;
      ctx.beginPath();
      ctx.moveTo(ex, ey);
      ctx.lineTo(ex - 7 * Math.cos(endAng - 0.42), ey - 7 * Math.sin(endAng - 0.42));
      ctx.lineTo(ex - 7 * Math.cos(endAng + 0.42), ey - 7 * Math.sin(endAng + 0.42));
      ctx.closePath();
      ctx.fill();

      // Count pill when multiple unblocks occur along the same edge
      if (e.count > 1) {
        const mx = 0.25 * a.x + 0.5 * cx + 0.25 * ex;
        const my = 0.25 * a.y + 0.5 * cy + 0.25 * ey;
        ctx.fillStyle = colors.bgAlt;
        ctx.beginPath();
        ctx.arc(mx, my, 9, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = colors.borderStrong;
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = colors.inkSec;
        ctx.font = '600 9.5px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(`×${e.count}`, mx, my);
      }
      ctx.globalAlpha = 1;
    }

    // Draw nodes
    for (const n of this.nodes) {
      const g = n.g;
      const sp = findSpanAt(g.spans, this.tNs);
      let fill = colors.bgAlt;
      let ring = colors.borderStrong;

      if (sp) {
        if (sp.state === 'running') { fill = colors.running; ring = colors.running; }
        else if (sp.state === 'gc_assist') { fill = colors.gcAssist; ring = colors.gcAssist; }
        else if (sp.state === 'runnable') { fill = colors.runnable; ring = colors.runnable; }
        else if (sp.state === 'waiting') {
          const r = sp.reason || '';
          if (r.includes('chan') || r.includes('select')) { fill = colors.waitChan; ring = colors.waitChan; }
          else if (r.includes('Mutex') || r.includes('WaitGroup')) { fill = colors.waitMutex; ring = colors.waitMutex; }
          else { fill = colors.waitSleep; ring = colors.waitSleep; }
        }
      }

      const alive = Boolean(sp);

      // Leak outer warning halo
      if (g.leaked) {
        ctx.beginPath();
        ctx.arc(n.x, n.y, n.r + 5, 0, Math.PI * 2);
        ctx.strokeStyle = colors.gcSTW;
        ctx.lineWidth = 2;
        ctx.setLineDash([3, 2]);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      ctx.beginPath();
      ctx.arc(n.x, n.y, n.r, 0, Math.PI * 2);
      ctx.fillStyle = alive ? fill : colors.bgAlt;
      ctx.globalAlpha = alive ? 0.92 : 0.65;
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.lineWidth = this.selectedId === n.id ? 3 : 1.8;
      ctx.strokeStyle = g.leaked ? colors.gcSTW : ring;
      ctx.stroke();

      // Short ID inside circle
      ctx.fillStyle = alive ? '#FFFFFF' : colors.ink;
      ctx.font = '700 11px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(g.name === 'main' ? 'main' : `G${g.id}`, n.x, n.y);

      // Function caption below circle
      const shortFn = (g.entryFunc || '').replace(/^main\./, '');
      if (shortFn && shortFn !== 'main') {
        ctx.fillStyle = colors.inkSec;
        ctx.font = '500 10.5px "JetBrains Mono", monospace';
        ctx.fillText(shortFn.length > 18 ? shortFn.slice(0, 17) + '…' : shortFn, n.x, n.y + n.r + 12);
      }
    }

    ctx.restore();
  }
}
