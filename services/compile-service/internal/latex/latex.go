// Package latex prepares a project's files and runs latexmk on them with
// sandbox limits (docs/adr/0002-compile-service.md).
package latex

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

// BuildDir holds latexmk output inside the project directory. It survives
// between compiles so .aux, .toc, and .bbl files are reused, and it is relative
// because paranoid file access forbids absolute and parent paths.
const BuildDir = ".latexmk-build"

var ErrUnsafePath = errors.New("unsafe file path")

var engineLine = regexp.MustCompile(`(?i)^%\s*!\s*TEX\s+(?:TS-)?program\s*=\s*(pdflatex|xelatex|lualatex)\b`)

// DetectEngine reads a `% !TEX program = xelatex` line among the first lines of
// the main file; pdflatex is the default.
func DetectEngine(mainContent string) string {
	scanner := bufio.NewScanner(strings.NewReader(mainContent))
	for line := 0; line < 10 && scanner.Scan(); line++ {
		if match := engineLine.FindStringSubmatch(strings.TrimSpace(scanner.Text())); match != nil {
			return strings.ToLower(match[1])
		}
	}
	return "pdflatex"
}

// SafeJoin resolves a project path inside dir, refusing absolute paths, parent
// references, and the build directory.
func SafeJoin(dir, projectPath string) (string, error) {
	local := filepath.FromSlash(projectPath)
	if !filepath.IsLocal(local) {
		return "", fmt.Errorf("%w: %q", ErrUnsafePath, projectPath)
	}
	if first := strings.Split(filepath.ToSlash(local), "/")[0]; first == BuildDir {
		return "", fmt.Errorf("%w: %q uses the reserved build directory", ErrUnsafePath, projectPath)
	}
	return filepath.Join(dir, local), nil
}

// ResetSources removes everything in dir except the build directory, so files
// deleted from the project do not linger while the build cache stays.
func ResetSources(dir string) error {
	if err := os.MkdirAll(filepath.Join(dir, BuildDir), 0o755); err != nil {
		return err
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		if entry.Name() == BuildDir {
			continue
		}
		if err := os.RemoveAll(filepath.Join(dir, entry.Name())); err != nil {
			return err
		}
	}
	return nil
}

// PrepareDirs creates path's parent in the source tree and its mirror in the
// build directory, where pdflatex writes the .aux of an \include'd file.
func PrepareDirs(dir, projectPath string) error {
	parent := filepath.Dir(filepath.FromSlash(projectPath))
	if err := os.MkdirAll(filepath.Join(dir, parent), 0o755); err != nil {
		return err
	}
	return os.MkdirAll(filepath.Join(dir, BuildDir, parent), 0o755)
}

type Result struct {
	PDFPath  string
	Log      string
	TimedOut bool
	// Failed is true when latexmk exited with an error or produced no PDF.
	Failed       bool
	Pipeline     string
	TexPasses    int
	BiberRuns    int
	FormatCached bool
}

type executor func(context.Context, string, string, ...string) error

// Run uses the optimized pdfLaTeX pipeline when enabled, with latexmk fallback.
func Run(ctx context.Context, dir, mainPath, engine string, timeout time.Duration) (Result, error) {
	return runWithExecutor(ctx, dir, mainPath, engine, timeout, runCommand)
}

func runWithExecutor(ctx context.Context, dir, mainPath, engine string, timeout time.Duration, execute executor) (Result, error) {
	flag := map[string]string{"pdflatex": "-pdf", "xelatex": "-xelatex", "lualatex": "-lualatex"}[engine]
	if flag == "" {
		return Result{}, fmt.Errorf("unsupported engine %q", engine)
	}

	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	started := time.Now()
	if engine == "pdflatex" && OptimizedEnabled() {
		result, err := runOptimized(ctx, dir, mainPath, execute)
		if err == nil || ctx.Err() != nil {
			if ctx.Err() != nil {
				result.Failed = true
				result.TimedOut = errors.Is(ctx.Err(), context.DeadlineExceeded)
			}
			log.Printf("compile project=%q pipeline=%s tex_passes=%d biber_runs=%d format_cached=%t elapsed=%s", filepath.Base(dir), result.Pipeline, result.TexPasses, result.BiberRuns, result.FormatCached, time.Since(started))
			return result, nil
		}
		var restoreErr *sourceRestoreError
		if errors.As(err, &restoreErr) {
			return Result{}, err
		}
		log.Printf("compile project=%q fallback=latexmk reason=%q", filepath.Base(dir), err.Error())
	}
	runErr := execute(ctx, dir, "latexmk", flag,
		"-interaction=nonstopmode", "-halt-on-error", "-file-line-error",
		"-outdir="+BuildDir, filepath.ToSlash(mainPath))
	result, err := collectResult(ctx, dir, BuildDir, mainPath, runErr)
	result.Pipeline = "latexmk"
	log.Printf("compile project=%q pipeline=latexmk elapsed=%s", filepath.Base(dir), time.Since(started))
	return result, err
}

