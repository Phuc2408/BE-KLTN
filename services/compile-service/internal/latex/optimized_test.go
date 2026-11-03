package latex

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

type fakeCompiler struct {
	t                                            *testing.T
	tex, biber, formats, legacy                  int
	formatFail, texFail, unstable, bibtex, noBib bool
	checkDeadline                                bool
}

func (f *fakeCompiler) execute(ctx context.Context, dir, name string, args ...string) error {
	f.t.Helper()
	if f.checkDeadline {
		if _, ok := ctx.Deadline(); !ok {
			f.t.Fatal("compiler subprocess has no deadline")
		}
	}
	job := "main"
	for _, arg := range args {
		if strings.HasPrefix(arg, "-jobname=") {
			job = strings.TrimPrefix(arg, "-jobname=")
		}
	}
	build := filepath.Join(dir, fastDir)
	write := func(name, data string) {
		must(f.t, os.MkdirAll(build, 0o755))
		must(f.t, os.WriteFile(filepath.Join(build, name), []byte(data), 0o644))
	}
	switch name {
	case "pdftex":
		f.formats++
		data, err := os.ReadFile(filepath.Join(dir, "main.tex"))
		must(f.t, err)
		if !bytes.HasPrefix(data, []byte(`\pdfcompresslevel=1 `)) {
			f.t.Fatal("format did not capture fast compression setting")
		}
		if f.formatFail {
			return errors.New("package cannot be dumped")
		}
		write(job+".fmt", "fake format")
	case "pdflatex":
		f.tex++
		if f.texFail {
			return errors.New("unsupported fast feature")
		}
		value := "stable"
		if f.unstable {
			value = strings.Repeat("x", f.tex)
		}
		if f.bibtex {
			value = `\bibdata{references}`
		}
		write(job+".aux", value)
		if !f.noBib {
			write(job+".bcf", "<controlfile><datasource>main.bib</datasource></controlfile>")
		}
		write(job+".log", "Output written on main.pdf\n")
		if !slicesContain(args, "-draftmode") {
			write(job+".pdf", "%PDF-1.5\ncomplete document")
		}
	case "biber":
		f.biber++
		write(job+".bbl", "bibliography")
	case "latexmk":
		f.legacy++
		data, err := os.ReadFile(filepath.Join(dir, "main.tex"))
		must(f.t, err)
		if bytes.HasPrefix(data, []byte(`\pdfcompresslevel=1 `)) {
			f.t.Fatal("fallback received modified source")
		}
		must(f.t, os.MkdirAll(filepath.Join(dir, BuildDir), 0o755))
		must(f.t, os.WriteFile(filepath.Join(dir, BuildDir, "main.pdf"), []byte("%PDF-1.5 legacy"), 0o644))
		must(f.t, os.WriteFile(filepath.Join(dir, BuildDir, "main.log"), []byte("legacy log"), 0o644))
	default:
		f.t.Fatalf("unexpected compiler command %s", name)
	}
	return nil
}

func slicesContain(values []string, want string) bool {
	for _, v := range values {
		if v == want {
			return true
		}
	}
	return false
}

func fastFixture(t *testing.T) string {
	t.Helper()
	t.Setenv("COMPILE_FAST_PDFLATEX", "true")
	t.Setenv("COMPILE_TEX_CACHE_VERSION", "test-runtime")
	dir := t.TempDir()
	must(t, os.WriteFile(filepath.Join(dir, "main.tex"), []byte("\\documentclass{article}\n\\begin{document}Hello\\end{document}\n"), 0o644))
	must(t, os.WriteFile(filepath.Join(dir, "main.bib"), []byte("bibliography entries"), 0o644))
	return dir
}

