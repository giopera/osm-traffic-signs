// Package api is the read-only HTTP API serving the road signs.
package api

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha1"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/giopera/osm-traffic-signs/backend/internal/config"
	"github.com/giopera/osm-traffic-signs/backend/internal/feed"
)

// Version of the API, reported by / and /v1/status.
const Version = "0.2.0"

//go:embed openapi.json
var openapiJSON []byte

// Server serves the API.
type Server struct {
	cfg       *config.Config
	pool      *pgxpool.Pool
	registrar *feed.Registrar
	origins   map[string]bool
	anyOrigin bool

	overviewMu      sync.Mutex
	overviewBody    *overview // for overviewVersion; nil until first asked
	overviewVersion int64
}

// New builds the handler.
func New(cfg *config.Config, pool *pgxpool.Pool, registrar *feed.Registrar) http.Handler {
	s := &Server{cfg: cfg, pool: pool, registrar: registrar, origins: map[string]bool{}}
	for _, o := range strings.Split(cfg.CORSOrigins, ",") {
		if o = strings.TrimSpace(o); o == "*" {
			s.anyOrigin = true
		} else if o != "" {
			s.origins[o] = true
		}
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /{$}", s.root)
	mux.HandleFunc("GET /v1/signs", s.signs)
	mux.HandleFunc("GET /v1/overview", s.overview)
	mux.HandleFunc("GET /v1/status", s.status)
	mux.HandleFunc("GET /healthz", s.healthz)
	mux.HandleFunc("GET /docs", docs)
	mux.HandleFunc("GET /openapi.json", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Write(openapiJSON)
	})
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		detail(w, r, http.StatusNotFound, "Not Found")
	})
	return s.cors(mux)
}

// ---- helpers ---------------------------------------------------------------

func writeJSON(w http.ResponseWriter, r *http.Request, status int, v any) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		slog.Error("encoding response", "err", err)
		http.Error(w, `{"detail":"Internal Server Error"}`, http.StatusInternalServerError)
		return
	}
	body := bytes.TrimRight(buf.Bytes(), "\n")
	h := w.Header()
	h.Set("Content-Type", "application/json")
	h.Add("Vary", "Accept-Encoding")
	if len(body) >= 1024 && strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") {
		var z bytes.Buffer
		zw := gzip.NewWriter(&z)
		zw.Write(body)
		zw.Close()
		body = z.Bytes()
		h.Set("Content-Encoding", "gzip")
	}
	h.Set("Content-Length", strconv.Itoa(len(body)))
	w.WriteHeader(status)
	w.Write(body)
}

func detail(w http.ResponseWriter, r *http.Request, status int, msg string) {
	writeJSON(w, r, status, map[string]string{"detail": msg})
}

func unavailable(w http.ResponseWriter, r *http.Request, msg string) {
	w.Header().Set("Retry-After", "30")
	detail(w, r, http.StatusServiceUnavailable, msg)
}

// fail answers a database error: 503 when the database is unreachable or the
// updater has not set it up yet, 500 for anything else.
func fail(w http.ResponseWriter, r *http.Request, err error) {
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) {
		switch {
		case strings.HasPrefix(pgErr.Code, "08"), strings.HasPrefix(pgErr.Code, "57"),
			pgErr.Code == "42P01", pgErr.Code == "3F000": // undefined table, schema
		default:
			slog.Error("request failed", "path", r.URL.Path, "err", err)
			detail(w, r, http.StatusInternalServerError, "Internal Server Error")
			return
		}
	}
	slog.Warn("database unavailable", "err", err)
	unavailable(w, r, "database temporarily unavailable")
}

