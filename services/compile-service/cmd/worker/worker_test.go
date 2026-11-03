package main

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"kltn/compile-service/internal/jobs"
	"kltn/compile-service/internal/latex"
	"kltn/compile-service/internal/projects"
	"kltn/compile-service/internal/queue"
)

const projectID = "a1b2c3d4-1111-4111-8111-111111111111"

type fakeStore struct {
	claimed   bool
	finished  *outcome
	finishErr error
}

func (f *fakeStore) Claim(_ context.Context, jobID string, _ time.Duration) (jobs.Job, bool, error) {
	return jobs.Job{ID: jobID, ProjectID: projectID, Status: jobs.Running}, f.claimed, nil
}

func (f *fakeStore) Finish(_ context.Context, _ string, status jobs.Status, engine, errorCode, log string) (time.Time, error) {
	if f.finishErr != nil {
		return time.Time{}, f.finishErr
	}
	f.finished = &outcome{status: status, engine: engine, errorCode: errorCode, log: log}
	return time.Unix(1_800_000_000, 0), nil
}

type fakeQueue struct{ acked []string }

func (f *fakeQueue) Next(context.Context, string, time.Duration, time.Duration) (*queue.Message, error) {
	return nil, nil
}

func (f *fakeQueue) Ack(_ context.Context, id string) error {
	f.acked = append(f.acked, id)
	return nil
}

type fakeProjects struct {
	source    projects.Source
	sourceErr error
	reports   []projects.Result
}

func (f *fakeProjects) Source(context.Context, string) (projects.Source, error) {
	return f.source, f.sourceErr
}

func (f *fakeProjects) Download(_ context.Context, _ string, path string, _ int64) error {
	return os.WriteFile(path, []byte("png"), 0o644)
}

func (f *fakeProjects) ReportResult(_ context.Context, _ string, result projects.Result) error {
	f.reports = append(f.reports, result)
	return nil
}

type fakeOutputs struct{ stored []string }

func (f *fakeOutputs) PutPDF(_ context.Context, jobID, _ string) error {
	f.stored = append(f.stored, jobID)
	return nil
}

func setup(t *testing.T, source projects.Source, build func(dir string) latex.Result) (*worker, *fakeStore, *fakeQueue, *fakeProjects, *fakeOutputs) {
	store := &fakeStore{claimed: true}
	q := &fakeQueue{}
	p := &fakeProjects{source: source}
	o := &fakeOutputs{}
	w := &worker{
		jobs: store, queue: q, projects: p, outputs: o,
		workDir: t.TempDir(), timeout: time.Minute,
		compile: func(_ context.Context, dir, _, _ string, _ time.Duration) (latex.Result, error) {
			return build(dir), nil
		},
	}
	return w, store, q, p, o
}

var thesis = projects.Source{
	ProjectID: projectID,
	MainPath:  "main.tex",
	Files: []projects.File{
		{Path: "main.tex", Content: "% !TEX program = xelatex\n\\documentclass{article}"},
		{Path: "chapters/intro.tex", Content: "Intro"},
	},
	Assets: []projects.Asset{{Path: "images/figure.png", DownloadURL: "http://minio/x"}},
}

func TestSucceededJobStoresPDFReportsAndAcks(t *testing.T) {
	var workDir string
	w, store, q, p, o := setup(t, thesis, func(dir string) latex.Result {
		workDir = dir
		pdf := filepath.Join(dir, latex.BuildDir, "main.pdf")
		os.WriteFile(pdf, []byte("%PDF"), 0o644) //nolint:errcheck
		return latex.Result{PDFPath: pdf, Log: "Output written"}
	})

	w.handle(context.Background(), &queue.Message{ID: "1-0", JobID: "job-1"}, time.Minute)

	if store.finished == nil || store.finished.status != jobs.Succeeded || store.finished.engine != "xelatex" {
		t.Fatalf("finished = %+v, want succeeded with xelatex", store.finished)
	}
	if len(o.stored) != 1 || len(q.acked) != 1 {
		t.Errorf("stored %v acked %v", o.stored, q.acked)
	}
	if len(p.reports) != 1 || p.reports[0].Status != "succeeded" || p.reports[0].JobID != "job-1" {
		t.Errorf("reports = %+v", p.reports)
	}
	for _, path := range []string{"chapters/intro.tex", "images/figure.png", latex.BuildDir + "/chapters"} {
		if _, err := os.Stat(filepath.Join(workDir, filepath.FromSlash(path))); err != nil {
			t.Errorf("%s was not prepared: %v", path, err)
		}
	}
}