func TestOptimizedColdRunAndUnchangedCache(t *testing.T) {
	dir := fastFixture(t)
	original, _ := os.ReadFile(filepath.Join(dir, "main.tex"))
	f := &fakeCompiler{t: t, checkDeadline: true}
	result, err := runWithExecutor(context.Background(), dir, "main.tex", "pdflatex", time.Minute, f.execute)
	must(t, err)
	if result.Failed || f.tex != 3 || f.biber != 1 || f.formats != 1 || f.legacy != 0 {
		t.Fatalf("cold result=%+v commands=%+v", result, f)
	}
	after, _ := os.ReadFile(filepath.Join(dir, "main.tex"))
	if !bytes.Equal(original, after) {
		t.Fatal("source copy was not restored")
	}
	result, err = runWithExecutor(context.Background(), dir, "main.tex", "pdflatex", time.Minute, f.execute)
	must(t, err)
	if result.Pipeline != "pdflatex-fast-cache" || f.tex != 3 {
		t.Fatalf("cache not reused: %+v", result)
	}
}

func TestPlainDocumentDoesNotRequireThreePasses(t *testing.T) {
	dir := fastFixture(t)
	f := &fakeCompiler{t: t, noBib: true}
	result, err := runWithExecutor(context.Background(), dir, "main.tex", "pdflatex", time.Minute, f.execute)
	must(t, err)
	if result.Failed || f.tex != 2 || f.biber != 0 {
		t.Fatalf("unexpected plain document flow: %+v %+v", result, f)
	}
}

func TestOptimizedCacheInvalidatesForSourceAssetAndRuntimeChanges(t *testing.T) {
	dir := fastFixture(t)
	f := &fakeCompiler{t: t}
	run := func() {
		t.Helper()
		result, err := runWithExecutor(context.Background(), dir, "main.tex", "pdflatex", time.Minute, f.execute)
		must(t, err)
		if result.Failed || result.Pipeline != "pdflatex-fast" {
			t.Fatalf("stale or failed result: %+v", result)
		}
	}
	run()
	must(t, os.WriteFile(filepath.Join(dir, "main.tex"), []byte("\\begin{document}Changed\\end{document}"), 0o644))
	run()
	must(t, os.WriteFile(filepath.Join(dir, "image.png"), []byte("new pixels"), 0o644))
	run()
	t.Setenv("COMPILE_TEX_CACHE_VERSION", "new-runtime")
	run()
	if f.formats != 4 {
		t.Fatalf("input changes did not invalidate formats: %d", f.formats)
	}
}

func TestFormatFailureRestoresInputAndFallsBackWithoutRetryingSameInputs(t *testing.T) {
	dir := fastFixture(t)
	f := &fakeCompiler{t: t, formatFail: true}
	for range 2 {
		result, err := runWithExecutor(context.Background(), dir, "main.tex", "pdflatex", time.Minute, f.execute)
		must(t, err)
		if result.Failed || result.Pipeline != "latexmk" {
			t.Fatalf("fallback failed: %+v", result)
		}
	}
	if f.formats != 1 || f.legacy != 2 {
		t.Fatalf("unsupported format retried: %+v", f)
	}
}

func TestOptimizedDoesNotAcceptUnstableAuxiliaryData(t *testing.T) {
	dir := fastFixture(t)
	f := &fakeCompiler{t: t, unstable: true}
	result, err := runWithExecutor(context.Background(), dir, "main.tex", "pdflatex", time.Minute, f.execute)
	must(t, err)
	if result.Pipeline != "latexmk" || f.tex != maxFastPasses || f.legacy != 1 {
		t.Fatalf("unstable output accepted: %+v %+v", result, f)
	}
}

