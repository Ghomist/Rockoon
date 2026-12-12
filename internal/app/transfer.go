package app

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"sync/atomic"
	"time"
)

var (
	errTransferCancelled = errors.New("cancelled")
	errTransferStalled   = errors.New("下载站长时间没有返回数据")
)

// transferIdleTimeout aborts a download that receives no bytes for this long
// (a stuck connection would otherwise hang the task forever).
const transferIdleTimeout = 45 * time.Second

// transfer ties one HTTP request to the task's cancel flag and an idle timer.
// Cancelling closes the connection, so a Read blocked on a silent server
// returns immediately instead of waiting for the next chunk.
type transfer struct {
	ctx    context.Context
	cancel context.CancelCauseFunc
	idle   *time.Timer
	done   chan struct{}
}

func newTransfer(flag *atomic.Bool) *transfer {
	ctx, cancel := context.WithCancelCause(context.Background())
	t := &transfer{ctx: ctx, cancel: cancel, done: make(chan struct{})}
	t.idle = time.AfterFunc(transferIdleTimeout, func() { cancel(errTransferStalled) })
	if flag != nil {
		go func() {
			tick := time.NewTicker(150 * time.Millisecond)
			defer tick.Stop()
			for {
				select {
				case <-t.done:
					return
				case <-tick.C:
					if flag.Load() {
						cancel(errTransferCancelled)
						return
					}
				}
			}
		}()
	}
	return t
}

// touch records progress (resets the idle timer).
func (t *transfer) touch() { t.idle.Reset(transferIdleTimeout) }

func (t *transfer) close() {
	t.idle.Stop()
	select {
	case <-t.done:
	default:
		close(t.done)
	}
	t.cancel(nil)
}

// cause turns an error from the request / body into the reason the transfer
// was aborted, when it was aborted on purpose.
func (t *transfer) cause(err error) error {
	if c := context.Cause(t.ctx); c != nil && !errors.Is(c, context.Canceled) {
		return c
	}
	return err
}

func (t *transfer) cancelled() bool {
	return errors.Is(context.Cause(t.ctx), errTransferCancelled)
}

func (t *transfer) get(client *http.Client, url string, header http.Header) (*http.Response, error) {
	req, err := http.NewRequestWithContext(t.ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	for k, v := range header {
		req.Header[k] = v
	}
	return client.Do(req)
}

// httpStatusError is a non-2xx answer from the download site.
type httpStatusError struct{ code int }

func (e httpStatusError) Error() string {
	switch {
	case e.code == http.StatusNotFound:
		return "下载站上找不到这个文件（HTTP 404），可能已被删除或下架"
	case e.code >= 500:
		return fmt.Sprintf("下载站暂时不可用（HTTP %d），请稍后再试", e.code)
	default:
		return fmt.Sprintf("下载站拒绝了请求（HTTP %d）", e.code)
	}
}

// retryable: 5xx and 429 may succeed on a later attempt; other errors won't.
func (e httpStatusError) retryable() bool {
	return e.code >= 500 || e.code == http.StatusTooManyRequests
}

func checkStatus(resp *http.Response) error {
	if resp.StatusCode == http.StatusOK || resp.StatusCode == http.StatusPartialContent {
		return nil
	}
	return httpStatusError{resp.StatusCode}
}
