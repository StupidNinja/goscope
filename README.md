# GoScope — Interactive Go Sandbox & Runtime Visualizer

An interactive web sandbox for learning Go and visualizing how the **real Go 1.24 runtime** executes your code under the hood: the **G-M-P scheduler**, goroutines, channels, mutexes, **Data Race Detector (`-race`)**, **Escape Analysis**, and the **Garbage Collector (GC)**.

Built with **zero external dependencies** — pure Go standard library on the backend and vanilla HTML/CSS/ES modules on the frontend.

![GoScope Feature Overview](docs/goscope-overview.png)

## Edition Ladder (Choose Your Feature Set via Branches)

GoScope is published as a **sequential ladder of branches** (`v1` → `v6`), where each edition builds cleanly on top of the previous one so you can check out as lean or as feature-rich a version as you want:

| Branch | Cumulative Features Included | Checkout Command |
| :--- | :--- | :--- |
| **`v1-base`** | Core Go 1.24 sandbox (`runtime/trace`, STW-free `runtime/metrics`, `-gcflags="-m"`), G-M-P & GC Stage, Gantt Timeline, Memory & GC view, Goroutine Leak Detector, 7 presets | `git checkout v1-base` |
| **`v2-race-detector`** | `v1` + **Go Data Race Detector (`-race`)** toggle in UI, structured `WARNING: DATA RACE` parser, conflicting line highlights, and `data-race` preset | `git checkout v2-race-detector` |
| **`v3-ab-compare`** | `v2` + **A/B Run Comparison** — pin Baseline Run A and compare duration, heap allocations, GC cycles, STW pauses, escapes, and overlaid `Heap Live` curves against Run B | `git checkout v3-ab-compare` |
| **`v4-goroutine-graph`** | `v3` + **Interactive Goroutine Interaction Graph** — draggable node/edge topology of `spawn` and `unblock` handoffs synced with the timeline scrubber | `git checkout v4-goroutine-graph` |
| **`v5-i18n-ru-en`** | `v4` + **Bilingual UI (`RU` / `EN`)** — instant Russian / English interface toggle persisted in `localStorage` | `git checkout v5-i18n-ru-en` |
| **`v6-challenges`** *(also `main`)* | `v5` + **Interactive Runtime Challenges** — 4 hands-on exercises automatically graded against real execution traces, `-race`, and compiler escape analysis | `git checkout v6-challenges` |

## Features

- **Real Go Execution Tracing**: Every run compiles and executes real Go 1.24 code with `runtime/trace`, STW-free `runtime/metrics` sampling, `-gcflags="-m"` compiler diagnostics, and optional `-race` instrumentation.
- **Live G-M-P Scheduler & GC Stage**: Watch logical processors (`P0..Pn`), OS threads (`M#`), the `Runnable` queue, wait pools (`chan`/`select`, `Mutex`/`WaitGroup`, `Sleep`), `Heap Live` vs `GC Goal`, the 3 GC phases, and recent `spawn`/`unblock` handoffs at any timestamp.
- **Gantt Timeline**: Zoomable HiDPI `<canvas>` timeline displaying GC phases, processor tracks, goroutine swimlanes (with a system-goroutines toggle), causal `spawn`/`unblock` arrows, and `stdout`/`stderr` log pins.
- **Goroutine Interaction Graph (`v4+`)**: Interactive topology of goroutine nodes and directed `spawn` / `unblock` arcs with live state coloring and leak rings.
- **Memory & GC View**: `Heap Live` vs `GC Goal` sawtooth chart with `Concurrent Mark` bands and `STW` spikes, User vs GC CPU split bar, and a clickable GC cycles table.
- **A/B Run Benchmark & Compare (`v3+`)**: Pin any run as Baseline A, tweak `GOMAXPROCS`, `GOGC`, or your code, and inspect side-by-side deltas and overlaid heap curves.
- **Data Race (`v2+`) & Goroutine Leak Detectors**: Automatically highlights conflicting concurrent memory accesses (`-race`) and blocked user goroutines left behind when `main()` exits.
- **Interactive Runtime Challenges (`v6+`)**: Practice fixing goroutine leaks, eliminating data races, keeping structs on the stack, and scaling CPU work across `GOMAXPROCS=4` with automated verification.
- **Inline Escape Analysis & Bilingual UI (`v5+`)**: Color-coded `heap`, `stack`, and `inline` gutter dots next to your code, Light & Dark themes, and instant `RU` / `EN` switching.

## Quick Start

Requires **Go 1.24+** (and `gcc` / C toolchain when using the `-race` toggle).

```bash
git clone https://github.com/StupidNinja/goscope.git
cd goscope
# Optional: pick any edition branch (defaults to full v6 on main)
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
- `internal/sandbox/harness.go` — Line-preserving `func main()` rewriter, `runtime/trace` capture, and STW-free `runtime/metrics` sampling.
- `internal/sandbox/runner.go` — Bounded isolated compilation (`-gcflags="-m"`, optional `-race`) and timeout-enforced execution.
- `internal/sandbox/raceparser.go` — Structured parser for Go race detector reports (`WARNING: DATA RACE`).
- `internal/sandbox/traceparser.go` — Streaming parser for `go tool trace -d=parsed`, building state spans, GC phases/cycles, causal edges, and leak detection.
- `internal/sandbox/presets.go` — 8 curated interactive Go learning presets.
- `web/` — Vanilla HTML/CSS/ES-module frontend (`editor.js`, `gmp_stage.js`, `timeline.js`, `graph_view.js`, `gc_view.js`, `inspector.js`, `compare_view.js`, `challenges_view.js`, `i18n.js`).

> **Security note:** GoScope is designed for local learning and compiles/runs Go code on your machine with concurrency limits and execution timeouts. For public internet hosting, wrap it in additional OS/container/microVM isolation without network egress.

## License

Licensed under the [MIT License](LICENSE).
