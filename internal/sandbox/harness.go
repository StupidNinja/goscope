package sandbox

import (
	"go/ast"
	"go/parser"
	"go/token"
)

const userMainIdent = "__sandbox_user_main"

// PrepareUserCode parses src and renames the top-level func main() identifier
// in-place by exact byte offset so all line numbers stay identical to the editor.
// If the code cannot be parsed, is not package main, or lacks func main(),
// hasMain is false and the caller should compile main.go without the harness.
func PrepareUserCode(src string) (rewritten string, hasMain bool, err error) {
	fset := token.NewFileSet()
	file, parseErr := parser.ParseFile(fset, "main.go", src, parser.SkipObjectResolution)
	if parseErr != nil {
		return src, false, parseErr
	}
	if file.Name == nil || file.Name.Name != "main" {
		return src, false, nil
	}
	for _, decl := range file.Decls {
		fn, ok := decl.(*ast.FuncDecl)
		if !ok || fn.Recv != nil || fn.Name == nil || fn.Name.Name != "main" {
			continue
		}
		if fn.Type.Params != nil && len(fn.Type.Params.List) > 0 {
			return src, false, nil
		}
		if fn.Type.Results != nil && len(fn.Type.Results.List) > 0 {
			return src, false, nil
		}
		start := fset.Position(fn.Name.Pos()).Offset
		end := fset.Position(fn.Name.End()).Offset
		if start < 0 || end > len(src) || start >= end || src[start:end] != "main" {
			return src, false, nil
		}
		return src[:start] + userMainIdent + src[end:], true, nil
	}
	return src, false, nil
}

