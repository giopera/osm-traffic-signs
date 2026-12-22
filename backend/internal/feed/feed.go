// Package feed follows the OSM road signs kept by the OSM updater.
//
// This backend does not download OpenStreetMap data itself. It asks the OSM
// updater (github.com/giopera/osm-updater, on the same Docker network) to
// track every object with a traffic_sign tag, and reads them from the
// updater's PostGIS through the view osm_feeds.<OSM_FEED_NAME>.
package feed

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"sync/atomic"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/giopera/osm-traffic-signs/backend/internal/config"
)

// Filters is what the updater is asked to track.
var Filters = []string{"nwr/traffic_sign"}

// State is the feed as seen in the updater's database.
type State struct {
	Status       string // "backfill", "catching_up", "ready", or "" when not registered
	DataVersion  int64  // grows whenever a sign changes
	OSMTimestamp string // how recent the OSM data is; "" when unknown
}

// Load reads the feed state.
func Load(ctx context.Context, pool *pgxpool.Pool, name string) (State, error) {
	var st State
	err := pool.QueryRow(ctx, `
		SELECT status, data_version,
		       COALESCE((SELECT value->>'timestamp' FROM osmu.state WHERE key = 'replication'), '')
		FROM osmu.subscription WHERE name = $1`, name).Scan(&st.Status, &st.DataVersion, &st.OSMTimestamp)
	if errors.Is(err, pgx.ErrNoRows) {
		return State{}, nil
	}
	return st, err
}

// Registrar keeps the subscription registered with the updater.
type Registrar struct {
	cfg     *config.Config
	client  *http.Client
	lastErr atomic.Pointer[string]
}

func NewRegistrar(cfg *config.Config) *Registrar {
	return &Registrar{cfg: cfg, client: &http.Client{Timeout: 30 * time.Second}}
}

// LastError is the error of the latest registration, or "".
func (r *Registrar) LastError() string {
	if p := r.lastErr.Load(); p != nil {
		return *p
	}
	return ""
}

// Register creates (or confirms) the subscription with the updater's control
// API and returns its status. Idempotent.
func (r *Registrar) Register(ctx context.Context) (string, error) {
	status, err := r.register(ctx)
	msg := ""
	if err != nil {
		msg = err.Error()
	}
	r.lastErr.Store(&msg)
	return status, err
}

func (r *Registrar) register(ctx context.Context) (string, error) {
	body, err := json.Marshal(map[string]any{"filters": Filters, "description": "Road signs map (signs.giope.re)"})
	if err != nil {
		return "", err
	}
	u := strings.TrimRight(r.cfg.UpdaterURL, "/") + "/v1/subscriptions/" + r.cfg.OSMFeedName
	req, err := http.NewRequestWithContext(ctx, http.MethodPut, u, bytes.NewReader(body))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", r.cfg.UserAgent)
	if r.cfg.UpdaterToken != "" {
		req.Header.Set("Authorization", "Bearer "+r.cfg.UpdaterToken)
	}
	resp, err := r.client.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode/100 != 2 {
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return "", fmt.Errorf("updater answered HTTP %d: %s", resp.StatusCode, bytes.TrimSpace(b))
	}
	var sub struct {
		Status string `json:"status"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&sub); err != nil {
		return "", err
	}
	return sub.Status, nil
}

// Run registers the feed now and then every FeedRegisterInterval, until ctx is
// cancelled. Failures are retried after 15 s, 30 s, ... up to the interval; an
// existing feed keeps working meanwhile, since the API reads the database.
func (r *Registrar) Run(ctx context.Context) {
	interval := time.Duration(r.cfg.FeedRegisterInterval) * time.Second
	retry := 15 * time.Second
	for {
		wait := interval
		if status, err := r.Register(ctx); err == nil {
			slog.Info("OSM feed registered with the updater", "feed", r.cfg.OSMFeedName, "status", status)
			retry = 15 * time.Second
		} else if ctx.Err() == nil {
			wait = min(retry, interval)
			retry *= 2
			slog.Warn("registering the OSM feed failed", "err", err, "retry_in", wait)
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(wait):
		}
	}
}
