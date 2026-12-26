package sandbox

import (
	"bytes"
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
)

var (
	pprofLocHeadRe = regexp.MustCompile(`^\s*(\d+):\s+\S+\s+M=\d+\s+(.+)$`)
	pprofSampleRe  = regexp.MustCompile(`^\s*(.+?):\s*([\d\s]+)$`)
)

type pprofFrame struct {
	FullName string
	Name     string
	File     string
	Line     int
}

// BuildProfiles generates CPU/execution and blocking flamegraph trees ("exec", "sync", "sched", "syscall").
func BuildProfiles(ctx context.Context, tracePath, cpuPprofPath string, traceData *TraceData, dir string) map[string]*FlameNode {
	profiles := make(map[string]*FlameNode, 4)

	// 1. CPU / Execution profile
	if cpuPprofPath != "" {
		if _, err := os.Stat(cpuPprofPath); err == nil {
			if root := parseRawPprof(ctx, cpuPprofPath, dir, "CPU / Exec"); root != nil && root.ValueNs > 0 {
				profiles["exec"] = root
			}
		}
	}
	if profiles["exec"] == nil && traceData != nil {
		profiles["exec"] = buildSpanFlameTree(traceData, "exec", "Exec (spans)")
	}

	// 2. Blocking profiles from `go tool trace -pprof=<mode>`
	modeTitles := map[string]string{
		"sync":    "Sync Block",
		"sched":   "Sched Latency",
		"syscall": "Syscall",
	}
	for _, mode := range []string{"sync", "sched", "syscall"} {
		outFile := filepath.Join(dir, mode+".pprof")
		var pprofBuf bytes.Buffer
		cmd := exec.CommandContext(ctx, "go", "tool", "trace", "-pprof="+mode, tracePath)
		cmd.Stdout = &pprofBuf
		if err := cmd.Run(); err == nil && pprofBuf.Len() > 0 {
			if wErr := os.WriteFile(outFile, pprofBuf.Bytes(), 0600); wErr == nil {
				if root := parseRawPprof(ctx, outFile, dir, modeTitles[mode]); root != nil && root.ValueNs > 0 {
					profiles[mode] = root
				}
			}
		}
		// Fallback to trace span call stacks when `go tool trace -pprof` returned 0 samples on short runs.
		if profiles[mode] == nil && traceData != nil {
			profiles[mode] = buildSpanFlameTree(traceData, mode, modeTitles[mode])
		}
	}

	return profiles
}

func isHarnessFrameName(fn string) bool {
	return isHarnessFunc(fn) ||
		strings.HasPrefix(fn, "runtime/trace.Start") ||
		strings.HasPrefix(fn, "runtime/pprof.") ||
		strings.Contains(fn, "traceStartReadCPU") ||
		strings.Contains(fn, "traceAdvancerState")
}

func cleanPprofFile(rawFile, dir string) string {
	f := strings.TrimSpace(rawFile)
	if dir != "" {
		slashDir := filepath.ToSlash(dir)
		f = strings.ReplaceAll(f, dir+"\\", "")
		f = strings.ReplaceAll(f, dir+"/", "")
		f = strings.ReplaceAll(f, slashDir+"/", "")
		f = strings.ReplaceAll(f, dir, "")
		f = strings.ReplaceAll(f, slashDir, "")
	}
	return cleanFileName(f)
}

func parsePprofFuncFileLine(rest, dir string) pprofFrame {
	// Strip trailing " s=..." annotation emitted by `go tool pprof -raw`.
	if sIdx := strings.LastIndex(rest, " s="); sIdx >= 0 {
		rest = strings.TrimSpace(rest[:sIdx])
	}
	// Format: "<func> <file>:<line>:<col>"
	sp := strings.LastIndexByte(rest, ' ')
	if sp < 0 {
		fn := sanitizeFuncName(strings.TrimSpace(rest))
		return pprofFrame{FullName: fn, Name: shortFuncName(fn)}
	}
	fn := sanitizeFuncName(strings.TrimSpace(rest[:sp]))
	loc := strings.TrimSpace(rest[sp+1:])
	filePart := loc
	lineNum := 0
	// Parse trailing :<line>:<col> or :<line> (preserving Windows drive prefixes like C:\...)
	parts := strings.Split(loc, ":")
	if len(parts) >= 3 {
		if ln, err := strconv.Atoi(parts[len(parts)-2]); err == nil {
			lineNum = ln
			filePart = strings.Join(parts[:len(parts)-2], ":")
		} else if ln, err := strconv.Atoi(parts[len(parts)-1]); err == nil {
			lineNum = ln
			filePart = strings.Join(parts[:len(parts)-1], ":")
		}
	} else if len(parts) == 2 {
		if ln, err := strconv.Atoi(parts[1]); err == nil {
			lineNum = ln
			filePart = parts[0]
		}
	}
	return pprofFrame{
		FullName: fn,
		Name:     shortFuncName(fn),
		File:     cleanPprofFile(filePart, dir),
		Line:     lineNum,
	}
}

