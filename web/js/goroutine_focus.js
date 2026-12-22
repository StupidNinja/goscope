// Goroutine Focus Drawer: slide-over inspector card showing live state, call stack at tNs,
// lifecycle breakdown, causal spawn/unblock lineage, and filtered stdout/stderr logs for any G#.

import { formatMs } from './gmp_stage.js';
import { isEn } from './i18n.js';

function escapeHtml(s) {
  return String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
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

export class GoroutineFocusDrawer {
  constructor({ el, onClose, onSeek, onJumpLine, onFocusGoroutine }) {
    this.el = el;
    this.onClose = onClose;
    this.onSeek = onSeek;
    this.onJumpLine = onJumpLine;
    this.onFocusGoroutine = onFocusGoroutine;
    this.trace = null;
    this.goId = null;
    this.tNs = 0;
  }

  open(trace, goId, tNs) {
    this.trace = trace;
    this.goId = Number(goId);
    this.tNs = tNs;
    if (!this.trace || !Number.isFinite(this.goId)) {
      this.close();
      return;
    }
    this.el.hidden = false;
    this.render();
  }

  update(trace, tNs) {
    this.trace = trace;
    this.tNs = tNs;
    if (!this.el.hidden && this.goId !== null) {
      this.render();
    }
  }

  close() {
    this.goId = null;
    this.el.hidden = true;
    this.el.innerHTML = '';
  }

  isOpen() {
    return !this.el.hidden && this.goId !== null;
  }

  render() {
    const en = isEn();
    const g = (this.trace?.goroutines || []).find((item) => item.id === this.goId);
    if (!g) {
      this.close();
      return;
    }

    const sp = findSpanAt(g.spans, this.tNs);
    const totalNs = Math.max(1, (g.execNs || 0) + (g.runnableNs || 0) + (g.waitNs || 0) + (g.syscallNs || 0));
    const pct = (ns) => Math.max(0, Math.min(100, ((ns || 0) / totalNs) * 100));

    let statusBadge = '';
    if (g.leaked) {
      statusBadge = `<span class="status-pill leak">${en ? 'Leak!' : 'Утечка!'}</span>`;
    } else if (g.isGCWorker) {
      statusBadge = `<span class="status-pill gc">GC Worker</span>`;
    } else if (g.isSystem) {
      statusBadge = `<span class="status-pill sys">${en ? 'System' : 'Системная'}</span>`;
    } else if (g.exited) {
      statusBadge = `<span class="status-pill ok">${en ? 'Exited' : 'Завершена'}</span>`;
    } else {
      statusBadge = `<span class="status-pill sys">${en ? 'Active' : 'Активна'}</span>`;
    }

    let stateLine = '';
    let stateClass = 'sleep';
    if (sp) {
      if (sp.state === 'running') {
        stateClass = 'running';
        stateLine = `${en ? 'Running on' : 'Выполняется на'} P${sp.proc} / M${sp.thread}`;
      } else if (sp.state === 'gc_assist') {
        stateClass = 'assist';
        stateLine = `GC Mark Assist (P${sp.proc} / M${sp.thread})`;
      } else if (sp.state === 'runnable') {
        stateClass = 'runnable';
        stateLine = en ? 'Runnable (waiting for P)' : 'В очереди Runnable (ждёт P)';
      } else if (sp.state === 'syscall') {
        stateClass = 'syscall';
        stateLine = `Syscall (M${sp.thread})`;
      } else {
        stateClass = sp.reason?.includes('chan') || sp.reason?.includes('select') ? 'chan' : sp.reason?.includes('Mutex') || sp.reason?.includes('WaitGroup') ? 'mutex' : 'sleep';
        stateLine = `${en ? 'Waiting' : 'Ожидание'}: ${sp.reason || '—'}`;
      }
    } else if (this.tNs < g.startNs) {
      stateLine = `${en ? 'Not spawned yet (starts at' : 'Ещё не создана (старт в'} ${formatMs(g.startNs)})`;
    } else if (g.exited && this.tNs >= g.endNs) {
      stateLine = `${en ? 'Exited at' : 'Завершилась в'} ${formatMs(g.endNs)}`;
    } else {
      stateLine = en ? 'No active span at playhead' : 'Нет активного спана в этой точке';
    }

    // Call stack at playhead t
    const frames = (sp && sp.stack && sp.stack.length > 0) ? sp.stack : [];
    const stackHtml = frames.length === 0
      ? `<div class="pool-empty">${sp?.file ? `${escapeHtml(sp.func || '')} · ${escapeHtml(sp.file)}:${sp.line || 0}` : (en ? 'No stack snapshot at this timestamp.' : 'Нет снимка стека для этого момента.')}</div>`
      : `<div class="gf-stack">
          ${frames.map((f) => {
            const isMain = f.file === 'main.go' && f.line > 0;
            return `<button type="button" class="gf-frame ${isMain ? 'is-user' : ''}" ${isMain ? `data-gf-line="${f.line}"` : 'disabled'}>
              <span class="mono gf-frame-fn">${escapeHtml(f.func)}</span>
              <span class="mono gf-frame-loc">${f.file ? `${escapeHtml(f.file)}${f.line ? ':' + f.line : ''}` : ''}</span>
            </button>`;
          }).join('')}
        </div>`;

    // Wait breakdown
    const reasons = Object.entries(g.blockByReason || {}).sort((a, b) => b[1] - a[1]);

    // Causal links
    const children = (this.trace.goroutines || []).filter((other) => other.createdBy === g.id && !other.isSystem);
    const wokeBy = (this.trace.edges || []).filter((e) => e.kind === 'unblock' && e.toG === g.id).slice(-5).reverse();
    const wokeOthers = (this.trace.edges || []).filter((e) => e.kind === 'unblock' && e.fromG === g.id).slice(-5).reverse();

    // Filtered logs & user trace annotations
    const logs = (this.trace.logs || []).filter((l) => l.goId === g.id);
    const gRegions = (this.trace.userRegions || []).filter((r) => r.goId === g.id);
    const gUserLogs = (this.trace.userLogs || []).filter((l) => l.goId === g.id);

    this.el.innerHTML = `
      <div class="gf-head">
        <div style="min-width:0;">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
            <span class="gf-id-pill mono">G${g.id}</span>
            <span class="gf-title mono">${escapeHtml(g.name)}</span>
            ${statusBadge}
          </div>
          <div class="gf-entry mono">${escapeHtml(g.entryFunc || '—')}</div>
        </div>
        <button type="button" class="btn btn-sm btn-icon" id="gf-close-btn" aria-label="Close">✕</button>
      </div>

      <div class="gf-body">
        <section class="gf-section">
          <div class="gf-section-title">
            <span>${en ? 'State at' : 'Состояние на'} <b class="mono tabular">${formatMs(this.tNs)}</b></span>
            ${sp ? `<button type="button" class="btn-link mono" data-gf-seek="${sp.startNs}" data-gf-line="${sp.file === 'main.go' ? (sp.line || 0) : 0}">${en ? 'span start' : 'начало спана'}</button>` : ''}
          </div>
          <div class="gf-state-banner ${stateClass}">${escapeHtml(stateLine)}</div>
          <div class="gf-sublabel">${en ? 'Call stack snapshot' : 'Стек вызовов в этой точке'}</div>
          ${stackHtml}
        </section>

        <section class="gf-section">
          <div class="gf-section-title">${en ? 'Lifecycle Time Breakdown' : 'Распределение времени'}</div>
          <div class="gf-dist-bar">
            <span style="width:${pct(g.execNs - (g.gcAssistNs || 0)).toFixed(1)}%;background:var(--rt-running)" title="Exec"></span>
            <span style="width:${pct(g.gcAssistNs).toFixed(1)}%;background:var(--rt-gc-assist)" title="GC Assist"></span>
            <span style="width:${pct(g.runnableNs).toFixed(1)}%;background:var(--rt-runnable)" title="Runnable"></span>
            <span style="width:${pct(g.waitNs).toFixed(1)}%;background:var(--rt-wait-chan)" title="Wait"></span>
            <span style="width:${pct(g.syscallNs).toFixed(1)}%;background:var(--rt-syscall)" title="Syscall"></span>
          </div>
          <div class="gf-metrics tabular">
            <div><span class="legend-swatch" style="background:var(--rt-running)"></span> Exec <b>${formatMs(g.execNs)}</b></div>
            <div><span class="legend-swatch" style="background:var(--rt-runnable)"></span> Runnable <b>${formatMs(g.runnableNs)}</b></div>
            <div><span class="legend-swatch" style="background:var(--rt-wait-chan)"></span> Wait <b>${formatMs(g.waitNs)}</b></div>
            <div><span class="legend-swatch" style="background:var(--rt-syscall)"></span> Syscall <b>${formatMs(g.syscallNs)}</b></div>
            ${g.gcAssistNs > 0 ? `<div><span class="legend-swatch" style="background:var(--rt-gc-assist)"></span> GC Assist <b>${formatMs(g.gcAssistNs)}</b></div>` : ''}
          </div>
          ${reasons.length > 0 ? `
            <div class="gf-sublabel">${en ? 'Wait reasons' : 'Причины ожидания'}</div>
            <div class="gf-reasons tabular">
              ${reasons.map(([reason, ns]) => `<div class="gf-reason-row"><span>${escapeHtml(reason)}</span><span class="mono">${formatMs(ns)}</span></div>`).join('')}
            </div>
          ` : ''}
        </section>

        <section class="gf-section">
          <div class="gf-section-title">${en ? 'Causal Tree' : 'Причинно-следственные связи'}</div>
          <div class="gf-kv">
            <span class="gf-k">${en ? 'Spawned by' : 'Создана'}</span>
            <span>
              ${g.createdBy >= 0
                ? `<button type="button" class="g-chip" data-gf-focus="${g.createdBy}">G${g.createdBy}</button>`
                : '—'}
              ${g.createFile === 'main.go' && g.createLine > 0
                ? `<button type="button" class="btn-link mono" data-gf-line="${g.createLine}">main.go:${g.createLine}</button>`
                : ''}
            </span>
          </div>
          <div class="gf-kv">
            <span class="gf-k">${en ? 'Children' : 'Дочерние'}</span>
            <span class="chip-pool">
              ${children.length === 0
                ? `<span style="color:var(--ink-muted)">—</span>`
                : children.slice(0, 12).map((ch) => `<button type="button" class="g-chip" data-gf-focus="${ch.id}">G${ch.id}</button>`).join('')}
            </span>
          </div>
          ${wokeBy.length > 0 ? `
            <div class="gf-sublabel">${en ? 'Recent wakeups received' : 'Последние пробуждения этой G'}</div>
            <div class="gf-edges">
              ${wokeBy.map((e) => `<button type="button" class="gf-edge-btn" data-gf-seek="${e.timeNs}" data-gf-line="${e.file === 'main.go' ? (e.line || 0) : 0}">
                <span class="mono">G${e.fromG} → G${e.toG}</span>
                <span class="gf-edge-r">${escapeHtml(e.reason || '')}</span>
                <span class="mono tabular">${formatMs(e.timeNs)}</span>
              </button>`).join('')}
            </div>
          ` : ''}
          ${wokeOthers.length > 0 ? `
            <div class="gf-sublabel">${en ? 'Recent wakeups sent' : 'Кого разбудила эта G'}</div>
            <div class="gf-edges">
              ${wokeOthers.map((e) => `<button type="button" class="gf-edge-btn" data-gf-seek="${e.timeNs}" data-gf-line="${e.file === 'main.go' ? (e.line || 0) : 0}">
                <span class="mono">G${e.fromG} → G${e.toG}</span>
                <span class="gf-edge-r">${escapeHtml(e.reason || '')}</span>
                <span class="mono tabular">${formatMs(e.timeNs)}</span>
              </button>`).join('')}
            </div>
          ` : ''}
        </section>

        ${(gRegions.length > 0 || gUserLogs.length > 0) ? `
          <section class="gf-section">
            <div class="gf-section-title">${en ? 'Trace Regions & Logs' : 'Регионы и логи runtime/trace'}</div>
            ${gRegions.length > 0 ? `
              <div class="gf-edges">
                ${gRegions.slice(0, 20).map((r) => `<button type="button" class="gf-edge-btn" data-gf-seek="${r.startNs}" data-gf-line="${r.file === 'main.go' ? (r.line || 0) : 0}">
                  <span class="mono" style="color:var(--accent-ink);">${'· '.repeat(Math.min(r.depth || 0, 3))}${escapeHtml(r.name)}</span>
                  <span class="mono tabular">${formatMs(r.endNs - r.startNs)}</span>
                </button>`).join('')}
              </div>
            ` : ''}
            ${gUserLogs.length > 0 ? `
              <div class="gf-logs">
                ${gUserLogs.slice(0, 20).map((l) => `<button type="button" class="gf-log-row" data-gf-seek="${l.timeNs}" data-gf-line="${l.file === 'main.go' ? (l.line || 0) : 0}">
                  <span class="mono tabular" style="opacity:0.7;flex-shrink:0;">${formatMs(l.timeNs)}</span>
                  <span class="mono">[${escapeHtml(l.category)}] ${escapeHtml(l.message)}</span>
                </button>`).join('')}
              </div>
            ` : ''}
          </section>
        ` : ''}

        <section class="gf-section">
          <div class="gf-section-title">${en ? `Goroutine Output (${logs.length})` : `Логи горутины (${logs.length})`}</div>
          ${logs.length === 0
            ? `<div class="pool-empty">${en ? 'No stdout/stderr lines attributed to this goroutine.' : 'Нет строк stdout/stderr от этой горутины.'}</div>`
            : `<div class="gf-logs">
                ${logs.slice(0, 30).map((l) => `<button type="button" class="gf-log-row ${l.stream === 'stderr' ? 'err' : ''}" data-gf-seek="${l.timeNs}">
                  <span class="mono tabular" style="opacity:0.7;flex-shrink:0;">${formatMs(l.timeNs)}</span>
                  <span class="mono">${escapeHtml(l.text)}</span>
                </button>`).join('')}
              </div>`
          }
        </section>
      </div>
    `;

    this.el.querySelector('#gf-close-btn')?.addEventListener('click', () => {
      this.close();
      if (this.onClose) this.onClose();
    });
    this.el.querySelectorAll('[data-gf-focus]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextId = Number(btn.dataset.gfFocus);
        if (this.onFocusGoroutine) this.onFocusGoroutine(nextId);
      });
    });
    this.el.querySelectorAll('[data-gf-seek]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (this.onSeek) this.onSeek(Number(btn.dataset.gfSeek), Number(btn.dataset.gfLine || 0));
      });
    });
    this.el.querySelectorAll('[data-gf-line]').forEach((btn) => {
      if (btn.dataset.gfSeek) return;
      btn.addEventListener('click', () => {
        const ln = Number(btn.dataset.gfLine || 0);
        if (ln > 0 && this.onJumpLine) this.onJumpLine(ln);
      });
    });
  }
}
