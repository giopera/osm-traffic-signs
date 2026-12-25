/* Segnali: i segnali stradali italiani di OpenStreetMap, con figura e direzione.
   Plain JS + MapLibre, nessun passaggio di build. L'interfaccia comune è in ui.js. */
(function () {
  "use strict";

  const { esc } = UI;
  const cfg = window.SIGNS_CONFIG;
  const params = new URLSearchParams(location.search);
  const API = (params.get("api") || cfg.apiUrl).replace(/\/+$/, "");
  const NUM = new Intl.NumberFormat("it-IT");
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
    no_exit: "II.309", pedestrian_crossing: "II.303", motorroad: "II.314",
    "nome strada": "II.291", "senso vietato": "II.47", "divieto di transito": "II.46", "strada senza uscita": "II.309",
    "percorso pedonale": "II.88", "pista ciclabile": "II.90", "fine pista ciclabile": "II.91",
    "percorso pedonale e ciclabile": "II.92b", "fine percorso pedonale e ciclabile": "II.93b",
  };
  // Se il codice non porta il valore tra parentesi, si legge da questo tag.
  const VALUE_TAG = { "II.50": "maxspeed", "II.65": "maxwidth", "II.66": "maxheight", "II.68": "maxweight", "II.85": "minspeed", "II.273": "name", "II.291": "name" };
  // Nomi dei valori che non hanno una figura.
  const LABEL = { yes: "Segnale non specificato", it: "Segnale non specificato", variable_message: "Pannello a messaggio variabile", no_swimming: "Divieto di balneazione" };
  const plain = (text) => text.replace(/^IT:/i, "").trim().toLowerCase();

  // "IT:II.50[50],MII.3;IT:II.48" -> [{ code, value }]. Dopo una virgola il paese è sottinteso.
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
  function legendItem(html, pressed, onClick) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "lg-item";
    b.setAttribute("aria-pressed", String(pressed));
    b.innerHTML = html;
    b.addEventListener("click", () => onClick(b));
    legendEl.append(b);
    return b;
  }
  legendEl.innerHTML = '<div class="lg-title">Segnali nella vista</div>';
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
  const title = document.createElement("div");
  title.className = "lg-title";
  title.textContent = "Figure";
  legendEl.append(title);
  legendItem(`<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.5-5.8M20 3v4h-4"/></svg><span class="name">Ruota secondo la direzione</span>
    <span class="tip">Gira ogni segnale nel verso in cui è rivolto (tag direction). Disattivalo per leggerli tutti dritti</span>`, rotate, (b) => {
    rotate = !rotate;
    b.setAttribute("aria-pressed", String(rotate));
    localStorage.setItem("sg-rotate", JSON.stringify(rotate));
    if (map.getLayer("signs")) map.setLayoutProperty("signs", "icon-rotate", rotateExpr());
  });
  const rotateExpr = () => (rotate ? ["get", "rot"] : 0);

  // ---------------------------------------------------------------- mappa
  const DATA_ZOOM = 12;    // sotto questo zoom i segnali sono troppi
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
  const figures = new Map(); // codice -> Promise<Image>
  function figure(code) {
    if (!figures.has(code)) {
      figures.set(code, new Promise((resolve) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => resolve(code === "unknown" ? null : figure(baseCode(code) !== code ? baseCode(code) : "unknown"));
        img.src = `images/IT/${encodeURIComponent(code)}.svg`;
      }));
    }
    return figures.get(code);
  }
  async function drawSigns(signs, width, ratio, plate = 1) { // plate: quanto sono più larghe le targhe con un nome
    const parts = await Promise.all(signs.map(async (s) => {
      const img = await figure(s.code || "unknown");
      const max = NAMED.includes(s.code) ? width * plate : width;
      return { ...s, img, max, h: img?.naturalWidth ? Math.min(width * 1.6, (max * img.naturalHeight) / img.naturalWidth) : width };
    }));
    const full = Math.max(...parts.map((p) => p.max)), gap = 2, c = document.createElement("canvas");
    c.width = Math.ceil(full * ratio);
    c.height = Math.ceil((parts.reduce((sum, p) => sum + p.h + gap, 0) - gap) * ratio);
    const g = c.getContext("2d", { willReadFrequently: true });
    g.scale(ratio, ratio);
    let y = 0;
    for (const { code, value, img, max, h } of parts) {
      if (img) {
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
      if (!map.hasImage(key)) map.addImage(key, c.getContext("2d").getImageData(0, 0, c.width, c.height), { pixelRatio: RATIO });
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
      paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 12, 3.5, 14.5, 7], "circle-color": ["get", "color"],
               "circle-stroke-color": "#fff", "circle-stroke-width": ["interpolate", ["linear"], ["zoom"], 12, 0.8, 14.5, 1.5] } });
    map.addLayer({ id: "signs", type: "symbol", source: "signs", minzoom: FIGURE_ZOOM,
      layout: { "icon-image": ["get", "icon"], "icon-allow-overlap": true, "icon-ignore-placement": true,
                "icon-size": ["interpolate", ["linear"], ["zoom"], 14.5, 0.55, 17, 1, 20, 1.4],
                "icon-rotate": rotateExpr(), "icon-rotation-alignment": "map" } });
    render();
  });
  for (const layer of ["dots", "signs"]) {
    map.on("mouseenter", layer, () => (map.getCanvas().style.cursor = "pointer"));
    map.on("mouseleave", layer, () => (map.getCanvas().style.cursor = ""));
    map.on("click", layer, (e) => openSign(e.features[0].properties.id));
  }
  map.on("moveend", update);
  map.on("load", update);

  function update() {
    if (map.getZoom() >= DATA_ZOOM) tiles.update(); else render();
  }

  let shown = new Map();
  function render() {
    if (!map.getSource("signs")) return;
    const near = map.getZoom() >= DATA_ZOOM;
    const all = near ? tiles.features() : [];
    const b = map.getBounds(), counts = {};
    shown = new Map();
    for (const s of all) {
      if (b.contains(s.at)) for (const k of s.kinds) counts[k] = (counts[k] || 0) + 1;
      if (s.kinds.some((k) => enabled.has(k))) shown.set(s.id, s);
    }
    for (const k of ALL) items[k].querySelector(".lg-n").textContent = near ? NUM.format(counts[k] || 0) : "";
    const figuresOn = map.getZoom() >= FIGURE_ZOOM;
    map.getSource("signs").setData({ type: "FeatureCollection", features: [...shown.values()].map((s) => {
      const icon = iconKey(s.signs);
      const ready = map.hasImage(icon);
      if (figuresOn && !ready) ensureIcon(icon, s.signs);
      return { type: "Feature", geometry: { type: "Point", coordinates: s.at },
        properties: { id: s.id, color: KIND[s.kinds.find((k) => enabled.has(k))].color, rot: s.rot, ...(ready ? { icon } : {}) } };
    }) });
    // state() elenca tutte le tile della vista: da lontano sono milioni e bloccano la pagina.
    const st = near ? tiles.state() : null;
    if (!near) UI.notice("Avvicinati a una zona per vedere i segnali", "Ingrandisci", () => map.easeTo({ zoom: 13 }));
    else if (st.failed) UI.notice(UI.errorText(st.failed), "Riprova", update);
    else if (st.truncated) UI.notice("Troppi segnali in questa zona: ne vedi solo una parte");
    else UI.notice("");
  }

  // ---------------------------------------------------------------- dettagli
  let names = {};
  fetch("data/IT-names.json").then((r) => r.json()).then((n) => (names = n)).catch((err) => console.warn("Nomi dei segnali non disponibili", err));
  const signName = (s) => {
    const n = names[s.code] || (s.code && names[baseCode(s.code)]) || (s.text && LABEL[plain(s.text)]);
    return n ? n[0].toUpperCase() + n.slice(1) : s.code ? `Segnale ${s.code}` : "Segnale senza codice italiano";
  };

  function openSign(id) {
    const s = shown.get(id);
    if (!s) return;
    const { osm_type: type, osm_id: num, tags, version } = s.p;
    const dir = degrees(tags.direction);
    const facing = Number.isFinite(dir) ? `Rivolto verso ${["nord", "nord-est", "est", "sud-est", "sud", "sud-ovest", "ovest", "nord-ovest"][((Math.round(dir / 45) % 8) + 8) % 8]} (${NUM.format(dir)}°)` : "Direzione non indicata";
    UI.openDetails(s.at).setHTML(`<div class="popup">
      <h3>${s.signs.length === 1 ? esc(signName(s.signs[0])) : `${s.signs.length} segnali sullo stesso palo`}</h3>
      <div class="badges">${s.kinds.map((k) => `<span class="badge" style="background:${KIND[k].color}">${KIND[k].name}</span>`).join("")}</div>
      <ul class="sign-list">${s.signs.map((x) => `<li><span class="figure"></span><span><b>${esc(signName(x))}</b>
        <span class="muted">${x.code ? `Figura ${esc(x.code)}` : esc(x.text)}${x.value ? ` · valore ${esc(x.value)}` : ""}</span></span></li>`).join("")}</ul>
      <p class="muted">${facing}</p>
      <div class="links"><a href="https://www.openstreetmap.org/${type}/${num}" target="_blank" rel="noopener">OSM ${type}/${num}</a></div>
      ${UI.editButtons(type, num, s.at, { comment: "Segnali stradali", hashtags: "#segnali" })}
      ${UI.tagsTable(tags, true)}
      <div class="muted small-note">Versione ${NUM.format(version)} su OSM</div></div>`);
    document.querySelectorAll(".sign-list .figure").forEach(async (el, i) => el.append(await drawSigns([s.signs[i]], 64, 2)));
  }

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
  setInterval(loadStatus, 5 * 60 * 1000);
})();
