# GoScope — Interactive Go Sandbox & Runtime Visualizer

An interactive web sandbox for learning Go and visualizing how the **real Go 1.24 runtime** executes your code under the hood: the **G-M-P scheduler**, goroutines, channels, mutexes, **Data Race Detector (`-race`)**, **Escape Analysis**, and the **Garbage Collector (GC)**.

Built with **zero external dependencies** — pure Go standard library on the backend and vanilla HTML/CSS/ES modules on the frontend.

![GoScope Feature Overview](docs/goscope-overview.png)

## Edition Ladder (Choose Your Feature Set via Branches)

GoScope is published as a **sequential ladder of branches** (`v1` → `v12`), where each edition builds cleanly on top of the previous one so you can check out as lean or as feature-rich a version as you want:

| Branch | Cumulative Features Included | Checkout Command |
| :--- | :--- | :--- |
| **`v1-base`** | Core Go 1.24 sandbox (`runtime/trace`, STW-free `runtime/metrics`, `-gcflags="-m"`), G-M-P & GC Stage, Gantt Timeline, Memory & GC view, Goroutine Leak Detector, 7 presets | `git checkout v1-base` |
| **`v2-race-detector`** | `v1` + **Go Data Race Detector (`-race`)** toggle in UI, structured `WARNING: DATA RACE` parser, conflicting line highlights, and `data-race` preset | `git checkout v2-race-detector` |
| **`v3-ab-compare`** | `v2` + **A/B Run Comparison** — pin Baseline Run A and compare duration, heap allocations, GC cycles, STW pauses, escapes, and overlaid `Heap Live` curves against Run B | `git checkout v3-ab-compare` |
| **`v4-goroutine-graph`** | `v3` + **Interactive Goroutine Interaction Graph** — draggable node/edge topology of `spawn` and `unblock` handoffs synced with the timeline scrubber | `git checkout v4-goroutine-graph` |
| **`v5-i18n-ru-en`** | `v4` + **Bilingual UI (`RU` / `EN`)** — instant Russian / English interface toggle persisted in `localStorage` | `git checkout v5-i18n-ru-en` |
| **`v6-challenges`** | `v5` + **Interactive Runtime Challenges** — 4 hands-on exercises automatically graded against real execution traces, `-race`, and compiler escape analysis | `git checkout v6-challenges` |
| **`v7-ux-navigation-and-split`** | `v6` + **Compact Navigation, Command Palette (`Ctrl+K` / `⌘K`), Split-View & Zen Mode** — scrollbar-free tabs with `1`–`8` shortcuts, dual synced visualizer panes, and fullscreen focus | `git checkout v7-ux-navigation-and-split` |
| **`v8-editor-pro-and-focus`** | `v7` + **Editor Pro, Goroutine Focus Drawer & `?` Runtime Guide** — inline `↗ heap` / `⚡ race` Lens annotations, Word Wrap, `A−`/`A+` font zoom, `Ctrl+/`, auto-closing pairs, `localStorage` draft recovery, live G# stack/lineage drawer, and bilingual cheatsheet | `git checkout v8-editor-pro-and-focus` |
| **`v9-user-trace-regions`** | `v8` + **User `runtime/trace` Annotations** — parses `NewTask`, `WithRegion` (with nesting depth), and user `trace.Log`, renders them on Gantt/Inspector/Focus, and adds the 9th preset `trace-regions` | `git checkout v9-user-trace-regions` |
| **`v10-flamegraph-profiler`** | `v9` + **CPU & Blocking Flamegraphs** — interactive zoomable icicle/flamegraph view for `CPU / Exec`, `Sync Block`, `Sched Latency`, and `Syscall` via `runtime/pprof` + `go tool trace -pprof` | `git checkout v10-flamegraph-profiler` |
| **`v11-asm-lens`** | `v10` + **Go Assembler Inspector (`ASM Lens`)** — maps `go tool objdump` disassembly bidirectionally to `main.go` lines with `HEAP ALLOC`, `GO SPAWN`, `STACK GROW`, `GC BARRIER`, and `RACE` call badges | `git checkout v11-asm-lens` |
| **`v12-minimal-dark-ui`** *(also `main`)* | `v11` + **Minimalist Dark UI Redesign** — matte obsidian/graphite dark default, slim 48px topbar with collapsible Runtime pill (`2P · GC 100% ▾`) and `⋯` overflow menu, 5 underlined primary tabs + `More ▾` dropdown, zero-hidden badges, and hairline splitters | `git checkout v12-minimal-dark-ui` |

## Features