func (s *Server) cors(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		origin := r.Header.Get("Origin")
		if s.anyOrigin {
			h.Set("Access-Control-Allow-Origin", "*")
		} else {
			// Always: a shared cache must not reuse a response made for no origin.
			h.Add("Vary", "Origin")
			if s.origins[origin] {
				h.Set("Access-Control-Allow-Origin", origin)
			}
		}
		if r.Method == http.MethodOptions && r.Header.Get("Access-Control-Request-Method") != "" {
			h.Set("Access-Control-Allow-Methods", "GET")
			h.Set("Access-Control-Max-Age", "86400")
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

// parseBBox reads minLon,minLat,maxLon,maxLat.
func parseBBox(s string) ([4]float64, error) {
	var b [4]float64
	parts := strings.Split(s, ",")
	if len(parts) != 4 {
		return b, errors.New("bbox must be minLon,minLat,maxLon,maxLat")
	}
	for i, p := range parts {
		f, err := strconv.ParseFloat(strings.TrimSpace(p), 64)
		if err != nil || math.IsNaN(f) || math.IsInf(f, 0) {
			return b, errors.New("bbox must be minLon,minLat,maxLon,maxLat")
		}
		b[i] = f
	}
	if b[0] < -180 || b[2] > 180 || b[1] < -90 || b[3] > 90 || b[0] >= b[2] || b[1] >= b[3] {
		return b, errors.New("invalid bbox")
	}
	return b, nil
}

// ---- endpoints -------------------------------------------------------------

func (s *Server) root(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, r, 200, map[string]any{"name": "Italian road signs API", "version": Version, "docs": "/docs",
		"endpoints": []string{"/v1/signs", "/v1/overview", "/v1/status"}})
}

type geometry struct {
	Type        string     `json:"type"`
	Coordinates [2]float64 `json:"coordinates"`
}

type properties struct {
	OSMType string          `json:"osm_type"`
	OSMID   int64           `json:"osm_id"`
	Version int             `json:"version"`
	Tags    json.RawMessage `json:"tags"`
}

type feature struct {
	Type       string     `json:"type"`
	ID         string     `json:"id"`
	Geometry   geometry   `json:"geometry"`
	Properties properties `json:"properties"`
}

var osmTypeName = map[string]string{"n": "node", "w": "way", "r": "relation"}

func (s *Server) signs(w http.ResponseWriter, r *http.Request) {
	bbox, err := parseBBox(r.URL.Query().Get("bbox"))
	if err != nil {
		detail(w, r, http.StatusBadRequest, err.Error())
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	st, err := feed.Load(ctx, s.pool, s.cfg.OSMFeedName)
	if err != nil {
		fail(w, r, err)
		return
	}
	if st.Status != "ready" {
		unavailable(w, r, "the OSM data is still being imported")
		return
	}
	sum := sha1.Sum(fmt.Appendf(nil, "%s|%d|%s|%v", Version, st.DataVersion, st.OSMTimestamp, bbox))
	etag := `W/"` + hex.EncodeToString(sum[:10]) + `"`
	w.Header().Set("ETag", etag)
	w.Header().Set("Cache-Control", "public, max-age=60")
	if r.Header.Get("If-None-Match") == etag {
		w.WriteHeader(http.StatusNotModified)
		return
	}

	// Ways and relations are placed at the centre of their bounding box, like
	// the `out center` of the Overpass query this API replaces.
	rows, err := s.pool.Query(ctx, `
		SELECT osm_type::text, osm_id, version, tags, ST_X(c), ST_Y(c)
		FROM (SELECT *, ST_Centroid(ST_Envelope(geom)) AS c
		      FROM `+pgx.Identifier{"osm_feeds", s.cfg.OSMFeedName}.Sanitize()+`
		      WHERE ST_Intersects(geom, ST_MakeEnvelope($1, $2, $3, $4, 4326))) f
		ORDER BY osm_type, osm_id LIMIT $5`,
		bbox[0], bbox[1], bbox[2], bbox[3], s.cfg.APIMaxFeatures+1)
	if err == nil {
		var feats []feature
		feats, err = pgx.CollectRows(rows, func(row pgx.CollectableRow) (feature, error) {
			f := feature{Type: "Feature", Geometry: geometry{Type: "Point"}}
			var t string
			var tags []byte
			err := row.Scan(&t, &f.Properties.OSMID, &f.Properties.Version, &tags,
				&f.Geometry.Coordinates[0], &f.Geometry.Coordinates[1])
			f.ID = fmt.Sprintf("%s%d", t, f.Properties.OSMID)
			f.Properties.OSMType = osmTypeName[t]
			f.Properties.Tags = tags
			return f, err
		})
		if err == nil {
			truncated := len(feats) > s.cfg.APIMaxFeatures
			if truncated {
				feats = feats[:s.cfg.APIMaxFeatures]
			}
			writeJSON(w, r, 200, map[string]any{"type": "FeatureCollection", "osm_timestamp": orNil(st.OSMTimestamp),
				"truncated": truncated, "features": feats})
			return
		}
	}
	w.Header().Del("ETag")
	w.Header().Del("Cache-Control")
	fail(w, r, err)
}

// overviewCell is the side in degrees (about 5 km) of the cells of /v1/overview.
const overviewCell = 0.05

// overview counts the signs of the whole country by cell and by traffic_sign value.
type overview struct {
	Total  int      `json:"total"`
	Values []string `json:"values"`
	Cells  []cell   `json:"cells"`
}

// cell is [lon, lat, [value index, count, value index, count, ...]]; the point
// is the average position of its signs.
type cell struct {
	lon, lat float64 // sums while the cell is being built
	n        int
	counts   []int
}

func (c cell) MarshalJSON() ([]byte, error) {
	round := func(sum float64) float64 { return math.Round(sum/float64(c.n)*1e4) / 1e4 }
	return json.Marshal([]any{round(c.lon), round(c.lat), c.counts})
}

// loadOverview counts the signs. What is in brackets (the number on the sign, a
// name) is left out, so that equal signs share a value. The categories are up to
// the site, which already knows them for the single signs.
func (s *Server) loadOverview(ctx context.Context) (*overview, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT floor(ST_X(c) / $1)::int AS x, floor(ST_Y(c) / $1)::int AS y,
		       btrim(regexp_replace(tags->>'traffic_sign', '\[[^]]*\]', '', 'g')) AS value,
		       count(*)::int, sum(ST_X(c)), sum(ST_Y(c))
		FROM (SELECT tags, ST_Centroid(ST_Envelope(geom)) AS c
		      FROM `+pgx.Identifier{"osm_feeds", s.cfg.OSMFeedName}.Sanitize()+`) f
		WHERE NOT ST_IsEmpty(c)
		GROUP BY 1, 2, 3 ORDER BY 1, 2, 4 DESC, 3`, overviewCell)
	if err != nil {
		return nil, err
	}
	o := &overview{Values: []string{}, Cells: []cell{}}
	index := map[string]int{}
	var x, y, n, lastX, lastY int
	var value string
	var lon, lat float64
	_, err = pgx.ForEachRow(rows, []any{&x, &y, &value, &n, &lon, &lat}, func() error {
		i, ok := index[value]
		if !ok {
			i = len(o.Values)
			index[value] = i
			o.Values = append(o.Values, value)
		}
		if len(o.Cells) == 0 || x != lastX || y != lastY {
			o.Cells = append(o.Cells, cell{})
			lastX, lastY = x, y
		}
		c := &o.Cells[len(o.Cells)-1]
		c.lon, c.lat, c.n = c.lon+lon, c.lat+lat, c.n+n
		c.counts = append(c.counts, i, n)
		o.Total += n
		return nil
	})
	return o, err
}

func (s *Server) overview(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	st, err := feed.Load(ctx, s.pool, s.cfg.OSMFeedName)
	if err != nil {
		fail(w, r, err)
		return
	}
	if st.Status != "ready" {
		unavailable(w, r, "the OSM data is still being imported")
		return
	}
	etag := fmt.Sprintf(`W/"overview-%s-%d"`, Version, st.DataVersion)
	setCache := func() {
		w.Header().Set("ETag", etag)
		w.Header().Set("Cache-Control", "public, max-age=300")
	}
	if r.Header.Get("If-None-Match") == etag {
		setCache()
		w.WriteHeader(http.StatusNotModified)
		return
	}
	// Counted once per change of the data, whoever asks.
	s.overviewMu.Lock()
	o := s.overviewBody
	if o == nil || s.overviewVersion != st.DataVersion {
		if o, err = s.loadOverview(ctx); err == nil {
			s.overviewBody, s.overviewVersion = o, st.DataVersion
		}
	}
	s.overviewMu.Unlock()
	if err != nil {
		fail(w, r, err)
		return
	}
	setCache()
	writeJSON(w, r, 200, o)
}

func orNil(s string) any {
	if s == "" {
		return nil
	}
	return s
}

func (s *Server) status(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	st, err := feed.Load(ctx, s.pool, s.cfg.OSMFeedName)
	if err != nil {
		fail(w, r, err)
		return
	}
	regErr := s.registrar.LastError()
	writeJSON(w, r, 200, map[string]any{
		"version": Version,
		"ok":      st.Status == "ready" && regErr == "",
		"osm": map[string]any{"feed": "osm_feeds." + s.cfg.OSMFeedName, "feed_status": orNil(st.Status),
			"data_version": st.DataVersion, "data_timestamp": orNil(st.OSMTimestamp)},
		"registration_error": orNil(regErr),
	})
}

func (s *Server) healthz(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 4*time.Second)
	defer cancel()
	if err := s.pool.Ping(ctx); err != nil {
		fail(w, r, err)
		return
	}
	writeJSON(w, r, 200, map[string]bool{"ok": true})
}

const docsHTML = `<!DOCTYPE html>
<html><head><title>Italian road signs API - Swagger UI</title>
<link type="text/css" rel="stylesheet" href="https://cdn.jsdelivr.net/npm/swagger-ui-dist@5/swagger-ui.css">
</head><body><div id="swagger-ui"></div>
<script src="https://cdn.jsdelivr.net/npm/swagger-ui-dist@5/swagger-ui-bundle.js"></script>
<script>SwaggerUIBundle({url: "openapi.json", dom_id: "#swagger-ui", deepLinking: true});</script>
</body></html>`

func docs(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Write([]byte(docsHTML))
}
