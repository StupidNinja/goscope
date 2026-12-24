// ASM Lens: synchronized Go disassembly drawer (`go tool objdump -s ^main\.`)
// mapped to `main.go` lines with runtime call badges and cursor highlighting.

import { isEn } from './i18n.js';

function escapeHtml(s) {
  return String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function badgeMeta(kind, en) {
  switch (kind) {
    case 'alloc':
      return {
        label: 'HEAP ALLOC',
        cls: 'heap',
        tip: en ? 'Heap memory allocation / boxing call tracked by GC' : 'Выделение памяти в куче / boxing (отслеживается GC)',
      };
    case 'goroutine':
      return {
        label: 'GO SPAWN',
        cls: 'stack',
        tip: en ? 'Schedules a new goroutine (go statement)' : 'Запуск новой горутины (оператор go)',
      };
    case 'stack':
      return {
        label: 'STACK GROW',
        cls: 'inline',
        tip: en ? 'Grows goroutine stack if frame exceeds limit' : 'Динамическое расширение стека горутины',
      };
    case 'barrier':
      return {
        label: 'GC BARRIER',
        cls: 'heap',
        tip: en ? 'Write barrier notifying concurrent tri-color GC mark' : 'Барьер записи для конкурентной трёхцветной разметки GC',
      };
    case 'race':
      return {
        label: 'RACE',
        cls: 'error',
        tip: en ? 'Inserted by -race detector to check concurrent accesses' : 'Инструментация детектора гонок (-race)',
      };
    default:
      return null;
  }
}

export class AsmView {
  constructor({ root, badgeEl, onJumpLine }) {
    this.root = root;
    this.badgeEl = badgeEl;
    this.onJumpLine = onJumpLine;

    this.funcs = [];
    this.selectedFunc = 'all';
    this.followCursor = true;
    this.callsOnly = false;
    this.activeLine = 0;
  }

  setData(asmFuncs) {
    this.funcs = Array.isArray(asmFuncs) ? asmFuncs : [];
    const totalInsts = this.funcs.reduce((acc, f) => acc + (f.insts?.length || 0), 0);
    if (this.badgeEl) {
      this.badgeEl.textContent = String(totalInsts);
      this.badgeEl.hidden = totalInsts === 0;
    }
    if (this.selectedFunc !== 'all' && !this.funcs.some((f) => f.name === this.selectedFunc)) {
      this.selectedFunc = 'all';
    }
    this.render();
  }

  setActiveLine(line, scrollIntoView = false) {
    this.activeLine = Number(line || 0);
    this.root.querySelectorAll('.asm-row.is-active').forEach((el) => el.classList.remove('is-active'));
    if (!this.activeLine) return;
    const matches = this.root.querySelectorAll(`.asm-row[data-asm-line="${this.activeLine}"]`);
    matches.forEach((el) => el.classList.add('is-active'));
    if (scrollIntoView && this.followCursor && matches.length > 0) {
      matches[0].scrollIntoView({ block: 'nearest' });
    }
  }

  refreshLocale() {
    this.render();
  }

  render() {
    const en = isEn();
    if (!this.funcs || this.funcs.length === 0) {
      this.root.innerHTML = `<div class="console-empty">${en ? 'Run code to inspect compiled Go assembly (objdump) mapped to main.go lines.' : 'Запустите программу, чтобы увидеть скомпилированный Go-ассемблер (objdump) со связкой со строками main.go.'}</div>`;
      return;
    }

    const visibleFuncs = this.selectedFunc === 'all'
      ? this.funcs
      : this.funcs.filter((f) => f.name === this.selectedFunc);

    const blocksHtml = visibleFuncs.map((fn) => {
      const insts = (fn.insts || []).filter((ins) => !this.callsOnly || Boolean(ins.kind));
      if (insts.length === 0) return '';
      return `
        <div class="asm-func-block">
          <div class="asm-func-head mono">TEXT ${escapeHtml(fn.name)}(SB) <span style="opacity:0.65;font-weight:400;">(${insts.length})</span></div>
          <div class="asm-inst-list">
            ${insts.map((ins) => {
              const isMain = ins.file === 'main.go' && ins.line > 0;
              const active = isMain && ins.line === this.activeLine ? 'is-active' : '';
              const badge = badgeMeta(ins.kind, en);
              return `
                <div class="asm-row ${active} ${ins.kind ? 'kind-' + ins.kind : ''}" ${isMain ? `data-asm-line="${ins.line}"` : ''}>
                  <span class="asm-loc mono">${isMain ? `:${ins.line}` : ''}</span>
                  <span class="asm-addr mono">${escapeHtml(ins.addr)}</span>
                  <span class="asm-text mono">${escapeHtml(ins.text)}</span>
                  ${badge ? `<span class="esc-tag ${badge.cls} asm-badge" title="${escapeHtml(badge.tip)}">${badge.label}</span>` : ''}
                </div>
              `;
            }).join('')}
          </div>
        </div>
      `;
    }).join('');

    this.root.innerHTML = `
      <div class="asm-toolbar">
        <select id="asm-func-select" class="select-control select-sm" style="max-width:210px;">
          <option value="all">${en ? `All functions (${this.funcs.length})` : `Все функции (${this.funcs.length})`}</option>
          ${this.funcs.map((f) => `<option value="${escapeHtml(f.name)}" ${this.selectedFunc === f.name ? 'selected' : ''}>${escapeHtml(f.name)}</option>`).join('')}
        </select>
        <label class="check-label" style="font-size:11px;">
          <input type="checkbox" id="asm-follow-chk" ${this.followCursor ? 'checked' : ''} />
          ${en ? 'Follow cursor' : 'Следить за курсором'}
        </label>
        <label class="check-label" style="font-size:11px;">
          <input type="checkbox" id="asm-calls-chk" ${this.callsOnly ? 'checked' : ''} />
          ${en ? 'Calls / allocs only' : 'Только CALL / alloc'}
        </label>
      </div>
      <div class="asm-scroll">
        ${blocksHtml || `<div class="console-empty">${en ? 'No instructions match the current filter.' : 'Нет инструкций по текущему фильтру.'}</div>`}
      </div>
    `;

    this.root.querySelector('#asm-func-select')?.addEventListener('change', (e) => {
      this.selectedFunc = e.target.value;
      this.render();
    });
    this.root.querySelector('#asm-follow-chk')?.addEventListener('change', (e) => {
      this.followCursor = e.target.checked;
    });
    this.root.querySelector('#asm-calls-chk')?.addEventListener('change', (e) => {
      this.callsOnly = e.target.checked;
      this.render();
    });
    this.root.querySelectorAll('.asm-row[data-asm-line]').forEach((row) => {
      row.addEventListener('click', () => {
        const ln = Number(row.dataset.asmLine || 0);
        if (ln > 0 && this.onJumpLine) this.onJumpLine(ln);
      });
    });
  }
}
