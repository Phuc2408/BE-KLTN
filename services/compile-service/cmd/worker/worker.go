package main

import (
	"context"
	"errors"
	"log"
	"os"
	"path/filepath"
	"time"

	"kltn/compile-service/internal/jobs"
	"kltn/compile-service/internal/latex"
	"kltn/compile-service/internal/projects"
	"kltn/compile-service/internal/queue"
)

const (
	maxAssetBytes = 50 << 20
	maxPDFBytes   = 100 << 20
	// Log tail kept in the job, and error text sent to project-service.
	maxLogChars   = 64_000
	maxErrorChars = 4_000
	// Room beyond the LaTeX run for the calls around it.
	jobOverhead = 90 * time.Second
	// Gap between a worker giving up a job and the queue offering it to another.
	reclaimMargin = time.Minute
	// Storing the outcome and reporting it must not hang a worker slot.
	recordTimeout = 30 * time.Second
)

type jobStore interface {
	Claim(ctx context.Context, jobID string, staleAfter time.Duration) (jobs.Job, bool, error)
	Finish(ctx context.Context, jobID string, status jobs.Status, engine, errorCode, log string) (time.Time, error)
}

type jobQueue interface {
	Next(ctx context.Context, consumer string, block, reclaimAfter time.Duration) (*queue.Message, error)
	Ack(ctx context.Context, messageID string) error
}

type projectSource interface {
	Source(ctx context.Context, projectID string) (projects.Source, error)
	Download(ctx context.Context, url, path string, maxBytes int64) error
	ReportResult(ctx context.Context, projectID string, result projects.Result) error
}

type pdfSink interface {
	PutPDF(ctx context.Context, jobID, path string) error
}

type worker struct {
	jobs     jobStore
	queue    jobQueue
	projects projectSource
	outputs  pdfSink
	workDir  string
	timeout  time.Duration
	// compile runs LaTeX; tests replace it.
	compile func(ctx context.Context, dir, mainPath, engine string, timeout time.Duration) (latex.Result, error)
}

// outcome is what a finished job records and reports.
type outcome struct {
	status    jobs.Status
	engine    string
	errorCode string
	errorText string
	log       string
}

// budget is how long a worker may hold one job: the LaTeX run plus room for
// fetching sources, downloading assets, and uploading the PDF. The worker gives
// up when it expires, so it can never still be working when the queue hands the
// job to someone else.
func (w *worker) budget() time.Duration { return w.timeout + jobOverhead }

// reclaimAfter leaves a margin on top of the budget, so an entry this idle
// belongs to a worker that died rather than one that is slow.
func (w *worker) reclaimAfter() time.Duration { return w.budget() + reclaimMargin }

func (w *worker) loop(ctx context.Context, consumer string) {
	for ctx.Err() == nil {
		message, err := w.queue.Next(ctx, consumer, 5*time.Second, w.reclaimAfter())
		if err != nil {
			if ctx.Err() == nil {
				log.Printf("reading queue: %v", err)
				time.Sleep(2 * time.Second)
			}
			continue
		}
		if message != nil {
			w.handle(ctx, message, w.reclaimAfter())
		}
	}
}

// handle runs one job. The queue entry is acknowledged only once the result is
// stored, so a crash leaves it pending for another worker to reclaim.
func (w *worker) handle(ctx context.Context, message *queue.Message, staleAfter time.Duration) {
	job, claimed, err := w.jobs.Claim(ctx, message.JobID, staleAfter)
	if err != nil {
		log.Printf("claiming job %s: %v", message.JobID, err)
		return
	}
	if !claimed {
		// Finished already, or still running on a live worker.
		w.ack(ctx, message)
		return
	}

	jobCtx, cancel := context.WithTimeout(ctx, w.budget())
	defer cancel()
	result := w.run(jobCtx, job)

	if ctx.Err() != nil {
		// Shutting down: leave the entry pending for another worker.
		log.Printf("job %s interrupted by shutdown", job.ID)
		return
	}
	// Recording outlives the job's budget; without it a job that ran out of time
	// would stay "running" and be compiled again.
	recordCtx, cancelRecord := context.WithTimeout(context.WithoutCancel(ctx), recordTimeout)
	defer cancelRecord()

	finishedAt, err := w.jobs.Finish(recordCtx, job.ID, result.status, result.engine, result.errorCode, result.log)
	if errors.Is(err, jobs.ErrNotFound) {
		// Another worker already recorded this job; re-running it would not help.
		log.Printf("job %s was already recorded elsewhere", job.ID)
		w.ack(recordCtx, message)
		return
	}
	if err != nil {
		log.Printf("recording job %s: %v", job.ID, err)
		return
	}

	report := projects.Result{JobID: job.ID, Status: string(result.status), FinishedAt: finishedAt, Error: result.errorText}
	for attempt := 1; attempt <= 3; attempt++ {
		if err = w.projects.ReportResult(recordCtx, job.ProjectID, report); err == nil {
			break
		}
		time.Sleep(time.Duration(attempt) * time.Second)
	}
	if err != nil {
		// The job itself is recorded; the editor still sees it by polling.
		log.Printf("reporting job %s to project-service: %v", job.ID, err)
	}
	w.ack(recordCtx, message)
}

