# osm-traffic-signs
This project aims to implement the rendering of traffic signs on a map (MapLibre GL) for visualization, in the data folder there are the JSON definitions for all the various association of tags to SVG which is subdivided in fiels by the country of origin, as the first signs we will try Italian ones to make it good.
The italian guidelines can be found at https://wiki.openstreetmap.org/wiki/IT:Road_signs_in_Italy.
The tags are reppresented in the following way: traffic_sign=IT:'ID Figura'[valore] and the valore part should be changed in the SVGs dynamically,you can find the SVGs on wikimedia.

- **Site:** the files in the root of this repository (static, GitHub Pages; at <https://signs.giope.re>)
- **API:** `backend/` (Go, Docker Compose; at <https://api-signs.giope.re>)

```
 ┌─ osm-updater stack (github.com/giopera/osm-updater) ────────────────────┐
 │ OSM Italy extract + minutely diffs ──► updater ──► PostGIS              │
 │                                    control API ◄── "track traffic_sign" │
 └────────────────────────────────────────────┬────────────────────────────┘
                       view osm_feeds.road_signs │
 ┌─ this repository ──────────────────────────▼────────────────────────────┐
 │                                           API ──► site                  │
 └─────────────────────────────────────────────────────────────────────────┘
```

The backend follows the same design as [CSCS](https://github.com/giopera/pun-viewer) and
[FSCS](https://github.com/giopera/fuel-viewer), but there is no second source to compare
OSM with: it needs no tables and no worker of its own. One service keeps the feed
registered with the updater and answers from the feed view.

## API

Read-only, JSON with ETag caching and gzip. `GET /docs` has the OpenAPI page.

| Endpoint | Description |
| --- | --- |
| `GET /v1/signs?bbox=minLon,minLat,maxLon,maxLat` | Every OSM object with a `traffic_sign` tag in the area, as GeoJSON points with all its tags. `osm_timestamp` says how recent the data is; `truncated` is true above `API_MAX_FEATURES` (5000) signs. Ways and relations are placed at the centre of their bounding box. |
| `GET /v1/overview` | How many signs there are in each cell of 0.05° (about 5 km) of the whole country, by `traffic_sign` value, for the map seen from afar. Counted once per change of the data and kept in memory. |
| `GET /v1/status` | State of the OSM feed and of its registration with the updater. |
| `GET /healthz` | 200 when the database answers. |

## Running the API (Docker)

Requirements: Docker with the Compose plugin and a running
[osm-updater](https://github.com/giopera/osm-updater) stack on the same host (it owns
PostGIS and the Docker network `osm`).

```sh
# 1. In the osm-updater directory: a database login for this API
docker compose exec updater osm-updater add-client signs
#    prints postgresql://signs:<password>@postgis:5432/geo

# 2. Here
git clone https://github.com/giopera/osm-traffic-signs.git && cd osm-traffic-signs
cp .env.example .env        # set SIGNS_DATABASE_URL (step 1) and UPDATER_TOKEN (the updater's CONTROL_TOKEN)
docker compose up -d        # pulls ghcr.io/giopera/osm-traffic-signs (or: docker compose up -d --build)
curl -s localhost:8084/v1/status
```

The first start registers the feed, and the updater imports it. Until that is done
`feed_status` is not `ready` and `/v1/signs` answers 503. Point the reverse proxy at
`127.0.0.1:8084`:

```caddy
api-signs.giope.re {
    reverse_proxy 127.0.0.1:8084
}
```

To update: `git pull && docker compose pull && docker compose up -d`.

## Development

The site is a static page in Italian with no build step. It loads the sign names from
`data/IT-names.json`, a small extract of `data/IT.json`: run `python3 tools/build_names.py` after
changing that file. The figures are the SVGs in `images/IT/`.

`ui.css` and `ui.js` (header, site menu, place search, status, details panel, tag tables, editor
links) are the same files in all the map sites of giope.re. The
`data-site` attribute of `<body>` selects the site. After a change, copy both files to the other
repositories. MapLibre GL JS 4.7.1 is in `vendor/`, so the page needs no CDN.

The site reads the API at `apiUrl` in `config.js`; `?api=` overrides it. The API must allow the
site's origin (`CORS_ORIGINS`).

```sh
python -m http.server 5173      # site: http://localhost:5173/?api=http://localhost:8084

cd backend
go vet ./...
# Without TEST_DATABASE_URL only the unit tests run. Use a throwaway PostGIS database:
# the test drops the schemas osmu and osm_feeds.
TEST_DATABASE_URL=postgresql://signs:signs@localhost:5432/signs go test ./...
DATABASE_URL=... UPDATER_URL=http://localhost:8000 LISTEN_ADDR=:8084 go run ./cmd/signs serve
```

OpenStreetMap data © OpenStreetMap contributors, [ODbL](https://www.openstreetmap.org/copyright).
