package main

import (
	"context"
	"errors"
	"testing"
	"time"

	"kltn/compile-service/internal/jobs"
)

type fakeCleanupStore struct {
	jobs    []jobs.Job
	deleted []string
	err     error
}

func (f *fakeCleanupStore) TerminalBefore(context.Context, time.Time) ([]jobs.Job, error) {
	return f.jobs, f.err
}

func (f *fakeCleanupStore) DeleteTerminal(_ context.Context, jobID string, _ time.Time) error {
	f.deleted = append(f.deleted, jobID)
	return nil
}

type fakePDFCleaner struct {
	deleted []string
	errFor  map[string]error
}

func (f *fakePDFCleaner) DeletePDF(_ context.Context, jobID string) error {
	f.deleted = append(f.deleted, jobID)
	return f.errFor[jobID]
}

func TestCleanupDeletesPDFBeforeTerminalJob(t *testing.T) {
	store := &fakeCleanupStore{jobs: []jobs.Job{{ID: "succeeded"}, {ID: "failed"}}}
	outputs := &fakePDFCleaner{}

	cleanupTerminalJobs(context.Background(), store, outputs, time.Now())

	if got, want := outputs.deleted, []string{"succeeded", "failed"}; !sameStrings(got, want) {
		t.Errorf("PDF deletions = %v, want %v", got, want)
	}
	if got, want := store.deleted, []string{"succeeded", "failed"}; !sameStrings(got, want) {
		t.Errorf("job deletions = %v, want %v", got, want)
	}
}

func TestCleanupKeepsJobWhenPDFDeletionFails(t *testing.T) {
	store := &fakeCleanupStore{jobs: []jobs.Job{{ID: "keep-me"}}}
	outputs := &fakePDFCleaner{errFor: map[string]error{"keep-me": errors.New("minio down")}}

	cleanupTerminalJobs(context.Background(), store, outputs, time.Now())

	if len(store.deleted) != 0 {
		t.Errorf("deleted database rows %v after PDF failure", store.deleted)
	}
}

func TestNextCleanupIsTheNextThreeAM(t *testing.T) {
	location := time.FixedZone("ICT", 7*60*60)
	before := time.Date(2026, 9, 23, 2, 59, 0, 0, location)
	if got := nextCleanup(before, location); !got.Equal(time.Date(2026, 9, 23, 3, 0, 0, 0, location)) {
		t.Errorf("next cleanup = %s", got)
	}
	after := time.Date(2026, 9, 23, 3, 0, 0, 0, location)
	if got := nextCleanup(after, location); !got.Equal(time.Date(2026, 9, 24, 3, 0, 0, 0, location)) {
		t.Errorf("next cleanup after 03:00 = %s", got)
	}
}

func sameStrings(got, want []string) bool {
	if len(got) != len(want) {
		return false
	}
	for i := range got {
		if got[i] != want[i] {
			return false
		}
	}
	return true
}
