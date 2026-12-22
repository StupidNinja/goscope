package sandbox

import (
	"fmt"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
)

var (
	raceHeaderRe = regexp.MustCompile(`^(Read|Write|Previous read|Previous write) at (0x[0-9a-fA-F]+) by (.+?):$`)
	raceLocRe    = regexp.MustCompile(`^(.*?):(\d+)\s+\+0x[0-9a-fA-F]+$`)
)

// parseRaceReports parses Go race detector report files (e.g. race_report.<pid>)
// into structured RaceFinding items referencing main.go line numbers.
func parseRaceReports(rawText, dir string) []RaceFinding {
	cleaned := cleanCompilerOutput(rawText, dir)
	lines := strings.Split(cleaned, "\n")

	var blocks [][]string
	var cur []string
	inBlock := false

	for _, line := range lines {
		trimmed := strings.TrimSpace(line)
		if trimmed == "==================" {
			if inBlock && len(cur) > 0 {
				blocks = append(blocks, cur)
				cur = nil
				inBlock = false
			}
			continue
		}
		if strings.HasPrefix(trimmed, "WARNING: DATA RACE") {
			if len(cur) > 0 {
				blocks = append(blocks, cur)
			}
			cur = []string{line}
			inBlock = true
			continue
		}
		if inBlock {
			cur = append(cur, line)
		}
	}
	if inBlock && len(cur) > 0 {
		blocks = append(blocks, cur)
	}

	findings := make([]RaceFinding, 0, len(blocks))
	for _, blk := range blocks {
		f := parseSingleRaceBlock(blk)
		if len(f.Accesses) > 0 || f.Raw != "" {
			findings = append(findings, f)
		}
	}
	return findings
}

func parseSingleRaceBlock(blk []string) RaceFinding {
	f := RaceFinding{
		Accesses: []RaceAccess{},
		Lines:    []int{},
		Raw:      strings.TrimSpace(strings.Join(blk, "\n")),
	}
	lineSeen := make(map[int]bool)

	var currentAccess *RaceAccess
	var pendingFunc string

	flushAccess := func() {
		if currentAccess != nil {
			if currentAccess.File == "main.go" && currentAccess.Line > 0 && !lineSeen[currentAccess.Line] {
				lineSeen[currentAccess.Line] = true
				f.Lines = append(f.Lines, currentAccess.Line)
			}
			f.Accesses = append(f.Accesses, *currentAccess)
			currentAccess = nil
			pendingFunc = ""
		}
	}

	for _, rawLine := range blk {
		t := strings.TrimSpace(rawLine)
		if t == "" || strings.HasPrefix(t, "WARNING: DATA RACE") {
			continue
		}
		if m := raceHeaderRe.FindStringSubmatch(t); m != nil {
			flushAccess()
			if f.Address == "" {
				f.Address = m[2]
			}
			currentAccess = &RaceAccess{
				Op:        m[1],
				Goroutine: m[3],
			}
			pendingFunc = ""
			continue
		}
		if strings.HasPrefix(t, "Goroutine ") && strings.HasSuffix(t, ":") {
			flushAccess()
			continue
		}
		if currentAccess == nil {
			continue
		}
		if m := raceLocRe.FindStringSubmatch(t); m != nil {
			file := filepath.Base(strings.TrimSpace(m[1]))
			ln, _ := strconv.Atoi(m[2])
			// Prefer the first frame inside main.go for this access.
			if currentAccess.File != "main.go" {
				if file == "main.go" && !strings.Contains(m[1], "goscope_harness.go") {
					currentAccess.File = "main.go"
					currentAccess.Line = ln
					currentAccess.Func = shortFuncName(pendingFunc)
				} else if currentAccess.File == "" && !strings.Contains(file, "goscope_harness.go") {
					currentAccess.File = file
					currentAccess.Line = ln
					currentAccess.Func = shortFuncName(pendingFunc)
				}
			}
			pendingFunc = ""
		} else {
			pendingFunc = sanitizeFuncName(t)
		}
	}
	flushAccess()

	if len(f.Accesses) >= 2 {
		a0, a1 := f.Accesses[0], f.Accesses[1]
		f.Summary = fmt.Sprintf("%s (%s:%d) ↔ %s (%s:%d)",
			a0.Op, nonEmpty(a0.File, "main.go"), a0.Line,
			a1.Op, nonEmpty(a1.File, "main.go"), a1.Line,
		)
	} else if len(f.Accesses) == 1 {
		a0 := f.Accesses[0]
		f.Summary = fmt.Sprintf("%s (%s:%d)", a0.Op, nonEmpty(a0.File, "main.go"), a0.Line)
	} else {
		f.Summary = "WARNING: DATA RACE"
	}
	return f
}

func nonEmpty(s, fallback string) string {
	if s == "" {
		return fallback
	}
	return s
}
