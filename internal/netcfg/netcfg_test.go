package netcfg

import "testing"

func TestResolveNetworkConfigs(t *testing.T) {
	direct := Resolve(NetworkConfig{Mode: "direct", Proxy: "http://127.0.0.1:7890"})
	if direct.Kind != "direct" || direct.Proxy != nil {
		t.Fatalf("direct should ignore proxy: %+v", direct)
	}

	custom := Resolve(NetworkConfig{Mode: "custom", Proxy: "http://127.0.0.1:7890"})
	if custom.Kind != "custom" || custom.Proxy == nil || *custom.Proxy != "http://127.0.0.1:7890" {
		t.Fatalf("custom http proxy failed: %+v", custom)
	}

	socks := Resolve(NetworkConfig{Mode: "custom", Proxy: "socks5://127.0.0.1:1080"})
	if socks.Kind != "custom" || socks.Proxy == nil || *socks.Proxy != "socks5://127.0.0.1:1080" {
		t.Fatalf("custom socks5 proxy failed: %+v", socks)
	}

	invalid := Resolve(NetworkConfig{Mode: "custom", Proxy: "ftp://127.0.0.1:21"})
	if invalid.Proxy != nil {
		t.Fatalf("invalid proxy should resolve nil: %+v", invalid)
	}
}
