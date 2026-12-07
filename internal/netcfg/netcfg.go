package netcfg

import (
	"context"
	"net"
	"net/http"
	"net/url"
	"os"
	"strings"
	"sync"
	"time"

	"golang.org/x/net/proxy"

	"rockoon/internal/win32"
)

type NetworkConfig struct {
	Mode  string `json:"mode"`
	Proxy string `json:"proxy"`
}

type Resolved struct {
	Kind   string  `json:"kind"`
	Proxy  *string `json:"proxy,omitempty"`
	Source *string `json:"source,omitempty"`
}

type NetworkTestResult struct {
	Ok         bool    `json:"ok"`
	ExitKind   string  `json:"exitKind"`
	ExitProxy  *string `json:"exitProxy,omitempty"`
	ExitSource *string `json:"exitSource,omitempty"`
	URL        string  `json:"url"`
	Status     int     `json:"status"`
	ElapsedMs  int64   `json:"elapsedMs"`
	Error      *string `json:"error,omitempty"`
}

var (
	mu      sync.RWMutex
	current = NetworkConfig{Mode: "system"}
)

func Current() NetworkConfig {
	mu.RLock()
	defer mu.RUnlock()
	return current
}

func Apply(cfg NetworkConfig) {
	if strings.TrimSpace(cfg.Mode) == "" {
		cfg.Mode = "system"
	}
	mu.Lock()
	current = cfg
	mu.Unlock()
}

func validProxyURL(raw string) (*url.URL, bool) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, false
	}
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" {
		return nil, false
	}
	switch strings.ToLower(u.Scheme) {
	case "http", "https", "socks", "socks5", "socks5h":
		return u, true
	default:
		return nil, false
	}
}

func envProxy() string {
	for _, k := range []string{"HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"} {
		if v := strings.TrimSpace(os.Getenv(k)); v != "" {
			return v
		}
	}
	return ""
}

func Resolve(cfg NetworkConfig) Resolved {
	switch strings.TrimSpace(cfg.Mode) {
	case "direct":
		return Resolved{Kind: "direct"}
	case "custom":
		src := "custom"
		raw := strings.TrimSpace(cfg.Proxy)
		if _, ok := validProxyURL(raw); ok {
			return Resolved{Kind: "custom", Proxy: &raw, Source: &src}
		}
		return Resolved{Kind: "custom", Source: &src}
	default:
		if raw := win32.WindowsSystemProxy(); raw != "" {
			if _, ok := validProxyURL(raw); ok {
				src := "registry"
				return Resolved{Kind: "system", Proxy: &raw, Source: &src}
			}
		}
		if raw := envProxy(); raw != "" {
			if _, ok := validProxyURL(raw); ok {
				src := "env"
				return Resolved{Kind: "system", Proxy: &raw, Source: &src}
			}
		}
		return Resolved{Kind: "system"}
	}
}

func ClientFor(cfg NetworkConfig, connectTimeout, responseTimeout time.Duration) *http.Client {
	if connectTimeout <= 0 {
		connectTimeout = 30 * time.Second
	}
	dialer := &net.Dialer{
		Timeout:   connectTimeout,
		KeepAlive: 30 * time.Second,
	}
	tr := &http.Transport{
		DialContext:           dialer.DialContext,
		ForceAttemptHTTP2:     true,
		MaxIdleConns:          10,
		IdleConnTimeout:       60 * time.Second,
		TLSHandshakeTimeout:   15 * time.Second,
		ExpectContinueTimeout: 1 * time.Second,
	}
	if responseTimeout > 0 {
		tr.ResponseHeaderTimeout = responseTimeout
	}

	resolved := Resolve(cfg)
	if resolved.Proxy != nil {
		if pu, ok := validProxyURL(*resolved.Proxy); ok {
			scheme := strings.ToLower(pu.Scheme)
			if scheme == "socks" || scheme == "socks5" || scheme == "socks5h" {
				var auth *proxy.Auth
				if pu.User != nil {
					pw, _ := pu.User.Password()
					auth = &proxy.Auth{User: pu.User.Username(), Password: pw}
				}
				if d, err := proxy.SOCKS5("tcp", pu.Host, auth, dialer); err == nil {
					if cd, ok := d.(proxy.ContextDialer); ok {
						tr.DialContext = cd.DialContext
					} else {
						tr.DialContext = func(_ context.Context, network, addr string) (net.Conn, error) {
							return d.Dial(network, addr)
						}
					}
				}
			} else {
				tr.Proxy = http.ProxyURL(pu)
			}
		}
	}

	return &http.Client{Transport: tr}
}

func Client() *http.Client {
	return ClientFor(Current(), 30*time.Second, 0)
}

func Test(cfg NetworkConfig, targetURL string) NetworkTestResult {
	resolved := Resolve(cfg)
	client := ClientFor(cfg, 15*time.Second, 15*time.Second)
	client.Timeout = 15 * time.Second

	start := time.Now()
	resp, err := client.Get(targetURL)
	elapsed := time.Since(start).Milliseconds()

	res := NetworkTestResult{
		ExitKind:   resolved.Kind,
		ExitProxy:  resolved.Proxy,
		ExitSource: resolved.Source,
		URL:        targetURL,
		ElapsedMs:  elapsed,
	}
	if err != nil {
		msg := err.Error()
		res.Error = &msg
		return res
	}
	defer resp.Body.Close()
	res.Status = resp.StatusCode
	res.Ok = resp.StatusCode >= 200 && resp.StatusCode < 400
	return res
}
