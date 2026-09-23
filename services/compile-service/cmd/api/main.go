// Command api serves the public compile endpoints: it authorizes requests,
// records jobs, and queues them for workers.
package main

import (
	"context"
	"errors"
	"flag"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"kltn/compile-service/internal/config"
	"kltn/compile-service/internal/httpapi"
	"kltn/compile-service/internal/jobs"
	"kltn/compile-service/internal/projects"
	"kltn/compile-service/internal/queue"
	"kltn/compile-service/internal/storage"
)

func main() {
	healthcheck := flag.Bool("healthcheck", false, "probe the running API and exit")
	flag.Parse()
	port := os.Getenv("PORT")
	if port == "" {
		port = "3003"
	}
	if *healthcheck {
		os.Exit(probe("http://127.0.0.1:" + port + "/health"))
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

	outputs, err := storage.New(config.Required("S3_ENDPOINT"), config.Required("S3_ACCESS_KEY"),
		config.Required("S3_SECRET_KEY"), config.Required("OUTPUTS_BUCKET"))
	if err != nil {
		log.Fatalf("storage: %v", err)
	}

	projectClient := projects.NewClient(config.Required("PROJECT_SERVICE_URL"), config.Required("INTERNAL_API_TOKEN"))
	server := &httpapi.Server{
		Jobs:     jobs.NewStore(pool),
		Queue:    jobQueue,
		Access:   projectClient,
		Reporter: projectClient,
		Outputs:  outputs,
		Tokens: httpapi.NewTokenVerifier(config.Required("JWT_ACCESS_SECRET"),
			config.Required("JWT_ISSUER"), config.Required("JWT_AUDIENCE")),
		Healthy: func(ctx context.Context) error {
			if err := pool.Ping(ctx); err != nil {
				return err
			}
			return jobQueue.Ping(ctx)
		},
	}

	httpServer := &http.Server{
		Addr:              ":" + port,
		Handler:           server.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}
	go func() {
		<-ctx.Done()
		shutdown, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		httpServer.Shutdown(shutdown) //nolint:errcheck
	}()

	log.Printf("compile API listening on :%s", port)
	if err := httpServer.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Fatal(err)
	}
}

// probe exits 0 when the health endpoint answers 200; containers have no curl.
func probe(url string) int {
	client := http.Client{Timeout: 3 * time.Second}
	response, err := client.Get(url)
	if err != nil {
		return 1
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return 1
	}
	return 0
}
