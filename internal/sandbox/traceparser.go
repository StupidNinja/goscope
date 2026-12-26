package sandbox

import (
	"bufio"
	"bytes"
	"context"
	"fmt"
	"os/exec"
	"sort"
	"strconv"
	"strings"
)

type stackFrame struct {
	Func string
	File string
	Line int
}

type parsedEvent struct {
	M               int64
	P               int64
	G               int64
	Kind            string
	Time            int64
	KV              map[string]string
	Attrs           map[string]string
	Stack           []stackFrame
	TransitionStack []stackFrame
}

func isHarnessFunc(fn string) bool {
	return strings.Contains(fn, "__sandbox_pipe_stdout") ||
		strings.Contains(fn, "__sandbox_pipe_stderr") ||
		strings.Contains(fn, "__sandbox_mem_sampler") ||
		strings.Contains(fn, "__sandbox_read_metrics")
}

func sanitizeFuncName(fn string) string {
	return strings.ReplaceAll(fn, userMainIdent, "main")
}

func shortFuncName(fn string) string {
	fn = sanitizeFuncName(fn)
	if idx := strings.LastIndex(fn, "/"); idx >= 0 {
		fn = fn[idx+1:]
	}
	return fn
}

func isMainGoFile(file string) bool {
	norm := strings.ReplaceAll(file, "\\", "/")
	return norm == "main.go" || strings.HasSuffix(norm, "/main.go")
}

func cleanFileName(file string) string {
	if file == "" {
		return ""
	}
	norm := strings.ReplaceAll(file, "\\", "/")
	base := norm
	if idx := strings.LastIndexByte(norm, '/'); idx >= 0 {
		base = norm[idx+1:]
	}
	if base == "main.go" {
		return "main.go"
	}
	if strings.Contains(norm, "goscope_harness.go") {
		return ""
	}
	if strings.Contains(norm, "/src/") {
		idx := strings.Index(norm, "/src/")
		return norm[idx+5:]
	}
	return base
}

func pickBestFrame(frames []stackFrame) stackFrame {
	for _, f := range frames {
		if isMainGoFile(f.File) {
			return stackFrame{
				Func: shortFuncName(f.Func),
				File: "main.go",
				Line: f.Line,
			}
		}
	}
	for _, f := range frames {
		if !strings.Contains(f.File, "goscope_harness.go") && !strings.HasPrefix(f.Func, "runtime.") && !strings.HasPrefix(f.Func, "internal/") {
			return stackFrame{
				Func: shortFuncName(f.Func),
				File: cleanFileName(f.File),
				Line: f.Line,
			}
		}
	}
	if len(frames) > 0 {
		return stackFrame{
			Func: shortFuncName(frames[0].Func),
			File: cleanFileName(frames[0].File),
			Line: frames[0].Line,
		}
	}
	return stackFrame{}
}