// HarnessSource is compiled alongside rewritten main.go as _sandbox_harness.go.
// It configures GOMAXPROCS/GOGC, captures stdout/stderr lines into trace.Log,
// samples STW-free runtime/metrics during execution, runs __sandbox_user_main(),
// stops tracing, and then collects ReadMemStats / ReadGCStats / CPU class metrics.
const HarnessSource = `package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"runtime"
	"runtime/debug"
	"runtime/metrics"
	"runtime/pprof"
	"runtime/trace"
	"strconv"
	"strings"
	"sync"
	"time"
)

type __sbMemSample struct {
	TimeNs       int64  ` + "`json:\"timeNs\"`" + `
	HeapLive     uint64 ` + "`json:\"heapLive\"`" + `
	HeapGoal     uint64 ` + "`json:\"heapGoal\"`" + `
	HeapObjects  uint64 ` + "`json:\"heapObjects\"`" + `
	StackBytes   uint64 ` + "`json:\"stackBytes\"`" + `
	TotalAlloc   uint64 ` + "`json:\"totalAlloc\"`" + `
	Mallocs      uint64 ` + "`json:\"mallocs\"`" + `
	Frees        uint64 ` + "`json:\"frees\"`" + `
	NumGC        uint64 ` + "`json:\"numGC\"`" + `
	NumGoroutine uint64 ` + "`json:\"numGoroutine\"`" + `
}

type __sbMemSummary struct {
	NumGC          uint32   ` + "`json:\"numGC\"`" + `
	PauseTotalNs   uint64   ` + "`json:\"pauseTotalNs\"`" + `
	PausesNs       []uint64 ` + "`json:\"pausesNs\"`" + `
	TotalAlloc     uint64   ` + "`json:\"totalAlloc\"`" + `
	HeapAlloc      uint64   ` + "`json:\"heapAlloc\"`" + `
	HeapSys        uint64   ` + "`json:\"heapSys\"`" + `
	HeapObjects    uint64   ` + "`json:\"heapObjects\"`" + `
	Mallocs        uint64   ` + "`json:\"mallocs\"`" + `
	Frees          uint64   ` + "`json:\"frees\"`" + `
	UserCPUSec     float64  ` + "`json:\"userCPUSec\"`" + `
	GCCPUSec       float64  ` + "`json:\"gcCPUSec\"`" + `
	GCAssistCPUSec float64  ` + "`json:\"gcAssistCPUSec\"`" + `
	GCPauseCPUSec  float64  ` + "`json:\"gcPauseCPUSec\"`" + `
	IdleCPUSec     float64  ` + "`json:\"idleCPUSec\"`" + `
}

type __sbStatsFile struct {
	Panic      string          ` + "`json:\"panic\"`" + `
	DurationNs int64           ` + "`json:\"durationNs\"`" + `
	Samples    []__sbMemSample ` + "`json:\"samples\"`" + `
	MemSummary __sbMemSummary  ` + "`json:\"memSummary\"`" + `
}

func __sandbox_read_metrics(t0 time.Time, descs []metrics.Sample) __sbMemSample {
	metrics.Read(descs)
	return __sbMemSample{
		TimeNs:       time.Since(t0).Nanoseconds(),
		HeapLive:     descs[0].Value.Uint64(),
		HeapGoal:     descs[1].Value.Uint64(),
		HeapObjects:  descs[2].Value.Uint64(),
		StackBytes:   descs[3].Value.Uint64(),
		TotalAlloc:   descs[4].Value.Uint64(),
		Mallocs:      descs[5].Value.Uint64(),
		Frees:        descs[6].Value.Uint64(),
		NumGC:        descs[7].Value.Uint64(),
		NumGoroutine: descs[8].Value.Uint64(),
	}
}

func __sandbox_pipe_stdout(ctx context.Context, r *os.File, dst *os.File, done chan<- struct{}) {
	defer close(done)
	defer r.Close()
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 4096), 256*1024)
	for sc.Scan() {
		line := sc.Text()
		trace.Log(ctx, "__sandbox_stdout", line)
		_, _ = dst.WriteString(line + "\n")
	}
}

func __sandbox_pipe_stderr(ctx context.Context, r *os.File, dst *os.File, done chan<- struct{}) {
	defer close(done)
	defer r.Close()
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 4096), 256*1024)
	for sc.Scan() {
		line := sc.Text()
		trace.Log(ctx, "__sandbox_stderr", line)
		_, _ = dst.WriteString(line + "\n")
	}
}

func __sandbox_mem_sampler(t0 time.Time, descs []metrics.Sample, stop <-chan struct{}, mu *sync.Mutex, samples *[]__sbMemSample, done chan<- struct{}) {
	defer close(done)
	ticker := time.NewTicker(2 * time.Millisecond)
	defer ticker.Stop()
	for {
		select {
		case <-stop:
			return
		case <-ticker.C:
			s := __sandbox_read_metrics(t0, descs)
			mu.Lock()
			if len(*samples) < 1500 {
				*samples = append(*samples, s)
			}
			mu.Unlock()
		}
	}
}

func main() {
	if v := os.Getenv("GOSCOPE_GOMAXPROCS"); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n >= 1 && n <= 16 {
			runtime.GOMAXPROCS(n)
		}
	}
	if v := os.Getenv("GOSCOPE_GOGC"); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n >= -1 && n <= 1000 {
			debug.SetGCPercent(n)
		}
	}

	tracePath := os.Getenv("GOSCOPE_TRACE_FILE")
	statsPath := os.Getenv("GOSCOPE_STATS_FILE")

	var traceFile *os.File
	if tracePath != "" {
		f, err := os.Create(tracePath)
		if err != nil {
			fmt.Fprintf(os.Stderr, "goscope: create trace file: %v\n", err)
			os.Exit(2)
		}
		traceFile = f
	}

	origStdout := os.Stdout
	origStderr := os.Stderr

	rOut, wOut, errOut := os.Pipe()
	rErr, wErr, errErr := os.Pipe()

	pipeOutDone := make(chan struct{})
	pipeErrDone := make(chan struct{})
	ctx := context.Background()

	if errOut == nil {
		os.Stdout = wOut
	}
	if errErr == nil {
		os.Stderr = wErr
	}

	metricSamples := []metrics.Sample{
		{Name: "/memory/classes/heap/objects:bytes"},
		{Name: "/gc/heap/goal:bytes"},
		{Name: "/gc/heap/objects:objects"},
		{Name: "/memory/classes/heap/stacks:bytes"},
		{Name: "/gc/heap/allocs:bytes"},
		{Name: "/gc/heap/allocs:objects"},
		{Name: "/gc/heap/frees:objects"},
		{Name: "/gc/cycles/total:gc-cycles"},
		{Name: "/sched/goroutines:goroutines"},
	}

	cpuSamples := []metrics.Sample{
		{Name: "/cpu/classes/user:cpu-seconds"},
		{Name: "/cpu/classes/gc/total:cpu-seconds"},
		{Name: "/cpu/classes/gc/mark/assist:cpu-seconds"},
		{Name: "/cpu/classes/gc/pause:cpu-seconds"},
		{Name: "/cpu/classes/idle:cpu-seconds"},
	}
	cpuBefore := make([]metrics.Sample, len(cpuSamples))
	copy(cpuBefore, cpuSamples)
	metrics.Read(cpuBefore)

	if traceFile != nil {
		if err := trace.Start(traceFile); err != nil {
			fmt.Fprintf(origStderr, "goscope: trace.Start: %v\n", err)
			os.Exit(2)
		}
	}

	t0 := time.Now()
	trace.Log(ctx, "__sandbox_sync", "start")

	if errOut == nil {
		go __sandbox_pipe_stdout(ctx, rOut, origStdout, pipeOutDone)
	} else {
		close(pipeOutDone)
	}
	if errErr == nil {
		go __sandbox_pipe_stderr(ctx, rErr, origStderr, pipeErrDone)
	} else {
		close(pipeErrDone)
	}

	var mu sync.Mutex
	samples := make([]__sbMemSample, 0, 256)
	samples = append(samples, __sandbox_read_metrics(t0, metricSamples))

	stopSampler := make(chan struct{})
	samplerDone := make(chan struct{})
	go __sandbox_mem_sampler(t0, metricSamples, stopSampler, &mu, &samples, samplerDone)

	cpuPprofPath := os.Getenv("GOSCOPE_CPU_PPROF")
	var cpuFile *os.File
	if cpuPprofPath != "" {
		if cf, err := os.Create(cpuPprofPath); err == nil {
			cpuFile = cf
			_ = pprof.StartCPUProfile(cpuFile)
		}
	}

	var panicText string
	func() {
		defer func() {
			if r := recover(); r != nil {
				stk := strings.ReplaceAll(string(debug.Stack()), "__sandbox_user_main", "main")
				panicText = fmt.Sprintf("panic: %v\n\n%s", r, stk)
				fmt.Fprintf(origStderr, "%s\n", panicText)
			}
		}()
		__sandbox_user_main()
	}()

	durationNs := time.Since(t0).Nanoseconds()

	// Restore real stdio and close write ends before trace.Stop().
	os.Stdout = origStdout
	os.Stderr = origStderr
	if errOut == nil {
		_ = wOut.Close()
	}
	if errErr == nil {
		_ = wErr.Close()
	}

	// Wait briefly for pipe readers so leaked goroutines holding a copied fd cannot deadlock teardown.
	waitDone := func(ch <-chan struct{}) {
		timer := time.NewTimer(100 * time.Millisecond)
		defer timer.Stop()
		select {
		case <-ch:
		case <-timer.C:
		}
	}
	waitDone(pipeOutDone)
	waitDone(pipeErrDone)

	close(stopSampler)
	waitDone(samplerDone)

	mu.Lock()
	samples = append(samples, __sandbox_read_metrics(t0, metricSamples))
	mu.Unlock()

	trace.Log(ctx, "__sandbox_sync", "end")
	if traceFile != nil {
		trace.Stop()
		_ = traceFile.Close()
	}

	if cpuFile != nil {
		pprof.StopCPUProfile()
		_ = cpuFile.Close()
	}

	// Collect expensive/STW stats strictly AFTER trace.Stop().
	var ms runtime.MemStats
	runtime.ReadMemStats(&ms)

	var gs debug.GCStats
	gs.PauseQuantiles = nil
	debug.ReadGCStats(&gs)

	metrics.Read(cpuSamples)

	pauses := make([]uint64, 0, len(gs.Pause))
	for _, p := range gs.Pause {
		pauses = append(pauses, uint64(p.Nanoseconds()))
	}

	stats := __sbStatsFile{
		Panic:      panicText,
		DurationNs: durationNs,
		Samples:    samples,
		MemSummary: __sbMemSummary{
			NumGC:          ms.NumGC,
			PauseTotalNs:   ms.PauseTotalNs,
			PausesNs:       pauses,
			TotalAlloc:     ms.TotalAlloc,
			HeapAlloc:      ms.HeapAlloc,
			HeapSys:        ms.HeapSys,
			HeapObjects:    ms.HeapObjects,
			Mallocs:        ms.Mallocs,
			Frees:          ms.Frees,
			UserCPUSec:     max(0, cpuSamples[0].Value.Float64()-cpuBefore[0].Value.Float64()),
			GCCPUSec:       max(0, cpuSamples[1].Value.Float64()-cpuBefore[1].Value.Float64()),
			GCAssistCPUSec: max(0, cpuSamples[2].Value.Float64()-cpuBefore[2].Value.Float64()),
			GCPauseCPUSec:  max(0, cpuSamples[3].Value.Float64()-cpuBefore[3].Value.Float64()),
			IdleCPUSec:     max(0, cpuSamples[4].Value.Float64()-cpuBefore[4].Value.Float64()),
		},
	}

	if statsPath != "" {
		if b, err := json.Marshal(&stats); err == nil {
			_ = os.WriteFile(statsPath, b, 0600)
		}
	}
}
`
