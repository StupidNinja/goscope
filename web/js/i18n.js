// Bilingual RU / EN UI dictionary and helpers for GoScope.

const STORAGE_KEY = 'goscope-lang';

let currentLang = localStorage.getItem(STORAGE_KEY) || 'ru';
if (currentLang !== 'ru' && currentLang !== 'en') currentLang = 'ru';

const DICT = {
  ru: {
    brandSub: 'Песочница Go · рантайм вживую',
    presetLabel: 'Пример',
    fmtBtn: 'Форматировать',
    runBtn: 'Запустить',
    runningBtn: 'Запуск…',
    compiling: 'Компиляция…',
    compilingRace: 'Компиляция (-race)…',
    drawerOutput: 'Вывод',
    drawerEscape: 'Побег',
    drawerRace: 'Гонки',
    drawerErrors: 'Ошибки',
    guideMenu: 'Шпаргалка Go',
    langMenu: 'Язык',
    themeMenu: 'Тема',
    fontMenu: 'Шрифт кода',
    moreViews: 'Ещё',
    pbPlay: '▶',
    pbPause: '❚❚',
    statusIdle: 'Ожидание',
    statusPlaying: 'Идёт',
    statusPaused: 'Пауза',
    statusSTW: 'STW',
    statusError: 'Ошибка',
    viewGMP: 'G-M-P',
    viewTimeline: 'Gantt',
    viewGraph: 'Граф горутин',
    viewGC: 'Память',
    viewFlame: 'Профиль',
    viewInspector: 'Горутины',
    viewCompare: 'Сравнение A/B',
    viewChallenges: 'Практикум',
    pinRunBtn: 'Pin A',
    splitBtn: '⊞ Сплит',
    splitExitBtn: '⊟ Один экран',
    restoreDraftBtn: '↺ Черновик',
    customDraftLabel: 'Пользовательский черновик (автосохранение)',
    toastDraftRestored: 'Пользовательский черновик восстановлен',
    cmdPlaceholder: 'Поиск команды, примера, практикума или настройки…',
    cmdEmpty: 'Ничего не найдено',
    tlZoom: 'Масштаб',
    tlFit: 'Весь интервал',
    tlShowSys: 'Системные',
    tlShowEdges: 'Стрелки',
    toastFmt: 'Код отформатирован (gofmt)',
    toastPinned: 'Текущий прогон закреплён как Эталон A',
    toastCleared: 'Эталон A сброшен',
    toastRunFirst: 'Сначала выполните запуск кода',
    traceStartCaption: 'Начало трассировки программы',
    noStdout: 'Программа завершилась без вывода в stdout.',
    noEscape: 'Компилятор не выдал заметок escape analysis для этого кода.',
    raceDisabled: 'Детектор гонок отключён. Включите <code>-race</code> в настройках рантайма сверху и запустите код.',
    raceClean: '✓ Гонок данных не обнаружено (<code>go build -race</code>).',
    noErrors: 'Ошибок компиляции и выполнения нет.',
    fixErrorsCaption: 'Исправьте ошибки компиляции и нажмите «Запустить».',
    lineRef: 'стр.',
  },
  en: {
    brandSub: 'Go Sandbox · live runtime',
    presetLabel: 'Preset',
    fmtBtn: 'Format',
    runBtn: 'Run',
    runningBtn: 'Running…',
    compiling: 'Compiling…',
    compilingRace: 'Compiling (-race)…',
    drawerOutput: 'Output',
    drawerEscape: 'Escape',
    drawerRace: 'Races',
    drawerErrors: 'Errors',
    guideMenu: 'Runtime Guide',
    langMenu: 'Language',
    themeMenu: 'Theme',
    fontMenu: 'Editor font',
    moreViews: 'More',
    pbPlay: '▶',
    pbPause: '❚❚',
    statusIdle: 'Idle',
    statusPlaying: 'Playing',
    statusPaused: 'Paused',
    statusSTW: 'STW',
    statusError: 'Error',
    viewGMP: 'G-M-P',
    viewTimeline: 'Gantt',
    viewGraph: 'Goroutine Graph',
    viewGC: 'Memory',
    viewFlame: 'Flamegraph',
    viewInspector: 'Goroutines',
    viewCompare: 'A/B Compare',
    viewChallenges: 'Challenges',
    pinRunBtn: 'Pin A',
    splitBtn: '⊞ Split',
    splitExitBtn: '⊟ Single',
    restoreDraftBtn: '↺ Draft',
    customDraftLabel: 'Custom draft (autosaved)',
    toastDraftRestored: 'Custom draft restored',
    cmdPlaceholder: 'Search commands, presets, challenges, or settings…',
    cmdEmpty: 'No matching commands',
    tlZoom: 'Zoom',
    tlFit: 'Fit all',
    tlShowSys: 'System',
    tlShowEdges: 'Arrows',
    toastFmt: 'Formatted with gofmt',
    toastPinned: 'Current run pinned as Baseline A',
    toastCleared: 'Baseline A cleared',
    toastRunFirst: 'Run code first',
    traceStartCaption: 'Start of program execution trace',
    noStdout: 'Program exited with no stdout output.',
    noEscape: 'No compiler escape analysis diagnostics for this code.',
    raceDisabled: 'Race detector is off. Enable <code>-race</code> in the runtime pill above and run again.',
    raceClean: '✓ No data races detected (<code>go build -race</code>).',
    noErrors: 'No compilation or runtime errors.',
    fixErrorsCaption: 'Fix compilation errors and click Run.',
    lineRef: 'line',
  },
};

