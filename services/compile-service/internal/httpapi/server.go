// Package httpapi serves the public compile endpoints of contracts/openapi.yaml.
package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"regexp"
	"time"

	"kltn/compile-service/internal/jobs"
	"kltn/compile-service/internal/projects"
	"kltn/compile-service/internal/storage"
)

type JobStore interface {
	AbandonExpiredForProject(ctx context.Context, projectID string) ([]jobs.Job, error)
	CreateOrGetOpen(ctx context.Context, projectID, userID string) (jobs.Job, bool, error)
	Get(ctx context.Context, projectID, jobID string) (jobs.Job, error)
	MarkFailed(ctx context.Context, jobID, errorCode string) error
}

type Enqueuer interface {
	Enqueue(ctx context.Context, jobID string) error
}

type AccessChecker interface {
	Role(ctx context.Context, projectID, userID string) (string, error)
}

type ResultReporter interface {
	ReportResult(ctx context.Context, projectID string, result projects.Result) error
}

type PDFSource interface {
	OpenPDF(ctx context.Context, jobID string) (io.ReadCloser, int64, error)
}

type Server struct {
	Jobs     JobStore
	Queue    Enqueuer
	Access   AccessChecker
	Reporter ResultReporter
	Outputs  PDFSource
	Tokens   *TokenVerifier
	Healthy  func(ctx context.Context) error
}

