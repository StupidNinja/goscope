import { GoEditor } from './editor.js';
import { renderGMPStage, getActiveLinesAt, formatMs } from './gmp_stage.js';
import { TimelineView } from './timeline.js';
import { renderGCView, drawHeapChart } from './gc_view.js';
import { InspectorView } from './inspector.js';
import { renderCompareView } from './compare_view.js';
import { GoroutineGraphView } from './graph_view.js';
import { getLang, setLang, isEn, t, presetTitle, presetDesc, escapeExplanation } from './i18n.js';
import { ChallengesView, CHALLENGES } from './challenges_view.js';
import { CommandPalette } from './command_palette.js';
import { GoroutineFocusDrawer } from './goroutine_focus.js';
import { HelpModal } from './help_modal.js';
import { FlamegraphView } from './flamegraph_view.js';
import { AsmView } from './asm_view.js';

const DRAFT_STORAGE_KEY = 'goscope-custom-draft';

const VIEW_ORDER = [
  { id: 'gmp', labelKey: 'viewGMP' },
  { id: 'timeline', labelKey: 'viewTimeline' },
  { id: 'flamegraph', labelKey: 'viewFlame' },
  { id: 'gc', labelKey: 'viewGC' },
  { id: 'inspector', labelKey: 'viewInspector' },
  { id: 'graph', labelKey: 'viewGraph' },
  { id: 'compare', labelKey: 'viewCompare' },
  { id: 'challenges', labelKey: 'viewChallenges' },
];

const state = {
  presets: [],
  currentPresetId: 'worker-pool',
  baseCode: '',
  focusedGoId: null,
  goMaxProcs: 2,
  goGC: 100,
  race: false,
  running: false,
  lastResponse: null,
  baselineSnap: null,
  activeView: 'gmp',
  splitEnabled: false,
  secondaryView: 'timeline',
  zenMode: null, // null | 'right' | 'left'
  activeDrawerTab: 'output',

  // Playback state
  tNs: 0,
  durationNs: 0,
  playing: false,
  speed: 0.25,
  rafId: null,
  lastFrameTs: 0,
};

const els = {
  presetSelect: document.getElementById('preset-select'),
  presetDesc: document.getElementById('preset-description'),
  runtimePillBtn: document.getElementById('runtime-pill-btn'),
  runtimePillText: document.getElementById('runtime-pill-text'),
  runtimePopover: document.getElementById('runtime-popover'),
  gmpGroup: document.getElementById('gomaxprocs-group'),
  gogcGroup: document.getElementById('gogc-group'),
  raceBtn: document.getElementById('race-toggle-btn'),
  cmdPaletteBtn: document.getElementById('cmd-palette-btn'),
  moreActionsBtn: document.getElementById('more-actions-btn'),
  moreActionsPopover: document.getElementById('more-actions-popover'),
  helpBtn: document.getElementById('help-btn'),
  langBtn: document.getElementById('lang-toggle-btn'),
  langBadge: document.getElementById('lang-toggle-badge'),
  themeBtn: document.getElementById('theme-toggle-btn'),
  themeBadge: document.getElementById('theme-toggle-badge'),
  fmtBtn: document.getElementById('fmt-btn'),
  runBtn: document.getElementById('run-btn'),
  runSpinner: document.getElementById('run-btn-spinner'),
  runLabel: document.getElementById('run-btn-label'),

  restoreDraftBtn: document.getElementById('restore-draft-btn'),
  editorLensBtn: document.getElementById('editor-lens-btn'),
  editorWrapBtn: document.getElementById('editor-wrap-btn'),
  editorFontDec: document.getElementById('editor-font-dec'),
  editorFontInc: document.getElementById('editor-font-inc'),
  gFocusDrawer: document.getElementById('g-focus-drawer'),

  moreViewsBtn: document.getElementById('more-views-btn'),
  moreViewsLabel: document.getElementById('more-views-label'),
  moreViewsPopover: document.getElementById('more-views-popover'),
  splitViewBtn: document.getElementById('split-view-btn'),
  splitViewSelect: document.getElementById('split-view-select'),
  zenRightBtn: document.getElementById('zen-right-btn'),
  zenLeftBtn: document.getElementById('zen-left-btn'),
  viewContainer: document.getElementById('view-container'),

  stdoutContainer: document.getElementById('stdout-container'),
  escapeList: document.getElementById('escape-list'),
  raceList: document.getElementById('race-list'),
  asmRoot: document.getElementById('asm-view-root'),
  errorsList: document.getElementById('errors-list'),
  escapeBadge: document.getElementById('escape-count-badge'),
  raceBadge: document.getElementById('race-count-badge'),
  asmBadge: document.getElementById('asm-count-badge'),
  errorsBadge: document.getElementById('errors-count-badge'),
  leakBadge: document.getElementById('leak-count-badge'),
  comparePinnedBadge: document.getElementById('compare-pinned-badge'),
  challengesBadge: document.getElementById('challenges-progress-badge'),

  pbReset: document.getElementById('pb-reset-btn'),
  pbPrev: document.getElementById('pb-prev-btn'),
  pbPlay: document.getElementById('pb-play-btn'),
  pbNext: document.getElementById('pb-next-btn'),
  speedSelect: document.getElementById('speed-select'),
  scrubber: document.getElementById('timeline-scrubber'),
  scrubberMarkers: document.getElementById('scrubber-markers'),
  timeReadout: document.getElementById('time-readout'),
  caption: document.getElementById('playback-caption'),
  captionPill: document.getElementById('caption-status-pill'),

  pinRunBtn: document.getElementById('pin-run-btn'),
  statG: document.getElementById('stat-g-count'),
  statGC: document.getElementById('stat-gc-count'),
  statDur: document.getElementById('stat-dur'),

  gmpRoot: document.getElementById('gmp-stage-root'),
  graphRoot: document.getElementById('graph-view-root'),
  gcRoot: document.getElementById('gc-view-root'),
  flameRoot: document.getElementById('flamegraph-view-root'),
  inspectorRoot: document.getElementById('inspector-root'),
  compareRoot: document.getElementById('compare-view-root'),
  challengesRoot: document.getElementById('challenges-view-root'),

  tlZoomOut: document.getElementById('tl-zoom-out'),
  tlZoomIn: document.getElementById('tl-zoom-in'),
  tlZoomFit: document.getElementById('tl-zoom-fit'),
  tlZoomLabel: document.getElementById('tl-zoom-label'),
  tlShowSystem: document.getElementById('tl-show-system'),
  tlShowEdges: document.getElementById('tl-show-edges'),

  tooltip: document.getElementById('tooltip'),
  toast: document.getElementById('toast'),

  paneLeft: document.getElementById('pane-left'),
  workspace: document.getElementById('workspace'),
  splitterV: document.getElementById('splitter-v'),
  splitterH: document.getElementById('splitter-h'),
  leftDrawer: document.getElementById('left-drawer'),
};

