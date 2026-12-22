package sandbox

// Presets returns the curated list of Russian-documented Go learning examples.
func Presets() []Preset {
	return []Preset{
		{
			ID:          "worker-pool",
			Title:       "Пул воркеров и каналы",
			Category:    "Конкурентность",
			Description: "4 воркера разбирают задачи из канала jobs и отправляют ответы в results. Видны запуск горутин, блокировки на каналах и стрелки пробуждения.",
			GoMaxProcs:  2,
			GoGC:        100,
			Code: `package main

import (
	"fmt"
	"sync"
	"time"
)

func worker(id int, jobs <-chan int, results chan<- string, wg *sync.WaitGroup) {
	defer wg.Done()
	for job := range jobs {
		// Имитируем полезную работу: вычисление + ожидание I/O
		sum := 0
		for i := 0; i < 40_000; i++ {
			sum += (i * job) % 17
		}
		time.Sleep(time.Duration(10+job%3*6) * time.Millisecond)
		results <- fmt.Sprintf("воркер #%d → задача %d (sum=%d)", id, job, sum%1000)
	}
}

func main() {
	const numWorkers = 4
	const numJobs = 12

	jobs := make(chan int, 3)
	results := make(chan string, numJobs)

	var wg sync.WaitGroup
	for w := 1; w <= numWorkers; w++ {
		wg.Add(1)
		go worker(w, jobs, results, &wg)
	}

	// Отправляем задачи в канал (воркеры просыпаются по мере поступления)
	for j := 1; j <= numJobs; j++ {
		jobs <- j
		time.Sleep(2 * time.Millisecond)
	}
	close(jobs)

	wg.Wait()
	close(results)

	for res := range results {
		fmt.Println(res)
	}
	fmt.Println("Все задачи выполнены!")
}
`,
		},
		{
			ID:          "gc-cycles",
			Title:       "Сборщик мусора (GC) и рост кучи",
			Category:    "Память и GC",
			Description: "Волновые аллокации в куче с частичным удержанием ссылок запускают несколько реальных циклов трёхцветного GC с фазами Mark, STW и Sweep.",
			GoMaxProcs:  2,
			GoGC:        50,
			Code: `package main

import (
	"fmt"
	"time"
)

type payload struct {
	id   int
	data []byte
}

func allocateWave(wave int) *payload {
	var transient [][]byte
	// Создаём много временных объектов — после выхода из функции они станут мусором
	for i := 0; i < 40; i++ {
		buf := make([]byte, 96*1024)
		buf[0] = byte(wave + i)
		buf[len(buf)-1] = byte(i)
		transient = append(transient, buf)
	}
	// Сохраняем лишь один небольшой объект, имитируя живые данные
	keep := make([]byte, 256*1024)
	copy(keep, transient[0][:1024])
	return &payload{id: wave, data: keep}
}

func main() {
	fmt.Println("Запуск волн аллокаций (наблюдайте за пилой Heap Live и GC Goal)")
	var retained []*payload

	for wave := 1; wave <= 12; wave++ {
		p := allocateWave(wave)
		retained = append(retained, p)
		// Периодически освобождаем старые ссылки, чтобы GC мог вернуть память
		if len(retained) > 4 {
			retained[0] = nil
			retained = retained[1:]
		}
		if wave%3 == 0 {
			fmt.Printf("Волна %d: удержано объектов=%d\n", wave, len(retained))
		}
		time.Sleep(6 * time.Millisecond)
	}
	fmt.Printf("Готово! Финально в живых: %d объектов\n", len(retained))
}
`,
		},
		{
			ID:          "gmp-scheduler",
			Title:       "Планировщик G-M-P (CPU vs Sleep)",
			Category:    "Планировщик",
			Description: "Смесь CPU-нагруженных горутин (подсчёт простых чисел) и спящих горутин. Переключите GOMAXPROCS между 1 и 4, чтобы увидеть разницу!",
			GoMaxProcs:  2,
			GoGC:        100,
			Code: `package main

import (
	"fmt"
	"sync"
	"time"
)

func countPrimes(id, limit int, wg *sync.WaitGroup) {
	defer wg.Done()
	primes := 0
	for n := 2; n < limit; n++ {
		isPrime := true
		for d := 2; d*d <= n; d++ {
			if n%d == 0 {
				isPrime = false
				break
			}
		}
		if isPrime {
			primes++
		}
	}
	fmt.Printf("CPU-задача #%d: найдено %d простых чисел\n", id, primes)
}

func ioWaiter(id int, wg *sync.WaitGroup) {
	defer wg.Done()
	for step := 1; step <= 3; step++ {
		time.Sleep(15 * time.Millisecond)
		fmt.Printf("I/O-горутина #%d: шаг %d\n", id, step)
	}
}

func main() {
	var wg sync.WaitGroup
	// 4 тяжёлые CPU-горутины конкурируют за доступные процессоры P
	for i := 1; i <= 4; i++ {
		wg.Add(1)
		go countPrimes(i, 65_000+i*5_000, &wg)
	}
	// 2 I/O-горутины периодически освобождают P на время ожидания
	for i := 1; i <= 2; i++ {
		wg.Add(1)
		go ioWaiter(i, &wg)
	}
	wg.Wait()
	fmt.Println("Планировщик завершил все задачи.")
}
`,
		},
		{
			ID:          "mutex-contention",
			Title:       "Мьютекс (sync.Mutex) и WaitGroup",
			Category:    "Синхронизация",
			Description: "5 горутин одновременно обновляют общий баланс под защитой sync.Mutex. Хорошо видны очереди ожидания sync.Mutex.Lock и передача блокировки.",
			GoMaxProcs:  2,
			GoGC:        100,
			Code: `package main

import (
	"fmt"
	"sync"
	"time"
)

type Ledger struct {
	mu      sync.Mutex
	balance int
	ops     int
}

func (l *Ledger) Deposit(worker, amount int) {
	l.mu.Lock()
	defer l.mu.Unlock()

	// Критическая секция: другие горутины ждут на m.Lock()
	l.balance += amount
	l.ops++
	busy := 0
	for i := 0; i < 80_000; i++ {
		busy += i % 7
	}
	time.Sleep(4 * time.Millisecond)
	if l.ops%5 == 0 {
		fmt.Printf("Операция #%d (воркер %d): баланс=%d\n", l.ops, worker, l.balance)
	}
}

func main() {
	ledger := &Ledger{}
	var wg sync.WaitGroup

	for w := 1; w <= 5; w++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			for i := 0; i < 4; i++ {
				ledger.Deposit(id, id*10)
				time.Sleep(2 * time.Millisecond)
			}
		}(w)
	}

	wg.Wait()
	fmt.Printf("Итоговый баланс: %d (%d операций)\n", ledger.balance, ledger.ops)
}
`,
		},
		{
			ID:          "select-context",
			Title:       "Select, таймеры и отмена (Context)",
			Category:    "Конкурентность",
			Description: "Параллельный поиск по 4 источникам с отменой через context.WithTimeout и ожиданием в select.",
			GoMaxProcs:  2,
			GoGC:        100,
			Code: `package main

import (
	"context"
	"fmt"
	"time"
)

func searchMirror(ctx context.Context, name string, delay time.Duration, out chan<- string) {
	select {
	case <-time.After(delay):
		// Победитель отправляет ответ, если контекст ещё не отменён
		select {
		case out <- fmt.Sprintf("ответ от %s за %v", name, delay):
		case <-ctx.Done():
			fmt.Printf("%s: результат отброшен (%v)\n", name, ctx.Err())
		}
	case <-ctx.Done():
		fmt.Printf("%s: поиск отменён (%v)\n", name, ctx.Err())
	}
}

func main() {
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Millisecond)
	defer cancel()

	out := make(chan string, 1)
	mirrors := []struct {
		name  string
		delay time.Duration
	}{
		{"EU-West", 55 * time.Millisecond},
		{"KZ-Almaty", 20 * time.Millisecond},
		{"US-East", 70 * time.Millisecond},
		{"JP-Tokyo", 38 * time.Millisecond},
	}

	for _, m := range mirrors {
		go searchMirror(ctx, m.name, m.delay, out)
	}

	select {
	case winner := <-out:
		fmt.Println("Победитель:", winner)
		cancel() // Отменяем остальные горутины
	case <-ctx.Done():
		fmt.Println("Таймаут:", ctx.Err())
	}
	time.Sleep(25 * time.Millisecond)
	fmt.Println("Завершение main.")
}
`,
		},
		{
			ID:          "escape-analysis",
			Title:       "Стек против Кучи (Escape Analysis)",
			Category:    "Память и GC",
			Description: "Сравнение структур на стеке и значений, убегающих в кучу через указатели, интерфейсы и срезы. Откройте вкладку «Анализ побега» и маркеры слева!",
			GoMaxProcs:  2,
			GoGC:        50,
			Code: `package main

import (
	"fmt"
	"time"
)

type Point struct {
	X, Y int64
}

//go:noinline
func createOnStack(i int64) Point {
	p := Point{X: i, Y: i * 2}
	return p // Возврат по значению — остаётся на стеке
}

//go:noinline
func createOnHeap(i int64) *Point {
	p := Point{X: i, Y: i * 2}
	return &p // Указатель переживает функцию — убегает в кучу!
}

//go:noinline
func useViaInterface(v any) int64 {
	if p, ok := v.(Point); ok {
		return p.X + p.Y
	}
	return 0
}

func main() {
	var stackSum int64
	var heapRefs []*Point

	for i := int64(1); i <= 4000; i++ {
		// 1) Стек: нулевая нагрузка на GC
		sp := createOnStack(i)
		stackSum += sp.X + sp.Y

		// 2) Куча: указатель и упаковка в any вызывают аллокацию
		hp := createOnHeap(i)
		stackSum += useViaInterface(sp)
		if i%2 == 0 {
			heapRefs = append(heapRefs, hp)
		}
		if len(heapRefs) > 500 {
			heapRefs = heapRefs[:100]
		}
		if i%1000 == 0 {
			time.Sleep(4 * time.Millisecond)
		}
	}

	fmt.Printf("Сумма=%d, ссылок в куче=%d\n", stackSum, len(heapRefs))
	fmt.Println("Проверьте метки компилятора (heap/stack) на полях редактора!")
}
`,
		},
		{
			ID:          "pipeline-leak",
			Title:       "Конвейер каналов и утечка горутины",
			Category:    "Отладка",
			Description: "Потребитель читает только 3 значения и завершает работу, а генератор и фильтр навсегда зависают на записи. Детектор отметит утечку красным бейджем.",
			GoMaxProcs:  2,
			GoGC:        100,
			Code: `package main

import (
	"fmt"
	"time"
)

// Совет: чтобы исправить утечку, передайте канал done <-chan struct{}
// и проверяйте его через select в генераторе и фильтре.
func generator() <-chan int {
	out := make(chan int)
	go func() {
		defer close(out)
		for i := 1; i <= 10; i++ {
			out <- i // Зависнет навсегда после того, как потребитель перестанет читать!
		}
	}()
	return out
}

func square(in <-chan int) <-chan int {
	out := make(chan int)
	go func() {
		defer close(out)
		for n := range in {
			out <- n * n // Также повиснет на отправке в закрыть некому канал
		}
	}()
	return out
}

func main() {
	nums := generator()
	squares := square(nums)

	// Читаем только первые 3 числа и выходим раньше времени
	for i := 0; i < 3; i++ {
		fmt.Printf("Получен квадрат: %d\n", <-squares)
		time.Sleep(8 * time.Millisecond)
	}

	time.Sleep(20 * time.Millisecond)
	fmt.Println("main завершается, но горутины конвейера всё ещё заблокированы!")
}
`,
		},
		{
			ID:          "data-race",
			Title:       "Гонка данных (Data Race, -race)",
			Category:    "Отладка",
			Description: "Несколько горутин обновляют общий счётчик без мьютекса или atomic. Флаг -race включает Go Race Detector и подсвечивает конфликтующие строки.",
			GoMaxProcs:  2,
			GoGC:        100,
			Race:        true,
			Code: `package main

import (
	"fmt"
	"sync"
)

// Совет: защитите counter через sync.Mutex или sync/atomic.Int64,
// чтобы устранить гонку данных и получить ровно 4000.
func main() {
	counter := 0
	var wg sync.WaitGroup

	for w := 1; w <= 4; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := 0; i < 1000; i++ {
				counter++ // Несинхронизированное чтение и запись!
			}
		}()
	}

	wg.Wait()
	fmt.Printf("Итоговый counter = %d (ожидалось 4000)\n", counter)
}
`,
		},
		{
			ID:          "trace-regions",
			Title:       "Задачи и регионы (runtime/trace)",
			Category:    "Трассировка",
			Description: "Параллельная обработка заказов с аннотациями trace.NewTask, trace.WithRegion и trace.Logf — все задачи и регионы рисуются прямо на таймлайне Gantt и в инспекторе.",
			GoMaxProcs:  2,
			GoGC:        100,
			Code: `package main

import (
	"context"
	"fmt"
	"runtime/trace"
	"sync"
	"time"
)

func processOrder(parentCtx context.Context, id int, wg *sync.WaitGroup) {
	defer wg.Done()
	ctx, task := trace.NewTask(parentCtx, fmt.Sprintf("Order#%d", id))
	defer task.End()

	trace.WithRegion(ctx, "validate", func() {
		time.Sleep(time.Duration(4+id*2) * time.Millisecond)
		trace.Logf(ctx, "order", "order #%d validated", id)
	})

	trace.WithRegion(ctx, "compute-quote", func() {
		sum := 0
		for i := 0; i < 120_000; i++ {
			sum += (i * id) % 31
		}
		trace.WithRegion(ctx, "apply-discount", func() {
			time.Sleep(3 * time.Millisecond)
		})
		trace.Logf(ctx, "pricing", "order #%d quote=%d", id, sum%5000)
	})

	trace.WithRegion(ctx, "persist", func() {
		time.Sleep(5 * time.Millisecond)
		fmt.Printf("Заказ #%d сохранён\n", id)
	})
}

func main() {
	ctx := context.Background()
	var wg sync.WaitGroup
	for id := 1; id <= 3; id++ {
		wg.Add(1)
		go processOrder(ctx, id, &wg)
		time.Sleep(3 * time.Millisecond)
	}
	wg.Wait()
	fmt.Println("Все задачи runtime/trace завершены!")
}
`,
		},
	}
}
