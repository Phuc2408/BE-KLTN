package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"

	"kltn/compile-service/internal/jobs"
	"kltn/compile-service/internal/projects"
	"kltn/compile-service/internal/storage"
)

const (
	secret    = "a-test-secret-that-is-longer-than-thirty-two-characters"
	projectID = "a1b2c3d4-1111-4111-8111-111111111111"
	userID    = "e5f6a7b8-2222-4222-8222-222222222222"
	jobID     = "c3d4e5f6-3333-4333-8333-333333333333"
)

type fakeJobs struct {
	job       jobs.Job
	created   bool
	getErr    error
	failedID  string
	abandoned []jobs.Job
}

func (f *fakeJobs) AbandonExpiredForProject(context.Context, string) ([]jobs.Job, error) {
	return f.abandoned, nil
}

func (f *fakeJobs) CreateOrGetOpen(context.Context, string, string) (jobs.Job, bool, error) {
	return f.job, f.created, nil
}

func (f *fakeJobs) Get(_ context.Context, project, id string) (jobs.Job, error) {
	if f.getErr != nil {
		return jobs.Job{}, f.getErr
	}
	if project != f.job.ProjectID || id != f.job.ID {
		return jobs.Job{}, jobs.ErrNotFound
	}
	return f.job, nil
}

func (f *fakeJobs) MarkFailed(_ context.Context, id, _ string) error {
	f.failedID = id
	return nil
}

type fakeQueue struct {
	enqueued []string
	err      error
}

func (f *fakeQueue) Enqueue(_ context.Context, id string) error {
	f.enqueued = append(f.enqueued, id)
	return f.err
}

type fakeAccess struct{ role string }

func (f fakeAccess) Role(context.Context, string, string) (string, error) {
	if f.role == "" {
		return "", projects.ErrNotMember
	}
	return f.role, nil
}

type fakeReporter struct{ reports []projects.Result }

func (f *fakeReporter) ReportResult(_ context.Context, _ string, result projects.Result) error {
	f.reports = append(f.reports, result)
	return nil
}

type fakeOutputs struct{ pdf string }

func (f fakeOutputs) OpenPDF(context.Context, string) (io.ReadCloser, int64, error) {
	if f.pdf == "" {
		return nil, 0, storage.ErrNotFound
	}
	return io.NopCloser(strings.NewReader(f.pdf)), int64(len(f.pdf)), nil
}

func setup(role string) (*Server, *fakeJobs, *fakeQueue) {
	store := &fakeJobs{
		job:     jobs.Job{ID: jobID, ProjectID: projectID, Status: jobs.Queued, CreatedAt: time.Now(), UpdatedAt: time.Now()},
		created: true,
	}
	q := &fakeQueue{}
	return &Server{
		Jobs:    store,
		Queue:   q,
		Access:  fakeAccess{role: role},
		Outputs: fakeOutputs{pdf: "%PDF-1.7"},
		Tokens:  NewTokenVerifier(secret, "kltn-identity-service", "kltn-api"),
		Healthy: func(context.Context) error { return nil },
	}, store, q
}

func token(t *testing.T, claims jwt.MapClaims) string {
	t.Helper()
	base := jwt.MapClaims{
		"sub": userID, "typ": "access", "iss": "kltn-identity-service", "aud": "kltn-api",
		"exp": time.Now().Add(time.Hour).Unix(),
	}
	for key, value := range claims {
		base[key] = value
	}
	signed, err := jwt.NewWithClaims(jwt.SigningMethodHS256, base).SignedString([]byte(secret))
	if err != nil {
		t.Fatal(err)
	}
	return signed
}

func send(t *testing.T, server *Server, method, path, bearer string) *httptest.ResponseRecorder {
	t.Helper()
	request := httptest.NewRequest(method, path, nil)
	if bearer != "" {
		request.Header.Set("Authorization", "Bearer "+bearer)
	}
	recorder := httptest.NewRecorder()
	server.Handler().ServeHTTP(recorder, request)
	return recorder
}

func code(t *testing.T, recorder *httptest.ResponseRecorder) string {
	t.Helper()
	var body struct{ Code string }
	json.Unmarshal(recorder.Body.Bytes(), &body) //nolint:errcheck
	return body.Code
}

func TestCompileRejectsBadTokens(t *testing.T) {
	server, _, q := setup("owner")
	path := "/api/projects/" + projectID + "/compilations"
	for name, bearer := range map[string]string{
		"missing":        "",
		"expired":        token(t, jwt.MapClaims{"exp": time.Now().Add(-time.Minute).Unix()}),
		"wrong type":     token(t, jwt.MapClaims{"typ": "refresh"}),
		"wrong audience": token(t, jwt.MapClaims{"aud": "other"}),
		"garbage":        "not-a-jwt",
	} {
		if got := send(t, server, http.MethodPost, path, bearer); got.Code != http.StatusUnauthorized {
			t.Errorf("%s token: status %d, want 401", name, got.Code)
		}
	}
	if len(q.enqueued) != 0 {
		t.Errorf("queued %v for rejected requests", q.enqueued)
	}
}