func parseRawPprof(ctx context.Context, pprofFile, dir, rootLabel string) *FlameNode {
	cmd := exec.CommandContext(ctx, "go", "tool", "pprof", "-raw", pprofFile)
	var stdout bytes.Buffer
	cmd.Stdout = &stdout
	if err := cmd.Run(); err != nil || stdout.Len() == 0 {
		return nil
	}

	lines := strings.Split(stdout.String(), "\n")
	section := ""
	type rawSample struct {
		count  int64
		valNs  int64
		locIDs []int
	}
	var samples []rawSample
	locations := make(map[int][]pprofFrame)
	curLocID := -1

	for _, line := range lines {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" {
			continue
		}
		if trimmed == "Samples:" {
			section = "samples"
			curLocID = -1
			continue
		}
		if trimmed == "Locations" {
			section = "locations"
			curLocID = -1
			continue
		}
		if trimmed == "Mappings" {
			section = "mappings"
			curLocID = -1
			continue
		}
		switch section {
		case "samples":
			m := pprofSampleRe.FindStringSubmatch(line)
			if m == nil {
				continue
			}
			vals := strings.Fields(m[1])
			idsStr := strings.Fields(m[2])
			if len(vals) == 0 || len(idsStr) == 0 {
				continue
			}
			valNs, err := strconv.ParseInt(vals[len(vals)-1], 10, 64)
			if err != nil || valNs <= 0 {
				continue
			}
			count := int64(1)
			if len(vals) >= 2 {
				if c, cErr := strconv.ParseInt(vals[0], 10, 64); cErr == nil && c > 0 {
					count = c
				}
			}
			var ids []int
			for _, idS := range idsStr {
				if id, idErr := strconv.Atoi(idS); idErr == nil {
					ids = append(ids, id)
				}
			}
			if len(ids) > 0 {
				samples = append(samples, rawSample{count: count, valNs: valNs, locIDs: ids})
			}
		case "locations":
			if m := pprofLocHeadRe.FindStringSubmatch(line); m != nil {
				id, err := strconv.Atoi(m[1])
				if err != nil {
					curLocID = -1
					continue
				}
				curLocID = id
				locations[curLocID] = append(locations[curLocID], parsePprofFuncFileLine(m[2], dir))
			} else if curLocID >= 0 && strings.HasPrefix(line, " ") {
				// Subsequent indented lines represent caller frames inlined into the same address.
				locations[curLocID] = append(locations[curLocID], parsePprofFuncFileLine(trimmed, dir))
			}
		}
	}

	root := &FlameNode{Name: rootLabel, FullName: rootLabel}
	for _, s := range samples {
		// Build leaf-to-root frame list preserving inline ordering.
		var leafToRoot []pprofFrame
		skip := false
		for _, id := range s.locIDs {
			for _, fr := range locations[id] {
				if isHarnessFrameName(fr.FullName) {
					skip = true
					break
				}
				leafToRoot = append(leafToRoot, fr)
			}
			if skip {
				break
			}
		}
		if skip || len(leafToRoot) == 0 {
			continue
		}

		// Reverse to root-to-leaf.
		path := make([]pprofFrame, len(leafToRoot))
		for i := range leafToRoot {
			path[i] = leafToRoot[len(leafToRoot)-1-i]
		}
		// Trim harness main.main wrapper if user main.main is deeper in the stack.
		trimIdx := -1
		for i, fr := range path {
			if fr.FullName == "main.main" && fr.File == "main.go" {
				trimIdx = i
				break
			}
			if fr.File == "goscope_harness.go" {
				trimIdx = i + 1
			}
		}
		if trimIdx > 0 && trimIdx < len(path) {
			path = path[trimIdx:]
		}
		// Filter out remaining harness file entries.
		cleaned := path[:0]
		for _, fr := range path {
			if fr.File == "goscope_harness.go" || strings.Contains(fr.FullName, "goscope_harness") {
				continue
			}
			cleaned = append(cleaned, fr)
		}
		if len(cleaned) == 0 {
			continue
		}
		addFlamePath(root, cleaned, s.valNs, s.count)
	}

	finalizeFlameNode(root)
	if len(root.Children) == 0 {
		return nil
	}
	return root
}