func TestBibTeXAndCustomConfigurationUseLatexmk(t *testing.T) {
	t.Run("BibTeX", func(t *testing.T) {
		dir := fastFixture(t)
		f := &fakeCompiler{t: t, bibtex: true}
		result, err := runWithExecutor(context.Background(), dir, "main.tex", "pdflatex", time.Minute, f.execute)
		must(t, err)
		if result.Pipeline != "latexmk" || f.biber != 0 {
			t.Fatal("BibTeX was processed as Biber")
		}
	})
	t.Run("custom rules", func(t *testing.T) {
		dir := fastFixture(t)
		must(t, os.WriteFile(filepath.Join(dir, ".latexmkrc"), []byte("custom rules"), 0o644))
		f := &fakeCompiler{t: t}
		_, err := runWithExecutor(context.Background(), dir, "main.tex", "pdflatex", time.Minute, f.execute)
		must(t, err)
		if f.formats != 0 || f.legacy != 1 {
			t.Fatal("custom build rules were bypassed")
		}
	})
}

func TestOtherEnginesAndDisabledOptimizationUseLegacy(t *testing.T) {
	for _, engine := range []string{"xelatex", "lualatex", "pdflatex"} {
		t.Run(engine, func(t *testing.T) {
			dir := fastFixture(t)
			if engine == "pdflatex" {
				t.Setenv("COMPILE_FAST_PDFLATEX", "false")
			}
			f := &fakeCompiler{t: t}
			result, err := runWithExecutor(context.Background(), dir, "main.tex", engine, time.Minute, f.execute)
			must(t, err)
			if result.Pipeline != "latexmk" || f.formats != 0 {
				t.Fatalf("unexpected pipeline: %+v", result)
			}
		})
	}
}

func TestCancellationNeverStartsFallback(t *testing.T) {
	dir := fastFixture(t)
	ctx, cancel := context.WithCancel(context.Background())
	f := &fakeCompiler{t: t}
	execute := func(ctx context.Context, dir, name string, args ...string) error {
		if name == "pdftex" {
			cancel()
			return context.Canceled
		}
		return f.execute(ctx, dir, name, args...)
	}
	result, err := runWithExecutor(ctx, dir, "main.tex", "pdflatex", time.Minute, execute)
	must(t, err)
	if !result.Failed || f.legacy != 0 {
		t.Fatal("cancelled optimized job restarted in fallback")
	}
}

func TestEntryPointAndAssetsArePartOfFingerprint(t *testing.T) {
	dir := fastFixture(t)
	a, err := inputFingerprint(context.Background(), dir, "a/main.tex")
	must(t, err)
	b, err := inputFingerprint(context.Background(), dir, "b/main.tex")
	must(t, err)
	if a == b {
		t.Fatal("entry point missing from cache key")
	}
	must(t, os.MkdirAll(filepath.Join(dir, fastDir), 0o755))
	must(t, os.WriteFile(filepath.Join(dir, fastDir, "main.log"), []byte("changed output"), 0o644))
	c, err := inputFingerprint(context.Background(), dir, "a/main.tex")
	must(t, err)
	if a != c {
		t.Fatal("generated files changed source fingerprint")
	}
}

func TestBibliographyEditRerunsBiberWithUnchangedControlFile(t *testing.T) {
	dir := fastFixture(t)
	f := &fakeCompiler{t: t}
	_, err := runWithExecutor(context.Background(), dir, "main.tex", "pdflatex", time.Minute, f.execute)
	must(t, err)
	must(t, os.WriteFile(filepath.Join(dir, "main.bib"), []byte("changed author"), 0o644))
	result, err := runWithExecutor(context.Background(), dir, "main.tex", "pdflatex", time.Minute, f.execute)
	must(t, err)
	if result.Pipeline != "pdflatex-fast" || f.biber != 2 {
		t.Fatalf("edited bibliography was not rebuilt: %+v %+v", result, f)
	}
}

func TestCommentedToolsDoNotDisableOptimization(t *testing.T) {
	if extraTools.Match(withoutComments([]byte("% \\makeindex\n\\begin{document}"))) {
		t.Fatal("comment treated as a command")
	}
	if !extraTools.Match(withoutComments([]byte("\\usepackage{glossaries}"))) {
		t.Fatal("external tool not detected")
	}
}
