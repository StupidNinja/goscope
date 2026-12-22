# GoScope — Interactive Go Sandbox & Runtime Visualizer

An interactive web sandbox for learning Go and visualizing how the **real Go 1.24 runtime** executes your code under the hood: the **G-M-P scheduler**, goroutines, channels, mutexes, **Escape Analysis**, and the **Garbage Collector (GC)**.

Built with **zero external dependencies** — pure Go standard library on the backend and vanilla HTML/CSS/ES modules on the frontend.

![GoScope Feature Overview](docs/goscope-overview.png)

## Features

- **Real Go Execution Tracing**: Every run compiles and executes real Go 1.24 code with `runtime/trace`, STW-free `runtime/metrics` sampling, and `-gcflags="-m"` compiler diagnostics.
- **Live G-M-P Scheduler & GC Stage**: Watch logical processors (`P0..Pn`), OS threads (`M#`), the `Runnable` queue, wait pools (`chan`/`select`, `Mutex`/`WaitGroup`, `Sleep`), `Heap Live` vs `GC Goal`, the 3 GC phases, and recent `spawn`/`unblock` handoffs at any timestamp.
- **Gantt Timeline**: Zoomable HiDPI `<canvas>` timeline displaying GC phases, processor tracks, goroutine swimlanes (with a system-goroutines toggle), causal `spawn`/`unblock` arrows, and `stdout`/`stderr` log pins.
- **Memory & GC View**: `Heap Live` vs `GC Goal` sawtooth chart with `Concurrent Mark` bands and `STW` spikes, User vs GC CPU split bar, and a clickable GC cycles table.
- **Goroutine Leak Detector & Event Log**: Per-goroutine timing breakdown (`Exec`, `Runnable`, `Wait`, `GC Assist`) that automatically flags unexited blocked user goroutines, paired with a filterable runtime event log that jumps straight to source lines.
- **Inline Escape Analysis**: Color-coded `heap`, `stack`, and `inline` gutter dots right next to your code plus a dedicated diagnostics drawer.
- **Runtime Tuning Controls**: Toggle `GOMAXPROCS` (`1`, `2`, `4`) and `GOGC` (`20%`, `50%`, `100%`, `200%`, `off`), format with `gofmt`, and switch between Light and Dark themes.
- **7 Built-in Learning Presets**:
  1. Worker Pool & Channels
  2. Garbage Collector (GC) & Heap Growth
  3. G-M-P Scheduler (CPU vs Sleep)
  4. `sync.Mutex` Contention & `WaitGroup`
  5. `select`, Timers & Context Cancellation
  6. Stack vs Heap (Escape Analysis)
  7. Channel Pipeline & Goroutine Leak

## Quick Start

Requires **Go 1.24+**.

```bash
git clone https://github.com/StupidNinja/goscope.git
cd goscope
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
- `internal/sandbox/runner.go` — Bounded isolated compilation, `-gcflags="-m"` escape analysis parser, and timeout-enforced execution.
- `internal/sandbox/traceparser.go` — Streaming parser for `go tool trace -d=parsed`, building state spans, GC phases/cycles, causal edges, and leak detection.
- `internal/sandbox/presets.go` — Curated interactive Go learning presets.
- `web/` — Vanilla HTML/CSS/JS frontend with Light Technical Workbench and Dark Slate themes.

> **Security note:** GoScope is designed for local learning and compiles/runs Go code on your machine with concurrency limits and execution timeouts. For public internet hosting, wrap it in additional OS/container/microVM isolation without network egress.

## License

Licensed under the [MIT License](LICENSE).
