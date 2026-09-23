// Package jobs stores compile jobs in PostgreSQL.
package jobs

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"sort"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"kltn/compile-service/migrations"
)

type Status string

const (
	Queued    Status = "queued"
	Running   Status = "running"
	Succeeded Status = "succeeded"
	Failed    Status = "failed"
)

type Job struct {
	ID          string
	ProjectID   string
	RequestedBy string
	Status      Status
	Engine      string
	ErrorCode   string
	Log         string
	CreatedAt   time.Time
	UpdatedAt   time.Time
	StartedAt   *time.Time
	FinishedAt  *time.Time
}

var ErrNotFound = errors.New("compile job not found")

// An open job older than this is treated as lost (for example, its queue entry
// vanished) and no longer blocks new compiles of the project.
const abandonedAfter = 15 * time.Minute

const columns = `id::text, project_id::text, requested_by::text, status, COALESCE(engine, ''),
  COALESCE(error_code, ''), COALESCE(log, ''), created_at, updated_at, started_at, finished_at`

type Store struct {
	pool *pgxpool.Pool
}

func NewStore(pool *pgxpool.Pool) *Store {
	return &Store{pool: pool}
}

// CreateOrGetOpen inserts a queued job, or returns the project's open job with
// created=false so a repeated click does not queue a second build.
func (s *Store) CreateOrGetOpen(ctx context.Context, projectID, userID string) (Job, bool, error) {
	// The open job can finish between a conflicting insert and the lookup, so try twice.
	for attempt := 0; attempt < 2; attempt++ {
		job, err := scan(s.pool.QueryRow(ctx, `
			INSERT INTO compile_jobs (project_id, requested_by, status) VALUES ($1, $2, 'queued')
			ON CONFLICT (project_id) WHERE status IN ('queued', 'running') DO NOTHING
			RETURNING `+columns, projectID, userID))
		if err == nil {
			return job, true, nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return Job{}, false, err
		}
		job, err = scan(s.pool.QueryRow(ctx, `SELECT `+columns+` FROM compile_jobs
			WHERE project_id = $1 AND status IN ('queued', 'running')`, projectID))
		if err == nil {
			return job, false, nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return Job{}, false, err
		}
	}
	return Job{}, false, errors.New("could not create or find an open compile job")
}

// AbandonExpiredForProject ends a lost job before a new compile is accepted.
// The caller reports each returned result directly to project-service.
func (s *Store) AbandonExpiredForProject(ctx context.Context, projectID string) ([]Job, error) {
	rows, err := s.pool.Query(ctx, `
		UPDATE compile_jobs
		SET status = 'failed', error_code = 'COMPILE_ABANDONED', finished_at = now(), updated_at = now()
		WHERE project_id = $1 AND status IN ('queued', 'running')
		  AND COALESCE(started_at, created_at) < now() - make_interval(secs => $2)
		RETURNING `+columns, projectID, abandonedAfter.Seconds())
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var abandoned []Job
	for rows.Next() {
		job, err := scan(rows)
		if err != nil {
			return nil, err
		}
		abandoned = append(abandoned, job)
	}
	return abandoned, rows.Err()
}

// Get returns a job of the project, or ErrNotFound.
func (s *Store) Get(ctx context.Context, projectID, jobID string) (Job, error) {
	job, err := scan(s.pool.QueryRow(ctx, `SELECT `+columns+` FROM compile_jobs
		WHERE id = $1 AND project_id = $2`, jobID, projectID))
	if errors.Is(err, pgx.ErrNoRows) {
		return Job{}, ErrNotFound
	}
	return job, err
}

// Claim marks a job running for this worker. It also takes over a job whose
// previous worker died, recognized by a start older than staleAfter. claimed is
// false when the job is finished or another worker is still running it.
func (s *Store) Claim(ctx context.Context, jobID string, staleAfter time.Duration) (Job, bool, error) {
	job, err := scan(s.pool.QueryRow(ctx, `
		UPDATE compile_jobs SET status = 'running', started_at = now(), updated_at = now()
		WHERE id = $1 AND (status = 'queued'
		  OR (status = 'running' AND started_at < now() - make_interval(secs => $2)))
		RETURNING `+columns, jobID, staleAfter.Seconds()))
	if errors.Is(err, pgx.ErrNoRows) {
		return Job{}, false, nil
	}
	return job, err == nil, err
}

