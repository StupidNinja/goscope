package main

import (
	"encoding/json"
	"go/format"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"time"

	"goscope/internal/sandbox"
)

func main() {
	port := os.Getenv("PORT")
	if port == "" {
		port = "8080"
	}

	runner := sandbox.NewRunner(2)
	presets := sandbox.Presets()

	mux := http.NewServeMux()

	mux.HandleFunc("GET /api/health", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{
			"status":    "ok",
			"service":   "GoScope",
			"goVersion": runtime.Version(),
			"numCPU":    runtime.NumCPU(),
			"os":        runtime.GOOS,
			"arch":      runtime.GOARCH,
		})
	})

	mux.HandleFunc("GET /api/presets", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, presets)
	})

	mux.HandleFunc("POST /api/fmt", func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Code string `json:"code"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 128*1024)).Decode(&req); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "Некорректный JSON-запрос."})
			return
		}
		formatted, err := format.Source([]byte(req.Code))
		if err != nil {
			writeJSON(w, http.StatusOK, map[string]any{
				"ok":    false,
				"error": err.Error(),
			})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":   true,
			"code": string(formatted),
		})
	})

	mux.HandleFunc("POST /api/run", func(w http.ResponseWriter, r *http.Request) {
		var req sandbox.RunRequest
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 128*1024)).Decode(&req); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "Некорректный JSON-запрос."})
			return
		}
		resp := runner.Run(r.Context(), req)
		writeJSON(w, http.StatusOK, resp)
	})

	webDir := "web"
	if exe, err := os.Executable(); err == nil {
		cand := filepath.Join(filepath.Dir(exe), "web")
		if info, statErr := os.Stat(cand); statErr == nil && info.IsDir() {
			webDir = cand
		}
	}
	fileServer := http.FileServer(http.Dir(webDir))
	mux.Handle("/", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Avoid aggressive caching during development.
		w.Header().Set("Cache-Control", "no-store")
		fileServer.ServeHTTP(w, r)
	}))

	addr := ":" + port
	srv := &http.Server{
		Addr:              addr,
		Handler:           mux,
		ReadHeaderTimeout: 10 * time.Second,
		WriteTimeout:      35 * time.Second,
		IdleTimeout:       60 * time.Second,
	}

	log.Printf("GoScope listening on http://localhost%s (serving %s, %s)", addr, webDir, runtime.Version())
	if err := srv.ListenAndServe(); err != nil {
		log.Fatalf("server error: %v", err)
	}
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}
