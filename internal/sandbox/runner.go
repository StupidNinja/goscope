package sandbox

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"time"
)

const (
	maxCodeBytes   = 64 * 1024
	maxOutputBytes = 256 * 1024
	compileTimeout = 15 * time.Second
)

var diagLineRe = regexp.MustCompile(`^(?:\.[\\/])?main\.go:(\d+):(?:(\d+):)?\s*(.+)$`)

// Runner compiles and executes user Go code in an isolated temp directory with bounded concurrency.
type Runner struct {
	sem chan struct{}
}

// NewRunner returns a Runner allowing up to maxConcurrent simultaneous sandbox runs.
func NewRunner(maxConcurrent int) *Runner {
	if maxConcurrent < 1 {
		maxConcurrent = 2
	}
	return &Runner{sem: make(chan struct{}, maxConcurrent)}
}

// Run compiles, executes, and traces the supplied Go program.
func (r *Runner) Run(ctx context.Context, req RunRequest) RunResponse {
	goMaxProcs := req.GoMaxProcs
	if goMaxProcs == 0 {
		goMaxProcs = 2
	}
	if goMaxProcs < 1 {
		goMaxProcs = 1
	}
	if goMaxProcs > 4 {
		goMaxProcs = 4
	}

	goGC := req.GoGC
	if goGC == 0 {
		goGC = 100
	}
	if goGC < -1 {
		goGC = -1
	}
	if goGC > 500 {
		goGC = 500
	}

	timeoutMs := req.TimeoutMs
	if timeoutMs == 0 {
		timeoutMs = 5000
	}
	if timeoutMs < 500 {
		timeoutMs = 500
	}
	if timeoutMs > 8000 {
		timeoutMs = 8000
	}

	resp := RunResponse{
		GoMaxProcs:  goMaxProcs,
		GoGC:        goGC,
		RaceEnabled: req.Race,
		EscapeNotes: []EscapeNote{},
	}

	if len(req.Code) == 0 {
		resp.CompileError = "Код пустой — добавьте package main и func main()."
		return resp
	}
	if len(req.Code) > maxCodeBytes {
		resp.CompileError = fmt.Sprintf("Код превышает максимальный размер (%d КБ).", maxCodeBytes/1024)
		return resp
	}

	// Acquire concurrency slot.
	select {
	case r.sem <- struct{}{}:
		defer func() { <-r.sem }()
	case <-ctx.Done():
		resp.RuntimeError = "Запрос отменён во время ожидания слота выполнения."
		return resp
	}

	dir, err := os.MkdirTemp("", "goscope-*")
	if err != nil {
		resp.RuntimeError = fmt.Sprintf("Не удалось создать временный каталог: %v", err)
		return resp
	}
	defer os.RemoveAll(dir)

	goMod := "module sandbox\n\ngo 1.24\n"
	if err := os.WriteFile(filepath.Join(dir, "go.mod"), []byte(goMod), 0600); err != nil {
		resp.RuntimeError = fmt.Sprintf("Не удалось записать go.mod: %v", err)
		return resp
	}

	rewritten, hasMain, _ := PrepareUserCode(req.Code)
	mainPath := filepath.Join(dir, "main.go")
	if hasMain {
		if err := os.WriteFile(mainPath, []byte(rewritten), 0600); err != nil {
			resp.RuntimeError = fmt.Sprintf("Не удалось записать main.go: %v", err)
			return resp
		}
		if err := os.WriteFile(filepath.Join(dir, "goscope_harness.go"), []byte(HarnessSource), 0600); err != nil {
			resp.RuntimeError = fmt.Sprintf("Не удалось записать goscope_harness.go: %v", err)
			return resp
		}
	} else {
		if err := os.WriteFile(mainPath, []byte(req.Code), 0600); err != nil {
			resp.RuntimeError = fmt.Sprintf("Не удалось записать main.go: %v", err)
			return resp
		}
	}

	binName := "sandbox_bin"
	if runtime.GOOS == "windows" {
		binName += ".exe"
	}
	binPath := filepath.Join(dir, binName)
	buildLimit := compileTimeout
	if req.Race {
		buildLimit = 25 * time.Second
	}
	buildCtx, buildCancel := context.WithTimeout(ctx, buildLimit)
	defer buildCancel()

	buildArgs := []string{"build", "-gcflags=-m"}
	cgoEnv := "CGO_ENABLED=0"
	if req.Race {
		buildArgs = append(buildArgs, "-race")
		cgoEnv = "CGO_ENABLED=1"
	}
	buildArgs = append(buildArgs, "-o", binPath, ".")

	buildCmd := exec.CommandContext(buildCtx, "go", buildArgs...)
	buildCmd.Dir = dir
	buildCmd.Env = append(os.Environ(),
		cgoEnv,
		"GOPROXY=off",
		"GOWORK=off",
	)
	var buildStdout, buildStderr bytes.Buffer
	buildCmd.Stdout = &buildStdout
	buildCmd.Stderr = &buildStderr

	if err := buildCmd.Run(); err != nil {
		rawErr := cleanCompilerOutput(buildStderr.String()+"\n"+buildStdout.String(), dir)
		if errors.Is(buildCtx.Err(), context.DeadlineExceeded) {
			resp.CompileError = "Превышено время компиляции."
			return resp
		}
		resp.CompileError = strings.TrimSpace(rawErr)
		resp.CompileErrors = parseCompileErrors(resp.CompileError)
		return resp
	}

	resp.EscapeNotes = parseEscapeNotes(cleanCompilerOutput(buildStderr.String(), dir))

	if !hasMain {
		resp.CompileError = "Не найдена функция func main() в package main."
		return resp
	}

	resp.Asm = ParseAssembly(buildCtx, binPath)

	tracePath := filepath.Join(dir, "trace.out")
	statsPath := filepath.Join(dir, "stats.json")
	cpuPath := filepath.Join(dir, "cpu.pprof")
	racePrefix := filepath.Join(dir, "race_report")

	runCtx, runCancel := context.WithTimeout(ctx, time.Duration(timeoutMs)*time.Millisecond)
	defer runCancel()

	runCmd := exec.Command(binPath)
	runCmd.Dir = dir
	configureProcessGroup(runCmd)
	runEnv := append(os.Environ(),
		fmt.Sprintf("GOSCOPE_GOMAXPROCS=%d", goMaxProcs),
		fmt.Sprintf("GOSCOPE_GOGC=%d", goGC),
		"GOSCOPE_TRACE_FILE="+tracePath,
		"GOSCOPE_STATS_FILE="+statsPath,
		"GOSCOPE_CPU_PPROF="+cpuPath,
	)
	if req.Race {
		// halt_on_error=0 lets trace.Stop() finish cleanly while writing structured race reports to disk.
		runEnv = append(runEnv, fmt.Sprintf("GORACE=log_path=%s halt_on_error=0", racePrefix))
	}
	runCmd.Env = runEnv

	stdoutBuf := &cappedBuffer{limit: maxOutputBytes}
	stderrBuf := &cappedBuffer{limit: maxOutputBytes}
	runCmd.Stdout = stdoutBuf
	runCmd.Stderr = stderrBuf

	if err := runCmd.Start(); err != nil {
		resp.RuntimeError = fmt.Sprintf("Не удалось запустить программу: %v", err)
		return resp
	}

	doneCh := make(chan error, 1)
	go func() {
		doneCh <- runCmd.Wait()
	}()

	var runErr error
	timedOut := false
	select {
	case runErr = <-doneCh:
	case <-runCtx.Done():
		timedOut = true
		killProcessTree(runCmd)
		runErr = <-doneCh
	}

	resp.Stdout = stdoutBuf.String()
	resp.Stderr = stderrBuf.String()

	if req.Race {
		if matches, globErr := filepath.Glob(racePrefix + "*"); globErr == nil && len(matches) > 0 {
			var combined strings.Builder
			for _, m := range matches {
				if b, readErr := os.ReadFile(m); readErr == nil {
					combined.Write(b)
					combined.WriteByte('\n')
				}
			}
			resp.RaceFindings = parseRaceReports(combined.String(), dir)
		}
	}

	if timedOut {
		resp.RuntimeError = fmt.Sprintf("Программа остановлена по таймауту (%d мс). Проверьте бесконечные циклы или блокировки.", timeoutMs)
		return resp
	}

	var stats harnessStatsFile
	if b, err := os.ReadFile(statsPath); err == nil {
		_ = json.Unmarshal(b, &stats)
		resp.Panic = stats.Panic
		resp.DurationNs = stats.DurationNs
		resp.MemSummary = stats.MemSummary
	}

	// Go race detector exits with status 66 when races are found even if halt_on_error=0; treat that as normal completion with race findings.
	if runErr != nil && resp.Panic == "" && len(resp.RaceFindings) == 0 {
		resp.RuntimeError = fmt.Sprintf("Процесс завершился с ошибкой: %v", runErr)
	}

	// Always try to parse the trace even if user code panicked, so learners can inspect what led to the panic.
	if _, statErr := os.Stat(tracePath); statErr == nil {
		parseCtx, parseCancel := context.WithTimeout(ctx, 15*time.Second)
		defer parseCancel()
		traceData, parseErr := ParseTrace(parseCtx, tracePath, &stats)
		if parseErr != nil {
			if resp.RuntimeError == "" {
				resp.RuntimeError = fmt.Sprintf("Не удалось разобрать trace: %v", parseErr)
			}
		} else {
			resp.Trace = traceData
			if resp.DurationNs == 0 && traceData != nil {
				resp.DurationNs = traceData.DurationNs
			}
			resp.Profiles = BuildProfiles(parseCtx, tracePath, cpuPath, traceData, dir)
		}
	}

	resp.OK = resp.RuntimeError == ""
	return resp
}

