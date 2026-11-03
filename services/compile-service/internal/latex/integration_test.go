package latex

import (
	"bytes"
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func requireRealTeX(t *testing.T) {
	t.Helper()
	if os.Getenv("LATEX_INTEGRATION") != "1" {
		t.Skip("set LATEX_INTEGRATION=1 inside the TeX image")
	}
	for _, binary := range []string{"pdftex", "pdflatex", "latexmk", "biber"} {
		if _, err := exec.LookPath(binary); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("COMPILE_FAST_PDFLATEX", "true")
}

func integrationSource(t *testing.T, files map[string]string) string {
	t.Helper()
	dir := t.TempDir()
	for path, content := range files {
		must(t, PrepareDirs(dir, path))
		must(t, os.WriteFile(filepath.Join(dir, filepath.FromSlash(path)), []byte(content), 0o644))
	}
	return dir
}

func integrationArtifacts(t *testing.T, name string, paths ...string) {
	t.Helper()
	root := os.Getenv("LATEX_TEST_ARTIFACT_DIR")
	if root == "" {
		return
	}
	for index, path := range paths {
		data, err := os.ReadFile(path)
		must(t, err)
		must(t, os.MkdirAll(filepath.Join(root, name), 0o755))
		label := "baseline.pdf"
		if index > 0 {
			label = "optimized.pdf"
		}
		must(t, os.WriteFile(filepath.Join(root, name, label), data, 0o644))
	}
}

func TestRealLatexReferencesAndCache(t *testing.T) {
	requireRealTeX(t)
	dir := integrationSource(t, map[string]string{
		"main.tex": `\documentclass{report}
\usepackage{hyperref}
\begin{document}
\tableofcontents
\include{chapters/one}
\chapter{Later}\label{later}
See chapter \ref{first}.
\end{document}`,
		"chapters/one.tex": `\chapter{First}\label{first}See chapter \ref{later}.`,
	})
	t.Setenv("COMPILE_FAST_PDFLATEX", "false")
	baseline, err := Run(context.Background(), dir, "main.tex", "pdflatex", 30*time.Second)
	must(t, err)
	if baseline.Failed {
		t.Fatal(baseline.Log)
	}
	t.Setenv("COMPILE_FAST_PDFLATEX", "true")
	result, err := Run(context.Background(), dir, "main.tex", "pdflatex", 30*time.Second)
	must(t, err)
	if result.Failed || result.Pipeline != "pdflatex-fast" || strings.Contains(result.Log, "There were undefined references") {
		t.Fatalf("optimized references failed: pipeline=%s failed=%t\n%s", result.Pipeline, result.Failed, ErrorSummary(result.Log, 1200))
	}
	integrationArtifacts(t, "references", baseline.PDFPath, result.PDFPath)
	warm, err := Run(context.Background(), dir, "main.tex", "pdflatex", 30*time.Second)
	must(t, err)
	if warm.Pipeline != "pdflatex-fast-cache" {
		t.Fatalf("warm result: %+v", warm)
	}
}

func TestRealLatexBiberAndBibliographyEdit(t *testing.T) {
	requireRealTeX(t)
	dir := integrationSource(t, map[string]string{
		"main.tex": `\documentclass{article}
\usepackage[backend=biber]{biblatex}
\addbibresource{\jobname.bib}
\begin{document}
Citation: \cite{example}.
\printbibliography
\end{document}`,
		"main.bib": `@book{example, author={Example, Alice}, title={Original bibliography}, year={2024}}`,
	})
	t.Setenv("COMPILE_FAST_PDFLATEX", "false")
	baseline, err := Run(context.Background(), dir, "main.tex", "pdflatex", 30*time.Second)
	must(t, err)
	if baseline.Failed {
		t.Fatal(baseline.Log)
	}
	t.Setenv("COMPILE_FAST_PDFLATEX", "true")
	result, err := Run(context.Background(), dir, "main.tex", "pdflatex", 30*time.Second)
	must(t, err)
	if result.Failed || result.Pipeline != "pdflatex-fast" || result.BiberRuns != 1 {
		t.Fatalf("Biber failed: pipeline=%s failed=%t biber_runs=%d\n%s", result.Pipeline, result.Failed, result.BiberRuns, ErrorSummary(result.Log, 1200))
	}
	integrationArtifacts(t, "bibliography", baseline.PDFPath, result.PDFPath)
	must(t, os.WriteFile(filepath.Join(dir, "main.bib"), []byte(`@book{example, author={Updated, Alice}, title={Edited bibliography}, year={2026}}`), 0o644))
	edited, err := Run(context.Background(), dir, "main.tex", "pdflatex", 30*time.Second)
	must(t, err)
	bbl, err := os.ReadFile(filepath.Join(dir, fastDir, "main.bbl"))
	must(t, err)
	if edited.Failed || edited.BiberRuns != 1 || !bytes.Contains(bbl, []byte("Edited bibliography")) {
		t.Fatalf("stale bibliography: %+v\n%s", edited, string(bbl))
	}
}

func TestRealLatexIndexFallsBack(t *testing.T) {
	requireRealTeX(t)
	dir := integrationSource(t, map[string]string{"main.tex": `\documentclass{article}
\usepackage{makeidx}\makeindex
\begin{document}Indexed term\index{term}.\printindex\end{document}`})
	result, err := Run(context.Background(), dir, "main.tex", "pdflatex", 30*time.Second)
	must(t, err)
	if result.Failed || result.Pipeline != "latexmk" {
		t.Fatalf("index fallback failed: %+v\n%s", result, result.Log)
	}
}

func TestRealLatexErrorUsesOriginalLog(t *testing.T) {
	requireRealTeX(t)
	dir := integrationSource(t, map[string]string{"main.tex": "\\documentclass{article}\n\\begin{document}\n\\UndefinedCommand\n\\end{document}"})
	result, err := Run(context.Background(), dir, "main.tex", "pdflatex", 30*time.Second)
	must(t, err)
	if !result.Failed || result.Pipeline != "latexmk" || !strings.Contains(result.Log, "Undefined control sequence") {
		t.Fatalf("unexpected error result: %+v\n%s", result, result.Log)
	}
}

func TestRealLatexTimeoutKillsOptimizedProcess(t *testing.T) {
	requireRealTeX(t)
	dir := integrationSource(t, map[string]string{"main.tex": "\\documentclass{article}\n\\begin{document}\n\\loop\\iftrue\\repeat\n\\end{document}"})
	started := time.Now()
	result, err := Run(context.Background(), dir, "main.tex", "pdflatex", time.Second)
	must(t, err)
	if !result.TimedOut || !result.Failed || time.Since(started) > 7*time.Second {
		t.Fatalf("timeout was not enforced: %+v", result)
	}
}
