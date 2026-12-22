import { isEn, escapeExplanation } from './i18n.js';

// Synchronized Go code editor with syntax highlighting, line numbers,
// Escape Analysis / Race inline Lens badges, Word Wrap with mirror-height sync,
// dynamic font zoom, Ctrl+/ comment toggle, auto-closing pairs, and cursor callbacks.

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

const OPEN_PAIRS = {
  '(': ')',
  '{': '}',
  '[': ']',
  '"': '"',
  '`': '`',
};
const CLOSE_CHARS = new Set([')', '}', ']', '"', '`']);

function escapeHtml(s) {
  return String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function visualColCount(line, tabSize = 4) {
  let col = 0;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '\t') {
      col += tabSize - (col % tabSize);
    } else {
      col += 1;
    }
  }
  return col;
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
  constructor({ textarea, pre, gutter, highlights, onRun, onChange, onCursorLine, showTooltip, hideTooltip }) {
    this.textarea = textarea;
    this.pre = pre;
    this.gutter = gutter;
    this.highlights = highlights;
    this.shell = textarea.closest('.editor-shell');
    this.onRun = onRun;
    this.onChange = onChange;
    this.onCursorLine = onCursorLine;
    this.showTooltip = showTooltip;
    this.hideTooltip = hideTooltip;

    this.escapeNotesByLine = new Map();
    this.errorsByLine = new Map();
    this.racesByLine = new Map();
    this.activeLines = new Set();

    const savedFont = Number(localStorage.getItem('goscope-editor-font'));
    this.fontSize = Number.isFinite(savedFont) && savedFont >= 11 && savedFont <= 16 ? savedFont : 12.5;
    this.lineHeight = Math.round(this.fontSize * 1.68);
    this.showLens = localStorage.getItem('goscope-editor-lens') !== '0';
    this.wordWrap = localStorage.getItem('goscope-editor-wrap') === '1';
    this.lastCursorLine = 0;

    // Hidden wrap-height mirror placed inside the code area for wrapped line alignment.
    this.wrapMirror = document.createElement('div');
    this.wrapMirror.className = 'editor-wrap-mirror';
    this.wrapMirror.setAttribute('aria-hidden', 'true');
    if (this.pre.parentElement) {
      this.pre.parentElement.insertBefore(this.wrapMirror, this.highlights);
    }

    this._applyFontVars();
    if (this.shell) {
      this.shell.classList.toggle('is-wrapped', this.wordWrap);
    }
    this._bindEvents();
    this.render();
  }

  _applyFontVars() {
    this.lineHeight = Math.round(this.fontSize * 1.68);
    if (this.shell) {
      this.shell.style.setProperty('--editor-font-size', `${this.fontSize}px`);
      this.shell.style.setProperty('--editor-line-h', `${this.lineHeight}px`);
    }
  }

  setFontSize(size) {
    this.fontSize = Math.max(11, Math.min(16, Math.round(size * 2) / 2));
    localStorage.setItem('goscope-editor-font', String(this.fontSize));
    this._applyFontVars();
    this.renderGutterAndHighlights();
    this.syncScroll();
  }

  setShowLens(v) {
    this.showLens = Boolean(v);
    localStorage.setItem('goscope-editor-lens', this.showLens ? '1' : '0');
    this.renderGutterAndHighlights();
  }

  setWordWrap(v) {
    this.wordWrap = Boolean(v);
    localStorage.setItem('goscope-editor-wrap', this.wordWrap ? '1' : '0');
    if (this.shell) {
      this.shell.classList.toggle('is-wrapped', this.wordWrap);
    }
    this.renderGutterAndHighlights();
    this.syncScroll();
  }

  _emitCursorLine() {
    if (!this.onCursorLine) return;
    const pos = this.textarea.selectionStart || 0;
    const line = this.textarea.value.slice(0, pos).split('\n').length;
    if (line !== this.lastCursorLine) {
      this.lastCursorLine = line;
      this.onCursorLine(line);
    }
  }

  _toggleLineComment() {
    const val = this.textarea.value;
    const start = this.textarea.selectionStart;
    const end = this.textarea.selectionEnd;

    const lineStart = val.lastIndexOf('\n', start - 1) + 1;
    let lineEnd = val.indexOf('\n', end);
    if (lineEnd < 0) lineEnd = val.length;
    // Avoid extending into the next line when selection ends right at column 0.
    if (end > start && val[end - 1] === '\n') {
      lineEnd = end - 1;
    }

    const block = val.slice(lineStart, lineEnd);
    const lines = block.split('\n');
    const nonEmpty = lines.filter((l) => l.trim().length > 0);
    const allCommented = nonEmpty.length > 0 && nonEmpty.every((l) => /^\s*\/\//.test(l));

    const updated = lines.map((l) => {
      if (l.trim().length === 0) return l;
      if (allCommented) {
        return l.replace(/^(\s*)\/\/ ?/, '$1');
      }
      const m = l.match(/^(\s*)(.*)$/);
      return `${m[1]}// ${m[2]}`;
    });
    const nextBlock = updated.join('\n');
    this.textarea.value = val.slice(0, lineStart) + nextBlock + val.slice(lineEnd);
    this.textarea.selectionStart = lineStart;
    this.textarea.selectionEnd = lineStart + nextBlock.length;
    this.render();
    if (this.onChange) this.onChange(this.textarea.value);
  }

  _bindEvents() {
    this.textarea.addEventListener('input', () => {
      this.render();
      if (this.onChange) this.onChange(this.textarea.value);
      this._emitCursorLine();
    });

    this.textarea.addEventListener('scroll', () => {
      this.syncScroll();
    });

    this.textarea.addEventListener('click', () => this._emitCursorLine());
    this.textarea.addEventListener('keyup', () => this._emitCursorLine());
    this.textarea.addEventListener('select', () => this._emitCursorLine());

    this.textarea.addEventListener('keydown', (e) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key === 'Enter') {
        e.preventDefault();
        if (this.onRun) this.onRun();
        return;
      }
      if (mod && e.key === '/') {
        e.preventDefault();
        this._toggleLineComment();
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
      // Auto-closing pairs & wrap selection
      if (!mod && !e.altKey) {
        const start = this.textarea.selectionStart;
        const end = this.textarea.selectionEnd;
        const val = this.textarea.value;
        const nextCh = val[end];

        if (OPEN_PAIRS[e.key] && !(e.key === '"' && nextCh === '"') && !(e.key === '`' && nextCh === '`')) {
          const closeCh = OPEN_PAIRS[e.key];
          if (end > start) {
            e.preventDefault();
            const sel = val.slice(start, end);
            this.textarea.value = val.slice(0, start) + e.key + sel + closeCh + val.slice(end);
            this.textarea.selectionStart = start + 1;
            this.textarea.selectionEnd = end + 1;
            this.render();
            if (this.onChange) this.onChange(this.textarea.value);
            return;
          }
          if (!nextCh || /[\s)\]}.,;:]/.test(nextCh)) {
            e.preventDefault();
            this.textarea.value = val.slice(0, start) + e.key + closeCh + val.slice(end);
            this.textarea.selectionStart = this.textarea.selectionEnd = start + 1;
            this.render();
            if (this.onChange) this.onChange(this.textarea.value);
            return;
          }
        }
        if (CLOSE_CHARS.has(e.key) && start === end && nextCh === e.key) {
          e.preventDefault();
          this.textarea.selectionStart = this.textarea.selectionEnd = start + 1;
          return;
        }
      }
      if (e.key === 'Enter' && !e.shiftKey && !mod) {
        const start = this.textarea.selectionStart;
        const end = this.textarea.selectionEnd;
        const val = this.textarea.value;
        const lineStart = val.lastIndexOf('\n', start - 1) + 1;
        const currentLine = val.slice(lineStart, start);
        const indentMatch = currentLine.match(/^[\t ]*/);
        const baseIndent = indentMatch ? indentMatch[0] : '';
        const nextCh = val[end];

        if (currentLine.trimEnd().endsWith('{') && nextCh === '}') {
          e.preventDefault();
          const insert = `\n${baseIndent}\t\n${baseIndent}`;
          this.textarea.value = val.slice(0, start) + insert + val.slice(end);
          this.textarea.selectionStart = this.textarea.selectionEnd = start + baseIndent.length + 2;
          this.render();
          if (this.onChange) this.onChange(this.textarea.value);
          return;
        }
        let indent = baseIndent;
        if (currentLine.trimEnd().endsWith('{')) {
          indent += '\t';
        }
        if (indent.length > 0) {
          e.preventDefault();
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

    window.addEventListener('resize', () => {
      if (this.wordWrap) this.renderGutterAndHighlights();
    });
  }

  _buildLineTooltip(line) {
    const en = isEn();
    const parts = [];
    const errs = this.errorsByLine.get(line) || [];
    for (const err of errs) {
      parts.push(`<div class="tooltip-title">${en ? `Error (line ${line})` : `Ошибка (стр. ${line})`}</div><div>${escapeHtml(err.message)}</div>`);
    }
    const races = this.racesByLine.get(line) || [];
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
    let topOffset = (clamped - 1) * this.lineHeight;
    if (this.wordWrap && this.wrapMirror.children.length >= clamped) {
      topOffset = 0;
      for (let i = 0; i < clamped - 1; i++) {
        topOffset += this.wrapMirror.children[i].offsetHeight || this.lineHeight;
      }
    }
    const targetTop = Math.max(0, topOffset - 3 * this.lineHeight);
    this.textarea.scrollTop = targetTop;
    this.syncScroll();
    this.setActiveLines([clamped]);
    if (this.onCursorLine) {
      this.lastCursorLine = clamped;
      this.onCursorLine(clamped);
    }
  }

  syncScroll() {
    const top = this.textarea.scrollTop;
    const left = this.textarea.scrollLeft;
    this.pre.scrollTop = top;
    this.pre.scrollLeft = left;
    this.gutter.scrollTop = top;
    this.highlights.scrollTop = top;
    this.highlights.scrollLeft = left;
  }

  render() {
    this.pre.innerHTML = highlightGo(this.textarea.value);
    this.renderGutterAndHighlights();
  }

  _measureWrappedHeights(lines) {
    if (!this.wordWrap || !this.wrapMirror) {
      return lines.map(() => this.lineHeight);
    }
    // Match exact inner text width of textarea (clientWidth excludes scrollbar).
    const cw = this.textarea.clientWidth;
    if (cw > 0) {
      this.wrapMirror.style.width = `${cw}px`;
    }
    this.wrapMirror.innerHTML = lines
      .map((l) => `<div class="wrap-m-line">${l.length === 0 ? ' ' : escapeHtml(l)}</div>`)
      .join('');
    const heights = [];
    for (let i = 0; i < lines.length; i++) {
      const el = this.wrapMirror.children[i];
      heights.push(Math.max(this.lineHeight, el ? el.offsetHeight : this.lineHeight));
    }
    return heights;
  }

  renderGutterAndHighlights() {
    const rawLines = this.textarea.value.split('\n');
    const lineCount = Math.max(1, rawLines.length);
    const heights = this._measureWrappedHeights(rawLines);
    const gutterParts = [];
    const hlParts = [];
    const en = isEn();
    const canShowLens = this.showLens && !this.wordWrap;

    let y = 12;
    let maxColPx = 0;
    for (let ln = 1; ln <= lineCount; ln++) {
      const lineText = rawLines[ln - 1] || '';
      const rowH = heights[ln - 1] || this.lineHeight;
      const isErr = this.errorsByLine.has(ln);
      const isRace = this.racesByLine.has(ln);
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
        `<div class="${cls}" style="height:${rowH}px"><span class="gutter-badges">${badges}</span><span>${ln}</span></div>`
      );

      if (isErr) {
        hlParts.push(`<div class="hl-line error" style="top:${y}px;height:${rowH}px"></div>`);
      } else if (isRace) {
        hlParts.push(`<div class="hl-line race" style="top:${y}px;height:${rowH}px"></div>`);
      } else if (isActive) {
        hlParts.push(`<div class="hl-line active" style="top:${y}px;height:${rowH}px"></div>`);
      }

      if (canShowLens) {
        let lensKind = '';
        let lensText = '';
        if (isErr) {
          const msg = this.errorsByLine.get(ln)[0]?.message || 'error';
          lensKind = 'error';
          lensText = `✕ ${msg.length > 36 ? msg.slice(0, 36) + '…' : msg}`;
        } else if (isRace) {
          lensKind = 'race';
          lensText = '⚡ DATA RACE';
        } else if (notes.some((n) => n.kind === 'heap')) {
          lensKind = 'heap';
          lensText = en ? '↗ heap' : '↗ куча';
        } else if (notes.some((n) => n.kind === 'stack')) {
          lensKind = 'stack';
          lensText = en ? '● stack' : '● стек';
        } else if (notes.some((n) => n.kind === 'inline')) {
          lensKind = 'inline';
          lensText = '⚡ inline';
        }
        if (lensText) {
          const cols = visualColCount(lineText, 4);
          maxColPx = Math.max(maxColPx, cols + lensText.length + 6);
          hlParts.push(
            `<span class="inline-lens-wrap" style="top:${y}px;left:calc(14px + ${cols + 2}ch)"><span class="inline-lens ${lensKind}">${escapeHtml(lensText)}</span></span>`
          );
        }
      }

      y += rowH;
    }

    // Inner spacer guarantees highlight scroll dimensions match textarea so inline badges scroll horizontally without shifting textarea layout.
    const spacerW = canShowLens && maxColPx > 0 ? `calc(14px + ${maxColPx}ch)` : '100%';
    this.gutter.innerHTML = gutterParts.join('');
    this.highlights.innerHTML = `<div class="hl-canvas" style="width:${spacerW};height:${y + 24}px">${hlParts.join('')}</div>`;
  }
}
