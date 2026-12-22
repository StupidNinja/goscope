// Interactive Go Runtime Challenges: hands-on exercises automatically graded
// against real Go 1.24 traces, escape analysis diagnostics, and the -race detector.

import { isEn } from './i18n.js';

function escapeHtml(s) {
  return String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

const SOLVED_KEY = 'goscope-solved-challenges';

export const CHALLENGES = [
  {
    id: 'fix-leak',
    goMaxProcs: 2,
    goGC: 100,
    race: false,
    titleRu: '1. Устраните утечку горутин в конвейере',
    titleEn: '1. Fix the Channel Pipeline Goroutine Leak',
    goalRu: 'Потребитель читает только 3 числа и выходит. Сделайте так, чтобы горутины generator и square корректно завершались (0 утечек), а программа по-прежнему выводила квадраты 1, 4 и 9.',
    goalEn: 'The consumer reads only 3 items and returns early. Ensure both generator and square goroutines exit cleanly (0 leaks) while still printing squares 1, 4, and 9.',
    hintRu: 'Передайте context.Context (context.WithCancel) или канал done <-chan struct{} в generator и square и используйте select при отправке в out.',
    hintEn: 'Pass a context.Context (context.WithCancel) or a done <-chan struct{} channel into generator and square, and use select around channel sends.',
    starterCode: `package main

import (
	"fmt"
	"time"
)

// ЗАДАЧА: исправьте утечку горутин (0 утечек к выходу из main),
// сохранив вывод первых трёх квадратов: 1, 4, 9.
func generator() <-chan int {
	out := make(chan int)
	go func() {
		defer close(out)
		for i := 1; i <= 10; i++ {
			out <- i
		}
	}()
	return out
}

func square(in <-chan int) <-chan int {
	out := make(chan int)
	go func() {
		defer close(out)
		for n := range in {
			out <- n * n
		}
	}()
	return out
}

func main() {
	nums := generator()
	squares := square(nums)

	for i := 0; i < 3; i++ {
		fmt.Println(<-squares)
		time.Sleep(5 * time.Millisecond)
	}
	time.Sleep(15 * time.Millisecond)
}
`,
    verify(resp) {
      const en = isEn();
      const checks = [];
      const okRun = Boolean(resp?.ok && !resp?.compileError && !resp?.panic);
      checks.push({
        pass: okRun,
        text: en ? 'Program compiles and exits without panic' : 'Код компилируется и завершается без паники',
      });

      const out = (resp?.stdout || '').trim().split(/\s+/);
      const has149 = out.includes('1') && out.includes('4') && out.includes('9');
      checks.push({
        pass: has149,
        text: en ? 'Stdout contains squares 1, 4, and 9' : 'Вывод содержит квадраты 1, 4 и 9',
      });

      const userGs = (resp?.trace?.goroutines || []).filter((g) => !g.isSystem);
      const spawnedWorkers = userGs.length >= 3;
      checks.push({
        pass: spawnedWorkers,
        text: en ? 'Pipeline still uses concurrent goroutines (≥ 3 user G)' : 'Конвейер по-прежнему использует горутины (≥ 3 польз. G)',
      });

      const leaks = userGs.filter((g) => g.leaked).length;
      checks.push({
        pass: okRun && leaks === 0,
        text: en ? `Zero leaked goroutines (detected: ${leaks})` : `Ноль утечек горутин (обнаружено: ${leaks})`,
      });
      return checks;
    },
  },
  {
    id: 'fix-race',
    goMaxProcs: 2,
    goGC: 100,
    race: true,
    titleRu: '2. Исправьте гонку данных (Data Race)',
    titleEn: '2. Eliminate the Data Race (-race)',
    goalRu: '4 горутины параллельно увеличивают общий счётчик. Добейтесь ровно 0 гонок при включённом флаге -race и итогового вывода 4000.',
    goalEn: '4 goroutines increment a shared counter concurrently. Achieve 0 data races with -race enabled and print the exact final value 4000.',
    hintRu: 'Защитите инкремент через sync.Mutex (mu.Lock() / mu.Unlock()) либо замените int на atomic.Int64 (counter.Add(1)).',
    hintEn: 'Protect the increment with sync.Mutex (mu.Lock / mu.Unlock) or use sync/atomic.Int64 (counter.Add(1)).',
    starterCode: `package main

import (
	"fmt"
	"sync"
)

// ЗАДАЧА: устраните гонку данных (0 гонок с флагом -race)
// и добейтесь стабильного вывода числа 4000.
func main() {
	counter := 0
	var wg sync.WaitGroup

	for w := 1; w <= 4; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := 0; i < 1000; i++ {
				counter++
			}
		}()
	}

	wg.Wait()
	fmt.Println(counter)
}
`,
    verify(resp) {
      const en = isEn();
      const checks = [];
      const okRun = Boolean(resp?.ok && !resp?.compileError && !resp?.panic);
      checks.push({
        pass: okRun,
        text: en ? 'Program compiles and exits cleanly' : 'Код компилируется и завершается без ошибок',
      });
      checks.push({
        pass: Boolean(resp?.raceEnabled),
        text: en ? 'Executed with -race detector enabled' : 'Запуск выполнен с включённым детектором -race',
      });
      const races = (resp?.raceFindings || []).length;
      checks.push({
        pass: Boolean(resp?.raceEnabled) && races === 0,
        text: en ? `Zero data races reported (detected: ${races})` : `Ноль гонок данных (обнаружено: ${races})`,
      });
      const has4000 = /\b4000\b/.test(resp?.stdout || '');
      checks.push({
        pass: has4000,
        text: en ? 'Stdout prints exact total 4000' : 'В stdout выведено точное значение 4000',
      });
      const userGs = (resp?.trace?.goroutines || []).filter((g) => !g.isSystem);
      checks.push({
        pass: userGs.length >= 5,
        text: en ? 'Still runs 4 worker goroutines concurrently' : 'По-прежнему запускаются 4 параллельные горутины',
      });
      return checks;
    },
  },
  {
    id: 'zero-heap-escape',
    goMaxProcs: 2,
    goGC: 100,
    race: false,
    titleRu: '3. Оставьте структуру на стеке (Escape Analysis)',
    titleEn: '3. Keep Allocations on the Stack (Escape Analysis)',
    goalRu: 'Функция buildVec сейчас возвращает *Vec, из-за чего каждая структура убегает в кучу (moved to heap: v). Перепишите buildVec и цикл так, чтобы внутри buildVec было 0 побегов в кучу, а итоговая сумма осталась равна 37507500.',
    goalEn: 'buildVec currently returns *Vec, forcing v onto the heap. Refactor buildVec and the caller so buildVec causes 0 heap escapes while still printing sum 37507500.',
    hintRu: 'Возвращайте Vec по значению (func buildVec(i int64) Vec), чтобы структура оставалась в стек-фрейме без аллокаций в куче.',
    hintEn: 'Return Vec by value (func buildVec(i int64) Vec) instead of a pointer *Vec so the struct stays on the stack.',
    starterCode: `package main

import "fmt"

type Vec struct {
	X, Y int64
}

//go:noinline
func buildVec(i int64) *Vec {
	v := Vec{X: i, Y: i * 2}
	return &v // Убегает в кучу! Исправьте сигнатуру и возврат.
}

func main() {
	var total int64
	for i := int64(1); i <= 5000; i++ {
		v := buildVec(i)
		total += v.X + v.Y
	}
	// Не меняйте формат вывода суммы (fmt.Println печатает в кучу сам по себе — мы проверяем только строки до main)
	fmt.Println(total)
}
`,
    verify(resp, code) {
      const en = isEn();
      const checks = [];
      const okRun = Boolean(resp?.ok && !resp?.compileError && !resp?.panic);
      checks.push({
        pass: okRun,
        text: en ? 'Program compiles and runs cleanly' : 'Код компилируется и выполняется без ошибок',
      });

      const hasBuildVec = /func\s+buildVec\s*\(/.test(code || '');
      checks.push({
        pass: hasBuildVec,
        text: en ? 'Function buildVec is still defined and called' : 'Функция buildVec сохранена в коде',
      });

      // Find line where func main() starts so fmt.Println heap escape in main doesn't penalize buildVec.
      const lines = (code || '').split('\n');
      let mainLine = lines.length + 1;
      lines.forEach((l, idx) => {
        if (/^func\s+main\s*\(/.test(l.trim())) mainLine = idx + 1;
      });
      const heapBeforeMain = (resp?.escapeNotes || []).filter((n) => n.kind === 'heap' && n.line < mainLine);

      checks.push({
        pass: okRun && heapBeforeMain.length === 0,
        text: en
          ? `Zero heap escapes in buildVec (detected: ${heapBeforeMain.length})`
          : `Ноль побегов в кучу в buildVec (обнаружено: ${heapBeforeMain.length})`,
      });

      // Sum of (i + 2i) = 3 * (5000 * 5001 / 2) = 37507500
      const hasSum = /\b37507500\b/.test(resp?.stdout || '');
      checks.push({
        pass: hasSum,
        text: en ? 'Stdout prints exact sum 37507500' : 'Выведена верная итоговая сумма 37507500',
      });
      return checks;
    },
  },
  {
    id: 'parallel-speedup',
    goMaxProcs: 1,
    goGC: 100,
    race: false,
    titleRu: '4. Ускорьте CPU-задачу через горутины и GOMAXPROCS',
    titleEn: '4. Parallelize CPU Work Across Logical Processors',
    goalRu: 'Сейчас 4 независимых блока простых чисел считаются последовательно на GOMAXPROCS=1 (~90+ мс). Распараллельте цикл через горутины + sync.WaitGroup и включите GOMAXPROCS=4, чтобы уложиться быстрее 45 мс и вывести то же общее число простых чисел (9592).',
    goalEn: '4 prime-counting ranges currently run sequentially on GOMAXPROCS=1. Parallelize them with goroutines + sync.WaitGroup and switch GOMAXPROCS to 4 to finish under 45 ms while still printing 9592.',
    hintRu: 'Переключите GOMAXPROCS на 4 в верхней панели, запустите каждую часть диапазона в отдельной горутине и суммируйте результаты через канал или atomic.Int64.',
    hintEn: 'Set GOMAXPROCS=4 in the top bar, run each range chunk in its own goroutine with sync.WaitGroup, and aggregate counts safely with atomic.Int64 or a buffered channel.',
    starterCode: `package main

import "fmt"

func countPrimesRange(from, to int) int {
	count := 0
	for n := from; n < to; n++ {
		if n < 2 {
			continue
		}
		prime := true
		for d := 2; d*d <= n; d++ {
			if n%d == 0 {
				prime = false
				break
			}
		}
		if prime {
			count++
		}
	}
	return count
}

// ЗАДАЧА: распараллельте 4 диапазона через горутины, включите GOMAXPROCS=4
// и завершите расчёт быстрее 45 мс с точным ответом 9592.
func main() {
	ranges := [][2]int{
		{2, 25_000},
		{25_000, 50_000},
		{50_000, 75_000},
		{75_000, 100_000},
	}

	total := 0
	for _, r := range ranges {
		// Повторяем расчёт 3 раза для заметной CPU-нагрузки
		var c int
		for rep := 0; rep < 3; rep++ {
			c = countPrimesRange(r[0], r[1])
		}
		total += c
	}
	fmt.Println(total)
}
`,
    verify(resp) {
      const en = isEn();
      const checks = [];
      const okRun = Boolean(resp?.ok && !resp?.compileError && !resp?.panic);
      checks.push({
        pass: okRun,
        text: en ? 'Program compiles and runs without errors' : 'Код компилируется и выполняется без ошибок',
      });
      checks.push({
        pass: (resp?.goMaxProcs || 1) >= 4,
        text: en ? `GOMAXPROCS set to 4 (current: ${resp?.goMaxProcs || 1})` : `Включён GOMAXPROCS=4 (сейчас: ${resp?.goMaxProcs || 1})`,
      });
      const userGs = (resp?.trace?.goroutines || []).filter((g) => !g.isSystem);
      checks.push({
        pass: userGs.length >= 5,
        text: en ? `Spawned ≥ 4 worker goroutines (total user G: ${userGs.length})` : `Запущено ≥ 4 воркер-горутин (польз. G: ${userGs.length})`,
      });
      const has9592 = /\b9592\b/.test(resp?.stdout || '');
      checks.push({
        pass: has9592,
        text: en ? 'Stdout prints exact prime count 9592' : 'Выведено точное количество простых чисел: 9592',
      });
      const durMs = (resp?.trace?.durationNs || resp?.durationNs || 0) / 1e6;
      checks.push({
        pass: okRun && durMs > 0 && durMs < 45,
        text: en ? `Completed under 45 ms (actual: ${durMs.toFixed(2)} ms)` : `Время выполнения меньше 45 мс (сейчас: ${durMs.toFixed(2)} мс)`,
      });
      return checks;
    },
  },
];

function loadSolvedSet() {
  try {
    const arr = JSON.parse(localStorage.getItem(SOLVED_KEY) || '[]');
    return new Set(Array.isArray(arr) ? arr : []);
  } catch {
    return new Set();
  }
}

function saveSolvedSet(set) {
  localStorage.setItem(SOLVED_KEY, JSON.stringify(Array.from(set)));
}

export class ChallengesView {
  constructor({ root, badgeEl, onLoadChallenge, onRunCheck }) {
    this.root = root;
    this.badgeEl = badgeEl;
    this.onLoadChallenge = onLoadChallenge;
    this.onRunCheck = onRunCheck;

    this.activeId = CHALLENGES[0].id;
    this.loadedId = null;
    this.showHint = false;
    this.solved = loadSolvedSet();
    this.lastResp = null;
    this.lastCode = '';

    this._syncBadge();
  }

  _syncBadge() {
    if (!this.badgeEl) return;
    this.badgeEl.textContent = `${this.solved.size}/${CHALLENGES.length}`;
  }

  evaluateRun(resp, code) {
    this.lastResp = resp;
    this.lastCode = code;
    if (this.loadedId) {
      const ch = CHALLENGES.find((c) => c.id === this.loadedId);
      if (ch && resp) {
        const checks = ch.verify(resp, code);
        if (checks.length > 0 && checks.every((c) => c.pass)) {
          this.solved.add(ch.id);
          saveSolvedSet(this.solved);
          this._syncBadge();
        }
      }
    }
    this.render();
  }

  render() {
    if (!this.root) return;
    const en = isEn();
    const ch = CHALLENGES.find((c) => c.id === this.activeId) || CHALLENGES[0];
    const isLoaded = this.loadedId === ch.id;
    const checks = (isLoaded && this.lastResp) ? ch.verify(this.lastResp, this.lastCode) : [];
    const allPass = checks.length > 0 && checks.every((c) => c.pass);

    this.root.innerHTML = `
      <div class="panel-surface">
        <div class="panel-title-row">
          <h2 class="panel-title">${en ? 'Interactive Go Runtime Challenges' : 'Практикум по рантайму Go'}</h2>
          <span class="panel-subtitle">${en ? `Solved: ${this.solved.size} / ${CHALLENGES.length}` : `Решено: ${this.solved.size} из ${CHALLENGES.length}`}</span>
        </div>

        <div class="challenge-tabs">
          ${CHALLENGES.map((item) => {
            const done = this.solved.has(item.id);
            const act = item.id === ch.id;
            return `
              <button type="button" class="challenge-pill ${act ? 'active' : ''} ${done ? 'done' : ''}" data-ch-id="${item.id}">
                <span>${done ? '✓ ' : ''}${escapeHtml(en ? item.titleEn : item.titleRu)}</span>
              </button>
            `;
          }).join('')}
        </div>
      </div>

      <div class="panel-surface">
        <div class="panel-title-row">
          <h2 class="panel-title">${escapeHtml(en ? ch.titleEn : ch.titleRu)}</h2>
          ${this.solved.has(ch.id)
            ? `<span class="status-pill ok">✓ ${en ? 'Completed' : 'Решено'}</span>`
            : `<span class="status-pill sys">${en ? 'Unsolved' : 'В работе'}</span>`
          }
        </div>

        <p style="margin:0 0 12px 0;font-size:12.5px;line-height:1.55;color:var(--ink-primary);">
          ${escapeHtml(en ? ch.goalEn : ch.goalRu)}
        </p>

        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
          <button type="button" class="btn btn-primary" id="ch-load-btn">
            ${isLoaded
              ? (en ? '↺ Reset Starter Code' : '↺ Сбросить стартовый код')
              : (en ? '⚡ Load Challenge into Editor' : '⚡ Загрузить задачу в редактор')}
          </button>
          <button type="button" class="btn" id="ch-verify-btn">
            ${en ? '▶ Run & Verify Solution' : '▶ Запустить и проверить решение'}
          </button>
          <button type="button" class="btn" id="ch-hint-btn">
            ${this.showHint ? (en ? 'Hide Hint' : 'Скрыть подсказку') : (en ? '💡 Show Hint' : '💡 Подсказка')}
          </button>
        </div>

        ${this.showHint ? `
          <div class="explainer-box" style="margin-bottom:10px;">
            <strong>${en ? 'Hint:' : 'Подсказка:'}</strong> ${escapeHtml(en ? ch.hintEn : ch.hintRu)}
          </div>
        ` : ''}

        ${!isLoaded
          ? `<div class="explainer-box">${en ? 'Click <b>Load Challenge into Editor</b> to load the broken code and target runtime settings, then edit <code>main.go</code> and verify!' : 'Нажмите <b>«Загрузить задачу в редактор»</b>, чтобы подставить исходный код с ошибкой и нужные флаги рантайма, затем исправьте <code>main.go</code> и нажмите проверку.'}</div>`
          : `
            <div style="margin-top:8px;">
              <div class="pool-group-label">${en ? 'Automated Trace & Compiler Checks' : 'Автопроверка по реальной трассировке и компилятору'}</div>
              ${allPass ? `
                <div class="challenge-pass-banner">
                  🎉 ${en ? 'Challenge solved! All runtime & compiler checks passed.' : 'Задача решена! Все проверки рантайма и компилятора пройдены.'}
                </div>
              ` : ''}
              <div class="escape-list" style="margin-top:6px;">
                ${checks.map((ck) => `
                  <div class="escape-item" style="cursor:default;">
                    <span class="esc-tag ${ck.pass ? 'stack' : 'error'}">${ck.pass ? 'PASS' : 'FAIL'}</span>
                    <div class="esc-content">
                      <div style="font-size:12px;font-weight:500;">${escapeHtml(ck.text)}</div>
                    </div>
                  </div>
                `).join('')}
              </div>
            </div>
          `
        }
      </div>
    `;

    this.root.querySelectorAll('[data-ch-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.activeId = btn.dataset.chId;
        this.showHint = false;
        this.render();
      });
    });

    const loadBtn = this.root.querySelector('#ch-load-btn');
    if (loadBtn) {
      loadBtn.addEventListener('click', () => {
        this.loadedId = ch.id;
        if (this.onLoadChallenge) this.onLoadChallenge(ch);
      });
    }

    const verifyBtn = this.root.querySelector('#ch-verify-btn');
    if (verifyBtn) {
      verifyBtn.addEventListener('click', () => {
        if (!isLoaded) {
          this.loadedId = ch.id;
          if (this.onLoadChallenge) this.onLoadChallenge(ch);
        } else if (this.onRunCheck) {
          this.onRunCheck();
        }
      });
    }

    const hintBtn = this.root.querySelector('#ch-hint-btn');
    if (hintBtn) {
      hintBtn.addEventListener('click', () => {
        this.showHint = !this.showHint;
        this.render();
      });
    }
  }

  loadChallenge(id) {
    const ch = CHALLENGES.find((c) => c.id === id);
    if (!ch) return;
    this.activeId = ch.id;
    this.loadedId = ch.id;
    this.showHint = false;
    this.render();
    if (this.onLoadChallenge) this.onLoadChallenge(ch);
  }
}