type cappedBuffer struct {
	buf   bytes.Buffer
	limit int
	trunc bool
}

func (b *cappedBuffer) Write(p []byte) (int, error) {
	origLen := len(p)
	if b.buf.Len() < b.limit {
		rem := b.limit - b.buf.Len()
		if len(p) > rem {
			b.buf.Write(p[:rem])
			b.trunc = true
		} else {
			b.buf.Write(p)
		}
	} else {
		b.trunc = true
	}
	return origLen, nil
}

func (b *cappedBuffer) String() string {
	s := b.buf.String()
	if b.trunc {
		s += "\n… [вывод обрезан до 256 КБ]"
	}
	return s
}

func cleanCompilerOutput(out, dir string) string {
	slashDir := filepath.ToSlash(dir)
	out = strings.ReplaceAll(out, dir+"\\", "")
	out = strings.ReplaceAll(out, dir+"/", "")
	out = strings.ReplaceAll(out, slashDir+"/", "")
	out = strings.ReplaceAll(out, dir, "")
	out = strings.ReplaceAll(out, slashDir, "")
	out = strings.ReplaceAll(out, userMainIdent, "main")
	return out
}

func parseCompileErrors(raw string) []CompileDiag {
	var diags []CompileDiag
	for _, line := range strings.Split(raw, "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		m := diagLineRe.FindStringSubmatch(line)
		if m == nil {
			continue
		}
		msg := m[3]
		// Filter out optimization notes if any slipped in.
		if isEscapeNoteMsg(msg) {
			continue
		}
		ln, _ := strconv.Atoi(m[1])
		col := 1
		if m[2] != "" {
			col, _ = strconv.Atoi(m[2])
		}
		diags = append(diags, CompileDiag{
			Line:    ln,
			Col:     col,
			Message: msg,
		})
	}
	return diags
}

