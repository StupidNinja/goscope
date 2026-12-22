package sandbox

import (
	"bytes"
	"context"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const maxAsmInstructions = 2400

var textHeaderRe = regexp.MustCompile(`^TEXT\s+([^\s(]+)\(SB\)\s+(.*)$`)

// ParseAssembly runs `go tool objdump -s ^main\.` on binPath and returns sanitized user functions
// with instruction-to-source-line mappings and runtime call classifications.
func ParseAssembly(ctx context.Context, binPath string) []AsmFunc {
	asmCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()

	cmd := exec.CommandContext(asmCtx, "go", "tool", "objdump", "-s", `^main\.`, binPath)
	var stdout bytes.Buffer
	cmd.Stdout = &stdout
	if err := cmd.Run(); err != nil || stdout.Len() == 0 {
		return nil
	}

	var funcs []AsmFunc
	var cur *AsmFunc
	skipBlock := false
	totalInsts := 0

	flush := func() {
		if cur != nil && len(cur.Insts) > 0 {
			funcs = append(funcs, *cur)
		}
		cur = nil
	}

	for _, rawLine := range strings.Split(stdout.String(), "\n") {
		if totalInsts >= maxAsmInstructions {
			break
		}
		if strings.HasPrefix(rawLine, "TEXT ") {
			flush()
			m := textHeaderRe.FindStringSubmatch(strings.TrimSpace(rawLine))
			if m == nil {
				skipBlock = true
				continue
			}
			sym := m[1]
			srcFile := m[2]
			if strings.Contains(srcFile, "goscope_harness.go") || isHarnessFunc(sym) || sym == "main.main" {
				skipBlock = true
				continue
			}
			skipBlock = false
			cleanName := strings.ReplaceAll(sym, userMainIdent, "main")
			cur = &AsmFunc{Name: cleanName}
			continue
		}
		if skipBlock || cur == nil {
			continue
		}
		if !strings.HasPrefix(rawLine, " ") && !strings.HasPrefix(rawLine, "\t") {
			continue
		}
		// Typical line: "  main.go:9\t\t0x491aee\t90\t\t\tNOPL"
		rawParts := strings.Split(strings.TrimSpace(rawLine), "\t")
		parts := make([]string, 0, len(rawParts))
		for _, p := range rawParts {
			p = strings.TrimSpace(p)
			if p != "" {
				parts = append(parts, p)
			}
		}
		if len(parts) < 3 {
			continue
		}
		locPart := parts[0]
		addr := parts[1]
		instText := parts[len(parts)-1]
		if len(parts) == 3 {
			// Rare case where opcode column is absent.
			instText = parts[2]
		}
		instText = strings.ReplaceAll(instText, userMainIdent, "main")

		file := ""
		line := 0
		if colon := strings.LastIndexByte(locPart, ':'); colon > 0 {
			file = filepath.Base(locPart[:colon])
			if ln, err := strconv.Atoi(locPart[colon+1:]); err == nil {
				line = ln
			}
		}

		cur.Insts = append(cur.Insts, AsmInst{
			Addr: addr,
			File: file,
			Line: line,
			Text: instText,
			Kind: classifyAsmInst(instText),
		})
		totalInsts++
	}
	flush()
	return funcs
}

func classifyAsmInst(text string) string {
	if !strings.HasPrefix(text, "CALL ") {
		return ""
	}
	switch {
	case strings.Contains(text, "runtime.newobject"),
		strings.Contains(text, "runtime.makeslice"),
		strings.Contains(text, "runtime.makemap"),
		strings.Contains(text, "runtime.makechan"),
		strings.Contains(text, "runtime.convT"),
		strings.Contains(text, "runtime.growslice"):
		return "alloc"
	case strings.Contains(text, "runtime.newproc"):
		return "goroutine"
	case strings.Contains(text, "runtime.morestack"):
		return "stack"
	case strings.Contains(text, "runtime.gcWriteBarrier"):
		return "barrier"
	case strings.Contains(text, "runtime.race"):
		return "race"
	default:
		return "call"
	}
}