func (w *worker) run(ctx context.Context, job jobs.Job) outcome {
	source, err := w.projects.Source(ctx, job.ProjectID)
	switch {
	case errors.Is(err, projects.ErrNoMainEntry):
		return failed("INVALID_MAIN_ENTRY", "Choose a main .tex file before compiling.", "")
	case err != nil:
		log.Printf("job %s: loading project source: %v", job.ID, err)
		return failed("SOURCE_UNAVAILABLE", "The project files could not be loaded.", "")
	}

	dir := filepath.Join(w.workDir, job.ProjectID)
	mainContent, err := w.prepare(ctx, dir, source)
	if errors.Is(err, latex.ErrUnsafePath) || errors.Is(err, projects.ErrTooLarge) {
		return failed("INVALID_SOURCE", err.Error(), "")
	}
	if err != nil {
		log.Printf("job %s: preparing files: %v", job.ID, err)
		return failed("SOURCE_UNAVAILABLE", "The project files could not be prepared.", "")
	}

	engine := latex.DetectEngine(mainContent)
	compile := w.compile
	if compile == nil {
		compile = latex.Run
	}
	built, err := compile(ctx, dir, source.MainPath, engine, w.timeout)
	if err != nil {
		log.Printf("job %s: running latexmk: %v", job.ID, err)
		return failed("COMPILER_UNAVAILABLE", "The LaTeX compiler could not be started.", "")
	}
	logTail := latex.Tail(built.Log, maxLogChars)
	switch {
	case built.TimedOut:
		return outcome{status: jobs.Failed, engine: engine, errorCode: "COMPILE_TIMEOUT",
			errorText: "Compilation took longer than " + w.timeout.String() + ".", log: logTail}
	case built.Failed:
		return outcome{status: jobs.Failed, engine: engine, errorCode: "LATEX_ERROR",
			errorText: latex.ErrorSummary(built.Log, maxErrorChars), log: logTail}
	}

	if info, err := os.Stat(built.PDFPath); err == nil && info.Size() > maxPDFBytes {
		return outcome{status: jobs.Failed, engine: engine, errorCode: "OUTPUT_TOO_LARGE",
			errorText: "The PDF exceeds the 100 MB limit.", log: logTail}
	}
	if err := w.outputs.PutPDF(ctx, job.ID, built.PDFPath); err != nil {
		log.Printf("job %s: storing PDF: %v", job.ID, err)
		return outcome{status: jobs.Failed, engine: engine, errorCode: "STORAGE_UNAVAILABLE",
			errorText: "The PDF could not be stored.", log: logTail}
	}
	return outcome{status: jobs.Succeeded, engine: engine, log: logTail}
}

// prepare writes the project's files into dir, keeping the build cache, and
// returns the main file's content.
func (w *worker) prepare(ctx context.Context, dir string, source projects.Source) (string, error) {
	if err := latex.ResetSources(dir); err != nil {
		return "", err
	}
	mainContent := ""
	for _, file := range source.Files {
		path, err := latex.SafeJoin(dir, file.Path)
		if err != nil {
			return "", err
		}
		if err := latex.PrepareDirs(dir, file.Path); err != nil {
			return "", err
		}
		if err := os.WriteFile(path, []byte(file.Content), 0o644); err != nil {
			return "", err
		}
		if file.Path == source.MainPath {
			mainContent = file.Content
		}
	}
	for _, asset := range source.Assets {
		path, err := latex.SafeJoin(dir, asset.Path)
		if err != nil {
			return "", err
		}
		if err := latex.PrepareDirs(dir, asset.Path); err != nil {
			return "", err
		}
		if err := w.projects.Download(ctx, asset.DownloadURL, path, maxAssetBytes); err != nil {
			return "", err
		}
	}
	if _, err := latex.SafeJoin(dir, source.MainPath); err != nil {
		return "", err
	}
	return mainContent, nil
}

func (w *worker) ack(ctx context.Context, message *queue.Message) {
	if err := w.queue.Ack(ctx, message.ID); err != nil {
		log.Printf("acknowledging %s: %v", message.ID, err)
	}
}

func failed(code, text, logTail string) outcome {
	return outcome{status: jobs.Failed, errorCode: code, errorText: text, log: logTail}
}
