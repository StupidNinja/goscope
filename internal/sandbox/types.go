package sandbox

// RunRequest describes a sandbox compilation and trace execution request.
type RunRequest struct {
	Code       string `json:"code"`
	GoMaxProcs int    `json:"goMaxProcs"`
	GoGC       int    `json:"goGC"`
	TimeoutMs  int    `json:"timeoutMs"`
	Race       bool   `json:"race"`
}

// RunResponse holds compilation diagnostics, escape notes, output, trace data, and memory summary.
type RunResponse struct {
	OK            bool          `json:"ok"`
	CompileError  string        `json:"compileError,omitempty"`
	CompileErrors []CompileDiag `json:"compileErrors,omitempty"`
	RuntimeError  string        `json:"runtimeError,omitempty"`
	Panic         string        `json:"panic,omitempty"`
	DurationNs    int64         `json:"durationNs"`
	GoMaxProcs    int           `json:"goMaxProcs"`
	GoGC          int           `json:"goGC"`
	RaceEnabled   bool          `json:"raceEnabled"`
	RaceFindings  []RaceFinding `json:"raceFindings,omitempty"`
	Stdout        string        `json:"stdout"`
	Stderr        string        `json:"stderr"`
	EscapeNotes   []EscapeNote          `json:"escapeNotes"`
	Trace         *TraceData            `json:"trace,omitempty"`
	Profiles      map[string]*FlameNode `json:"profiles,omitempty"`
	Asm           []AsmFunc             `json:"asm,omitempty"`
	MemSummary    MemSummary            `json:"memSummary"`
}

// AsmFunc holds disassembled instructions for a single user Go function.
type AsmFunc struct {
	Name  string    `json:"name"`
	Insts []AsmInst `json:"insts"`
}

// AsmInst represents one machine instruction emitted by `go tool objdump`.
type AsmInst struct {
	Addr string `json:"addr"`
	File string `json:"file,omitempty"`
	Line int    `json:"line,omitempty"`
	Text string `json:"text"`
	Kind string `json:"kind,omitempty"` // "alloc" | "goroutine" | "stack" | "barrier" | "race" | "call" | ""
}

// FlameNode represents one frame node in an execution or blocking flamegraph tree.
type FlameNode struct {
	Name     string       `json:"name"`
	FullName string       `json:"fullName,omitempty"`
	File     string       `json:"file,omitempty"`
	Line     int          `json:"line,omitempty"`
	ValueNs  int64        `json:"valueNs"`
	SelfNs   int64        `json:"selfNs"`
	Count    int64        `json:"count,omitempty"`
	Children []*FlameNode `json:"children,omitempty"`
}

// RaceFinding summarizes a single WARNING: DATA RACE block emitted by Go's race detector.
type RaceFinding struct {
	Address  string       `json:"address"`
	Summary  string       `json:"summary"`
	Accesses []RaceAccess `json:"accesses"`
	Lines    []int        `json:"lines"`
	Raw      string       `json:"raw"`
}

// RaceAccess describes one conflicting Read or Write in a data race report.
type RaceAccess struct {
	Op        string `json:"op"` // "Read" | "Previous read" | "Write" | "Previous write"
	Goroutine string `json:"goroutine"`
	Func      string `json:"func,omitempty"`
	File      string `json:"file,omitempty"`
	Line      int    `json:"line,omitempty"`
}

// CompileDiag represents a single compiler error or warning on main.go.
type CompileDiag struct {
	Line    int    `json:"line"`
	Col     int    `json:"col"`
	Message string `json:"message"`
}

// EscapeNote represents a compiler escape analysis or inlining diagnostic.
type EscapeNote struct {
	Line          int    `json:"line"`
	Col           int    `json:"col"`
	Kind          string `json:"kind"` // "heap" | "stack" | "inline" | "other"
	Raw           string `json:"raw"`
	ExplanationRu string `json:"explanationRu"`
}

// TraceData contains the normalized, harness-filtered runtime execution trace.
type TraceData struct {
	DurationNs int64           `json:"durationNs"`
	NumProcs   int             `json:"numProcs"`
	MainGoID   int64           `json:"mainGoId"`
	Goroutines []GoroutineInfo `json:"goroutines"`
	ProcSpans  []ProcSpan      `json:"procSpans"`
	GCPhases   []GCPhase       `json:"gcPhases"`
	GCCycles   []GCCycle       `json:"gcCycles"`
	Edges      []CausalEdge    `json:"edges"`
	MemSamples  []MemSample     `json:"memSamples"`
	Logs        []LogEntry      `json:"logs"`
	Events      []TimelineEvent `json:"events"`
	UserTasks   []UserTask      `json:"userTasks,omitempty"`
	UserRegions []UserRegion    `json:"userRegions,omitempty"`
	UserLogs    []UserLog       `json:"userLogs,omitempty"`
}

