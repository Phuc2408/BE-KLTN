package main

import (
	"context"
	"log"
	"time"

	"kltn/compile-service/internal/jobs"
)

const cleanupHour = 3

type cleanupStore interface {
	TerminalBefore(ctx context.Context, before time.Time) ([]jobs.Job, error)
	DeleteTerminal(ctx context.Context, jobID string, before time.Time) error
}

type pdfCleaner interface {
	DeletePDF(ctx context.Context, jobID string) error
}

// runCleanupDaily removes old terminal jobs at 03:00 in location. It exits with
// the worker context, so no separate process or scheduler is required.
func runCleanupDaily(ctx context.Context, store cleanupStore, outputs pdfCleaner, retentionDays int, location *time.Location) {
	for {
		next := nextCleanup(time.Now(), location)
		timer := time.NewTimer(time.Until(next))
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
			cleanupCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Minute)
			cleanupTerminalJobs(cleanupCtx, store, outputs, time.Now().AddDate(0, 0, -retentionDays))
			cancel()
		}
	}
}

func nextCleanup(now time.Time, location *time.Location) time.Time {
	local := now.In(location)
	next := time.Date(local.Year(), local.Month(), local.Day(), cleanupHour, 0, 0, 0, location)
	if !next.After(local) {
		next = next.AddDate(0, 0, 1)
	}
	return next
}

func cleanupTerminalJobs(ctx context.Context, store cleanupStore, outputs pdfCleaner, before time.Time) {
	terminal, err := store.TerminalBefore(ctx, before)
	if err != nil {
		log.Printf("listing expired compile jobs: %v", err)
		return
	}

	for _, job := range terminal {
		// Delete object first. On any storage failure keep the database row so the
		// next daily run retries it instead of leaving an untracked PDF behind.
		if err := outputs.DeletePDF(ctx, job.ID); err != nil {
			log.Printf("deleting PDF for expired job %s: %v", job.ID, err)
			continue
		}
		if err := store.DeleteTerminal(ctx, job.ID, before); err != nil {
			log.Printf("deleting expired compile job %s: %v", job.ID, err)
		}
	}
	if len(terminal) > 0 {
		log.Printf("compile retention processed %d terminal jobs", len(terminal))
	}
}
