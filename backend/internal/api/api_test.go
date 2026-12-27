package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/giopera/osm-traffic-signs/backend/internal/config"
	"github.com/giopera/osm-traffic-signs/backend/internal/feed"
)

func TestParseBBox(t *testing.T) {
	if b, err := parseBBox("11.7, 45.7,11.8,45.8"); err != nil || b != [4]float64{11.7, 45.7, 11.8, 45.8} {
		t.Errorf("got %v, %v", b, err)
	}
	for _, s := range []string{"", "1,2,3", "1,2,3,x", "NaN,1,2,3", "2,1,1,2", "1,2,2,2", "-181,0,1,1", "0,0,1,91"} {
		if _, err := parseBBox(s); err == nil {
			t.Errorf("%q accepted", s)
		}
	}
}

// The parts of the updater's database that the API reads.
const fixture = `
CREATE EXTENSION IF NOT EXISTS postgis;
DROP SCHEMA IF EXISTS osmu, osm_feeds CASCADE;
CREATE SCHEMA osmu;
CREATE SCHEMA osm_feeds;
CREATE TABLE osmu.state (key text PRIMARY KEY, value jsonb NOT NULL);
CREATE TABLE osmu.subscription (name text PRIMARY KEY, status text NOT NULL, data_version bigint NOT NULL);
CREATE TABLE osm_feeds.test_signs (osm_type char(1), osm_id bigint, version integer, tags jsonb, geom geometry(Geometry, 4326));
INSERT INTO osmu.state VALUES ('replication', '{"timestamp": "2026-12-22T08:00:00Z"}');
INSERT INTO osmu.subscription VALUES ('test_signs', 'backfill', 1);
INSERT INTO osm_feeds.test_signs VALUES
	('n', 1, 2, '{"traffic_sign": "IT:II.50[30]", "direction": "90"}', ST_SetSRID(ST_MakePoint(11.75, 45.75), 4326)),
	('n', 2, 1, '{"traffic_sign": "IT:II.1"}', ST_SetSRID(ST_MakePoint(12.5, 41.9), 4326)),
	('w', 1, 1, '{"traffic_sign": "IT:II.2"}', ST_GeomFromText('LINESTRING(11.79 45.79, 11.80 45.79, 11.89 45.81)', 4326));`

