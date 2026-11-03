package latex

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"unicode/utf8"
)

func TestDetectEngine(t *testing.T) {
	cases := map[string]string{
		"\\documentclass{article}":                                  "pdflatex",
		"% !TEX program = xelatex\n\\documentclass{book}":           "xelatex",
		"%!TeX TS-program = LuaLaTeX\n\\documentclass{a}":           "lualatex",
		"% a comment\n\n% !TEX program=xelatex\n":                   "xelatex",
		"% !TEX program = context\n":                                "pdflatex",
		strings.Repeat("% line\n", 10) + "% !TEX program = xelatex": "pdflatex",
	}
	for content, want := range cases {
		if got := DetectEngine(content); got != want {
			t.Errorf("DetectEngine(%q) = %q, want %q", content, got, want)
		}
	}
}

func TestSafeJoinRefusesEscapes(t *testing.T) {
	dir := t.TempDir()
	for _, path := range []string{"main.tex", "chapters/intro.tex", "images/hình ảnh.png"} {
		if _, err := SafeJoin(dir, path); err != nil {
			t.Errorf("SafeJoin(%q) failed: %v", path, err)
		}
	}
	for _, path := range []string{"../escape.tex", "/etc/passwd", "a/../../b", "", BuildDir + "/main.aux"} {
		if _, err := SafeJoin(dir, path); !errors.Is(err, ErrUnsafePath) {
			t.Errorf("SafeJoin(%q) = %v, want ErrUnsafePath", path, err)
		}
	}
}

func TestResetSourcesKeepsBuildCache(t *testing.T) {
	dir := t.TempDir()
	must(t, PrepareDirs(dir, "chapters/intro.tex"))
	must(t, os.WriteFile(filepath.Join(dir, "chapters", "intro.tex"), []byte("old"), 0o644))
	must(t, os.WriteFile(filepath.Join(dir, BuildDir, "main.aux"), []byte("cache"), 0o644))

	must(t, ResetSources(dir))

	if _, err := os.Stat(filepath.Join(dir, "chapters")); !os.IsNotExist(err) {
		t.Errorf("deleted source directory still exists: %v", err)
	}
	if _, err := os.Stat(filepath.Join(dir, BuildDir, "main.aux")); err != nil {
		t.Errorf("build cache was removed: %v", err)
	}
}

func TestPrepareDirsMirrorsIncludesInBuildDir(t *testing.T) {
	dir := t.TempDir()
	must(t, PrepareDirs(dir, "chapters/part/intro.tex"))
	for _, path := range []string{"chapters/part", BuildDir + "/chapters/part"} {
		if info, err := os.Stat(filepath.Join(dir, filepath.FromSlash(path))); err != nil || !info.IsDir() {
			t.Errorf("%s was not created: %v", path, err)
		}
	}
}

func TestErrorSummary(t *testing.T) {
	log := strings.Join([]string{
		"This is pdfTeX, Version 3.141592653",
		"(./main.tex",
		"./main.tex:7: Undefined control sequence.",
		"l.7 \\foo",
		"",
		"! Emergency stop.",
		"<*> main.tex",
	}, "\n")
	want := "./main.tex:7: Undefined control sequence.\nl.7 \\foo\n! Emergency stop.\n<*> main.tex"
	if got := ErrorSummary(log, 4000); got != want {
		t.Errorf("ErrorSummary() =\n%s\nwant\n%s", got, want)
	}
	if got := ErrorSummary("no errors here", 4000); !strings.Contains(got, "no PDF") {
		t.Errorf("ErrorSummary without errors = %q", got)
	}
	if got := ErrorSummary(log, 10); len(got) != 10 {
		t.Errorf("ErrorSummary did not truncate: %q", got)
	}
}

func TestTail(t *testing.T) {
	if got := Tail("abcdef", 3); got != "def" {
		t.Errorf("Tail = %q", got)
	}
	if got := Tail("ab", 3); got != "ab" {
		t.Errorf("Tail = %q", got)
	}
}

func TestLogsAreSafeForDatabaseText(t *testing.T) {
	log := "./main.tex:7: " + string([]byte{0xf7, 0xec, 0x6e, 0x67}) + "\x00 lỗi tiếng Việt\n"
	for _, text := range []string{Tail(log, 64000), ErrorSummary(log, 4000)} {
		if !utf8.ValidString(text) || strings.ContainsRune(text, '\x00') {
			t.Errorf("log cannot be stored as PostgreSQL UTF-8 text: %q", text)
		}
		if !strings.Contains(text, "lỗi tiếng Việt") {
			t.Errorf("valid Unicode was lost: %q", text)
		}
	}
}

func TestLogTruncationPreservesCharacterBoundaries(t *testing.T) {
	log := "./main.tex:7: lỗi tiếng Việt 😀\n"
	for limit := 0; limit <= len(log)+1; limit++ {
		for _, text := range []string{Tail(log, limit), ErrorSummary(log, limit)} {
			if len(text) > limit || !utf8.ValidString(text) {
				t.Errorf("limit %d produced invalid or oversized log %q", limit, text)
			}
		}
	}
	if Tail(log, -1) != "" || ErrorSummary(log, -1) != "" {
		t.Error("negative log limits must return empty text")
	}
}

func TestSandboxEnvDropsCredentials(t *testing.T) {
	t.Setenv("DATABASE_URL", "postgres://secret")
	t.Setenv("S3_SECRET_KEY", "secret")
	env := strings.Join(sandboxEnv(), "\n")
	if strings.Contains(env, "secret") {
		t.Errorf("sandbox environment leaks credentials:\n%s", env)
	}
	for _, setting := range []string{"shell_escape=f", "openin_any=p", "openout_any=p"} {
		if !strings.Contains(env, setting) {
			t.Errorf("sandbox environment lacks %s", setting)
		}
	}
}

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}
