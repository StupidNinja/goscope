package sandbox

import (
	"context"
	"strings"
	"testing"
	"time"
)

func TestPrepareUserCodePreservesLines(t *testing.T) {
	src := "package main\n\nimport \"fmt\"\n\nfunc helper() {}\n\nfunc main() {\n\tfmt.Println(\"hi\")\n}\n"
	rewritten, hasMain, err := PrepareUserCode(src)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if !hasMain {
		t.Fatalf("expected hasMain=true")
	}
	if !strings.Contains(rewritten, "func __sandbox_user_main() {") {
		t.Fatalf("expected main renamed, got:\n%s", rewritten)
	}
	if strings.Count(rewritten, "\n") != strings.Count(src, "\n") {
		t.Fatalf("line count changed: orig=%d rewritten=%d", strings.Count(src, "\n"), strings.Count(rewritten, "\n"))
	}
	origLines := strings.Split(src, "\n")
	rewrittenLines := strings.Split(rewritten, "\n")
	for i := range origLines {
		if i == 6 {
			continue
		}
		if origLines[i] != rewrittenLines[i] {
			t.Fatalf("line %d modified: %q != %q", i+1, origLines[i], rewrittenLines[i])
		}
	}
}

func TestPrepareUserCodeFallbackOnSyntaxError(t *testing.T) {
	src := "package main\nfunc main( {\n"
	_, hasMain, err := PrepareUserCode(src)
	if err == nil {
		t.Fatalf("expected syntax error")
	}
	if hasMain {
		t.Fatalf("expected hasMain=false on syntax error")
	}
}

func TestPrepareUserCodeFallbackOnMissingMain(t *testing.T) {
	src := "package main\nfunc foo() {}\n"
	_, hasMain, err := PrepareUserCode(src)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if hasMain {
		t.Fatalf("expected hasMain=false when main is missing")
	}
}

func TestParseKVQuotedAndAttrs(t *testing.T) {
	kv, attrs := parseKV(`Name="GC incremental sweep" Scope=Proc(1) Message="a \"quoted\" msg with spaces" Attributes=["swept bytes"=Uint64(8192) "reclaimed bytes"=Uint64(4096)]`)
	if kv["Name"] != "GC incremental sweep" {
		t.Fatalf("bad Name: %q", kv["Name"])
	}
	if kv["Scope"] != "Proc(1)" {
		t.Fatalf("bad Scope: %q", kv["Scope"])
	}
	if kv["Message"] != `a "quoted" msg with spaces` {
		t.Fatalf("bad Message: %q", kv["Message"])
	}
	if attrs["swept bytes"] != "Uint64(8192)" || attrs["reclaimed bytes"] != "Uint64(4096)" {
		t.Fatalf("bad attrs: %#v", attrs)
	}
}

func TestCompileErrorLineNumberAndSanitization(t *testing.T) {
	r := NewRunner(2)
	code := "package main\n\nimport \"fmt\"\n\nfunc main() {\n\tfmt.Println(undefinedVar)\n}\n"
	resp := r.Run(context.Background(), RunRequest{Code: code, GoMaxProcs: 2, GoGC: 100})
	if resp.OK {
		t.Fatalf("expected compile failure")
	}
	if len(resp.CompileErrors) == 0 {
		t.Fatalf("expected CompileErrors, got raw=%q", resp.CompileError)
	}
	if resp.CompileErrors[0].Line != 6 {
		t.Fatalf("expected error on line 6, got line %d (%s)", resp.CompileErrors[0].Line, resp.CompileErrors[0].Message)
	}
	if strings.Contains(resp.CompileError, userMainIdent) {
		t.Fatalf("compile error leaked harness symbol: %s", resp.CompileError)
	}
}