// UserTask represents a user-defined runtime/trace.NewTask span.
type UserTask struct {
	ID       uint64 `json:"id"`
	ParentID uint64 `json:"parentId,omitempty"`
	Name     string `json:"name"`
	GoID     int64  `json:"goId"`
	StartNs  int64  `json:"startNs"`
	EndNs    int64  `json:"endNs"`
	File     string `json:"file,omitempty"`
	Line     int    `json:"line,omitempty"`
}

// UserRegion represents a user-defined runtime/trace.WithRegion span scoped to a goroutine.
type UserRegion struct {
	TaskID  uint64 `json:"taskId,omitempty"`
	Name    string `json:"name"`
	GoID    int64  `json:"goId"`
	Depth   int    `json:"depth"`
	StartNs int64  `json:"startNs"`
	EndNs   int64  `json:"endNs"`
	File    string `json:"file,omitempty"`
	Line    int    `json:"line,omitempty"`
}

// UserLog represents a user-defined runtime/trace.Log event (excluding internal harness logs).
type UserLog struct {
	TaskID   uint64 `json:"taskId,omitempty"`
	Category string `json:"category"`
	Message  string `json:"message"`
	GoID     int64  `json:"goId"`
	TimeNs   int64  `json:"timeNs"`
	File     string `json:"file,omitempty"`
	Line     int    `json:"line,omitempty"`
}

// GoroutineInfo holds lifecycle metadata, aggregate timings, and state spans for one goroutine.
type GoroutineInfo struct {
	ID            int64            `json:"id"`
	Name          string           `json:"name"`
	EntryFunc     string           `json:"entryFunc"`
	IsSystem      bool             `json:"isSystem"`
	IsGCWorker    bool             `json:"isGCWorker"`
	GCLabel       string           `json:"gcLabel,omitempty"`
	CreatedBy     int64            `json:"createdBy"`
	CreateFile    string           `json:"createFile,omitempty"`
	CreateLine    int              `json:"createLine,omitempty"`
	StartNs       int64            `json:"startNs"`
	EndNs         int64            `json:"endNs"`
	Exited        bool             `json:"exited"`
	Leaked        bool             `json:"leaked"`
	ExecNs        int64            `json:"execNs"`
	RunnableNs    int64            `json:"runnableNs"`
	WaitNs        int64            `json:"waitNs"`
	SyscallNs     int64            `json:"syscallNs"`
	GCAssistNs    int64            `json:"gcAssistNs"`
	BlockByReason map[string]int64 `json:"blockByReason"`
	Spans         []StateSpan      `json:"spans"`
}

// StackFrameInfo describes a single sanitized stack frame captured on a state transition.
type StackFrameInfo struct {
	Func string `json:"func"`
	File string `json:"file,omitempty"`
	Line int    `json:"line,omitempty"`
}

// StateSpan represents a contiguous goroutine state interval.
type StateSpan struct {
	StartNs int64            `json:"startNs"`
	EndNs   int64            `json:"endNs"`
	State   string           `json:"state"` // "running" | "runnable" | "waiting" | "syscall" | "gc_assist"
	Reason  string           `json:"reason,omitempty"`
	Proc    int64            `json:"proc"`
	Thread  int64            `json:"thread"`
	File    string           `json:"file,omitempty"`
	Line    int              `json:"line,omitempty"`
	Func    string           `json:"func,omitempty"`
	Stack   []StackFrameInfo `json:"stack,omitempty"`
}

// ProcSpan represents a goroutine running on a logical processor P.
type ProcSpan struct {
	Proc       int64  `json:"proc"`
	StartNs    int64  `json:"startNs"`
	EndNs      int64  `json:"endNs"`
	GoID       int64  `json:"goId"`
	GoName     string `json:"goName"`
	Thread     int64  `json:"thread"`
	IsSystem   bool   `json:"isSystem"`
	IsGCWorker bool   `json:"isGCWorker"`
	IsGCAssist bool   `json:"isGCAssist"`
}