func TestAPI(t *testing.T) {
	url := os.Getenv("TEST_DATABASE_URL")
	if url == "" {
		t.Skip("TEST_DATABASE_URL not set (it needs a throwaway database: the test drops the schemas osmu and osm_feeds)")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	exec := func(sql string) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql); err != nil {
			t.Fatal(err)
		}
	}
	exec(fixture)

	cfg := &config.Config{OSMFeedName: "test_signs", CORSOrigins: "https://signs.giope.re", APIMaxFeatures: 2}
	h := New(cfg, pool, feed.NewRegistrar(cfg))
	get := func(path string, header ...string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("GET", path, nil)
		for i := 0; i < len(header); i += 2 {
			r.Header.Set(header[i], header[i+1])
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}
	const area = "/v1/signs?bbox=11.7,45.7,11.8,45.8"

	if w := get(area); w.Code != http.StatusServiceUnavailable || w.Header().Get("ETag") != "" {
		t.Errorf("during the import: HTTP %d, ETag %q", w.Code, w.Header().Get("ETag"))
	}
	if w := get("/v1/overview"); w.Code != http.StatusServiceUnavailable || w.Header().Get("ETag") != "" {
		t.Errorf("overview during the import: HTTP %d, ETag %q", w.Code, w.Header().Get("ETag"))
	}
	exec("UPDATE osmu.subscription SET status = 'ready'")

	w := get(area, "Origin", "https://signs.giope.re")
	if w.Code != 200 || w.Header().Get("Access-Control-Allow-Origin") != "https://signs.giope.re" {
		t.Fatalf("HTTP %d, headers %v: %s", w.Code, w.Header(), w.Body)
	}
	var fc struct {
		Timestamp string    `json:"osm_timestamp"`
		Truncated bool      `json:"truncated"`
		Features  []feature `json:"features"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &fc); err != nil {
		t.Fatal(err)
	}
	if fc.Timestamp != "2026-12-22T08:00:00Z" || fc.Truncated || len(fc.Features) != 2 {
		t.Fatalf("got %s", w.Body)
	}
	n, way := fc.Features[0], fc.Features[1]
	if n.ID != "n1" || n.Properties.OSMType != "node" || !strings.Contains(string(n.Properties.Tags), "IT:II.50[30]") {
		t.Errorf("node: %+v", n)
	}
	// Crosses the area; its centre is outside, as with Overpass `out center`.
	if way.ID != "w1" || way.Properties.OSMType != "way" || way.Geometry.Coordinates[0] < 11.839 || way.Geometry.Coordinates[0] > 11.841 {
		t.Errorf("way: %+v", way)
	}

	etag := w.Header().Get("ETag")
	if w := get(area, "If-None-Match", etag); w.Code != http.StatusNotModified {
		t.Errorf("same data: HTTP %d", w.Code)
	}
	exec("UPDATE osmu.subscription SET data_version = 2")
	if w := get(area, "If-None-Match", etag); w.Code != 200 {
		t.Errorf("new data: HTTP %d", w.Code)
	}
	if w := get("/v1/signs?bbox=6,36,19,47"); !strings.Contains(w.Body.String(), `"truncated":true`) {
		t.Errorf("not truncated: %s", w.Body)
	}
	if w := get("/v1/signs?bbox=0,0,1,1"); !strings.Contains(w.Body.String(), `"features":[]`) {
		t.Errorf("empty area: %s", w.Body)
	}
	if w := get("/v1/signs"); w.Code != 400 {
		t.Errorf("no bbox: HTTP %d", w.Code)
	}
	if w := get(area, "Origin", "https://example.com"); w.Header().Get("Access-Control-Allow-Origin") != "" {
		t.Error("CORS open to another origin")
	}

	// The value in brackets is left out; the way counts at its centre.
	exec(`INSERT INTO osm_feeds.test_signs VALUES
		('n', 3, 1, '{"traffic_sign": "IT:II.50[50]"}', ST_SetSRID(ST_MakePoint(11.77, 45.77), 4326)),
		('n', 4, 1, '{"traffic_sign": "stop"}', ST_SetSRID(ST_MakePoint(11.76, 45.76), 4326));
		UPDATE osmu.subscription SET data_version = 3`)
	const cells = `{"total":5,"values":["IT:II.50","stop","IT:II.2","IT:II.1"],` +
		`"cells":[[11.76,45.76,[0,2,1,1]],[11.84,45.8,[2,1]],[12.5,41.9,[3,1]]]}`
	w = get("/v1/overview")
	if w.Code != 200 || w.Body.String() != cells {
		t.Errorf("overview: HTTP %d %s", w.Code, w.Body)
	}
	etag = w.Header().Get("ETag")
	if w := get("/v1/overview", "If-None-Match", etag); w.Code != http.StatusNotModified {
		t.Errorf("same overview: HTTP %d", w.Code)
	}
	exec("DELETE FROM osm_feeds.test_signs WHERE osm_id = 4; UPDATE osmu.subscription SET data_version = 4")
	if w := get("/v1/overview", "If-None-Match", etag); !strings.Contains(w.Body.String(), `"total":4`) {
		t.Errorf("new data: HTTP %d %s", w.Code, w.Body)
	}

	if w := get("/v1/status"); !strings.Contains(w.Body.String(), `"ok":true`) {
		t.Errorf("status: %s", w.Body)
	}
	exec("DROP SCHEMA osmu CASCADE")
	if w := get(area); w.Code != http.StatusServiceUnavailable {
		t.Errorf("without the updater's tables: HTTP %d", w.Code)
	}
}