func TestLatexErrorIsReportedWithTheErrorLines(t *testing.T) {
	w, store, q, p, o := setup(t, thesis, func(string) latex.Result {
		return latex.Result{Failed: true, Log: "./main.tex:3: Undefined control sequence.\nl.3 \\foo"}
	})

	w.handle(context.Background(), &queue.Message{ID: "1-0", JobID: "job-1"}, time.Minute)

	if store.finished.status != jobs.Failed || store.finished.errorCode != "LATEX_ERROR" {
		t.Errorf("finished = %+v", store.finished)
	}
	if p.reports[0].Error != "./main.tex:3: Undefined control sequence.\nl.3 \\foo" {
		t.Errorf("reported error %q", p.reports[0].Error)
	}
	if len(o.stored) != 0 || len(q.acked) != 1 {
		t.Errorf("stored %v acked %v", o.stored, q.acked)
	}
}

func TestLegacyLogBytesDoNotLeaveFinishedJobsRunning(t *testing.T) {
	for name, failed := range map[string]bool{"succeeded": false, "failed": true} {
		t.Run(name, func(t *testing.T) {
			w, store, q, p, _ := setup(t, thesis, func(dir string) latex.Result {
				pdf := filepath.Join(dir, latex.BuildDir, "main.pdf")
				mustWrite := os.WriteFile(pdf, []byte("%PDF"), 0o644)
				if mustWrite != nil {
					t.Fatal(mustWrite)
				}
				return latex.Result{PDFPath: pdf, Failed: failed,
					Log: "./main.tex:7: " + string([]byte{0xf7, 0xec}) + "\x00 lỗi tiếng Việt"}
			})
			w.handle(context.Background(), &queue.Message{ID: "1-0", JobID: "job-1"}, time.Minute)
			if store.finished == nil || !utf8.ValidString(store.finished.log) || strings.ContainsRune(store.finished.log, '\x00') {
				t.Fatalf("unsafe or missing recorded result: %+v", store.finished)
			}
			if len(p.reports) != 1 || !utf8.ValidString(p.reports[0].Error) || strings.ContainsRune(p.reports[0].Error, '\x00') || len(q.acked) != 1 {
				t.Fatalf("job did not reach report/ack: reports=%+v acked=%v", p.reports, q.acked)
			}
		})
	}
}

func TestTimeoutAndMissingMainEntryFail(t *testing.T) {
	w, store, _, _, _ := setup(t, thesis, func(string) latex.Result { return latex.Result{TimedOut: true, Failed: true} })
	w.handle(context.Background(), &queue.Message{ID: "1-0", JobID: "job-1"}, time.Minute)
	if store.finished.errorCode != "COMPILE_TIMEOUT" {
		t.Errorf("timeout recorded as %q", store.finished.errorCode)
	}

	w, store, _, p, _ := setup(t, thesis, func(string) latex.Result {
		t.Fatal("compiled a project without a main entry")
		return latex.Result{}
	})
	p.sourceErr = projects.ErrNoMainEntry
	w.handle(context.Background(), &queue.Message{ID: "2-0", JobID: "job-2"}, time.Minute)
	if store.finished.errorCode != "INVALID_MAIN_ENTRY" {
		t.Errorf("missing main entry recorded as %q", store.finished.errorCode)
	}
}

func TestUnsafePathsNeverReachTheCompiler(t *testing.T) {
	evil := thesis
	evil.Files = []projects.File{{Path: "../../etc/cron.d/x", Content: "boom"}}
	w, store, _, _, _ := setup(t, evil, func(string) latex.Result {
		t.Fatal("compiled a project with an unsafe path")
		return latex.Result{}
	})
	w.handle(context.Background(), &queue.Message{ID: "1-0", JobID: "job-1"}, time.Minute)
	if store.finished.errorCode != "INVALID_SOURCE" {
		t.Errorf("unsafe path recorded as %q", store.finished.errorCode)
	}
}

