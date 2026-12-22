// Live G-M-P Scheduler & Garbage Collector stage renderer at timestamp tNs.

function escapeHtml(s) {
  return String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

export function formatBytes(b) {
  if (!b || b <= 0) return '0 Б';
  if (b < 1024) return `${b} Б`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} КБ`;
  return `${(b / (1024 * 1024)).toFixed(2)} МБ`;
}

export function formatMs(ns) {
  return `${(ns / 1e6).toFixed(2)} мс`;
}

function findSpanAt(spans, tNs) {
  if (!spans || spans.length === 0) return null;
  let lo = 0;
  let hi = spans.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const sp = spans[mid];
    if (tNs < sp.startNs) {
      hi = mid - 1;
    } else if (tNs >= sp.endNs) {
      lo = mid + 1;
    } else {
      return sp;
    }
  }
  return null;
}

export function getMemSampleAt(samples, tNs) {
  if (!samples || samples.length === 0) return null;
  let lo = 0;
  let hi = samples.length - 1;
  let ans = samples[0];
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (samples[mid].timeNs <= tNs) {
      ans = samples[mid];
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

function classifyWaitBucket(reason) {
  const r = reason || '';
  if (r.includes('chan') || r.includes('select')) return 'chan';
  if (r.includes('Mutex') || r.includes('mutex') || r.includes('WaitGroup') || r.includes('Cond')) return 'mutex';
  return 'sleep';
}

function shortReasonLabel(reason) {
  if (!reason) return 'ожидание';
  const map = {
    'chan receive': 'chan <-',
    'chan send': '<- chan',
    'select': 'select',
    'sync.Mutex.Lock': 'Mutex',
    'sync mutex lock': 'Mutex',
    'sync.WaitGroup.Wait': 'WaitGroup',
    'sleep': 'Sleep',
    'preempted': 'вытеснена',
  };
  return map[reason] || reason;
}

export function getActiveLinesAt(trace, tNs) {
  if (!trace) return [];
  const lines = new Set();
  for (const g of trace.goroutines) {
    if (g.isSystem) continue;
    const sp = findSpanAt(g.spans, tNs);
    if (sp && (sp.state === 'running' || sp.state === 'gc_assist') && sp.file === 'main.go' && sp.line > 0) {
      lines.add(sp.line);
    }
  }
  return Array.from(lines);
}

export function renderGMPStage(root, trace, tNs, memSummary, callbacks) {
  if (!trace) {
    root.innerHTML = `<div class="empty-state">Запустите код, чтобы увидеть живое состояние планировщика G-M-P и сборщика мусора.</div>`;
    return;
  }

  const numProcs = Math.max(1, trace.numProcs || 1);
  const procActive = new Map();
  for (let p = 0; p < numProcs; p++) {
    procActive.set(p, null);
  }
  for (const ps of trace.procSpans || []) {
    if (tNs >= ps.startNs && tNs < ps.endNs) {
      procActive.set(ps.proc, ps);
    } else if (ps.startNs > tNs) {
      break;
    }
  }

  const activeSTW = (trace.gcPhases || []).find((p) => p.kind === 'stw' && tNs >= p.startNs && tNs <= p.endNs);
  const activeMark = (trace.gcPhases || []).find((p) => p.kind === 'mark' && tNs >= p.startNs && tNs <= p.endNs);
  const activeSweep = (trace.gcPhases || []).find((p) => p.kind === 'sweep' && tNs >= p.startNs && tNs <= p.endNs);
  const activeAssists = (trace.gcPhases || []).filter((p) => p.kind === 'assist' && tNs >= p.startNs && tNs <= p.endNs);

  const runnable = [];
  const waitChan = [];
  const waitMutex = [];
  const waitSleep = [];
  const syscalls = [];
  const leaked = [];

  for (const g of trace.goroutines || []) {
    if (g.leaked && tNs >= trace.durationNs * 0.92) {
      leaked.push(g);
    }
    if (g.isSystem && !g.isGCWorker) continue;
    const sp = findSpanAt(g.spans, tNs);
    if (!sp) continue;
    const item = { g, sp };
    if (sp.state === 'runnable') {
      runnable.push(item);
    } else if (sp.state === 'waiting') {
      const bucket = classifyWaitBucket(sp.reason);
      if (bucket === 'chan') waitChan.push(item);
      else if (bucket === 'mutex') waitMutex.push(item);
      else waitSleep.push(item);
    } else if (sp.state === 'syscall') {
      syscalls.push(item);
    }
  }

  const mem = getMemSampleAt(trace.memSamples, tNs);
  const heapLive = mem ? mem.HeapLive || mem.heapLive || 0 : 0;
  const heapGoal = mem ? mem.HeapGoal || mem.heapGoal || 0 : 0;
  const heapMax = Math.max(heapLive, heapGoal, 1) * 1.15;
  const fillPct = Math.min(100, (heapLive / heapMax) * 100);
  const goalPct = heapGoal > 0 ? Math.min(99, (heapGoal / heapMax) * 100) : 0;
  const highPressure = heapGoal > 0 && heapLive >= heapGoal * 0.85;

  // Build recent causal edges around tNs.
  const recentEdges = (trace.edges || [])
    .filter((e) => e.timeNs <= tNs)
    .slice(-5)
    .reverse();

  // Build contextual Russian runtime explainer.
  let explainerHtml = '';
  if (activeSTW) {
    explainerHtml = `<strong>Пауза Stop-The-World (STW):</strong> рантайм временно остановил все пользовательские горутины (${escapeHtml(activeSTW.name)}), чтобы безопасно переключить фазу барьера записи сборщика мусора.`;
  } else if (activeMark && activeAssists.length > 0) {
    explainerHtml = `<strong>GC Mark + Mark Assist:</strong> куча быстро растёт во время конкурентной маркировки, поэтому горутина G${activeAssists[0].goId} временно помогает GC размечать живые объекты.`;
  } else if (activeMark) {
    explainerHtml = `<strong>Конкурентная маркировка (Concurrent Mark):</strong> GC обходит граф указателей параллельно с вашим кодом, помечая живые объекты (белый → серый → чёрный).`;
  } else if (activeSweep) {
    explainerHtml = `<strong>Инкрементальная очистка (Sweep):</strong> рантайм лениво возвращает свободные блоки памяти из предыдущего цикла GC по мере новых аллокаций.`;
  } else if (leaked.length > 0) {
    explainerHtml = `<strong>Обнаружена возможная утечка горутин (${leaked.length}):</strong> к концу выполнения пользовательские горутины всё ещё заблокированы и не завершились. Откройте вкладку «Горутины и события».`;
  } else if (waitMutex.length > 0) {
    explainerHtml = `<strong>Конкуренция за синхронизацию:</strong> ${waitMutex.length} горут. ожидают мьютекс/WaitGroup, освободив процессор P для других готовых задач.`;
  } else if (waitChan.length > 0) {
    explainerHtml = `<strong>Блокировка на каналах:</strong> ${waitChan.length} горут. припаркованы в ожидании чтения/записи канала — они не тратят CPU и проснутся по событию unblock.`;
  } else if (runnable.length > 0) {
    explainerHtml = `<strong>Очередь Runnable (${runnable.length}):</strong> готовые к работе горутины ждут свободный логический процессор P. Увеличьте <code>GOMAXPROCS</code>, чтобы увидеть параллельное выполнение.`;
  } else {
    explainerHtml = `<strong>Спокойный режим G-M-P:</strong> горутины (G) мультиплексируются на потоки ОС (M) через логические процессоры (P). Нажимайте <code>▶</code> или двигайте ползунок, чтобы разбирать каждый переход.`;
  }

  // Build P slot cards.
  const procCards = [];
  for (let p = 0; p < numProcs; p++) {
    const ps = procActive.get(p);
    let slotCls = 'proc-slot';
    if (activeSTW) slotCls += ' stw';
    else if (ps && ps.isGCAssist) slotCls += ' assist';
    else if (ps) slotCls += ' busy';

    let body = `<div class="proc-idle-label">Свободен (ищет G в очереди)</div>`;
    let mBadge = 'M —';
    if (ps) {
      mBadge = `M${ps.thread}`;
      const roleLabel = ps.isGCAssist
        ? 'GC Mark Assist'
        : ps.isGCWorker
          ? 'GC Background Worker'
          : ps.isSystem
            ? 'Системная G'
            : 'Пользовательская G';
      body = `
        <div class="proc-g-chip">
          <span class="g-name-strong">${escapeHtml(ps.goName)}</span>
          <span class="g-meta-line">${escapeHtml(roleLabel)}</span>
        </div>`;
    } else if (activeSTW) {
      body = `<div class="g-meta-line" style="color:var(--rt-gc-stw);font-weight:600">Приостановлен (STW)</div>`;
    }

    procCards.push(`
      <div class="${slotCls}" ${ps ? `data-seek-g="${ps.goId}"` : ''} style="${ps ? 'cursor:pointer' : ''}">
        <div class="proc-slot-head">
          <span>P${p}</span>
          <span class="proc-m-badge">${mBadge}</span>
        </div>
        ${body}
      </div>
    `);
  }

  const renderChip = (item, cls, extra) => {
    const g = item.g;
    const tip = `${g.name}${extra ? ' · ' + extra : ''}`;
    const lineAttr = item.sp.file === 'main.go' && item.sp.line ? `data-jump-line="${item.sp.line}"` : '';
    return `<button type="button" class="g-chip ${cls}" data-seek-g="${g.id}" ${lineAttr} title="${escapeHtml(tip)}">
      <span>G${g.id}</span>
      ${extra ? `<span style="opacity:0.75">${escapeHtml(extra)}</span>` : ''}
    </button>`;
  };

  const renderPool = (items, cls, emptyText, withReason) => {
    if (items.length === 0) return `<div class="pool-empty">${emptyText}</div>`;
    const visible = items.slice(0, 14);
    const more = items.length - visible.length;
    return `<div class="chip-pool">
      ${visible.map((it) => renderChip(it, cls, withReason ? shortReasonLabel(it.sp.reason) : '')).join('')}
      ${more > 0 ? `<span class="g-chip">+${more}</span>` : ''}
    </div>`;
  };

  const gCountAtT = (mem && mem.numGoroutine) ? mem.numGoroutine : (trace.goroutines || []).filter((g) => !g.isSystem && tNs >= g.startNs && (!g.exited || tNs <= g.endNs)).length;

  root.innerHTML = `
    ${activeSTW ? `
      <div class="stw-banner">
        <span>⚠ STOP-THE-WORLD: ${escapeHtml(activeSTW.name)}</span>
        <span class="mono tabular">${formatMs(activeSTW.endNs - activeSTW.startNs)}</span>
      </div>
    ` : ''}

    <div class="stage-grid">
      <!-- Left column: Processors & Queues -->
      <div style="display:flex;flex-direction:column;gap:12px;">
        <div class="panel-surface">
          <div class="panel-title-row">
            <h2 class="panel-title">Логические процессоры (P) и потоки ОС (M)</h2>
            <span class="panel-subtitle">GOMAXPROCS=${numProcs}</span>
          </div>
          <div class="procs-grid">${procCards.join('')}</div>
        </div>

        <div class="panel-surface">
          <div class="panel-title-row">
            <h2 class="panel-title">Очередь Runnable и ожидания</h2>
            <span class="panel-subtitle">Активных G ≈ ${gCountAtT}</span>
          </div>

          <div class="pool-group">
            <div class="pool-group-label">Runnable — готовы к запуску (${runnable.length})</div>
            ${renderPool(runnable, 'runnable', 'Очередь пуста', false)}
          </div>

          <div class="pool-group">
            <div class="pool-group-label">Wait: каналы и select (${waitChan.length})</div>
            ${renderPool(waitChan, 'chan', 'Нет ожидающих каналов', true)}
          </div>

          <div class="pool-group">
            <div class="pool-group-label">Wait: Mutex / WaitGroup (${waitMutex.length})</div>
            ${renderPool(waitMutex, 'mutex', 'Нет блокировок синхронизации', true)}
          </div>

          <div class="pool-group">
            <div class="pool-group-label">Wait: Sleep и Syscall (${waitSleep.length + syscalls.length})</div>
            ${(waitSleep.length + syscalls.length) === 0
              ? '<div class="pool-empty">Нет спящих или syscall горутин</div>'
              : `<div class="chip-pool">
                  ${waitSleep.slice(0, 10).map((it) => renderChip(it, 'sleep', shortReasonLabel(it.sp.reason))).join('')}
                  ${syscalls.slice(0, 6).map((it) => renderChip(it, 'syscall', 'syscall')).join('')}
                </div>`
            }
          </div>

          ${leaked.length > 0 ? `
            <div class="pool-group">
              <div class="pool-group-label" style="color:var(--rt-gc-stw)">⚠ Возможная утечка горутин (${leaked.length})</div>
              <div class="chip-pool">
                ${leaked.map((g) => `<button type="button" class="g-chip leaked" data-open-inspector="1">G${g.id} · ${escapeHtml(g.entryFunc || 'goroutine')}</button>`).join('')}
              </div>
            </div>
          ` : ''}
        </div>
      </div>

      <!-- Right column: Heap & GC chamber + Causal feed -->
      <div style="display:flex;flex-direction:column;gap:12px;">
        <div class="panel-surface">
          <div class="panel-title-row">
            <h2 class="panel-title">Куча (Heap) и сборщик мусора (GC)</h2>
            <span class="panel-subtitle">Циклов GC: ${memSummary?.numGC ?? (trace.gcCycles?.length || 0)}</span>
          </div>

          <div class="heap-bar-wrap" title="Живая куча относительно порога GC Goal">
            <div class="heap-bar-fill ${highPressure ? 'high' : ''}" style="width:${fillPct.toFixed(1)}%"></div>
            ${goalPct > 0 ? `<div class="heap-goal-line" style="left:${goalPct.toFixed(1)}%" title="GC Goal"></div>` : ''}
          </div>

          <div class="heap-metrics-row tabular">
            <span>Heap Live: <b>${formatBytes(heapLive)}</b></span>
            <span style="color:var(--rt-gc-stw)">Goal: <b>${formatBytes(heapGoal)}</b></span>
          </div>

          <div class="gc-phase-strip">
            <div class="gc-step ${activeSTW ? 'active-stw' : ''}">1. STW Setup/Term</div>
            <div class="gc-step ${activeMark ? 'active-mark' : ''}">2. Concurrent Mark</div>
            <div class="gc-step ${activeSweep ? 'active-sweep' : ''}">3. Inc. Sweep</div>
          </div>

          <div class="explainer-box" style="margin-top:10px;">
            ${explainerHtml}
          </div>
        </div>

        <div class="panel-surface">
          <div class="panel-title-row">
            <h2 class="panel-title">Последние переходы (spawn / unblock)</h2>
            <span class="panel-subtitle">до ${formatMs(tNs)}</span>
          </div>
          ${recentEdges.length === 0
            ? `<div class="pool-empty">Переместите ползунок вперёд, чтобы увидеть связи между горутинами.</div>`
            : `<div class="edges-feed">
                ${recentEdges.map((e) => `
                  <div class="edge-row" data-seek-ns="${e.timeNs}" ${e.file === 'main.go' && e.line ? `data-jump-line="${e.line}"` : ''}>
                    <div style="display:flex;align-items:center;gap:6px;min-width:0;">
                      <span class="edge-kind ${e.kind}">${e.kind === 'spawn' ? 'go' : 'wake'}</span>
                      <span class="mono" style="white-space:nowrap;">G${e.fromG} → G${e.toG}</span>
                      ${e.reason ? `<span style="color:var(--ink-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(e.reason)}</span>` : ''}
                    </div>
                    <span class="mono tabular" style="color:var(--ink-muted);flex-shrink:0;">${formatMs(e.timeNs)}</span>
                  </div>
                `).join('')}
              </div>`
          }
        </div>
      </div>
    </div>

    <div class="stage-legend">
      <span class="legend-item"><span class="legend-swatch" style="background:var(--rt-running)"></span>Выполняется (Running)</span>
      <span class="legend-item"><span class="legend-swatch" style="background:var(--rt-runnable)"></span>В очереди (Runnable)</span>
      <span class="legend-item"><span class="legend-swatch" style="background:var(--rt-wait-chan)"></span>Канал/select</span>
      <span class="legend-item"><span class="legend-swatch" style="background:var(--rt-wait-mutex)"></span>Mutex/WG</span>
      <span class="legend-item"><span class="legend-swatch" style="background:var(--rt-gc-assist)"></span>GC Mark Assist</span>
      <span class="legend-item"><span class="legend-swatch" style="background:var(--rt-gc-stw)"></span>STW / GC Goal</span>
    </div>
  `;

  root.querySelectorAll('[data-seek-ns]').forEach((el) => {
    el.addEventListener('click', () => {
      const ns = Number(el.dataset.seekNs);
      const ln = Number(el.dataset.jumpLine || 0);
      if (callbacks.onSeek) callbacks.onSeek(ns, ln);
    });
  });

  root.querySelectorAll('[data-jump-line]').forEach((el) => {
    if (el.dataset.seekNs) return;
    el.addEventListener('click', () => {
      const ln = Number(el.dataset.jumpLine || 0);
      if (ln > 0 && callbacks.onJumpLine) callbacks.onJumpLine(ln);
    });
  });

  root.querySelectorAll('[data-open-inspector]').forEach((el) => {
    el.addEventListener('click', () => {
      if (callbacks.onSwitchView) callbacks.onSwitchView('inspector');
    });
  });
}
