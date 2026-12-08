// Magazzino dentro Inventario (dic 2026). Prima era la pagina separata
// /magazzino; l'utente non voleva una pagina esterna, quindi ora è un modulo
// del gestionale che disegna dentro #warehouse-mz, nelle schede di Inventario:
//   «Campate»               home (campate + cerca) → campata → bobine uguali / pezzo
//   «Carico container»      carico per righe, senza etichette sulle bobine intere
//   «Campate ed etichette»  crea/rinomina/togli campate, PDF delle etichette
// Dati da /api/magazzino (lib/magazzino.js), riletti ogni 4 secondi solo
// mentre il modulo è aperto. Le rotte sono interne (niente hash: l'hash del
// gestionale è la pagina). Le etichette già stampate puntano a
// /magazzino#c-<campata>: quella pagina rimanda qui (?view=warehouse&mz=...).

const API = "/api/magazzino";
const LOAD_MAX = 1000;
// Misura minima di vendita 2 × 0,5 m: sotto, il residuo serve per i campioni
// (gli sfridi non si buttano quasi mai: detto dall'utente il 2 dic 2026).
export const MIN_SALE_LENGTH = 0.5;
export const isForSamples = (type, length) => type === "residuo" && Number(length) < MIN_SALE_LENGTH - 0.001;

const LIBS = {
  qr: {
    src: "https://cdnjs.cloudflare.com/ajax/libs/qrcode-generator/1.4.4/qrcode.min.js",
    integrity: "sha512-ZDSPMa/JM1D+7kdg2x3BsruQ6T/JpJo3jWDWkCZsP+5yVyp1KfESqLI+7RqB5k24F7p2cV7i2YHh/890y6P6Sw==",
    ready: () => Boolean(window.qrcode),
  },
  // Lettore dei QR per «Inquadra» sui telefoni che non ne hanno uno (iPhone):
  // si scarica solo al primo tocco. Su cdnjs non c'è, quindi jsDelivr.
  jsqr: {
    src: "https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.js",
    integrity: "sha256-vEDIoVGWI2sjFNsIVvcsoLSZgM1UE7jIUqc0n1/uCFk=",
    ready: () => typeof window.jsQR === "function",
  },
  pdf: {
    src: "https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js",
    integrity: "sha512-qZvrmS2ekKPF2mSznTQsxqPgnpkI4DNTlrdUmTzrDgektczlKNRRhy5X5AAOnx5S09ydFYWWNSfcEqDTTHgtNA==",
    ready: () => Boolean(window.jspdf),
  },
};
const libLoads = {};
function loadLib(name) {
  const lib = LIBS[name];
  if (lib.ready()) return Promise.resolve(true);
  if (libLoads[name]) return libLoads[name];
  libLoads[name] = new Promise((resolve) => {
    const tag = document.createElement("script");
    tag.src = lib.src;
    tag.integrity = lib.integrity;
    tag.crossOrigin = "anonymous";
    tag.referrerPolicy = "no-referrer";
    tag.onload = () => resolve(lib.ready());
    tag.onerror = () => { libLoads[name] = null; resolve(false); };
    document.head.appendChild(tag);
  });
  return libLoads[name];
}

const nf = new Intl.NumberFormat("it-IT", { maximumFractionDigits: 2 });
const f = (n) => nf.format(Math.round((Number(n) || 0) * 100) / 100);
const dims = (p) => `${f(p.w)} × ${f(p.l)} m`;
const sqm = (p) => `${f(p.w * p.l)} mq`;
// Metri quadri per i totali: interi da 10 in su, un decimale sotto.
const mqTxt = (v) => f(v >= 10 ? Math.round(v) : Math.round(v * 10) / 10);
const num = (v) => { const n = parseFloat(String(v ?? "").replace(",", ".")); return Number.isFinite(n) ? n : NaN; };
const int = (v) => { const n = num(v); return Number.isFinite(n) && Math.abs(n - Math.round(n)) < 1e-9 ? Math.round(n) : NaN; };
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const stamp = (iso) => { const d = new Date(iso); if (Number.isNaN(d.getTime())) return ""; return `${d.toLocaleDateString("it-IT", { day: "2-digit", month: "2-digit" })} ${d.toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit" })}`; };
const day = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? "—" : d.toLocaleDateString("it-IT", { day: "2-digit", month: "2-digit", year: "numeric" }); };
const pl = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const none = (t) => `<p class="mz-small mz-muted">${t}</p>`;
const typeName = (p) => (p.type === "residuo" ? "Residuo" : p.type === "taglio" ? "Taglio" : "Bobina intera");
const byLabel = (a, b) => a.product.localeCompare(b.product, "it") || a.w - b.w || a.l - b.l;
const forSamples = (p) => isForSamples(p.type, p.l);
const samplesChip = (p) => (forSamples(p) ? `<span class="mz-chip mz-st-campioni">per campioni</span>` : "");
const pill = (p) => (p.state === "impegnato"
  ? `<span class="mz-chip mz-st-impegnato">${p.order ? `impegnato #${esc(p.order)}` : "impegnato"}</span>`
  : `<span class="mz-chip mz-st-disponibile">disponibile</span>`);
