-- Job history for compiles. PostgreSQL is the source of truth for job state;
-- Redis only delivers job ids to workers.
CREATE TABLE compile_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL,
  requested_by uuid NOT NULL,
  status varchar(16) NOT NULL
    CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'cancelled')),
  engine varchar(16) NULL,
  error_code varchar(64) NULL,
  -- Tail of the LaTeX log, shown to the user when a build fails.
  log text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz NULL,
  finished_at timestamptz NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- A project has at most one queued or running job; compiling again returns it.
CREATE UNIQUE INDEX uq_compile_jobs_open ON compile_jobs (project_id)
  WHERE status IN ('queued', 'running');

CREATE INDEX idx_compile_jobs_project_created ON compile_jobs (project_id, created_at DESC);