- **Real Go Execution Tracing**: Every run compiles and executes real Go 1.24 code with `runtime/trace`, STW-free `runtime/metrics` sampling, `-gcflags="-m"` compiler diagnostics, optional `-race` instrumentation, `runtime/pprof` CPU profiles, and `go tool objdump` disassembly.
- **Live G-M-P Scheduler & GC Stage**: Watch logical processors (`P0..Pn`), OS threads (`M#`), the `Runnable` queue, wait pools (`chan`/`select`, `Mutex`/`WaitGroup`, `Sleep`), `Heap Live` vs `GC Goal`, the 3 GC phases, and recent `spawn`/`unblock` handoffs at any timestamp.
- **Gantt Timeline & User Trace Annotations (`v9+`)**: Zoomable HiDPI `<canvas>` timeline displaying GC phases, `runtime/trace` Tasks & nested Regions, user `trace.Log` pins, processor tracks, goroutine swimlanes, causal `spawn`/`unblock` arrows, and `stdout`/`stderr` log pins.
- **Goroutine Interaction Graph (`v4+`) & Focus Drawer (`v8+`)**: Interactive topology of goroutine nodes and directed `spawn` / `unblock` arcs; click any `G#` anywhere to inspect its live call stack snapshot, wait-reason breakdown, causal tree, regions, and filtered logs.
- **CPU & Blocking Flamegraphs (`v10+`)**: Interactive zoomable flamegraph/icicle profiler across `CPU / Exec`, `Sync Block`, `Sched Latency`, and `Syscall` modes with search highlighting and click-to-jump source navigation.
- **Memory & GC View + A/B Run Compare (`v3+`)**: `Heap Live` vs `GC Goal` sawtooth chart with `Concurrent Mark` bands and `STW` spikes, plus side-by-side Baseline A vs Current B deltas and overlaid heap curves.
- **Go Assembler Inspector (`v11+`) & Editor Pro (`v8+`)**: Inline `↗ heap` / `⚡ race` / `✕ err` Lens badges, Word Wrap, font zoom (`A−`/`A+`), `Ctrl+/`, auto-closing pairs, custom draft autosave, and a bidirectional `ASM` drawer synced with your cursor line.
- **Command Palette (`Ctrl+K`), Split-View & Zen Mode (`v7+`)**: Fuzzy-search actions/presets/challenges/flags, view two visualizers simultaneously in lockstep, toggle fullscreen Zen mode, and press `?` for the bilingual Runtime Guide.
- **Data Race (`v2+`), Leak Detector & Interactive Challenges (`v6+`)**: Automated verification for goroutine leaks, data races, escape analysis, and `GOMAXPROCS` scaling, plus instant `RU` / `EN` switching (`v5+`).

## Quick Start

Requires **Go 1.24+** (and `gcc` / C toolchain when using the `-race` toggle).

```bash
git clone https://github.com/StupidNinja/goscope.git
cd goscope
# Optional: pick any edition branch (defaults to full v11 on main)
# git checkout v3-ab-compare
go run .
```

Open `http://localhost:8080` in your browser (set the `PORT` environment variable to change the listening port).

### Run Tests

```bash
go test -v ./...
```

## Architecture

- `main.go` — HTTP server and REST API (`/api/health`, `/api/presets`, `/api/fmt`, `/api/run`).
- `internal/sandbox/harness.go` — Line-preserving `func main()` rewriter, `runtime/trace` & `runtime/pprof` capture, and STW-free `runtime/metrics` sampling.
- `internal/sandbox/runner.go` — Bounded isolated compilation (`-gcflags="-m"`, optional `-race`) and timeout-enforced execution.
- `internal/sandbox/raceparser.go` — Structured parser for Go race detector reports (`WARNING: DATA RACE`).
- `internal/sandbox/traceparser.go` — Streaming parser for `go tool trace -d=parsed`, building state spans with compact call stacks, GC phases/cycles, causal edges, user tasks/regions/logs, and leak detection.
- `internal/sandbox/profiler.go` — Flamegraph tree builder from `go tool pprof -raw` (`cpu.pprof` and `go tool trace -pprof=sync|sched|syscall`) with trace-span fallbacks.
- `internal/sandbox/asmparser.go` — Sanitized `go tool objdump -s "^main\."` parser mapping instructions to `main.go` lines and classifying runtime calls.
- `internal/sandbox/presets.go` — 9 curated interactive Go learning presets (including `data-race` and `trace-regions`).
- `web/` — Vanilla HTML/CSS/ES-module frontend (`editor.js`, `gmp_stage.js`, `timeline.js`, `graph_view.js`, `gc_view.js`, `flamegraph_view.js`, `inspector.js`, `goroutine_focus.js`, `compare_view.js`, `challenges_view.js`, `asm_view.js`, `command_palette.js`, `help_modal.js`, `i18n.js`).

> **Security note:** GoScope is designed for local learning and compiles/runs Go code on your machine with concurrency limits and execution timeouts. For public internet hosting, wrap it in additional OS/container/microVM isolation without network egress.

## License

Licensed under the [MIT License](LICENSE).
