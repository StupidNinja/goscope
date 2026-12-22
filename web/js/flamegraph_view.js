// Interactive HiDPI Flamegraph / Icicle Profiler View
// Supports CPU/Exec, Sync Block, Sched Latency, and Syscall modes,
// frame zoom, search highlighting, tooltips, and jump-to-source.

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
    border: g('--border-subtle') || '#E5E3DC',
    ink: g('--ink-primary') || '#18191D',
    inkMuted: g('--ink-muted') || '#767A85',
    accent: g('--accent') || '#007A6E',
    running: g('--rt-running') || '#00897B',
    waitChan: g('--rt-wait-chan') || '#0284C7',
    waitMutex: g('--rt-wait-mutex') || '#EA580C',
    gcAssist: g('--rt-gc-assist') || '#B45309',
    sleep: g('--rt-wait-sleep') || '#64748B',
    highlight: '#F59E0B',
  };
}

function frameColor(node, colors, isMatch, dimmed) {
  if (isMatch) return colors.highlight;
  const n = node.fullName || node.name || '';
  let base = colors.sleep;
  if (node.file === 'main.go' || n.startsWith('main.')) {
    base = colors.running;
  } else if (n.startsWith('sync.') || n.startsWith('sync/') || n.includes('Mutex') || n.includes('WaitGroup')) {
    base = colors.waitMutex;
  } else if (n.includes('chan') || n.includes('select') || n.startsWith('[')) {
    base = colors.waitChan;
  } else if (n.startsWith('runtime.') || n.startsWith('internal/')) {
    base = colors.gcAssist;
  }
  return dimmed ? `${base}44` : base;
}

export class FlamegraphView {
  constructor({ root, onJumpLine, showTooltip, hideTooltip }) {
    this.root = root;
    this.onJumpLine = onJumpLine;
    this.showTooltip = showTooltip;
    this.hideTooltip = hideTooltip;

    this.profiles = null;
    this.mode = 'exec';
    this.search = '';
    this.zoomStack = [];
    this.selectedNode = null;
    this.hitRects = [];
    this.canvas = null;
  }

  setData(profiles) {
    this.profiles = profiles || {};
    if (!this._hasData(this.mode)) {
      const first = ['exec', 'sync', 'sched', 'syscall'].find((m) => this._hasData(m));
      this.mode = first || 'exec';
    }
    this.zoomStack = [];
    this.selectedNode = null;
    this.render();
  }

  _hasData(mode) {
    const r = this.profiles?.[mode];
    return Boolean(r && r.valueNs > 0 && (r.children?.length || 0) > 0);
  }

  _getCurrentRoot() {
    const top = this.profiles?.[this.mode];
    if (!top) return null;
    if (this.zoomStack.length > 0) {
      return this.zoomStack[this.zoomStack.length - 1];
    }
    return top;
  }

  refreshLocale() {
    this.render();
  }

