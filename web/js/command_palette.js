// Command Palette (Ctrl+K / Cmd+K) for quick navigation across GoScope views,
// presets, challenges, runtime flags, and layout toggles.

import { t } from './i18n.js';

function escapeHtml(s) {
  return String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function fuzzyScore(query, text) {
  const q = query.trim().toLowerCase();
  if (!q) return 1;
  const target = text.toLowerCase();
  const idx = target.indexOf(q);
  if (idx >= 0) {
    return 100 - Math.min(idx, 50) + (q.length / Math.max(1, target.length)) * 20;
  }
  let qi = 0;
  let score = 0;
  let streak = 0;
  for (let i = 0; i < target.length && qi < q.length; i++) {
    if (target[i] === q[qi]) {
      qi++;
      streak++;
      score += streak * 2;
    } else {
      streak = 0;
    }
  }
  return qi === q.length ? score : 0;
}

export class CommandPalette {
  constructor({ getItems }) {
    this.getItems = getItems;
    this.isOpen = false;
    this.filtered = [];
    this.activeIdx = 0;

    this._mount();
    this._bind();
  }

  _mount() {
    this.backdrop = document.createElement('div');
    this.backdrop.className = 'modal-backdrop';
    this.backdrop.id = 'cmd-palette-backdrop';
    this.backdrop.hidden = true;
    this.backdrop.innerHTML = `
      <div class="cmd-palette" role="dialog" aria-modal="true" aria-label="Command Palette">
        <div class="cmd-input-row">
          <span class="cmd-search-icon" aria-hidden="true">⌘</span>
          <input type="text" id="cmd-palette-input" class="cmd-input" autocomplete="off" spellcheck="false" />
          <kbd class="cmd-esc">Esc</kbd>
        </div>
        <div class="cmd-list" id="cmd-palette-list" role="listbox"></div>
      </div>
    `;
    document.body.appendChild(this.backdrop);
    this.input = this.backdrop.querySelector('#cmd-palette-input');
    this.list = this.backdrop.querySelector('#cmd-palette-list');
  }

  _bind() {
    this.backdrop.addEventListener('mousedown', (e) => {
      if (e.target === this.backdrop) this.close();
    });

    this.input.addEventListener('input', () => {
      this.activeIdx = 0;
      this._render();
    });

    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        this.close();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (this.filtered.length > 0) {
          this.activeIdx = (this.activeIdx + 1) % this.filtered.length;
          this._renderList();
          this._scrollActive();
        }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (this.filtered.length > 0) {
          this.activeIdx = (this.activeIdx - 1 + this.filtered.length) % this.filtered.length;
          this._renderList();
          this._scrollActive();
        }
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const item = this.filtered[this.activeIdx];
        if (item) this._exec(item);
      }
    });
  }

  open() {
    this.isOpen = true;
    this.backdrop.hidden = false;
    this.input.value = '';
    this.input.placeholder = t('cmdPlaceholder');
    this.activeIdx = 0;
    this._render();
    requestAnimationFrame(() => this.input.focus());
  }

  close() {
    this.isOpen = false;
    this.backdrop.hidden = true;
  }

  toggle() {
    if (this.isOpen) this.close();
    else this.open();
  }

  _exec(item) {
    this.close();
    if (typeof item.run === 'function') item.run();
  }

  _scrollActive() {
    const el = this.list.querySelector('.cmd-item.active');
    if (el) el.scrollIntoView({ block: 'nearest' });
  }

  _render() {
    const q = this.input.value;
    const all = this.getItems() || [];
    const scored = [];
    for (const item of all) {
      const hay = `${item.group || ''} ${item.title || ''} ${item.keywords || ''}`;
      const score = fuzzyScore(q, hay);
      if (score > 0) scored.push({ item, score });
    }
    if (q.trim()) {
      scored.sort((a, b) => b.score - a.score);
    }
    this.filtered = scored.map((s) => s.item);
    if (this.activeIdx >= this.filtered.length) this.activeIdx = 0;
    this._renderList();
  }

  _renderList() {
    if (this.filtered.length === 0) {
      this.list.innerHTML = `<div class="cmd-empty">${escapeHtml(t('cmdEmpty'))}</div>`;
      return;
    }
    let html = '';
    let lastGroup = null;
    const showGroups = !this.input.value.trim();
    this.filtered.forEach((item, idx) => {
      if (showGroups && item.group && item.group !== lastGroup) {
        lastGroup = item.group;
        html += `<div class="cmd-group-label">${escapeHtml(item.group)}</div>`;
      }
      const active = idx === this.activeIdx ? 'active' : '';
      html += `
        <button type="button" class="cmd-item ${active}" role="option" aria-selected="${idx === this.activeIdx}" data-cmd-idx="${idx}">
          <span class="cmd-item-main">
            <span class="cmd-item-title">${escapeHtml(item.title)}</span>
            ${!showGroups && item.group ? `<span class="cmd-item-sub">${escapeHtml(item.group)}</span>` : ''}
          </span>
          ${item.hint ? `<span class="cmd-item-hint mono">${escapeHtml(item.hint)}</span>` : ''}
        </button>
      `;
    });
    this.list.innerHTML = html;
    this.list.querySelectorAll('[data-cmd-idx]').forEach((btn) => {
      btn.addEventListener('mouseenter', () => {
        this.activeIdx = Number(btn.dataset.cmdIdx);
        this.list.querySelectorAll('.cmd-item').forEach((el, i) => {
          el.classList.toggle('active', i === this.activeIdx);
          el.setAttribute('aria-selected', String(i === this.activeIdx));
        });
      });
      btn.addEventListener('click', () => {
        const item = this.filtered[Number(btn.dataset.cmdIdx)];
        if (item) this._exec(item);
      });
    });
  }
}