var uuidPattern = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$`)

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", s.health)
	mux.HandleFunc("POST /api/projects/{projectId}/compilations", s.compile)
	mux.HandleFunc("GET /api/projects/{projectId}/compilations/{jobId}", s.getJob)
	mux.HandleFunc("GET /api/projects/{projectId}/compilations/{jobId}/pdf", s.getPDF)
	return mux
}

func (s *Server) health(w http.ResponseWriter, r *http.Request) {
	if err := s.Healthy(r.Context()); err != nil {
		writeError(w, http.StatusServiceUnavailable, "DEPENDENCY_UNAVAILABLE", "A backend dependency is unavailable")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func (s *Server) compile(w http.ResponseWriter, r *http.Request) {
	projectID, userID, ok := s.authorize(w, r, "owner", "editor")
	if !ok {
		return
	}
	abandoned, err := s.Jobs.AbandonExpiredForProject(r.Context(), projectID)
	if err != nil {
		internalError(w, "abandoning expired compile jobs", err)
		return
	}
	for _, abandonedJob := range abandoned {
		if s.Reporter == nil || abandonedJob.FinishedAt == nil {
			continue
		}
		if err := s.Reporter.ReportResult(r.Context(), projectID, projects.Result{
			JobID: abandonedJob.ID, Status: string(jobs.Failed), FinishedAt: *abandonedJob.FinishedAt,
			Error: "Compilation was abandoned because no worker completed it in time.",
		}); err != nil {
			log.Printf("reporting abandoned job %s: %v", abandonedJob.ID, err)
		}
	}

	job, created, err := s.Jobs.CreateOrGetOpen(r.Context(), projectID, userID)
	if err != nil {
		internalError(w, "creating compile job", err)
		return
	}
	if created {
		if err := s.Queue.Enqueue(r.Context(), job.ID); err != nil {
			log.Printf("enqueueing job %s: %v", job.ID, err)
			if markErr := s.Jobs.MarkFailed(r.Context(), job.ID, "QUEUE_UNAVAILABLE"); markErr != nil {
				log.Printf("marking job %s failed: %v", job.ID, markErr)
			}
			writeError(w, http.StatusServiceUnavailable, "DEPENDENCY_UNAVAILABLE", "The compile queue is unavailable")
			return
		}
	}
	writeJSON(w, http.StatusAccepted, map[string]string{"jobId": job.ID, "status": "Queued"})
}

type jobResponse struct {
	JobID     string    `json:"jobId"`
	ProjectID string    `json:"projectId"`
	Status    string    `json:"status"`
	PDFURL    string    `json:"pdfUrl,omitempty"`
	Log       string    `json:"log,omitempty"`
	ErrorCode string    `json:"errorCode,omitempty"`
	CreatedAt time.Time `json:"createdAt"`
	UpdatedAt time.Time `json:"updatedAt"`
}

func (s *Server) getJob(w http.ResponseWriter, r *http.Request) {
	job, ok := s.findJob(w, r)
	if !ok {
		return
	}
	response := jobResponse{
		JobID:     job.ID,
		ProjectID: job.ProjectID,
		Status:    string(job.Status),
		Log:       job.Log,
		ErrorCode: job.ErrorCode,
		CreatedAt: job.CreatedAt,
		UpdatedAt: job.UpdatedAt,
	}
	if job.Status == jobs.Succeeded {
		response.PDFURL = "/projects/" + job.ProjectID + "/compilations/" + job.ID + "/pdf"
	}
	writeJSON(w, http.StatusOK, response)
}

func (s *Server) getPDF(w http.ResponseWriter, r *http.Request) {
	job, ok := s.findJob(w, r)
	if !ok {
		return
	}
	if job.Status != jobs.Succeeded {
		jobNotFound(w)
		return
	}
	pdf, _, err := s.Outputs.OpenPDF(r.Context(), job.ID)
	if errors.Is(err, storage.ErrNotFound) {
		jobNotFound(w)
		return
	}
	if err != nil {
		internalError(w, "opening PDF", err)
		return
	}
	defer pdf.Close()

	w.Header().Set("Content-Type", "application/pdf")
	w.Header().Set("Content-Disposition", `inline; filename="output.pdf"`)
	w.Header().Set("Cache-Control", "private, max-age=3600")
	if _, err := io.Copy(w, pdf); err != nil {
		log.Printf("streaming PDF of job %s: %v", job.ID, err)
	}
}

// findJob authorizes any member and loads the job named in the path.
func (s *Server) findJob(w http.ResponseWriter, r *http.Request) (jobs.Job, bool) {
	projectID, _, ok := s.authorize(w, r, "owner", "editor", "viewer")
	if !ok {
		return jobs.Job{}, false
	}
	jobID := r.PathValue("jobId")
	if !uuidPattern.MatchString(jobID) {
		jobNotFound(w)
		return jobs.Job{}, false
	}
	job, err := s.Jobs.Get(r.Context(), projectID, jobID)
	if errors.Is(err, jobs.ErrNotFound) {
		jobNotFound(w)
		return jobs.Job{}, false
	}
	if err != nil {
		internalError(w, "loading compile job", err)
		return jobs.Job{}, false
	}
	return job, true
}

// authorize verifies the access token and requires one of roles in the project.
// An unknown project and a forbidden one both answer 403, like project-service.
func (s *Server) authorize(w http.ResponseWriter, r *http.Request, roles ...string) (string, string, bool) {
	userID, err := s.Tokens.UserID(r.Header.Get("Authorization"))
	if err != nil {
		writeError(w, http.StatusUnauthorized, "AUTH_ACCESS_TOKEN_INVALID", "Access token is missing or invalid")
		return "", "", false
	}
	projectID := r.PathValue("projectId")
	if !uuidPattern.MatchString(projectID) {
		forbidden(w)
		return "", "", false
	}

	role, err := s.Access.Role(r.Context(), projectID, userID)
	if errors.Is(err, projects.ErrNotMember) {
		forbidden(w)
		return "", "", false
	}
	if err != nil {
		log.Printf("checking project access: %v", err)
		writeError(w, http.StatusServiceUnavailable, "DEPENDENCY_UNAVAILABLE", "A backend service is unavailable")
		return "", "", false
	}
	for _, allowed := range roles {
		if role == allowed {
			return projectID, userID, true
		}
	}
	forbidden(w)
	return "", "", false
}

func forbidden(w http.ResponseWriter) {
	writeError(w, http.StatusForbidden, "PROJECT_FORBIDDEN", "You do not have access to this project")
}

func jobNotFound(w http.ResponseWriter) {
	writeError(w, http.StatusNotFound, "COMPILE_JOB_NOT_FOUND", "Compile job not found")
}

func internalError(w http.ResponseWriter, action string, err error) {
	log.Printf("%s: %v", action, err)
	writeError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "An unexpected error occurred")
}

func writeError(w http.ResponseWriter, status int, code, message string) {
	writeJSON(w, status, map[string]any{"success": false, "code": code, "message": message})
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(body); err != nil {
		log.Printf("writing response: %v", err)
	}
}