// GCPhase represents a stop-the-world, concurrent mark, incremental sweep, or mark assist range.
type GCPhase struct {
	Kind           string `json:"kind"` // "stw" | "mark" | "sweep" | "assist"
	Name           string `json:"name"`
	StartNs        int64  `json:"startNs"`
	EndNs          int64  `json:"endNs"`
	Proc           int64  `json:"proc"`
	GoID           int64  `json:"goId"`
	SweptBytes     uint64 `json:"sweptBytes,omitempty"`
	ReclaimedBytes uint64 `json:"reclaimedBytes,omitempty"`
}

// GCCycle summarizes a complete garbage collection cycle.
type GCCycle struct {
	Cycle      int    `json:"cycle"`
	StartNs    int64  `json:"startNs"`
	EndNs      int64  `json:"endNs"`
	MarkNs     int64  `json:"markNs"`
	STWNs      int64  `json:"stwNs"`
	HeapBefore uint64 `json:"heapBefore"`
	HeapAfter  uint64 `json:"heapAfter"`
	HeapGoal   uint64 `json:"heapGoal"`
}

// CausalEdge links a spawning or unblocking goroutine to its target goroutine.
type CausalEdge struct {
	Kind   string `json:"kind"` // "spawn" | "unblock"
	TimeNs int64  `json:"timeNs"`
	FromG  int64  `json:"fromG"`
	ToG    int64  `json:"toG"`
	Reason string `json:"reason,omitempty"`
	File   string `json:"file,omitempty"`
	Line   int    `json:"line,omitempty"`
}

// MemSample is a point-in-time heap and scheduler metric snapshot.
type MemSample struct {
	TimeNs       int64  `json:"timeNs"`
	HeapLive     uint64 `json:"heapLive"`
	HeapGoal     uint64 `json:"heapGoal"`
	HeapObjects  uint64 `json:"heapObjects"`
	StackBytes   uint64 `json:"stackBytes"`
	TotalAlloc   uint64 `json:"totalAlloc"`
	Mallocs      uint64 `json:"mallocs"`
	Frees        uint64 `json:"frees"`
	NumGC        uint64 `json:"numGC"`
	NumGoroutine uint64 `json:"numGoroutine"`
}

// LogEntry records a line written to stdout or stderr during traced execution.
type LogEntry struct {
	TimeNs int64  `json:"timeNs"`
	Stream string `json:"stream"` // "stdout" | "stderr"
	Text   string `json:"text"`
	GoID   int64  `json:"goId"`
}

// TimelineEvent represents a key narrative runtime event for step-by-step inspection.
type TimelineEvent struct {
	TimeNs    int64  `json:"timeNs"`
	Kind      string `json:"kind"` // "spawn"|"wait"|"unblock"|"exit"|"stw"|"gc_start"|"gc_end"|"assist"|"stdout"|"stderr"
	GoID      int64  `json:"goId"`
	OtherGoID int64  `json:"otherGoId"`
	Proc      int64  `json:"proc"`
	Title     string `json:"title"`
	Detail    string `json:"detail"`
	File      string `json:"file,omitempty"`
	Line      int    `json:"line,omitempty"`
}

// MemSummary aggregates post-run memory, GC pause, and CPU class metrics.
type MemSummary struct {
	NumGC          uint32   `json:"numGC"`
	PauseTotalNs   uint64   `json:"pauseTotalNs"`
	PausesNs       []uint64 `json:"pausesNs"`
	TotalAlloc     uint64   `json:"totalAlloc"`
	HeapAlloc      uint64   `json:"heapAlloc"`
	HeapSys        uint64   `json:"heapSys"`
	HeapObjects    uint64   `json:"heapObjects"`
	Mallocs        uint64   `json:"mallocs"`
	Frees          uint64   `json:"frees"`
	UserCPUSec     float64  `json:"userCPUSec"`
	GCCPUSec       float64  `json:"gcCPUSec"`
	GCAssistCPUSec float64  `json:"gcAssistCPUSec"`
	GCPauseCPUSec  float64  `json:"gcPauseCPUSec"`
	IdleCPUSec     float64  `json:"idleCPUSec"`
}

// Preset describes a curated Go learning example.
type Preset struct {
	ID          string `json:"id"`
	Title       string `json:"title"`
	Category    string `json:"category"`
	Description string `json:"description"`
	GoMaxProcs  int    `json:"goMaxProcs"`
	GoGC        int    `json:"goGC"`
	Race        bool   `json:"race"`
	Code        string `json:"code"`
}

// harnessStatsFile is written by _sandbox_harness.go after trace.Stop().
type harnessStatsFile struct {
	Panic      string      `json:"panic"`
	DurationNs int64       `json:"durationNs"`
	Samples    []MemSample `json:"samples"`
	MemSummary MemSummary  `json:"memSummary"`
}