function escapeHtml(s) {
  return String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function showTooltip(x, y, html) {
  els.tooltip.innerHTML = html;
  els.tooltip.classList.add('visible');
  const pad = 12;
  let left = x + pad;
  let top = y + pad;
  const r = els.tooltip.getBoundingClientRect();
  if (left + r.width > window.innerWidth - 8) left = Math.max(8, x - r.width - pad);
  if (top + r.height > window.innerHeight - 8) top = Math.max(8, y - r.height - pad);
  els.tooltip.style.left = `${left}px`;
  els.tooltip.style.top = `${top}px`;
}

function hideTooltip() {
  els.tooltip.classList.remove('visible');
}

let toastTimer = null;
function showToast(msg) {
  els.toast.textContent = msg;
  els.toast.classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.remove('visible'), 2600);
}

// Theme (minimalist dark by default; light remains available via menu)
function applyTheme(theme) {
  const isDark = theme !== 'light';
  if (isDark) {
    document.documentElement.setAttribute('data-theme', 'dark');
  } else {
    document.documentElement.removeAttribute('data-theme');
  }
  if (els.themeBadge) els.themeBadge.textContent = isDark ? '☾' : '☀';
}

function initTheme() {
  const saved = localStorage.getItem('goscope-theme');
  applyTheme(saved === 'light' ? 'light' : 'dark');
  els.themeBtn.addEventListener('click', () => {
    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    const next = isDark ? 'light' : 'dark';
    applyTheme(next);
    localStorage.setItem('goscope-theme', next);
    closeAllPopovers();
    rerenderVisibleCanvases();
  });
}

function closeAllPopovers() {
  [
    [els.runtimePillBtn, els.runtimePopover],
    [els.moreActionsBtn, els.moreActionsPopover],
    [els.moreViewsBtn, els.moreViewsPopover],
  ].forEach(([btn, panel]) => {
    if (panel) panel.hidden = true;
    if (btn) btn.setAttribute('aria-expanded', 'false');
  });
}

function hasOpenPopover() {
  return [els.runtimePopover, els.moreActionsPopover, els.moreViewsPopover].some((p) => p && !p.hidden);
}

function togglePopover(btn, panel) {
  if (!panel) return;
  const willOpen = panel.hidden;
  closeAllPopovers();
  if (willOpen) {
    panel.hidden = false;
    if (btn) btn.setAttribute('aria-expanded', 'true');
  }
}

function updateRuntimePill() {
  if (!els.runtimePillText || !els.runtimePillBtn) return;
  const gcText = state.goGC === -1 ? 'GC off' : `GC ${state.goGC}%`;
  const raceSuffix = state.race ? ' · -race' : '';
  els.runtimePillText.textContent = `${state.goMaxProcs}P · ${gcText}${raceSuffix}`;
  els.runtimePillBtn.classList.toggle('race-on', Boolean(state.race));
}

function readSavedDraft() {
  try {
    const raw = localStorage.getItem(DRAFT_STORAGE_KEY);
    if (!raw) return null;
    const obj = JSON.parse(raw);
    return obj && typeof obj.code === 'string' && obj.code.trim().length > 0 ? obj : null;
  } catch {
    return null;
  }
}

function updateDraftButtonVisibility() {
  if (!els.restoreDraftBtn) return;
  const draft = readSavedDraft();
  const show = Boolean(draft && draft.code.trim() !== editor.getValue().trim());
  els.restoreDraftBtn.hidden = !show;
}

function saveCustomDraft(code) {
  if (!code || code.trim() === state.baseCode.trim()) return;
  try {
    localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify({ code, ts: Date.now() }));
  } catch {
    // Ignore storage quota failures.
  }
}

// Editor
const editor = new GoEditor({
  textarea: document.getElementById('code-editor'),
  pre: document.getElementById('editor-pre'),
  gutter: document.getElementById('editor-gutter'),
  highlights: document.getElementById('editor-highlights'),
  onRun: () => runCode(),
  onChange: (val) => {
    saveCustomDraft(val);
    updateDraftButtonVisibility();
  },
  onCursorLine: (ln) => {
    asmView.setActiveLine(ln, state.activeDrawerTab === 'asm');
  },
  showTooltip,
  hideTooltip,
});

const asmView = new AsmView({
  root: els.asmRoot,
  badgeEl: els.asmBadge,
  onJumpLine: (ln) => editor.jumpToLine(ln),
});

// Focus Drawer & Help Modal
const focusDrawer = new GoroutineFocusDrawer({
  el: els.gFocusDrawer,
  onClose: () => { state.focusedGoId = null; },
  onSeek: (ns, ln) => seekTo(ns, ln),
  onJumpLine: (ln) => editor.jumpToLine(ln),
  onFocusGoroutine: (gId) => focusGoroutine(gId),
});
const helpModal = new HelpModal();

function focusGoroutine(goId) {
  if (!state.lastResponse?.trace) return;
  state.focusedGoId = Number(goId);
  focusDrawer.open(state.lastResponse.trace, state.focusedGoId, state.tNs);
}

// Views
const timelineView = new TimelineView({
  wrap: document.getElementById('timeline-canvas-wrap'),
  canvas: document.getElementById('timeline-canvas'),
  zoomLabel: els.tlZoomLabel,
  onSeek: (ns, ln) => seekTo(ns, ln),
  onFocusGoroutine: (gId) => focusGoroutine(gId),
  showTooltip,
  hideTooltip,
});

const graphView = new GoroutineGraphView({
  root: els.graphRoot,
  onSeek: (ns, ln) => seekTo(ns, ln),
  onFocusGoroutine: (gId) => focusGoroutine(gId),
  showTooltip,
  hideTooltip,
});

const flamegraphView = new FlamegraphView({
  root: els.flameRoot,
  onJumpLine: (ln) => editor.jumpToLine(ln),
  showTooltip,
  hideTooltip,
});

const inspectorView = new InspectorView({
  root: els.inspectorRoot,
  onSeek: (ns, ln) => seekTo(ns, ln),
  onFocusGoroutine: (gId) => focusGoroutine(gId),
});

const challengesView = new ChallengesView({
  root: els.challengesRoot,
  badgeEl: els.challengesBadge,
  onLoadChallenge: (ch) => {
    els.presetDesc.textContent = isEn() ? ch.titleEn : ch.titleRu;
    state.baseCode = ch.starterCode || '';
    editor.setValue(ch.starterCode);
    editor.setDiagnostics([], [], []);
    editor.setActiveLines([]);
    updateDraftButtonVisibility();
    state.goMaxProcs = ch.goMaxProcs || 2;
    state.goGC = ch.goGC ?? 100;
    state.race = Boolean(ch.race);
    setSegmentedActive(els.gmpGroup, 'value', state.goMaxProcs);
    setSegmentedActive(els.gogcGroup, 'value', state.goGC);
    syncRaceToggle();
    runCode();
  },
  onRunCheck: () => runCode(),
});