func buildSpanFlameTree(traceData *TraceData, mode, rootLabel string) *FlameNode {
	root := &FlameNode{Name: rootLabel, FullName: rootLabel}
	for _, g := range traceData.Goroutines {
		if g.IsSystem {
			continue
		}
		for _, sp := range g.Spans {
			dt := sp.EndNs - sp.StartNs
			if dt <= 0 {
				continue
			}
			match := false
			switch mode {
			case "exec":
				match = sp.State == "running" || sp.State == "gc_assist"
			case "sync":
				if sp.State == "waiting" {
					r := strings.ToLower(sp.Reason)
					match = strings.Contains(r, "chan") || strings.Contains(r, "select") || strings.Contains(r, "mutex") || strings.Contains(r, "waitgroup") || strings.Contains(r, "cond")
				}
			case "sched":
				match = sp.State == "runnable"
			case "syscall":
				match = sp.State == "syscall"
			}
			if !match {
				continue
			}

			var path []pprofFrame
			entry := sanitizeFuncName(g.EntryFunc)
			if entry == "" {
				entry = g.Name
			}
			path = append(path, pprofFrame{
				FullName: entry,
				Name:     shortFuncName(entry),
				File:     g.CreateFile,
				Line:     g.CreateLine,
			})
			if len(sp.Stack) > 0 {
				// sp.Stack is leaf-to-root; reverse to root-to-leaf.
				for i := len(sp.Stack) - 1; i >= 0; i-- {
					sf := sp.Stack[i]
					if sf.Func == "" || sf.Func == path[0].Name {
						continue
					}
					path = append(path, pprofFrame{
						FullName: sf.Func,
						Name:     sf.Func,
						File:     sf.File,
						Line:     sf.Line,
					})
				}
			} else if sp.Func != "" && sp.Func != path[0].Name {
				path = append(path, pprofFrame{
					FullName: sp.Func,
					Name:     sp.Func,
					File:     sp.File,
					Line:     sp.Line,
				})
			}
			if mode == "sync" && sp.Reason != "" {
				path = append(path, pprofFrame{
					FullName: "[" + sp.Reason + "]",
					Name:     "[" + sp.Reason + "]",
				})
			}
			addFlamePath(root, path, dt, 1)
		}
	}
	finalizeFlameNode(root)
	return root
}

func addFlamePath(root *FlameNode, path []pprofFrame, valNs, count int64) {
	cur := root
	cur.ValueNs += valNs
	cur.Count += count
	for _, fr := range path {
		var child *FlameNode
		for _, ch := range cur.Children {
			if ch.Name == fr.Name && ch.File == fr.File && ch.Line == fr.Line {
				child = ch
				break
			}
		}
		if child == nil {
			child = &FlameNode{
				Name:     fr.Name,
				FullName: fr.FullName,
				File:     fr.File,
				Line:     fr.Line,
			}
			cur.Children = append(cur.Children, child)
		}
		child.ValueNs += valNs
		child.Count += count
		cur = child
	}
}

func finalizeFlameNode(n *FlameNode) {
	if n == nil {
		return
	}
	var childSum int64
	for _, ch := range n.Children {
		finalizeFlameNode(ch)
		childSum += ch.ValueNs
	}
	self := n.ValueNs - childSum
	if self < 0 {
		self = 0
	}
	n.SelfNs = self
	sort.Slice(n.Children, func(i, j int) bool {
		return n.Children[i].ValueNs > n.Children[j].ValueNs
	})
}
