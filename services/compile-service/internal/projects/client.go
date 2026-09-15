// Package projects calls project-service's internal API
// (contracts/internal/project-service.yaml).
package projects

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"time"
)

var (
	// ErrNotMember means the account has no role in the project, or the project does not exist.
	ErrNotMember = errors.New("not a project member")
	// ErrNoMainEntry means the project has no main .tex file to compile.
	ErrNoMainEntry = errors.New("project has no main entry")
	ErrNotFound    = errors.New("project not found")
	// ErrTooLarge means an asset exceeded the download limit.
	ErrTooLarge = errors.New("asset too large")
)

type File struct {
	Path    string `json:"path"`
	Content string `json:"content"`
}

type Asset struct {
	Path        string `json:"path"`
	DownloadURL string `json:"downloadUrl"`
}

type Source struct {
	ProjectID string  `json:"projectId"`
	MainPath  string  `json:"mainPath"`
	Files     []File  `json:"files"`
	Assets    []Asset `json:"assets"`
}

type Result struct {
	JobID      string    `json:"jobId"`
	Status     string    `json:"status"`
	FinishedAt time.Time `json:"finishedAt"`
	Error      string    `json:"error,omitempty"`
}

type Client struct {
	baseURL string
	token   string
	http    *http.Client
}

func NewClient(baseURL, token string) *Client {
	return &Client{baseURL: baseURL, token: token, http: &http.Client{Timeout: 30 * time.Second}}
}

// Role returns the account's role in the project, or ErrNotMember.
func (c *Client) Role(ctx context.Context, projectID, userID string) (string, error) {
	var access struct {
		Role string `json:"role"`
	}
	status, err := c.call(ctx, http.MethodGet, "/internal/projects/"+projectID+"/members/"+userID, nil, &access)
	if err != nil {
		return "", err
	}
	switch status {
	case http.StatusOK:
		return access.Role, nil
	case http.StatusNotFound:
		return "", ErrNotMember
	default:
		return "", fmt.Errorf("project-service answered %d", status)
	}
}

func (c *Client) Source(ctx context.Context, projectID string) (Source, error) {
	var source Source
	status, err := c.call(ctx, http.MethodGet, "/internal/projects/"+projectID+"/compile-source", nil, &source)
	if err != nil {
		return Source{}, err
	}
	switch status {
	case http.StatusOK:
		return source, nil
	case http.StatusNotFound:
		return Source{}, ErrNotFound
	case http.StatusUnprocessableEntity:
		return Source{}, ErrNoMainEntry
	default:
		return Source{}, fmt.Errorf("project-service answered %d", status)
	}
}

func (c *Client) ReportResult(ctx context.Context, projectID string, result Result) error {
	status, err := c.call(ctx, http.MethodPut, "/internal/projects/"+projectID+"/compile-result", result, nil)
	if err != nil {
		return err
	}
	if status != http.StatusNoContent {
		return fmt.Errorf("project-service answered %d", status)
	}
	return nil
}

// Download saves an asset to path, stopping at maxBytes.
func (c *Client) Download(ctx context.Context, url, path string, maxBytes int64) error {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return err
	}
	response, err := c.http.Do(request)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return fmt.Errorf("asset download answered %d", response.StatusCode)
	}

	file, err := os.Create(path)
	if err != nil {
		return err
	}
	defer file.Close()
	written, err := io.Copy(file, io.LimitReader(response.Body, maxBytes+1))
	if err != nil {
		return err
	}
	if written > maxBytes {
		return ErrTooLarge
	}
	return nil
}

func (c *Client) call(ctx context.Context, method, path string, body, out any) (int, error) {
	var reader io.Reader
	if body != nil {
		encoded, err := json.Marshal(body)
		if err != nil {
			return 0, err
		}
		reader = bytes.NewReader(encoded)
	}
	request, err := http.NewRequestWithContext(ctx, method, c.baseURL+path, reader)
	if err != nil {
		return 0, err
	}
	request.Header.Set("X-Internal-Token", c.token)
	if body != nil {
		request.Header.Set("Content-Type", "application/json")
	}

	response, err := c.http.Do(request)
	if err != nil {
		return 0, err
	}
	defer response.Body.Close()
	if response.StatusCode == http.StatusOK && out != nil {
		if err := json.NewDecoder(response.Body).Decode(out); err != nil {
			return 0, fmt.Errorf("decoding %s: %w", path, err)
		}
	}
	return response.StatusCode, nil
}
