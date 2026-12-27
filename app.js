/* Segnali: i segnali stradali italiani di OpenStreetMap, con figura e direzione.
   Plain JS + MapLibre, nessun passaggio di build. L'interfaccia comune è in ui.js. */
(function () {
  "use strict";

  const { esc } = UI;
  const cfg = window.SIGNS_CONFIG;
  const params = new URLSearchParams(location.search);
  const API = (params.get("api") || cfg.apiUrl).replace(/\/+$/, "");
  const DATE_FMT = new Intl.DateTimeFormat("it-IT", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Rome" });
  function readJSON(key) { try { return JSON.parse(localStorage.getItem(key)); } catch (err) { return null; } }

  // Categorie del regolamento, dal numero della figura (II.x).
  // [chiave, colore, etichetta, descrizione, ultima figura della categoria]
  const KINDS = [
    ["danger", "#e07b00", "Pericolo", "Curve, strettoie, attraversamenti e altri pericoli", 35],
    ["priority", "#7c3aed", "Precedenza", "Stop, dare precedenza e diritto di precedenza", 45],
    ["ban", "#d11f2f", "Divieto", "Divieti di transito, limiti di velocità, divieti di sosta", 75],
    ["parking", "#0891b2", "Sosta", "Parcheggi, passi carrabili e sosta riservata", 79],
    ["duty", "#1d5fd1", "Obbligo", "Direzioni obbligatorie, rotatorie, percorsi pedonali e ciclabili", 99],
    ["info", "#15803d", "Indicazione", "Direzioni, località, servizi e zone", Infinity],
    ["other", "#64748b", "Altro", "Pannelli integrativi da soli, segnali senza codice italiano"],
  ];
  const KIND = Object.fromEntries(KINDS.map(([k, color, name, desc]) => [k, { color, name, desc }]));
  const ALL = KINDS.map(([k]) => k);

  // Valori di traffic_sign senza codice, i più comuni in Italia: figura corrispondente.
  // Si confrontano in minuscolo e senza "IT:".
  const HUMAN = {
    maxspeed: "II.50", stop: "II.37", give_way: "II.36", no_entry: "II.47", overtaking: "II.48", hazard: "II.35",
    maxheight: "II.66", maxweight: "II.68", maxwidth: "II.65", minspeed: "II.85", city_limit: "II.273",
    yield: "II.36", roundabout: "II.84", no_exit: "II.309", pedestrian_crossing: "II.303", motorroad: "II.314",
    "divieto di sosta": "II.74", "divieto di fermata": "II.75", "senso unico parallelo": "II.348", "senso unico frontale": "II.349",
    "strada deformata": "II.1", "altri pericoli": "II.35", "nome strada": "II.291", "senso vietato": "II.47", "divieto di transito": "II.46", "strada senza uscita": "II.309",
    "percorso pedonale": "II.88", "pista ciclabile": "II.90", "fine pista ciclabile": "II.91",
    "percorso pedonale e ciclabile": "II.92b", "fine percorso pedonale e ciclabile": "II.93b",
  };
  // Se il codice non porta il valore tra parentesi, si legge da questo tag.
  const VALUE_TAG = { "II.50": "maxspeed", "II.65": "maxwidth", "II.66": "maxheight", "II.68": "maxweight", "II.85": "minspeed", "II.273": "name", "II.291": "name" };
  // Nomi dei valori che non hanno una figura.
  const LABEL = { yes: "Segnale non specificato", it: "Segnale non specificato", no: "Nessun segnale", variable_message: "Pannello a messaggio variabile", no_swimming: "Divieto di balneazione" };
  const plain = (text) => text.replace(/^IT:/i, "").trim().toLowerCase();

  // "IT:II.50[50],MII.3;IT:II.48" -> [{ code, value }]. Dopo una virgola il paese è sottinteso.
  // "roundabout" da solo è l'obbligo di rotatoria, come accanto a "yield" agli ingressi.
  function parseSigns(tags) {
    const signs = [];
    for (const part of String(tags.traffic_sign).split(/[;,](?![^[]*\])/)) {
      const text = part.trim(), m = text.match(/^(?:IT:)?((?:II|MII|VTP)\.[^[\]]+?)\s*(?:\[(.*)\])?$/i);
      let code = m ? m[1] : HUMAN[plain(text)];
      if (code === "II.273" && tags.city_limit === "end") code = "II.274";
      if (code) signs.push({ code, value: m?.[2]?.trim() || tags[VALUE_TAG[code]]?.trim() || null });
      else if (text) signs.push({ code: null, value: null, text });
    }
    return signs;
  }
  function kindOf(code) {
    const n = code?.match(/^II\.(\d+)/i)?.[1];
    return n ? KINDS.find((k) => +n <= k[4])[0] : "other";
  }
  // I pannelli integrativi contano solo se non accompagnano un segnale.
  function kindsOf(signs) {
    const kinds = [...new Set(signs.map((s) => kindOf(s.code)))];
    const main = kinds.filter((k) => k !== "other");
    return main.length ? main : ["other"];
  }

  // ---------------------------------------------------------------- filtri e legenda
  const enabled = new Set((readJSON("sg-filters") || ALL).filter((k) => ALL.includes(k)));
  let rotate = readJSON("sg-rotate") !== false;
  const legendEl = document.getElementById("legend");
  const items = {};
  function legendItem(html, on, onClick, isSwitch) { // isSwitch: un'impostazione, non una categoria
    const b = document.createElement("button");
    b.type = "button";
    b.className = isSwitch ? "lg-item lg-switch" : "lg-item";
    if (isSwitch) b.setAttribute("role", "switch");
    b.setAttribute(isSwitch ? "aria-checked" : "aria-pressed", String(on));
    b.innerHTML = html;
    b.addEventListener("click", () => onClick(b));
    legendEl.append(b);
    return b;
  }
  legendEl.innerHTML = '<h2 class="lg-title">Segnali <span class="lg-scope"></span></h2>';
  const scopeEl = legendEl.querySelector(".lg-scope");
  for (const [k, color, name, desc] of KINDS) {
    items[k] = legendItem(`<span class="swatch" style="background:${color}"></span><span class="name">${name}</span><span class="lg-n"></span><span class="tip">${desc}</span>`,
      enabled.has(k), (b) => {
        enabled.has(k) ? enabled.delete(k) : enabled.add(k);
        b.setAttribute("aria-pressed", String(enabled.has(k)));
        filtersChanged();
      });
  }
  function filtersChanged() {
    localStorage.setItem("sg-filters", JSON.stringify([...enabled]));
    UI.setFiltered(enabled.size < ALL.length, () => {
      for (const k of ALL) { enabled.add(k); items[k].setAttribute("aria-pressed", "true"); }
      filtersChanged();
    });
    render();
  }
  const title = document.createElement("h2");
  title.className = "lg-title";
  title.textContent = "Figure";
  legendEl.append(title);
  legendItem(`<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.5-5.8M20 3v4h-4"/></svg><span class="name">Ruota Secondo La Direzione</span>
    <span class="tip">Gira ogni segnale nel verso in cui è rivolto (tag direction). Disattivalo per leggerli tutti dritti</span>`, rotate, (b) => {
    rotate = !rotate;
    b.setAttribute("aria-checked", String(rotate));
    localStorage.setItem("sg-rotate", JSON.stringify(rotate));
    if (map.getLayer("signs")) map.setLayoutProperty("signs", "icon-rotate", rotateExpr());
  }, true);
  const rotateExpr = () => (rotate ? ["get", "rot"] : 0);

  // ---------------------------------------------------------------- mappa
  const DATA_ZOOM = 12;    // sotto questo zoom si vedono gli aggregati di tutta Italia
  const FIGURE_ZOOM = 14.5; // da qui in poi si vedono le figure al posto dei punti
  const map = UI.createMap(cfg);
  const empty = { type: "FeatureCollection", features: [] };
  const tiles = UI.tileLoader({
    zoom: 13,
    onChange: () => render(),
    async load(bbox) {
      const data = await UI.getJSON(`${API}/v1/signs?bbox=${bbox}`);
      return { truncated: data.truncated, features: data.features.map((f) => {
        const signs = parseSigns(f.properties.tags);
        return { id: f.id, at: f.geometry.coordinates, p: f.properties, signs, kinds: kindsOf(signs), rot: rotation(f.properties.tags.direction) };
      }) };
    },
  });

  // Direzione in gradi o punti cardinali. La figura si legge da davanti: con direzione
  // sud (180°) è dritta su una mappa orientata a nord. Senza direzione resta dritta.
  const COMPASS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
  function degrees(direction) {
    const i = COMPASS.indexOf(String(direction ?? "").toUpperCase());
    return i >= 0 ? i * 22.5 : parseFloat(direction);
  }
  const rotation = (direction) => { const d = degrees(direction); return Number.isFinite(d) ? d - 180 : 0; };

  // ---------------------------------------------------------------- figure
  // Un palo è un'immagine sola con i segnali impilati, disegnata quando serve.
  const RATIO = 2, WIDTH = 34;
  // Le figure con un numero hanno un valore di esempio (50, 30…): si copre e si scrive
  // quello vero. [forma, centro x, centro y, larghezza, altezza, sfondo, testo, corpo, unità]
  const VALUE = {
    "II.50": ["disc", 0.5, 0.5, 0.7, 0.7, "#fff", "#000", 0.42, ""],
    "II.65": ["rect", 0.5, 0.5, 0.48, 0.5, "#fff", "#000", 0.3, " m"],
    "II.66": ["rect", 0.5, 0.5, 0.64, 0.46, "#fff", "#000", 0.32, " m"],
    "II.68": ["rect", 0.5, 0.5, 0.66, 0.48, "#fff", "#000", 0.32, " t"],
    "II.85": ["disc", 0.5, 0.5, 0.84, 0.84, "#003f8a", "#fff", 0.44, ""],
    "II.273": ["rect", 0.5, 0.5, 0.92, 0.66, "#fff", "#000", 0.5, ""],
    "II.291": ["rect", 0.5, 0.5, 0.92, 0.66, "#fff", "#000", 0.5, ""],
    "II.312": ["rect", 0.5, 0.5, 0.84, 0.5, "#003f8a", "#fff", 0.44, ""],
    "II.323a": ["disc", 0.5, 0.615, 0.34, 0.34, "#fff", "#000", 0.2, ""],
    "MII.1": ["rect", 0.5, 0.5, 0.92, 0.72, "#fff", "#000", 0.6, ""],
    "MII.3": ["rect", 0.5, 0.5, 0.92, 0.72, "#fff", "#000", 0.6, ""],
  };
  // Una variante senza figura propria usa quella di base: MII.1a -> MII.1, II.4/b -> II.4.
  const baseCode = (code) => code.replace(/\/?[a-z]$/i, "");
  const NAMED = ["II.273", "II.291"]; // senza nome restano bianchi, gli altri mostrano "?"
  const figures = new Map(); // codice -> Promise<Image>, null se non ha una figura
  const noFigure = new Set();
  function figure(code) {
    if (!figures.has(code)) {
      figures.set(code, new Promise((resolve) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = async () => {
          const other = baseCode(code) !== code ? await figure(baseCode(code)) : null;
          if (!other) noFigure.add(code);
          resolve(other);
        };
        img.src = `images/IT/${encodeURIComponent(code)}.svg`;
      }));
    }
    return figures.get(code);
  }
  // Un segnale senza figura non si disegna: se il palo non ne ha altri è un punto grigio.
  const drawable = (signs) => signs.filter((s) => s.code && !noFigure.has(s.code));
  async function drawSigns(signs, width, ratio, plate = 1) { // plate: quanto sono più larghe le targhe con un nome
    const images = await Promise.all(signs.map((s) => figure(s.code)));
    if (images.includes(null)) return null;
    const parts = signs.map((s, i) => {
      const img = images[i], max = NAMED.includes(s.code) ? width * plate : width;
      return { ...s, img, max, h: img.naturalWidth ? Math.min(width * 1.6, (max * img.naturalHeight) / img.naturalWidth) : width };
    });
    const full = Math.max(...parts.map((p) => p.max)), gap = 2, c = document.createElement("canvas");
    c.width = Math.ceil(full * ratio);
    c.height = Math.ceil((parts.reduce((sum, p) => sum + p.h + gap, 0) - gap) * ratio);
    const g = c.getContext("2d", { willReadFrequently: true });
    g.scale(ratio, ratio);
    let y = 0;
    for (const { code, value, img, max, h } of parts) {
      const w = Math.min(max, (h * img.naturalWidth) / img.naturalHeight || max), x = (full - w) / 2;
      g.drawImage(img, x, y, w, h);
      const spec = VALUE[code] || (code && VALUE[baseCode(code)]);
      if (spec) { // si copre sempre il numero di esempio, anche quando il valore non è noto
        const text = value ?? (NAMED.includes(code) ? "" : "?");
        const [shape, cx, cy, pw, ph, back, front, size, unit] = spec;
        g.fillStyle = back;
        g.beginPath();
        if (shape === "disc") g.arc(x + cx * w, y + cy * h, (pw * w) / 2, 0, 2 * Math.PI);
        else g.rect(x + (cx - pw / 2) * w, y + (cy - ph / 2) * h, pw * w, ph * h);
        g.fill();
        g.fillStyle = front;
        g.font = `800 ${size * h}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
        g.textAlign = "center";
        g.textBaseline = "middle";
        g.fillText(/^[\d.,]+$/.test(text) ? text.replace(".", ",") + unit : text, x + cx * w, y + cy * h + size * h * 0.05, pw * w * 0.94);
      }
      y += h + gap;
    }
    return c;
  }
  const iconKey = (signs) => "sign|" + signs.map((s) => `${s.code || ""}[${s.value || ""}]`).join(";");
  const drawing = new Set();
  async function ensureIcon(key, signs) {
    if (map.hasImage(key) || drawing.has(key)) return;
    drawing.add(key);
    try {
      const c = await drawSigns(signs, WIDTH, RATIO, 2.2);
      if (c && !map.hasImage(key)) map.addImage(key, c.getContext("2d").getImageData(0, 0, c.width, c.height), { pixelRatio: RATIO });
    } finally {
      drawing.delete(key);
      if (!drawing.size) render();
    }
  }

  // ---------------------------------------------------------------- livelli
  map.on("style.load", () => { // anche dopo il passaggio alla mappa di base di riserva
    if (map.getSource("signs")) return render(); // le figure possono mancare nel nuovo stile
    map.addSource("signs", { type: "geojson", data: empty });
    map.addLayer({ id: "dots", type: "circle", source: "signs", maxzoom: FIGURE_ZOOM,
      paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 12, ["case", ["get", "plain"], 2.5, 3.5], 14.5, ["case", ["get", "plain"], 4, 7]], "circle-color": ["get", "color"],
               "circle-stroke-color": "#fff", "circle-stroke-width": ["interpolate", ["linear"], ["zoom"], 12, ["case", ["get", "plain"], 0.5, 0.8], 14.5, ["case", ["get", "plain"], 1, 1.5]] } });
    map.addLayer({ id: "plain", type: "circle", source: "signs", minzoom: FIGURE_ZOOM, filter: ["get", "plain"],
      paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 14.5, 4, 18, 6], "circle-color": ["get", "color"],
               "circle-stroke-color": "#fff", "circle-stroke-width": 1 } });
    map.addLayer({ id: "signs", type: "symbol", source: "signs", minzoom: FIGURE_ZOOM, filter: ["has", "icon"],
      layout: { "icon-image": ["get", "icon"], "icon-allow-overlap": true, "icon-ignore-placement": true,
                "icon-size": ["interpolate", ["linear"], ["zoom"], 14.5, 0.55, 17, 1, 20, 1.4],
                "icon-rotate": rotateExpr(), "icon-rotation-alignment": "map" } });
    render();
  });
  for (const layer of ["dots", "plain", "signs"]) {
    map.on("mouseenter", layer, () => (map.getCanvas().style.cursor = "pointer"));
    map.on("mouseleave", layer, () => (map.getCanvas().style.cursor = ""));
    map.on("click", layer, (e) => openSign(e.features[0].properties.id));
  }
  map.on("moveend", update);

  function update() {
    if (map.getZoom() >= DATA_ZOOM) return tiles.update();
    if (!overview) loadOverview();
    render();
  }

  let near = new Map(); // segnali scaricati nella vista, anche quelli nascosti dai filtri
  let linked = UI.linkedId; // segnale indicato nell'indirizzo, da aprire appena arriva
  function render() {
    const far = map.getZoom() < DATA_ZOOM;
    near = new Map(far ? [] : tiles.features().map((s) => [s.id, s]));
    let counts = overview?.counts;
    if (!far) {
      const b = map.getBounds();
      counts = {};
      for (const s of near.values()) if (b.contains(s.at)) for (const k of s.kinds) counts[k] = (counts[k] || 0) + 1;
    }
    scopeEl.textContent = !far ? "nella vista" : overview ? "in Italia" : "";
    for (const k of ALL) items[k].querySelector(".lg-n").textContent = counts ? UI.num(counts[k] || 0) : "";
    renderClusters(far && overview ? clustersAt(Math.floor(map.getZoom())) : []);

    const source = map.getSource("signs"); // manca finché la mappa di base non è pronta: gli anelli non la aspettano
    if (source) source.setData({ type: "FeatureCollection", features: signFeatures() });

    // state() elenca tutte le tile della vista: da lontano sono milioni e bloccano la pagina.
    const st = far ? null : tiles.state();
    const failed = far ? overviewError : st.failed;
    if (failed) UI.dataError(failed, update);
    else UI.notice(st?.truncated ? "Troppi segnali in questa zona: ne vedi solo una parte" : "");
    if (far ? overview : source && near.size) UI.drawn();
    UI.refreshObjects();
    if (linked && near.has(linked)) openSign(linked);
  }

  function signFeatures() {
    const figuresOn = map.getZoom() >= FIGURE_ZOOM, features = [];
    for (const s of near.values()) {
      const kind = s.kinds.find((k) => enabled.has(k));
      if (!kind) continue;
      const signs = drawable(s.signs), icon = iconKey(signs);
      const ready = signs.length && map.hasImage(icon);
      if (figuresOn && signs.length && !ready) ensureIcon(icon, signs);
      features.push({ type: "Feature", geometry: { type: "Point", coordinates: s.at },
        properties: { id: s.id, color: KIND[kind].color, rot: s.rot, plain: !signs.length, ...(ready ? { icon } : {}) } });
    }
    return features;
  }

  // ---------------------------------------------------------------- aggregati
  // Da lontano: i segnali di tutta Italia contati dall'API in celle di circa 5 km e
  // riuniti in anelli, con una fetta per categoria.
  let overview = null, overviewError = null, overviewLoading = false;
  async function loadOverview() {
    if (overviewLoading) return;
    overviewLoading = true;
    try {
      const { values, cells } = await UI.getJSON(`${API}/v1/overview`);
      const kinds = values.map((v) => kindsOf(parseSigns({ traffic_sign: v }))), counts = {};
      overview = { counts, cells: cells.map(([lon, lat, list]) => {
        const groups = []; // [categorie, numero di segnali]
        for (let i = 0; i < list.length; i += 2) {
          groups.push([kinds[list[i]], list[i + 1]]);
          for (const k of kinds[list[i]]) counts[k] = (counts[k] || 0) + list[i + 1];
        }
        const p = maplibregl.MercatorCoordinate.fromLngLat([lon, lat]);
        return { at: [lon, lat], x: p.x, y: p.y, groups };
      }) };
      overviewError = null;
    } catch (err) {
      console.error(err);
      overviewError = err;
    }
    overviewLoading = false;
    render();
  }
  const SPACING = 110; // distanza minima in px tra due anelli
  const radius = (total) => Math.round(21 + 7 * Math.log10(total + 1));
  // Ogni anello sta sulla sua cella più fitta, di solito una città: ingrandendo si
  // arriva dove i segnali ci sono. Cambia solo con lo zoom e i filtri, non spostandosi.
  let clusters = { key: "", list: [] };
  function clustersAt(zoom) {
    const key = `${zoom}|${ALL.filter((k) => enabled.has(k))}`;
    if (clusters.key === key && clusters.cells === overview.cells) return clusters.list;
    const world = 512 * 2 ** zoom, points = [], list = [];
    for (const c of overview.cells) {
      const counts = {};
      let total = 0;
      for (const [kinds, n] of c.groups) {
        const on = kinds.filter((k) => enabled.has(k));
        for (const k of on) counts[k] = (counts[k] || 0) + n;
        if (on.length) total += n;
      }
      if (total) points.push({ at: c.at, x: c.x * world, y: c.y * world, counts, total });
    }
    points.sort((a, b) => b.total - a.total);
    for (const p of points) {
      let host = null, best = SPACING ** 2;
      for (const h of list) {
        const d = (h.x - p.x) ** 2 + (h.y - p.y) ** 2;
        if (d < best) { best = d; host = h; }
      }
      if (!host) { list.push(p); continue; }
      host.total += p.total;
      for (const k in p.counts) host.counts[k] = (host.counts[k] || 0) + p.counts[k];
    }
    clusters = { key, cells: overview.cells, list };
    return list;
  }

  const markers = new Map(); // anello -> maplibregl.Marker
  let popup = null;
  function renderClusters(list) {
    const b = map.getBounds(), dx = (b.getEast() - b.getWest()) * 0.1, dy = (b.getNorth() - b.getSouth()) * 0.1;
    const shown = new Set(list.filter(({ at: [lon, lat] }) =>
      lon > b.getWest() - dx && lon < b.getEast() + dx && lat > b.getSouth() - dy && lat < b.getNorth() + dy));
    for (const [c, m] of markers) if (!shown.has(c)) { m.remove(); markers.delete(c); }
    if (popup && !markers.has(popup.cluster)) closePopup();
    for (const c of shown) {
      if (markers.has(c)) continue;
      const el = ringButton(c), label = el.getAttribute("aria-label");
      markers.set(c, new maplibregl.Marker({ element: el }).setLngLat(c.at).addTo(map));
      el.setAttribute("aria-label", label); // addTo() ci scrive "Map marker"
    }
  }
  function closePopup() { popup?.remove(); popup = null; }

  function ringButton(c) {
    const parts = ALL.filter((k) => c.counts[k]).map((k) => [k, c.counts[k]]);
    // Un palo con segnali di più categorie conta in ognuna: le fette si dividono la somma.
    const sum = parts.reduce((n, p) => n + p[1], 0), r = radius(c.total), width = Math.round(r * 0.3), mid = r - width / 2 - 1;
    const round = 2 * Math.PI * mid;
    let done = 0;
    const arcs = parts.map(([k, n]) => {
      const arc = `<circle cx="${r}" cy="${r}" r="${mid}" fill="none" stroke="${KIND[k].color}" stroke-width="${width}"
        stroke-dasharray="${(n / sum) * round} ${round}" stroke-dashoffset="${-done * round}" transform="rotate(-90 ${r} ${r})"/>`;
      done += n / sum;
      return arc;
    }).join("");
    const rows = parts.sort((a, b) => b[1] - a[1]);
    const el = document.createElement("button");
    el.type = "button";
    el.className = "pie";
    el.setAttribute("aria-label", `${UI.num(c.total)} ${c.total === 1 ? "segnale" : "segnali"}: ${rows.slice(0, 3).map(([k, n]) => `${KIND[k].name} ${UI.num(n)}`).join(", ")}. Ingrandisci`);
    el.innerHTML = `<svg width="${2 * r}" height="${2 * r}" viewBox="0 0 ${2 * r} ${2 * r}" aria-hidden="true"><circle cx="${r}" cy="${r}" r="${r}" class="bg"/>${arcs}
      <text x="50%" y="50%" text-anchor="middle" dominant-baseline="central" font-size="${Math.max(11, Math.round(r * 0.36))}">${UI.num(c.total)}</text></svg>`;
    el.addEventListener("click", (e) => {
      e.stopPropagation();
      closePopup();
      map.getCanvas().focus({ preventScroll: true }); // l'anello sparisce: da tastiera si continua dalla mappa
      map.easeTo({ center: c.at, zoom: map.getZoom() + 2 });
    });
    el.addEventListener("pointerenter", (e) => {
      if (e.pointerType !== "mouse" || !UI.HOVER.matches) return; // al tocco: solo ingrandimento
      closePopup();
      popup = new maplibregl.Popup({ closeButton: false, offset: r + 4, className: "pie-popup" }).setLngLat(c.at)
        .setHTML(`<div class="pie-details"><b>${UI.num(c.total)} ${c.total === 1 ? "segnale" : "segnali"}</b><table>${rows.map(([k, n]) =>
          `<tr><td><span class="sw" style="background:${KIND[k].color}"></span>${KIND[k].name}</td><td class="n">${UI.num(n)}</td></tr>`).join("")}</table>
          <div class="hint">Clic per ingrandire</div></div>`).addTo(map);
      popup.cluster = c;
    });
    el.addEventListener("pointerleave", closePopup);
    return el;
  }

  // ---------------------------------------------------------------- dettagli
  let names = {};
  fetch("data/IT-names.json").then((r) => r.json()).then((n) => { names = n; UI.refreshObjects(); }).catch((err) => console.warn("Nomi dei segnali non disponibili", err));
  const signName = (s) => {
    const n = names[s.code] || (s.code && names[baseCode(s.code)]) || (s.text && LABEL[plain(s.text)]);
    return capitals(n || (s.code ? `Segnale ${s.code}` : "Segnale senza codice italiano"));
  };
  // Maiuscole come nelle altre etichette del sito.
  const capitals = (text) => text.replace(/(^|[\s("])\p{L}/gu, (c) => c.toUpperCase());
  const poleName = (s) => (s.signs.length === 1 ? signName(s.signs[0]) : `${s.signs.length} Segnali Sullo Stesso Palo`);

  // Quello che il mappatore ha scritto a parole: spesso è l'unica descrizione del segnale.
  const NOTES = ["description", "comment", "inscription", "note"];
  const notesOf = (tags) => [...new Set(NOTES.map((k) => tags[`${k}:it`] || tags[k]).filter(Boolean))];
  // Righe dei segnali di un palo. Con un segnale solo il nome è già nel titolo.
  function signList(signs) {
    const one = signs.length === 1;
    if (one && !signs[0].code && LABEL[plain(signs[0].text)]) return "";
    return `<ul class="sign-list">${signs.map((x) => `<li><span class="figure"></span><span>${one ? "" : `<b>${esc(signName(x))}</b>`}
        <span class="muted">${x.code ? `Figura ${esc(x.code)}` : esc(x.text)}${x.value ? ` · valore ${esc(x.value)}` : ""}</span></span></li>`).join("")}</ul>`;
  }

  function openSign(id) {
    const s = near.get(id);
    if (!s) return;
    linked = null;
    const { osm_type: type, osm_id: num, tags, version } = s.p;
    const toFix = tags.fixme || s.signs.some((x) => !x.code); // il pulsante è colorato solo se c'è da fare
    const dir = degrees(tags.direction);
    const facing = Number.isFinite(dir) ? `Rivolto verso ${["nord", "nord-est", "est", "sud-est", "sud", "sud-ovest", "ovest", "nord-ovest"][((Math.round(dir / 45) % 8) + 8) % 8]} (${UI.num(dir)}°)` : "Direzione non indicata";
    UI.openDetails(s.at, null, id).setHTML(`<div class="popup">
      <h2>${esc(poleName(s))}</h2>
      <div class="badges">${s.kinds.map((k) => UI.badge(KIND[k].name, KIND[k].color)).join("")}</div>
      ${notesOf(tags).map((t) => `<p class="sign-note">“${esc(t)}”</p>`).join("")}
      ${signList(s.signs)}
      <p class="muted">${facing}</p>
      <div class="links"><a href="https://www.openstreetmap.org/${type}/${num}" target="_blank" rel="noopener">OSM ${type}/${num}</a></div>
      ${UI.editButtons(type, num, s.at, { comment: "Segnali stradali", hashtags: "#segnali" }, { plain: !toFix })}
      ${UI.tagsTable(tags, true)}
      <div class="muted small-note">Versione ${UI.num(version)} su OSM</div></div>`);
    document.querySelectorAll(".sign-list .figure").forEach(async (el, i) => {
      const [sign] = drawable([s.signs[i]]);
      el.append((sign && await drawSigns([sign], 64, 2)) || Object.assign(document.createElement("i"), { className: "no-figure" }));
    });
  }

  // ---------------------------------------------------------------- elenco dei segnali nella vista
  // La stessa cosa della mappa, per chi usa la tastiera o un lettore di schermo.
  const LIST_MAX = 50;
  const thumbs = new Map(); // figure di un palo -> immagine, "" se non si può disegnare
  let thumbsPending = 0;
  function thumb(signs) {
    const key = iconKey(signs);
    if (!thumbs.has(key)) {
      thumbs.set(key, "");
      thumbsPending++;
      drawSigns(signs, 26, 2).then((c) => { if (c) thumbs.set(key, c.toDataURL()); }).finally(() => { if (!--thumbsPending) UI.refreshObjects(); });
    }
    return thumbs.get(key);
  }
  function listRow(s) {
    const first = drawable(s.signs)[0], src = first && thumb([first]);
    const values = s.signs.map((x) => x.value).filter(Boolean);
    const names = s.signs.length > 1 ? s.signs.map(signName) : [];
    return { id: s.id, at: s.at, title: poleName(s), color: src ? undefined : KIND[s.kinds[0]].color,
      before: src ? `<img class="row-sign" src="${src}" alt="">` : undefined,
      sub: [...names, ...values, ...notesOf(s.p.tags).slice(0, 1), ...s.kinds.map((k) => KIND[k].name)].join(" · ") };
  }
  UI.setObjects({
    title: "Segnali nella vista",
    rows() {
      if (map.getZoom() < DATA_ZOOM) return "Avvicinati per vedere i singoli segnali";
      const b = map.getBounds(), c = map.getCenter();
      const all = [...near.values()].filter((s) => b.contains(s.at) && s.kinds.some((k) => enabled.has(k)))
        .map((s) => [c.distanceTo(new maplibregl.LngLat(...s.at)), s]).sort((x, y) => x[0] - y[0]);
      return { rows: all.slice(0, LIST_MAX).map(([, s]) => listRow(s)), total: all.length };
    },
    open: (row) => openSign(row.id),
  });

  // ---------------------------------------------------------------- stato dei dati
  async function loadStatus() {
    try {
      const { osm } = await UI.getJSON(`${API}/v1/status`);
      const at = osm?.data_timestamp ? new Date(osm.data_timestamp) : null;
      const ready = osm?.feed_status === "ready";
      const fresh = ready && at && Date.now() - at < 60 * 60 * 1000;
      UI.setStatus(fresh ? "ok" : "updating", fresh ? "Dati aggiornati" : ready ? "Aggiornamento dei dati OSM in corso" : "Importazione dei dati OSM in corso",
        `<div>Dati OSM aggiornati al: ${at ? DATE_FMT.format(at) : "n/d"}</div>`);
    } catch (err) {
      UI.setStatus("bad", "API non raggiungibile", `<div>${esc(API)}</div>`);
    }
  }
  filtersChanged();
  loadStatus();
  update();
  setInterval(loadStatus, 5 * 60 * 1000);
})();