func isEscapeNoteMsg(msg string) bool {
	return strings.Contains(msg, "escapes to heap") ||
		strings.Contains(msg, "moved to heap") ||
		strings.Contains(msg, "does not escape") ||
		strings.Contains(msg, "can inline") ||
		strings.Contains(msg, "inlining call") ||
		strings.Contains(msg, "cannot inline") ||
		strings.Contains(msg, "leaking param") ||
		strings.Contains(msg, "ignoring self-assignment") ||
		strings.Contains(msg, "devirtualizing")
}

func parseEscapeNotes(raw string) []EscapeNote {
	notes := make([]EscapeNote, 0)
	seen := make(map[string]bool)
	for _, line := range strings.Split(raw, "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") || strings.Contains(line, "goscope_harness.go") {
			continue
		}
		m := diagLineRe.FindStringSubmatch(line)
		if m == nil {
			continue
		}
		msg := m[3]
		kind, expl := classifyEscapeNote(msg)
		if kind == "" {
			continue
		}
		ln, _ := strconv.Atoi(m[1])
		col := 1
		if m[2] != "" {
			col, _ = strconv.Atoi(m[2])
		}
		key := fmt.Sprintf("%d:%d:%s", ln, col, msg)
		if seen[key] {
			continue
		}
		seen[key] = true
		notes = append(notes, EscapeNote{
			Line:          ln,
			Col:           col,
			Kind:          kind,
			Raw:           msg,
			ExplanationRu: expl,
		})
	}
	sort.Slice(notes, func(i, j int) bool {
		if notes[i].Line != notes[j].Line {
			return notes[i].Line < notes[j].Line
		}
		return notes[i].Col < notes[j].Col
	})
	return notes
}

func classifyEscapeNote(msg string) (kind string, expl string) {
	switch {
	case strings.Contains(msg, "escapes to heap"):
		return "heap", "Переменная убегает в кучу (heap) — будет отслеживаться сборщиком мусора."
	case strings.Contains(msg, "moved to heap"):
		return "heap", "Перемещена в кучу — ссылка переживает текущий стек-фрейм."
	case strings.Contains(msg, "does not escape"):
		return "stack", "Остаётся на стеке — нулевая нагрузка на GC."
	case strings.Contains(msg, "can inline"), strings.Contains(msg, "inlining call"):
		return "inline", "Компилятор встраивает функцию (inlining) для ускорения."
	case strings.Contains(msg, "leaking param"):
		return "heap", "Параметр утекает за пределы функции (в результат или внешнюю ссылку)."
	default:
		return "", ""
	}
}
