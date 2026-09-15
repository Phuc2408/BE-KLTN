// Package queue delivers compile job ids to workers through a Redis stream with
// a consumer group, so an entry stays pending until a worker acknowledges it.
package queue

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/redis/go-redis/v9"
)

const (
	stream = "compile:jobs"
	group  = "workers"
	// Keeps the stream from growing without bound; job state lives in PostgreSQL.
	maxEntries = 10_000
)

type Message struct {
	ID    string
	JobID string
}

type Queue struct {
	rdb *redis.Client
}

func New(url string) (*Queue, error) {
	options, err := redis.ParseURL(url)
	if err != nil {
		return nil, err
	}
	return &Queue{rdb: redis.NewClient(options)}, nil
}

func (q *Queue) Close() error { return q.rdb.Close() }

func (q *Queue) Ping(ctx context.Context) error { return q.rdb.Ping(ctx).Err() }

func (q *Queue) Enqueue(ctx context.Context, jobID string) error {
	return q.rdb.XAdd(ctx, &redis.XAddArgs{
		Stream: stream,
		MaxLen: maxEntries,
		Approx: true,
		Values: map[string]any{"jobId": jobID},
	}).Err()
}

// EnsureGroup creates the stream and consumer group if they do not exist yet.
func (q *Queue) EnsureGroup(ctx context.Context) error {
	err := q.rdb.XGroupCreateMkStream(ctx, stream, group, "0").Err()
	if err != nil && !strings.Contains(err.Error(), "BUSYGROUP") {
		return err
	}
	return nil
}

// Next returns one entry for this consumer, or nil when none arrives within block.
// It first takes over an entry another consumer left unacknowledged for longer
// than reclaimAfter, which happens when a worker dies mid-compile.
func (q *Queue) Next(ctx context.Context, consumer string, block, reclaimAfter time.Duration) (*Message, error) {
	claimed, _, err := q.rdb.XAutoClaim(ctx, &redis.XAutoClaimArgs{
		Stream:   stream,
		Group:    group,
		Consumer: consumer,
		MinIdle:  reclaimAfter,
		Start:    "0-0",
		Count:    1,
	}).Result()
	if err != nil {
		return nil, err
	}
	if len(claimed) > 0 {
		return toMessage(claimed[0]), nil
	}

	streams, err := q.rdb.XReadGroup(ctx, &redis.XReadGroupArgs{
		Group:    group,
		Consumer: consumer,
		Streams:  []string{stream, ">"},
		Count:    1,
		Block:    block,
	}).Result()
	if errors.Is(err, redis.Nil) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	for _, s := range streams {
		for _, message := range s.Messages {
			return toMessage(message), nil
		}
	}
	return nil, nil
}

func (q *Queue) Ack(ctx context.Context, messageID string) error {
	return q.rdb.XAck(ctx, stream, group, messageID).Err()
}

func toMessage(message redis.XMessage) *Message {
	jobID, _ := message.Values["jobId"].(string)
	return &Message{ID: message.ID, JobID: jobID}
}
