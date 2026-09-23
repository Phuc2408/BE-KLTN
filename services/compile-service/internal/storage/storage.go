// Package storage keeps compiled PDFs in S3-compatible storage (MinIO locally),
// under the job id.
package storage

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/url"

	"github.com/minio/minio-go/v7"
	"github.com/minio/minio-go/v7/pkg/credentials"
)

var ErrNotFound = errors.New("output not found")

type Outputs struct {
	client *minio.Client
	bucket string
}

// New connects to endpoint, a URL such as http://minio:9000.
func New(endpoint, accessKey, secretKey, bucket string) (*Outputs, error) {
	parsed, err := url.Parse(endpoint)
	if err != nil {
		return nil, fmt.Errorf("S3_ENDPOINT: %w", err)
	}
	client, err := minio.New(parsed.Host, &minio.Options{
		Creds:  credentials.NewStaticV4(accessKey, secretKey, ""),
		Secure: parsed.Scheme == "https",
	})
	if err != nil {
		return nil, err
	}
	return &Outputs{client: client, bucket: bucket}, nil
}

func pdfKey(jobID string) string { return jobID + "/output.pdf" }

func (o *Outputs) PutPDF(ctx context.Context, jobID, path string) error {
	_, err := o.client.FPutObject(ctx, o.bucket, pdfKey(jobID), path,
		minio.PutObjectOptions{ContentType: "application/pdf"})
	return err
}

// DeletePDF removes a compile output. S3 deletion is idempotent, so it is also
// safe for failed jobs that never produced a PDF.
func (o *Outputs) DeletePDF(ctx context.Context, jobID string) error {
	return o.client.RemoveObject(ctx, o.bucket, pdfKey(jobID), minio.RemoveObjectOptions{})
}

// OpenPDF returns the PDF and its size, or ErrNotFound.
func (o *Outputs) OpenPDF(ctx context.Context, jobID string) (io.ReadCloser, int64, error) {
	object, err := o.client.GetObject(ctx, o.bucket, pdfKey(jobID), minio.GetObjectOptions{})
	if err != nil {
		return nil, 0, err
	}
	info, err := object.Stat()
	if err != nil {
		object.Close()
		if minio.ToErrorResponse(err).Code == "NoSuchKey" {
			return nil, 0, ErrNotFound
		}
		return nil, 0, err
	}
	return object, info.Size, nil
}