func TestUnclaimedJobIsAcknowledgedWithoutRunning(t *testing.T) {
	w, store, q, _, _ := setup(t, thesis, func(string) latex.Result {
		t.Fatal("ran a job it did not claim")
		return latex.Result{}
	})
	store.claimed = false
	w.handle(context.Background(), &queue.Message{ID: "1-0", JobID: "job-1"}, time.Minute)
	if store.finished != nil || len(q.acked) != 1 {
		t.Errorf("finished %+v acked %v", store.finished, q.acked)
	}
}

// A worker must give up a job before the queue offers it to another worker, or
// both would compile into the same build directory.
func TestAJobIsGivenUpBeforeItCanBeReclaimed(t *testing.T) {
	w, _, _, _, _ := setup(t, thesis, func(string) latex.Result { return latex.Result{} })
	if w.budget() <= w.timeout || w.reclaimAfter() <= w.budget() {
		t.Fatalf("timeout %s, budget %s, reclaim %s: want timeout < budget < reclaim",
			w.timeout, w.budget(), w.reclaimAfter())
	}

	var deadline time.Time
	w.compile = func(ctx context.Context, _, _, _ string, _ time.Duration) (latex.Result, error) {
		deadline, _ = ctx.Deadline()
		return latex.Result{}, nil
	}
	w.handle(context.Background(), &queue.Message{ID: "1-0", JobID: "job-1"}, time.Minute)

	if deadline.IsZero() {
		t.Fatal("the compile ran without a deadline")
	}
	if left := time.Until(deadline); left > w.budget() || left < w.budget()-time.Minute {
		t.Errorf("compile deadline in %s, want about the %s budget", left, w.budget())
	}
}

// Happens when a slow worker is overtaken: re-running would waste a compile.
func TestAJobRecordedElsewhereIsAcknowledgedNotRetried(t *testing.T) {
	w, store, q, p, _ := setup(t, thesis, func(string) latex.Result { return latex.Result{} })
	store.finishErr = jobs.ErrNotFound

	w.handle(context.Background(), &queue.Message{ID: "1-0", JobID: "job-1"}, time.Minute)

	if len(q.acked) != 1 || len(p.reports) != 0 {
		t.Errorf("acked %v reports %v; want the entry acknowledged and no report", q.acked, p.reports)
	}
}

// A database hiccup must leave the entry pending so another worker retries it.
func TestARecordingFailureLeavesTheEntryPending(t *testing.T) {
	w, store, q, _, _ := setup(t, thesis, func(string) latex.Result { return latex.Result{} })
	store.finishErr = errors.New("connection reset")

	w.handle(context.Background(), &queue.Message{ID: "1-0", JobID: "job-1"}, time.Minute)

	if len(q.acked) != 0 {
		t.Errorf("acked %v, want the entry left pending", q.acked)
	}
}

func TestShutdownLeavesTheJobForAnotherWorker(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	w, store, q, _, _ := setup(t, thesis, func(string) latex.Result {
		cancel() // the service is asked to stop mid-compile
		return latex.Result{}
	})

	w.handle(ctx, &queue.Message{ID: "1-0", JobID: "job-1"}, time.Minute)

	if store.finished != nil || len(q.acked) != 0 {
		t.Errorf("finished %+v acked %v; want neither recorded nor acknowledged", store.finished, q.acked)
	}
}

func TestSourceErrorsAreNotLeaked(t *testing.T) {
	w, store, _, p, _ := setup(t, thesis, func(string) latex.Result { return latex.Result{} })
	p.sourceErr = errors.New("dial tcp 10.0.0.5:3002: connection refused")
	w.handle(context.Background(), &queue.Message{ID: "1-0", JobID: "job-1"}, time.Minute)
	if store.finished.errorCode != "SOURCE_UNAVAILABLE" || p.reports[0].Error != "The project files could not be loaded." {
		t.Errorf("finished %+v report %+v", store.finished, p.reports[0])
	}
}