func runCommand(ctx context.Context, dir, program string, args ...string) error {
	cmd := exec.CommandContext(ctx, program, args...)
	cmd.Dir = dir
	cmd.Env = sandboxEnv()
	isolateProcessGroup(cmd)
	output := &commandTail{}
	cmd.Stdout, cmd.Stderr = output, output
	if err := cmd.Run(); err != nil {
		return fmt.Errorf("%w: %s", err, Tail(string(output.data), 1800))
	}
	return nil
}

// Keep diagnostics bounded even when a document writes continuously to stdout.
type commandTail struct{ data []byte }

func (b *commandTail) Write(data []byte) (int, error) {
	const capacity = 4096
	n := len(data)
	if n >= capacity {
		b.data = append(b.data[:0], data[n-capacity:]...)
		return n, nil
	}
	if extra := len(b.data) + n - capacity; extra > 0 {
		b.data = append(b.data[:0], b.data[extra:]...)
	}
	b.data = append(b.data, data...)
	return n, nil
}

func collectResult(ctx context.Context, dir, buildDir, mainPath string, runErr error) (Result, error) {
	jobName := strings.TrimSuffix(filepath.Base(mainPath), filepath.Ext(mainPath))
	result := Result{
		PDFPath:  filepath.Join(dir, buildDir, jobName+".pdf"),
		TimedOut: errors.Is(ctx.Err(), context.DeadlineExceeded),
	}
	if logBytes, err := os.ReadFile(filepath.Join(dir, buildDir, jobName+".log")); err == nil {
		result.Log = normalizeLog(string(logBytes))
	}
	var exitErr *exec.ExitError
	if runErr != nil && !errors.As(runErr, &exitErr) && !result.TimedOut {
		return Result{}, fmt.Errorf("starting latexmk: %w", runErr)
	}
	if _, err := os.Stat(result.PDFPath); runErr != nil || err != nil {
		result.Failed = true
	}
	return result, nil
}

// sandboxEnv passes only what TeX needs, so the document cannot read the
// worker's database, Redis, or storage credentials from its environment.
func sandboxEnv() []string {
	env := []string{
		"LANG=C.UTF-8",
		"HOME=" + os.TempDir(),
		// No shell escape, and no reading or writing absolute or parent paths.
		"shell_escape=f",
		"openin_any=p",
		"openout_any=p",
	}
	for _, name := range []string{"PATH", "TEXMFVAR", "TEXMFCONFIG", "TEXMFCACHE"} {
		if value, ok := os.LookupEnv(name); ok {
			env = append(env, name+"="+value)
		}
	}
	return env
}

var errorLine = regexp.MustCompile(`^(!|[^\s:]+\.(tex|sty|cls|bib):\d+: )`)

// ErrorSummary returns the first error lines of a LaTeX log with the line after
// each, which usually shows the offending input.
func ErrorSummary(log string, maxChars int) string {
	if maxChars <= 0 {
		return ""
	}
	lines := strings.Split(strings.ReplaceAll(normalizeLog(log), "\r\n", "\n"), "\n")
	var summary []string
	for i := 0; i < len(lines) && len(summary) < 12; i++ {
		if errorLine.MatchString(lines[i]) {
			summary = append(summary, lines[i])
			if i+1 < len(lines) && strings.TrimSpace(lines[i+1]) != "" {
				summary = append(summary, lines[i+1])
				i++
			}
		}
	}
	text := strings.Join(summary, "\n")
	if text == "" {
		text = "LaTeX produced no PDF; see the compile log"
	}
	if len(text) > maxChars {
		end := maxChars
		for end > 0 && !utf8.RuneStart(text[end]) {
			end--
		}
		text = text[:end]
	}
	return text
}

// Tail keeps at most maxChars bytes, without splitting a UTF-8 character.
func Tail(log string, maxChars int) string {
	if maxChars <= 0 {
		return ""
	}
	log = normalizeLog(log)
	if len(log) <= maxChars {
		return log
	}
	start := len(log) - maxChars
	for start < len(log) && !utf8.RuneStart(log[start]) {
		start++
	}
	return log[start:]
}

// TeX log output can contain legacy font-encoding bytes and NULs. PostgreSQL
// text rejects both; they must not prevent a finished build from being recorded.
func normalizeLog(log string) string {
	return strings.ReplaceAll(strings.ToValidUTF8(log, "\uFFFD"), "\x00", "\uFFFD")
}