function setSegmentedActive(groupEl, attr, value) {
  groupEl.querySelectorAll('.seg-btn').forEach((btn) => {
    btn.classList.toggle('active', String(btn.dataset[attr]) === String(value));
  });
}

function syncRaceToggle() {
  if (!els.raceBtn) return;
  els.raceBtn.classList.toggle('active', Boolean(state.race));
  els.raceBtn.setAttribute('aria-pressed', String(Boolean(state.race)));
  updateRuntimePill();
}

function switchDrawerTab(tab) {
  state.activeDrawerTab = tab;
  document.querySelectorAll('[data-drawer-tab]').forEach((btn) => {
    const active = btn.dataset.drawerTab === tab;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  document.getElementById('drawer-body-output').hidden = tab !== 'output';
  document.getElementById('drawer-body-escape').hidden = tab !== 'escape';
  const raceBody = document.getElementById('drawer-body-race');
  if (raceBody) raceBody.hidden = tab !== 'race';
  const asmBody = document.getElementById('drawer-body-asm');
  if (asmBody) asmBody.hidden = tab !== 'asm';
  document.getElementById('drawer-body-errors').hidden = tab !== 'errors';
  if (tab === 'asm' && editor.lastCursorLine > 0) {
    asmView.setActiveLine(editor.lastCursorLine, true);
  }
}

function refreshCompareView() {
  if (!els.compareRoot) return;
  const curSnap = state.lastResponse?.trace ? { resp: state.lastResponse, label: 'B' } : null;
  renderCompareView(els.compareRoot, state.baselineSnap, curSnap, {
    onPin: () => pinBaselineRun(),
    onClear: () => clearBaselineRun(),
  });
}

function pinBaselineRun() {
  if (!state.lastResponse?.trace) {
    showToast(t('toastRunFirst'));
    return;
  }
  const now = new Date();
  const ts = now.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  state.baselineSnap = {
    resp: structuredClone(state.lastResponse),
    label: ts,
  };
  if (els.comparePinnedBadge) els.comparePinnedBadge.hidden = false;
  refreshCompareView();
  showToast(t('toastPinned'));
}

function clearBaselineRun() {
  state.baselineSnap = null;
  if (els.comparePinnedBadge) els.comparePinnedBadge.hidden = true;
  refreshCompareView();
  showToast(t('toastCleared'));
}

function isViewVisible(view) {
  return state.activeView === view || (state.splitEnabled && state.secondaryView === view);
}

function renderSplitSelectOptions() {
  if (!els.splitViewSelect) return;
  const options = VIEW_ORDER.filter((v) => v.id !== state.activeView);
  if (state.secondaryView === state.activeView && options.length > 0) {
    state.secondaryView = options[0].id;
  }
  els.splitViewSelect.innerHTML = options
    .map((v) => `<option value="${v.id}">${escapeHtml(t(v.labelKey))}</option>`)
    .join('');
  els.splitViewSelect.value = state.secondaryView;
}

function syncLayoutUI() {
  if (els.viewContainer) {
    els.viewContainer.classList.toggle('is-split', state.splitEnabled);
  }
  if (els.splitViewSelect) {
    els.splitViewSelect.hidden = !state.splitEnabled;
    if (state.splitEnabled) renderSplitSelectOptions();
  }
  if (els.splitViewBtn) {
    els.splitViewBtn.classList.toggle('active', state.splitEnabled);
    els.splitViewBtn.setAttribute('aria-pressed', String(state.splitEnabled));
    const span = els.splitViewBtn.querySelector('[data-i18n]');
    if (span) span.textContent = state.splitEnabled ? t('splitExitBtn') : t('splitBtn');
  }

  document.querySelectorAll('.view-panel').forEach((p) => {
    const id = p.id.replace('view-', '');
    p.classList.toggle('active', id === state.activeView);
    p.classList.toggle('split-secondary', state.splitEnabled && id === state.secondaryView);
  });

  if (els.workspace) {
    els.workspace.classList.toggle('zen-right', state.zenMode === 'right');
    els.workspace.classList.toggle('zen-left', state.zenMode === 'left');
  }
  if (els.zenRightBtn) els.zenRightBtn.classList.toggle('active', state.zenMode === 'right');
  if (els.zenLeftBtn) els.zenLeftBtn.classList.toggle('active', state.zenMode === 'left');
}

function toggleSplitView() {
  state.splitEnabled = !state.splitEnabled;
  if (state.splitEnabled && state.secondaryView === state.activeView) {
    const fallback = VIEW_ORDER.find((v) => v.id !== state.activeView);
    state.secondaryView = fallback ? fallback.id : 'timeline';
  }
  syncLayoutUI();
  requestAnimationFrame(() => rerenderVisibleCanvases(true));
}

function setZenMode(mode) {
  state.zenMode = state.zenMode === mode ? null : mode;
  syncLayoutUI();
  requestAnimationFrame(() => rerenderVisibleCanvases(true));
}

function renderViewIfNeeded(view, forceLayout = false) {
  const resp = state.lastResponse;
  const trace = resp?.trace;
  if (view === 'gmp') {
    if (trace) {
      renderGMPStage(els.gmpRoot, trace, state.tNs, resp.memSummary, {
        onSeek: (ns, ln) => seekTo(ns, ln),
        onJumpLine: (ln) => editor.jumpToLine(ln),
        onSwitchView: (v) => switchView(v),
        onFocusGoroutine: (gId) => focusGoroutine(gId),
      });
    }
  } else if (view === 'timeline') {
    if (forceLayout) timelineView.render();
    else timelineView.setTime(state.tNs);
  } else if (view === 'graph') {
    if (forceLayout) graphView._computeGraph();
    graphView.setTime(state.tNs);
  } else if (view === 'gc' && trace) {
    drawHeapChart(document.getElementById('gc-heap-canvas'), trace, state.tNs, (ns, ln) => seekTo(ns, ln));
  } else if (view === 'flamegraph') {
    flamegraphView.drawCanvas();
  } else if (view === 'compare') {
    refreshCompareView();
  } else if (view === 'challenges') {
    challengesView.render();
  }
}

function rerenderVisibleCanvases(forceLayout = false) {
  if (isViewVisible('timeline')) renderViewIfNeeded('timeline', true);
  if (isViewVisible('graph')) renderViewIfNeeded('graph', true);
  if (isViewVisible('gc') && state.lastResponse?.trace) {
    drawHeapChart(document.getElementById('gc-heap-canvas'), state.lastResponse.trace, state.tNs, (ns, ln) => seekTo(ns, ln));
  }
  if (isViewVisible('flamegraph')) flamegraphView.drawCanvas();
  if (isViewVisible('compare')) refreshCompareView();
  if (forceLayout && isViewVisible('gmp')) renderViewIfNeeded('gmp', true);
  if (forceLayout && isViewVisible('challenges')) challengesView.render();
}

const SECONDARY_VIEWS = new Set(['graph', 'compare', 'challenges']);

function syncMoreViewsTab() {
  if (!els.moreViewsBtn || !els.moreViewsLabel) return;
  const isSecondary = SECONDARY_VIEWS.has(state.activeView);
  els.moreViewsBtn.classList.toggle('active', isSecondary);
  if (isSecondary) {
    const v = VIEW_ORDER.find((item) => item.id === state.activeView);
    els.moreViewsLabel.textContent = v ? t(v.labelKey) : t('moreViews');
  } else {
    els.moreViewsLabel.textContent = t('moreViews');
  }
}

function switchView(view) {
  closeAllPopovers();
  if (state.splitEnabled && view === state.secondaryView && view !== state.activeView) {
    state.secondaryView = state.activeView;
  }
  state.activeView = view;
  document.querySelectorAll('[data-view]').forEach((btn) => {
    const active = btn.dataset.view === view;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  syncMoreViewsTab();
  syncLayoutUI();
  if (!state.splitEnabled && els.viewContainer) {
    els.viewContainer.scrollTop = 0;
  }
  requestAnimationFrame(() => renderViewIfNeeded(view, true));
}

function renderScrubberMarkers(trace) {
  if (!trace || !trace.durationNs) {
    els.scrubberMarkers.innerHTML = '';
    return;
  }
  const dur = trace.durationNs;
  const parts = [];
  for (const ph of trace.gcPhases || []) {
    const left = (ph.startNs / dur) * 100;
    const width = Math.max(0.3, ((ph.endNs - ph.startNs) / dur) * 100);
    if (ph.kind === 'mark') {
      parts.push(`<div class="scrubber-mark-band" style="left:${left.toFixed(2)}%;width:${width.toFixed(2)}%"></div>`);
    } else if (ph.kind === 'stw') {
      parts.push(`<div class="scrubber-stw-tick" style="left:${left.toFixed(2)}%"></div>`);
    }
  }
  els.scrubberMarkers.innerHTML = parts.join('');
}

function findLatestEventAt(trace, tNs) {
  const events = trace?.events || [];
  if (events.length === 0) return null;
  let lo = 0;
  let hi = events.length - 1;
  let ans = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (events[mid].timeNs <= tNs) {
      ans = events[mid];
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

function renderPresetOptions() {
  const cur = state.currentPresetId;
  els.presetSelect.innerHTML = state.presets
    .map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(presetTitle(p))}</option>`)
    .join('');
  if (cur) els.presetSelect.value = cur;
  const activePreset = state.presets.find((p) => p.id === cur);
  if (activePreset && !challengesView.loadedId) {
    const desc = presetDesc(activePreset);
    els.presetDesc.textContent = desc;
    els.presetSelect.title = desc;
  }
}

function applyTranslations() {
  if (els.langBadge) {
    els.langBadge.textContent = getLang().toUpperCase();
  }
  document.querySelectorAll('[data-i18n]').forEach((el) => {
    const key = el.dataset.i18n;
    if (key === 'runBtn' && state.running) {
      el.textContent = t('runningBtn');
    } else if (key === 'splitBtn') {
      el.textContent = state.splitEnabled ? t('splitExitBtn') : t('splitBtn');
    } else {
      el.textContent = t(key);
    }
  });
  syncMoreViewsTab();
  els.pbPlay.textContent = state.playing ? t('pbPause') : t('pbPlay');
  if (state.splitEnabled) renderSplitSelectOptions();
  if (state.presets.length > 0) {
    renderPresetOptions();
  }
  editor.renderGutterAndHighlights();
  if (helpModal.isOpen) helpModal.render();
  if (focusDrawer.isOpen() && state.lastResponse?.trace) {
    focusDrawer.update(state.lastResponse.trace, state.tNs);
  }
  challengesView.render();
  if (state.lastResponse) {
    renderDrawer(state.lastResponse);
    if (state.lastResponse.trace) {
      const tr = state.lastResponse.trace;
      els.statDur.textContent = formatMs(tr.durationNs);
      timelineView.render();
      graphView.refreshLocale();
      flamegraphView.refreshLocale();
      asmView.refreshLocale();
      inspectorView.render();
      renderGCView(els.gcRoot, tr, state.lastResponse.memSummary, state.goGC, state.tNs, (ns, ln) => seekTo(ns, ln));
      refreshCompareView();
      renderAtCurrentTime();
    }
  }
}

function renderAtCurrentTime() {
  const resp = state.lastResponse;
  const trace = resp?.trace;
  if (!trace) return;

  const dur = Math.max(1, trace.durationNs || 1);
  els.scrubber.value = String(Math.round((state.tNs / dur) * 1000));
  els.timeReadout.textContent = `${formatMs(state.tNs)} / ${formatMs(dur)}`;

  const ev = findLatestEventAt(trace, state.tNs);
  if (ev) {
    els.caption.textContent = `${formatMs(ev.timeNs)} · ${ev.title}${ev.detail ? ' — ' + ev.detail : ''}`;
  } else {
    els.caption.textContent = t('traceStartCaption');
  }

  const inSTW = (trace.gcPhases || []).some((p) => p.kind === 'stw' && state.tNs >= p.startNs && state.tNs <= p.endNs);
  const inMark = (trace.gcPhases || []).some((p) => p.kind === 'mark' && state.tNs >= p.startNs && state.tNs <= p.endNs);
  if (inSTW) {
    els.captionPill.textContent = t('statusSTW');
    els.captionPill.className = 'caption-pill alert';
  } else if (inMark) {
    els.captionPill.textContent = 'GC Mark';
    els.captionPill.className = 'caption-pill';
  } else {
    els.captionPill.textContent = state.playing ? t('statusPlaying') : t('statusPaused');
    els.captionPill.className = 'caption-pill';
  }

  // Highlight active user code lines
  const lines = getActiveLinesAt(trace, state.tNs);
  editor.setActiveLines(lines);

  if (isViewVisible('gmp')) {
    renderGMPStage(els.gmpRoot, trace, state.tNs, resp.memSummary, {
      onSeek: (ns, ln) => seekTo(ns, ln),
      onJumpLine: (ln) => editor.jumpToLine(ln),
      onSwitchView: (v) => switchView(v),
      onFocusGoroutine: (gId) => focusGoroutine(gId),
    });
  }
  if (isViewVisible('timeline')) {
    timelineView.setTime(state.tNs);
  }
  if (isViewVisible('graph')) {
    graphView.setTime(state.tNs);
  }
  if (isViewVisible('gc')) {
    drawHeapChart(document.getElementById('gc-heap-canvas'), trace, state.tNs, (ns, ln) => seekTo(ns, ln));
  }
  if (focusDrawer.isOpen()) {
    focusDrawer.update(trace, state.tNs);
  }
}

function seekTo(ns, jumpLine = 0) {
  pause();
  state.tNs = Math.max(0, Math.min(state.durationNs, ns));
  renderAtCurrentTime();
  if (jumpLine > 0) {
    editor.jumpToLine(jumpLine);
  }
}

function play() {
  if (!state.lastResponse?.trace || state.playing) return;
  if (state.tNs >= state.durationNs) {
    state.tNs = 0;
  }
  state.playing = true;
  els.pbPlay.textContent = t('pbPause');
  state.lastFrameTs = performance.now();

  const step = (now) => {
    if (!state.playing) return;
    const dtMs = Math.min(50, now - state.lastFrameTs);
    state.lastFrameTs = now;
    const simRateNsPerMs = Math.max(1, state.durationNs / 4000);
    state.tNs += dtMs * simRateNsPerMs * state.speed;
    if (state.tNs >= state.durationNs) {
      state.tNs = state.durationNs;
      renderAtCurrentTime();
      pause();
      return;
    }
    renderAtCurrentTime();
    state.rafId = requestAnimationFrame(step);
  };
  state.rafId = requestAnimationFrame(step);
}

function pause() {
  state.playing = false;
  els.pbPlay.textContent = t('pbPlay');
  if (state.rafId) {
    cancelAnimationFrame(state.rafId);
    state.rafId = null;
  }
  if (state.lastResponse?.trace) {
    els.captionPill.textContent = t('statusPaused');
  }
}

function stepEvent(delta) {
  const events = state.lastResponse?.trace?.events || [];
  if (events.length === 0) return;
  pause();
  if (delta > 0) {
    const next = events.find((e) => e.timeNs > state.tNs + 100);
    if (next) seekTo(next.timeNs, next.file === 'main.go' ? next.line : 0);
    else seekTo(state.durationNs, 0);
  } else {
    let prev = null;
    for (let i = events.length - 1; i >= 0; i--) {
      if (events[i].timeNs < state.tNs - 100) {
        prev = events[i];
        break;
      }
    }
    if (prev) seekTo(prev.timeNs, prev.file === 'main.go' ? prev.line : 0);
    else seekTo(0, 0);
  }
}

function renderDrawer(resp) {
  // Output tab
  let outHtml = '';
  if (resp.stdout) {
    outHtml += `<pre class="console-output">${escapeHtml(resp.stdout)}</pre>`;
  } else if (resp.ok) {
    outHtml += `<div class="console-empty">${t('noStdout')}</div>`;
  }
  if (resp.panic) {
    outHtml += `<div class="console-stderr">${escapeHtml(resp.panic)}</div>`;
  } else if (resp.stderr) {
    outHtml += `<div class="console-stderr">${escapeHtml(resp.stderr)}</div>`;
  }
  if (resp.runtimeError) {
    outHtml += `<div class="console-stderr">${escapeHtml(resp.runtimeError)}</div>`;
  }
  els.stdoutContainer.innerHTML = outHtml || `<div class="console-empty">${t('noStdout')}</div>`;

  // Escape notes tab
  const notes = resp.escapeNotes || [];
  els.escapeBadge.textContent = String(notes.length);
  els.escapeBadge.hidden = notes.length === 0;
  if (notes.length === 0) {
    els.escapeList.innerHTML = `<div class="console-empty">${t('noEscape')}</div>`;
  } else {
    els.escapeList.innerHTML = notes.map((n) => `
      <div class="escape-item" data-jump-line="${n.line}">
        <span class="esc-tag ${n.kind}">${n.kind === 'heap' ? 'heap' : n.kind === 'stack' ? 'stack' : 'inline'}</span>
        <div class="esc-content">
          <div><span class="esc-line-ref">${t('lineRef')} ${n.line}:${n.col}</span><span class="esc-raw">${escapeHtml(n.raw)}</span></div>
          <div class="esc-expl">${escapeHtml(escapeExplanation(n))}</div>
        </div>
      </div>
    `).join('');
    els.escapeList.querySelectorAll('[data-jump-line]').forEach((el) => {
      el.addEventListener('click', () => editor.jumpToLine(Number(el.dataset.jumpLine)));
    });
  }

  // Race detector tab
  const races = resp.raceFindings || [];
  if (els.raceBadge) {
    els.raceBadge.textContent = String(races.length);
    els.raceBadge.className = races.length > 0 ? 'badge-count warn' : 'badge-count';
    els.raceBadge.hidden = races.length === 0;
  }
  if (els.raceList) {
    if (!resp.raceEnabled) {
      els.raceList.innerHTML = `<div class="console-empty">${t('raceDisabled')}</div>`;
    } else if (races.length === 0) {
      els.raceList.innerHTML = `<div class="console-empty">${t('raceClean')}</div>`;
    } else {
      els.raceList.innerHTML = races.map((rf, idx) => {
        const firstLine = (rf.lines && rf.lines[0]) || 0;
        const accessesHtml = (rf.accesses || []).map((a) => `
          <div class="esc-expl">
            <b>${escapeHtml(a.op)}</b> (${escapeHtml(a.goroutine)})${a.file ? ` · <span class="mono">${escapeHtml(a.file)}:${a.line}</span>` : ''}${a.func ? ` (${isEn() ? 'in' : 'в'} <code>${escapeHtml(a.func)}</code>)` : ''}
          </div>
        `).join('');
        return `
          <div class="error-item" ${firstLine ? `data-jump-line="${firstLine}"` : ''}>
            <span class="esc-tag error">RACE #${idx + 1}</span>
            <div class="esc-content">
              <div>
                ${rf.address ? `<span class="esc-line-ref">${escapeHtml(rf.address)}</span>` : ''}
                <span class="esc-raw">${escapeHtml(rf.summary)}</span>
              </div>
              ${accessesHtml}
            </div>
          </div>
        `;
      }).join('');
      els.raceList.querySelectorAll('[data-jump-line]').forEach((el) => {
        el.addEventListener('click', () => editor.jumpToLine(Number(el.dataset.jumpLine)));
      });
    }
  }

  // Errors tab
  const errs = resp.compileErrors || [];
  const errCount = errs.length > 0 ? errs.length : (resp.compileError || resp.runtimeError || resp.panic ? 1 : 0);
  els.errorsBadge.textContent = String(errCount);
  els.errorsBadge.className = errCount > 0 ? 'badge-count warn' : 'badge-count';
  els.errorsBadge.hidden = errCount === 0;

  if (errCount === 0) {
    els.errorsList.innerHTML = `<div class="console-empty">${t('noErrors')}</div>`;
  } else if (errs.length > 0) {
    els.errorsList.innerHTML = errs.map((err) => `
      <div class="error-item" data-jump-line="${err.line}">
        <span class="esc-tag error">ERR</span>
        <div class="esc-content">
          <div><span class="esc-line-ref">${t('lineRef')} ${err.line}:${err.col}</span><span class="esc-raw">${escapeHtml(err.message)}</span></div>
        </div>
      </div>
    `).join('');
    els.errorsList.querySelectorAll('[data-jump-line]').forEach((el) => {
      el.addEventListener('click', () => editor.jumpToLine(Number(el.dataset.jumpLine)));
    });
  } else {
    const raw = resp.compileError || resp.runtimeError || resp.panic;
    els.errorsList.innerHTML = `<div class="console-stderr">${escapeHtml(raw)}</div>`;
  }

  if (resp.compileError) {
    switchDrawerTab('errors');
  } else if (races.length > 0) {
    switchDrawerTab('race');
  } else if (state.activeDrawerTab === 'errors' || (state.activeDrawerTab === 'race' && !resp.raceEnabled)) {
    switchDrawerTab('output');
  }
}

async function runCode() {
  if (state.running) return;
  pause();
  state.running = true;
  els.runBtn.disabled = true;
  els.runSpinner.hidden = false;
  els.runLabel.textContent = t('runningBtn');
  els.captionPill.textContent = state.race ? t('compilingRace') : t('compiling');

  try {
    const res = await fetch('/api/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code: editor.getValue(),
        goMaxProcs: state.goMaxProcs,
        goGC: state.goGC,
        race: state.race,
        timeoutMs: 5000,
      }),
    });
    const resp = await res.json();
    state.lastResponse = resp;

    editor.setDiagnostics(resp.escapeNotes || [], resp.compileErrors || [], resp.raceFindings || []);
    renderDrawer(resp);
    asmView.setData(resp.asm || []);
    challengesView.evaluateRun(resp, editor.getValue());

    const trace = resp.trace;
    if (trace) {
      state.durationNs = Math.max(1, trace.durationNs || 1);
      state.tNs = Math.round(state.durationNs * 0.18);

      const userGs = (trace.goroutines || []).filter((g) => !g.isSystem);
      const leakedCount = userGs.filter((g) => g.leaked).length;

      els.statG.textContent = String(userGs.length);
      els.statGC.textContent = String(resp.memSummary?.numGC ?? (trace.gcCycles?.length || 0));
      els.statDur.textContent = formatMs(trace.durationNs);

      if (leakedCount > 0) {
        els.leakBadge.hidden = false;
        els.leakBadge.textContent = `${leakedCount} ⚠`;
        els.leakBadge.className = 'badge-count warn';
      } else {
        els.leakBadge.hidden = true;
      }

      renderScrubberMarkers(trace);
      timelineView.setData(trace);
      timelineView.setTime(state.tNs);
      graphView.setData(trace);
      graphView.setTime(state.tNs);
      flamegraphView.setData(resp.profiles || {});
      inspectorView.setData(trace);
      renderGCView(els.gcRoot, trace, resp.memSummary, state.goGC, state.tNs, (ns, ln) => seekTo(ns, ln));
      refreshCompareView();
      renderAtCurrentTime();
    } else {
      state.durationNs = 0;
      state.tNs = 0;
      els.caption.textContent = resp.compileError ? t('fixErrorsCaption') : 'Trace unavailable.';
      els.captionPill.textContent = t('statusError');
      els.captionPill.className = 'caption-pill alert';
    }
  } catch (err) {
    showToast(`Network error: ${err.message}`);
    els.captionPill.textContent = t('statusError');
  } finally {
    state.running = false;
    els.runBtn.disabled = false;
    els.runSpinner.hidden = true;
    els.runLabel.textContent = t('runBtn');
  }
}

async function formatCode() {
  try {
    const res = await fetch('/api/fmt', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: editor.getValue() }),
    });
    const data = await res.json();
    if (data.ok) {
      editor.setValue(data.code);
      showToast(t('toastFmt'));
    } else {
      showToast(`gofmt: ${data.error}`);
    }
  } catch (err) {
    showToast(`Format error: ${err.message}`);
  }
}

function selectPreset(id, autoRun = false) {
  const preset = state.presets.find((p) => p.id === id);
  if (!preset) return;
  challengesView.loadedId = null;
  state.currentPresetId = id;
  state.baseCode = preset.code || '';
  state.focusedGoId = null;
  focusDrawer.close();
  els.presetSelect.value = id;
  els.presetDesc.textContent = presetDesc(preset);
  editor.setValue(preset.code);
  editor.setDiagnostics([], [], []);
  editor.setActiveLines([]);
  updateDraftButtonVisibility();

  state.goMaxProcs = preset.goMaxProcs || 2;
  state.goGC = preset.goGC ?? 100;
  state.race = Boolean(preset.race);
  setSegmentedActive(els.gmpGroup, 'value', state.goMaxProcs);
  setSegmentedActive(els.gogcGroup, 'value', state.goGC);
  syncRaceToggle();

  if (autoRun) {
    runCode();
  }
}

function initSplitters() {
  // Vertical splitter (left / right)
  let draggingV = false;
  els.splitterV.addEventListener('mousedown', (e) => {
    draggingV = true;
    els.splitterV.classList.add('dragging');
    e.preventDefault();
  });

  // Horizontal splitter (editor / drawer)
  let draggingH = false;
  els.splitterH.addEventListener('mousedown', (e) => {
    draggingH = true;
    els.splitterH.classList.add('dragging');
    e.preventDefault();
  });

  window.addEventListener('mousemove', (e) => {
    if (draggingV) {
      const rect = els.workspace.getBoundingClientRect();
      const pct = Math.max(26, Math.min(68, ((e.clientX - rect.left) / rect.width) * 100));
      els.paneLeft.style.width = `${pct}%`;
      if (editor.wordWrap) editor.renderGutterAndHighlights();
      rerenderVisibleCanvases();
    }
    if (draggingH) {
      const rect = els.paneLeft.getBoundingClientRect();
      const h = Math.max(110, Math.min(rect.height * 0.58, rect.bottom - e.clientY));
      els.leftDrawer.style.height = `${h}px`;
    }
  });

  window.addEventListener('mouseup', () => {
    if (draggingV) {
      draggingV = false;
      els.splitterV.classList.remove('dragging');
    }
    if (draggingH) {
      draggingH = false;
      els.splitterH.classList.remove('dragging');
    }
  });

  window.addEventListener('resize', () => {
    if (editor.wordWrap) editor.renderGutterAndHighlights();
    rerenderVisibleCanvases();
  });
}

function restoreCustomDraft() {
  const draft = readSavedDraft();
  if (!draft) return;
  challengesView.loadedId = null;
  state.baseCode = '';
  editor.setValue(draft.code);
  editor.setDiagnostics([], [], []);
  editor.setActiveLines([]);
  els.presetDesc.textContent = t('customDraftLabel');
  updateDraftButtonVisibility();
  showToast(t('toastDraftRestored'));
}

function buildCommandItems() {
  const en = isEn();
  const gActions = en ? 'Actions' : 'Действия';
  const gViews = en ? 'Views' : 'Вкладки визуализации';
  const gRuntime = en ? 'Runtime Config' : 'Параметры рантайма';
  const gPresets = en ? 'Presets' : 'Учебные примеры';
  const gChallenges = en ? 'Challenges' : 'Практикум';

  const items = [
    { group: gActions, title: en ? 'Run code' : 'Запустить код', hint: 'Ctrl+Enter', keywords: 'run exec start', run: () => runCode() },
    { group: gActions, title: en ? 'Format code (gofmt)' : 'Форматировать код (gofmt)', keywords: 'format gofmt', run: () => formatCode() },
    { group: gActions, title: en ? 'Open Go Runtime Guide (?)' : 'Открыть шпаргалку по рантайму Go (?)', hint: '?', keywords: 'help guide cheatsheet docs gmp gc shortcuts', run: () => helpModal.open() },
    { group: gActions, title: en ? 'Open ASM Lens (Disassembly)' : 'Открыть ASM Lens (дизассемблер)', keywords: 'asm assembly objdump disassembly', run: () => switchDrawerTab('asm') },
    { group: gActions, title: en ? 'Pin current run as Baseline A' : 'Закрепить прогон как Эталон A', keywords: 'pin baseline compare ab', run: () => { pinBaselineRun(); switchView('compare'); } },
    { group: gActions, title: state.splitEnabled ? (en ? 'Exit Split View' : 'Отключить Split View') : (en ? 'Enable Split View (2 panes)' : 'Включить Split View (2 окна)'), keywords: 'split dual two pane', run: () => toggleSplitView() },
    { group: gActions, title: en ? 'Toggle Zen Visualizer' : 'Zen-режим: визуализатор на весь экран', keywords: 'zen fullscreen visualizer', run: () => setZenMode('right') },
    { group: gActions, title: en ? 'Toggle Zen Editor' : 'Zen-режим: редактор на весь экран', keywords: 'zen fullscreen editor', run: () => setZenMode('left') },
    { group: gActions, title: en ? 'Toggle Dark / Light theme' : 'Переключить тему (Светлая / Тёмная)', keywords: 'theme dark light', run: () => els.themeBtn.click() },
    { group: gActions, title: en ? 'Switch language (RU / EN)' : 'Сменить язык (RU / EN)', hint: getLang().toUpperCase(), keywords: 'lang language ru en', run: () => els.langBtn.click() },
  ];

  if (readSavedDraft()) {
    items.splice(2, 0, {
      group: gActions,
      title: en ? 'Restore saved custom draft' : 'Восстановить сохранённый черновик',
      keywords: 'draft restore custom autosave backup',
      run: () => restoreCustomDraft(),
    });
  }

  VIEW_ORDER.forEach((v, idx) => {
    items.push({
      group: gViews,
      title: t(v.labelKey),
      hint: String(idx + 1),
      keywords: `view tab ${v.id}`,
      run: () => switchView(v.id),
    });
  });

  [1, 2, 4].forEach((n) => {
    items.push({
      group: gRuntime,
      title: `GOMAXPROCS = ${n}`,
      hint: state.goMaxProcs === n ? '✓' : '',
      keywords: 'gomaxprocs cpu procs threads',
      run: () => {
        state.goMaxProcs = n;
        setSegmentedActive(els.gmpGroup, 'value', n);
        updateRuntimePill();
        showToast(`GOMAXPROCS = ${n}`);
      },
    });
  });

  [20, 50, 100, 200, -1].forEach((val) => {
    const label = val === -1 ? 'off' : `${val}%`;
    items.push({
      group: gRuntime,
      title: `GOGC = ${label}`,
      hint: state.goGC === val ? '✓' : '',
      keywords: 'gogc gc memory heap',
      run: () => {
        state.goGC = val;
        setSegmentedActive(els.gogcGroup, 'value', val);
        updateRuntimePill();
        showToast(`GOGC = ${label}`);
      },
    });
  });

  items.push({
    group: gRuntime,
    title: state.race ? (en ? 'Disable Race Detector (-race)' : 'Выключить детектор гонок (-race)') : (en ? 'Enable Race Detector (-race)' : 'Включить детектор гонок (-race)'),
    hint: state.race ? 'ON' : 'OFF',
    keywords: 'race detector data race',
    run: () => {
      state.race = !state.race;
      syncRaceToggle();
      showToast(`-race: ${state.race ? 'ON' : 'OFF'}`);
    },
  });

  for (const p of state.presets || []) {
    items.push({
      group: gPresets,
      title: presetTitle(p),
      keywords: `preset example ${p.id} ${p.category}`,
      run: () => selectPreset(p.id, true),
    });
  }

  for (const ch of CHALLENGES || []) {
    items.push({
      group: gChallenges,
      title: en ? ch.titleEn : ch.titleRu,
      keywords: `challenge exercise task ${ch.id}`,
      run: () => {
        switchView('challenges');
        challengesView.loadChallenge(ch.id);
      },
    });
  }

  return items;
}

const commandPalette = new CommandPalette({ getItems: () => buildCommandItems() });

function bindControls() {
  els.presetSelect.addEventListener('change', () => {
    selectPreset(els.presetSelect.value, true);
  });

  if (els.runtimePillBtn && els.runtimePopover) {
    els.runtimePillBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      togglePopover(els.runtimePillBtn, els.runtimePopover);
    });
  }

  if (els.moreActionsBtn && els.moreActionsPopover) {
    els.moreActionsBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      togglePopover(els.moreActionsBtn, els.moreActionsPopover);
    });
  }

  if (els.moreViewsBtn && els.moreViewsPopover) {
    els.moreViewsBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      togglePopover(els.moreViewsBtn, els.moreViewsPopover);
    });
  }

  document.addEventListener('click', (e) => {
    if (!hasOpenPopover()) return;
    if (e.target.closest('.popover-anchor')) return;
    closeAllPopovers();
  });

  els.gmpGroup.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-value]');
    if (!btn) return;
    state.goMaxProcs = Number(btn.dataset.value);
    setSegmentedActive(els.gmpGroup, 'value', state.goMaxProcs);
    updateRuntimePill();
  });

  els.gogcGroup.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-value]');
    if (!btn) return;
    state.goGC = Number(btn.dataset.value);
    setSegmentedActive(els.gogcGroup, 'value', state.goGC);
    updateRuntimePill();
  });

  if (els.raceBtn) {
    els.raceBtn.addEventListener('click', () => {
      state.race = !state.race;
      syncRaceToggle();
    });
  }

  if (els.cmdPaletteBtn) {
    els.cmdPaletteBtn.addEventListener('click', () => {
      closeAllPopovers();
      commandPalette.toggle();
    });
  }

  if (els.helpBtn) {
    els.helpBtn.addEventListener('click', () => {
      closeAllPopovers();
      helpModal.toggle();
    });
  }

  if (els.editorLensBtn) {
    els.editorLensBtn.classList.toggle('active', editor.showLens);
    els.editorLensBtn.setAttribute('aria-pressed', String(editor.showLens));
    els.editorLensBtn.addEventListener('click', () => {
      editor.setShowLens(!editor.showLens);
      els.editorLensBtn.classList.toggle('active', editor.showLens);
      els.editorLensBtn.setAttribute('aria-pressed', String(editor.showLens));
    });
  }

  if (els.editorWrapBtn) {
    els.editorWrapBtn.classList.toggle('active', editor.wordWrap);
    els.editorWrapBtn.setAttribute('aria-pressed', String(editor.wordWrap));
    els.editorWrapBtn.addEventListener('click', () => {
      editor.setWordWrap(!editor.wordWrap);
      els.editorWrapBtn.classList.toggle('active', editor.wordWrap);
      els.editorWrapBtn.setAttribute('aria-pressed', String(editor.wordWrap));
    });
  }

  if (els.editorFontDec) {
    els.editorFontDec.addEventListener('click', () => editor.setFontSize(editor.fontSize - 1));
  }
  if (els.editorFontInc) {
    els.editorFontInc.addEventListener('click', () => editor.setFontSize(editor.fontSize + 1));
  }
  if (els.restoreDraftBtn) {
    els.restoreDraftBtn.addEventListener('click', () => restoreCustomDraft());
  }

  if (els.splitViewBtn) {
    els.splitViewBtn.addEventListener('click', () => toggleSplitView());
  }

  if (els.splitViewSelect) {
    els.splitViewSelect.addEventListener('change', () => {
      state.secondaryView = els.splitViewSelect.value;
      syncLayoutUI();
      requestAnimationFrame(() => renderViewIfNeeded(state.secondaryView, true));
    });
  }

  if (els.zenRightBtn) {
    els.zenRightBtn.addEventListener('click', () => setZenMode('right'));
  }

  if (els.zenLeftBtn) {
    els.zenLeftBtn.addEventListener('click', () => setZenMode('left'));
  }

  if (els.pinRunBtn) {
    els.pinRunBtn.addEventListener('click', () => {
      pinBaselineRun();
      switchView('compare');
    });
  }

  if (els.langBtn) {
    els.langBtn.addEventListener('click', () => {
      setLang(getLang() === 'ru' ? 'en' : 'ru');
      applyTranslations();
      closeAllPopovers();
    });
  }

  els.runBtn.addEventListener('click', () => {
    closeAllPopovers();
    runCode();
  });
  els.fmtBtn.addEventListener('click', () => {
    closeAllPopovers();
    formatCode();
  });

  document.querySelectorAll('[data-drawer-tab]').forEach((btn) => {
    btn.addEventListener('click', () => switchDrawerTab(btn.dataset.drawerTab));
  });

  document.querySelectorAll('[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });

  els.pbPlay.addEventListener('click', () => (state.playing ? pause() : play()));
  els.pbReset.addEventListener('click', () => seekTo(0, 0));
  els.pbPrev.addEventListener('click', () => stepEvent(-1));
  els.pbNext.addEventListener('click', () => stepEvent(1));

  if (els.speedSelect) {
    els.speedSelect.value = String(state.speed);
    els.speedSelect.addEventListener('change', () => {
      state.speed = Number(els.speedSelect.value);
    });
  }

  els.scrubber.addEventListener('input', () => {
    if (!state.lastResponse?.trace) return;
    pause();
    const frac = Number(els.scrubber.value) / 1000;
    state.tNs = frac * state.durationNs;
    renderAtCurrentTime();
  });

  els.tlZoomIn.addEventListener('click', () => timelineView.setZoom(timelineView.zoom * 1.4));
  els.tlZoomOut.addEventListener('click', () => timelineView.setZoom(timelineView.zoom / 1.4));
  els.tlZoomFit.addEventListener('click', () => timelineView.setZoom(1));
  els.tlShowSystem.addEventListener('change', () => timelineView.setShowSystem(els.tlShowSystem.checked));
  els.tlShowEdges.addEventListener('change', () => timelineView.setShowEdges(els.tlShowEdges.checked));

  window.addEventListener('keydown', (e) => {
    // Global Ctrl+K / Cmd+K works even inside editor textarea.
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      closeAllPopovers();
      commandPalette.toggle();
      return;
    }
    if (e.key === 'Escape') {
      if (hasOpenPopover()) {
        closeAllPopovers();
        return;
      }
      if (commandPalette.isOpen) {
        commandPalette.close();
        return;
      }
      if (helpModal.isOpen) {
        helpModal.close();
        return;
      }
      if (focusDrawer.isOpen()) {
        focusDrawer.close();
        state.focusedGoId = null;
        return;
      }
      if (state.zenMode) {
        state.zenMode = null;
        syncLayoutUI();
        requestAnimationFrame(() => rerenderVisibleCanvases(true));
        return;
      }
    }
    if (commandPalette.isOpen || helpModal.isOpen) return;
    if (e.target.tagName === 'TEXTAREA' || e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
    if (e.key === '?') {
      e.preventDefault();
      closeAllPopovers();
      helpModal.toggle();
      return;
    }
    if (e.code === 'Space') {
      e.preventDefault();
      state.playing ? pause() : play();
    } else if (e.key === 'ArrowRight') {
      stepEvent(1);
    } else if (e.key === 'ArrowLeft') {
      stepEvent(-1);
    } else if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key >= '1' && e.key <= '9') {
      const idx = Number(e.key) - 1;
      if (VIEW_ORDER[idx]) {
        e.preventDefault();
        switchView(VIEW_ORDER[idx].id);
      }
    }
  });
}

async function boot() {
  initTheme();
  bindControls();
  initSplitters();
  syncLayoutUI();
  updateRuntimePill();
  applyTranslations();

  try {
    const res = await fetch('/api/presets');
    state.presets = await res.json();
    renderPresetOptions();
    if (state.presets.length > 0) {
      selectPreset(state.presets[0].id, true);
    }
  } catch (err) {
    showToast(`Failed to load presets: ${err.message}`);
  }
}

boot();