// Link interno: resta un <a> (tastiera, tasto centrale) ma non cambia l'hash.
const goLink = (route, cls, inner, extra = "") => `<a class="${cls}" href="#warehouse" data-mz-go="${esc(route)}"${extra}>${inner}</a>`;
const SCAN_ICON = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M7 12h10"/></svg>`;
export const bayLabelUrl = (id) => `${window.location.origin}/magazzino#c-${id}`;
// Etichette dei residui (dic 2026): codici R10001, R10002… stampati vuoti;
// il QR apre /magazzino#r-<codice>. Codice libero = si sceglie a quale residuo
// attaccarlo; codice già attaccato = si apre il residuo.
export const residueLabelUrl = (code) => `${window.location.origin}/magazzino#r-${code}`;
// Cosa aprire dopo aver inquadrato un QR (dic 2026): le etichette delle
// campate (…/magazzino#c-A1), quelle dei residui (…/magazzino#r-R10001) o un
// codice R scritto da solo. Altro (link di altri siti, prova-rotoli) → "".
export function routeFromScan(text) {
  const raw = String(text ?? "").trim();
  if (!raw || raw.length > 300) return "";
  const bare = normalizeResidueCode(raw);
  if (bare) return `r-${bare}`;
  let url;
  try { url = new URL(raw); } catch { return ""; }
  if (!/^https?:$/.test(url.protocol) || !/^\/magazzino\/?$/.test(url.pathname)) return "";
  const hash = decodeURIComponent(url.hash.replace(/^#/, ""));
  const bay = /^c-([A-Za-z0-9_-]{1,12})$/.exec(hash);
  if (bay) return `c-${bay[1].toUpperCase()}`;
  const res = /^r-(.+)$/.exec(hash);
  const code = res ? normalizeResidueCode(res[1]) : "";
  return code ? `r-${code}` : "";
}
// Come normalizeResidueCode in lib/magazzino.js: «r10001», «10001» → «R10001».
export function normalizeResidueCode(value) {
  const raw = String(value ?? "").toUpperCase().replace(/\s+/g, "");
  const code = /^\d{5}$/.test(raw) ? `R${raw}` : raw;
  return /^R\d{5}$/.test(code) ? code : "";
}
export const codeRange = (from, count) => { const n = Number(String(from).slice(1)); return Array.from({ length: count }, (_, i) => `R${String(n + i).padStart(5, "0")}`); };
const FIRST_CODE = 10001;
// Fogli A4 di etichette adesive (mm). Misure dei fogli più diffusi
// (compatibili Avery/Herma), che si trovano anche in poliestere per laser.
// Le piccole hanno un QR di 28 mm: si inquadra solo da vicino (detto
// dall'utente il 3 dic 2026). Le grandi (QR 74 mm) si leggono da un metro.
// Attorno al QR resta sempre un bordo bianco di almeno 4 quadratini.
export const LABEL_FORMATS = {
  big: { label: "Grandi", note: "4 per foglio · 99,1 × 139 mm (tipo L7169)", cols: 2, rows: 2, w: 99.1, h: 139, x0: 4.65, y0: 9.5, dx: 101.6, dy: 139, qr: 74, reach: "circa 1 metro" },
  mid: { label: "Medie", note: "8 per foglio · 99,1 × 67,7 mm (tipo L7165)", cols: 2, rows: 4, w: 99.1, h: 67.7, x0: 4.65, y0: 13.1, dx: 101.6, dy: 67.7, qr: 52, reach: "circa 60 cm" },
  small: { label: "Piccole", note: "21 per foglio · 63,5 × 38,1 mm (tipo L7160)", cols: 3, rows: 7, w: 63.5, h: 38.1, x0: 7.21, y0: 15.15, dx: 66.04, dy: 38.1, qr: 28, reach: "circa 30 cm" },
};
export const perSheet = (F) => F.cols * F.rows;
const LAB_FMT_KEY = "mz-label-format";
const savedLabelFormat = () => { try { const v = localStorage.getItem(LAB_FMT_KEY); return LABEL_FORMATS[v] ? v : "big"; } catch { return "big"; } };
// Sul tubo di un residuo l'etichetta si inquadra da vicino: piccole o medie.
export const RESIDUE_LABEL_FORMATS = ["small", "mid"];
const LAB_RES_FMT_KEY = "mz-res-label-format";
const savedResFormat = () => { try { const v = localStorage.getItem(LAB_RES_FMT_KEY); return RESIDUE_LABEL_FORMATS.includes(v) ? v : "small"; } catch { return "small"; } };
// Ultima campata aperta (anche inquadrandone l'etichetta): quando subito dopo
// si inquadra un'etichetta libera, i residui di quella campata vengono prima.
const LAST_BAY_KEY = "mz-last-bay";
const rememberBay = (id) => { try { localStorage.setItem(LAST_BAY_KEY, JSON.stringify({ id, at: Date.now() })); } catch {} };
const recentBay = () => { try { const x = JSON.parse(localStorage.getItem(LAST_BAY_KEY) || "null"); return x && Date.now() - Number(x.at) < 30 * 60 * 1000 ? String(x.id || "") : ""; } catch { return ""; } };
// Scheda di Inventario a cui appartiene una rotta del modulo.
export const magazzinoTabOf = (route = "") => (route === "carico" ? "carico" : route === "campate" ? "etichette" : "magazzino");
// Rotta della scheda di un modello (il nome del prodotto, codificato).
export const modelRoute = (key) => `m-${encodeURIComponent(String(key || ""))}`;
const modelKeyOf = (route) => { try { return decodeURIComponent(String(route).slice(2)); } catch { return String(route).slice(2); } };

// Campate di una parete, come le contano in magazzino: una lettera per campata
// (da sinistra a destra) e il numero è il piano contato dal basso, 1 = sotto.
// Esempio: 6 campate «sotto e sopra» dalla A → A1 A2, B1 B2 … F1 F2.
export const FLOOR_NAMES = { 1: [""], 2: ["sotto", "sopra"], 3: ["sotto", "in mezzo", "sopra"] };
const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const FLOOR_WORDS = new Set(Object.values(FLOOR_NAMES).flat().filter(Boolean));
export function nextFreeLetter(ids = []) {
  const used = new Set([...ids].map((id) => (/^([A-Z])\d/.exec(String(id)) || [])[1]).filter(Boolean));
  return [...LETTERS].find((l) => !used.has(l)) || "";
}
export function wallBays({ wall = "", count = "", letter = "", floors = 2 } = {}, ids = []) {
  const name = String(wall).trim().replace(/\s+/g, " ").slice(0, 40);
  const free = nextFreeLetter(ids);
  const first = String(letter).trim().toUpperCase() || free;
  const fl = FLOOR_NAMES[Number(floors)] ? Number(floors) : 2;
  const countText = String(count).trim();
  const n = /^\d{1,2}$/.test(countText) ? Number(countText) : 0;
  const start = LETTERS.indexOf(first);
  const out = { name, first, free, floors: fl, count: n, list: [], dup: [], error: "" };
  if (!/^[A-Z]$/.test(first)) { out.error = "La prima lettera va dalla A alla Z."; return out; }
  if (!countText) return out;
  if (!(n >= 1 && n <= 26)) { out.error = "Campate: da 1 a 26."; return out; }
  if (start + n > 26) { out.error = `Le lettere finiscono alla Z: partendo dalla ${first} al massimo ${26 - start} ${26 - start === 1 ? "campata" : "campate"}.`; return out; }
  const have = new Set(ids);
  for (let c = 0; c < n; c += 1) {
    const L = LETTERS[start + c];
    for (let f = 1; f <= fl; f += 1) {
      out.list.push({ id: `${L}${f}`, name: `${name || "Parete"} · campata ${c + 1}`, note: FLOOR_NAMES[fl][f - 1], letter: L, campata: c + 1, floor: f });
    }
  }
  out.dup = out.list.filter((b) => have.has(b.id)).map((b) => b.id);
  if (out.dup.length) out.error = `Ci sono già: ${out.dup.slice(0, 6).join(", ")}${out.dup.length > 6 ? "…" : ""}. Parti da un'altra lettera${free ? ` (la prima libera è la ${free})` : ""}.`;
  return out;
}
// Gruppo per le etichette: la parete del nome («Parete lunga · campata 1»).
export const bayGroupOf = (b) => {
  const name = String(b?.name || "");
  const m = / · campata \d+$/.exec(name);
  if (m) return name.slice(0, m.index);
  return /^Scaffale \S+$/.test(name) ? name : "Zone singole";
};
// Disposizione di una parete per lo schema: colonne = campate (dal nome
// «… · campata N»), righe = piani (dal numero del codice, 1 = sotto).
// null se le campate non seguono lo schema (allora vanno tra le zone).
export function wallLayout(list = []) {
  const cols = new Map(); let floors = 1;
  for (const b of list) {
    const m = / · campata (\d+)$/.exec(String(b?.name || "")); const fl = /^[A-Z](\d)$/.exec(String(b?.id || ""));
    if (!m || !fl) return null;
    const c = Number(m[1]); const n = Number(fl[1]);
    if (!cols.has(c)) cols.set(c, new Map());
    if (cols.get(c).has(n)) return null;
    cols.get(c).set(n, b); floors = Math.max(floors, n);
  }
  if (!cols.size) return null;
  return { floors, cols: [...cols.keys()].sort((a, b) => a - b).map((n) => ({ n, byFloor: cols.get(n) })) };
}

const ERR = {
  offline: "Connessione assente: riprova.", unauthorized: "Accesso scaduto: rientra nel gestionale.", forbidden: "Non hai i permessi per il magazzino.",
  busy: "Il gestionale sta salvando altro: riprova tra qualche secondo.", unknown_bay: "Campata non trovata: ricarica.",
  bays_exist: "Queste campate ci sono già.", invalid_bay_id: "Codice campata non valido: lettere, numeri e trattino (es. A1-2).",
  too_many_bays: "Troppe campate (massimo 400).", invalid_bays: "Nessuna campata da creare.", too_many_rolls: `Massimo ${LOAD_MAX} bobine per carico.`,
  piece_not_found: "Il pezzo non c'è più (forse è stato usato o spostato): ricarico.", piece_committed: "È impegnato per un ordine: si gestisce da Spedizioni.",
  same_measure: "La misura è la stessa di prima.", not_a_residue: "Si tolgono solo i residui.", nothing_changed: "Nessuna modifica.",
  invalid_ids: "Nessun pezzo scelto.", invalid_dimensions: "Misure non valide.", invalid_product: "Manca il modello.", invalid_count: "Quantità non valida.",
  invalid_code: "Codice non valido: è una R seguita da 5 cifre (es. R10001).", same_code: "Ha già questa etichetta.", codes_exhausted: "Codici finiti.",
  label_not_residue: "L'etichetta va solo sui residui: le bobine intere si contano per campata.",
  mixed_products: "Scegli un articolo alla volta.",
  invalid_cut: "Scrivi quanti metri tagli.",
};
function errText(e) {
  if (!e) return "Salvataggio non riuscito. Riprova.";
  if (e.error === "bay_not_empty") return `Dentro ci sono ancora ${pl(e.count || 0, "pezzo", "pezzi")}: spostali prima.`;
  if (e.error === "not_enough_units") return `Ne restano solo ${e.available || 0}: ricarico.`;
  if (e.error === "cut_too_long") return `Il pezzo è lungo ${f(e.length || 0)} m: deve restare qualcosa.`;
  if (e.error === "code_in_use") return `${e.code || "Questa etichetta"} è già attaccata a un altro residuo${e.what ? ` (${e.what})` : ""}: aprilo e staccala, oppure usa un'altra etichetta.`;
  if (e.error === "code_not_printed") return `${e.code || "Questo codice"} non è stato stampato dal portale: controlla di averlo scritto giusto.`;
  const row = Number.isInteger(e.row) ? `Riga ${e.row + 1}: ` : "";
  return row + (ERR[e.error] || "Salvataggio non riuscito. Riprova.");
}

// PDF delle etichette delle campate su fogli A4 (F = uno dei LABEL_FORMATS).
// jsPDF e qr (testo → matrice di qrcode-generator) passati da fuori: così si
// prova anche senza la pagina.
export function buildLabelsPdf(items, start, F = LABEL_FORMATS.big, { jsPDF, qr }) {
  const pdf = new jsPDF({ unit: "mm", format: "a4", compress: true });
  const per = perSheet(F);
  let slot = start - 1;
  // Testo che sta nella larghezza: parte da `size` e rimpicciolisce se serve.
  const fit = (text, size, maxW) => { pdf.setFontSize(size); const w = pdf.getTextWidth(text); if (w > maxW) pdf.setFontSize(size * maxW / w); };
  const drawQr = (url, ox, oy, size) => {
    const q = qr(url); if (!q) return false;
    const n = q.getModuleCount(); const m = size / n;
    pdf.setFillColor(0, 0, 0);
    // Quadratini neri consecutivi di una riga = un solo rettangolo: niente righine bianche in stampa.
    const o = m * 0.08; // sovrapposizione: le righe si toccano anche a bassa risoluzione
    for (let r = 0; r < n; r += 1) {
      for (let c = 0; c < n; c += 1) {
        if (!q.isDark(r, c)) continue;
        let e = c; while (e + 1 < n && q.isDark(r, e + 1)) e += 1;
        pdf.rect(ox + c * m, oy + r * m, (e - c + 1) * m + o, m + o, "F");
        c = e;
      }
    }
    return true;
  };
  items.forEach((it) => {
    if (slot >= per) { pdf.addPage(); slot = 0; }
    const col = slot % F.cols; const row = Math.floor(slot / F.cols); const x = F.x0 + col * F.dx; const y = F.y0 + row * F.dy;
    const floor = FLOOR_WORDS.has(it.l2) ? it.l2.toUpperCase() : "";
    pdf.setTextColor(0);
    if (F === LABEL_FORMATS.big) {
      // In piedi: QR grande in alto, sotto il codice enorme e SOTTO/SOPRA.
      const cx = x + F.w / 2; const size = F.qr;
      if (!drawQr(it.url, cx - size / 2, y + 9, size)) return;
      pdf.setFont("helvetica", "bold"); fit(it.big, 96, F.w - 12); pdf.text(it.big, cx, y + 112, { align: "center" });
      if (floor) { fit(floor, 28, F.w - 12); pdf.text(floor, cx, y + 124.5, { align: "center" }); }
      else if (it.l2) { pdf.setFont("helvetica", "normal"); fit(it.l2, 14, F.w - 12); pdf.text(it.l2, cx, y + 123.5, { align: "center" }); }
      pdf.setFont("helvetica", "normal"); pdf.setTextColor(70); fit(it.l1, 10, F.w - 12); pdf.text(it.l1, cx, y + 133, { align: "center" });
    } else if (F === LABEL_FORMATS.mid) {
      // Coricata: QR a sinistra, codice e piano a destra.
      const size = F.qr; if (!drawQr(it.url, x + 6.5, y + (F.h - size) / 2, size)) return;
      const tx = x + size + 10; const tw = F.w - size - 13; const cx = tx + tw / 2;
      pdf.setFont("helvetica", "bold"); fit(it.big, 64, tw); pdf.text(it.big, cx, y + 31, { align: "center" });
      if (floor) { fit(floor, 18, tw); pdf.text(floor, cx, y + 42, { align: "center" }); }
      else if (it.l2) { pdf.setFont("helvetica", "normal"); fit(it.l2, 11, tw); pdf.text(it.l2, cx, y + 41, { align: "center" }); }
      pdf.setFont("helvetica", "normal"); pdf.setFontSize(8); pdf.setTextColor(70);
      pdf.text(pdf.splitTextToSize(it.l1, tw).slice(0, 2), cx, y + 51, { align: "center" });
    } else {
      const size = F.qr; if (!drawQr(it.url, x + 3.5, y + (F.h - size) / 2, size)) return;
      const tx = x + 35;
      pdf.setFont("courier", "bold"); pdf.setFontSize(it.big.length > 6 ? 12 : it.big.length > 4 ? 15 : 18); pdf.text(it.big, tx, y + 12);
      pdf.setFont("helvetica", "bold"); pdf.setFontSize(9); pdf.text(pdf.splitTextToSize(it.l1, 26).slice(0, 2), tx, y + 19);
      // Il piano («sotto»/«sopra») in grande: A1 e A2 si distinguono da lontano.
      if (floor) { pdf.setFont("helvetica", "bold"); pdf.setFontSize(11); pdf.text(floor, tx, y + 28.5); }
      else { pdf.setFont("helvetica", "normal"); pdf.setFontSize(7); pdf.setTextColor(70); pdf.text(pdf.splitTextToSize(it.l2, 26), tx, y + 27); }
      pdf.setFont("helvetica", "normal"); pdf.setFontSize(7); pdf.setTextColor(70);
      pdf.text(it.foot || "", tx, y + 34, { maxWidth: 26 });
    }
    slot += 1;
  });
  return pdf.output("arraybuffer");
}

// root: elemento in cui disegnare. toast(testo, tipo). onRoute(rotta): per
// accendere la scheda giusta di Inventario quando si naviga dentro il modulo.
// models: i modelli come li vede il gestionale (giacenze, fabbisogno degli
// ordini, valore, pezzi singoli, accessori). Vedi magazzinoModels in app.js.
const NO_MODELS = { state: () => ({ filter: "all", search: "" }), set() {}, filters: () => [], list: () => ({ items: [], total: 0 }), kpis: () => [], notice: () => "", detail: () => null, unit: (product, n) => (n === 1 ? "pezzo" : "pezzi") };
const blankCut = () => ({ l: "", reason: "Campioni", note: "" });
const blankCount = () => ({ rolls: {}, res: {}, acc: {}, size: {}, missing: "senza", confirm: false, extra: [], add: null, resumed: 0 });
// Conta lasciata a metà (5 dic 2026): quello che si segna resta sul telefono
// finché non si salva la conta, una per campata. Riaprendo «Conta» sulla
// stessa campata si riparte da lì; dopo 7 giorni non vale più.
const CNT_DRAFT_KEY = "mz-count-drafts";
const CNT_DRAFT_DAYS = 7;
const draftAlive = (d) => !!d && !!d.cnt && typeof d.cnt === "object" && Date.now() - Number(d.at) < CNT_DRAFT_DAYS * 864e5;
function readDrafts() {
  try { const x = JSON.parse(localStorage.getItem(CNT_DRAFT_KEY) || "{}"); return x && typeof x === "object" && !Array.isArray(x) ? x : {}; } catch { return {}; }
}
function writeDrafts(map) {
  try {
    const live = Object.entries(map).filter(([, d]) => draftAlive(d)).sort((a, b) => b[1].at - a[1].at).slice(0, 30);
    if (live.length) localStorage.setItem(CNT_DRAFT_KEY, JSON.stringify(Object.fromEntries(live))); else localStorage.removeItem(CNT_DRAFT_KEY);
  } catch {}
}
const readCountDraft = (bay) => { const d = readDrafts()[bay]; return draftAlive(d) ? d : null; };
// Campate con una conta a metà, dalla più recente.
const draftBays = () => Object.entries(readDrafts()).filter(([, d]) => draftAlive(d)).sort((a, b) => b[1].at - a[1].at).map(([bay]) => bay);
const dropCountDraft = (bay) => { const map = readDrafts(); if (map[bay]) { delete map[bay]; writeDrafts(map); } };
const plainMap = (o, test) => Object.fromEntries(Object.entries(o && typeof o === "object" ? o : {}).filter(([, v]) => test(v)));
const countHasMarks = (c) => ["rolls", "res", "acc", "size"].some((k) => Object.keys(c[k] || {}).length) || (c.extra || []).length > 0;
function saveCountDraft(bay, c) {
  const map = readDrafts();
  if (countHasMarks(c)) map[bay] = { at: Date.now(), cnt: { rolls: c.rolls, res: c.res, acc: c.acc, size: c.size, extra: c.extra, missing: c.missing } };
  else delete map[bay];
  writeDrafts(map);
}
// Conta nuova per una campata: quella lasciata a metà, se c'è.
function freshCount(bay) {
  const d = readCountDraft(bay); if (!d) return blankCount();
  const x = d.cnt; const str = (v) => typeof v === "string";
  return {
    ...blankCount(),
    rolls: plainMap(x.rolls, str), acc: plainMap(x.acc, str), res: plainMap(x.res, (v) => typeof v === "boolean"),
    size: plainMap(x.size, (v) => v && str(v.w) && str(v.l)),
    extra: (Array.isArray(x.extra) ? x.extra : []).filter((e) => e && ["intero", "residuo", "acc"].includes(e.kind) && str(e.product) && Number.isInteger(e.n) && e.n > 0).slice(0, 40),
    missing: x.missing === "togli" ? "togli" : "senza", resumed: Number(d.at) || 0,
  };
}
// «Trovato in più» nella conta: che cosa si può aggiungere.
const EXTRA_KINDS = [["intero", "Bobina intera"], ["residuo", "Residuo"], ["acc", "Accessorio"]];
const STANDARD_LENGTHS = [20, 25, 40];
const CUT_REASONS = ["Campioni", "Rovinato", "Uso interno", "Altro"];
// Giro di conta: una campata conta come «contata» per 30 giorni.
const COUNT_DAYS = 30;
// Sul telefono la pagina iniziale mostra o i modelli o le campate.
const HOME_SIDE_KEY = "mz-home-side";
const savedHomeSide = () => { try { return localStorage.getItem(HOME_SIDE_KEY) === "bays" ? "bays" : "models"; } catch { return "models"; } };
// Movimenti: tipi del registro raggruppati per i filtri.
// «Ordini e uscite»: quello che Spedizioni impegna, libera e fa uscire con il DDT.
const LOG_FILTERS = [["all", "Tutti"], ["sposta", "Spostamenti"], ["ordini", "Ordini e uscite"], ["conta", "Conte"], ["taglio", "Tagli e misure"], ["carico", "Carichi"], ["tolti", "Tolti"], ["etichette", "Etichette"], ["campate", "Campate"]];
const logGroupOf = (e) => ({ campioni: "tolti", scarto: "tolti", etichetta: "etichette", misura: "taglio", nome: "taglio", ordine: "ordini", uscita: "ordini" }[e.kind] || e.kind || "");
const LOG_KIND_LABEL = { sposta: "Spostamento", conta: "Conta", taglio: "Taglio", misura: "Misura", nome: "Nome", carico: "Carico", campioni: "Campioni", scarto: "Tolto", etichetta: "Etichetta", etichette: "Etichette", campate: "Campate", ordine: "Ordine", uscita: "Uscita" };
const hhmm = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit" }); };
function dayLabel(iso) {
  const d = new Date(iso); if (Number.isNaN(d.getTime())) return "—";
  const key = (x) => x.toDateString(); const now = new Date(); const y = new Date(now); y.setDate(now.getDate() - 1);
  if (key(d) === key(now)) return "Oggi";
  if (key(d) === key(y)) return "Ieri";
  return d.toLocaleDateString("it-IT", { weekday: "long", day: "numeric", month: "long", ...(d.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) });
}
export function createMagazzinoView({ root, toast = () => {}, onRoute = () => {}, models = null, onLoadStock = null }) {
  const M = models || NO_MODELS;
  const S = {
    data: null, rev: "", ready: false, slow: false, blocked: 0, busy: false, by: new Map(), lotBy: new Map(),
    route: "home", prev: "", from: "", back: null, open: false, timer: 0, slowTimer: 0, pulledAt: 0,
    ui: {
      q: { l: "" }, qFor: "", panel: "", panelFor: "", put: { from: "", pk: "" }, putN: {}, move: { n: "", to: "" }, fix: {},
      scrap: { reason: "Usato per campioni", confirm: false }, load: null, loadConfirm: false, loadErr: "",
      gen: { wall: "", count: "", letter: "", floors: "2" }, one: { id: "", name: "" }, edit: "", editVal: {}, removeAsk: "",
      lab: { set: "tutte", start: "1", fmt: savedLabelFormat(), kind: "campate", rfmt: savedResFormat(), sheets: "1", rstart: "1", reprint: "", last: null },
      code: { v: "" }, att: { pk: "" }, focus: "", emptyOpen: false,
      cut: blankCut(), cnt: blankCount(),
      side: savedHomeSide(), showCount: false, log: { kind: "all", q: "", n: 100 }, pick: "",
    },
    undo: null,
  };
  const pieces = () => (S.data ? S.data.pieces : []);
  // Accessori (colla, picchetti…): lotti con una quantità «u», senza misura.
  const lots = () => (S.data && Array.isArray(S.data.lots) ? S.data.lots : []);
  const stock = () => [...pieces(), ...lots()];
  const isLot = (x) => !!x && x.u !== undefined;
  const unitOf = (product, n) => (M.unit ? M.unit(product, n) : NO_MODELS.unit(product, n)) || (n === 1 ? "pezzo" : "pezzi");
  const bays = () => (S.data ? S.data.bays : []);
  const bayById = (id) => bays().find((b) => b.id === id) || null;
  const bayDesc = (b) => (b ? [b.name, b.note].filter(Boolean).join(" · ") : "");
  const placeName = (loc) => loc || "Senza campata";
  const placeRoute = (loc) => (loc ? `c-${loc}` : "senza");

  /* ---------- dati dal server ---------- */
  function apply(j) {
    S.data = j; S.rev = j.revision || ""; S.ready = true; S.slow = false; S.blocked = 0;
    S.by = new Map(j.pieces.map((p) => [p.id, p]));
    S.lotBy = new Map((Array.isArray(j.lots) ? j.lots : []).map((x) => [x.id, x]));
    scheduleRender();
  }
  let pulling = null;
  function pull() {
    if (pulling) return pulling;
    S.pulledAt = Date.now();
    pulling = fetch(`${API}/state?since=${encodeURIComponent(S.rev)}`, { cache: "no-store", credentials: "same-origin" })
      .then((r) => {
        if (r.status === 401 || r.status === 403) { S.blocked = r.status; scheduleRender(); return null; }
        return r.status === 204 || !r.ok ? null : r.json();
      })
      .then((j) => { if (j) apply(j); })
      .catch(() => {})
      .finally(() => { pulling = null; });
    return pulling;
  }
  async function op(body) {
    let r;
    try {
      r = await fetch(`${API}/op`, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    } catch {
      throw { error: "offline" };
    }
    if (r.status === 401) throw { error: "unauthorized" };
    if (r.status === 403) throw { error: "forbidden" };
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign({ error: j.error || (r.status === 503 ? "busy" : "unavailable") }, j);
    apply(j);
    return j;
  }
  async function run(body, after, { quiet = false } = {}) {
    if (S.busy) return;
    S.busy = true; render();
    try {
      const j = await op(body);
      if (after) after(j);
      if (j.message && !quiet) toast(j.message, "success");
    } catch (e) {
      if (e && e.error === "code_in_use" && S.by.get(String(e.id))) { const o = S.by.get(String(e.id)); e.what = `${o.product} ${dims(o)} · ${placeName(o.loc)}`; }
      toast(errText(e), "warning");
      if (e && e.error === "piece_not_found") pull();
    } finally {
      S.busy = false; render();
    }
  }

  /* ---------- Annulla (dic 2026) ---------- */
  // Dopo uno spostamento, per 10 secondi una barra in basso con «Annulla»
  // rimette le cose dov'erano: è un altro spostamento, che resta nei Movimenti.
  // La barra sta fuori da root (come il lettore QR): .view ha «contain», che
  // farebbe scorrere via con la pagina un elemento fisso messo lì dentro.
  const UNDO_MS = 10000;
  let undoTimer = 0;
  let undoEl = null;
  function offerUndo(text, steps) {
    clearTimeout(undoTimer);
    if (!steps.length) { S.undo = null; paintUndo(); if (text) toast(text, "success"); return; }
    S.undo = { text: text || "Spostato.", steps, at: Date.now() };
    undoTimer = setTimeout(() => { S.undo = null; paintUndo(); }, UNDO_MS);
    paintUndo();
  }
  function paintUndo() {
    const u = S.open ? S.undo : null;
    if (!u) { if (undoEl) { undoEl.remove(); undoEl = null; } return; }
    if (!undoEl) {
      undoEl = document.createElement("div");
      undoEl.className = "mz-undo"; undoEl.setAttribute("role", "status");
      undoEl.addEventListener("click", (ev) => { if (ev.target.closest(".mz-undo-b")) runUndo(); });
      document.body.appendChild(undoEl);
    }
    if (undoEl.dataset.at !== String(u.at)) {
      undoEl.dataset.at = String(u.at);
      undoEl.innerHTML = `<span class="mz-undo-t">${esc(u.text)}</span><button type="button" class="mz-undo-b">Annulla</button><span class="mz-undo-time" style="animation-duration:${UNDO_MS}ms"></span>`;
    }
    const btn = undoEl.querySelector(".mz-undo-b"); if (btn) btn.disabled = S.busy;
  }
  async function runUndo() {
    const u = S.undo; if (!u || S.busy) return;
    clearTimeout(undoTimer); S.undo = null; paintUndo();
    S.busy = true; render();
    try {
      for (const step of u.steps) { const body = step(); if (body) await op(body); }
      toast("Fatto: rimesso com'era.", "success");
    } catch (e) {
      toast(errText(e), "warning"); pull();
    } finally {
      S.busy = false; render();
    }
  }
  // Sposta pezzi (bobine, residui, tagli) ricordando da dove venivano.
  function movePieces(ids, location, after) {
    const back = new Map();
    ids.forEach((id) => {
      const p = S.by.get(id); const from = p ? p.loc || "" : null;
      if (from === null || from === location) return;
      if (!back.has(from)) back.set(from, []);
      back.get(from).push(id);
    });
    run({ op: "move", ids, location }, (j) => {
      if (after) after(j);
      offerUndo(j.message, [...back].map(([loc, list]) => () => ({ op: "move", ids: list, location: loc })));
    }, { quiet: true });
  }
  // Accessori: come fa il server, le unità si prendono dai lotti nell'ordine
  // dato, saltando quelli già nel posto di arrivo.
  function moveUnits(g, n, location, after) {
    const src = g.lots.filter((x) => x.state === "disponibile");
    const from = new Map(); let left = n;
    for (const x of src) {
      if (!left) break;
      if ((x.loc || "") === location) continue;
      const take = Math.min(left, x.u); from.set(x.loc || "", (from.get(x.loc || "") || 0) + take); left -= take;
    }
    const variant = g.variant || "";
    run({ op: "move-units", ids: src.map((x) => x.id), count: n, location, unit: unitOf(g.product, n) }, (j) => {
      if (after) after(j);
      offerUndo(j.message, [...from].map(([loc, k]) => () => {
        const here = lots().filter((x) => x.pk === g.pk && (x.variant || "") === variant && x.state === "disponibile" && (x.loc || "") === location);
        const have = here.reduce((sum, x) => sum + x.u, 0);
        return have ? { op: "move-units", ids: here.map((x) => x.id), count: Math.min(k, have), location: loc, unit: unitOf(g.product, k) } : null;
      }));
    }, { quiet: true });
  }

  /* ---------- Inquadra (dic 2026) ---------- */
  // Lettore dei QR dentro il portale: si inquadra l'etichetta di una campata o
  // di un residuo e si apre quella schermata, senza passare dalla fotocamera
  // del telefono (che apriva il browser invece dell'app). Il riquadro sta fuori
  // da root: root si ridisegna ogni pochi secondi e fermerebbe il video.
  const SCAN = { el: null, stream: null, timer: 0, det: null, canvas: null, run: 0, miss: 0 };
  const canScan = () => !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  function scanMsg(text, bad = false) {
    const m = SCAN.el && SCAN.el.querySelector(".mz-scan-msg");
    if (m) { m.textContent = text; m.classList.toggle("is-bad", bad); }
  }
  function closeScanner() {
    SCAN.run += 1; clearTimeout(SCAN.timer); SCAN.timer = 0;
    if (SCAN.stream) { SCAN.stream.getTracks().forEach((t) => { try { t.stop(); } catch {} }); SCAN.stream = null; }
    if (SCAN.el) { SCAN.el.remove(); SCAN.el = null; }
    document.removeEventListener("keydown", scanKey, true);
  }
  function scanKey(ev) { if (ev.key === "Escape") { ev.preventDefault(); closeScanner(); } }
  async function openScanner() {
    if (!canScan()) { toast("Qui la fotocamera non si può usare: inquadra l'etichetta con la fotocamera del telefono.", "warning"); return; }
    closeScanner();
    const run = SCAN.run;
    const el = document.createElement("div");
    el.className = "mz-scan"; el.setAttribute("role", "dialog"); el.setAttribute("aria-label", "Inquadra un'etichetta");
    el.innerHTML = `<video class="mz-scan-v" playsinline muted autoplay></video><div class="mz-scan-frame" aria-hidden="true"></div>
      <div class="mz-scan-top"><b>Inquadra l'etichetta</b><span>di una campata o di un residuo</span></div>
      <div class="mz-scan-bottom"><span class="mz-scan-msg">Accendo la fotocamera…</span><button type="button" class="mz-scan-close">Chiudi</button></div>`;
    el.querySelector(".mz-scan-close").addEventListener("click", closeScanner);
    document.body.appendChild(el); SCAN.el = el;
    document.addEventListener("keydown", scanKey, true);
    SCAN.det = null;
    if ("BarcodeDetector" in window) {
      try {
        const formats = window.BarcodeDetector.getSupportedFormats ? await window.BarcodeDetector.getSupportedFormats() : ["qr_code"];
        if (formats.includes("qr_code")) SCAN.det = new window.BarcodeDetector({ formats: ["qr_code"] });
      } catch { SCAN.det = null; }
    }
    if (!SCAN.det && !(await loadLib("jsqr"))) { if (run === SCAN.run) scanMsg("Non riesco a preparare il lettore: controlla la connessione e riprova.", true); return; }
    if (run !== SCAN.run) return;
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
    } catch (e) {
      if (run !== SCAN.run) return;
      const denied = e && (e.name === "NotAllowedError" || e.name === "SecurityError");
      scanMsg(denied ? "Serve il permesso per la fotocamera: consentilo nelle impostazioni del browser e riprova." : "Non trovo la fotocamera di questo telefono.", true);
      return;
    }
    if (run !== SCAN.run) { stream.getTracks().forEach((t) => t.stop()); return; }
    SCAN.stream = stream;
    const video = el.querySelector("video");
    video.srcObject = stream;
    try { await video.play(); } catch {}
    scanMsg("Tieni l'etichetta dentro il riquadro.");
    SCAN.miss = 0;
    scanTick(run, video);
  }
  async function readCodes(video) {
    if (SCAN.det) {
      const found = await SCAN.det.detect(video);
      return found.map((x) => x.rawValue || "");
    }
    const vw = video.videoWidth; const vh = video.videoHeight; if (!vw || !vh) return [];
    const k = Math.min(1, 720 / Math.max(vw, vh)); const w = Math.round(vw * k); const h = Math.round(vh * k);
    const c = SCAN.canvas || (SCAN.canvas = document.createElement("canvas"));
    if (c.width !== w) c.width = w; if (c.height !== h) c.height = h;
    const g = c.getContext("2d", { willReadFrequently: true });
    g.drawImage(video, 0, 0, w, h);
    const hit = window.jsQR(g.getImageData(0, 0, w, h).data, w, h, { inversionAttempts: "dontInvert" });
    return hit ? [hit.data] : [];
  }
  async function scanTick(run, video) {
    if (run !== SCAN.run) return;
    let codes = [];
    try { if (video.readyState >= 2) codes = await readCodes(video); } catch { codes = []; }
    if (run !== SCAN.run) return;
    for (const text of codes) {
      const route = routeFromScan(text);
      if (route) {
        try { if (navigator.vibrate) navigator.vibrate(40); } catch {}
        closeScanner();
        go(route);
        return;
      }
      if (text) { SCAN.miss += 1; scanMsg("Questo QR non è un'etichetta del magazzino.", true); }
    }
    SCAN.timer = setTimeout(() => scanTick(run, video), SCAN.det ? 120 : 180);
  }

  /* ---------- raggruppamenti ---------- */
  // Pezzi uguali (stesso tipo, modello e misura) nella stessa campata = una riga con il numero.
  // La chiave delle bobine intere resta quella di prima (link già aperti); residui e tagli hanno il tipo davanti.
  const groupKeyOf = (p) => `${p.type && p.type !== "intero" ? `${p.type}:` : ""}${[p.pk, p.w, p.l, p.loc].join("|")}`;
  function groupsOf(list) {
    const m = new Map();
    list.forEach((p) => {
      const key = groupKeyOf(p);
      if (!m.has(key)) m.set(key, { key, type: p.type, pk: p.pk, product: p.product, w: p.w, l: p.l, loc: p.loc, disp: [], imp: [] });
      m.get(key)[p.state === "disponibile" ? "disp" : "imp"].push(p);
    });
    m.forEach((g) => g.disp.sort((a, b) => String(a.at).localeCompare(String(b.at))));
    return [...m.values()].sort(byLabel);
  }
  const groupByKey = (key) => groupsOf(pieces().filter((p) => groupKeyOf(p) === key))[0] || null;
  // Accessori in un posto: uno per articolo (e variante), con le unità
  // disponibili e impegnate. La chiave va nella rotta «a-…».
  const SEP = "\u0001";
  const accKeyOf = (x) => [x.loc, x.pk, x.variant || ""].join(SEP);
  function accGroups(list) {
    const m = new Map();
    list.forEach((x) => {
      const key = accKeyOf(x);
      if (!m.has(key)) m.set(key, { key, pk: x.pk, product: x.product, variant: x.variant || "", loc: x.loc, disp: 0, imp: 0, lots: [], orders: [] });
      const g = m.get(key); g.lots.push(x);
      if (x.state === "disponibile") g.disp += x.u;
      else { g.imp += x.u; if (x.order && !g.orders.includes(x.order)) g.orders.push(x.order); }
    });
    m.forEach((g) => g.lots.sort((a, b) => String(a.at).localeCompare(String(b.at))));
    return [...m.values()].sort((a, b) => a.product.localeCompare(b.product, "it") || a.variant.localeCompare(b.variant, "it"));
  }
  const accRoute = (g) => `a-${encodeURIComponent(accKeyOf(g))}`;
  function accByKey(key) {
    const [loc = "", pk = "", variant = ""] = String(key).split(SEP);
    return accGroups(lots().filter((x) => x.loc === loc && x.pk === pk && (x.variant || "") === variant))[0] || null;
  }
  const accName = (g) => `${g.product}${g.variant ? ` · ${g.variant}` : ""}`;
  const placeIds = () => {
    const ids = new Set(bays().map((b) => b.id));
    stock().forEach((p) => { if (p.loc) ids.add(p.loc); });
    return [...ids].sort((a, b) => a.localeCompare(b, "it", { numeric: true }));
  };
  const productList = () => { const m = new Map(); stock().forEach((p) => m.set(p.pk, p.product)); return [...m].sort((a, b) => a[1].localeCompare(b[1], "it")); };
  // Nomi che si possono scegliere per il prato (turf) o per gli accessori:
  // quelli già in magazzino che il catalogo riconosce, più i modelli del
  // catalogo che non ci sono ancora. Un nome scritto a mano che il catalogo
  // non conosce finirebbe tra gli accessori, con i mq fuori dai totali.
  const inCatalog = (name, turf) => (M.catalogKind ? M.catalogKind(name) === (turf ? "turf" : "material") : true);
  function modelChoices(turf) {
    const have = [...new Map((turf ? pieces() : lots()).map((p) => [p.pk, p.product])).values()].filter((name) => inCatalog(name, turf));
    const keys = new Set(M.catalogKey ? have.map((name) => M.catalogKey(name)) : []);
    const more = (M.catalog ? M.catalog() : []).filter((e) => e.kind === (turf ? "turf" : "material") && !keys.has(e.key)).map((e) => e.label);
    return [...new Set([...have, ...more])].sort((a, b) => a.localeCompare(b, "it", { numeric: true }));
  }
  const pkOfName = (name) => { const x = stock().find((p) => p.product === name || p.raw === name); return x ? x.pk : ""; };
  const logFor = (test) => (S.data ? S.data.log : []).filter(test).slice().reverse();
  const histLi = (e) => `<li><time>${esc(stamp(e.at))}</time><span>${esc(e.text)}${e.byName ? `<span class="mz-who">${esc(e.byName)}</span>` : ""}</span></li>`;
  function histPanel(entries, title = "Movimenti") {
    const xs = entries.slice(0, 25);
    return `<section class="mz-panel"><h3 class="mz-h">${esc(title)}</h3><ul class="mz-hist">${xs.map(histLi).join("") || `<li class="mz-hist-empty"><span class="mz-muted">Nessun movimento registrato qui.</span></li>`}</ul></section>`;
  }

  /* ---------- giro di conta ---------- */
  // Da contare = mai contata o contata da più di COUNT_DAYS giorni. La
  // prossima è la prima da contare dopo quella dove sei, nell'ordine delle
  // campate (A1, A2, B1…): si gira il capannone senza tornare indietro.
  const countedRecently = (b) => { const t = Date.parse(b && b.countedAt); return Number.isFinite(t) && Date.now() - t < COUNT_DAYS * 864e5; };
  const toCount = () => bays().filter((b) => !countedRecently(b));
  function nextToCount(fromId = "") {
    const list = bays(); const todo = toCount().filter((b) => b.id !== fromId);
    if (!todo.length) return null;
    const at = list.findIndex((b) => b.id === fromId);
    return todo.find((b) => list.indexOf(b) > at) || todo[0];
  }
  function countBar() {
    const list = bays(); if (!list.length) return "";
    const done = list.filter(countedRecently).length; const todo = toCount(); const next = nextToCount();
    const half = draftBays().find((id) => bayById(id));
    const pct = Math.round((done / list.length) * 100);
    const names = todo.slice(0, 6).map((b) => b.id).join(", ");
    return `<div class="mz-countbar${next ? "" : " is-done"}">
      <div class="mz-countbar-t"><b>${next ? "Giro di conta" : "Tutte le campate sono contate"}</b>
        <small><span>${done} di ${list.length} contate negli ultimi ${COUNT_DAYS} giorni</span>${todo.length ? ` · <span>Da contare: ${esc(names)}${todo.length > 6 ? "…" : ""}</span>` : ""}</small>
        <span class="mz-countbar-bar" aria-hidden="true"><i style="width:${pct}%"></i></span></div>
      <div class="mz-countbar-a"><button type="button" class="mz-btn${S.ui.showCount ? " is-sel" : ""}" data-mz-act="count-show" aria-pressed="${S.ui.showCount}">${S.ui.showCount ? "Nascondi dallo schema" : "Mostra sullo schema"}</button>${half ? `<button type="button" class="mz-btn is-primary" data-mz-act="count-resume" data-mz-v="${esc(half)}">Riprendi la conta di ${esc(half)} →</button>` : next ? `<button type="button" class="mz-btn is-primary" data-mz-act="count-next">Conta ${esc(next.id)} →</button>` : ""}</div>
    </div>`;
  }

  /* ---------- ricerca: codici dei residui e campate ---------- */
  // «R10003» (o «10003») apre il residuo, «d1» la campata.
  function searchJumps(text) {
    const t = String(text || "").trim(); if (!t) return [];
    const out = [];
    const code = normalizeResidueCode(t);
    if (code) {
      const p = pieces().find((x) => x.code === code);
      out.push(p ? { route: `p-${p.id}`, k: "Residuo", code, d: `${p.product} · ${dims(p)} · ${placeName(p.loc)}` } : { route: `r-${code}`, k: "Etichetta", code, d: "non è attaccata a nessun residuo" });
    }
    const up = t.toUpperCase().replace(/\s+/g, "");
    if (placeIds().includes(up)) {
      const n = stock().filter((p) => p.loc === up).length;
      out.push({ route: `c-${up}`, k: "Campata", code: up, d: [bayDesc(bayById(up)), n ? pl(n, "pezzo", "pezzi") : "vuota"].filter(Boolean).join(" · ") });
    }
    return out;
  }
  const jumpsHtml = (js) => (js.length ? `<div class="mz-jumps">${js.map((j) => goLink(j.route, "mz-jump", `<span class="mz-jump-k">${esc(j.k)}</span><b class="mz-code">${esc(j.code)}</b><span class="mz-jump-d">${esc(j.d)}</span><span class="mz-jump-go" aria-hidden="true">Apri →</span>`)).join("")}</div>` : "");

  /* ---------- tutti i movimenti ---------- */
  function recentPanel() {
    const xs = logFor(() => true).slice(0, 5);
    if (!xs.length) return "";
    return `<section class="mz-panel mz-recent"><div class="mz-maphead"><h3 class="mz-h">Ultimi movimenti</h3>${goLink("mov", "mz-link", "Tutti i movimenti →")}</div><ul class="mz-hist">${xs.map(histLi).join("")}</ul></section>`;
  }
  function viewLog() {
    const L = S.ui.log; const all = logFor(() => true);
    const counts = new Map(); all.forEach((e) => { const k = logGroupOf(e); counts.set(k, (counts.get(k) || 0) + 1); });
    const q = String(L.q || "").trim().toLowerCase();
    const xs = all.filter((e) => (L.kind === "all" || logGroupOf(e) === L.kind) && (!q || `${e.text} ${e.byName || ""}`.toLowerCase().includes(q)));
    const chips = LOG_FILTERS.filter(([k]) => k === "all" || counts.get(k)).map(([k, l]) => `<button type="button" class="mz-btn${L.kind === k ? " is-sel" : ""}" data-mz-act="log-kind" data-mz-v="${k}" aria-pressed="${L.kind === k}">${esc(l)}<small>${k === "all" ? all.length : counts.get(k)}</small></button>`).join("");
    let last = "";
    const rows = xs.slice(0, L.n).map((e) => {
      const d = dayLabel(e.at); const head = d !== last ? `<li class="mz-log-day">${esc(d)}</li>` : ""; last = d;
      const locs = (Array.isArray(e.locs) ? e.locs : []).filter((l) => l && placeIds().includes(l)).slice(0, 4);
      return `${head}<li class="mz-log-e is-${esc(logGroupOf(e))}"><time>${esc(hhmm(e.at))}</time><span class="mz-log-k">${esc(LOG_KIND_LABEL[e.kind] || e.kind || "")}</span>
        <span class="mz-log-t">${esc(e.text)}<span class="mz-log-m">${locs.map((l) => goLink(`c-${l}`, "mz-log-loc", esc(l))).join("")}${e.byName ? `<span class="mz-who">${esc(e.byName)}</span>` : ""}</span></span></li>`;
    }).join("");
    return `${back("home", "Magazzino")}<section class="mz-panel mz-log">
      <div class="mz-maphead"><h3 class="mz-h">Movimenti del magazzino</h3><span class="mz-small mz-muted">Ultimi ${all.length} movimenti</span></div>
      <div class="mz-chips mz-log-f">${chips}</div>
      <input id="mz-log-q" type="search" autocomplete="off" placeholder="Cerca campata, modello, codice o persona" aria-label="Cerca nei movimenti" data-mz-in="log.q" value="${esc(L.q)}">
      <ul class="mz-loglist">${rows || `<li class="mz-hist-empty"><span class="mz-muted">${all.length ? "Nessun movimento per questa ricerca." : "Nessun movimento registrato."}</span></li>`}</ul>
      ${xs.length > L.n ? `<div class="mz-row"><button type="button" class="mz-btn" data-mz-act="log-more">Mostra altri ${Math.min(100, xs.length - L.n)}</button></div>` : ""}
    </section>`;
  }
  /* ---------- Da prelevare (dic 2026) ---------- */
  // Quello che Spedizioni ha impegnato agli ordini ed è ancora sugli scaffali,
  // in ordine di campata: un giro solo del magazzino. La spunta resta su questo
  // telefono e non cambia l'inventario: l'uscita si segna in Spedizioni.
  const PICK_KEY = "mz-picked";
  const readPicked = () => { try { const m = JSON.parse(localStorage.getItem(PICK_KEY) || "{}"); return m && typeof m === "object" && !Array.isArray(m) ? m : {}; } catch { return {}; } };
  const writePicked = (m) => { try { localStorage.setItem(PICK_KEY, JSON.stringify(m)); } catch {} };
  const LANE_LABEL = { prepare: "da preparare", ready: "pronto per l'uscita", done: "già uscito" };
  const ordersList = () => (S.data && Array.isArray(S.data.orders) ? S.data.orders : []);
  const orderOf = (x) => ordersList().find((o) => (x.oid && o.id === x.oid) || (!x.oid && x.order && o.n === x.order)) || null;
  const orderKeyOf = (x) => { const o = orderOf(x); return o ? o.id : x.order ? `#${x.order}` : "?"; };
  const orderName = (o, x) => (o ? `#${o.n || "?"}${o.who ? ` · ${o.who}` : ""}` : x && x.order ? `#${x.order}` : "Ordine");
  // Pezzi e accessori impegnati, tranne quelli di ordini già usciti.
  function pickItems() {
    return [...pieces(), ...lots()].filter((x) => x.state === "impegnato" && (orderOf(x) || {}).lane !== "done");
  }
  function pickSummary() {
    const xs = pickItems();
    return { n: xs.length, orders: new Set(xs.map(orderKeyOf)).size, bays: new Set(xs.map((x) => x.loc || "")).size };
  }
  function pickRow(x, done) {
    const o = orderOf(x);
    let what; let how = "";
    if (isLot(x)) what = `${esc(x.product)}${x.variant ? ` · ${esc(x.variant)}` : ""} <b>${esc(pl(x.u, unitOf(x.product, 1), unitOf(x.product, x.u)))}</b>`;
    else {
      what = `<span>${esc(typeName(x))}</span> ${esc(x.product)} <b>${dims(x)}</b>`;
      const rest = pieces().find((r) => r.from === x.id && r.state === "disponibile");
      if (rest) how = `Taglia ${f(x.l)} m: il resto (${dims(rest)}) resta ${rest.loc ? `in ${esc(rest.loc)}` : "senza campata"}${rest.code ? ` col codice ${esc(rest.code)}` : ""}.`;
    }
    return `<li class="mz-pick-i${done ? " is-done" : ""}"><button type="button" class="mz-pick-b" data-mz-act="pick" data-mz-id="${esc(x.id)}" aria-pressed="${done}"><span class="mz-pick-box" aria-hidden="true">${done ? "✓" : ""}</span>
      <span class="mz-pick-t"><span class="mz-pick-what">${what}${x.code ? ` <span class="mz-chip mz-code">${esc(x.code)}</span>` : ""}</span>
      ${how ? `<span class="mz-pick-how">${how}</span>` : ""}
      <span class="mz-pick-o">${esc(orderName(o, x))}${o && o.city ? ` · ${esc(o.city)}` : ""}${o && LANE_LABEL[o.lane] ? ` · ${esc(LANE_LABEL[o.lane])}` : ""}</span></span></button></li>`;
  }
  function viewPick() {
    const all = pickItems();
    const live = new Set(all.map((x) => x.id));
    const picked = readPicked();
    if (Object.keys(picked).some((id) => !live.has(id))) { Object.keys(picked).forEach((id) => { if (!live.has(id)) delete picked[id]; }); writePicked(picked); }
    const keys = [...new Set(all.map(orderKeyOf))];
    const want = S.ui.pick && keys.includes(S.ui.pick) ? S.ui.pick : "";
    const xs = want ? all.filter((x) => orderKeyOf(x) === want) : all;
    const done = xs.filter((x) => picked[x.id]).length;
    const order = [...placeIds(), ""];
    const byBay = new Map(); xs.forEach((x) => { const k = x.loc || ""; if (!byBay.has(k)) byBay.set(k, []); byBay.get(k).push(x); });
    const chips = keys.length > 1 ? `<div class="mz-chips mz-pick-chips"><button type="button" class="mz-btn${want ? "" : " is-sel"}" data-mz-act="pick-o" data-mz-v="" aria-pressed="${!want}">Tutti gli ordini<small>${all.length}</small></button>${keys.map((k) => {
      const x = all.find((y) => orderKeyOf(y) === k); const o = orderOf(x);
      return `<button type="button" class="mz-btn${want === k ? " is-sel" : ""}" data-mz-act="pick-o" data-mz-v="${esc(k)}" aria-pressed="${want === k}">${esc(orderName(o, x))}<small>${all.filter((y) => orderKeyOf(y) === k).length}</small></button>`;
    }).join("")}</div>` : "";
    const groups = order.filter((k) => byBay.has(k)).map((k) => {
      const list = byBay.get(k).slice().sort((a, b) => a.product.localeCompare(b.product, "it") || orderKeyOf(a).localeCompare(orderKeyOf(b)));
      const left = list.filter((x) => !picked[x.id]).length;
      return `<section class="mz-pick-bay${left ? "" : " is-done"}"><div class="mz-pick-head">${k ? goLink(`c-${k}`, "mz-pick-loc", esc(k)) : `<span class="mz-pick-loc is-none">Senza campata</span>`}<span class="mz-small mz-muted">${k && bayById(k) && bayDesc(bayById(k)) ? `${esc(bayDesc(bayById(k)))} · ` : ""}${left ? `${pl(left, "cosa", "cose")} da prendere` : "Preso tutto"}</span></div>
        <ul class="mz-pick-list">${list.map((x) => pickRow(x, !!picked[x.id])).join("")}</ul></section>`;
    }).join("");
    const pct = xs.length ? Math.round((done / xs.length) * 100) : 0;
    return `${back("home", "Magazzino")}<section class="mz-panel mz-pick">
      <div class="mz-maphead"><h3 class="mz-h">Da prelevare</h3>${done ? `<button type="button" class="mz-link" data-mz-act="pick-clear">Togli le spunte</button>` : ""}</div>
      <p class="mz-small mz-muted">Quello che in Spedizioni è impegnato agli ordini, campata per campata. Spunta quello che hai preso: la spunta resta su questo telefono, l'uscita si segna in Spedizioni.</p>
      ${chips}
      ${xs.length ? `<div class="mz-pick-prog"><b>${done === xs.length ? "Preso tutto" : `Prese ${done} di ${xs.length}`}</b><span class="mz-countbar-bar" aria-hidden="true"><i style="width:${pct}%"></i></span></div>${groups}`
        : none("Niente da prelevare: in Spedizioni nessun ordine da preparare ha materiale impegnato.")}
    </section>`;
  }

  /* ---------- Residui (dic 2026) ---------- */
  // Due elenchi: i residui che bastano a un ordine ancora da preparare (il
  // server li confronta con le righe degli ordini, come «Calcola proposta») e
  // quelli fermi da più di 3 mesi, da proporre o usare per i campioni.
  const IDLE_DAYS = 90;
  const fitsOf = (p) => (S.data && S.data.fits && Array.isArray(S.data.fits[p.id]) ? S.data.fits[p.id] : []);
  const residuesFree = () => pieces().filter((p) => p.type === "residuo" && p.state === "disponibile" && !forSamples(p));
  const ageDays = (p) => { const t = new Date(p.at).getTime(); return Number.isFinite(t) ? Math.floor((Date.now() - t) / 864e5) : 0; };
  const ageText = (d) => (d >= 60 ? `da ${Math.floor(d / 30)} mesi` : `da ${d} giorni`);
  function residueSummary() {
    const free = residuesFree();
    return { fit: free.filter((p) => fitsOf(p).length).length, idle: free.filter((p) => ageDays(p) >= IDLE_DAYS).length };
  }
  const fitLine = (p, x) => `${esc(orderName({ n: x.n, who: x.who }))}: serve ${f(x.w)} × ${f(x.l)} m${p.l - x.l > 0.05 ? `, avanzano ${f(p.l - x.l)} m` : ", misura giusta"}`;
  function residueCard(p, extra) {
    return goLink(`p-${p.id}`, "mz-res-i", `<span class="mz-res-loc">${esc(p.loc || "—")}</span><span class="mz-res-b"><span class="mz-res-name">${esc(p.product)} <b>${dims(p)}</b>${p.code ? ` <span class="mz-chip mz-code">${esc(p.code)}</span>` : ""}</span>${extra}</span>`);
  }
  function viewResidues() {
    const free = residuesFree();
    const fit = free.filter((p) => fitsOf(p).length).sort((a, b) => a.product.localeCompare(b.product, "it") || a.l - b.l);
    const idle = free.filter((p) => ageDays(p) >= IDLE_DAYS).sort((a, b) => String(a.at).localeCompare(String(b.at)));
    return `${back("home", "Magazzino")}<div class="mz-grid mz-grid-res">
      <section class="mz-panel"><div class="mz-maphead"><h3 class="mz-h">Vanno bene per ordini da preparare</h3><span class="mz-small mz-muted">${fit.length}</span></div>
        <p class="mz-small mz-muted">Stesso modello e larghezza, lunghezza che basta. Tienili da parte e non tagliarli per altro: in Spedizioni la proposta sceglie i residui prima delle bobine intere.</p>
        ${fit.length ? `<div class="mz-res-list">${fit.map((p) => residueCard(p, fitsOf(p).map((x) => `<span class="mz-res-fit">${fitLine(p, x)}</span>`).join(""))).join("")}</div>` : none("Nessun residuo basta agli ordini ancora da preparare.")}
      </section>
      <section class="mz-panel"><div class="mz-maphead"><h3 class="mz-h">Fermi da più di 3 mesi</h3><span class="mz-small mz-muted">${idle.length}</span></div>
        <p class="mz-small mz-muted">Residui da vendere che nessun ordine ha ancora usato. Si possono proporre a prezzo di favore, oppure usarli per i campioni.</p>
        ${idle.length ? `<div class="mz-res-list">${idle.map((p) => residueCard(p, `<span class="mz-res-age">In magazzino ${ageText(ageDays(p))} · ${sqm(p)}</span>`)).join("")}</div>` : none("Nessun residuo fermo da più di 3 mesi.")}
      </section></div>`;
  }
  function todoStrip() {
    const pk = pickSummary(); const rs = residueSummary();
    const tiles = [];
    if (pk.n) tiles.push(goLink("prel", "mz-todo-i is-pick", `<b>Da prelevare</b><span>${pl(pk.n, "cosa", "cose")} per ${pl(pk.orders, "ordine", "ordini")} · ${pl(pk.bays, "campata", "campate")}</span><i aria-hidden="true">→</i>`));
    if (rs.fit || rs.idle) tiles.push(goLink("res", "mz-todo-i is-res", `<b>Residui</b><span>${[rs.fit && `${pl(rs.fit, "va bene", "vanno bene")} per ordini aperti`, rs.idle && `${rs.idle} ferm${rs.idle === 1 ? "o" : "i"} da 3 mesi`].filter(Boolean).join(" · ")}</span><i aria-hidden="true">→</i>`));
    return tiles.length ? `<div class="mz-todo">${tiles.join("")}</div>` : "";
  }

  const moveOpts = (exclude, sel) => `<option value="">Scegli dove…</option>${placeIds().filter((id) => id !== exclude).map((id) => `<option value="${esc(id)}" ${id === sel ? "selected" : ""}>${esc(id)}${bayById(id) && bayDesc(bayById(id)) ? ` · ${esc(bayDesc(bayById(id)))}` : ""}</option>`).join("")}${exclude !== "" ? `<option value="__none" ${sel === "__none" ? "selected" : ""}>Senza campata</option>` : ""}`;

  /* ---------- QR ---------- */
  function qrMatrix(text) { if (!window.qrcode) return null; try { const q = window.qrcode(0, "M"); q.addData(text); q.make(); return q; } catch { return null; } }
  function qrSvg(text) {
    const q = qrMatrix(text);
    if (!q) return `<svg viewBox="0 0 10 10" aria-hidden="true"><rect width="10" height="10" fill="#eef1ec"/></svg>`;
    const n = q.getModuleCount(); let d = "";
    for (let r = 0; r < n; r += 1) for (let c = 0; c < n; c += 1) if (q.isDark(r, c)) d += `M${c} ${r}h1v1h-1z`;
    return `<svg viewBox="-2 -2 ${n + 4} ${n + 4}" shape-rendering="crispEdges" role="img" aria-label="QR della campata"><rect x="-2" y="-2" width="${n + 4}" height="${n + 4}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
  }

  /* ---------- render ---------- */
  let rq = 0;
  let hov = null; // riga dell'elenco sotto il mouse
  function scheduleRender() { if (rq || !S.open) return; rq = setTimeout(() => { rq = 0; render(); }, 0); }
  const panelOpen = () => (S.ui.panelFor === S.route ? S.ui.panel : "");
  const pbtn = (id, label) => `<button type="button" class="mz-btn${panelOpen() === id ? " is-sel" : ""}" data-mz-act="panel" data-mz-v="${id}" ${S.busy ? "disabled" : ""}>${label}</button>`;
  // «← …»: se il modulo è stato aperto da fuori su questa rotta, torna lì;
  // se si arriva dalla scheda di un modello, si torna al modello.
  const back = (route, label, { direct = false } = {}) => (S.back && S.back.route === S.route
    ? `<button type="button" class="mz-back" data-mz-act="back-out">← ${esc(S.back.label)}</button>`
    : S.from && (!direct || S.prev === S.from)
      ? goLink(S.from, "mz-back", `← ${esc(modelBackName(S.from))}`)
      : goLink(route, "mz-back", `← ${esc(label)}`));

  const modelBackName = (route) => { const d = M.detail(modelKeyOf(route)); return d ? namesOf(d).name : modelKeyOf(route); };
  function render() {
    if (!S.open || !root) return;
    if (S.blocked) {
      root.innerHTML = `<div class="mz-panel mz-empty">${S.blocked === 403 ? "Il magazzino è aperto a ufficio e magazzino." : "Accesso scaduto: ricarica la pagina e rientra."}</div>`;
      return;
    }
    if (!S.ready) {
      root.innerHTML = `<div class="mz-panel mz-empty">${S.slow ? "Non riesco ancora a leggere il magazzino. Controlla la connessione." : "Carico le campate…"}</div>`;
      return;
    }
    let r = S.route;
    // Etichetta di un residuo già attaccata: si apre direttamente il residuo.
    if (r.startsWith("r-")) {
      const code = normalizeResidueCode(r.slice(2));
      const hit = code ? pieces().find((p) => p.code === code) : null;
      if (hit) { S.route = r = `p-${hit.id}`; onRoute(r, { replace: true }); }
    }
    let html;
    HL = null; paintColors();
    if (r.startsWith("m-")) html = viewModel(modelKeyOf(r));
    else if (r.startsWith("c-")) html = viewBay(r.slice(2).toUpperCase());
    else if (r === "senza") html = viewBay("");
    else if (r.startsWith("g-")) html = viewGroup(r.slice(2));
    else if (r.startsWith("p-")) html = viewPiece(r.slice(2));
    else if (r.startsWith("a-")) html = viewAcc(r.slice(2));
    else if (r.startsWith("r-")) html = viewCode(r.slice(2));
    else if (r === "carico") html = viewLoad();
    else if (r === "campate") html = viewBays();
    else if (r === "mov") html = viewLog();
    else if (r === "prel") html = viewPick();
    else if (r === "res") html = viewResidues();
    else html = viewHome();
    const a = document.activeElement;
    const fid = a && a.id && root.contains(a) ? a.id : "";
    const s1 = fid && a.selectionStart != null ? a.selectionStart : null;
    const s2 = fid ? a.selectionEnd : null;
    hov = null; root.classList.remove("is-hovering");
    root.innerHTML = html;
    paintUndo();
    const want = S.ui.focus || fid; S.ui.focus = "";
    if (want) {
      const el = document.getElementById(want);
      if (el && root.contains(el)) { el.focus({ preventScroll: true }); try { if (want === fid && s1 != null) el.setSelectionRange(s1, s2); } catch {} }
    }
  }

  /* ---------- Schema delle pareti ---------- */
  // Un colore per modello, uguale nell'elenco e nello schema: si vede a colpo
  // d'occhio dove sta un modello. Solo i modelli che sono in una campata, in
  // ordine di nome (cambia solo quando arriva un modello nuovo).
  const PALETTE = ["#2e7d50", "#2f65b8", "#c4572c", "#7a4fb5", "#b58810", "#12858a", "#b33c72", "#5b7a1f", "#8a5a35", "#4a56c0", "#d9731c", "#4d7488"];
  // Gli accessori hanno tutti lo stesso grigio: i colori restano al prato.
  const ACC_COLOR = "#5f6b77";
  let COLORS = new Map();
  function paintColors() {
    const m = new Map(); pieces().forEach((p) => { if (p.loc && !m.has(p.pk)) m.set(p.pk, p.product); });
    COLORS = new Map([...m].sort((a, b) => a[1].localeCompare(b[1], "it", { numeric: true })).map(([pk], i) => [pk, PALETTE[i % PALETTE.length]]));
    lots().forEach((x) => { if (x.loc && !COLORS.has(x.pk)) COLORS.set(x.pk, ACC_COLOR); });
  }
  const colorOf = (pk) => COLORS.get(pk) || "";
  const mcStyle = (pk) => (colorOf(pk) ? ` style="--mc:${colorOf(pk)}"` : "");
  // Cosa c'è in una campata, per lo schema: una riga per modello con i metri
  // quadri totali (bobine intere + residui disponibili), così anche con tanti
  // rotoli diversi la cella resta leggibile. Il dettaglio è nella campata.
  function stockLines(id) {
    const ps = pieces().filter((p) => p.loc === id);
    const by = new Map();
    ps.forEach((p) => {
      if (!by.has(p.pk)) by.set(p.pk, { pk: p.pk, text: p.product, mq: 0, mqImp: 0, whole: 0, res: 0, imp: 0, sizes: new Set() });
      const m = by.get(p.pk); const area = p.w * p.l;
      if (p.state === "disponibile") {
        m.mq += area;
        if (p.type === "intero") { m.whole += 1; m.sizes.add(`${f(p.w)}×${f(p.l)}`); } else m.res += 1;
      } else { m.mqImp += area; m.imp += 1; }
    });
    const models = [...by.values()].sort((a, b) => b.mq - a.mq || b.mqImp - a.mqImp || a.text.localeCompare(b.text, "it"));
    const lines = models.map((m) => ({
      kind: m.whole ? "whole" : m.res ? "res" : "cut", off: !m.mq, pk: m.pk, text: m.text, n: mqTxt(m.mq || m.mqImp), unit: "mq", mq: m.mq,
      sub: [m.whole && `${pl(m.whole, "bobina", "bobine")}${m.sizes.size === 1 ? ` ${[...m.sizes][0]}` : ""}`, m.res && pl(m.res, "residuo", "residui"), m.imp && `${m.imp} impegnat${m.imp === 1 ? "o" : "i"}`].filter(Boolean).join(" · "),
    }));
    // Accessori: dopo il prato, con la quantità al posto dei mq.
    const ls = lots().filter((x) => x.loc === id);
    const acc = new Map();
    ls.forEach((x) => {
      if (!acc.has(x.pk)) acc.set(x.pk, { pk: x.pk, text: x.product, disp: 0, imp: 0 });
      acc.get(x.pk)[x.state === "disponibile" ? "disp" : "imp"] += x.u;
    });
    const accLines = [...acc.values()].sort((a, b) => a.text.localeCompare(b.text, "it")).map((a) => {
      const n = a.disp || a.imp;
      return { kind: "acc", off: !a.disp, pk: a.pk, text: a.text, n: String(n), unit: unitOf(a.text, n), mq: 0, sub: a.imp ? `${a.disp ? `${a.imp} ` : ""}impegnat${a.imp === 1 ? "o" : "i"}` : "" };
    });
    return { ps: [...ps, ...ls], lines: [...lines, ...accLines], acc: accLines.length, total: models.reduce((sum, m) => sum + m.mq, 0), imp: models.reduce((sum, m) => sum + m.mqImp, 0) };
  }
  // Campate da accendere nello schema: i modelli cercati nell'elenco, o il
  // modello aperto (con «ti servono almeno … m»). Si decide a ogni disegno.
  let HL = null; // { pks: Set, L: number }
  const searchHit = (p) => !!HL && HL.pks.has(p.pk) && p.state === "disponibile" && (!(HL.L > 0) || p.l >= HL.L - 0.001);
  // Barra della composizione: un pezzo di colore per modello, lungo quanto i suoi mq.
  const compBar = (xs, cls) => {
    const ok = xs.filter((x) => x.mq > 0);
    return ok.length ? `<span class="${cls}" aria-hidden="true">${ok.map((x) => `<i style="--mc:${colorOf(x.pk) || "#9aa3ad"};flex-grow:${Math.max(0.01, x.mq).toFixed(2)}"></i>`).join("")}</span>` : "";
  };
  function cellBody(id, max = 3) {
    const { ps, lines, total, imp, acc } = stockLines(id);
    if (!lines.length) return { html: `<span class="mz-mcell-empty">vuota</span>`, tot: "", has: false, hit: false, total: 0, models: 0, color: "" };
    const multi = lines.length > 1;
    // Con più modelli i mq di ognuno vanno sotto il nome (le celle sono strette).
    // Gli accessori hanno sempre la quantità («12 secchi»).
    const line = (l) => `<span class="mz-mline is-${l.kind}${l.off ? " is-off" : ""}${HL && HL.pks.has(l.pk) ? " is-q" : ""}"${mcStyle(l.pk)}><i class="mz-sw" aria-hidden="true"></i><span>${esc(l.text)}<small>${l.kind === "acc" ? `<b>${esc(l.n)} ${esc(l.unit)}</b>${l.sub ? " · " : ""}` : multi ? `<b>${esc(l.n)} mq</b>${l.sub ? " · " : ""}` : ""}${esc(l.sub)}</small></span></span>`;
    const hidden = lines.slice(max);
    const html = lines.slice(0, max).map(line).join("")
      + (hidden.length ? `<span class="mz-mmore">+ ${hidden.length} ${hidden.some((l) => l.kind === "acc") ? (hidden.length === 1 ? "altro articolo" : "altri articoli") : (hidden.length === 1 ? "altro modello" : "altri modelli")}</span>` : "")
      + compBar(lines, "mz-mbar");
    const tot = total > 0
      ? `<span class="mz-mtot">${esc(mqTxt(total))}<i>mq</i></span>`
      : imp > 0
        ? `<span class="mz-mtot is-off">${esc(mqTxt(imp))}<i>mq impegnati</i></span>`
        : `<span class="mz-mtot is-acc">${acc}<i>${acc === 1 ? "accessorio" : "accessori"}</i></span>`;
    const color = total > 0 ? colorOf(lines[0].pk) : !imp && lines.some((l) => !l.off) ? ACC_COLOR : "";
    return { html, tot, has: true, hit: ps.some(searchHit), total, models: lines.length, color };
  }
  // Schema di una parete: montanti, traversa blu, sopra in alto e sotto in basso.
  // Modelli disponibili in una campata, per accendere le campate passando
  // col mouse su un modello dell'elenco (senza ridisegnare).
  const cellPks = (id) => ` data-mz-cell="${esc([...new Set(stock().filter((p) => p.loc === id && p.state === "disponibile").map((p) => p.pk))].join("|"))}"`;
  function wallMap(list, { current = "", compact = false, empty = false, dir = true } = {}) {
    const lay = wallLayout(list); if (!lay) return "";
    const searching = !!HL && !compact;
    // Campate accese: il bordo prende il colore del modello cercato, non quello della campata.
    const hl = searching ? [...HL.pks].map(colorOf).find(Boolean) || "" : "";
    const cells = [];
    for (let fl = lay.floors; fl >= 1; fl -= 1) {
      lay.cols.forEach((c, i) => {
        const b = c.byFloor.get(fl);
        const cls = `mz-mcell${i === 0 ? " is-c1" : ""}${fl > 1 ? " is-beam" : " is-ground"}`;
        if (!b) { cells.push(`<span class="${cls} is-none"></span>`); return; }
        const body = compact ? { html: "", tot: "", has: stock().some((p) => p.loc === b.id), hit: false } : cellBody(b.id);
        const state = `${body.has ? " has-stock" : " is-empty"}${b.id === current ? " is-current" : ""}${searching ? (body.hit ? " is-hit" : " is-dim") : ""}${S.ui.showCount && !compact ? (countedRecently(b) ? " cnt-ok" : " cnt-todo") : ""}`;
        cells.push(goLink(`c-${b.id}`, `${cls}${state}`, `<span class="mz-mcode">${esc(b.id)}${b.note ? `<small>${esc(b.note)}</small>` : ""}</span>${empty ? "" : `${body.tot}${body.html}`}`, `${b.id === current ? ` aria-current="true"` : ""}${compact ? "" : cellPks(b.id)}${body.color || hl ? ` style="${body.color ? `--mc:${body.color};` : ""}${hl ? `--hl:${hl}` : ""}"` : ""}`));
      });
    }
    lay.cols.forEach((c) => cells.push(`<span class="mz-mfoot">${c.n}</span>`));
    return `<div class="mz-map${compact ? " is-compact" : ""}${empty ? " is-empty-wall" : ""}"><div class="mz-map-grid" style="--cols:${lay.cols.length}">${cells.join("")}</div>
      ${compact || !dir ? "" : `<div class="mz-wall-dir mz-small mz-muted"><span>← sinistra</span><span>campate, guardando lo scaffale</span><span>destra →</span></div>`}</div>`;
  }
  // Pareti disegnabili e il resto (zone singole, campate fuori schema, posti
  // che hanno pezzi ma non sono tra le campate).
  function wallsAndZones() {
    const by = new Map();
    bays().forEach((b) => { const g = bayGroupOf(b); if (!by.has(g)) by.set(g, []); by.get(g).push(b); });
    const walls = []; const zones = [];
    by.forEach((list, name) => { if (name !== "Zone singole" && wallLayout(list)) walls.push({ name, list }); else zones.push(...list.map((b) => b.id)); });
    placeIds().forEach((id) => { if (!bayById(id)) zones.push(id); });
    return { walls, zones };
  }
  function bayCard(id) {
    const b = bayById(id); const body = cellBody(id, 4); const searching = !!HL;
    return goLink(`c-${id}`, `mz-bay${body.has ? " has-stock" : " is-empty"}${searching ? (body.hit ? " is-hit" : " is-dim") : ""}`, `<span class="mz-code">${esc(id)}</span><span class="mz-small mz-muted">${esc(bayDesc(b) || (b ? "" : "non è nelle campate"))}</span>${body.tot}${body.html}`, `${cellPks(id)}${body.color ? ` style="--mc:${body.color}"` : ""}`);
  }
  // Pareti (schema) e altri posti. sel = solo i pezzi di un modello: le
  // intestazioni contano solo quelli e tra le zone restano quelle dove c'è.
  // I pezzi senza campata non sono qui: in cima alla pagina (looseBanner).
  function placesHtml(sel = null) {
    const { walls, zones } = wallsAndZones();
    const all = stock();
    const ps = sel ? all.filter((p) => sel.has(p.id)) : all;
    const idsOf = (w) => new Set(w.list.map((b) => b.id));
    // Nella scheda di un modello solo le pareti dove c'è; le pareti vuote in una striscia bassa.
    const shown = sel ? walls.filter((w) => { const ids = idsOf(w); return ps.some((p) => ids.has(p.loc)); }) : walls;
    let dirDone = false;
    const wallsH = shown.map((w) => {
      const ids = idsOf(w); const xs = ps.filter((p) => ids.has(p.loc));
      const empty = !all.some((p) => ids.has(p.loc));
      const nCols = wallLayout(w.list).cols.length;
      if (empty) {
        return `<section class="mz-panel mz-wall is-empty"><div class="mz-maphead"><div class="mz-wname"><h3 class="mz-h">${esc(w.name)}</h3><span class="mz-small mz-muted">${pl(nCols, "campata", "campate")} · vuota</span></div></div>${wallMap(w.list, { empty: true, dir: false })}</section>`;
      }
      const byPk = new Map();
      xs.forEach((p) => { if (p.state !== "disponibile" || isLot(p)) return; const e = byPk.get(p.pk) || { pk: p.pk, product: p.product, mq: 0 }; e.mq += p.w * p.l; byPk.set(p.pk, e); });
      const comp = [...byPk.values()].sort((a, b) => b.mq - a.mq);
      const mq = comp.reduce((sum, e) => sum + e.mq, 0);
      const legend = sel || comp.length < 2 ? "" : `<div class="mz-wcomp">${compBar(comp, "mz-wbar")}<div class="mz-wlegend">${comp.map((e) => `<button type="button" class="mz-wleg" data-mz-act="legend" data-mz-v="${esc(e.product)}" data-mz-pks="${esc(e.pk)}"${mcStyle(e.pk)}><i class="mz-sw" aria-hidden="true"></i>${esc(e.product)}<b>${esc(mqTxt(e.mq))}</b></button>`).join("")}</div></div>`;
      const dir = !dirDone; dirDone = true;
      const nPieces = xs.filter((p) => !isLot(p)).length;
      const accXs = xs.filter(isLot); const nAcc = new Set(accXs.map((x) => x.pk)).size;
      const counts = [pl(nCols, "campata", "campate"), nPieces && pl(nPieces, "pezzo", "pezzi"), nAcc && pl(nAcc, "accessorio", "accessori")].filter(Boolean).join(" · ");
      // Nella scheda di un accessorio: quante unità ci sono su questa parete.
      const units = accXs.reduce((sum, x) => sum + (x.state === "disponibile" ? x.u : 0), 0);
      const wtot = mq > 0 || !nAcc
        ? `<div class="mz-wtot"><b>${esc(mqTxt(mq))}</b><span>mq disponibili</span></div>`
        : sel && units ? `<div class="mz-wtot"><b>${units}</b><span>${esc(unitOf(accXs[0].product, units))}</span></div>` : "";
      return `<section class="mz-panel mz-wall"><div class="mz-maphead"><div class="mz-wname"><h3 class="mz-h">${esc(w.name)}</h3><span class="mz-small mz-muted">${counts}</span></div>
        ${wtot}</div>${legend}${wallMap(w.list, { dir })}</section>`;
    }).join("");
    const zs = sel ? zones.filter((id) => ps.some((p) => p.loc === id)) : zones;
    const zonesH = zs.length ? `<section class="mz-panel"><h3 class="mz-h">${walls.length ? "Altri posti" : "Campate"}</h3><div class="mz-bays">${zs.map(bayCard).join("")}</div></section>` : "";
    if (!wallsH && !zonesH) return sel ? "" : `<section class="mz-panel">${none("Nessuna campata ancora.")}</section>`;
    return wallsH + zonesH;
  }
  // Pezzi senza campata: si vedono subito, in cima allo schema.
  function looseBanner() {
    const xs = pieces().filter((p) => !p.loc); const ac = accGroups(lots().filter((x) => !x.loc));
    if (!xs.length && !ac.length) return "";
    const mq = xs.reduce((sum, p) => sum + (p.state === "disponibile" ? p.w * p.l : 0), 0);
    const n = xs.length || ac.length;
    const what = xs.length ? (n === 1 ? "pezzo senza campata" : "pezzi senza campata") : (n === 1 ? "accessorio senza campata" : "accessori senza campata");
    const sub = [mq > 0 && `${mqTxt(mq)} mq`, xs.length && ac.length && `${pl(ac.length, "accessorio", "accessori")} senza campata`].filter(Boolean).map(esc).join(" · ");
    return goLink("senza", "mz-loose", `<span class="mz-loose-n">${n}</span><span class="mz-loose-t"><b>${what}</b><small>${sub ? `${sub} · ` : ""}aprili e usa «Metti qui» per dire dove sono</small></span><span class="mz-loose-go" aria-hidden="true">Sistemali →</span>`);
  }

  /* ---------- Magazzino (pagina iniziale) ---------- */
  // A sinistra i modelli come li vede il gestionale (disponibile, impegnato,
  // sotto scorta, valore), a destra lo schema delle pareti. Cercando un
  // modello si accendono le campate dove c'è; cliccandolo si apre la scheda.
  const kpiTile = (k) => {
    const inner = `<b>${esc(k.value)}${k.unit ? ` <small>${esc(k.unit)}</small>` : ""}</b><span>${esc(k.label)}</span>${k.sub ? `<small class="mz-kpi-sub">${esc(k.sub)}</small>` : ""}`;
    const cls = `mz-kpi${k.tone ? ` is-${esc(k.tone)}` : ""}`;
    return k.filter
      ? `<button type="button" class="${cls}" data-mz-act="mf" data-mz-v="${esc(k.filter)}">${inner}</button>`
      : `<div class="${cls}">${inner}</div>`;
  };
  const piecesOf = (ids) => (ids || []).map((id) => S.by.get(String(id)) || S.lotBy.get(String(id))).filter(Boolean);
  const toneChip = (tone, label) => (label ? `<span class="mz-tone tone-${esc(tone || "slate")}">${esc(label)}</span>` : "");
  // Una riga per modello: colore (se è in una campata), nome e quanto ce n'è,
  // poi le campate dove sta, così si sa dove andare senza aprirlo.
  // Nome come lo scrivono le campate: se tutti i pezzi hanno lo stesso nome
  // («Cedro 30 mm») si mostra quello, non il nome corto del catalogo («Cedro»).
  // Con più nomi (Mogano 30 e 40) resta il nome del catalogo, con i nomi sotto.
  function namesOf(it) {
    const names = [...new Set(piecesOf(it.ids).map((p) => p.product))];
    return { name: names.length === 1 ? names[0] : it.name, all: names.length > 1 ? names : [] };
  }
  function modelRow(it) {
    const ps = piecesOf(it.ids); const nm = namesOf(it);
    const placed = ps.filter((p) => p.loc);
    const pks = [...new Set(placed.filter((p) => p.state === "disponibile").map((p) => p.pk))];
    const color = pks.map(colorOf).find(Boolean) || "";
    const order = placeIds(); const locs = [...new Set(placed.map((p) => p.loc))].sort((a, b) => order.indexOf(a) - order.indexOf(b));
    const loose = ps.some((p) => !p.loc);
    const where = locs.length || loose
      ? `<span class="mz-model-locs">${locs.slice(0, 6).map((l) => `<code>${esc(l)}</code>`).join("")}${locs.length > 6 ? `<code>+${locs.length - 6}</code>` : ""}${loose ? `<span class="is-warn">senza campata</span>` : ""}</span>` : "";
    return goLink(modelRoute(it.key), `mz-model${it.measured ? "" : " is-acc"}${color ? " has-color" : ""}`, `<span class="mz-model-sw" aria-hidden="true"></span>
      <span class="mz-model-b"><span class="mz-model-top"><span class="mz-model-name">${esc(nm.name)}</span><span class="mz-model-n">${esc(it.availableText)}<small>${esc(it.unit)}</small></span></span>
        ${it.tone === "green" ? "" : toneChip(it.tone, it.label)}
        ${nm.all.length ? `<small class="mz-model-sub">${esc(nm.all.join(" · "))}</small>` : ""}
        ${it.sub ? `<small class="mz-model-sub">${esc(it.sub)}</small>` : ""}${it.alert ? `<small class="mz-model-alert">${esc(it.alert)}</small>` : ""}${where}</span>`, `${pks.length ? ` data-mz-pks="${esc(pks.join("|"))}"` : ""}${color ? ` style="--mc:${color}"` : ""}`);
  }
  // I modelli senza niente (né merce né ordini) in fondo, chiusi: restano a
  // portata per «+ Carica giacenza» ma non riempiono l'elenco.
  // Prima il prato (mq), poi gli accessori (pezzi, sacchi, rotoli…).
  function listRows(items, searching) {
    const empty = items.filter((it) => it.tone === "slate");
    const rest = items.filter((it) => it.tone !== "slate");
    const turf = rest.filter((it) => it.turf !== false); const acc = rest.filter((it) => it.turf === false);
    const head = (t, n) => `<h4 class="mz-mgroup">${t}<span>${n}</span></h4>`;
    const both = turf.length && acc.length;
    let html = `${both ? head("Prato", turf.length) : ""}${turf.map(modelRow).join("")}${both ? head("Accessori", acc.length) : ""}${acc.map(modelRow).join("")}`;
    if (empty.length) html += rest.length ? `<details class="mz-mempty"${S.ui.emptyOpen || searching ? " open" : ""}><summary>Senza giacenza · ${pl(empty.length, "modello", "modelli")}</summary>${empty.map(modelRow).join("")}</details>` : empty.map(modelRow).join("");
    return html;
  }
  function viewHome() {
    const ps = pieces();
    const disp = ps.filter((p) => p.state === "disponibile");
    const whole = disp.filter((p) => p.type === "intero").length;
    const res = disp.filter((p) => p.type === "residuo" && !forSamples(p)).length;
    let html = "";
    if (!bays().length) html += `<div class="mz-note"><b>Per iniziare:</b> crea le campate in «Campate ed etichette», stampa le etichette e attaccale ai montanti ad altezza occhi. Poi vai campata per campata, inquadra l'etichetta e usa «Metti qui» per dire cosa c'è.</div>`;
    const st = M.state(); const cur = st.filter || "all";
    const jumps = searchJumps(st.search);
    // Sul telefono in cima: cerca e il giro di conta (5 dic 2026). Sul
    // computer la ricerca resta nell'elenco dei modelli.
    const half = draftBays().find((id) => bayById(id)); const nx = nextToCount();
    const countBtn = half ? `<button type="button" class="mz-btn is-primary" data-mz-act="count-resume" data-mz-v="${esc(half)}">Riprendi la conta di ${esc(half)} →</button>`
      : nx ? `<button type="button" class="mz-btn is-primary" data-mz-act="count-next">Conta ${esc(nx.id)} →</button>` : "";
    const scanBtn = canScan() ? `<button type="button" class="mz-btn mz-scan-btn" data-mz-act="scan"><span aria-hidden="true">${SCAN_ICON}</span>Inquadra</button>` : "";
    html += `<div class="mz-quick"><div class="mz-quick-row"><input id="mz-qs" type="search" autocomplete="off" enterkeyhint="go" placeholder="Modello, campata o codice R" aria-label="Cerca modello, misura, campata o codice R" data-mz-in="ms" data-mz-quick="1" value="${esc(st.search || "")}">${scanBtn}</div>${countBtn}</div>
      <div class="mz-quick-jumps">${jumpsHtml(jumps)}</div>${todoStrip()}`;
    const counts = [whole && pl(whole, "bobina intera", "bobine intere"), res && pl(res, "residuo", "residui")].filter(Boolean).join(" · ");
    const tiles = M.kpis().map((k) => (k.key === "available" && !k.sub && counts ? { ...k, sub: counts } : k));
    html += `<div class="mz-kpis">${tiles.map(kpiTile).join("")}</div>`;
    html += M.notice() || "";
    const { items, total } = M.list();
    if (String(st.search || "").trim() && items.length && items.length < total) {
      const pks = new Set(items.flatMap((it) => piecesOf(it.ids).map((p) => p.pk)));
      if (pks.size) HL = { pks, L: 0 };
    }
    const filters = M.filters();
    const list = `<section class="mz-panel mz-models">
      <div class="mz-maphead"><h3 class="mz-h">Modelli</h3><span class="mz-small mz-muted">${items.length === total ? total : `${items.length} di ${total}`}</span></div>
      <input id="mz-ms" type="search" autocomplete="off" enterkeyhint="go" placeholder="Cerca modello, misura, campata o codice R" aria-label="Cerca modello, misura, campata o codice R" data-mz-in="ms" value="${esc(st.search || "")}">
      <div class="mz-list-jumps">${jumpsHtml(jumps)}</div>
      ${filters.length ? filterBar(filters, cur) : ""}
      ${HL ? `<p class="mz-small mz-ok mz-hl-note">Nello schema sono accese le campate dove ci sono.<button type="button" class="mz-link mz-side-go" data-mz-act="side" data-mz-v="bays">Vedi le campate →</button></p>` : ""}
      <div class="mz-mlist">${items.length ? listRows(items, !!String(st.search || "").trim()) : jumps.length ? "" : none(total ? "Nessun modello per questa ricerca o filtro." : "Nessuna giacenza caricata: usa «Carico container» o «+ Carica giacenza».")}</div>
    </section>`;
    // Sul telefono una cosa alla volta: i modelli o le campate.
    const side = S.ui.side === "bays" ? "bays" : "models";
    const loose = pieces().filter((p) => !p.loc).length || accGroups(lots().filter((x) => !x.loc)).length;
    const sw = `<div class="mz-seg mz-homeswitch" role="group" aria-label="Mostra">${[["models", "Modelli", ""], ["bays", "Campate", loose ? `<i class="mz-homeswitch-n">${loose}</i>` : ""]].map(([k, l, extra]) => `<button type="button" class="mz-seg-b${side === k ? " is-sel" : ""}" data-mz-act="side" data-mz-v="${k}" aria-pressed="${side === k}">${l}${extra}</button>`).join("")}</div>`;
    html += `${sw}<div class="mz-grid mz-grid-home show-${side}">${list}<div class="mz-maps">${looseBanner()}${countBar()}${placesHtml()}${recentPanel()}</div></div>`;
    return html;
  }
  // Tutti | Prato | Accessori sempre in vista, gli altri filtri in una tendina.
  const MAIN_FILTERS = ["all", "turf", "materials"];
  function filterBar(filters, cur) {
    const main = filters.filter(([k]) => MAIN_FILTERS.includes(k)); const more = filters.filter(([k]) => !MAIN_FILTERS.includes(k));
    const isMore = more.some(([k]) => k === cur);
    return `<div class="mz-mfilters"><div class="mz-seg" role="group" aria-label="Mostra">${main.map(([k, l]) => `<button type="button" class="mz-seg-b${cur === k ? " is-sel" : ""}" data-mz-act="mf" data-mz-v="${esc(k)}" aria-pressed="${cur === k}">${esc(l)}</button>`).join("")}</div>
      ${more.length ? `<select id="mz-mf" class="mz-fsel${isMore ? " is-sel" : ""}" data-mz-in="mf" aria-label="Altri filtri"><option value="all"${isMore ? "" : " selected"}>Altri filtri…</option>${more.map(([k, l]) => `<option value="${esc(k)}"${cur === k ? " selected" : ""}>${esc(l)}</option>`).join("")}</select>` : ""}</div>`;
  }
  // Pezzi di un modello abbastanza lunghi: prima i residui (dal più corto che
  // basta, così non si taglia una bobina intera), poi le bobine intere.
  function searchResults(pks, L) {
    const ok = (p) => pks.has(p.pk) && p.state === "disponibile" && (!(L > 0) || p.l >= L - 0.001);
    const left = (p) => (L > 0 ? (p.l - L < 0.05 ? `<span class="mz-small mz-ok">misura esatta</span>` : `<span class="mz-small mz-muted">avanza ${f(p.l - L)} m</span>`) : "");
    const res = pieces().filter((p) => p.type === "residuo" && ok(p)).sort((a, b) => forSamples(a) - forSamples(b) || a.l - b.l);
    const whole = groupsOf(pieces().filter((p) => p.type === "intero" && ok(p)));
    if (!res.length && !whole.length) return none(L > 0 ? "Niente di abbastanza lungo disponibile." : "Niente disponibile di questo modello.");
    return `${res.length ? `<h4 class="mz-sub">Residui</h4>` : ""}${res.map((p) => goLink(`p-${p.id}`, "mz-cand", `<div><span class="mz-dims">${dims(p)}</span>${p.code ? ` <span class="mz-code mz-small">${esc(p.code)}</span>` : ""}<div class="mz-meta">residuo · ${esc(placeName(p.loc))}</div></div>${forSamples(p) ? samplesChip(p) : left(p)}`)).join("")}
      ${whole.length ? `<h4 class="mz-sub">Bobine intere</h4>` : ""}${whole.map((g) => goLink(`g-${g.key}`, "mz-cand", `<div><span class="mz-dims">${dims(g)}</span><div class="mz-meta">${esc(placeName(g.loc))}</div></div><span class="mz-chip mz-qty">× ${g.disp.length}</span>`)).join("")}`;
  }

  /* ---------- scheda di un modello ---------- */
  // Quanto ce n'è, chi lo aspetta, dove si trova (schema acceso) e i pezzi
  // campata per campata; sotto le cose del gestionale (pezzi singoli da
  // eliminare, accessori, carica/rinomina/azzera).
  function viewModel(key) {
    const d = M.detail(key);
    if (!d) return `${back("home", "Magazzino")}<div class="mz-panel mz-empty">Questo modello non è più in magazzino. ${goLink("home", "mz-link", "Torna al magazzino")}</div>`;
    const sel = new Set(d.ids || []);
    const mine = stock().filter((p) => sel.has(p.id));
    const L = num(S.ui.q.l);
    const pks = new Set(mine.map((p) => p.pk));
    if (pks.size) HL = { pks, L };
    const nm = namesOf(d);
    // Nome del catalogo diverso da quello dei rotoli (non solo lo spessore in più): si dice.
    const cat = M.catalogLabel ? M.catalogLabel(nm.name) : "";
    const catNote = cat && !nm.name.toLowerCase().startsWith(cat.toLowerCase()) ? `nel catalogo: ${cat}` : "";
    const head = `<section class="mz-panel mz-mhead">
      <div class="mz-ph"><div><div class="mz-muted">${esc([d.kind, d.meta, catNote].filter(Boolean).join(" · "))}</div><div class="mz-big">${esc(nm.name)}</div>${nm.all.length ? `<div class="mz-muted mz-small">${esc(nm.all.join(" · "))}</div>` : ""}</div>${toneChip(d.tone, d.label)}</div>
      ${d.stats && d.stats.length ? `<div class="mz-kpis">${d.stats.map(kpiTile).join("")}</div>` : ""}
      ${d.alert ? `<div class="mz-note is-bad">⚠ ${esc(d.alert)}</div>` : ""}
      ${d.ordersHtml ? `<div class="mz-morders"><h4 class="mz-sub">Ordini aperti che lo chiedono</h4><div class="mz-chips">${d.ordersHtml}</div></div>` : ""}
    </section>`;
    let where = ""; let byPlace = "";
    if (mine.length) {
      const places = placesHtml(sel);
      const lenOk = d.turf !== false;
      where = `<section class="mz-panel mz-mwhere"><div class="mz-maphead"><h3 class="mz-h">Dove si trova</h3>
          ${lenOk ? `<label class="mz-f mz-f-narrow mz-len">Ti servono almeno<input id="mz-q-l" inputmode="decimal" placeholder="metri" data-mz-in="q.l" value="${esc(S.ui.q.l)}"></label>` : ""}</div>
        <p class="mz-small mz-muted">${!places ? "Non è ancora in nessuna campata: aprila e usa «Metti qui»." : L > 0 ? `Accese le campate con un pezzo lungo almeno ${esc(f(L))} m.` : "Accese le campate dove c'è (solo le pareti dove si trova). Clicca una campata per aprirla."}</p>
        ${L > 0 ? `<div class="mz-search-res">${searchResults(pks, L)}</div>` : ""}</section>
        ${places ? `<div class="mz-maps">${places}</div>` : ""}`;
      const order = placeIds(); const rank = (loc) => (loc ? order.indexOf(loc) : 1e9);
      const locs = [...new Set(mine.map((p) => p.loc))].sort((a, b) => rank(a) - rank(b));
      const byLen = (a, c) => c.l - a.l || a.w - c.w;
      const onlyLots = mine.every(isLot);
      byPlace = `<section class="mz-panel"><h3 class="mz-h">${onlyLots ? "Per campata" : "Pezzi per campata"}</h3>${locs.map((loc) => {
        const ps = mine.filter((p) => p.loc === loc && !isLot(p)); const ls = mine.filter((p) => p.loc === loc && isLot(p));
        const mq = ps.reduce((sum, p) => sum + (p.state === "disponibile" ? p.w * p.l : 0), 0);
        const units = ls.reduce((sum, x) => sum + (x.state === "disponibile" ? x.u : 0), 0);
        const cards = [...groupsOf(ps.filter((p) => p.type === "intero")), ...groupsOf(ps.filter((p) => p.type === "residuo")).sort(byLen), ...groupsOf(ps.filter((p) => p.type === "taglio")).sort(byLen)]
          .map((g) => stockGroup(g, { name: false, acc: d.turf === false })).join("") + accGroups(ls).map((g) => accCard(g, { name: false })).join("");
        const tot = mq > 0 ? `${mqTxt(mq)} mq` : units ? `${units} ${unitOf(ls[0].product, units)}` : "";
        return `<div class="mz-mplace"><div class="mz-mplace-h">${goLink(placeRoute(loc), `mz-mplace-code${loc ? "" : " is-warn"}`, esc(loc || "Senza campata"))}<span class="mz-small mz-muted">${esc(loc ? bayDesc(bayById(loc)) : "da sistemare con «Metti qui»")}</span>${tot ? `<b class="mz-mq-tot">${esc(tot)}</b>` : ""}</div><div class="mz-stocks">${cards}</div></div>`;
      }).join("")}</section>`;
    } else if (d.measured) {
      where = `<section class="mz-panel">${none("Nessun pezzo di questo modello nelle campate.")}</section>`;
    }
    const extra = [d.materialHtml, d.singlesHtml, d.toolsHtml].filter(Boolean).join("");
    const side = `${extra ? `<section class="mz-panel"><div class="iv-detail">${extra}</div></section>` : ""}${mine.length ? histPanel(logFor((e) => Array.isArray(e.ids) && e.ids.some((id) => sel.has(id)))) : ""}`;
    return `${back("home", "Magazzino")}${head}${where}${byPlace ? `<div class="mz-grid">${byPlace}<div>${side}</div></div>` : side}`;
  }

  /* ---------- una campata ---------- */
  // Schede grandi: quello che c'è nella campata deve saltare all'occhio.
  // Il numero grande è la quantità di pezzi uguali (stesso modello e misura).
  const KIND = { intero: ["Bobina intera", "Bobine intere"], residuo: ["Residuo", "Residui"], taglio: ["Taglio per ordine", "Tagli per ordini"] };
  // name: false nella scheda di un modello (il nome è già in alto): resta la misura.
  function stockGroup(g, { name = true, acc = false } = {}) {
    const all = [...g.disp, ...g.imp];
    const n = g.disp.length || g.imp.length;
    const kind = (acc && g.type === "intero" ? ["Pezzo", "Pezzi"] : (KIND[g.type] || KIND.residuo))[n === 1 ? 0 : 1];
    const codes = all.map((p) => p.code).filter(Boolean);
    const orders = [...new Set(g.imp.map((p) => p.order).filter(Boolean))];
    const ordTxt = orders.length ? ` ${orders.map((o) => `#${esc(o)}`).join(", ")}` : "";
    const small = g.type === "residuo" && forSamples(all[0]);
    const impChip = g.imp.length ? `<span class="mz-chip mz-st-impegnato">${g.disp.length ? "+ " : ""}${g.imp.length} impegnat${g.imp.length === 1 ? "o" : "i"}${ordTxt}</span>` : "";
    const chips = `${impChip}${small ? samplesChip(all[0]) : ""}`;
    const cls = g.type === "intero" ? "is-whole" : g.type === "taglio" ? "is-cut" : "is-res";
    return goLink(all.length === 1 ? `p-${all[0].id}` : `g-${g.key}`, `mz-stock ${cls}${!g.disp.length || small ? " is-off" : ""}`, `<span class="mz-stock-n">${n}<small>pz</small></span>
      <span class="mz-stock-b"><span class="mz-stock-k">${kind}${codes.length ? ` · <span class="mz-code">${esc(codes.slice(0, 3).join(", "))}${codes.length > 3 ? "…" : ""}</span>` : ""}</span>
        ${name ? `<span class="mz-stock-name">${esc(g.product)}</span><span class="mz-stock-d">${dims(g)}${g.type === "intero" ? "" : ` · ${sqm(g)}`}</span>`
    : `<span class="mz-stock-name">${dims(g)}</span><span class="mz-stock-d">${sqm(g)}${all.length > 1 ? " cad." : ""}</span>`}
        ${chips ? `<span class="mz-stock-chips">${chips}</span>` : ""}</span>
      <span class="mz-stock-go" aria-hidden="true">›</span>`);
  }
  // Un accessorio in un posto: il numero grande è la quantità.
  function accCard(g, { name = true } = {}) {
    const n = g.disp || g.imp;
    const unit = unitOf(g.product, n);
    const impChip = g.imp ? `<span class="mz-chip mz-st-impegnato">${g.disp ? "+ " : ""}${g.imp} impegnat${g.imp === 1 ? "o" : "i"}${g.orders.length ? ` ${g.orders.map((o) => `#${esc(o)}`).join(", ")}` : ""}</span>` : "";
    const state = g.disp ? (g.disp === 1 ? "disponibile" : "disponibili") : (g.imp === 1 ? "impegnato" : "impegnati");
    return goLink(accRoute(g), `mz-stock is-acc${g.disp ? "" : " is-off"}`, `<span class="mz-stock-n">${n}<small>${esc(unit)}</small></span>
      <span class="mz-stock-b"><span class="mz-stock-k">Accessorio</span>
        <span class="mz-stock-name">${esc(name ? g.product : state.charAt(0).toUpperCase() + state.slice(1))}</span>${g.variant || name ? `<span class="mz-stock-d">${esc([g.variant, name && `${n} ${unit} ${state}`].filter(Boolean).join(" · "))}</span>` : ""}
        ${impChip ? `<span class="mz-stock-chips">${impChip}</span>` : ""}</span>
      <span class="mz-stock-go" aria-hidden="true">›</span>`);
  }
  function viewBay(id) {
    const b = bayById(id); const ps = pieces().filter((p) => p.loc === id);
    const ag = accGroups(lots().filter((x) => x.loc === id));
    const whole = groupsOf(ps.filter((p) => p.type === "intero"));
    const res = ps.filter((p) => p.type === "residuo").sort((a, c) => a.product.localeCompare(c.product, "it") || c.l - a.l);
    const cuts = ps.filter((p) => p.type === "taglio").sort(byLabel);
    const nWhole = whole.reduce((s, g) => s + g.disp.length, 0);
    const nRes = res.filter((p) => p.state === "disponibile" && !forSamples(p)).length; const nSmall = res.filter((p) => p.state === "disponibile" && forSamples(p)).length;
    const mqDisp = ps.reduce((sum, p) => sum + (p.state === "disponibile" ? p.w * p.l : 0), 0);
    const summary = ps.length || ag.length ? [mqDisp > 0 && `${mqTxt(mqDisp)} mq`, nWhole && pl(nWhole, "bobina intera disponibile", "bobine intere disponibili"), nRes && pl(nRes, "residuo disponibile", "residui disponibili"), nSmall && `${nSmall} per campioni`, cuts.length && pl(cuts.length, "taglio impegnato", "tagli impegnati"), ag.length && pl(ag.length, "accessorio", "accessori")].filter(Boolean).join(" · ") || "Solo pezzi impegnati" : "Vuota";
    const wallList = b ? bays().filter((x) => bayGroupOf(x) === bayGroupOf(b)) : [];
    const where = b && wallLayout(wallList) ? `<div class="mz-where"><h4 class="mz-sub">${esc(bayGroupOf(b))}: dove si trova</h4>${wallMap(wallList, { current: id, compact: true })}</div>` : "";
    const head = id
      ? `<div class="mz-ph"><div><div class="mz-big mz-code">${esc(id)}</div><div class="mz-muted">${esc(bayDesc(b) || (b ? "" : "Questa campata non è in «Campate ed etichette»"))}</div><div class="mz-bay-sum${ps.length || ag.length ? "" : " is-empty"}">${esc(summary)}</div>${b ? `<div class="mz-bay-count mz-small ${b.countedAt ? "mz-muted" : "is-never"}">${b.countedAt ? `Contata il ${esc(day(b.countedAt))}${b.countedBy ? ` da ${esc(b.countedBy)}` : ""}` : "Mai contata"}</div>` : ""}</div>
          <div class="mz-qrbox" title="Etichetta di questa campata">${qrSvg(bayLabelUrl(id))}</div></div>`
      : `<div class="mz-big">Senza campata</div><p class="mz-muted">Pezzi che il gestionale ha ma che non sono ancora in una campata. Vai nella campata dove sono davvero, inquadra la sua etichetta e usa «Metti qui». Oppure apri un pezzo e spostalo da lì.</p>`;
    const byLen = (a, c) => a.product.localeCompare(c.product, "it") || c.l - a.l || a.w - c.w;
    const cards = [...whole, ...groupsOf(res).sort(byLen), ...groupsOf(cuts).sort(byLen)].map(stockGroup);
    const accH = ag.length ? `${cards.length ? `<h4 class="mz-sub">Accessori</h4>` : ""}<div class="mz-stocks">${ag.map((g) => accCard(g)).join("")}</div>` : "";
    const body = cards.length || ag.length
      ? `${cards.length ? `<div class="mz-stocks">${cards.join("")}</div>` : ""}${accH}`
      : `<div class="mz-stock-empty">${id ? "Qui non risulta niente. Se ci sono bobine o accessori, usa «Metti qui»." : "Tutto sistemato: ogni pezzo ha la sua campata."}</div>`;
    const open = panelOpen();
    const nx = open === "counted" ? nextToCount(id) : null;
    // Residui appena aggiunti dalla conta: da qui si attacca subito l'etichetta.
    const foundRes = open === "counted" && labelsInUse() ? (S.ui.found || []).map((x) => S.by.get(x)).filter((p) => p && p.type === "residuo" && !p.code && !forSamples(p)) : [];
    const foundH = foundRes.length ? `<div class="mz-counted-found"><span class="mz-small">Attacca l'etichetta ${foundRes.length === 1 ? "al residuo trovato" : "ai residui trovati"}:</span>${foundRes.map((p) => goLink(`p-${p.id}`, "mz-chip mz-chip-go", `${esc(p.product)} ${dims(p)} →`)).join("")}</div>` : "";
    const counted = open === "counted" ? `<div class="mz-counted"><div><b>✓ Conta salvata</b><span class="mz-small">${nx ? `Prossima da contare: ${esc(nx.id)}${bayDesc(nx) ? ` · ${esc(bayDesc(nx))}` : ""}` : "Hai contato tutte le campate."}</span></div>${nx ? `<button type="button" class="mz-btn is-primary" data-mz-act="count-next" data-mz-v="${esc(id)}">Conta ${esc(nx.id)} →</button>` : ""}${foundH}</div>` : "";
    const actions = id && b ? `<div class="mz-actions">${pbtn("put", "Metti qui")}${onLoadStock ? `<button type="button" class="mz-btn" data-mz-act="load-here" data-mz-v="${esc(id)}">+ Carica qui</button>` : ""}${pbtn("count", open !== "count" && readCountDraft(id) ? "Riprendi la conta" : "Conta")}<button type="button" class="mz-btn" data-mz-act="print-one" data-mz-v="${esc(id)}">Stampa l'etichetta</button></div>${counted}${open === "put" ? putPanel(id) : open === "count" ? countPanel(id) : ""}` : "";
    // Campata prima e dopo (nell'ordine delle campate): si gira lo scaffale senza tornare indietro.
    const list = bays(); const i = b ? list.indexOf(b) : -1;
    const prevB = i > 0 ? list[i - 1] : null; const nextB = i >= 0 && i < list.length - 1 ? list[i + 1] : null;
    const nav = prevB || nextB ? `<nav class="mz-baynav" aria-label="Altre campate">${prevB ? goLink(`c-${prevB.id}`, "mz-baynav-b", `‹ ${esc(prevB.id)}`, ` title="Campata prima"`) : ""}${nextB ? goLink(`c-${nextB.id}`, "mz-baynav-b", `${esc(nextB.id)} ›`, ` title="Campata dopo"`) : ""}</nav>` : "";
    const scan = canScan() ? `<button type="button" class="mz-btn mz-scan-btn mz-scan-mini" data-mz-act="scan"><span aria-hidden="true">${SCAN_ICON}</span>Inquadra</button>` : "";
    return `<div class="mz-top">${back("home", "Magazzino")}<div class="mz-top-r">${scan}${nav}</div></div>
      <div class="mz-grid"><section class="mz-panel">${head}${actions}${open === "count" ? "" : body}${where}</section>
      ${id ? histPanel(logFor((e) => Array.isArray(e.locs) && e.locs.includes(id))) : ""}</div>`;
  }
  function putPanel(id) {
    const put = S.ui.put;
    const looseCount = stock().filter((p) => !p.loc && p.state === "disponibile").length;
    const from = put.from || (looseCount ? "senza" : "altre");
    const ok = (p) => p.loc !== id && p.state === "disponibile" && (from === "senza" ? !p.loc : !!p.loc) && (!put.pk || p.pk === put.pk);
    const src = pieces().filter(ok);
    const gs = groupsOf(src.filter((p) => p.type === "intero")).filter((g) => g.disp.length);
    const rs = src.filter((p) => p.type !== "intero").sort((a, b) => a.product.localeCompare(b.product, "it") || b.l - a.l);
    const ags = accGroups(lots().filter(ok));
    const prods = productList().filter(([pk]) => stock().some((p) => p.pk === pk && p.loc !== id && p.state === "disponibile"));
    const accRows = ags.map((g, i) => { const k = `a:${g.key}`; return `<div class="mz-cand is-put"><div><span class="mz-dims">${esc(accName(g))}</span><div class="mz-meta">${esc(placeName(g.loc))} · ${g.disp} ${esc(unitOf(g.product, g.disp))} ${g.disp === 1 ? "disponibile" : "disponibili"}</div></div>
          <div class="mz-tight"><input id="mz-puta-${i}" inputmode="numeric" placeholder="quanti" aria-label="Quanti" data-mz-in="putN" data-mz-k="${esc(k)}" value="${esc(S.ui.putN[k] || "")}"><button type="button" class="mz-btn" data-mz-act="puta-all" data-mz-k="${esc(g.key)}">Tutti (${g.disp})</button><button type="button" class="mz-btn is-primary" data-mz-act="put-acc" data-mz-k="${esc(g.key)}" ${S.busy ? "disabled" : ""}>Metti qui</button></div></div>`; }).join("");
    return `<div class="mz-form">
      <div class="mz-chips">${[["senza", "Senza campata"], ["altre", "Da altre campate"]].map(([k, l]) => `<button type="button" class="mz-btn${from === k ? " is-sel" : ""}" data-mz-act="put-from" data-mz-v="${k}">${l}</button>`).join("")}</div>
      <label class="mz-f">Modello<select id="mz-put-pk" data-mz-in="put.pk"><option value="">Tutti</option>${prods.map(([pk, label]) => `<option value="${esc(pk)}" ${pk === put.pk ? "selected" : ""}>${esc(label)}</option>`).join("")}</select></label>
      ${gs.map((g, i) => `<div class="mz-cand is-put"><div><span class="mz-dims">${esc(g.product)}</span> · ${dims(g)}<div class="mz-meta">${esc(placeName(g.loc))} · ${pl(g.disp.length, "bobina disponibile", "bobine disponibili")}</div></div>
          <div class="mz-tight"><input id="mz-put-${i}" inputmode="numeric" placeholder="quante" aria-label="Quante bobine" data-mz-in="putN" data-mz-k="${esc(g.key)}" value="${esc(S.ui.putN[g.key] || "")}"><button type="button" class="mz-btn" data-mz-act="put-all" data-mz-k="${esc(g.key)}">Tutte (${g.disp.length})</button><button type="button" class="mz-btn is-primary" data-mz-act="put-group" data-mz-k="${esc(g.key)}" ${S.busy ? "disabled" : ""}>Metti qui</button></div></div>`).join("")}
      ${rs.map((p) => `<div class="mz-cand is-put"><div><span class="mz-dims">${dims(p)}</span> · ${esc(typeName(p).toLowerCase())}${p.code ? ` <span class="mz-code mz-small">${esc(p.code)}</span>` : ""}<div class="mz-meta">${esc(p.product)} · ${esc(placeName(p.loc))}</div></div><div class="mz-tight"><button type="button" class="mz-btn is-primary" data-mz-act="put-piece" data-mz-id="${esc(p.id)}" ${S.busy ? "disabled" : ""}>Metti qui</button></div></div>`).join("")}
      ${ags.length ? `${gs.length || rs.length ? `<h4 class="mz-sub">Accessori</h4>` : ""}${accRows}` : ""}
      ${!gs.length && !rs.length && !ags.length ? none(from === "senza" ? "Nessun pezzo senza campata. Prova «Da altre campate»." : "Nessun pezzo disponibile in altre campate.") : ""}
    </div>`;
  }

  /* ---------- conta di una campata ---------- */
  // Quello che risulta è già scritto: si cambia solo quello che non torna.
  // Bobine intere e accessori a numero, residui uno per uno (C'è / Manca).
  function countModel(id) {
    const ps = pieces().filter((p) => p.loc === id && p.state === "disponibile");
    const c = S.ui.cnt;
    const rollRows = groupsOf(ps.filter((p) => p.type === "intero")).map((g) => {
      const raw = c.rolls[g.key]; const n = raw === undefined ? g.disp.length : int(raw);
      return { g, raw, n, diff: Number.isNaN(n) ? NaN : n - g.disp.length };
    });
    // «Misura diversa»: il residuo c'è ma è più corto (o più stretto) di quanto risulta.
    const resRows = ps.filter((p) => p.type !== "intero").sort((a, b) => a.product.localeCompare(b.product, "it") || b.l - a.l).map((p) => {
      const ok = c.res[p.id] !== false; const sz = ok ? c.size[p.id] : null;
      const w = sz ? num(sz.w) : p.w; const l = sz ? num(sz.l) : p.l;
      const badSize = !!sz && !(w > 0 && w <= 10 && l > 0 && l <= 200);
      const resized = !!sz && !badSize && (Math.abs(w - p.w) >= 0.005 || Math.abs(l - p.l) >= 0.005);
      return { p, ok, sz, w, l, badSize, resized };
    });
    const accRows = accGroups(lots().filter((x) => x.loc === id && x.state === "disponibile")).map((g) => {
      const raw = c.acc[g.key]; const n = raw === undefined ? g.disp : int(raw);
      return { g, raw, n, diff: Number.isNaN(n) ? NaN : n - g.disp };
    });
    const nums = [...rollRows, ...accRows];
    // Quello in più: prima i pezzi uguali senza campata (come fa il server),
    // il resto entra in inventario. Serve per dire prima quanto entra.
    const usedLoose = new Set();
    const takeLoose = (test, n, units = false) => {
      let got = 0;
      for (const x of stock()) {
        if (got >= n) break;
        if (x.loc || x.state !== "disponibile" || usedLoose.has(x.id) || !test(x)) continue;
        usedLoose.add(x.id); got += units ? x.u : 1;
      }
      return Math.min(got, n);
    };
    const creates = [];
    rollRows.forEach(({ g, diff }) => {
      if (!(diff > 0)) return;
      const n = diff - takeLoose((p) => !isLot(p) && p.pk === g.pk && p.type === g.type && p.w === g.w && p.l === g.l, diff);
      if (n > 0) creates.push(`${pl(n, "bobina", "bobine")} ${g.product} ${dims(g)}`);
    });
    accRows.forEach(({ g, diff }) => {
      if (!(diff > 0)) return;
      const n = diff - takeLoose((x) => isLot(x) && x.pk === g.pk && (x.variant || "") === g.variant, diff, true);
      if (n > 0) creates.push(`${n} ${unitOf(g.product, n)} ${g.product}`);
    });
    (c.extra || []).forEach((x) => {
      const pk = pkOfName(x.product);
      if (x.kind === "acc") {
        const n = x.n - (pk ? takeLoose((y) => isLot(y) && y.pk === pk && !y.variant, x.n, true) : 0);
        if (n > 0) creates.push(`${n} ${unitOf(x.product, n)} ${x.product}`);
        return;
      }
      const n = x.n - (pk ? takeLoose((p) => !isLot(p) && p.pk === pk && p.type === x.kind && p.w === x.w && p.l === x.l, x.n) : 0);
      if (n > 0) creates.push(`${x.kind === "intero" ? pl(n, "bobina", "bobine") : pl(n, "residuo", "residui")} ${x.product} ${f(x.w)} × ${f(x.l)} m`);
    });
    return {
      rollRows, resRows, accRows, creates,
      badNum: nums.some((x) => Number.isNaN(x.n) || x.n < 0),
      badSize: resRows.some((x) => x.badSize),
      get bad() { return this.badNum || this.badSize; },
      less: nums.some((x) => x.diff < 0) || resRows.some((x) => !x.ok),
      more: nums.some((x) => x.diff > 0),
      diffs: nums.filter((x) => x.diff).length + resRows.filter((x) => !x.ok || x.resized).length + (c.extra || []).length,
      imp: stock().filter((p) => p.loc === id && p.state !== "disponibile").length,
    };
  }
  function countPanel(id) {
    const m = countModel(id); const c = S.ui.cnt;
    const badge = (d) => (Number.isNaN(d) ? `<span class="mz-cnt-d is-bad">?</span>` : d ? `<span class="mz-cnt-d ${d < 0 ? "is-less" : "is-more"}">${d > 0 ? "+" : "−"}${Math.abs(d)}</span>` : `<span class="mz-cnt-d is-ok" aria-label="giusto">✓</span>`);
    // − e + accanto al numero: si conta col pollice, senza aprire la tastiera.
    const stepper = (t, i, key, raw, have, label) => `<div class="mz-step"><button type="button" class="mz-step-b" data-mz-act="cnt-step" data-mz-t="${t}" data-mz-k="${esc(key)}" data-mz-v="-1" aria-label="Uno in meno">−</button><input id="mz-cnt-${t}-${i}" inputmode="numeric" aria-label="${label}" data-mz-in="cnt${t}" data-mz-k="${esc(key)}" value="${esc(raw ?? String(have))}"><button type="button" class="mz-step-b" data-mz-act="cnt-step" data-mz-t="${t}" data-mz-k="${esc(key)}" data-mz-v="1" aria-label="Uno in più">+</button></div>`;
    const rolls = m.rollRows.map(({ g, raw, diff }, i) => `<div class="mz-cnt-row${diff ? " is-diff" : ""}"><div><span class="mz-dims">${esc(g.product)}</span> · ${dims(g)}<div class="mz-meta">${g.disp.length === 1 ? "ne risulta 1" : `ne risultano ${g.disp.length}`}</div></div>
        <div class="mz-tight">${stepper("r", i, g.key, raw, g.disp.length, "Quante ce ne sono")}${badge(diff)}</div></div>`).join("");
    const res = m.resRows.map(({ p, ok, sz, w, l, badSize, resized }, i) => `<div class="mz-cnt-row${ok && !resized ? "" : " is-diff"}${sz ? " has-size" : ""}"><div><span class="mz-dims">${dims(p)}</span>${p.code ? ` <span class="mz-code mz-small">${esc(p.code)}</span>` : ""}<div class="mz-meta">${esc(typeName(p).toLowerCase())} · ${esc(p.product)}</div>
          ${ok ? `<button type="button" class="mz-link mz-cnt-sizebtn" data-mz-act="cnt-size" data-mz-id="${esc(p.id)}" aria-expanded="${!!sz}">${sz ? "No, la misura è giusta" : "Misura diversa?"}</button>` : ""}</div>
        <div class="mz-seg mz-cnt-seg" role="group" aria-label="C'è o manca"><button type="button" class="mz-seg-b${ok ? " is-sel" : ""}" data-mz-act="cnt-res" data-mz-id="${esc(p.id)}" data-mz-v="si" aria-pressed="${ok}">C'è</button><button type="button" class="mz-seg-b is-miss${ok ? "" : " is-sel"}" data-mz-act="cnt-res" data-mz-id="${esc(p.id)}" data-mz-v="no" aria-pressed="${!ok}">Manca</button></div>
        ${sz ? `<div class="mz-cnt-size"><label class="mz-f mz-f-xs">Larg. m<input id="mz-cnt-sw-${i}" inputmode="decimal" data-mz-in="cntsw" data-mz-k="${esc(p.id)}" value="${esc(sz.w)}"></label><span class="mz-cnt-x" aria-hidden="true">×</span><label class="mz-f mz-f-xs">Lung. m<input id="mz-cnt-sl-${i}" inputmode="decimal" data-mz-in="cntsl" data-mz-k="${esc(p.id)}" value="${esc(sz.l)}"></label>
          ${resized ? `<span class="mz-cnt-d is-more mz-cnt-newsize">diventa ${f(w)} × ${f(l)} m</span>` : badSize ? `<span class="mz-cnt-d is-bad">?</span>` : `<span class="mz-small mz-muted">scrivi la misura vera</span>`}</div>` : ""}</div>`).join("");
    const accs = m.accRows.map(({ g, raw, diff }, i) => `<div class="mz-cnt-row${diff ? " is-diff" : ""}"><div><span class="mz-dims">${esc(accName(g))}</span><div class="mz-meta">ne risultano ${g.disp} ${esc(unitOf(g.product, g.disp))}</div></div>
        <div class="mz-tight">${stepper("a", i, g.key, raw, g.disp, "Quanti ce ne sono")}${badge(diff)}</div></div>`).join("");
    const empty = !rolls && !res && !accs && !c.extra.length;
    const missing = m.less ? `<div class="mz-cnt-miss"><div class="mz-f-label">Quello che manca</div><div class="mz-chips">${[["senza", "Lascialo senza campata"], ["togli", "Toglilo dall'inventario"]].map(([k, l]) => `<button type="button" class="mz-btn${c.missing === k ? " is-sel" : ""}" data-mz-act="cnt-miss" data-mz-v="${k}" aria-pressed="${c.missing === k}">${l}</button>`).join("")}</div>
        <p class="mz-small mz-muted">${c.missing === "togli" ? "Esce dall'inventario: fallo solo se sei sicuro che non c'è più." : "Resta in inventario fra i pezzi senza campata, finché non lo ritrovi."}</p></div>` : "";
    const asks = [m.creates.length && `Entrano in inventario: ${m.creates.join(", ")}.`, c.missing === "togli" && m.less && "Quello che manca esce dall'inventario."].filter(Boolean);
    const save = c.confirm
      ? `<div class="mz-calc is-warn">${asks.map(esc).join("<br>")} Confermi?</div><div class="mz-row"><button type="button" class="mz-btn ${c.missing === "togli" && m.less ? "is-danger" : "is-primary"}" data-mz-act="cnt-save" ${S.busy ? "disabled" : ""}>Sì, salva la conta</button><button type="button" class="mz-btn" data-mz-act="cnt-noconf">No</button></div>`
      : `<div class="mz-row"><button type="button" class="mz-btn is-primary" data-mz-act="cnt-save" ${S.busy || m.bad || c.add ? "disabled" : ""}>${m.diffs ? `Salva la conta (${pl(m.diffs, "differenza", "differenze")})` : "Tutto giusto: salva la conta"}</button>${countHasMarks(c) ? `<button type="button" class="mz-btn" data-mz-act="cnt-later">Continua dopo</button>` : ""}</div>
        ${countHasMarks(c) ? `<p class="mz-small mz-muted">Quello che hai segnato resta su questo telefono finché non salvi la conta.</p>` : ""}`;
    const resumed = c.resumed ? `<div class="mz-cnt-resumed"><span>Hai ripreso la conta lasciata a metà (${esc(stamp(new Date(c.resumed).toISOString()))}).</span><button type="button" class="mz-link" data-mz-act="cnt-restart">Ricomincia da capo</button></div>` : "";
    return `<div class="mz-form mz-count">
      ${resumed}
      <p class="mz-small mz-muted">${empty ? "Per il gestionale questa campata è vuota. Se è così, salva la conta; se dentro c'è qualcosa, aggiungilo con «C'è altro» qui sotto." : "Qui sotto c'è quello che risulta. Guarda cosa c'è davvero e cambia solo quello che non torna."}</p>
      ${rolls ? `<h4 class="mz-sub">Bobine intere</h4>${rolls}` : ""}
      ${res ? `<h4 class="mz-sub">Residui</h4>${res}` : ""}
      ${accs ? `<h4 class="mz-sub">Accessori</h4>${accs}` : ""}
      ${countExtraHtml(id)}
      ${m.imp ? `<p class="mz-small mz-muted">${pl(m.imp, "pezzo impegnato", "pezzi impegnati")} per gli ordini: non si contano qui, si gestiscono da Spedizioni.</p>` : ""}
      ${missing}
      ${m.more || c.extra.length ? `<p class="mz-small mz-muted">Quello in più lo prendo prima dai pezzi uguali senza campata; se lì non c'è, entra in inventario in questa campata.</p>` : ""}
      ${m.badNum ? `<div class="mz-calc is-bad">Scrivi un numero in ogni riga.</div>` : ""}
      ${m.badSize ? `<div class="mz-calc is-bad">Scrivi la misura vera del residuo: larghezza e lunghezza in metri.</div>` : ""}
      ${save}
    </div>`;
  }
  // «Trovato in più»: le righe aggiunte e il modulo per aggiungerne un'altra.
  function blankAdd(kind, id) {
    const turf = kind !== "acc"; const names = modelChoices(turf);
    // Proposto: il modello che c'è già in questa campata, se c'è.
    const here = turf ? stockLines(id).lines.find((l) => l.kind !== "acc") : null;
    const product = (here && names.includes(here.text) ? here.text : names[0]) || "";
    const size = kind === "intero" ? commonSize(product) : null;
    return { kind, product, w: size ? f(size.w) : kind === "acc" ? "" : "2", l: size ? f(size.l) : kind === "intero" ? "25" : "", n: "1", err: "" };
  }
  function countExtraHtml(id) {
    const c = S.ui.cnt; const A = c.add;
    const rows = c.extra.map((x, i) => `<div class="mz-cnt-row is-diff is-add"><div><span class="mz-dims">${esc(x.product)}</span>${x.kind === "acc" ? "" : ` · ${esc(f(x.w))} × ${esc(f(x.l))} m`}<div class="mz-meta">${x.kind === "acc" ? `${x.n} ${esc(unitOf(x.product, x.n))}` : `${x.kind === "intero" ? pl(x.n, "bobina intera", "bobine intere") : pl(x.n, "residuo", "residui")}`} · trovato qui</div></div>
        <div class="mz-tight"><span class="mz-cnt-d is-more">+${x.n}</span><button type="button" class="mz-btn mz-x" data-mz-act="cnt-extra-del" data-mz-v="${i}" aria-label="Togli la riga">×</button></div></div>`).join("");
    let form = "";
    if (A) {
      const turf = A.kind !== "acc"; const names = modelChoices(turf);
      const opts = names.map((n) => `<option value="${esc(n)}" ${n === A.product ? "selected" : ""}>${esc(n)}</option>`).join("");
      const nNum = int(A.n);
      form = `<div class="mz-cnt-add">
        <div class="mz-seg" role="group" aria-label="Che cosa hai trovato">${EXTRA_KINDS.map(([k, l]) => `<button type="button" class="mz-seg-b${A.kind === k ? " is-sel" : ""}" data-mz-act="cnt-add-kind" data-mz-v="${k}" aria-pressed="${A.kind === k}">${l}</button>`).join("")}</div>
        <label class="mz-f">${turf ? "Modello" : "Articolo"}<select id="mz-cnt-add-p" data-mz-in="cnt.add.product">${opts || `<option value="">Nessun ${turf ? "modello" : "articolo"} nel catalogo</option>`}</select></label>
        <div class="mz-row">${turf ? `<label class="mz-f mz-f-xs">Larg. m<input id="mz-cnt-add-w" inputmode="decimal" data-mz-in="cnt.add.w" value="${esc(A.w)}"></label>
          <label class="mz-f mz-f-xs">Lung. m<input id="mz-cnt-add-l" inputmode="decimal" data-mz-in="cnt.add.l" value="${esc(A.l)}" placeholder="metri"></label>` : ""}
          <label class="mz-f mz-f-xs">${turf ? "Quanti" : `Quanti${A.product ? ` (${esc(unitOf(A.product, nNum === 1 ? 1 : 2))})` : ""}`}<input id="mz-cnt-add-n" inputmode="numeric" data-mz-in="cnt.add.n" value="${esc(A.n)}"></label></div>
        <p class="mz-small mz-muted">${turf ? "Il modello" : "L'articolo"} non c'è nell'elenco? Aggiungilo prima nel catalogo (Impostazioni), così entra nei totali giusti.</p>
        ${A.err ? `<div class="mz-calc is-bad">${esc(A.err)}</div>` : ""}
        <div class="mz-row"><button type="button" class="mz-btn is-primary" data-mz-act="cnt-add-ok" ${names.length ? "" : "disabled"}>Aggiungi alla conta</button><button type="button" class="mz-btn" data-mz-act="cnt-add-no">Annulla</button></div>
      </div>`;
    }
    const open = A ? "" : `<button type="button" class="mz-btn mz-cnt-addbtn" data-mz-act="cnt-add-open">+ C'è altro che non è in elenco</button>`;
    return `<h4 class="mz-sub">Trovato in più</h4>${rows}${form}${open}`;
  }

  /* ---------- taglio fuori ordine ---------- */
  // Campioni, pezzo rovinato, uso interno: il pezzo si accorcia e resta dov'è.
  // I tagli per gli ordini restano a Spedizioni.
  function cutPanel(p) {
    const c = S.ui.cut; const L = num(c.l); const rest = L > 0 ? Math.round((p.l - L) * 100) / 100 : NaN;
    const calc = !(L > 0) ? `<div class="mz-calc">Si taglia per tutta la larghezza (${esc(f(p.w))} m).</div>`
      : rest < 0.05 ? `<div class="mz-calc is-bad">Il pezzo è lungo ${esc(f(p.l))} m: deve restare qualcosa.</div>`
        : `<div class="mz-calc">${dims(p)} → resta ${esc(f(p.w))} × ${esc(f(rest))} m${isForSamples("residuo", rest) ? " (per campioni)" : ""}</div>`;
    const stays = p.type === "intero" ? "La bobina diventa un residuo e resta in questa campata." : p.code ? `Il residuo resta in ${esc(placeName(p.loc))} con l'etichetta ${esc(p.code)}.` : `Il residuo resta in ${esc(placeName(p.loc))}.`;
    return `<div class="mz-form">
      <div class="mz-row"><label class="mz-f mz-f-narrow">Metri da tagliare<input id="mz-cut-l" inputmode="decimal" data-mz-in="cut.l" value="${esc(c.l)}" placeholder="es. 2"></label></div>
      <div class="mz-f-label">Perché</div>
      <div class="mz-chips">${CUT_REASONS.map((x) => `<button type="button" class="mz-btn${c.reason === x ? " is-sel" : ""}" data-mz-act="cut-reason" data-mz-v="${x}" aria-pressed="${c.reason === x}">${x}</button>`).join("")}</div>
      <label class="mz-f">${c.reason === "Altro" ? "Motivo" : "Nota (facoltativa)"}<input id="mz-cut-note" data-mz-in="cut.note" value="${esc(c.note)}" maxlength="120" placeholder="${c.reason === "Altro" ? "scrivi perché lo tagli" : "es. campioni per un cliente"}"></label>
      ${calc}
      <p class="mz-small mz-muted">${stays} I tagli per gli ordini si fanno da Spedizioni.</p>
      <div class="mz-row"><button type="button" class="mz-btn is-primary" data-mz-act="cut-save" data-mz-id="${esc(p.id)}" ${S.busy || !(L > 0) || rest < 0.05 ? "disabled" : ""}>Taglia</button></div>
    </div>`;
  }

  /* ---------- bobine uguali in una campata ---------- */
  function viewGroup(key) {
    const g = groupByKey(key);
    if (!g) return `${back("home", "Magazzino")}<div class="mz-panel mz-empty">Qui non ci sono più pezzi di questo tipo. ${goLink("home", "mz-link", "Torna al magazzino")}</div>`;
    const kind = (KIND[g.type] || KIND.residuo)[0].toLowerCase(); const all = [...g.disp, ...g.imp];
    const ids = new Set([...g.disp, ...g.imp].map((p) => p.id));
    const mv = S.ui.move;
    const orders = [...new Set(g.imp.map((p) => p.order).filter(Boolean))];
    return `${back(placeRoute(g.loc), placeName(g.loc), { direct: true })}
    <div class="mz-grid"><section class="mz-panel">
      <div class="mz-muted">${esc(g.product)} · ${esc(kind)} · ${esc(placeName(g.loc))}</div>
      <div class="mz-big">${dims(g)}</div>
      <p class="mz-chips"><span class="mz-chip mz-qty">${g.disp.length} pz disponibil${g.disp.length === 1 ? "e" : "i"}</span>${g.imp.length ? `<span class="mz-chip mz-st-impegnato">${g.imp.length} pz impegnat${g.imp.length === 1 ? "o" : "i"}</span>` : ""}</p>
      ${g.imp.length ? `<p class="mz-small mz-muted">Impegnati per ${orders.map((o) => `#${esc(o)}`).join(", ") || "un ordine"}: si gestiscono da Spedizioni.</p>` : ""}
      ${g.disp.length ? `<div class="mz-actions">${pbtn("gmove", "Sposta")}${g.type === "intero" ? pbtn("gcut", "Taglia una bobina") : ""}</div>` : ""}
      ${panelOpen() === "gcut" && g.disp.length ? cutPanel(g.disp[0]) : ""}
      ${panelOpen() === "gmove" ? `<div class="mz-form">
        <div class="mz-row"><label class="mz-f mz-f-narrow">Quante<input id="mz-mv-n" inputmode="numeric" data-mz-in="move.n" value="${esc(mv.n)}" placeholder="1–${g.disp.length}"></label>
        <label class="mz-f">Dove<select id="mz-mv-to" data-mz-in="move.to">${moveOpts(g.loc, mv.to)}</select></label>
        <button type="button" class="mz-btn is-primary" data-mz-act="gmove-save" data-mz-k="${esc(g.key)}" ${S.busy ? "disabled" : ""}>Sposta</button></div></div>` : ""}
      ${g.type !== "intero" ? `<h4 class="mz-sub">I pezzi, uno per uno</h4>${all.map((p) => goLink(`p-${p.id}`, "mz-cand", `<div><span class="mz-dims">${dims(p)}</span>${p.code ? ` <span class="mz-code mz-small">${esc(p.code)}</span>` : ""}<div class="mz-meta">${esc(typeName(p).toLowerCase())}${p.order ? ` · #${esc(p.order)}` : ""}</div></div><span class="mz-right">${pill(p)}${samplesChip(p)}</span>`)).join("")}` : ""}
    </section>
    ${histPanel(logFor((e) => (Array.isArray(e.ids) && e.ids.some((id) => ids.has(id))) || (Array.isArray(e.keys) && e.keys.includes([g.pk, g.w, g.l].join("|")) && Array.isArray(e.locs) && e.locs.includes(g.loc))))}</div>`;
  }

  /* ---------- un accessorio in una campata ---------- */
  function viewAcc(rest) {
    let key; try { key = decodeURIComponent(rest); } catch { key = rest; }
    const g = accByKey(key);
    if (!g) return `${back("home", "Magazzino")}<div class="mz-panel mz-empty">Qui non c'è più questo accessorio: forse è stato spostato o è uscito. ${goLink("home", "mz-link", "Torna al magazzino")}</div>`;
    const mv = S.ui.move; const u = (n) => unitOf(g.product, n);
    const ids = new Set(g.lots.map((x) => x.id));
    const lotsH = g.lots.length > 1 || g.lots.some((x) => x.note)
      ? `<h4 class="mz-sub">Lotti</h4>${g.lots.map((x) => `<div class="mz-cand"><div><span class="mz-dims">${x.u} ${esc(u(x.u))}</span><div class="mz-meta">dal ${esc(day(x.at))}${x.order ? ` · #${esc(x.order)}` : ""}${x.note ? ` · ${esc(x.note)}` : ""}</div></div><span class="mz-right">${pill(x)}</span></div>`).join("")}` : "";
    return `${back(placeRoute(g.loc), placeName(g.loc), { direct: true })}
    <div class="mz-grid"><section class="mz-panel">
      <div class="mz-muted">Accessorio · ${esc(placeName(g.loc))}</div>
      <div class="mz-big">${esc(g.product)}</div>
      ${g.variant ? `<div class="mz-muted">${esc(g.variant)}</div>` : ""}
      <p class="mz-chips"><span class="mz-chip mz-qty">${g.disp} ${esc(u(g.disp))} ${g.disp === 1 ? "disponibile" : "disponibili"}</span>${g.imp ? `<span class="mz-chip mz-st-impegnato">${g.imp} ${esc(u(g.imp))} ${g.imp === 1 ? "impegnato" : "impegnati"}</span>` : ""}</p>
      ${g.imp ? `<p class="mz-small mz-muted">Impegnati per ${g.orders.map((o) => `#${esc(o)}`).join(", ") || "un ordine"}: si gestiscono da Spedizioni.</p>` : ""}
      ${g.disp ? `<div class="mz-actions">${pbtn("amove", "Sposta")}</div>` : ""}
      ${panelOpen() === "amove" ? `<div class="mz-form">
        <div class="mz-row"><label class="mz-f mz-f-narrow">Quanti<input id="mz-mv-n" inputmode="numeric" data-mz-in="move.n" value="${esc(mv.n)}" placeholder="1–${g.disp}"></label>
        <button type="button" class="mz-btn" data-mz-act="amove-all">Tutti (${g.disp})</button>
        <label class="mz-f">Dove<select id="mz-mv-to" data-mz-in="move.to">${moveOpts(g.loc, mv.to)}</select></label>
        <button type="button" class="mz-btn is-primary" data-mz-act="amove-save" ${S.busy ? "disabled" : ""}>Sposta</button></div>
        <p class="mz-small mz-muted">Se ne sposti solo una parte, qui resta il resto.</p></div>` : ""}
      ${lotsH}
    </section>
    ${histPanel(logFor((e) => (Array.isArray(e.ids) && e.ids.some((x) => ids.has(x))) || (Array.isArray(e.keys) && e.keys.includes(`acc|${g.pk}`) && Array.isArray(e.locs) && e.locs.includes(g.loc))))}</div>`;
  }

  /* ---------- un pezzo ---------- */
  function viewPiece(id) {
    const p = S.by.get(id);
    if (!p) return `${back("home", "Magazzino")}<div class="mz-panel mz-empty">Pezzo non trovato: forse è stato usato, tolto o è già uscito. ${goLink("home", "mz-link", "Torna al magazzino")}</div>`;
    const free = p.state === "disponibile"; const open = panelOpen(); const mv = S.ui.move; const fx = S.ui.fix; const sc = S.ui.scrap;
    const wNew = num(fx.w ?? p.w); const lNew = num(fx.l ?? p.l);
    return `${back(placeRoute(p.loc), placeName(p.loc), { direct: true })}
    <div class="mz-grid"><section class="mz-panel">
      <div class="mz-muted">${esc(typeName(p))} · ${esc(p.product)}</div>
      <div class="mz-big">${dims(p)}</div>
      <p class="mz-chips">${pill(p)}<span class="mz-chip">${sqm(p)}</span>${p.code ? `<span class="mz-chip mz-code">${esc(p.code)}</span>` : p.type === "residuo" && labelsInUse() && !forSamples(p) ? `<span class="mz-chip mz-st-campioni">senza etichetta</span>` : ""}${samplesChip(p)}</p>
      ${forSamples(p) && free ? `<p class="mz-small mz-muted">Sotto la misura minima di vendita (2 × 0,5 m): serve per i campioni. Quando lo usi, «Togli» → «Usato per campioni».</p>` : ""}
      <div class="mz-small mz-muted">Campata: ${goLink(placeRoute(p.loc), "mz-link", esc(placeName(p.loc)))} · in magazzino dal ${esc(day(p.at))}${p.note ? `<br>${esc(p.note)}` : ""}</div>
      ${!free ? `<p class="mz-small mz-muted">Impegnato${p.order ? ` per l'ordine #${esc(p.order)}` : ""}: taglio, misura e uscita si gestiscono da Spedizioni. Qui puoi solo dire dove si trova.</p>` : ""}
      ${free && fitsOf(p).length ? `<div class="mz-note is-fit"><b>Va bene per ${fitsOf(p).length === 1 ? "un ordine" : `${fitsOf(p).length} ordini`} da preparare</b>${fitsOf(p).map((x) => `<span>${fitLine(p, x)}</span>`).join("")}<small>Tienilo da parte: non tagliarlo per altro.</small></div>` : ""}
      ${free && p.type === "residuo" && !forSamples(p) && ageDays(p) >= IDLE_DAYS ? `<p class="mz-small mz-warn-t">Fermo in magazzino ${ageText(ageDays(p))}.</p>` : ""}
      <div class="mz-actions">${pbtn("move", "Sposta")}${free ? pbtn("cut", "Taglia") : ""}${free ? pbtn("fix", "Correggi misura") : ""}${p.type === "residuo" ? pbtn("label", p.code ? "Etichetta" : "Attacca l'etichetta") : ""}${free && p.type === "residuo" ? pbtn("scrap", "Togli") : ""}</div>
      ${open === "label" ? labelPanel(p) : ""}
      ${open === "cut" ? cutPanel(p) : ""}
      ${open === "move" ? `<div class="mz-form"><div class="mz-row"><label class="mz-f">Dove<select id="mz-mv-to" data-mz-in="move.to">${moveOpts(p.loc, mv.to)}</select></label><button type="button" class="mz-btn is-primary" data-mz-act="move-piece" ${S.busy ? "disabled" : ""}>Sposta</button></div></div>` : ""}
      ${open === "fix" ? `<div class="mz-form"><div class="mz-row">
          <label class="mz-f">Larghezza (m)<input id="mz-fix-w" inputmode="decimal" data-mz-in="fix.w" value="${esc(fx.w ?? f(p.w))}"></label>
          <label class="mz-f">Lunghezza (m)<input id="mz-fix-l" inputmode="decimal" data-mz-in="fix.l" value="${esc(fx.l ?? f(p.l))}"></label></div>
          <label class="mz-f">Perché (facoltativo)<input id="mz-fix-why" data-mz-in="fix.why" value="${esc(fx.why || "")}" placeholder="es. rimisurato col metro"></label>
          ${wNew > 0 && lNew > 0 ? `<div class="mz-calc">${dims(p)} → ${f(wNew)} × ${f(lNew)} m · ${f(wNew * lNew)} mq</div>` : `<div class="mz-calc is-bad">Scrivi larghezza e lunghezza.</div>`}
          <div class="mz-row"><button type="button" class="mz-btn is-primary" data-mz-act="fix-save" ${S.busy ? "disabled" : ""}>Salva la misura</button></div></div>` : ""}
      ${open === "scrap" ? `<div class="mz-form"><div class="mz-chips">${["Usato per campioni", "Rovinato", "Altro"].map((reason) => `<button type="button" class="mz-btn${sc.reason === reason ? " is-sel" : ""}" data-mz-act="scrap-reason" data-mz-v="${reason}">${reason}</button>`).join("")}</div>
          ${sc.confirm ? `<div class="mz-calc is-warn">Il residuo esce dall'inventario${sc.reason === "Usato per campioni" ? " (va nei campioni)" : ""}. Confermi?</div><div class="mz-row"><button type="button" class="mz-btn is-danger" data-mz-act="scrap-save" ${S.busy ? "disabled" : ""}>Sì, togli</button><button type="button" class="mz-btn" data-mz-act="scrap-no">No</button></div>`
            : `<div class="mz-row"><button type="button" class="mz-btn is-danger" data-mz-act="scrap-ask">Togli questo residuo</button></div>`}</div>` : ""}
    </section>
    ${histPanel(logFor((e) => Array.isArray(e.ids) && e.ids.includes(p.id)), "Storico")}</div>`;
  }

  const labelsInUse = () => (Number(S.data && S.data.codeNext) || FIRST_CODE) > FIRST_CODE;
  function labelPanel(p) {
    return `<div class="mz-form">
      <p class="mz-small mz-muted">${p.code ? `Ora ha l'etichetta <b class="mz-code">${esc(p.code)}</b>. Se è rovinata, attaccane una nuova e scrivi qui il suo codice, oppure ristampa questa.` : "Prendi un'etichetta nuova dal foglio, attaccala al tubo e scrivi qui il suo codice. Dal telefono basta inquadrarla e scegliere questo residuo."}</p>
      <div class="mz-row"><label class="mz-f mz-f-narrow">${p.code ? "Codice nuovo" : "Codice"}<input id="mz-code" data-mz-in="code.v" value="${esc(S.ui.code.v)}" placeholder="R10001" autocapitalize="characters" autocomplete="off" spellcheck="false"></label>
        <button type="button" class="mz-btn is-primary" data-mz-act="label-save" ${S.busy ? "disabled" : ""}>${p.code ? "Cambia" : "Attacca"}</button></div>
      ${p.code ? `<div class="mz-row"><button type="button" class="mz-btn" data-mz-act="reprint" data-mz-v="${esc(p.code)}">Ristampa ${esc(p.code)}</button><button type="button" class="mz-btn is-danger" data-mz-act="label-remove" ${S.busy ? "disabled" : ""}>Stacca l'etichetta</button></div>` : ""}
    </div>`;
  }

  /* ---------- un'etichetta dei residui, inquadrata ---------- */
  function viewCode(raw) {
    const code = normalizeResidueCode(raw);
    if (!code) return `${back("home", "Magazzino")}<div class="mz-panel mz-empty">«${esc(raw)}» non è il codice di un'etichetta dei residui.</div>`;
    const hist = histPanel(logFor((e) => String(e.text || "").includes(code)), "Storico dell'etichetta");
    const n = Number(code.slice(1));
    if (n < FIRST_CODE || n >= (Number(S.data.codeNext) || FIRST_CODE)) {
      return `${back("home", "Magazzino")}<div class="mz-grid"><section class="mz-panel"><div class="mz-muted">Etichetta dei residui</div><div class="mz-big mz-code">${esc(code)}</div>
        <p class="mz-muted">Questo codice non risulta stampato dal portale. Le etichette dei residui si stampano da «Campate ed etichette» → «Residui».</p></section>${hist}</div>`;
    }
    const here = recentBay();
    const all = pieces().filter((p) => p.type === "residuo" && !p.code && !forSamples(p));
    const pk = all.some((p) => p.pk === S.ui.att.pk) ? S.ui.att.pk : "";
    const list = all.filter((p) => !pk || p.pk === pk).sort((a, b) => a.product.localeCompare(b.product, "it") || b.l - a.l || a.w - b.w);
    const prods = productList().filter(([k]) => all.some((p) => p.pk === k));
    const row = (p) => `<div class="mz-cand is-put"><div><span class="mz-dims">${dims(p)}</span> · ${esc(p.product)}<div class="mz-meta">${esc(placeName(p.loc))} · ${sqm(p)}${p.state === "impegnato" ? ` · impegnato${p.order ? ` #${esc(p.order)}` : ""}` : ""}</div></div>
      <div class="mz-tight"><button type="button" class="mz-btn is-primary" data-mz-act="attach" data-mz-id="${esc(p.id)}" data-mz-v="${esc(code)}" ${S.busy ? "disabled" : ""}>È questo</button></div></div>`;
    const inHere = here ? list.filter((p) => p.loc === here) : [];
    const others = here ? list.filter((p) => p.loc !== here) : list;
    return `${back("home", "Magazzino")}
    <div class="mz-grid"><section class="mz-panel">
      <div class="mz-muted">Etichetta dei residui</div>
      <div class="mz-big mz-code">${esc(code)}</div>
      <p class="mz-chips"><span class="mz-chip mz-st-libera">libera</span></p>
      <div class="mz-note"><b>A quale residuo la stai attaccando?</b> Sceglilo qui sotto: da ora, inquadrando questa etichetta, si apre lui.</div>
      ${prods.length > 1 ? `<label class="mz-f">Modello<select id="mz-att-pk" data-mz-in="att.pk"><option value="">Tutti (${all.length})</option>${prods.map(([k, label]) => `<option value="${esc(k)}" ${k === pk ? "selected" : ""}>${esc(label)}</option>`).join("")}</select></label>` : ""}
      ${inHere.length ? `<h4 class="mz-sub">In ${esc(here)}, la campata che hai aperto</h4>${inHere.map(row).join("")}` : ""}
      ${others.length ? `${inHere.length ? `<h4 class="mz-sub">Negli altri posti</h4>` : ""}${others.map(row).join("")}` : ""}
      ${list.length ? "" : none(all.length ? "Nessun residuo senza etichetta di questo modello." : "Non ci sono residui senza etichetta.")}
      <p class="mz-small mz-muted">Il residuo non c'è nell'elenco? Se non è in inventario, caricalo con «+ Carica giacenza» (tipo «Residuo») e inquadra di nuovo l'etichetta. Se ha già un'etichetta rovinata, apri il residuo e usa «Etichetta» → «Cambia».</p>
    </section>${hist}</div>`;
  }

  /* ---------- Carico container ---------- */
  const blankRow = () => ({ product: "", w: "", l: "", n: "", loc: "" });
  function loadState() { S.ui.load ||= { ref: "", rows: [blankRow()] }; return S.ui.load; }
  // Il nome scritto si porta alla grafia dell'elenco («cedro 30 mm» → «Cedro 30 mm»).
  const loadName = (raw) => { const t = String(raw || "").trim(); const hit = modelChoices(true).find((n) => n.toLowerCase() === t.toLowerCase()); return hit || t; };
  function loadRows() { return loadState().rows.map((r) => ({ product: loadName(r.product), w: num(r.w), l: num(r.l), n: int(r.n), loc: r.loc || "" })); }
  function rowProblem(r) {
    if (!r.product && !(r.n > 0)) return "";
    if (!r.product) return "manca il modello";
    if (!inCatalog(r.product, true)) return `«${r.product}» non è un modello del catalogo: sceglilo dall'elenco (o aggiungilo prima in Impostazioni → Prodotti e listino)`;
    if (!(r.w > 0 && r.w <= 10)) return "larghezza non valida";
    if (!(r.l > 0 && r.l <= 200)) return "lunghezza non valida";
    if (!(r.n >= 1 && r.n <= 500)) return "quante: da 1 a 500";
    return "";
  }
  function commonSize(product) {
    const label = String(product || "").trim().toLowerCase(); if (!label) return null;
    const counts = new Map();
    pieces().filter((p) => p.type === "intero" && (p.product.toLowerCase() === label || p.raw.toLowerCase() === label)).forEach((p) => { const k = `${p.w}x${p.l}`; counts.set(k, (counts.get(k) || 0) + 1); });
    const best = [...counts].sort((a, b) => b[1] - a[1])[0]; if (!best) return null;
    const [w, l] = best[0].split("x").map(Number); return { w, l };
  }
  function loadSummary() {
    const rows = loadRows(); const filled = rows.filter((r) => r.product || r.n > 0); const problems = rows.map(rowProblem);
    const total = filled.reduce((s, r) => s + (r.n > 0 ? r.n : 0), 0); const loose = filled.filter((r) => !r.loc).reduce((s, r) => s + (r.n > 0 ? r.n : 0), 0);
    return { filled, problems, total, loose, ok: Boolean(filled.length) && problems.every((p) => !p) && total <= LOAD_MAX };
  }
  function loadFoot() {
    const { filled, problems, total, loose, ok } = loadSummary();
    return `${problems.map((p, i) => (p ? `<div class="mz-err">Riga ${i + 1}: ${esc(p)}</div>` : "")).join("")}
      ${filled.length ? `<div class="mz-calc${ok ? "" : " is-warn"}">${pl(total, "bobina", "bobine")} in ${pl(filled.length, "riga", "righe")}${loose ? ` · ${loose} senza campata` : ""}${total > LOAD_MAX ? ` · massimo ${LOAD_MAX} per carico` : ""}</div>` : none("Scrivi almeno una riga.")}
      ${S.ui.loadErr ? `<div class="mz-err">${esc(S.ui.loadErr)}</div>` : ""}
      ${S.ui.loadConfirm && ok
        ? `<div class="mz-calc is-warn">Entrano in inventario ${pl(total, "bobina intera", "bobine intere")}. Confermi?</div><div class="mz-row"><button type="button" class="mz-btn is-primary" data-mz-act="ld-save" ${S.busy ? "disabled" : ""}>Sì, carica</button><button type="button" class="mz-btn" data-mz-act="ld-no">No</button></div>`
        : `<div class="mz-row"><button type="button" class="mz-btn is-primary" data-mz-act="ld-ask" ${ok && !S.busy ? "" : "disabled"}>Carica ${total ? pl(total, "bobina", "bobine") : ""}</button></div>`}`;
  }
  function refreshLoadFoot() { const el = root.querySelector("#mz-ld-foot"); if (el) el.innerHTML = loadFoot(); }
  function viewLoad() {
    const L = loadState();
    const locOpts = (sel) => `<option value="">Senza campata</option>${bays().map((b) => `<option value="${esc(b.id)}" ${b.id === sel ? "selected" : ""}>${esc(b.id)}</option>`).join("")}`;
    return `<div class="mz-grid mz-grid-load"><section class="mz-panel"><h3 class="mz-h">Carico container</h3>
      <label class="mz-f">Riferimento (facoltativo)<input id="mz-ld-ref" data-mz-in="ld.ref" value="${esc(L.ref)}" placeholder="es. container 12 · fattura 345"></label>
      <datalist id="mz-prod-list">${modelChoices(true).map((label) => `<option value="${esc(label)}">`).join("")}</datalist>
      ${L.rows.map((r, i) => `<div class="mz-loadrow">
        <label class="mz-f mz-c-prod">Modello<input id="mz-ld-${i}-product" list="mz-prod-list" data-mz-in="ld.${i}.product" value="${esc(r.product)}" placeholder="es. Tasso 40 mm" autocomplete="off"></label>
        <label class="mz-f">Larg. m<input id="mz-ld-${i}-w" inputmode="decimal" data-mz-in="ld.${i}.w" value="${esc(r.w)}"></label>
        <label class="mz-f">Lung. m<input id="mz-ld-${i}-l" inputmode="decimal" data-mz-in="ld.${i}.l" value="${esc(r.l)}"></label>
        <label class="mz-f">Quante<input id="mz-ld-${i}-n" inputmode="numeric" data-mz-in="ld.${i}.n" value="${esc(r.n)}"></label>
        <label class="mz-f mz-c-loc">Campata<select id="mz-ld-${i}-loc" data-mz-in="ld.${i}.loc">${locOpts(r.loc)}</select></label>
        <button type="button" class="mz-btn mz-x" data-mz-act="ld-del" data-mz-v="${i}" aria-label="Togli la riga" ${L.rows.length < 2 ? "disabled" : ""}>×</button></div>`).join("")}
      <div class="mz-actions"><button type="button" class="mz-btn" data-mz-act="ld-add">+ Riga</button><button type="button" class="mz-btn" data-mz-act="ld-copy" ${L.rows.length ? "" : "disabled"}>Copia l'ultima riga</button></div>
      <div class="mz-form" id="mz-ld-foot">${loadFoot()}</div></section>
      <section class="mz-panel mz-help"><h3 class="mz-h">Come si fa</h3>
      <ol class="mz-small">
        <li>Una riga per ogni gruppo di bobine uguali che va nella stessa campata (es. 20 Tasso 2 × 25 in A1-1).</li>
        <li>Niente etichette sulle bobine intere: si contano per campata.</li>
        <li>«Carica» le mette in inventario, già nella campata giusta. Se non sai ancora dove vanno, lascia «Senza campata» e sistemale dopo con «Metti qui».</li>
      </ol>
      <p class="mz-small mz-muted">Per un rotolo singolo o gli accessori usa «+ Carica giacenza» in alto.</p></section></div>`;
  }

  /* ---------- Campate ed etichette ---------- */
  const genWall = () => wallBays(S.ui.gen, bays().map((b) => b.id));
  // Disegno della parete: montanti grigi, traversa blu sotto i piani alti,
  // i codici al loro posto (sopra in alto, sotto in basso).
  function wallDrawing(w) {
    if (!w.count || w.error && !w.dup.length) return "";
    const cells = [];
    for (let f = w.floors; f >= 1; f -= 1) {
      for (let c = 1; c <= w.count; c += 1) {
        const b = w.list.find((x) => x.campata === c && x.floor === f);
        const dup = w.dup.includes(b.id);
        cells.push(`<span class="mz-wall-cell${c === 1 ? " is-c1" : ""}${f > 1 ? " is-beam" : " is-ground"}${dup ? " is-dup" : ""}"><b class="mz-code">${esc(b.id)}</b>${b.note ? `<small>${esc(b.note)}</small>` : ""}</span>`);
      }
    }
    for (let c = 1; c <= w.count; c += 1) cells.push(`<span class="mz-wall-foot">${c}</span>`);
    return `<div class="mz-wall" aria-label="Anteprima: ${esc(w.name || "parete")}"><div class="mz-wall-grid" style="--cols:${w.count}">${cells.join("")}</div>
      <div class="mz-wall-dir mz-small mz-muted"><span>← sinistra</span><span>campate, guardando lo scaffale</span><span>destra →</span></div></div>`;
  }
  const groupsOfBays = () => [...new Set(bays().map(bayGroupOf))];
  function labelItems() {
    const set = S.ui.lab.set;
    const list = set.startsWith("one:") ? bays().filter((b) => b.id === set.slice(4)) : set === "tutte" ? bays() : bays().filter((b) => bayGroupOf(b) === set);
    return list.map((b) => ({ url: bayLabelUrl(b.id), big: b.id, l1: b.name || "Campata", l2: b.note || "", foot: "Inquadra: cosa c'è qui" }));
  }
  const labelFmt = () => LABEL_FORMATS[S.ui.lab.fmt] || LABEL_FORMATS.big;
  const labelStart = () => { const n = int(S.ui.lab.start); return n >= 1 && n <= perSheet(labelFmt()) ? n : 1; };
  function labelSheet(items, F = labelFmt(), start = labelStart(), fmtKey = S.ui.lab.fmt) {
    const per = perSheet(F); const cells = [];
    for (let i = 1; i < start; i += 1) cells.push(`<div class="mz-lab is-skip"></div>`);
    items.slice(0, per + 1 - start).forEach((it) => cells.push(`<div class="mz-lab">${qrSvg(it.url)}<div class="mz-lab-t"><b>${esc(it.big)}</b>${FLOOR_WORDS.has(it.l2) ? `<span class="is-floor">${esc(it.l2.toUpperCase())}</span>` : it.l2 ? `<span>${esc(it.l2)}</span>` : ""}<span class="is-name">${esc(it.l1)}</span></div></div>`));
    while (cells.length < per) cells.push(`<div class="mz-lab"></div>`);
    // Margini e passo del foglio vero (le % del padding sono sempre sulla larghezza: 210 mm).
    const st = `--cols:${F.cols};--rows:${F.rows};--lw:${F.w};--lh:${F.h};padding:${(F.y0 / 210 * 100).toFixed(2)}% ${(F.x0 / 210 * 100).toFixed(2)}%;column-gap:${((F.dx - F.w) / 210 * 100).toFixed(2)}%`;
    return `<div class="mz-sheet is-${fmtKey in LABEL_FORMATS ? fmtKey : "big"}" style="${st}">${cells.join("")}</div>`;
  }
  // Etichette dei residui: fogli di codici nuovi oppure la ristampa di uno.
  const resFmtKey = () => (RESIDUE_LABEL_FORMATS.includes(S.ui.lab.rfmt) ? S.ui.lab.rfmt : "small");
  const resFmt = () => LABEL_FORMATS[resFmtKey()];
  const resStart = () => { const n = int(S.ui.lab.rstart); return n >= 1 && n <= perSheet(resFmt()) ? n : 1; };
  const resSheets = () => { const n = int(S.ui.lab.sheets); return n >= 1 && n <= 10 ? n : 1; };
  const resCount = () => resSheets() * perSheet(resFmt()) - (resStart() - 1);
  const codeItem = (code, p = null) => ({ url: residueLabelUrl(code), big: code, l1: p ? p.product : "Residuo", l2: p ? dims(p) : "Attaccala al tubo", foot: p ? "Ristampa" : "e inquadrala" });
  function residueLabelItems() {
    const rp = S.ui.lab.reprint;
    if (rp) return [codeItem(rp, pieces().find((x) => x.code === rp) || null)];
    return codeRange(`R${Number(S.data.codeNext) || FIRST_CODE}`, resCount()).map((c) => codeItem(c));
  }
  function residueLabels() {
    const F = resFmt(); const per = perSheet(F); const rp = S.ui.lab.reprint; const items = residueLabelItems();
    const res = pieces().filter((p) => p.type === "residuo" && !forSamples(p)); const withCode = res.filter((p) => p.code).length;
    const libsOk = LIBS.pdf.ready() && LIBS.qr.ready();
    const lastPrint = (S.data.log || []).filter((e) => e.kind === "etichette").slice(-1)[0];
    const fmts = `<div class="mz-f-label">Formato</div><div class="mz-fmts" role="group" aria-label="Formato delle etichette dei residui">${RESIDUE_LABEL_FORMATS.map((k) => { const x = LABEL_FORMATS[k]; return `<button type="button" class="mz-fmt${resFmtKey() === k ? " is-sel" : ""}" data-mz-act="rfmt" data-mz-v="${k}" aria-pressed="${resFmtKey() === k}"><b>${esc(x.label)}${k === "small" ? ` <em>consigliate</em>` : ""}</b><span>${esc(x.note)}</span><span>QR ${x.qr} mm · si inquadra da ${esc(x.reach)}</span></button>`; }).join("")}</div>`;
    const startField = per > 1 ? `<label class="mz-f">Parti dall'etichetta n. (per i fogli già iniziati, da 1 a ${per})<input id="mz-lab-rstart" inputmode="numeric" data-mz-in="lab.rstart" value="${esc(S.ui.lab.rstart)}"></label>` : "";
    const print = `<p class="mz-small mz-muted">Stampa con «Dimensioni effettive» (100%), tipo carta «Etichette».</p>${labelSheet(items, F, resStart(), resFmtKey())}<p class="mz-small mz-muted">Anteprima del primo foglio.</p>`;
    const head = `<p class="mz-small mz-muted">Una per residuo, attaccata al <b>tubo</b>: resta col rotolo anche quando lo tagli. Si stampano vuote e i codici sono sempre nuovi. Quando ne attacchi una, inquadrala col telefono e scegli a quale residuo appartiene.</p>
      <div class="mz-calc${res.length && withCode < res.length ? " is-warn" : ""}">${res.length ? `${pl(res.length, "residuo", "residui")} in magazzino · ${withCode} con l'etichetta · ${res.length - withCode} senza` : "Nessun residuo in magazzino."}</div>`;
    if (rp) {
      const p = pieces().find((x) => x.code === rp);
      return `${head}<div class="mz-note">Ristampa di <b class="mz-code">${esc(rp)}</b>${p ? `<br>${esc(p.product)} · ${dims(p)}` : ""}<br>Stesso codice, per sostituire l'etichetta rovinata.</div>${fmts}${startField}
        <div class="mz-row mz-gap"><button type="button" class="mz-btn is-primary" data-mz-act="res-pdf" ${libsOk ? "" : "disabled"}>Scarica il PDF</button><button type="button" class="mz-btn" data-mz-act="reprint-no">Annulla</button></div>${print}`;
    }
    const last = S.ui.lab.last;
    return `${head}${fmts}
      <div class="mz-row"><label class="mz-f mz-f-xs">Fogli<input id="mz-lab-sheets" inputmode="numeric" data-mz-in="lab.sheets" value="${esc(S.ui.lab.sheets)}" maxlength="2"></label>${startField}</div>
      <div class="mz-calc">${pl(items.length, "codice nuovo", "codici nuovi")}: ${esc(items[0].big)}${items.length > 1 ? `–${esc(items[items.length - 1].big)}` : ""}</div>
      <div class="mz-row mz-gap"><button type="button" class="mz-btn is-primary" data-mz-act="res-pdf" ${libsOk && !S.busy ? "" : "disabled"}>Scarica il PDF</button>
        ${last ? `<button type="button" class="mz-btn" data-mz-act="res-again">Scarica di nuovo ${esc(last.from)}–${esc(last.to)}</button>` : ""}</div>
      ${lastPrint ? `<p class="mz-small mz-muted">Ultima stampa: ${esc(String(lastPrint.text).replace(/^[^:]*: /, ""))} · ${esc(stamp(lastPrint.at))}${lastPrint.byName ? ` · ${esc(lastPrint.byName)}` : ""}</p>` : ""}
      ${libsOk ? "" : `<p class="mz-small mz-muted">Preparo il generatore di etichette… se resta così, controlla la connessione.</p>`}
      ${print}`;
  }
  function saveResiduePdf(last) {
    try { downloadPdf(buildPdf(codeRange(last.from, last.count).map((c) => codeItem(c)), last.start, LABEL_FORMATS[last.fmt] || LABEL_FORMATS.small), `etichette-residui-${last.from}-${last.to}.pdf`); }
    catch (e) { console.error(e); toast("Non sono riuscito a creare il PDF.", "warning"); }
  }
  function viewBays() {
    const gen = S.ui.gen; const wall = genWall();
    const canCreate = wall.name && wall.list.length && !wall.error && !S.busy;
    const groups = groupsOfBays();
    const items = labelItems(); const F = labelFmt(); const per = perSheet(F); const sheets = Math.ceil((items.length + labelStart() - 1) / per) || 1; const set = S.ui.lab.set;
    const count = (id) => stock().filter((p) => p.loc === id).length;
    const libsOk = LIBS.pdf.ready() && LIBS.qr.ready();
    return `<div class="mz-grid mz-grid-settings"><div>
      <section class="mz-panel"><h3 class="mz-h">Crea le campate di una parete</h3>
        <p class="mz-small mz-muted">Ogni campata (lo spazio fra due montanti) prende una lettera, da sinistra a destra. Il numero è il piano: <b>1 = sotto</b>, <b>2 = sopra</b> la traversa blu. Le bobine a terra davanti alla campata contano come «sotto».</p>
        <div class="mz-row"><label class="mz-f">Nome della parete<input id="mz-gen-wall" data-mz-in="gen.wall" value="${esc(gen.wall)}" maxlength="40" placeholder="es. Parete lunga"></label>
          <label class="mz-f mz-f-xs">Campate<input id="mz-gen-count" inputmode="numeric" data-mz-in="gen.count" value="${esc(gen.count)}" maxlength="2" placeholder="es. 6"></label>
          <label class="mz-f mz-f-narrow">Prima lettera<input id="mz-gen-letter" data-mz-in="gen.letter" value="${esc(gen.letter)}" maxlength="1" placeholder="${esc(wall.free || "A")}" autocapitalize="characters"></label></div>
        <div class="mz-f-label">Piani di ogni campata</div>
        <div class="mz-chips" role="group" aria-label="Piani di ogni campata">${[["2", "Sotto e sopra"], ["1", "Uno solo"], ["3", "Sotto, in mezzo, sopra"]].map(([k, l]) => `<button type="button" class="mz-btn${String(wall.floors) === k ? " is-sel" : ""}" data-mz-act="gen-floors" data-mz-v="${k}" aria-pressed="${String(wall.floors) === k}">${l}</button>`).join("")}</div>
        ${wallDrawing(wall)}
        ${wall.error ? `<p class="mz-err">${esc(wall.error)}</p>` : ""}
        <div class="mz-row"><button type="button" class="mz-btn is-primary" data-mz-act="gen-save" ${canCreate ? "" : "disabled"}>Crea ${wall.list.length ? pl(wall.list.length, "campata", "campate") : "le campate"}${wall.list.length && !wall.error ? ` (${esc(wall.list[0].id)}–${esc(wall.list[wall.list.length - 1].id)})` : ""}</button>
          ${!wall.name && wall.count ? `<span class="mz-small mz-muted">Scrivi il nome della parete.</span>` : ""}</div>
        <h4 class="mz-sub">Oppure una zona singola</h4>
        <div class="mz-row"><label class="mz-f mz-f-narrow">Codice<input id="mz-one-id" data-mz-in="one.id" value="${esc(S.ui.one.id)}" placeholder="TERRA" autocapitalize="characters"></label>
          <label class="mz-f">Nome<input id="mz-one-name" data-mz-in="one.name" value="${esc(S.ui.one.name)}" placeholder="A terra vicino al portone"></label>
          <button type="button" class="mz-btn" data-mz-act="one-save" ${S.ui.one.id.trim() && !S.busy ? "" : "disabled"}>Aggiungi</button></div>
      </section>
      <section class="mz-panel"><h3 class="mz-h">Campate (${bays().length})</h3>
        ${bays().length ? bays().map((b) => {
          const n = count(b.id);
          if (S.ui.edit === b.id) {
            const ev = S.ui.editVal;
            return `<div class="mz-form mz-edit"><span class="mz-code">${esc(b.id)}</span>
              <div class="mz-row"><label class="mz-f">Nome<input id="mz-ed-name" data-mz-in="editVal.name" value="${esc(ev.name)}"></label><label class="mz-f">Nota<input id="mz-ed-note" data-mz-in="editVal.note" value="${esc(ev.note)}"></label></div>
              <div class="mz-row"><button type="button" class="mz-btn is-primary" data-mz-act="ed-save" data-mz-v="${esc(b.id)}" ${S.busy ? "disabled" : ""}>Salva</button><button type="button" class="mz-btn" data-mz-act="ed-no">Annulla</button></div></div>`;
          }
          return `<div class="mz-cand">${goLink(`c-${b.id}`, "mz-bayline", `<span class="mz-code">${esc(b.id)}</span> <span class="mz-small mz-muted">${esc(bayDesc(b))}</span><span class="mz-meta">${n ? pl(n, "pezzo", "pezzi") : "vuota"}</span>`)}
            <div class="mz-tight">${S.ui.removeAsk === b.id ? `<button type="button" class="mz-btn is-danger" data-mz-act="rm-save" data-mz-v="${esc(b.id)}" ${S.busy ? "disabled" : ""}>Sì, togli</button><button type="button" class="mz-btn" data-mz-act="rm-no">No</button>`
              : `<button type="button" class="mz-btn" data-mz-act="ed-open" data-mz-v="${esc(b.id)}">Rinomina</button><button type="button" class="mz-btn" data-mz-act="rm-ask" data-mz-v="${esc(b.id)}" ${n ? `disabled title="Prima sposta i pezzi"` : ""}>Togli</button>`}</div></div>`;
        }).join("") : none("Nessuna campata ancora.")}
      </section></div>
      <div><section class="mz-panel"><h3 class="mz-h">Etichette</h3>
        <div class="mz-seg mz-labkind" role="group" aria-label="Quali etichette">${[["campate", "Campate"], ["residui", "Residui"]].map(([k, l]) => `<button type="button" class="mz-seg-b${(S.ui.lab.kind === "residui" ? "residui" : "campate") === k ? " is-sel" : ""}" data-mz-act="lab-kind" data-mz-v="${k}" aria-pressed="${(S.ui.lab.kind === "residui" ? "residui" : "campate") === k}">${l}</button>`).join("")}</div>
        ${S.ui.lab.kind === "residui" ? residueLabels() : bays().length ? `<div class="mz-chips">${[["tutte", "Tutte"], ...groups.map((g) => [g, g])].map(([k, l]) => `<button type="button" class="mz-btn${set === k ? " is-sel" : ""}" data-mz-act="lab-set" data-mz-v="${esc(k)}">${esc(l)}</button>`).join("")}${set.startsWith("one:") ? `<button type="button" class="mz-btn is-sel">${esc(set.slice(4))}</button>` : ""}</div>
        <p class="mz-small mz-muted">Si stampano una volta sola. Attaccale ai montanti <b>ad altezza occhi</b>: la campata si inquadra da terra anche se le bobine sono in alto.</p>
        <div class="mz-f-label">Formato</div>
        <div class="mz-fmts" role="group" aria-label="Formato delle etichette">${Object.entries(LABEL_FORMATS).map(([k, x]) => `<button type="button" class="mz-fmt${S.ui.lab.fmt === k ? " is-sel" : ""}" data-mz-act="lab-fmt" data-mz-v="${k}" aria-pressed="${S.ui.lab.fmt === k}"><b>${esc(x.label)}${k === "big" ? ` <em>consigliate</em>` : ""}</b><span>${esc(x.note)}</span><span>QR ${x.qr} mm · si inquadra da ${esc(x.reach)}</span></button>`).join("")}</div>
        <p class="mz-small mz-muted">${pl(items.length, "etichetta", "etichette")} · ${pl(sheets, "foglio", "fogli")} A4 da ${per}</p>
        ${per > 1 ? `<label class="mz-f">Parti dall'etichetta n. (per i fogli già iniziati, da 1 a ${per})<input id="mz-lab-start" inputmode="numeric" data-mz-in="lab.start" value="${esc(S.ui.lab.start)}"></label>` : ""}
        <div class="mz-row mz-gap"><button type="button" class="mz-btn is-primary" data-mz-act="pdf" ${items.length && libsOk ? "" : "disabled"}>Scarica il PDF</button></div>
        ${libsOk ? "" : `<p class="mz-small mz-muted">Preparo il generatore di etichette… se resta così, controlla la connessione.</p>`}
        <p class="mz-small mz-muted">Stampa con «Dimensioni effettive» (100%), tipo carta «Etichette». La prima volta prova su un foglio normale e appoggialo sopra le etichette per controllare che i QR cadano dentro.</p>
        ${labelSheet(items)}<p class="mz-small mz-muted">Anteprima del primo foglio.</p>` : none("Crea prima le campate.")}
      </section></div></div>`;
  }
  const buildPdf = (items, start, F) => buildLabelsPdf(items, start, F, { jsPDF: window.jspdf.jsPDF, qr: qrMatrix });
  function downloadPdf(data, filename) {
    const url = URL.createObjectURL(new Blob([data], { type: "application/pdf" }));
    const a = document.createElement("a"); a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  /* ---------- navigazione ---------- */
  function go(route, { keepBack = false, panel = "" } = {}) {
    const prev = S.route;
    S.route = route || "home";
    S.prev = prev;
    // Dalla scheda di un modello alle sue campate/pezzi: «← modello» per tornare.
    if (S.route.startsWith("m-") || ["home", "carico", "campate", "mov", "prel", "res"].includes(S.route)) S.from = "";
    else if (prev.startsWith("m-")) S.from = prev;
    if (S.route.startsWith("m-") && S.ui.qFor !== S.route) { S.ui.q.l = ""; S.ui.qFor = S.route; }
    if (S.route.startsWith("c-")) rememberBay(S.route.slice(2).toUpperCase());
    if (!keepBack && S.back && S.back.route !== S.route) S.back = null;
    S.ui.panel = panel; S.ui.panelFor = S.route; S.ui.removeAsk = ""; S.ui.edit = "";
    if (panel === "count") S.ui.cnt = S.route.startsWith("c-") ? freshCount(S.route.slice(2).toUpperCase()) : blankCount();
    onRoute(S.route);
    if (S.route === "campate" && !LIBS.pdf.ready()) loadLib("pdf").then(() => render());
    render();
    try { root.scrollIntoView({ block: "start" }); } catch {}
  }

  /* ---------- campi ---------- */
  // Ogni segno nella conta resta sul telefono (conta lasciata a metà).
  function cntTouched() {
    S.ui.cnt.confirm = false;
    if (S.route.startsWith("c-")) saveCountDraft(S.route.slice(2).toUpperCase(), S.ui.cnt);
  }
  function onInput(ev) {
    const el = ev.target.closest("[data-mz-in]"); if (!el || !root.contains(el)) return;
    const key = el.dataset.mzIn; const v = el.value;
    if (key === "putN") { S.ui.putN[el.dataset.mzK] = v; return; }
    if (key === "cntr" || key === "cnta") { S.ui.cnt[key === "cntr" ? "rolls" : "acc"][el.dataset.mzK] = v; cntTouched(); render(); return; }
    if (key === "cntsw" || key === "cntsl") { const sz = S.ui.cnt.size[el.dataset.mzK]; if (sz) { sz[key === "cntsw" ? "w" : "l"] = v; cntTouched(); render(); } return; }
    if (key === "ms") {
      // Dalla ricerca in cima (telefono) si vedono i modelli trovati.
      if (el.dataset.mzQuick && v.trim() && S.ui.side === "bays" && !searchJumps(v).length) S.ui.side = "models";
      M.set({ search: v }); render(); return;
    }
    if (key === "mf") { if ((M.state().filter || "all") !== v) { M.set({ filter: v || "all" }); render(); } return; }
    const parts = key.split(".");
    if (parts[0] === "ld") {
      const L = loadState(); S.ui.loadConfirm = false; S.ui.loadErr = "";
      if (parts[1] === "ref") { L.ref = v; return; }
      const i = Number(parts[1]); const row = L.rows[i]; if (!row) return;
      row[parts[2]] = v;
      // Misura più comune del modello appena scelto, senza ridisegnare i campi
      // (chiuderebbe i suggerimenti del modello sul telefono).
      if (parts[2] === "product" && !row.w && !row.l) {
        const s = commonSize(v);
        if (s) {
          row.w = f(s.w); row.l = f(s.l);
          const w = root.querySelector(`#mz-ld-${i}-w`); const l = root.querySelector(`#mz-ld-${i}-l`);
          if (w) w.value = row.w; if (l) l.value = row.l;
        }
      }
      refreshLoadFoot(); return;
    }
    if (parts[0] === "cnt" && parts[1] === "add") {
      const A = S.ui.cnt.add; if (!A) return;
      A[parts[2]] = v; A.err = ""; S.ui.cnt.confirm = false;
      // Bobina intera: cambiando modello si propone la sua misura più comune.
      if (parts[2] === "product" && A.kind === "intero") { const size = commonSize(v); if (size) { A.w = f(size.w); A.l = f(size.l); } }
      if (parts[2] === "product") render();
      return;
    }
    let o = S.ui; for (let i = 0; i < parts.length - 1; i += 1) { o[parts[i]] ||= {}; o = o[parts[i]]; }
    o[parts[parts.length - 1]] = v;
    if (["fix", "q", "put", "gen", "one", "lab", "att", "cut", "log"].includes(parts[0])) render();
  }

  /* ---------- azioni ---------- */
  function onClick(ev) {
    const link = ev.target.closest("[data-mz-go]");
    if (link && root.contains(link)) { ev.preventDefault(); go(link.dataset.mzGo); return; }
    const b = ev.target.closest("[data-mz-act]"); if (!b || !root.contains(b) || b.disabled) return;
    ev.preventDefault();
    const act = b.dataset.mzAct; const v = b.dataset.mzV; const r = S.route;
    if (act === "back-out") { const target = S.back; S.back = null; if (target && target.onClick) target.onClick(); return; }
    if (act === "scan") { openScanner(); return; }
    if (act === "pick") { const m = readPicked(); const id = b.dataset.mzId; if (m[id]) delete m[id]; else m[id] = Date.now(); writePicked(m); render(); return; }
    if (act === "pick-clear") { writePicked({}); render(); return; }
    if (act === "pick-o") { S.ui.pick = v || ""; render(); return; }
    if (act === "panel") {
      S.ui.panel = (S.ui.panel === v && S.ui.panelFor === r) ? "" : v; S.ui.panelFor = r;
      S.ui.move = { n: "", to: "" }; S.ui.fix = {}; S.ui.scrap = { reason: "Usato per campioni", confirm: false }; S.ui.code = { v: "" };
      S.ui.cut = blankCut(); S.ui.cnt = S.ui.panel === "count" && r.startsWith("c-") ? freshCount(r.slice(2).toUpperCase()) : blankCount();
      S.ui.focus = { gmove: "mz-mv-n", amove: "mz-mv-n", fix: "mz-fix-l", label: "mz-code", cut: "mz-cut-l", gcut: "mz-cut-l" }[v] || ""; render(); return;
    }
    if (act === "mf") {
      const cur = M.state().filter || "all";
      M.set({ filter: cur === v && v !== "all" ? "all" : v });
      if (S.route !== "home") go("home"); else render();
      return;
    }
    if (act === "legend") { const cur = String(M.state().search || ""); M.set({ search: cur === v ? "" : v }); render(); return; }
    if (act === "put-from") { S.ui.put.from = v; render(); return; }
    if (act === "cnt-res") { const id = b.dataset.mzId; S.ui.cnt.res[id] = v !== "no"; if (v === "no") delete S.ui.cnt.size[id]; cntTouched(); render(); return; }
    if (act === "cnt-miss") { S.ui.cnt.missing = v === "togli" ? "togli" : "senza"; cntTouched(); render(); return; }
    if (act === "cnt-step") {
      const m = countModel(r.slice(2).toUpperCase()); const t = b.dataset.mzT === "a" ? "a" : "r"; const k = b.dataset.mzK;
      const row = (t === "a" ? m.accRows : m.rollRows).find((x) => x.g.key === k); if (!row) return;
      const have = t === "a" ? row.g.disp : row.g.disp.length;
      const cur = Number.isNaN(row.n) ? have : row.n;
      S.ui.cnt[t === "a" ? "acc" : "rolls"][k] = String(Math.max(0, cur + (Number(v) < 0 ? -1 : 1)));
      cntTouched(); render(); return;
    }
    if (act === "cnt-size") {
      const id = b.dataset.mzId; const c = S.ui.cnt;
      if (c.size[id]) delete c.size[id];
      else {
        const p = S.by.get(id); if (!p) return;
        c.size[id] = { w: f(p.w), l: f(p.l) }; c.res[id] = true;
        const i = countModel(r.slice(2).toUpperCase()).resRows.findIndex((x) => x.p.id === id);
        if (i >= 0) S.ui.focus = `mz-cnt-sl-${i}`;
      }
      cntTouched(); render(); return;
    }
    if (act === "cnt-restart") { dropCountDraft(r.slice(2).toUpperCase()); S.ui.cnt = blankCount(); render(); return; }
    if (act === "cnt-later") {
      const id = r.slice(2).toUpperCase(); saveCountDraft(id, S.ui.cnt);
      S.ui.panel = ""; S.ui.cnt = blankCount();
      toast(`Conta di ${id} lasciata a metà: la riprendi con «Riprendi la conta».`, "success");
      render(); return;
    }
    if (act === "load-here") { if (onLoadStock) onLoadStock(v); return; }
    if (act === "count-resume") { if (v && placeIds().includes(v)) go(`c-${v}`, { panel: "count" }); return; }
    if (act === "cnt-noconf") { S.ui.cnt.confirm = false; render(); return; }
    // Trovato in più: apri il modulo, scegli il tipo, aggiungi o togli una riga.
    if (act === "cnt-add-open") { S.ui.cnt.add = blankAdd("intero", r.slice(2).toUpperCase()); S.ui.cnt.confirm = false; render(); return; }
    if (act === "cnt-add-kind") { S.ui.cnt.add = blankAdd(EXTRA_KINDS.some(([k]) => k === v) ? v : "intero", r.slice(2).toUpperCase()); render(); return; }
    if (act === "cnt-add-no") { S.ui.cnt.add = null; render(); return; }
    if (act === "cnt-extra-del") { S.ui.cnt.extra.splice(Number(v), 1); cntTouched(); render(); return; }
    if (act === "cnt-add-ok") {
      const A = S.ui.cnt.add; if (!A) return;
      const turf = A.kind !== "acc"; const n = int(A.n); const w = num(A.w); const l = num(A.l);
      A.err = !A.product ? `Scegli ${turf ? "il modello" : "l'articolo"}.`
        : turf && !(w > 0 && w <= 10) ? "Scrivi la larghezza in metri."
          : turf && !(l > 0 && l <= 200) ? "Scrivi la lunghezza in metri."
            : A.kind === "intero" && !STANDARD_LENGTHS.some((x) => Math.abs(x - l) <= 0.05) ? "Le bobine intere sono lunghe 20, 25 o 40 m: per una misura diversa scegli «Residuo»."
              : !(n >= 1 && n <= (turf ? 200 : 99999)) ? "Scrivi quanti sono."
                : "";
      if (!A.err) { S.ui.cnt.extra.push({ kind: A.kind, product: A.product, w: turf ? Math.round(w * 100) / 100 : 0, l: turf ? Math.round(l * 100) / 100 : 0, n }); S.ui.cnt.add = null; cntTouched(); }
      render(); return;
    }
    if (act === "cnt-save") {
      const id = r.slice(2).toUpperCase(); const m = countModel(id); const c = S.ui.cnt;
      if (m.bad) { toast(m.badNum ? "Scrivi un numero in ogni riga." : "Scrivi la misura vera del residuo.", "warning"); return; }
      if (c.add) { toast("Finisci la riga «C'è altro» oppure annullala.", "warning"); return; }
      // Si chiede conferma quando qualcosa esce dall'inventario o ci entra di nuovo.
      if (((c.missing === "togli" && m.less) || m.creates.length) && !c.confirm) { c.confirm = true; render(); return; }
      run({
        op: "count", bay: id, missing: m.less ? c.missing : "senza", add: m.creates.length > 0,
        rolls: m.rollRows.map(({ g, n }) => ({ ids: g.disp.map((p) => p.id), found: n })),
        pieces: m.resRows.map(({ p, ok, resized, w, l }) => (resized ? { id: p.id, found: ok, width: w, length: l } : { id: p.id, found: ok })),
        acc: m.accRows.map(({ g, n }) => ({ ids: g.lots.filter((x) => x.state === "disponibile").map((x) => x.id), found: n, unit: { one: unitOf(g.product, 1), many: unitOf(g.product, 2) } })),
        extra: c.extra.map((x) => (x.kind === "acc"
          ? { kind: "acc", product: x.product, count: x.n, unit: { one: unitOf(x.product, 1), many: unitOf(x.product, 2) } }
          : { kind: x.kind, product: x.product, width: x.w, length: x.l, count: x.n })),
      }, (j) => { dropCountDraft(id); S.ui.panel = "counted"; S.ui.panelFor = r; S.ui.cnt = blankCount(); S.ui.found = Array.isArray(j.createdIds) ? j.createdIds.map(String) : []; });
      return;
    }
    if (act === "count-next") {
      const nx = nextToCount(v || "");
      if (!nx) { toast("Tutte le campate sono contate.", "success"); return; }
      go(`c-${nx.id}`, { panel: "count" }); return;
    }
    if (act === "count-show") { S.ui.showCount = !S.ui.showCount; if (S.ui.showCount) S.ui.side = "bays"; render(); return; }
    if (act === "side") {
      S.ui.side = v === "bays" ? "bays" : "models";
      try { localStorage.setItem(HOME_SIDE_KEY, S.ui.side); } catch {}
      render(); try { root.scrollIntoView({ block: "start" }); } catch {}
      return;
    }
    if (act === "log-kind") { S.ui.log.kind = v || "all"; S.ui.log.n = 100; render(); return; }
    if (act === "log-more") { S.ui.log.n += 100; render(); return; }
    if (act === "cut-reason") { S.ui.cut.reason = CUT_REASONS.includes(v) ? v : "Altro"; if (v === "Altro") S.ui.focus = "mz-cut-note"; render(); return; }
    if (act === "cut-save") {
      const p = S.by.get(b.dataset.mzId); if (!p) { pull(); return; }
      const c = S.ui.cut; const L = num(c.l);
      if (!(L > 0)) { toast("Scrivi quanti metri tagli.", "warning"); return; }
      if (c.reason === "Altro" && !String(c.note || "").trim()) { toast("Scrivi il motivo.", "warning"); S.ui.focus = "mz-cut-note"; render(); return; }
      const fromGroup = r.startsWith("g-");
      run({ op: "cut", id: p.id, length: L, reason: c.reason, note: c.note || "" }, () => {
        S.ui.cut = blankCut();
        if (fromGroup) go(`p-${p.id}`); else S.ui.panel = "";
        // Diventato un residuo senza etichetta: si propone subito di attaccarla.
        const now = S.by.get(p.id);
        if (now && !now.code && now.type === "residuo" && labelsInUse() && !forSamples(now)) { S.ui.panel = "label"; S.ui.panelFor = `p-${p.id}`; S.ui.code = { v: "" }; S.ui.focus = "mz-code"; }
      });
      return;
    }
    if (act === "put-all") { const g = groupByKey(b.dataset.mzK); if (g) S.ui.putN[g.key] = String(g.disp.length); render(); return; }
    if (act === "put-group") {
      const id = r.slice(2).toUpperCase(); const g = groupByKey(b.dataset.mzK); if (!g) { pull(); return; }
      const n = int(S.ui.putN[g.key]);
      if (!(n >= 1 && n <= g.disp.length)) { toast(`Scrivi quante bobine metti qui (da 1 a ${g.disp.length}).`, "warning"); return; }
      movePieces(g.disp.slice(0, n).map((p) => p.id), id, () => { delete S.ui.putN[g.key]; });
      return;
    }
    if (act === "put-piece") { movePieces([b.dataset.mzId], r.slice(2).toUpperCase()); return; }
    if (act === "puta-all") { const g = accByKey(b.dataset.mzK); if (g) S.ui.putN[`a:${g.key}`] = String(g.disp); render(); return; }
    if (act === "put-acc") {
      const id = r.slice(2).toUpperCase(); const g = accByKey(b.dataset.mzK); if (!g) { pull(); return; }
      const n = int(S.ui.putN[`a:${g.key}`]);
      if (!(n >= 1 && n <= g.disp)) { toast(`Scrivi quanti ne metti qui (da 1 a ${g.disp}).`, "warning"); return; }
      moveUnits(g, n, id, () => { delete S.ui.putN[`a:${g.key}`]; });
      return;
    }
    if (act === "amove-all") { const g = accByKey(modelKeyOf(r)); if (g) S.ui.move.n = String(g.disp); render(); return; }
    if (act === "amove-save") {
      const g = accByKey(modelKeyOf(r)); if (!g) { pull(); return; }
      const n = int(S.ui.move.n); const to = S.ui.move.to;
      if (!(n >= 1 && n <= g.disp)) { toast(`Scrivi quanti ne sposti (da 1 a ${g.disp}).`, "warning"); return; }
      if (!to) { toast("Scegli dove spostarli.", "warning"); return; }
      const dest = to === "__none" ? "" : to; const all = n === g.disp && !g.imp;
      moveUnits(g, n, dest, () => { S.ui.panel = ""; S.ui.move = { n: "", to: "" }; if (all) go(accRoute({ ...g, loc: dest })); });
      return;
    }
    if (act === "gmove-save") {
      const g = groupByKey(b.dataset.mzK); if (!g) { pull(); return; }
      const n = int(S.ui.move.n); const to = S.ui.move.to;
      if (!(n >= 1 && n <= g.disp.length)) { toast(`Scrivi quanti pezzi sposti (da 1 a ${g.disp.length}).`, "warning"); return; }
      if (!to) { toast("Scegli dove spostarli.", "warning"); return; }
      const dest = to === "__none" ? "" : to; const all = n === g.disp.length && !g.imp.length;
      movePieces(g.disp.slice(0, n).map((p) => p.id), dest, () => { S.ui.panel = ""; if (all) go(`g-${groupKeyOf({ type: g.type, pk: g.pk, w: g.w, l: g.l, loc: dest })}`); });
      return;
    }
    if (act === "move-piece") {
      const p = S.by.get(r.slice(2)); const to = S.ui.move.to; if (!p) return;
      if (!to) { toast("Scegli dove lo sposti.", "warning"); return; }
      movePieces([p.id], to === "__none" ? "" : to, () => { S.ui.panel = ""; });
      return;
    }
    if (act === "fix-save") {
      const p = S.by.get(r.slice(2)); if (!p) return;
      const w = num(S.ui.fix.w ?? p.w); const l = num(S.ui.fix.l ?? p.l);
      if (!(w > 0) || !(l > 0)) { toast("Larghezza e lunghezza devono essere maggiori di zero.", "warning"); return; }
      run({ op: "fix", id: p.id, width: w, length: l, reason: S.ui.fix.why || "" }, () => { S.ui.panel = ""; });
      return;
    }
    if (act === "scrap-reason") { S.ui.scrap.reason = v; S.ui.scrap.confirm = false; render(); return; }
    if (act === "scrap-ask") { S.ui.scrap.confirm = true; render(); return; }
    if (act === "scrap-no") { S.ui.scrap.confirm = false; render(); return; }
    if (act === "scrap-save") {
      const p = S.by.get(r.slice(2)); if (!p) return; const loc = p.loc; const backTarget = S.back;
      run({ op: "scrap", id: p.id, reason: S.ui.scrap.reason }, () => {
        S.ui.panel = "";
        if (backTarget && backTarget.onClick) { S.back = null; backTarget.onClick(); } else go(loc ? `c-${loc}` : "senza");
      });
      return;
    }
    if (act === "ld-add") { loadState().rows.push(blankRow()); S.ui.loadConfirm = false; S.ui.focus = `mz-ld-${loadState().rows.length - 1}-product`; render(); return; }
    if (act === "ld-copy") { const rows = loadState().rows; const last = rows[rows.length - 1] || blankRow(); rows.push({ product: last.product, w: last.w, l: last.l, n: "", loc: "" }); S.ui.loadConfirm = false; S.ui.focus = `mz-ld-${rows.length - 1}-n`; render(); return; }
    if (act === "ld-del") { const rows = loadState().rows; if (rows.length > 1) rows.splice(Number(v), 1); S.ui.loadConfirm = false; render(); return; }
    if (act === "ld-ask") { S.ui.loadConfirm = true; S.ui.loadErr = ""; render(); return; }
    if (act === "ld-no") { S.ui.loadConfirm = false; render(); return; }
    if (act === "ld-save") {
      const rows = loadRows().filter((x) => x.product || x.n > 0);
      run({ op: "load", ref: loadState().ref, rows: rows.map((x) => ({ product: x.product, width: x.w, length: x.l, count: x.n, location: x.loc })) },
        () => { S.ui.load = null; S.ui.loadConfirm = false; });
      return;
    }
    if (act === "gen-floors") { S.ui.gen.floors = v; render(); return; }
    if (act === "gen-save") {
      const w = genWall(); if (!w.name || !w.list.length || w.error) return;
      run({ op: "bays-add", bays: w.list.map(({ id, name, note }) => ({ id, name, note })) },
        () => { S.ui.gen = { wall: "", count: "", letter: "", floors: S.ui.gen.floors }; S.ui.lab.set = w.name; });
      return;
    }
    if (act === "one-save") {
      const id = S.ui.one.id.trim().toUpperCase().replace(/\s+/g, "-");
      run({ op: "bays-add", bays: [{ id, name: S.ui.one.name, note: "" }] }, () => { S.ui.one = { id: "", name: "" }; });
      return;
    }
    if (act === "ed-open") { const x = bayById(v); S.ui.edit = v; S.ui.editVal = { name: x ? x.name : "", note: x ? x.note : "" }; S.ui.removeAsk = ""; S.ui.focus = "mz-ed-name"; render(); return; }
    if (act === "ed-no") { S.ui.edit = ""; render(); return; }
    if (act === "ed-save") { run({ op: "bay-update", id: v, name: S.ui.editVal.name || "", note: S.ui.editVal.note || "" }, () => { S.ui.edit = ""; }); return; }
    if (act === "rm-ask") { S.ui.removeAsk = v; S.ui.edit = ""; render(); return; }
    if (act === "rm-no") { S.ui.removeAsk = ""; render(); return; }
    if (act === "rm-save") { run({ op: "bay-remove", id: v }, () => { S.ui.removeAsk = ""; }); return; }
    if (act === "lab-set") { S.ui.lab.set = v; render(); return; }
    if (act === "print-one") { S.ui.lab = { ...S.ui.lab, kind: "campate", set: `one:${v}`, start: "1" }; go("campate"); return; }
    if (act === "attach") { const id = b.dataset.mzId; run({ op: "label", id, code: v }, () => { S.ui.att = { pk: "" }; go(`p-${id}`); }); return; }
    if (act === "label-save") {
      const p = S.by.get(r.slice(2)); if (!p) return;
      const code = normalizeResidueCode(S.ui.code.v);
      if (!code) { toast(ERR.invalid_code, "warning"); return; }
      run({ op: "label", id: p.id, code }, () => { S.ui.panel = ""; S.ui.code = { v: "" }; });
      return;
    }
    if (act === "label-remove") { const p = S.by.get(r.slice(2)); if (p) run({ op: "label", id: p.id, code: "" }, () => { S.ui.panel = ""; }); return; }
    if (act === "lab-kind") { S.ui.lab.kind = v === "residui" ? "residui" : "campate"; S.ui.lab.reprint = ""; render(); return; }
    if (act === "rfmt") {
      if (!RESIDUE_LABEL_FORMATS.includes(v)) return;
      S.ui.lab.rfmt = v; S.ui.lab.rstart = "1";
      try { localStorage.setItem(LAB_RES_FMT_KEY, v); } catch {}
      render(); return;
    }
    if (act === "reprint") { S.ui.lab = { ...S.ui.lab, kind: "residui", reprint: v, rstart: "1" }; go("campate"); return; }
    if (act === "reprint-no") { S.ui.lab.reprint = ""; render(); return; }
    if (act === "res-again") { if (S.ui.lab.last) saveResiduePdf(S.ui.lab.last); return; }
    if (act === "res-pdf") {
      if (!(LIBS.pdf.ready() && LIBS.qr.ready())) return;
      const start = resStart(); const fmt = resFmtKey();
      if (S.ui.lab.reprint) {
        try { downloadPdf(buildPdf(residueLabelItems(), start, LABEL_FORMATS[fmt]), `etichetta-${S.ui.lab.reprint}.pdf`); }
        catch (e) { console.error(e); toast("Non sono riuscito a creare il PDF.", "warning"); }
        return;
      }
      run({ op: "codes-reserve", count: resCount() }, (j) => {
        if (!j.codes) return;
        S.ui.lab.last = { from: j.codes.from, to: j.codes.to, count: j.codes.count, start, fmt };
        S.ui.lab.rstart = "1";
        saveResiduePdf(S.ui.lab.last);
      });
      return;
    }
    if (act === "lab-fmt") {
      if (!LABEL_FORMATS[v]) return;
      S.ui.lab.fmt = v; S.ui.lab.start = "1";
      try { localStorage.setItem(LAB_FMT_KEY, v); } catch {}
      render(); return;
    }
    if (act === "pdf") {
      const items = labelItems(); if (!items.length) return;
      try { downloadPdf(buildPdf(items, labelStart(), labelFmt()), `etichette-campate-${labelFmt().label.toLowerCase()}-${S.ui.lab.set.replace(/[^A-Za-z0-9-]/g, "") || "tutte"}.pdf`); }
      catch (e) { console.error(e); toast("Non sono riuscito a creare il PDF.", "warning"); }
    }
  }

  if (root) {
    root.addEventListener("input", onInput);
    root.addEventListener("change", (ev) => { if (ev.target.matches("select[data-mz-in]")) onInput(ev); });
    root.addEventListener("click", onClick);
    root.addEventListener("keydown", (ev) => {
      if (ev.key !== "Enter" || !ev.target || ev.target.id !== "mz-ms") return;
      const j = searchJumps(ev.target.value);
      if (j.length) { ev.preventDefault(); go(j[0].route); }
    });
    // Passando col mouse su un modello dell'elenco si accendono le sue campate.
    const paintHover = (row) => {
      if (row === hov) return; hov = row;
      const set = row ? new Set(row.dataset.mzPks.split("|")) : null;
      root.classList.toggle("is-hovering", !!set);
      if (row && row.style.getPropertyValue("--mc")) root.style.setProperty("--mz-hov", row.style.getPropertyValue("--mc")); else root.style.removeProperty("--mz-hov");
      root.querySelectorAll("[data-mz-cell]").forEach((c) => c.classList.toggle("is-hov", !!set && c.dataset.mzCell.split("|").some((k) => set.has(k))));
    };
    root.addEventListener("mouseover", (ev) => paintHover(ev.target.closest(":is(.mz-model, .mz-wleg)[data-mz-pks]")));
    root.addEventListener("mouseleave", () => paintHover(null));
    // toggle non risale: in cattura, per ricordare l'elenco «Senza giacenza» aperto.
    root.addEventListener("toggle", (ev) => { if (ev.target.classList && ev.target.classList.contains("mz-mempty")) S.ui.emptyOpen = ev.target.open; }, true);
  }
  const onVisible = () => { if (document.hidden) closeScanner(); else if (S.open) pull(); };
  document.addEventListener("visibilitychange", onVisible);

  return {
    // Apre il modulo su una rotta. back = { label, onClick } mostra «← label»
    // al posto del ritorno normale (es. da Giacenze a un residuo e indietro).
    open(route = "home", { back: backTo = null } = {}) {
      const wasOpen = S.open;
      S.open = true;
      S.back = backTo ? { ...backTo, route: route || "home" } : null;
      if (!wasOpen) {
        clearInterval(S.timer);
        // Solo mentre Inventario è a schermo (root nascosto = altra pagina).
        S.timer = setInterval(() => { if (S.open && !document.hidden && root.offsetParent !== null) pull(); }, 4000);
        clearTimeout(S.slowTimer);
        S.slowTimer = setTimeout(() => { if (!S.ready) { S.slow = true; render(); } }, 8000);
        pull();
        loadLib("qr").then(() => render());
      }
      go(route || "home", { keepBack: true });
    },
    close() {
      S.open = false;
      closeScanner(); paintUndo();
      clearInterval(S.timer); S.timer = 0;
      clearTimeout(S.slowTimer);
    },
    // Il gestionale è cambiato (giacenze, ordini): ridisegna elenco e scheda
    // del modello e rilegge le campate se non lo fa da un po'.
    refresh() {
      if (!S.open) return;
      if (Date.now() - S.pulledAt > 1500) pull();
      if (S.route === "home" || S.route.startsWith("m-")) scheduleRender();
    },
    // Campate per «+ Carica giacenza»: codice e descrizione, nell'ordine delle pareti.
    bayList() { return bays().map((b) => ({ id: b.id, desc: bayDesc(b) })); },
    get route() { return S.route; },
    get isOpen() { return S.open; },
  };
}
