// Interactive Go Runtime Cheatsheet & Keyboard Shortcuts Modal (RU / EN).

import { isEn } from './i18n.js';

export class HelpModal {
  constructor() {
    this.isOpen = false;
    this.activeTab = 'gmp';
    this._mount();
    this._bind();
  }

  _mount() {
    this.backdrop = document.createElement('div');
    this.backdrop.className = 'modal-backdrop';
    this.backdrop.id = 'help-modal-backdrop';
    this.backdrop.hidden = true;
    this.backdrop.innerHTML = `<div class="help-modal" role="dialog" aria-modal="true" aria-label="GoScope Runtime Guide"></div>`;
    document.body.appendChild(this.backdrop);
    this.dialog = this.backdrop.querySelector('.help-modal');
  }

  _bind() {
    this.backdrop.addEventListener('mousedown', (e) => {
      if (e.target === this.backdrop) this.close();
    });
  }

  open(tab) {
    if (tab) this.activeTab = tab;
    this.isOpen = true;
    this.backdrop.hidden = false;
    this.render();
  }

  close() {
    this.isOpen = false;
    this.backdrop.hidden = true;
  }

  toggle() {
    if (this.isOpen) this.close();
    else this.open();
  }

  render() {
    const en = isEn();
    const tabs = [
      { id: 'gmp', label: en ? 'G-M-P Scheduler' : 'Планировщик G-M-P' },
      { id: 'gc', label: en ? 'Memory & GC' : 'Память и GC' },
      { id: 'escape', label: en ? 'Escape & -race' : 'Escape и -race' },
      { id: 'keys', label: en ? 'Shortcuts' : 'Клавиши' },
    ];

    let content = '';
    if (this.activeTab === 'gmp') {
      content = en
        ? `<div class="help-grid">
            <div class="help-card"><h3>G — Goroutine</h3><p>Lightweight user-space execution unit starting with a tiny growable stack (~2 KB). Thousands of goroutines multiplex onto a few OS threads.</p></div>
            <div class="help-card"><h3>M — Machine (OS Thread)</h3><p>Kernel thread executing Go code. When a goroutine blocks on a slow syscall, M detaches from P so another M can keep running Go code.</p></div>
            <div class="help-card"><h3>P — Logical Processor</h3><p>Context required to run Go code (controlled by <code>GOMAXPROCS</code>). Each P owns a local runqueue and caches memory spans (mcache).</p></div>
            <div class="help-card"><h3>Parking vs Blocking</h3><p>Waiting on a channel, <code>select</code>, <code>sync.Mutex</code>, or <code>time.Sleep</code> parks G off the CPU with zero OS thread waste until an <code>unblock</code> wakes it.</p></div>
          </div>`
        : `<div class="help-grid">
            <div class="help-card"><h3>G — Горутина</h3><p>Лёгкая единица исполнения со стартовым стеком ~2 КБ (растёт динамически). Тысячи G мультиплексируются поверх нескольких потоков ОС.</p></div>
            <div class="help-card"><h3>M — Поток ОС (Machine)</h3><p>Настоящий поток ядра. При долгом системном вызове (syscall) M открепляется от P, позволяя другому потоку продолжить выполнение Go-кода.</p></div>
            <div class="help-card"><h3>P — Логический процессор</h3><p>Контекст выполнения (количество задаёт <code>GOMAXPROCS</code>). Каждый P держит локальную очередь Runnable и локальный кэш аллокатора (mcache).</p></div>
            <div class="help-card"><h3>Парковка вместо простоя</h3><p>Ожидание канала, <code>select</code>, <code>sync.Mutex</code> или <code>time.Sleep</code> паркует горутину, освобождая процессор P для других задач до события <code>unblock</code>.</p></div>
          </div>`;
    } else if (this.activeTab === 'gc') {
      content = en
        ? `<div class="help-grid">
            <div class="help-card"><h3>Tri-Color Concurrent Mark</h3><p>Go uses a non-compacting, concurrent tri-color mark-sweep collector: <b>white</b> (candidate garbage), <b>grey</b> (reachable, children unchecked), <b>black</b> (live).</p></div>
            <div class="help-card"><h3>Heap Live vs GC Goal</h3><p>When live heap bytes approach <code>GC Goal</code> (roughly <code>live × (1 + GOGC/100)</code>), a new cycle starts. Lower <code>GOGC</code> trades more CPU for lower RAM.</p></div>
            <div class="help-card"><h3>STW &amp; Mark Assist</h3><p>Only brief <b>Stop-The-World</b> pauses toggle the write barrier. If allocations outpace background GC workers, allocating goroutines pay a tax via <b>GC Mark Assist</b>.</p></div>
            <div class="help-card"><h3>Incremental Sweep</h3><p>After Mark finishes, unmarked spans are reclaimed lazily as new allocations request memory pages.</p></div>
          </div>`
        : `<div class="help-grid">
            <div class="help-card"><h3>Трёхцветная маркировка</h3><p>Конкурентный mark-sweep сборщик Go раскрашивает объекты: <b>белые</b> (кандидаты на удаление), <b>серые</b> (живые, дети не проверены), <b>чёрные</b> (живые).</p></div>
            <div class="help-card"><h3>Heap Live и GC Goal</h3><p>Когда куча приближается к <code>GC Goal</code> (≈ <code>живые × (1 + GOGC/100)</code>), стартует цикл GC. Меньший <code>GOGC</code> экономит память ценой CPU.</p></div>
            <div class="help-card"><h3>STW и GC Mark Assist</h3><p>Короткие паузы <b>Stop-The-World</b> нужны лишь для включения/выключения барьера записи. При быстрых аллокациях горутины сами помогают GC в <b>Mark Assist</b>.</p></div>
            <div class="help-card"><h3>Инкрементальный Sweep</h3><p>После разметки непомеченные страницы возвращаются лениво по мере поступления новых аллокаций.</p></div>
          </div>`;
    } else if (this.activeTab === 'escape') {
      content = en
        ? `<div class="help-grid">
            <div class="help-card"><h3>Stack Allocation (<code>does not escape</code>)</h3><p>Values that stay within a function's lifetime live on its goroutine stack and vanish instantly when the function returns — zero GC cost.</p></div>
            <div class="help-card"><h3>Heap Escape (<code>escapes to heap</code>)</h3><p>Returning a pointer, storing into an interface (<code>any</code> / <code>fmt.Println</code>), capturing in a goroutine closure, or dynamic sizes push values to the GC-tracked heap.</p></div>
            <div class="help-card"><h3>Data Races (<code>-race</code>)</h3><p>Two goroutines accessing the same memory concurrently without a happens-before edge (mutex, channel, atomic) where at least one writes cause undefined behavior.</p></div>
            <div class="help-card"><h3>Goroutine Leaks</h3><p>A goroutine stuck waiting on a channel or mutex nobody will ever unblock lives until process exit. GoScope flags blocked non-main goroutines at teardown.</p></div>
          </div>`
        : `<div class="help-grid">
            <div class="help-card"><h3>Стек (<code>does not escape</code>)</h3><p>Значения, не выходящие за время жизни функции, выделяются прямо на стеке горутины и очищаются мгновенно при выходе — нулевая нагрузка на GC.</p></div>
            <div class="help-card"><h3>Побег в кучу (<code>escapes to heap</code>)</h3><p>Возврат указателя, передача в интерфейс (<code>fmt.Println</code>), захват замыканием в <code>go func</code> или слишком большой размер переводят объект в кучу под контроль GC.</p></div>
            <div class="help-card"><h3>Гонки данных (<code>-race</code>)</h3><p>Одновременный доступ двух горутин к одной ячейке памяти без синхронизации (мьютекс, канал, atomic), где хотя бы одна пишет. Включите <code>-race</code> для проверки.</p></div>
            <div class="help-card"><h3>Утечки горутин</h3><p>Горутина, навсегда заблокированная на канале или мьютексе, не освобождается сборщиком мусора. GoScope подсвечивает такие G к выходу из <code>main()</code>.</p></div>
          </div>`;
    } else {
      const rows = [
        ['Ctrl+Enter', en ? 'Compile & run code with real trace' : 'Скомпилировать и запустить код'],
        ['Ctrl+K / ⌘K', en ? 'Open Command Palette' : 'Открыть палитру команд'],
        ['Space', en ? 'Play / Pause trace playback' : 'Пуск / Пауза воспроизведения'],
        ['← / →', en ? 'Step previous / next event' : 'Предыдущее / следующее событие'],
        ['1 – 9', en ? 'Switch visualizer view tab' : 'Переключить вкладку визуализации'],
        ['Ctrl+/', en ? 'Toggle line comment in editor' : 'Закомментировать / раскомментировать строку'],
        ['Tab', en ? 'Insert tab indentation' : 'Вставить отступ (Tab)'],
        ['?', en ? 'Open / close this guide' : 'Открыть / закрыть эту справку'],
        ['Esc', en ? 'Close modal or exit Zen Mode' : 'Закрыть окно или выйти из Zen-режима'],
      ];
      content = `<table class="data-table help-keys-table"><tbody>
        ${rows.map(([k, desc]) => `<tr><td><kbd class="help-kbd mono">${k}</kbd></td><td>${desc}</td></tr>`).join('')}
      </tbody></table>`;
    }

    this.dialog.innerHTML = `
      <div class="help-head">
        <div>
          <h2 class="panel-title" style="margin:0;font-size:14.5px;">${en ? 'GoScope Runtime Reference' : 'Шпаргалка по рантайму Go и GoScope'}</h2>
          <div style="font-size:11.5px;color:var(--ink-muted);">${en ? 'Go 1.24 scheduler, garbage collector, escape analysis & shortcuts' : 'Планировщик Go 1.24, сборщик мусора, анализ побега и горячие клавиши'}</div>
        </div>
        <button type="button" class="btn btn-sm btn-icon" id="help-close-btn" aria-label="Close">✕</button>
      </div>
      <div class="help-tabs">
        ${tabs.map((tb) => `<button type="button" class="tab-btn ${this.activeTab === tb.id ? 'active' : ''}" data-help-tab="${tb.id}">${tb.label}</button>`).join('')}
      </div>
      <div class="help-body">${content}</div>
    `;

    this.dialog.querySelector('#help-close-btn')?.addEventListener('click', () => this.close());
    this.dialog.querySelectorAll('[data-help-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.activeTab = btn.dataset.helpTab;
        this.render();
      });
    });
  }
}