func TestAllPresetsRunAndVisualize(t *testing.T) {
	r := NewRunner(2)
	presets := Presets()
	if len(presets) != 9 {
		t.Fatalf("expected 9 presets, got %d", len(presets))
	}

	for _, p := range presets {
		t.Run(p.ID, func(t *testing.T) {
			start := time.Now()
			resp := r.Run(context.Background(), RunRequest{
				Code:       p.Code,
				GoMaxProcs: p.GoMaxProcs,
				GoGC:       p.GoGC,
				Race:       p.Race,
				TimeoutMs:  5000,
			})
			elapsed := time.Since(start)
			t.Logf("preset=%s ok=%v build+run=%v dur=%dms numGC=%d races=%d stdoutLen=%d",
				p.ID, resp.OK, elapsed.Round(time.Millisecond), resp.DurationNs/1e6, resp.MemSummary.NumGC, len(resp.RaceFindings), len(resp.Stdout))

			if !resp.OK {
				t.Fatalf("preset %s failed: compile=%q runtime=%q panic=%q", p.ID, resp.CompileError, resp.RuntimeError, resp.Panic)
			}
			if resp.CompileError != "" || resp.RuntimeError != "" || resp.Panic != "" {
				t.Fatalf("preset %s returned unexpected errors", p.ID)
			}
			if resp.Trace == nil {
				t.Fatalf("preset %s returned nil Trace", p.ID)
			}
			if len(resp.Trace.Goroutines) == 0 {
				t.Fatalf("preset %s returned 0 goroutines", p.ID)
			}
			if len(resp.Trace.ProcSpans) == 0 {
				t.Fatalf("preset %s returned 0 proc spans", p.ID)
			}
			// Verify no harness goroutines leaked into TraceData.
			for _, g := range resp.Trace.Goroutines {
				if strings.Contains(g.EntryFunc, "__sandbox_") || strings.Contains(g.Name, "__sandbox_") {
					t.Fatalf("preset %s leaked harness goroutine: %+v", p.ID, g)
				}
			}

			t.Logf("  trace: dur=%dms procs=%d goroutines=%d procSpans=%d edges=%d gcPhases=%d gcCycles=%d memSamples=%d logs=%d events=%d escapeNotes=%d",
				resp.Trace.DurationNs/1e6, resp.Trace.NumProcs, len(resp.Trace.Goroutines),
				len(resp.Trace.ProcSpans), len(resp.Trace.Edges), len(resp.Trace.GCPhases),
				len(resp.Trace.GCCycles), len(resp.Trace.MemSamples), len(resp.Trace.Logs),
				len(resp.Trace.Events), len(resp.EscapeNotes))

			switch p.ID {
			case "worker-pool":
				if len(resp.Trace.Edges) == 0 {
					t.Fatalf("worker-pool expected causal edges (spawn/unblock)")
				}
				if len(resp.Trace.Logs) == 0 {
					t.Fatalf("worker-pool expected trace stdout logs")
				}
				mainCount := 0
				for _, g := range resp.Trace.Goroutines {
					if g.Name == "main" {
						mainCount++
					}
					t.Logf("  worker-pool g id=%d name=%q entry=%q sys=%v exited=%v leaked=%v", g.ID, g.Name, g.EntryFunc, g.IsSystem, g.Exited, g.Leaked)
				}
				if mainCount != 1 {
					t.Fatalf("worker-pool expected exactly 1 goroutine named main, got %d", mainCount)
				}
				if resp.Profiles["exec"] == nil || resp.Profiles["exec"].ValueNs <= 0 {
					t.Fatalf("worker-pool expected non-empty exec flamegraph profile, got %+v", resp.Profiles["exec"])
				}
			case "mutex-contention":
				if resp.Profiles["sync"] == nil || resp.Profiles["sync"].ValueNs <= 0 {
					t.Fatalf("mutex-contention expected non-empty sync blocking flamegraph profile, got %+v", resp.Profiles["sync"])
				}
				t.Logf("  mutex-contention sync flamegraph total=%dms root=%q children=%d",
					resp.Profiles["sync"].ValueNs/1e6, resp.Profiles["sync"].Name, len(resp.Profiles["sync"].Children))
			case "gc-cycles":
				if len(resp.Trace.GCPhases) == 0 {
					t.Fatalf("gc-cycles expected GCPhases > 0")
				}
				if len(resp.Trace.GCCycles) == 0 {
					t.Fatalf("gc-cycles expected GCCycles > 0")
				}
			case "escape-analysis":
				hasHeap := false
				hasStack := false
				for _, n := range resp.EscapeNotes {
					if n.Kind == "heap" {
						hasHeap = true
					}
					if n.Kind == "stack" {
						hasStack = true
					}
				}
				if !hasHeap || !hasStack {
					t.Fatalf("escape-analysis expected both heap (%v) and stack (%v) notes, got %d notes", hasHeap, hasStack, len(resp.EscapeNotes))
				}
				if len(resp.Asm) == 0 {
					t.Fatalf("escape-analysis expected non-empty Asm functions")
				}
				foundMain := false
				foundAlloc := false
				for _, fn := range resp.Asm {
					if strings.Contains(fn.Name, "__sandbox_") {
						t.Fatalf("Asm leaked harness function: %s", fn.Name)
					}
					if fn.Name == "main.main" {
						foundMain = true
					}
					for _, ins := range fn.Insts {
						if ins.Kind == "alloc" && ins.File == "main.go" {
							foundAlloc = true
						}
					}
				}
				if !foundMain {
					t.Fatalf("Asm missing sanitized main.main function")
				}
				if !foundAlloc {
					t.Fatalf("escape-analysis expected at least one runtime alloc call mapped to main.go")
				}
				t.Logf("  escape-analysis asm funcs=%d", len(resp.Asm))
			case "pipeline-leak":
				leakedCount := 0
				for _, g := range resp.Trace.Goroutines {
					if g.Leaked {
						leakedCount++
						t.Logf("  detected leaked goroutine: id=%d name=%q entry=%q", g.ID, g.Name, g.EntryFunc)
						if strings.HasPrefix(g.EntryFunc, "runtime") {
							t.Fatalf("system goroutine falsely flagged as leaked: %+v", g)
						}
					}
				}
				if leakedCount == 0 {
					for _, g := range resp.Trace.Goroutines {
						t.Logf("  g id=%d name=%q entry=%q sys=%v exited=%v leaked=%v spans=%d", g.ID, g.Name, g.EntryFunc, g.IsSystem, g.Exited, g.Leaked, len(g.Spans))
					}
					t.Fatalf("pipeline-leak expected at least 1 leaked goroutine")
				}
			case "data-race":
				if !resp.RaceEnabled {
					t.Fatalf("data-race expected RaceEnabled=true")
				}
				if len(resp.RaceFindings) == 0 {
					t.Fatalf("data-race expected RaceFindings > 0")
				}
				if len(resp.RaceFindings[0].Lines) == 0 {
					t.Fatalf("data-race expected conflict line numbers in main.go, got: %+v", resp.RaceFindings[0])
				}
				t.Logf("  detected race: %s lines=%v", resp.RaceFindings[0].Summary, resp.RaceFindings[0].Lines)
			case "trace-regions":
				if len(resp.Trace.UserTasks) < 3 {
					t.Fatalf("trace-regions expected >= 3 UserTasks, got %d", len(resp.Trace.UserTasks))
				}
				if len(resp.Trace.UserRegions) < 6 {
					t.Fatalf("trace-regions expected >= 6 UserRegions, got %d", len(resp.Trace.UserRegions))
				}
				if len(resp.Trace.UserLogs) < 3 {
					t.Fatalf("trace-regions expected >= 3 UserLogs, got %d", len(resp.Trace.UserLogs))
				}
				t.Logf("  trace-regions: tasks=%d regions=%d userLogs=%d",
					len(resp.Trace.UserTasks), len(resp.Trace.UserRegions), len(resp.Trace.UserLogs))
			}
		})
	}
}