const PRESET_EN = {
  'worker-pool': {
    title: 'Worker Pool & Channels',
    desc: '4 workers pull jobs from a channel and send results back. Watch goroutine spawns, channel blocks, and wakeup arrows.',
  },
  'gc-cycles': {
    title: 'Garbage Collector (GC) & Heap Growth',
    desc: 'Wave allocations with partial retention trigger real tri-color GC cycles with Concurrent Mark, STW, and Sweep phases.',
  },
  'gmp-scheduler': {
    title: 'G-M-P Scheduler (CPU vs Sleep)',
    desc: 'Mix of CPU-bound prime counters and sleeping goroutines. Switch GOMAXPROCS between 1 and 4 to see parallelism!',
  },
  'mutex-contention': {
    title: 'Mutex (sync.Mutex) & WaitGroup',
    desc: '5 goroutines contend on a shared ledger protected by sync.Mutex, revealing lock wait queues and handoffs.',
  },
  'select-context': {
    title: 'Select, Timers & Context Cancellation',
    desc: 'Parallel search across 4 mirrors coordinated with context.WithTimeout and select.',
  },
  'escape-analysis': {
    title: 'Stack vs Heap (Escape Analysis)',
    desc: 'Compare stack-allocated structs against values escaping to the heap via pointers and interfaces.',
  },
  'pipeline-leak': {
    title: 'Channel Pipeline & Goroutine Leak',
    desc: 'Consumer reads only 3 items and exits early while upstream stages block forever — flagged by the Leak Detector.',
  },
  'data-race': {
    title: 'Data Race Detector (-race)',
    desc: '4 goroutines increment a shared counter without synchronization. -race catches and highlights conflicting accesses.',
  },
  'trace-regions': {
    title: 'Tasks & Regions (runtime/trace)',
    desc: 'Concurrent order pipeline annotated with trace.NewTask, trace.WithRegion, and trace.Logf — rendered directly on the Gantt timeline and inspector.',
  },
};

export function getLang() {
  return currentLang;
}

export function isEn() {
  return currentLang === 'en';
}

export function setLang(lang) {
  if (lang !== 'ru' && lang !== 'en') return;
  currentLang = lang;
  localStorage.setItem(STORAGE_KEY, lang);
  document.documentElement.lang = lang;
}

export function t(key) {
  return (DICT[currentLang] && DICT[currentLang][key]) || DICT.ru[key] || key;
}

export function presetTitle(preset) {
  if (currentLang === 'en' && PRESET_EN[preset.id]) {
    return PRESET_EN[preset.id].title;
  }
  return preset.title;
}

export function presetDesc(preset) {
  if (currentLang === 'en' && PRESET_EN[preset.id]) {
    return PRESET_EN[preset.id].desc;
  }
  return preset.description;
}

export function escapeExplanation(note) {
  if (currentLang !== 'en') return note.explanationRu;
  if (note.raw.includes('escapes to heap')) return 'Escapes to the heap — tracked by the garbage collector.';
  if (note.raw.includes('moved to heap')) return 'Moved to the heap — reference outlives the stack frame.';
  if (note.raw.includes('leaking param')) return 'Parameter escapes function scope.';
  if (note.raw.includes('does not escape')) return 'Stays on the stack — zero GC overhead.';
  if (note.raw.includes('inline')) return 'Inlined by the compiler to eliminate call overhead.';
  return note.explanationRu;
}

export function formatBytesLocale(b) {
  const units = currentLang === 'en' ? ['B', 'KB', 'MB'] : ['Б', 'КБ', 'МБ'];
  if (!b || b <= 0) return `0 ${units[0]}`;
  if (b < 1024) return `${b} ${units[0]}`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} ${units[1]}`;
  return `${(b / (1024 * 1024)).toFixed(2)} ${units[2]}`;
}

export function formatMsLocale(ns) {
  const unit = currentLang === 'en' ? 'ms' : 'мс';
  return `${(ns / 1e6).toFixed(2)} ${unit}`;
}