// Finish records the outcome of a running job and returns when it finished.
func (s *Store) Finish(ctx context.Context, jobID string, status Status, engine, errorCode, log string) (time.Time, error) {
	var finishedAt time.Time
	err := s.pool.QueryRow(ctx, `
		UPDATE compile_jobs
		SET status = $2, engine = NULLIF($3, ''), error_code = NULLIF($4, ''), log = NULLIF($5, ''),
		    finished_at = now(), updated_at = now()
		WHERE id = $1 AND status = 'running'
		RETURNING finished_at`, jobID, status, engine, errorCode, log).Scan(&finishedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return time.Time{}, ErrNotFound
	}
	return finishedAt, err
}

// MarkFailed ends a queued job that could not be handed to a worker.
func (s *Store) MarkFailed(ctx context.Context, jobID, errorCode string) error {
	_, err := s.pool.Exec(ctx, `
		UPDATE compile_jobs SET status = 'failed', error_code = $2, finished_at = now(), updated_at = now()
		WHERE id = $1 AND status = 'queued'`, jobID, errorCode)
	return err
}

// TerminalBefore returns old finished jobs for retention cleanup. A terminal
// job can never return to queued/running, so it is safe to remove after its PDF.
func (s *Store) TerminalBefore(ctx context.Context, before time.Time) ([]Job, error) {
	rows, err := s.pool.Query(ctx, `SELECT `+columns+` FROM compile_jobs
		WHERE status IN ('succeeded', 'failed', 'cancelled') AND finished_at < $1
		ORDER BY finished_at`, before)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var terminal []Job
	for rows.Next() {
		job, err := scan(rows)
		if err != nil {
			return nil, err
		}
		terminal = append(terminal, job)
	}
	return terminal, rows.Err()
}

// DeleteTerminal removes a job only if it is still terminal and expired.
func (s *Store) DeleteTerminal(ctx context.Context, jobID string, before time.Time) error {
	_, err := s.pool.Exec(ctx, `DELETE FROM compile_jobs
		WHERE id = $1 AND status IN ('succeeded', 'failed', 'cancelled') AND finished_at < $2`, jobID, before)
	return err
}

func scan(row pgx.Row) (Job, error) {
	var job Job
	err := row.Scan(&job.ID, &job.ProjectID, &job.RequestedBy, &job.Status, &job.Engine,
		&job.ErrorCode, &job.Log, &job.CreatedAt, &job.UpdatedAt, &job.StartedAt, &job.FinishedAt)
	return job, err
}

// Migrate applies embedded migrations in file-name order. An advisory lock keeps
// the API and workers from applying them at the same time.
func Migrate(ctx context.Context, pool *pgxpool.Pool) (err error) {
	conn, err := pool.Acquire(ctx)
	if err != nil {
		return err
	}
	defer conn.Release()

	const lockKey = 7402026
	if _, err := conn.Exec(ctx, `SELECT pg_advisory_lock($1)`, lockKey); err != nil {
		return err
	}
	defer func() {
		if _, unlockErr := conn.Exec(context.Background(), `SELECT pg_advisory_unlock($1)`, lockKey); unlockErr != nil {
			if err == nil {
				err = fmt.Errorf("releasing migration advisory lock: %w", unlockErr)
				return
			}
			log.Printf("releasing migration advisory lock after migration failure: %v", unlockErr)
		}
	}()

	if _, err := conn.Exec(ctx, `CREATE TABLE IF NOT EXISTS compile_migrations (
		version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`); err != nil {
		return err
	}

	names, err := fs.Glob(migrations.FS, "*.sql")
	if err != nil {
		return err
	}
	sort.Strings(names)
	for _, name := range names {
		var applied bool
		if err := conn.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM compile_migrations WHERE version = $1)`,
			name).Scan(&applied); err != nil {
			return err
		}
		if applied {
			continue
		}
		sql, err := migrations.FS.ReadFile(name)
		if err != nil {
			return err
		}
		if err := pgx.BeginFunc(ctx, conn, func(tx pgx.Tx) error {
			if _, err := tx.Exec(ctx, string(sql)); err != nil {
				return err
			}
			_, err := tx.Exec(ctx, `INSERT INTO compile_migrations (version) VALUES ($1)`, name)
			return err
		}); err != nil {
			return fmt.Errorf("migration %s: %w", name, err)
		}
	}
	return nil
}
