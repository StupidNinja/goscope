import { isEn, escapeExplanation } from './i18n.js';

// Synchronized Go code editor with syntax highlighting, line numbers,
// Escape Analysis gutter badges, compile error markers, and active-line highlights.

const KEYWORDS = new Set([
  'break', 'case', 'chan', 'const', 'continue', 'default', 'defer', 'else',
  'fallthrough', 'for', 'func', 'go', 'goto', 'if', 'import', 'interface',
  'map', 'package', 'range', 'return', 'select', 'struct', 'switch', 'type', 'var',
]);

const TYPES = new Set([
  'bool', 'byte', 'complex64', 'complex128', 'error', 'float32', 'float64',
  'int', 'int8', 'int16', 'int32', 'int64', 'rune', 'string', 'any',
  'uint', 'uint8', 'uint16', 'uint32', 'uint64', 'uintptr',
]);

const BUILTINS = new Set([
  'append', 'cap', 'clear', 'close', 'complex', 'copy', 'delete', 'imag',
  'len', 'make', 'max', 'min', 'new', 'panic', 'print', 'println', 'real', 'recover',
  'true', 'false', 'nil', 'iota',
]);

function escapeHtml(s) {
  return s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function highlightGo(code) {
  let out = '';
  let i = 0;
  const n = code.length;

  while (i < n) {
    const ch = code[i];
    const next = code[i + 1];

    // Line comment
    if (ch === '/' && next === '/') {
      const start = i;
      while (i < n && code[i] !== '\n') i++;
      out += `<span class="tok-cmt">${escapeHtml(code.slice(start, i))}</span>`;
      continue;
    }

    // Block comment
    if (ch === '/' && next === '*') {
      const start = i;
      i += 2;
      while (i < n && !(code[i] === '*' && code[i + 1] === '/')) i++;
      i = Math.min(n, i + 2);
      out += `<span class="tok-cmt">${escapeHtml(code.slice(start, i))}</span>`;
      continue;
    }

    // Raw string literal
    if (ch === '`') {
      const start = i;
      i++;
      while (i < n && code[i] !== '`') i++;
      i = Math.min(n, i + 1);
      out += `<span class="tok-str">${escapeHtml(code.slice(start, i))}</span>`;
      continue;
    }

    // Quoted string or rune literal
    if (ch === '"' || ch === "'") {
      const quote = ch;
      const start = i;
      i++;
      while (i < n) {
        if (code[i] === '\\') {
          i += 2;
          continue;
        }
        if (code[i] === quote) {
          i++;
          break;
        }
        if (code[i] === '\n') break;
        i++;
      }
      out += `<span class="tok-str">${escapeHtml(code.slice(start, i))}</span>`;
      continue;
    }

    // Number literal
    if (/[0-9]/.test(ch)) {
      const start = i;
      i++;
      while (i < n && /[0-9a-fA-FxXoObB._]/.test(code[i])) i++;
      out += `<span class="tok-num">${escapeHtml(code.slice(start, i))}</span>`;
      continue;
    }

    // Identifier / keyword
    if (/[a-zA-Z_]/.test(ch)) {
      const start = i;
      i++;
      while (i < n && /[a-zA-Z0-9_]/.test(code[i])) i++;
      const word = code.slice(start, i);
      if (KEYWORDS.has(word)) {
        out += `<span class="tok-kw">${word}</span>`;
      } else if (TYPES.has(word)) {
        out += `<span class="tok-type">${word}</span>`;
      } else if (BUILTINS.has(word)) {
        out += `<span class="tok-builtin">${word}</span>`;
      } else {
        out += word;
      }
      continue;
    }

    out += escapeHtml(ch);
    i++;
  }

  if (code.endsWith('\n')) {
    out += ' ';
  }
  return out;
}

export class GoEditor {
  constructor({ textarea, pre, gutter, highlights, onRun, onChange, showTooltip, hideTooltip }) {
    this.textarea = textarea;
    this.pre = pre;
    this.gutter = gutter;
    this.highlights = highlights;
    this.onRun = onRun;
    this.onChange = onChange;
    this.showTooltip = showTooltip;
    this.hideTooltip = hideTooltip;

    this.escapeNotesByLine = new Map();
    this.errorsByLine = new Map();
    this.activeLines = new Set();

    this._bindEvents();
    this.render();
  }

  _bindEvents() {
    this.textarea.addEventListener('input', () => {
      this.render();
      if (this.onChange) this.onChange(this.textarea.value);
    });

    this.textarea.addEventListener('scroll', () => {
      this.syncScroll();
    });

    this.textarea.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        if (this.onRun) this.onRun();
        return;
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        const start = this.textarea.selectionStart;
        const end = this.textarea.selectionEnd;
        const val = this.textarea.value;
        this.textarea.value = val.slice(0, start) + '\t' + val.slice(end);
        this.textarea.selectionStart = this.textarea.selectionEnd = start + 1;
        this.render();
        if (this.onChange) this.onChange(this.textarea.value);
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
        const start = this.textarea.selectionStart;
        const val = this.textarea.value;
        const lineStart = val.lastIndexOf('\n', start - 1) + 1;
        const currentLine = val.slice(lineStart, start);
        const indentMatch = currentLine.match(/^[\t ]*/);
        let indent = indentMatch ? indentMatch[0] : '';
        if (currentLine.trimEnd().endsWith('{')) {
          indent += '\t';
        }
        if (indent.length > 0) {
          e.preventDefault();
          const end = this.textarea.selectionEnd;
          const insert = '\n' + indent;
          this.textarea.value = val.slice(0, start) + insert + val.slice(end);
          this.textarea.selectionStart = this.textarea.selectionEnd = start + insert.length;
          this.render();
          if (this.onChange) this.onChange(this.textarea.value);
        }
      }
    });

    this.gutter.addEventListener('mousemove', (e) => {
      const dot = e.target.closest('[data-line-info]');
      if (!dot) {
        this.hideTooltip();
        return;
      }
      const line = Number(dot.dataset.lineInfo);
      const html = this._buildLineTooltip(line);
      if (html) {
        this.showTooltip(e.clientX, e.clientY, html);
      }
    });

    this.gutter.addEventListener('mouseleave', () => {
      this.hideTooltip();
    });
  }

  _buildLineTooltip(line) {
    const en = isEn();
    const parts = [];
    const errs = this.errorsByLine.get(line) || [];
    for (const err of errs) {
      parts.push(`<div class="tooltip-title">${en ? `Error (line ${line})` : `Ошибка (стр. ${line})`}</div><div>${escapeHtml(err.message)}</div>`);
    }
    const races = this.racesByLine?.get(line) || [];
    for (const r of races) {
      parts.push(`<div class="tooltip-title" style="color:#FCA5A5">DATA RACE (${en ? 'line' : 'стр.'} ${line})</div><div>${escapeHtml(r.summary)}</div>`);
    }
    const notes = this.escapeNotesByLine.get(line) || [];
    if (notes.length > 0) {
      parts.push(`<div class="tooltip-title">${en ? `Compiler Analysis (line ${line})` : `Анализ компилятора (стр. ${line})`}</div>`);
      for (const n of notes.slice(0, 5)) {
        const tag = n.kind === 'heap' ? 'HEAP' : n.kind === 'stack' ? 'STACK' : 'INLINE';
        parts.push(`<div style="margin-top:3px"><b>[${tag}]</b> ${escapeHtml(n.raw)}<br/><span style="opacity:0.8">${escapeHtml(escapeExplanation(n))}</span></div>`);
      }
      if (notes.length > 5) {
        parts.push(`<div style="margin-top:3px;opacity:0.75">${en ? `… +${notes.length - 5} more` : `… ещё ${notes.length - 5}`}</div>`);
      }
    }
    return parts.join('');
  }

  setValue(code) {
    this.textarea.value = code || '';
    this.render();
    this.syncScroll();
  }

  getValue() {
    return this.textarea.value;
  }

  setDiagnostics(escapeNotes = [], compileErrors = [], raceFindings = []) {
    this.escapeNotesByLine.clear();
    for (const n of escapeNotes) {
      if (!this.escapeNotesByLine.has(n.line)) this.escapeNotesByLine.set(n.line, []);
      this.escapeNotesByLine.get(n.line).push(n);
    }
    this.errorsByLine.clear();
    for (const e of compileErrors) {
      if (!this.errorsByLine.has(e.line)) this.errorsByLine.set(e.line, []);
      this.errorsByLine.get(e.line).push(e);
    }
    if (!this.racesByLine) this.racesByLine = new Map();
    this.racesByLine.clear();
    for (const rf of raceFindings) {
      for (const ln of rf.lines || []) {
        if (!this.racesByLine.has(ln)) this.racesByLine.set(ln, []);
        this.racesByLine.get(ln).push(rf);
      }
    }
    this.renderGutterAndHighlights();
  }

  setActiveLines(lines = []) {
    const next = new Set(lines.filter((l) => l > 0));
    let changed = next.size !== this.activeLines.size;
    if (!changed) {
      for (const l of next) {
        if (!this.activeLines.has(l)) {
          changed = true;
          break;
        }
      }
    }
    if (!changed) return;
    this.activeLines = next;
    this.renderGutterAndHighlights();
  }

  jumpToLine(line) {
    if (!line || line < 1) return;
    const lines = this.textarea.value.split('\n');
    const clamped = Math.min(line, lines.length);
    const lineHeight = 21;
    const targetTop = Math.max(0, (clamped - 4) * lineHeight);
    this.textarea.scrollTop = targetTop;
    this.syncScroll();
    this.setActiveLines([clamped]);
  }

  syncScroll() {
    const top = this.textarea.scrollTop;
    const left = this.textarea.scrollLeft;
    this.pre.scrollTop = top;
    this.pre.scrollLeft = left;
    this.gutter.scrollTop = top;
    this.highlights.scrollTop = top;
  }

  render() {
    this.pre.innerHTML = highlightGo(this.textarea.value);
    this.renderGutterAndHighlights();
  }

  renderGutterAndHighlights() {
    const lineCount = Math.max(1, this.textarea.value.split('\n').length);
    const gutterParts = [];
    const hlParts = [];
    const racesMap = this.racesByLine || new Map();

    for (let ln = 1; ln <= lineCount; ln++) {
      const isErr = this.errorsByLine.has(ln);
      const isRace = racesMap.has(ln);
      const isActive = this.activeLines.has(ln);
      const notes = this.escapeNotesByLine.get(ln) || [];

      let cls = 'gutter-row';
      if (isErr) cls += ' is-error-line';
      else if (isRace) cls += ' is-race-line';
      else if (isActive) cls += ' is-active-line';

      let badges = '';
      if (isErr) {
        badges += `<span class="esc-dot error" data-line-info="${ln}"></span>`;
      } else if (isRace) {
        badges += `<span class="esc-dot race" data-line-info="${ln}"></span>`;
      } else {
        const hasHeap = notes.some((n) => n.kind === 'heap');
        const hasStack = notes.some((n) => n.kind === 'stack');
        const hasInline = notes.some((n) => n.kind === 'inline');
        if (hasHeap) badges += `<span class="esc-dot heap" data-line-info="${ln}"></span>`;
        else if (hasStack) badges += `<span class="esc-dot stack" data-line-info="${ln}"></span>`;
        else if (hasInline) badges += `<span class="esc-dot inline" data-line-info="${ln}"></span>`;
      }

      gutterParts.push(
        `<div class="${cls}"><span class="gutter-badges">${badges}</span><span>${ln}</span></div>`
      );

      if (isErr) {
        hlParts.push(`<div class="hl-line error" style="top:${12 + (ln - 1) * 21}px"></div>`);
      } else if (isRace) {
        hlParts.push(`<div class="hl-line race" style="top:${12 + (ln - 1) * 21}px"></div>`);
      } else if (isActive) {
        hlParts.push(`<div class="hl-line active" style="top:${12 + (ln - 1) * 21}px"></div>`);
      }
    }

    this.gutter.innerHTML = gutterParts.join('');
    this.highlights.innerHTML = hlParts.join('');
  }
}