  render() {
    const en = isEn();
    if (!this.profiles) {
      this.root.innerHTML = `<div class="empty-state">${en ? 'Run code to capture CPU and blocking flamegraphs.' : 'Запустите код, чтобы построить flamegraph CPU и блокировок.'}</div>`;
      return;
    }

    const modes = [
      { id: 'exec', label: 'CPU / Exec' },
      { id: 'sync', label: en ? 'Sync Block' : 'Блокировки' },
      { id: 'sched', label: en ? 'Sched Wait' : 'Очередь P' },
      { id: 'syscall', label: 'Syscall' },
    ];

    const topRoot = this.profiles[this.mode];
    const activeRoot = this._getCurrentRoot();
    const crumbs = topRoot ? [topRoot, ...this.zoomStack] : [];

    this.root.innerHTML = `
      <div class="timeline-toolbar" style="flex-wrap:wrap;gap:6px;">
        <div class="segmented" id="fg-mode-group">
          ${modes.map((m) => {
            const val = this.profiles[m.id]?.valueNs || 0;
            const label = val > 0 ? `${m.label} (${formatMs(val)})` : `${m.label} (0)`;
            return `<button type="button" class="seg-btn ${this.mode === m.id ? 'active' : ''}" data-fg-mode="${m.id}">${escapeHtml(label)}</button>`;
          }).join('')}
        </div>
        <div class="toolbar-inline">
          <input type="search" class="search-input" id="fg-search" placeholder="${en ? 'Highlight frame…' : 'Подсветить функцию…'}" value="${escapeHtml(this.search)}" style="width:170px;" />
          <button type="button" class="btn btn-sm" id="fg-reset-btn" ${this.zoomStack.length === 0 ? 'disabled' : ''}>${en ? 'Reset zoom' : 'Сброс зума'}</button>
        </div>
      </div>

      ${crumbs.length > 1 ? `
        <div class="fg-breadcrumbs">
          ${crumbs.map((c, idx) => `<button type="button" class="btn-link mono" data-fg-crumb="${idx}">${escapeHtml(c.name)}</button>`).join(' <span style="color:var(--ink-muted)">›</span> ')}
        </div>
      ` : ''}

      <div class="panel-surface fg-canvas-panel">
        ${!this._hasData(this.mode)
          ? `<div class="empty-state">${en ? 'No samples recorded in this profile mode for the current run.' : 'В этом режиме профилирования нет сэмплов для текущего прогона.'}</div>`
          : `<div class="fg-canvas-wrap" id="fg-canvas-wrap"><canvas id="fg-canvas"></canvas></div>`
        }
      </div>

      ${this.selectedNode ? `
        <div class="fg-detail-bar">
          <div style="min-width:0;">
            <span class="mono" style="font-weight:700;">${escapeHtml(this.selectedNode.fullName || this.selectedNode.name)}</span>
            <span class="mono tabular" style="color:var(--ink-muted);margin-left:8px;">
              Total: ${formatMs(this.selectedNode.valueNs)} · Self: ${formatMs(this.selectedNode.selfNs || 0)}
            </span>
          </div>
          ${this.selectedNode.file === 'main.go' && this.selectedNode.line > 0
            ? `<button type="button" class="btn btn-sm" id="fg-jump-btn">${en ? `Open main.go:${this.selectedNode.line}` : `Перейти к main.go:${this.selectedNode.line}`}</button>`
            : ''}
        </div>
      ` : ''}

      <div class="stage-legend">
        <span class="legend-item"><span class="legend-swatch" style="background:var(--rt-running)"></span>${en ? 'User code (main.*)' : 'Ваш код (main.*)'}</span>
        <span class="legend-item"><span class="legend-swatch" style="background:var(--rt-wait-mutex)"></span>sync / Mutex / WG</span>
        <span class="legend-item"><span class="legend-swatch" style="background:var(--rt-wait-chan)"></span>${en ? 'Channels / select' : 'Каналы / select'}</span>
        <span class="legend-item"><span class="legend-swatch" style="background:var(--rt-gc-assist)"></span>runtime.*</span>
        <span class="legend-item">${en ? 'Click frame to zoom' : 'Клик приближает поддерево'}</span>
      </div>
    `;

    this.root.querySelectorAll('[data-fg-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.mode = btn.dataset.fgMode;
        this.zoomStack = [];
        this.selectedNode = null;
        this.render();
      });
    });

    const searchInput = this.root.querySelector('#fg-search');
    if (searchInput) {
      searchInput.addEventListener('input', () => {
        this.search = searchInput.value;
        this.drawCanvas();
      });
    }

    this.root.querySelector('#fg-reset-btn')?.addEventListener('click', () => {
      this.zoomStack = [];
      this.selectedNode = null;
      this.render();
    });

    this.root.querySelectorAll('[data-fg-crumb]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.fgCrumb);
        this.zoomStack = idx === 0 ? [] : this.zoomStack.slice(0, idx);
        this.selectedNode = this._getCurrentRoot();
        this.render();
      });
    });

    this.root.querySelector('#fg-jump-btn')?.addEventListener('click', () => {
      if (this.selectedNode?.line > 0 && this.onJumpLine) {
        this.onJumpLine(this.selectedNode.line);
      }
    });

    this.canvas = this.root.querySelector('#fg-canvas');
    if (this.canvas && activeRoot) {
      this.canvas.addEventListener('mousemove', (e) => this._handleHover(e));
      this.canvas.addEventListener('mouseleave', () => this.hideTooltip());
      this.canvas.addEventListener('click', (e) => this._handleClick(e));
      this.drawCanvas();
    }
  }

  _computeDepth(node) {
    if (!node || !node.children || node.children.length === 0) return 1;
    let maxD = 0;
    for (const ch of node.children) {
      maxD = Math.max(maxD, this._computeDepth(ch));
    }
    return 1 + maxD;
  }

  drawCanvas() {
    const activeRoot = this._getCurrentRoot();
    if (!this.canvas || !activeRoot || activeRoot.valueNs <= 0) return;
    const wrap = this.canvas.parentElement;
    const width = Math.max(400, Math.round(wrap.clientWidth || 640));
    const rowH = 24;
    const gap = 2;
    const maxDepth = Math.min(20, this._computeDepth(activeRoot));
    const height = Math.max(180, maxDepth * (rowH + gap) + 16);
    const dpr = Math.min(2, window.devicePixelRatio || 1);

    this.canvas.width = Math.round(width * dpr);
    this.canvas.height = Math.round(height * dpr);
    this.canvas.style.width = `${width}px`;
    this.canvas.style.height = `${height}px`;

    const ctx = this.canvas.getContext('2d');
    ctx.save();
    ctx.scale(dpr, dpr);

    const colors = getThemeColors();
    ctx.fillStyle = colors.bg;
    ctx.fillRect(0, 0, width, height);

    const totalVal = Math.max(1, activeRoot.valueNs);
    const q = this.search.trim().toLowerCase();
    this.hitRects = [];

    const drawNode = (node, x, w, depth) => {
      if (w < 1.5 || depth >= 20) return;
      const y = 8 + depth * (rowH + gap);
      const hay = `${node.name} ${node.fullName || ''} ${node.file || ''}`.toLowerCase();
      const isMatch = Boolean(q && hay.includes(q));
      const dimmed = Boolean(q && !isMatch);

      ctx.fillStyle = frameColor(node, colors, isMatch, dimmed);
      ctx.fillRect(x, y, Math.max(1.5, w - 1), rowH);

      if (this.selectedNode === node) {
        ctx.strokeStyle = colors.ink;
        ctx.lineWidth = 1.6;
        ctx.strokeRect(x + 0.5, y + 0.5, Math.max(1, w - 2), rowH - 1);
      }

      if (w > 34) {
        ctx.fillStyle = dimmed ? colors.inkMuted : '#FFFFFF';
        ctx.font = '600 11px "JetBrains Mono", monospace';
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'left';
        const maxChars = Math.max(3, Math.floor((w - 10) / 6.7));
        const label = node.name.length > maxChars ? node.name.slice(0, maxChars - 1) + '…' : node.name;
        ctx.fillText(label, x + 5, y + rowH / 2 + 0.5);
      }

      this.hitRects.push({ x, y, w, h: rowH, node });

      let cx = x;
      for (const ch of node.children || []) {
        const cw = (ch.valueNs / totalVal) * (width - 16);
        drawNode(ch, cx, cw, depth + 1);
        cx += cw;
      }
    };

    drawNode(activeRoot, 8, width - 16, 0);
    ctx.restore();
  }

  _hit(e) {
    if (!this.canvas) return null;
    const rect = this.canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    for (let i = this.hitRects.length - 1; i >= 0; i--) {
      const r = this.hitRects[i];
      if (mx >= r.x && mx <= r.x + r.w && my >= r.y && my <= r.y + r.h) {
        return r.node;
      }
    }
    return null;
  }

  _handleHover(e) {
    const node = this._hit(e);
    if (!node) {
      this.hideTooltip();
      this.canvas.style.cursor = 'default';
      return;
    }
    this.canvas.style.cursor = 'pointer';
    const topVal = Math.max(1, this.profiles?.[this.mode]?.valueNs || node.valueNs || 1);
    const pct = ((node.valueNs / topVal) * 100).toFixed(1);
    const selfPct = (((node.selfNs || 0) / topVal) * 100).toFixed(1);
    const loc = node.file ? `<br/><span style="opacity:0.8">${escapeHtml(node.file)}${node.line ? ':' + node.line : ''}</span>` : '';
    this.showTooltip(
      e.clientX,
      e.clientY,
      `<div class="tooltip-title">${escapeHtml(node.fullName || node.name)}</div>` +
      `<div>Total: <b>${formatMs(node.valueNs)}</b> (${pct}%)<br/>Self: <b>${formatMs(node.selfNs || 0)}</b> (${selfPct}%)${loc}</div>`
    );
  }

  _handleClick(e) {
    const node = this._hit(e);
    if (!node) return;
    this.selectedNode = node;
    const topRoot = this.profiles?.[this.mode];
    if (e.shiftKey && node.file === 'main.go' && node.line > 0 && this.onJumpLine) {
      this.onJumpLine(node.line);
      this.render();
      return;
    }
    if (node === topRoot) {
      this.zoomStack = [];
    } else if (this.zoomStack[this.zoomStack.length - 1] !== node) {
      this.zoomStack.push(node);
    }
    if (node.file === 'main.go' && node.line > 0 && this.onJumpLine) {
      this.onJumpLine(node.line);
    }
    this.render();
  }
}