func compactStack(frames []stackFrame) []StackFrameInfo {
	if len(frames) == 0 {
		return nil
	}
	out := make([]StackFrameInfo, 0, min(len(frames), 8))
	for _, f := range frames {
		if strings.Contains(f.File, "goscope_harness.go") || isHarnessFunc(f.Func) {
			continue
		}
		fn := shortFuncName(f.Func)
		if fn == "" {
			continue
		}
		out = append(out, StackFrameInfo{
			Func: fn,
			File: cleanFileName(f.File),
			Line: f.Line,
		})
		if len(out) >= 8 {
			break
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func hasUserFrame(frames []stackFrame) bool {
	for _, f := range frames {
		if isMainGoFile(f.File) {
			return true
		}
	}
	return false
}

// parseKV parses key=value tokens from a go tool trace -d=parsed line,
// handling Go-quoted strings and bracketed Attributes=[...] safely.
func parseKV(s string) (kv map[string]string, attrs map[string]string) {
	kv = make(map[string]string)
	attrs = make(map[string]string)
	i := 0
	n := len(s)
	skipSpaces := func() {
		for i < n && (s[i] == ' ' || s[i] == '\t') {
			i++
		}
	}
	readQuoted := func() (string, bool) {
		if i >= n || s[i] != '"' {
			return "", false
		}
		start := i
		i++
		escaped := false
		for i < n {
			c := s[i]
			if escaped {
				escaped = false
			} else if c == '\\' {
				escaped = true
			} else if c == '"' {
				i++
				raw := s[start:i]
				uq, err := strconv.Unquote(raw)
				if err != nil {
					return raw[1 : len(raw)-1], true
				}
				return uq, true
			}
			i++
		}
		return s[start+1:], true
	}

	for {
		skipSpaces()
		if i >= n {
			break
		}
		eq := strings.IndexByte(s[i:], '=')
		if eq < 0 {
			break
		}
		key := s[i : i+eq]
		i += eq + 1
		if i >= n {
			kv[key] = ""
			break
		}
		if key == "Attributes" && s[i] == '[' {
			i++
			for {
				skipSpaces()
				if i >= n {
					break
				}
				if s[i] == ']' {
					i++
					break
				}
				ak, ok := readQuoted()
				if !ok {
					// Skip to closing bracket
					if end := strings.IndexByte(s[i:], ']'); end >= 0 {
						i += end + 1
					} else {
						i = n
					}
					break
				}
				if i < n && s[i] == '=' {
					i++
				}
				valStart := i
				for i < n && s[i] != ' ' && s[i] != ']' {
					i++
				}
				attrs[ak] = s[valStart:i]
			}
			continue
		}
		if s[i] == '"' {
			val, _ := readQuoted()
			kv[key] = val
			continue
		}
		if s[i] == '[' {
			start := i
			depth := 0
			for i < n {
				if s[i] == '[' {
					depth++
				} else if s[i] == ']' {
					depth--
					if depth == 0 {
						i++
						break
					}
				}
				i++
			}
			kv[key] = s[start:i]
			continue
		}
		valStart := i
		for i < n && s[i] != ' ' && s[i] != '\t' {
			i++
		}
		kv[key] = s[valStart:i]
	}
	return kv, attrs
}

func parseEventHeader(line string) (*parsedEvent, bool) {
	if !strings.HasPrefix(line, "M=") {
		return nil, false
	}
	// First 5 space-separated tokens: M=<int> P=<int> G=<int> <Kind> Time=<int64>
	parts := make([]string, 0, 6)
	rest := line
	for k := 0; k < 5; k++ {
		rest = strings.TrimLeft(rest, " ")
		sp := strings.IndexByte(rest, ' ')
		if sp < 0 {
			if k == 4 {
				parts = append(parts, rest)
				rest = ""
				break
			}
			return nil, false
		}
		parts = append(parts, rest[:sp])
		rest = rest[sp+1:]
	}
	if len(parts) < 5 {
		return nil, false
	}
	mVal, err := strconv.ParseInt(strings.TrimPrefix(parts[0], "M="), 10, 64)
	if err != nil {
		return nil, false
	}
	pVal, err := strconv.ParseInt(strings.TrimPrefix(parts[1], "P="), 10, 64)
	if err != nil {
		return nil, false
	}
	gVal, err := strconv.ParseInt(strings.TrimPrefix(parts[2], "G="), 10, 64)
	if err != nil {
		return nil, false
	}
	timeVal, err := strconv.ParseInt(strings.TrimPrefix(parts[4], "Time="), 10, 64)
	if err != nil {
		return nil, false
	}
	kv, attrs := parseKV(rest)
	return &parsedEvent{
		M:     mVal,
		P:     pVal,
		G:     gVal,
		Kind:  parts[3],
		Time:  timeVal,
		KV:    kv,
		Attrs: attrs,
	}, true
}

func parseUint64Value(s string) (uint64, bool) {
	if strings.HasPrefix(s, "Uint64(") && strings.HasSuffix(s, ")") {
		v, err := strconv.ParseUint(s[len("Uint64("):len(s)-1], 10, 64)
		return v, err == nil
	}
	v, err := strconv.ParseUint(s, 10, 64)
	return v, err == nil
}

func parseResourceID(s string, prefix string) (int64, bool) {
	if strings.HasPrefix(s, prefix+"(") && strings.HasSuffix(s, ")") {
		v, err := strconv.ParseInt(s[len(prefix)+1:len(s)-1], 10, 64)
		return v, err == nil
	}
	return 0, false
}

func parseGoTransition(kv map[string]string) (goID int64, oldState, newState string, ok bool) {
	idStr, hasID := kv["GoID"]
	if !hasID {
		return 0, "", "", false
	}
	id, err := strconv.ParseInt(idStr, 10, 64)
	if err != nil {
		return 0, "", "", false
	}
	// Transition token appears as "Old->New" with empty value after splitting,
	// so handle it via raw token lookup fallback if needed.
	return id, "", "", true
}

func extractArrowTransition(line string) (oldState, newState string, ok bool) {
	// Search for State->State token outside quotes.
	inQuote := false
	escaped := false
	start := -1
	for i := 0; i <= len(line); i++ {
		var c byte
		if i < len(line) {
			c = line[i]
		} else {
			c = ' '
		}
		if inQuote {
			if escaped {
				escaped = false
			} else if c == '\\' {
				escaped = true
			} else if c == '"' {
				inQuote = false
			}
			continue
		}
		if c == '"' {
			inQuote = true
			start = -1
			continue
		}
		if c == ' ' || c == '\t' {
			if start >= 0 {
				tok := line[start:i]
				if arrow := strings.Index(tok, "->"); arrow > 0 && arrow+2 < len(tok) {
					return tok[:arrow], tok[arrow+2:], true
				}
				start = -1
			}
		} else if start < 0 {
			start = i
		}
	}
	return "", "", false
}

func parseStackFrameFunc(line string) string {
	t := strings.TrimSpace(line)
	if idx := strings.Index(t, " @ "); idx >= 0 {
		t = t[:idx]
	}
	return t
}

func parseStackFrameLoc(line string) (string, int) {
	t := strings.TrimSpace(line)
	colon := strings.LastIndexByte(t, ':')
	if colon < 0 {
		return t, 0
	}
	ln, err := strconv.Atoi(t[colon+1:])
	if err != nil {
		return t, 0
	}
	return t[:colon], ln
}

func mapGoState(s string) string {
	switch s {
	case "Running":
		return "running"
	case "Runnable":
		return "runnable"
	case "Waiting":
		return "waiting"
	case "Syscall":
		return "syscall"
	default:
		return ""
	}
}

func isSystemGoroutineFunc(entry string) bool {
	if entry == "" {
		return false
	}
	if entry == "runtime.main" || entry == "main.main" || strings.Contains(entry, userMainIdent) {
		return false
	}
	return strings.HasPrefix(entry, "runtime.") || strings.HasPrefix(entry, "runtime/trace.")
}

func friendlyGoroutineName(id int64, entry, gcLabel string, isMain bool) string {
	if isMain {
		return "main"
	}
	if gcLabel != "" {
		return gcLabel
	}
	switch entry {
	case "runtime.bgscavenge":
		return "GC Scavenger"
	case "runtime.bgsweep":
		return "GC Sweeper"
	case "runtime.forcegchelper":
		return "GC Force Helper"
	case "runtime.gcBgMarkWorker":
		return "GC Mark Worker"
	case "runtime.runfinq":
		return "Finalizer"
	case "runtime.timerproc", "runtime.timerWhen":
		return "Timer"
	}
	if entry == "" {
		return fmt.Sprintf("G%d", id)
	}
	short := shortFuncName(entry)
	// Keep closure names compact.
	short = strings.TrimPrefix(short, "main.")
	if strings.HasPrefix(short, "runtime.") {
		return strings.TrimPrefix(short, "runtime.")
	}
	return fmt.Sprintf("G%d · %s", id, short)
}

func reasonRu(reason string) string {
	switch reason {
	case "chan receive":
		return "ожидание чтения из канала"
	case "chan send":
		return "ожидание записи в канал"
	case "select":
		return "ожидание select"
	case "select (no cases)":
		return "вечное ожидание select{}"
	case "sync.Mutex.Lock", "sync mutex lock":
		return "ожидание мьютекса"
	case "sync.WaitGroup.Wait":
		return "ожидание WaitGroup"
	case "sync.Cond.Wait":
		return "ожидание Cond"
	case "sleep":
		return "сон (time.Sleep)"
	case "GC mark assist wait for work":
		return "ожидание работы GC Mark Assist"
	case "GC background sweeper wait":
		return "ожидание GC Sweeper"
	case "GC worker (idle)":
		return "GC worker простаивает"
	case "GC scavenge wait":
		return "ожидание GC Scavenger"
	case "force gc (idle)":
		return "ожидание принудительного GC"
	case "finalizer wait":
		return "ожидание финализатора"
	case "preempted":
		return "вытеснена планировщиком"
	case "runtime.Gosched":
		return "добровольная уступка (Gosched)"
	case "wait until GC ends":
		return "ожидание завершения GC"
	case "":
		return "ожидание"
	default:
		return reason
	}
}

// ParseTrace runs `go tool trace -d=parsed` on tracePath and produces normalized TraceData.
func ParseTrace(ctx context.Context, tracePath string, stats *harnessStatsFile) (*TraceData, error) {
	cmd := exec.CommandContext(ctx, "go", "tool", "trace", "-d=parsed", tracePath)
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, fmt.Errorf("trace stdout pipe: %w", err)
	}
	var stderrBuf bytes.Buffer
	cmd.Stderr = &stderrBuf

	if err := cmd.Start(); err != nil {
		return nil, fmt.Errorf("start go tool trace: %w", err)
	}

	var events []parsedEvent
	var current *parsedEvent
	stackSection := 0 // 0=none, 1=TransitionStack, 2=Stack

	flushCurrent := func() {
		if current != nil {
			events = append(events, *current)
			current = nil
		}
		stackSection = 0
	}

	scanner := bufio.NewScanner(stdout)
	scanner.Buffer(make([]byte, 64*1024), 4*1024*1024)
	for scanner.Scan() {
		line := scanner.Text()
		if line == "" {
			continue
		}
		if line == "TransitionStack=" {
			stackSection = 1
			continue
		}
		if line == "Stack=" {
			stackSection = 2
			continue
		}
		if strings.HasPrefix(line, "\t") && current != nil && stackSection != 0 {
			if strings.HasPrefix(line, "\t\t") {
				file, ln := parseStackFrameLoc(line)
				if stackSection == 1 && len(current.TransitionStack) > 0 {
					idx := len(current.TransitionStack) - 1
					current.TransitionStack[idx].File = file
					current.TransitionStack[idx].Line = ln
				} else if stackSection == 2 && len(current.Stack) > 0 {
					idx := len(current.Stack) - 1
					current.Stack[idx].File = file
					current.Stack[idx].Line = ln
				}
			} else {
				sf := stackFrame{Func: parseStackFrameFunc(line)}
				if stackSection == 1 {
					current.TransitionStack = append(current.TransitionStack, sf)
				} else {
					current.Stack = append(current.Stack, sf)
				}
			}
			continue
		}
		if ev, ok := parseEventHeader(line); ok {
			flushCurrent()
			// Preserve raw header transition token since parseKV skips bare "A->B" tokens.
			if ev.Kind == "StateTransition" {
				if oldS, newS, found := extractArrowTransition(line); found {
					ev.KV["__old"] = oldS
					ev.KV["__new"] = newS
				}
			}
			current = ev
		}
	}
	flushCurrent()

	if scanErr := scanner.Err(); scanErr != nil {
		_ = cmd.Wait()
		return nil, fmt.Errorf("read trace output: %w", scanErr)
	}
	if waitErr := cmd.Wait(); waitErr != nil {
		return nil, fmt.Errorf("go tool trace failed: %w (%s)", waitErr, strings.TrimSpace(stderrBuf.String()))
	}

	return buildTraceData(events, stats), nil
}

type gStateTracker struct {
	id         int64
	entryFunc  string
	isSystem   bool
	isGCWorker bool
	gcLabel    string
	isMain     bool
	isHarness  bool
	createdBy  int64
	createFile string
	createLine int

	startTime int64
	endTime   int64
	exited    bool

	curState  string
	curStart  int64
	curReason string
	curProc   int64
	curThread int64
	curFile   string
	curLine   int
	curFunc   string
	curStack  []StackFrameInfo

	lastWaitReason string
	inAssist       bool

	spans []rawSpan
}

type rawSpan struct {
	Start  int64
	End    int64
	State  string
	Reason string
	Proc   int64
	Thread int64
	File   string
	Line   int
	Func   string
	Stack  []StackFrameInfo
}

type rawProcSpan struct {
	Proc       int64
	Start      int64
	End        int64
	GoID       int64
	Thread     int64
	IsGCAssist bool
}

type rawGCPhase struct {
	Kind           string
	Name           string
	Start          int64
	End            int64
	Proc           int64
	GoID           int64
	SweptBytes     uint64
	ReclaimedBytes uint64
}

type rawEdge struct {
	Kind   string
	Time   int64
	FromG  int64
	ToG    int64
	Reason string
	File   string
	Line   int
}

type rawMetric struct {
	Time int64
	Name string
	Val  uint64
}

type rawLog struct {
	Time   int64
	Stream string
	Text   string
	GoID   int64
}

type rawEvent struct {
	Time      int64
	Kind      string
	GoID      int64
	OtherGoID int64
	Proc      int64
	Title     string
	Detail    string
	File      string
	Line      int
}

func buildTraceData(events []parsedEvent, stats *harnessStatsFile) *TraceData {
	if len(events) == 0 {
		return &TraceData{
			NumProcs:   1,
			Goroutines: []GoroutineInfo{},
			ProcSpans:  []ProcSpan{},
			GCPhases:   []GCPhase{},
			GCCycles:   []GCCycle{},
			Edges:      []CausalEdge{},
			MemSamples: []MemSample{},
			Logs:       []LogEntry{},
			Events:     []TimelineEvent{},
		}
	}

	firstTs := events[0].Time
	lastTs := events[len(events)-1].Time
	syncStart := int64(0)
	syncEnd := int64(0)
	maxProcs := 1

	trackers := make(map[int64]*gStateTracker)
	getTracker := func(id int64) *gStateTracker {
		tr, ok := trackers[id]
		if !ok {
			tr = &gStateTracker{
				id:        id,
				createdBy: -1,
				curProc:   -1,
				curThread: -1,
			}
			trackers[id] = tr
		}
		return tr
	}

	// Pass 1: discover sync markers, goroutine labels, entry funcs, main, and harness goroutines.
	for _, ev := range events {
		switch ev.Kind {
		case "Log":
			cat := ev.KV["Category"]
			msg := ev.KV["Message"]
			if cat == "__sandbox_sync" {
				if msg == "start" && syncStart == 0 {
					syncStart = ev.Time
				} else if msg == "end" {
					syncEnd = ev.Time
				}
			}
		case "Metric":
			if ev.KV["Name"] == "/sched/gomaxprocs:threads" {
				if v, ok := parseUint64Value(ev.KV["Value"]); ok && int(v) > maxProcs {
					maxProcs = int(v)
				}
			}
		case "Label":
			lbl := ev.KV["Label"]
			if gID, ok := parseResourceID(ev.KV["Resource"], "Goroutine"); ok {
				tr := getTracker(gID)
				if strings.HasPrefix(lbl, "GC ") {
					tr.isGCWorker = true
					tr.isSystem = true
					tr.gcLabel = lbl
				}
			}
		case "StateTransition":
			if strings.HasPrefix(ev.KV["Resource"], "Goroutine(") {
				if gID, ok := parseResourceID(ev.KV["Resource"], "Goroutine"); ok {
					tr := getTracker(gID)
					if tr.entryFunc == "" && len(ev.TransitionStack) > 0 {
						fn := ev.TransitionStack[len(ev.TransitionStack)-1].Func
						tr.entryFunc = sanitizeFuncName(fn)
						if isHarnessFunc(fn) {
							tr.isHarness = true
						}
						for _, f := range ev.TransitionStack {
							if isHarnessFunc(f.Func) {
								tr.isHarness = true
								break
							}
						}
						if tr.entryFunc == "runtime.main" || tr.entryFunc == "main.main" || tr.id == 1 {
							tr.isMain = true
						}
						if !tr.isMain && isSystemGoroutineFunc(tr.entryFunc) {
							tr.isSystem = true
						}
					}
					if tr.entryFunc != "" && isSystemGoroutineFunc(tr.entryFunc) && !tr.isMain {
						tr.isSystem = true
					}
					if tr.entryFunc == "runtime.main" || tr.entryFunc == "main.main" || tr.id == 1 {
						tr.isMain = true
					}
					if strings.HasPrefix(tr.entryFunc, "runtime/trace.") ||
						strings.HasPrefix(tr.entryFunc, "runtime/pprof.") ||
						strings.Contains(tr.entryFunc, "traceStartReadCPU") ||
						strings.Contains(tr.entryFunc, "traceAdvancerState") {
						tr.isHarness = true
					}
				}
			}
		}
	}

	if syncStart == 0 {
		syncStart = firstTs
	}
	if syncEnd == 0 || syncEnd <= syncStart {
		syncEnd = lastTs
	}
	if syncEnd < syncStart {
		syncEnd = syncStart
	}

	// Pass 2: build spans, proc usage, GC phases, causal edges, metrics, and logs.
	var procSpans []rawProcSpan
	activeProc := make(map[int64]*rawProcSpan)

	closeProcSpan := func(p int64, ts int64) {
		if ps, ok := activeProc[p]; ok {
			if ts > ps.Start {
				ps.End = ts
				procSpans = append(procSpans, *ps)
			}
			delete(activeProc, p)
		}
	}

	closeGoroutineSpan := func(tr *gStateTracker, ts int64) {
		if tr.curState == "" {
			return
		}
		if ts > tr.curStart {
			st := tr.curState
			if st == "running" && tr.inAssist {
				st = "gc_assist"
			}
			tr.spans = append(tr.spans, rawSpan{
				Start:  tr.curStart,
				End:    ts,
				State:  st,
				Reason: tr.curReason,
				Proc:   tr.curProc,
				Thread: tr.curThread,
				File:   tr.curFile,
				Line:   tr.curLine,
				Func:   tr.curFunc,
				Stack:  tr.curStack,
			})
		}
	}

	openSTW := (*rawGCPhase)(nil)
	openMark := (*rawGCPhase)(nil)
	openSweep := make(map[int64]*rawGCPhase)
	openAssist := make(map[int64]*rawGCPhase)
	openTasks := make(map[uint64]*UserTask)
	var rawTasks []UserTask
	openRegions := make(map[int64][]*UserRegion)
	var rawRegions []UserRegion
	var rawUserLogs []UserLog
	var gcPhases []rawGCPhase
	var rawEdges []rawEdge
	var rawMetrics []rawMetric
	var rawLogs []rawLog
	var rawEvents []rawEvent

	for _, ev := range events {
		switch ev.Kind {
		case "Log":
			cat := ev.KV["Category"]
			msg := ev.KV["Message"]
			if cat == "__sandbox_stdout" || cat == "__sandbox_stderr" {
				stream := "stdout"
				if cat == "__sandbox_stderr" {
					stream = "stderr"
				}
				rawLogs = append(rawLogs, rawLog{
					Time:   ev.Time,
					Stream: stream,
					Text:   msg,
					GoID:   ev.G,
				})
				rawEvents = append(rawEvents, rawEvent{
					Time:   ev.Time,
					Kind:   stream,
					GoID:   ev.G,
					Proc:   ev.P,
					Title:  fmt.Sprintf("%s: %s", stream, truncateStr(msg, 64)),
					Detail: msg,
				})
			} else if !strings.HasPrefix(cat, "__sandbox_") && cat != "" {
				taskID, _ := parseUint64Value(ev.KV["Task"])
				best := pickBestFrame(ev.Stack)
				rawUserLogs = append(rawUserLogs, UserLog{
					TaskID:   taskID,
					Category: cat,
					Message:  msg,
					GoID:     ev.G,
					TimeNs:   ev.Time,
					File:     best.File,
					Line:     best.Line,
				})
				rawEvents = append(rawEvents, rawEvent{
					Time:   ev.Time,
					Kind:   "user_log",
					GoID:   ev.G,
					Proc:   ev.P,
					Title:  fmt.Sprintf("trace.Log [%s]", cat),
					Detail: msg,
					File:   best.File,
					Line:   best.Line,
				})
			}

		case "TaskBegin":
			id, _ := parseUint64Value(ev.KV["ID"])
			parent, _ := parseUint64Value(ev.KV["Parent"])
			if parent == ^uint64(0) {
				parent = 0
			}
			taskType := ev.KV["Type"]
			best := pickBestFrame(ev.Stack)
			openTasks[id] = &UserTask{
				ID:       id,
				ParentID: parent,
				Name:     taskType,
				GoID:     ev.G,
				StartNs:  ev.Time,
				EndNs:    ev.Time,
				File:     best.File,
				Line:     best.Line,
			}
			rawEvents = append(rawEvents, rawEvent{
				Time:   ev.Time,
				Kind:   "task",
				GoID:   ev.G,
				Proc:   ev.P,
				Title:  fmt.Sprintf("Task #%d: %s", id, taskType),
				Detail: fmt.Sprintf("G%d", ev.G),
				File:   best.File,
				Line:   best.Line,
			})

		case "TaskEnd":
			id, _ := parseUint64Value(ev.KV["ID"])
			if tk, ok := openTasks[id]; ok {
				tk.EndNs = ev.Time
				rawTasks = append(rawTasks, *tk)
				delete(openTasks, id)
			} else if id > 0 {
				rawTasks = append(rawTasks, UserTask{
					ID:      id,
					Name:    ev.KV["Type"],
					GoID:    ev.G,
					StartNs: syncStart,
					EndNs:   ev.Time,
				})
			}

		case "RegionBegin":
			taskID, _ := parseUint64Value(ev.KV["Task"])
			regType := ev.KV["Type"]
			best := pickBestFrame(ev.Stack)
			stack := openRegions[ev.G]
			reg := &UserRegion{
				TaskID:  taskID,
				Name:    regType,
				GoID:    ev.G,
				Depth:   len(stack),
				StartNs: ev.Time,
				EndNs:   ev.Time,
				File:    best.File,
				Line:    best.Line,
			}
			openRegions[ev.G] = append(stack, reg)
			rawEvents = append(rawEvents, rawEvent{
				Time:   ev.Time,
				Kind:   "region",
				GoID:   ev.G,
				Proc:   ev.P,
				Title:  fmt.Sprintf("Region: %s", regType),
				Detail: fmt.Sprintf("G%d", ev.G),
				File:   best.File,
				Line:   best.Line,
			})

		case "RegionEnd":
			regType := ev.KV["Type"]
			stack := openRegions[ev.G]
			if len(stack) > 0 {
				matchIdx := len(stack) - 1
				for i := len(stack) - 1; i >= 0; i-- {
					if stack[i].Name == regType || regType == "" {
						matchIdx = i
						break
					}
				}
				reg := stack[matchIdx]
				reg.EndNs = ev.Time
				rawRegions = append(rawRegions, *reg)
				openRegions[ev.G] = append(stack[:matchIdx], stack[matchIdx+1:]...)
			}

		case "Metric":
			name := ev.KV["Name"]
			if v, ok := parseUint64Value(ev.KV["Value"]); ok {
				if name == "/memory/classes/heap/objects:bytes" || name == "/gc/heap/goal:bytes" {
					rawMetrics = append(rawMetrics, rawMetric{
						Time: ev.Time,
						Name: name,
						Val:  v,
					})
				}
			}

		case "RangeActive", "RangeBegin":
			name := ev.KV["Name"]
			scope := ev.KV["Scope"]
			switch {
			case strings.HasPrefix(name, "stop-the-world"):
				if openSTW != nil && ev.Time > openSTW.Start {
					openSTW.End = ev.Time
					gcPhases = append(gcPhases, *openSTW)
				}
				openSTW = &rawGCPhase{
					Kind:  "stw",
					Name:  name,
					Start: ev.Time,
					End:   ev.Time,
					Proc:  ev.P,
					GoID:  ev.G,
				}
				rawEvents = append(rawEvents, rawEvent{
					Time:   ev.Time,
					Kind:   "stw",
					GoID:   ev.G,
					Proc:   ev.P,
					Title:  "Пауза Stop-The-World",
					Detail: name,
				})
			case name == "GC concurrent mark phase":
				if openMark != nil && ev.Time > openMark.Start {
					openMark.End = ev.Time
					gcPhases = append(gcPhases, *openMark)
				}
				openMark = &rawGCPhase{
					Kind:  "mark",
					Name:  "Конкурентная маркировка (Mark)",
					Start: ev.Time,
					End:   ev.Time,
					Proc:  ev.P,
					GoID:  ev.G,
				}
				rawEvents = append(rawEvents, rawEvent{
					Time:   ev.Time,
					Kind:   "gc_start",
					GoID:   ev.G,
					Proc:   ev.P,
					Title:  "Старт GC (Concurrent Mark)",
					Detail: "Сборщик мусора начинает трёхцветную разметку живых объектов",
				})
			case name == "GC incremental sweep":
				pID := ev.P
				if id, ok := parseResourceID(scope, "Proc"); ok {
					pID = id
				}
				if old, ok := openSweep[pID]; ok && ev.Time > old.Start {
					old.End = ev.Time
					gcPhases = append(gcPhases, *old)
				}
				openSweep[pID] = &rawGCPhase{
					Kind:  "sweep",
					Name:  "Инкрементальная очистка (Sweep)",
					Start: ev.Time,
					End:   ev.Time,
					Proc:  pID,
					GoID:  ev.G,
				}
			case name == "GC mark assist":
				gID := ev.G
				if id, ok := parseResourceID(scope, "Goroutine"); ok {
					gID = id
				}
				if gID >= 0 {
					tr := getTracker(gID)
					if !tr.inAssist {
						if tr.curState == "running" {
							closeGoroutineSpan(tr, ev.Time)
							tr.curStart = ev.Time
						}
						tr.inAssist = true
						if tr.curProc >= 0 {
							if ps, ok := activeProc[tr.curProc]; ok && ps.GoID == gID && !ps.IsGCAssist {
								closeProcSpan(tr.curProc, ev.Time)
								activeProc[tr.curProc] = &rawProcSpan{
									Proc:       tr.curProc,
									Start:      ev.Time,
									GoID:       gID,
									Thread:     tr.curThread,
									IsGCAssist: true,
								}
							}
						}
					}
					if old, ok := openAssist[gID]; ok && ev.Time > old.Start {
						old.End = ev.Time
						gcPhases = append(gcPhases, *old)
					}
					openAssist[gID] = &rawGCPhase{
						Kind:  "assist",
						Name:  "GC Mark Assist",
						Start: ev.Time,
						End:   ev.Time,
						Proc:  ev.P,
						GoID:  gID,
					}
					if !tr.isHarness {
						rawEvents = append(rawEvents, rawEvent{
							Time:   ev.Time,
							Kind:   "assist",
							GoID:   gID,
							Proc:   ev.P,
							Title:  fmt.Sprintf("GC Mark Assist на G%d", gID),
							Detail: "Горутина помогает сборщику мусора размечать объекты из-за активных аллокаций",
						})
					}
				}
			}

		case "RangeEnd":
			name := ev.KV["Name"]
			scope := ev.KV["Scope"]
			switch {
			case strings.HasPrefix(name, "stop-the-world"):
				if openSTW != nil {
					if ev.Time >= openSTW.Start {
						openSTW.End = ev.Time
						gcPhases = append(gcPhases, *openSTW)
					}
					openSTW = nil
				}
			case name == "GC concurrent mark phase":
				if openMark != nil {
					if ev.Time >= openMark.Start {
						openMark.End = ev.Time
						gcPhases = append(gcPhases, *openMark)
					}
					openMark = nil
				}
				rawEvents = append(rawEvents, rawEvent{
					Time:   ev.Time,
					Kind:   "gc_end",
					GoID:   ev.G,
					Proc:   ev.P,
					Title:  "Завершение фазы GC Mark",
					Detail: "Разметка завершена, память постепенно возвращается в Sweep",
				})
			case name == "GC incremental sweep":
				pID := ev.P
				if id, ok := parseResourceID(scope, "Proc"); ok {
					pID = id
				}
				if sw, ok := openSweep[pID]; ok {
					sw.End = ev.Time
					if sb, ok := parseUint64Value(ev.Attrs["swept bytes"]); ok {
						sw.SweptBytes = sb
					}
					if rb, ok := parseUint64Value(ev.Attrs["reclaimed bytes"]); ok {
						sw.ReclaimedBytes = rb
					}
					if sw.End >= sw.Start {
						gcPhases = append(gcPhases, *sw)
					}
					delete(openSweep, pID)
				}
			case name == "GC mark assist":
				gID := ev.G
				if id, ok := parseResourceID(scope, "Goroutine"); ok {
					gID = id
				}
				if gID >= 0 {
					tr := getTracker(gID)
					if tr.inAssist {
						if tr.curState == "running" {
							closeGoroutineSpan(tr, ev.Time)
							tr.curStart = ev.Time
						}
						tr.inAssist = false
						if tr.curProc >= 0 {
							if ps, ok := activeProc[tr.curProc]; ok && ps.GoID == gID && ps.IsGCAssist {
								closeProcSpan(tr.curProc, ev.Time)
								activeProc[tr.curProc] = &rawProcSpan{
									Proc:       tr.curProc,
									Start:      ev.Time,
									GoID:       gID,
									Thread:     tr.curThread,
									IsGCAssist: false,
								}
							}
						}
					}
					if as, ok := openAssist[gID]; ok {
						as.End = ev.Time
						if as.End >= as.Start {
							gcPhases = append(gcPhases, *as)
						}
						delete(openAssist, gID)
					}
				}
			}

		case "StateTransition":
			gID, ok := parseResourceID(ev.KV["Resource"], "Goroutine")
			if !ok {
				continue
			}
			oldS := ev.KV["__old"]
			newS := ev.KV["__new"]
			reason := ev.KV["Reason"]
			tr := getTracker(gID)

			if tr.startTime == 0 {
				tr.startTime = ev.Time
			}

			best := pickBestFrame(ev.Stack)

			// Spawn metadata and edge.
			if (oldS == "NotExist") && (newS == "Runnable" || newS == "Waiting" || newS == "Running") {
				tr.startTime = ev.Time
				if ev.G >= 0 && ev.G != gID {
					tr.createdBy = ev.G
				}
				if best.File != "" {
					tr.createFile = best.File
					tr.createLine = best.Line
				}
				if !tr.isHarness {
					parentG := ev.G
					if parentG >= 0 && !getTracker(parentG).isHarness {
						rawEdges = append(rawEdges, rawEdge{
							Kind:  "spawn",
							Time:  ev.Time,
							FromG: parentG,
							ToG:   gID,
							File:  best.File,
							Line:  best.Line,
						})
					}
					if !tr.isSystem {
						rawEvents = append(rawEvents, rawEvent{
							Time:      ev.Time,
							Kind:      "spawn",
							GoID:      gID,
							OtherGoID: parentG,
							Proc:      ev.P,
							Title:     fmt.Sprintf("Создана горутина G%d", gID),
							Detail:    fmt.Sprintf("Создана из G%d (%s)", parentG, best.Func),
							File:      best.File,
							Line:      best.Line,
						})
					}
				}
			}

			// Unblock edge.
			if oldS == "Waiting" && newS == "Runnable" && ev.G >= 0 && ev.G != gID {
				parentTr := getTracker(ev.G)
				if !tr.isHarness && !parentTr.isHarness {
					r := tr.lastWaitReason
					if r == "" {
						r = reason
					}
					rawEdges = append(rawEdges, rawEdge{
						Kind:   "unblock",
						Time:   ev.Time,
						FromG:  ev.G,
						ToG:    gID,
						Reason: r,
						File:   best.File,
						Line:   best.Line,
					})
					if !tr.isSystem || tr.isGCWorker {
						rawEvents = append(rawEvents, rawEvent{
							Time:      ev.Time,
							Kind:      "unblock",
							GoID:      gID,
							OtherGoID: ev.G,
							Proc:      ev.P,
							Title:     fmt.Sprintf("G%d разблокировала G%d", ev.G, gID),
							Detail:    fmt.Sprintf("Причина ожидания: %s", reasonRu(r)),
							File:      best.File,
							Line:      best.Line,
						})
					}
				}
			}

			// Close previous state span and proc span if leaving Running.
			prevState := tr.curState
			prevProc := tr.curProc
			closeGoroutineSpan(tr, ev.Time)
			if prevState == "running" && prevProc >= 0 {
				if ps, ok := activeProc[prevProc]; ok && ps.GoID == gID {
					closeProcSpan(prevProc, ev.Time)
				}
			}

			if newS == "NotExist" {
				tr.curState = ""
				tr.endTime = ev.Time
				tr.exited = true
				tr.curProc = -1
				if !tr.isHarness && !tr.isSystem {
					rawEvents = append(rawEvents, rawEvent{
						Time:   ev.Time,
						Kind:   "exit",
						GoID:   gID,
						Proc:   ev.P,
						Title:  fmt.Sprintf("G%d завершилась", gID),
						Detail: sanitizeFuncName(tr.entryFunc),
					})
				}
				continue
			}

			mapped := mapGoState(newS)
			if mapped == "" {
				tr.curState = ""
				continue
			}
			tr.curState = mapped
			tr.curStart = ev.Time
			tr.curReason = reason
			tr.curProc = ev.P
			tr.curThread = ev.M
			tr.curFile = best.File
			tr.curLine = best.Line
			tr.curFunc = best.Func
			if hasUserFrame(ev.TransitionStack) && !hasUserFrame(ev.Stack) {
				tr.curStack = compactStack(ev.TransitionStack)
			} else if len(ev.Stack) > 0 {
				tr.curStack = compactStack(ev.Stack)
			} else if len(ev.TransitionStack) > 0 {
				tr.curStack = compactStack(ev.TransitionStack)
			} else {
				tr.curStack = nil
			}

			if mapped == "waiting" {
				tr.lastWaitReason = reason
				if !tr.isHarness && !tr.isSystem && reason != "" {
					rawEvents = append(rawEvents, rawEvent{
						Time:   ev.Time,
						Kind:   "wait",
						GoID:   gID,
						Proc:   ev.P,
						Title:  fmt.Sprintf("G%d ждёт (%s)", gID, reason),
						Detail: reasonRu(reason),
						File:   best.File,
						Line:   best.Line,
					})
				}
			}

			if mapped == "running" && ev.P >= 0 {
				closeProcSpan(ev.P, ev.Time)
				activeProc[ev.P] = &rawProcSpan{
					Proc:       ev.P,
					Start:      ev.Time,
					GoID:       gID,
					Thread:     ev.M,
					IsGCAssist: tr.inAssist,
				}
			}
		}
	}

	// Close any still-open spans at lastTs.
	for _, tr := range trackers {
		closeGoroutineSpan(tr, lastTs)
	}
	for p := range activeProc {
		closeProcSpan(p, lastTs)
	}
	if openSTW != nil && lastTs >= openSTW.Start {
		openSTW.End = lastTs
		gcPhases = append(gcPhases, *openSTW)
	}
	if openMark != nil && lastTs >= openMark.Start {
		openMark.End = lastTs
		gcPhases = append(gcPhases, *openMark)
	}
	for _, sw := range openSweep {
		if lastTs >= sw.Start {
			sw.End = lastTs
			gcPhases = append(gcPhases, *sw)
		}
	}
	for _, as := range openAssist {
		if lastTs >= as.Start {
			as.End = lastTs
			gcPhases = append(gcPhases, *as)
		}
	}
	for _, tk := range openTasks {
		if lastTs >= tk.StartNs {
			tk.EndNs = lastTs
			rawTasks = append(rawTasks, *tk)
		}
	}
	for _, stack := range openRegions {
		for _, reg := range stack {
			if lastTs >= reg.StartNs {
				reg.EndNs = lastTs
				rawRegions = append(rawRegions, *reg)
			}
		}
	}

	origin := syncStart
	durationNs := syncEnd - syncStart
	if durationNs <= 0 {
		origin = firstTs
		durationNs = lastTs - firstTs
		if durationNs <= 0 {
			durationNs = 1
		}
	}

	// Helper to clamp an interval to [0, durationNs].
	clampInterval := func(start, end int64) (int64, int64, bool) {
		s := start - origin
		e := end - origin
		if e <= 0 || s >= durationNs {
			return 0, 0, false
		}
		if s < 0 {
			s = 0
		}
		if e > durationNs {
			e = durationNs
		}
		if e <= s {
			return 0, 0, false
		}
		return s, e, true
	}

	// Find main goroutine ID and build GoroutineInfo list.
	var mainGoID int64 = 1
	goroutines := make([]GoroutineInfo, 0, len(trackers))
	nameByID := make(map[int64]string, len(trackers))
	infoByID := make(map[int64]*gStateTracker, len(trackers))

	for _, tr := range trackers {
		if tr.isHarness {
			continue
		}
		if tr.isMain {
			mainGoID = tr.id
		}
		infoByID[tr.id] = tr
		name := friendlyGoroutineName(tr.id, tr.entryFunc, tr.gcLabel, tr.isMain)
		nameByID[tr.id] = name
	}

	for _, tr := range infoByID {
		g := GoroutineInfo{
			ID:            tr.id,
			Name:          nameByID[tr.id],
			EntryFunc:     sanitizeFuncName(tr.entryFunc),
			IsSystem:      tr.isSystem,
			IsGCWorker:    tr.isGCWorker,
			GCLabel:       tr.gcLabel,
			CreatedBy:     tr.createdBy,
			CreateFile:    tr.createFile,
			CreateLine:    tr.createLine,
			Exited:        tr.exited,
			BlockByReason: make(map[string]int64),
			Spans:         make([]StateSpan, 0, len(tr.spans)),
		}

		var firstSpanStart int64 = -1
		var lastSpanEnd int64
		var lastState string
		for _, rs := range tr.spans {
			cs, ce, ok := clampInterval(rs.Start, rs.End)
			if !ok {
				continue
			}
			dt := ce - cs
			if firstSpanStart < 0 {
				firstSpanStart = cs
			}
			lastSpanEnd = ce
			lastState = rs.State
			switch rs.State {
			case "running":
				g.ExecNs += dt
			case "gc_assist":
				g.ExecNs += dt
				g.GCAssistNs += dt
			case "runnable":
				g.RunnableNs += dt
			case "waiting":
				g.WaitNs += dt
				rKey := rs.Reason
				if rKey == "" {
					rKey = "unspecified"
				}
				g.BlockByReason[rKey] += dt
			case "syscall":
				g.SyscallNs += dt
			}
			g.Spans = append(g.Spans, StateSpan{
				StartNs: cs,
				EndNs:   ce,
				State:   rs.State,
				Reason:  rs.Reason,
				Proc:    rs.Proc,
				Thread:  rs.Thread,
				File:    rs.File,
				Line:    rs.Line,
				Func:    rs.Func,
				Stack:   rs.Stack,
			})
		}

		if firstSpanStart < 0 {
			// Skip system goroutines that were completely outside the active window.
			if tr.isSystem && !tr.isGCWorker {
				continue
			}
			// Keep user goroutines that exited right on the boundary or remained idle.
			if tr.startTime > 0 {
				s := tr.startTime - origin
				if s < 0 {
					s = 0
				}
				if s > durationNs {
					continue
				}
				g.StartNs = s
				g.EndNs = s
			}
		} else {
			g.StartNs = firstSpanStart
			if tr.exited && tr.endTime > 0 {
				e := tr.endTime - origin
				if e > durationNs {
					e = durationNs
				}
				if e < firstSpanStart {
					e = lastSpanEnd
				}
				g.EndNs = e
			} else {
				g.EndNs = lastSpanEnd
			}
		}

		// Leak detection: user goroutine (not main, not system, not harness) still waiting or runnable at teardown.
		if !g.IsSystem && g.ID != mainGoID && !g.Exited && (lastState == "waiting" || lastState == "runnable" || tr.curState == "waiting" || tr.curState == "runnable") {
			g.Leaked = true
		}

		// Cap huge span slices for smooth browser rendering while keeping exact aggregate timings.
		if len(g.Spans) > 600 {
			g.Spans = downsampleSpans(g.Spans, 600)
		}
		goroutines = append(goroutines, g)
	}

	sort.Slice(goroutines, func(i, j int) bool {
		if goroutines[i].ID == mainGoID {
			return true
		}
		if goroutines[j].ID == mainGoID {
			return false
		}
		if goroutines[i].IsSystem != goroutines[j].IsSystem {
			return !goroutines[i].IsSystem
		}
		return goroutines[i].ID < goroutines[j].ID
	})

	// Build normalized ProcSpans (excluding harness goroutines).
	outProcSpans := make([]ProcSpan, 0, len(procSpans))
	for _, ps := range procSpans {
		tr, ok := infoByID[ps.GoID]
		if !ok {
			continue
		}
		cs, ce, ok := clampInterval(ps.Start, ps.End)
		if !ok {
			continue
		}
		outProcSpans = append(outProcSpans, ProcSpan{
			Proc:       ps.Proc,
			StartNs:    cs,
			EndNs:      ce,
			GoID:       ps.GoID,
			GoName:     nameByID[ps.GoID],
			Thread:     ps.Thread,
			IsSystem:   tr.isSystem,
			IsGCWorker: tr.isGCWorker,
			IsGCAssist: ps.IsGCAssist,
		})
	}
	sort.Slice(outProcSpans, func(i, j int) bool {
		if outProcSpans[i].StartNs != outProcSpans[j].StartNs {
			return outProcSpans[i].StartNs < outProcSpans[j].StartNs
		}
		return outProcSpans[i].Proc < outProcSpans[j].Proc
	})
	if len(outProcSpans) > 4000 {
		outProcSpans = outProcSpans[:4000]
	}

	// Build normalized GCPhases.
	outGCPhases := make([]GCPhase, 0, len(gcPhases))
	for _, gp := range gcPhases {
		cs, ce, ok := clampInterval(gp.Start, gp.End)
		if !ok {
			// Keep tiny sub-ns STW markers visible.
			if gp.Kind == "stw" && gp.Start >= origin && gp.Start <= origin+durationNs {
				cs = gp.Start - origin
				ce = cs + 1
			} else {
				continue
			}
		}
		outGCPhases = append(outGCPhases, GCPhase{
			Kind:           gp.Kind,
			Name:           gp.Name,
			StartNs:        cs,
			EndNs:          ce,
			Proc:           gp.Proc,
			GoID:           gp.GoID,
			SweptBytes:     gp.SweptBytes,
			ReclaimedBytes: gp.ReclaimedBytes,
		})
	}
	sort.Slice(outGCPhases, func(i, j int) bool {
		if outGCPhases[i].StartNs != outGCPhases[j].StartNs {
			return outGCPhases[i].StartNs < outGCPhases[j].StartNs
		}
		return outGCPhases[i].Kind < outGCPhases[j].Kind
	})

	// Build normalized CausalEdges.
	outEdges := make([]CausalEdge, 0, len(rawEdges))
	for _, re := range rawEdges {
		t := re.Time - origin
		if t < 0 || t > durationNs {
			continue
		}
		if _, ok := infoByID[re.FromG]; !ok {
			continue
		}
		if _, ok := infoByID[re.ToG]; !ok {
			continue
		}
		outEdges = append(outEdges, CausalEdge{
			Kind:   re.Kind,
			TimeNs: t,
			FromG:  re.FromG,
			ToG:    re.ToG,
			Reason: re.Reason,
			File:   re.File,
			Line:   re.Line,
		})
	}
	if len(outEdges) > 1200 {
		outEdges = outEdges[:1200]
	}

	// Merge trace EventMetric samples with harness STW-free runtime/metrics snapshots.
	memSamples := mergeMemSamples(rawMetrics, stats, origin, durationNs)

	// Group GC phases into GCCycles.
	gcCycles := buildGCCycles(outGCPhases, memSamples)

	// Build normalized Logs.
	outLogs := make([]LogEntry, 0, len(rawLogs))
	for _, rl := range rawLogs {
		t := rl.Time - origin
		if t < 0 {
			t = 0
		}
		if t > durationNs {
			t = durationNs
		}
		outLogs = append(outLogs, LogEntry{
			TimeNs: t,
			Stream: rl.Stream,
			Text:   rl.Text,
			GoID:   rl.GoID,
		})
	}

	// Build normalized narrative Events.
	outEvents := make([]TimelineEvent, 0, len(rawEvents))
	for _, ev := range rawEvents {
		t := ev.Time - origin
		if t < 0 || t > durationNs {
			continue
		}
		if ev.GoID >= 0 && trackers[ev.GoID] != nil && trackers[ev.GoID].isHarness {
			continue
		}
		outEvents = append(outEvents, TimelineEvent{
			TimeNs:    t,
			Kind:      ev.Kind,
			GoID:      ev.GoID,
			OtherGoID: ev.OtherGoID,
			Proc:      ev.Proc,
			Title:     ev.Title,
			Detail:    ev.Detail,
			File:      ev.File,
			Line:      ev.Line,
		})
	}
	sort.Slice(outEvents, func(i, j int) bool {
		return outEvents[i].TimeNs < outEvents[j].TimeNs
	})
	if len(outEvents) > 1500 {
		outEvents = outEvents[:1500]
	}

	// Build normalized user runtime/trace Tasks, Regions, and Logs.
	outTasks := make([]UserTask, 0, len(rawTasks))
	for _, tk := range rawTasks {
		cs, ce, ok := clampInterval(tk.StartNs, tk.EndNs)
		if !ok {
			continue
		}
		tk.StartNs = cs
		tk.EndNs = ce
		outTasks = append(outTasks, tk)
	}
	sort.Slice(outTasks, func(i, j int) bool {
		if outTasks[i].StartNs != outTasks[j].StartNs {
			return outTasks[i].StartNs < outTasks[j].StartNs
		}
		return outTasks[i].ID < outTasks[j].ID
	})

	outRegions := make([]UserRegion, 0, len(rawRegions))
	for _, reg := range rawRegions {
		cs, ce, ok := clampInterval(reg.StartNs, reg.EndNs)
		if !ok {
			continue
		}
		reg.StartNs = cs
		reg.EndNs = ce
		outRegions = append(outRegions, reg)
	}
	sort.Slice(outRegions, func(i, j int) bool {
		if outRegions[i].StartNs != outRegions[j].StartNs {
			return outRegions[i].StartNs < outRegions[j].StartNs
		}
		return outRegions[i].Depth < outRegions[j].Depth
	})

	outUserLogs := make([]UserLog, 0, len(rawUserLogs))
	for _, ul := range rawUserLogs {
		t := ul.TimeNs - origin
		if t < 0 || t > durationNs {
			continue
		}
		ul.TimeNs = t
		outUserLogs = append(outUserLogs, ul)
	}
	sort.Slice(outUserLogs, func(i, j int) bool {
		return outUserLogs[i].TimeNs < outUserLogs[j].TimeNs
	})

	return &TraceData{
		DurationNs:  durationNs,
		NumProcs:    maxProcs,
		MainGoID:    mainGoID,
		Goroutines:  goroutines,
		ProcSpans:   outProcSpans,
		GCPhases:    outGCPhases,
		GCCycles:    gcCycles,
		Edges:       outEdges,
		MemSamples:  memSamples,
		Logs:        outLogs,
		Events:      outEvents,
		UserTasks:   outTasks,
		UserRegions: outRegions,
		UserLogs:    outUserLogs,
	}
}

func mergeMemSamples(rawMetrics []rawMetric, stats *harnessStatsFile, origin, durationNs int64) []MemSample {
	type pt struct {
		t       int64
		hasLive bool
		live    uint64
		hasGoal bool
		goal    uint64
	}
	var merged []MemSample
	if stats != nil {
		for _, s := range stats.Samples {
			t := s.TimeNs
			if t < 0 {
				t = 0
			}
			if t > durationNs {
				t = durationNs
			}
			merged = append(merged, MemSample{
				TimeNs:       t,
				HeapLive:     s.HeapLive,
				HeapGoal:     s.HeapGoal,
				HeapObjects:  s.HeapObjects,
				StackBytes:   s.StackBytes,
				TotalAlloc:   s.TotalAlloc,
				Mallocs:      s.Mallocs,
				Frees:        s.Frees,
				NumGC:        s.NumGC,
				NumGoroutine: s.NumGoroutine,
			})
		}
	}

	var curLive, curGoal uint64
	var tracePts []pt
	for _, rm := range rawMetrics {
		t := rm.Time - origin
		if t < 0 || t > durationNs {
			continue
		}
		p := pt{t: t}
		if rm.Name == "/memory/classes/heap/objects:bytes" {
			curLive = rm.Val
			p.hasLive = true
			p.live = rm.Val
		} else if rm.Name == "/gc/heap/goal:bytes" {
			curGoal = rm.Val
			p.hasGoal = true
			p.goal = rm.Val
		}
		tracePts = append(tracePts, p)
	}
	_ = curLive
	_ = curGoal

	sort.Slice(tracePts, func(i, j int) bool {
		return tracePts[i].t < tracePts[j].t
	})
	var live, goal uint64
	// Seed live/goal from first harness sample if available.
	if len(merged) > 0 {
		live = merged[0].HeapLive
		goal = merged[0].HeapGoal
	}
	for _, p := range tracePts {
		if p.hasLive {
			live = p.live
		}
		if p.hasGoal {
			goal = p.goal
		}
		merged = append(merged, MemSample{
			TimeNs:   p.t,
			HeapLive: live,
			HeapGoal: goal,
		})
	}

	sort.Slice(merged, func(i, j int) bool {
		return merged[i].TimeNs < merged[j].TimeNs
	})

	// Backfill zero HeapGoal / carry forward auxiliary fields cleanly.
	var lastLive, lastGoal, lastObjs, lastStack, lastTotal, lastMallocs, lastFrees, lastGC, lastG uint64
	for i := range merged {
		if merged[i].HeapLive > 0 {
			lastLive = merged[i].HeapLive
		} else {
			merged[i].HeapLive = lastLive
		}
		if merged[i].HeapGoal > 0 {
			lastGoal = merged[i].HeapGoal
		} else {
			merged[i].HeapGoal = lastGoal
		}
		if merged[i].HeapObjects > 0 {
			lastObjs = merged[i].HeapObjects
		} else {
			merged[i].HeapObjects = lastObjs
		}
		if merged[i].StackBytes > 0 {
			lastStack = merged[i].StackBytes
		} else {
			merged[i].StackBytes = lastStack
		}
		if merged[i].TotalAlloc > 0 {
			lastTotal = merged[i].TotalAlloc
		} else {
			merged[i].TotalAlloc = lastTotal
		}
		if merged[i].Mallocs > 0 {
			lastMallocs = merged[i].Mallocs
		} else {
			merged[i].Mallocs = lastMallocs
		}
		if merged[i].Frees > 0 {
			lastFrees = merged[i].Frees
		} else {
			merged[i].Frees = lastFrees
		}
		if merged[i].NumGC > 0 {
			lastGC = merged[i].NumGC
		} else {
			merged[i].NumGC = lastGC
		}
		if merged[i].NumGoroutine > 0 {
			lastG = merged[i].NumGoroutine
		} else {
			merged[i].NumGoroutine = lastG
		}
	}

	if len(merged) > 600 {
		out := make([]MemSample, 0, 600)
		step := float64(len(merged)-1) / float64(599)
		for i := 0; i < 600; i++ {
			idx := int(float64(i)*step + 0.5)
			if idx >= len(merged) {
				idx = len(merged) - 1
			}
			out = append(out, merged[idx])
		}
		return out
	}
	return merged
}

func interpMemAt(samples []MemSample, t int64) MemSample {
	if len(samples) == 0 {
		return MemSample{}
	}
	idx := sort.Search(len(samples), func(i int) bool {
		return samples[i].TimeNs >= t
	})
	if idx == 0 {
		return samples[0]
	}
	if idx >= len(samples) {
		return samples[len(samples)-1]
	}
	return samples[idx-1]
}

func buildGCCycles(phases []GCPhase, mem []MemSample) []GCCycle {
	var cycles []GCCycle
	var marks []GCPhase
	var stws []GCPhase
	for _, p := range phases {
		if p.Kind == "mark" {
			marks = append(marks, p)
		} else if p.Kind == "stw" {
			stws = append(stws, p)
		}
	}
	for i, m := range marks {
		start := m.StartNs
		end := m.EndNs
		var stwNs int64
		// Associate STW pauses overlapping or immediately adjacent (±2ms) to this mark cycle.
		const margin = int64(2_000_000)
		for _, s := range stws {
			if s.EndNs >= m.StartNs-margin && s.StartNs <= m.EndNs+margin {
				if s.StartNs < start {
					start = s.StartNs
				}
				if s.EndNs > end {
					end = s.EndNs
				}
				stwNs += s.EndNs - s.StartNs
			}
		}
		before := interpMemAt(mem, start)
		after := interpMemAt(mem, end)
		cycles = append(cycles, GCCycle{
			Cycle:      i + 1,
			StartNs:    start,
			EndNs:      end,
			MarkNs:     m.EndNs - m.StartNs,
			STWNs:      stwNs,
			HeapBefore: before.HeapLive,
			HeapAfter:  after.HeapLive,
			HeapGoal:   before.HeapGoal,
		})
	}
	return cycles
}

func downsampleSpans(spans []StateSpan, limit int) []StateSpan {
	if len(spans) <= limit {
		return spans
	}
	// Merge adjacent same-state spans first.
	merged := make([]StateSpan, 0, len(spans))
	for _, s := range spans {
		if len(merged) > 0 {
			last := &merged[len(merged)-1]
			if last.State == s.State && last.Reason == s.Reason && last.Proc == s.Proc && s.StartNs-last.EndNs < 50_000 {
				last.EndNs = s.EndNs
				continue
			}
		}
		merged = append(merged, s)
	}
	if len(merged) <= limit {
		return merged
	}
	return merged[:limit]
}

func truncateStr(s string, maxLen int) string {
	r := []rune(s)
	if len(r) <= maxLen {
		return s
	}
	return string(r[:maxLen]) + "…"
}
