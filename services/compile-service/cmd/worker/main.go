// Command worker takes compile jobs from the queue and runs LaTeX on them.
package main

import (
	"context"
	"fmt"
	"log"
	"os"
	"os/signal"
	"runtime"
	"sync"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"kltn/compile-service/internal/config"
	"kltn/compile-service/internal/jobs"
	"kltn/compile-service/internal/latex"
	"kltn/compile-service/internal/projects"
	"kltn/compile-service/internal/queue"
	"kltn/compile-service/internal/storage"
)

func main() {
	if len(os.Args) > 1 && os.Args[1] == "-healthcheck" {
		os.Exit(healthcheck())
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	pool, err := pgxpool.New(ctx, config.Required("DATABASE_URL"))
	if err != nil {
		log.Fatalf("database: %v", err)
	}
	defer pool.Close()
	if err := jobs.Migrate(ctx, pool); err != nil {
		log.Fatalf("migrations: %v", err)
	}

	jobQueue, err := queue.New(config.Required("REDIS_URL"))
	if err != nil {
		log.Fatalf("redis: %v", err)
	}
	defer jobQueue.Close()
	if err := jobQueue.EnsureGroup(ctx); err != nil {
		log.Fatalf("redis consumer group: %v", err)
	}

	outputs, err := storage.New(config.Required("S3_ENDPOINT"), config.Required("S3_ACCESS_KEY"),
		config.Required("S3_SECRET_KEY"), config.Required("OUTPUTS_BUCKET"))
	if err != nil {
		log.Fatalf("storage: %v", err)
	}

	if err := latex.Warmup(ctx); err != nil {
		log.Printf("compiler warmup unavailable; jobs retain latexmk fallback: %v", err)
	}
	jobStore := jobs.NewStore(pool)
	w := &worker{
		jobs:     jobStore,
		queue:    jobQueue,
		projects: projects.NewClient(config.Required("PROJECT_SERVICE_URL"), config.Required("INTERNAL_API_TOKEN")),
		outputs:  outputs,
		workDir:  config.Required("WORK_DIR"),
		timeout:  time.Duration(config.Int("COMPILE_TIMEOUT_SECONDS", 120)) * time.Second,
	}

	// A compile is CPU-bound in the TeX process, so run at most one per core.
	concurrency := config.Int("WORKER_CONCURRENCY", runtime.NumCPU())
	retentionDays := config.Int("COMPILE_RETENTION_DAYS", 30)
	cleanupTimezone := os.Getenv("CLEANUP_TIMEZONE")
	if cleanupTimezone == "" {
		cleanupTimezone = "Asia/Bangkok"
	}
	cleanupLocation, err := time.LoadLocation(cleanupTimezone)
	if err != nil {
		log.Fatalf("CLEANUP_TIMEZONE: %v", err)
	}
	go runCleanupDaily(ctx, jobStore, outputs, retentionDays, cleanupLocation)

	hostname, _ := os.Hostname()
	var wg sync.WaitGroup
	for i := range concurrency {
		wg.Add(1)
		go func() {
			defer wg.Done()
			w.loop(ctx, fmt.Sprintf("%s-%d", hostname, i))
		}()
	}
	log.Printf("compile worker running %d slots; retention %d days at %02d:00 %s",
		concurrency, retentionDays, cleanupHour, cleanupLocation)
	wg.Wait()
}

// healthcheck exits 0 when the database and Redis answer.
func healthcheck() int {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	pool, err := pgxpool.New(ctx, os.Getenv("DATABASE_URL"))
	if err != nil || pool.Ping(ctx) != nil {
		return 1
	}
	defer pool.Close()
	jobQueue, err := queue.New(os.Getenv("REDIS_URL"))
	if err != nil || jobQueue.Ping(ctx) != nil {
		return 1
	}
	return 0
}