func TestCompileQueuesForEditorsOnly(t *testing.T) {
	path := "/api/projects/" + projectID + "/compilations"

	for _, role := range []string{"viewer", ""} {
		server, _, q := setup(role)
		got := send(t, server, http.MethodPost, path, token(t, nil))
		if got.Code != http.StatusForbidden || code(t, got) != "PROJECT_FORBIDDEN" {
			t.Errorf("role %q: status %d code %s, want 403 PROJECT_FORBIDDEN", role, got.Code, code(t, got))
		}
		if len(q.enqueued) != 0 {
			t.Errorf("role %q queued a job", role)
		}
	}

	server, _, q := setup("editor")
	got := send(t, server, http.MethodPost, path, token(t, nil))
	if got.Code != http.StatusAccepted || !strings.Contains(got.Body.String(), `"jobId":"`+jobID+`"`) {
		t.Fatalf("editor: status %d body %s", got.Code, got.Body.String())
	}
	if len(q.enqueued) != 1 || q.enqueued[0] != jobID {
		t.Errorf("enqueued %v, want [%s]", q.enqueued, jobID)
	}
}

func TestCompileReturnsOpenJobWithoutQueueingAgain(t *testing.T) {
	server, store, q := setup("owner")
	store.created = false
	got := send(t, server, http.MethodPost, "/api/projects/"+projectID+"/compilations", token(t, nil))
	if got.Code != http.StatusAccepted || len(q.enqueued) != 0 {
		t.Errorf("status %d, enqueued %v; want 202 without queueing", got.Code, q.enqueued)
	}
}

func TestCompileReportsAnAbandonedJobBeforeQueueingTheNextOne(t *testing.T) {
	server, store, _ := setup("owner")
	finishedAt := time.Now()
	store.abandoned = []jobs.Job{{ID: "old-job", ProjectID: projectID, Status: jobs.Failed, FinishedAt: &finishedAt}}
	reporter := &fakeReporter{}
	server.Reporter = reporter

	got := send(t, server, http.MethodPost, "/api/projects/"+projectID+"/compilations", token(t, nil))

	if got.Code != http.StatusAccepted || len(reporter.reports) != 1 {
		t.Fatalf("status %d reports %+v; want accepted with one abandoned report", got.Code, reporter.reports)
	}
	report := reporter.reports[0]
	if report.JobID != "old-job" || report.Status != "failed" || report.Error == "" {
		t.Errorf("report = %+v, want failed COMPILE_ABANDONED result", report)
	}
}

func TestCompileFailsTheJobWhenTheQueueIsDown(t *testing.T) {
	server, store, q := setup("owner")
	q.err = errors.New("redis down")
	got := send(t, server, http.MethodPost, "/api/projects/"+projectID+"/compilations", token(t, nil))
	if got.Code != http.StatusServiceUnavailable || store.failedID != jobID {
		t.Errorf("status %d, failed job %q; want 503 and the job marked failed", got.Code, store.failedID)
	}
}

func TestGetJobOnlyExposesPDFWhenSucceeded(t *testing.T) {
	server, store, _ := setup("viewer")
	path := "/api/projects/" + projectID + "/compilations/" + jobID

	got := send(t, server, http.MethodGet, path, token(t, nil))
	if got.Code != http.StatusOK || strings.Contains(got.Body.String(), "pdfUrl") {
		t.Errorf("queued job: status %d body %s", got.Code, got.Body.String())
	}
	if pdf := send(t, server, http.MethodGet, path+"/pdf", token(t, nil)); pdf.Code != http.StatusNotFound {
		t.Errorf("PDF of a queued job: status %d, want 404", pdf.Code)
	}

	store.job.Status = jobs.Succeeded
	got = send(t, server, http.MethodGet, path, token(t, nil))
	wantURL := `"pdfUrl":"/projects/` + projectID + `/compilations/` + jobID + `/pdf"`
	if !strings.Contains(got.Body.String(), wantURL) {
		t.Errorf("succeeded job body %s lacks %s", got.Body.String(), wantURL)
	}
	pdf := send(t, server, http.MethodGet, path+"/pdf", token(t, nil))
	if pdf.Code != http.StatusOK || pdf.Header().Get("Content-Type") != "application/pdf" || pdf.Body.String() != "%PDF-1.7" {
		t.Errorf("PDF: status %d type %q body %q", pdf.Code, pdf.Header().Get("Content-Type"), pdf.Body.String())
	}
	if got := pdf.Header().Get("Content-Length"); got != "" {
		t.Errorf("PDF Content-Length = %q; streaming responses must not predeclare a length", got)
	}
}

func TestGetJobOfAnotherProjectOrMalformedIDIsNotFound(t *testing.T) {
	server, _, _ := setup("owner")
	other := "/api/projects/" + projectID + "/compilations/d4e5f6a7-4444-4444-8444-444444444444"
	if got := send(t, server, http.MethodGet, other, token(t, nil)); code(t, got) != "COMPILE_JOB_NOT_FOUND" {
		t.Errorf("unknown job: code %s", code(t, got))
	}
	malformed := "/api/projects/" + projectID + "/compilations/nope"
	if got := send(t, server, http.MethodGet, malformed, token(t, nil)); got.Code != http.StatusNotFound {
		t.Errorf("malformed job id: status %d", got.Code)
	}
	if got := send(t, server, http.MethodGet, "/api/projects/nope/compilations/"+jobID, token(t, nil)); got.Code != http.StatusForbidden {
		t.Errorf("malformed project id: status %d, want 403", got.Code)
	}
}
