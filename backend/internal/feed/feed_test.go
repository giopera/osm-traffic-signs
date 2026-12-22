package feed

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/giopera/osm-traffic-signs/backend/internal/config"
)

func TestRegister(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer secret" {
			http.Error(w, "bad token", http.StatusUnauthorized)
			return
		}
		body, _ := io.ReadAll(r.Body)
		if r.Method != "PUT" || r.URL.Path != "/v1/subscriptions/road_signs" || !strings.Contains(string(body), `"nwr/traffic_sign"`) {
			t.Errorf("%s %s %s", r.Method, r.URL.Path, body)
		}
		w.Write([]byte(`{"name": "road_signs", "status": "backfill"}`))
	}))
	defer srv.Close()

	r := NewRegistrar(&config.Config{UpdaterURL: srv.URL + "/", UpdaterToken: "secret", OSMFeedName: "road_signs"})
	if st, err := r.Register(context.Background()); err != nil || st != "backfill" || r.LastError() != "" {
		t.Errorf("got %q, %v, last error %q", st, err, r.LastError())
	}
	r.cfg.UpdaterToken = "wrong"
	if _, err := r.Register(context.Background()); err == nil || !strings.Contains(r.LastError(), "401") {
		t.Errorf("wrong token: %v, last error %q", err, r.LastError())
	}
}
