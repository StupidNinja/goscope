// Goroutines stats table (with Leak Detection badges) and filterable Runtime Events log.

import { formatMs } from './gmp_stage.js';
import { isEn } from './i18n.js';

function escapeHtml(s) {
  return String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

export class InspectorView {
  constructor({ root, onSeek, onFocusGoroutine }) {
    this.root = root;
    this.onSeek = onSeek;
    this.onFocusGoroutine = onFocusGoroutine;
    this.trace = null;
    this.showSystem = false;
    this.eventFilter = 'all';
    this.search = '';
  }

  setData(trace) {
    this.trace = trace;
    this.render();
  }

  render() {
    const en = isEn();
    if (!this.trace) {
      this.root.innerHTML = `<div class="empty-state">${en ? 'Run code to inspect the goroutine table and runtime event log.' : 'Запустите программу, чтобы увидеть таблицу горутин и журнал событий рантайма.'}</div>`;
      return;
    }

    const allGs = this.trace.goroutines || [];
    const leakedCount = allGs.filter((g) => g.leaked).length;
    const visibleGs = this.showSystem ? allGs : allGs.filter((g) => !g.isSystem);

    const events = (this.trace.events || []).filter((ev) => {
      if (this.eventFilter !== 'all') {
        if (this.eventFilter === 'gc' && !['stw', 'gc_start', 'gc_end', 'assist'].includes(ev.kind)) return false;
        if (this.eventFilter === 'sched' && !['spawn', 'wait', 'unblock', 'exit'].includes(ev.kind)) return false;
        if (this.eventFilter === 'io' && !['stdout', 'stderr'].includes(ev.kind)) return false;
      }
      if (this.search) {
        const q = this.search.toLowerCase();
        const hay = `${ev.title} ${ev.detail} g${ev.goId} ${ev.file || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    this.root.innerHTML = `
      ${leakedCount > 0 ? `
        <div class="stw-banner">
          <span>⚠ ${en ? `Leak Detector: ${leakedCount} goroutine(s) did not exit before main() returned` : `Детектор утечек: ${leakedCount} горут. не завершились к выходу из main()`}</span>
          <span class="mono">${en ? 'Check channel / mutex blocks' : 'Проверьте блокировки каналов/мьютексов'}</span>
        </div>
      ` : ''}

      <div class="panel-surface">
        <div class="panel-title-row">
          <h2 class="panel-title">${en ? `Goroutines (${visibleGs.length})` : `Горутины (${visibleGs.length})`}</h2>
          <label class="check-label">
            <input type="checkbox" id="ins-show-system" ${this.showSystem ? 'checked' : ''} />
            ${en ? 'Show system' : 'Показать системные'} (${allGs.length - allGs.filter((g) => !g.isSystem).length})
          </label>
        </div>
        <div class="data-table-wrap">
          <table class="data-table tabular">
            <thead>
              <tr>
                <th>${en ? 'Goroutine' : 'Горутина'}</th>
                <th>${en ? 'Status' : 'Статус'}</th>
                <th>Exec</th>
                <th>Runnable</th>
                <th>Wait</th>
                <th>GC Assist</th>
                <th>${en ? 'Spawned' : 'Создана'}</th>
              </tr>
            </thead>
            <tbody>
              ${visibleGs.map((g) => {
                const status = g.leaked
                  ? `<span class="status-pill leak">${en ? 'Potential leak!' : 'Возможная утечка!'}</span>`
                  : g.isGCWorker
                    ? `<span class="status-pill gc">GC Worker</span>`
                    : g.isSystem
                      ? `<span class="status-pill sys">${en ? 'System' : 'Системная'}</span>`
                      : g.exited
                        ? `<span class="status-pill ok">${en ? 'Exited' : 'Завершена'}</span>`
                        : `<span class="status-pill sys">${en ? 'Active' : 'Активна'}</span>`;
                const loc = g.createFile === 'main.go' && g.createLine > 0 ? `main.go:${g.createLine}` : (g.createdBy >= 0 ? `G${g.createdBy}` : '—');
                return `
                  <tr class="${g.leaked ? 'is-leaked' : ''}" data-g-id="${g.id}" data-g-seek="${g.startNs}" data-g-line="${g.createFile === 'main.go' ? (g.createLine || 0) : 0}">
                    <td>
                      <div class="mono" style="font-weight:600;">${escapeHtml(g.name)}</div>
                      <div style="font-size:10.5px;color:var(--ink-muted);">${escapeHtml(g.entryFunc)}</div>
                    </td>
                    <td>${status}</td>
                    <td class="mono">${formatMs(g.execNs)}</td>
                    <td class="mono">${formatMs(g.runnableNs)}</td>
                    <td class="mono">${formatMs(g.waitNs)}</td>
                    <td class="mono">${g.gcAssistNs > 0 ? formatMs(g.gcAssistNs) : '—'}</td>
                    <td class="mono" style="color:var(--ink-muted);">${escapeHtml(loc)}</td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        </div>
      </div>

      <div class="panel-surface">
        <div class="panel-title-row">
          <h2 class="panel-title">${en ? `Runtime Event Log (${events.length})` : `Журнал событий рантайма (${events.length})`}</h2>
          <span class="panel-subtitle">${en ? 'Click to scrub & highlight line' : 'Клик перематывает ползунок и подсвечивает строку'}</span>
        </div>
        <div class="events-toolbar">
          <div class="segmented" id="ins-filter-group">
            <button type="button" class="seg-btn ${this.eventFilter === 'all' ? 'active' : ''}" data-filter="all">${en ? 'All' : 'Все'}</button>
            <button type="button" class="seg-btn ${this.eventFilter === 'sched' ? 'active' : ''}" data-filter="sched">${en ? 'Goroutines' : 'Горутины'}</button>
            <button type="button" class="seg-btn ${this.eventFilter === 'gc' ? 'active' : ''}" data-filter="gc">GC</button>
            <button type="button" class="seg-btn ${this.eventFilter === 'io' ? 'active' : ''}" data-filter="io">${en ? 'Output' : 'Вывод'}</button>
          </div>
          <input type="search" class="search-input" id="ins-search-input" placeholder="${en ? 'Filter by G#, reason…' : 'Фильтр по G#, причине…'}" value="${escapeHtml(this.search)}" />
        </div>
        <div class="data-table-wrap events-list-wrap">
          <table class="data-table tabular">
            <thead>
              <tr>
                <th>${en ? 'Time' : 'Время'}</th>
                <th>${en ? 'Event' : 'Событие'}</th>
                <th>${en ? 'Details' : 'Детали'}</th>
                <th>${en ? 'Source' : 'Место'}</th>
              </tr>
            </thead>
            <tbody>
              ${events.length === 0
                ? `<tr><td colspan="4" class="pool-empty" style="text-align:center;padding:16px;">${en ? 'No matching events.' : 'Нет событий по фильтру.'}</td></tr>`
                : events.slice(0, 300).map((ev) => `
                  <tr data-ev-seek="${ev.timeNs}" data-ev-line="${ev.file === 'main.go' ? (ev.line || 0) : 0}">
                    <td class="mono" style="white-space:nowrap;">${formatMs(ev.timeNs)}</td>
                    <td style="font-weight:500;">${escapeHtml(ev.title)}</td>
                    <td style="color:var(--ink-secondary);">${escapeHtml(ev.detail)}</td>
                    <td class="mono" style="color:var(--ink-muted);white-space:nowrap;">${ev.file && ev.line ? `${escapeHtml(ev.file)}:${ev.line}` : '—'}</td>
                  </tr>
                `).join('')
              }
            </tbody>
          </table>
        </div>
      </div>
    `;

    const sysToggle = this.root.querySelector('#ins-show-system');
    if (sysToggle) {
      sysToggle.addEventListener('change', () => {
        this.showSystem = sysToggle.checked;
        this.render();
      });
    }

    this.root.querySelectorAll('#ins-filter-group [data-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.eventFilter = btn.dataset.filter;
        this.render();
      });
    });

    const searchInput = this.root.querySelector('#ins-search-input');
    if (searchInput) {
      searchInput.addEventListener('input', () => {
        const pos = searchInput.selectionStart;
        this.search = searchInput.value;
        this.render();
        const next = this.root.querySelector('#ins-search-input');
        if (next) {
          next.focus();
          next.setSelectionRange(pos, pos);
        }
      });
    }

    this.root.querySelectorAll('[data-g-seek]').forEach((row) => {
      row.addEventListener('click', () => {
        this.onSeek(Number(row.dataset.gSeek), Number(row.dataset.gLine || 0));
        if (row.dataset.gId && this.onFocusGoroutine) {
          this.onFocusGoroutine(Number(row.dataset.gId));
        }
      });
    });

    this.root.querySelectorAll('[data-ev-seek]').forEach((row) => {
      row.addEventListener('click', () => {
        this.onSeek(Number(row.dataset.evSeek), Number(row.dataset.evLine || 0));
      });
    });
  }
}
