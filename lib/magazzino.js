// Pagina «Magazzino» (/magazzino, dic 2026): campate, carico container e
// spostamenti sui pezzi VERI di store.inventory. Nata dalla prova
// /prova-rotoli che l'utente ha approvato («portiamola in produzione»).
//
// Ogni bobina resta un pezzo a sé (valore di magazzino, impegni in
// Spedizioni e DDT non cambiano). In più ogni pezzo ha:
//   location  id della campata dove sta ("" = senza campata)
//   code      codice dell'etichetta QR del residuo ("" = nessuna)
// Le etichette dei residui (fase 2, 3 dic 2026) sono fogli di codici nuovi
// R10001, R10002…: si stampano vuoti, si attaccano al tubo del residuo e alla
// prima scansione si sceglie a quale residuo appartengono. Il prossimo codice
// da stampare (codeNext) sta nel documento delle campate: un codice stampato
// non si ristampa mai uguale per un altro residuo.
// Le campate stanno in un documento a parte (MAGAZZINO_BAYS_KEY), i movimenti
// in un registro a parte (MAGAZZINO_LOG_KEY), così lo store non cresce.
//
// API (solo ufficio e magazzino):
//   GET  /api/magazzino/state?since=<revisione> → 204 se invariato, altrimenti lo stato
//   POST /api/magazzino/op { op, ... }          → applica l'operazione e rende lo stato nuovo
// Le POST passano dal lock globale dello stato (server.js), come ogni scrittura.

export const MAGAZZINO_BAYS_KEY = "magazzino_campate";
export const MAGAZZINO_LOG_KEY = "magazzino_registro";
export const MAGAZZINO_ROLES = new Set(["office", "warehouse"]);

const MAX_BAYS = 400;
const MAX_LOG = 3000;
const LOG_IN_STATE = 400;
const MAX_LOAD_ROLLS = 1000;
const MAX_MOVE = 500;
const MAX_CODES = 210; // 10 fogli da 21
const MAX_COUNT_LINES = 300;
const MAX_COUNT_EXTRA = 40; // righe «trovato in più» in una conta
const MAX_COUNT_EXTRA_PIECES = 200; // pezzi in una riga
const MAX_CUT_REASON = 80;
export const RESIDUE_CODE_FIRST = 10001;
const RESIDUE_CODE_LAST = 99999;
export const residueCode = (n) => `R${String(n).padStart(5, "0")}`;
// «r10001», «R 10001» e anche solo «10001» (scritto a mano) → «R10001».
export function normalizeResidueCode(value) {
  const raw = String(value ?? "").toUpperCase().replace(/\s+/g, "");
  const code = /^\d{5}$/.test(raw) ? `R${raw}` : raw;
  return /^R\d{5}$/.test(code) ? code : "";
}
const codeNumber = (code) => Number(String(code).slice(1));
const THICKNESS_RE = /\b\d+(?:[.,]\d+)?\s*mm\b/i;

const isPlainObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const toNum = (value) => {
  const n = typeof value === "number" ? value : parseFloat(String(value ?? "").replace(",", "."));
  return Number.isFinite(n) ? n : NaN;
};
const round2 = (n) => Math.round(n * 100) / 100;
const clean = (value, max) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const fmt = (n) => String(round2(Number(n) || 0)).replace(".", ",");
const dims = (w, l) => `${fmt(w)} × ${fmt(l)} m`;
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

export function normalizeBayId(value) {
  const id = String(value ?? "").trim().toUpperCase().replace(/\s+/g, "-");
  return /^[A-Z0-9][A-Z0-9-]{0,23}$/.test(id) ? id : "";
}

const compareBayIds = (a, b) => a.localeCompare(b, "it", { numeric: true, sensitivity: "base" });
const sortBays = (bays) => bays.slice().sort((a, b) => compareBayIds(a.id, b.id));

export function normalizeMagazzinoBays(raw) {
  const list = Array.isArray(raw?.bays) ? raw.bays : [];
  const seen = new Set();
  const bays = [];
  for (const item of list) {
    const id = normalizeBayId(item?.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const bay = { id, name: clean(item.name, 60), note: clean(item.note, 80) };
    // Ultima conta (fase 3): quando e chi.
    const countedAt = clean(item.countedAt, 40);
    if (countedAt && !Number.isNaN(Date.parse(countedAt))) Object.assign(bay, { countedAt, countedBy: clean(item.countedBy, 60) });
    bays.push(bay);
    if (bays.length >= MAX_BAYS) break;
  }
  const version = Number(raw?.version);
  const next = Number(raw?.codeNext);
  const codeNext = Number.isInteger(next) && next >= RESIDUE_CODE_FIRST ? next : RESIDUE_CODE_FIRST;
  return { version: Number.isFinite(version) ? version : 0, bays: sortBays(bays), codeNext };
}

export function normalizeMagazzinoLog(raw) {
  const entries = (Array.isArray(raw?.entries) ? raw.entries : []).filter(isPlainObject).slice(-MAX_LOG);
  const version = Number(raw?.version);
  return { version: Number.isFinite(version) ? version : 0, entries };
}

// Pezzi che la pagina mostra: rotoli e residui con misura, uno per record,
// ancora in magazzino. I lotti a unità (colla, picchetti…) restano solo in Inventario.
export function isMagazzinoPiece(piece) {
  if (!piece || !piece.id) return false;
  if (String(piece.pieceState || "disponibile") === "evaso") return false;
  if (Math.max(1, Math.round(toNum(piece.units) || 1)) > 1) return false;
  return toNum(piece.width) > 0 && toNum(piece.length) > 0;
}

// Accessori (colla, picchetti, nastro…): lotti con una quantità («units»),
// senza misura o con più unità nello stesso record. Dal 3 dic 2026 anche loro
// stanno in una campata (stesso campo location dei rotoli); quando Spedizioni
// ne impegna una parte, il pezzo impegnato copia il lotto e resta nello
// stesso posto.
export function isMaterialLot(piece) {
  if (!piece || !piece.id) return false;
  if (String(piece.pieceState || "disponibile") === "evaso") return false;
  return !isMagazzinoPiece(piece) && Boolean(String(piece.product || "").trim());
}
const unitsOf = (piece) => Math.max(1, Math.round(toNum(piece?.units) || 1));

// Bobina intera, residuo o taglio: stessa regola del gestionale
// (getInventoryPieceDisplayType in app.js). I pezzi vecchi erano tutti «intero»:
// uno con lunghezza diversa dai rotoli di fabbrica (20, 25, 40 m) è in realtà
// un residuo (o un taglio, se è impegnato per un ordine).
export const STANDARD_ROLL_LENGTHS = [20, 25, 40];
export function magazzinoPieceType(piece) {
  const raw = String(piece?.pieceType || piece?.status || "").trim().toLowerCase();
  if (raw === "residuo" || raw === "taglio") return raw;
  const length = toNum(piece?.length);
  if (length > 0 && !STANDARD_ROLL_LENGTHS.some((standard) => Math.abs(length - standard) <= 0.05)) {
    return piece?.pieceState === "impegnato" ? "taglio" : "residuo";
  }
  return "intero";
}

const defaultProductKey = (value) => String(value || "")
  .replace(/\s+/g, " ")
  .replace(/\b(\d+(?:[.,]\d+)?)\s*mm\b/gi, "$1 mm")
  .trim()
  .toLowerCase();
const familyOf = (key) => key.replace(/\b\d+(?:[.,]\d+)?\s*mm\b/gi, "").replace(/\s+/g, " ").trim();

// Stesso modello scritto in modi diversi («Palma» e «Palma 40 mm») va nella
// stessa riga: un nome senza spessore si unisce a quello con lo spessore solo
// se di quel modello esiste un solo spessore (Ginepro 35/45 restano separati).
export function canonicalProducts(rawNames, productKeyOf = defaultProductKey) {
  const keyOf = (raw) => productKeyOf(raw) || defaultProductKey(raw);
  const counts = new Map(); // raw -> volte
  for (const raw of rawNames) {
    const name = clean(raw, 120);
    if (name) counts.set(name, (counts.get(name) || 0) + 1);
  }
  const thicknessByFamily = new Map();
  for (const raw of counts.keys()) {
    const key = keyOf(raw);
    if (!THICKNESS_RE.test(key)) continue;
    const family = familyOf(key);
    if (!thicknessByFamily.has(family)) thicknessByFamily.set(family, new Set());
    thicknessByFamily.get(family).add(key);
  }
  const canonicalKey = (raw) => {
    const key = keyOf(raw);
    if (THICKNESS_RE.test(key)) return key;
    const options = thicknessByFamily.get(familyOf(key));
    return options && options.size === 1 ? [...options][0] : key;
  };
  const labelVotes = new Map(); // chiave -> [{raw, n}]
  for (const [raw, n] of counts) {
    const key = canonicalKey(raw);
    if (keyOf(raw) !== key) continue; // il nome «corto» non decide l'etichetta
    if (!labelVotes.has(key)) labelVotes.set(key, []);
    labelVotes.get(key).push({ raw, n });
  }
  const out = new Map();
  for (const raw of counts.keys()) {
    const key = canonicalKey(raw);
    const votes = (labelVotes.get(key) || [{ raw, n: 1 }]).slice().sort((a, b) => b.n - a.n || a.raw.length - b.raw.length);
    out.set(raw, { key, label: votes[0].raw });
  }
  return out;
}

function slimPiece(piece, product) {
  return {
    id: String(piece.id),
    pk: product.key,
    product: product.label,
    raw: String(piece.product || ""),
    w: round2(toNum(piece.width)),
    l: round2(toNum(piece.length)),
    type: magazzinoPieceType(piece),
    state: piece.pieceState === "impegnato" ? "impegnato" : "disponibile",
    loc: String(piece.location || ""),
    code: String(piece.code || ""),
    order: String(piece.committedOrderNumber || "").replace(/^#+/, ""),
    oid: String(piece.committedOrderId || ""),
    from: String(piece.residueFromPieceId || ""),
    at: String(piece.createdAt || ""),
    note: String(piece.note || "").slice(0, 160),
  };
}

function slimLot(piece, product) {
  return {
    id: String(piece.id),
    pk: product.key,
    product: product.label,
    raw: String(piece.product || ""),
    u: unitsOf(piece),
    state: piece.pieceState === "impegnato" ? "impegnato" : "disponibile",
    loc: String(piece.location || ""),
    order: String(piece.committedOrderNumber || "").replace(/^#+/, ""),
    oid: String(piece.committedOrderId || ""),
    at: String(piece.createdAt || ""),
    variant: String(piece.variant || "").slice(0, 60),
    note: String(piece.note || "").slice(0, 160),
  };
}

// extras (dic 2026, dal server): { orders: [{ id, n, who, city, lane }] degli
// ordini a cui è impegnato qualcosa (lista di prelievo), fits: { idResiduo:
// [{ oid, n, who, w, l }] } ordini ancora da preparare a cui il residuo basta }.
export function buildMagazzinoState({ inventory = [], baysDoc, logDoc, revision = "", me = null, productKeyOf, extras = null } = {}) {
  const shown = inventory.filter(isMagazzinoPiece);
  const lotItems = inventory.filter(isMaterialLot);
  const products = canonicalProducts([...shown, ...lotItems].map((piece) => piece.product), productKeyOf);
  const { bays, codeNext } = normalizeMagazzinoBays(baysDoc);
  const log = normalizeMagazzinoLog(logDoc).entries.slice(-LOG_IN_STATE);
  const pieces = [];
  for (const piece of shown) {
    const product = products.get(clean(piece.product, 120));
    if (product) pieces.push(slimPiece(piece, product));
  }
  const lots = [];
  for (const piece of lotItems) {
    const product = products.get(clean(piece.product, 120));
    if (product) lots.push(slimLot(piece, product));
  }
  const orders = Array.isArray(extras?.orders) ? extras.orders : [];
  const fits = extras?.fits && typeof extras.fits === "object" ? extras.fits : {};
  return { revision, me, bays, codeNext, pieces, lots, log, orders, fits };
}

export function magazzinoRevision(storeRevision, baysDoc, logDoc) {
  return `${storeRevision || "0"}.${Number(baysDoc?.version) || 0}.${Number(logDoc?.version) || 0}`;
}

const fail = (error, extra = {}) => ({ error, ...extra });
const placeLabel = (loc) => (loc ? loc : "senza campata");

// Applica un'operazione. Non modifica gli argomenti: rende le copie nuove.
// ctx: { inventory, bays, codeNext, body, user, now, makePiece(base) → pezzo normalizzato, newId() }
// Rende { error } oppure { inventory?, changed, removed, bays?, codeNext?, codes?, log, message }.
export function applyMagazzinoOp(ctx) {
  const { body = {}, user = {}, now = new Date().toISOString() } = ctx;
  const inventory = Array.isArray(ctx.inventory) ? ctx.inventory : [];
  const bays = Array.isArray(ctx.bays) ? ctx.bays : [];
  const bayIds = new Set(bays.map((bay) => bay.id));
  const op = String(body.op || "");
  const entries = [];
  // Chiave «modello|larghezza|lunghezza» come nella pagina, così lo storico di
  // un gruppo di bobine mostra anche quelle che ne sono uscite.
  const rowProducts = [...(Array.isArray(body.rows) ? body.rows : []), ...(Array.isArray(body.extra) ? body.extra : [])].map((row) => row?.product);
  const products = canonicalProducts([...inventory.map((piece) => piece.product), ...rowProducts], ctx.productKeyOf);
  const groupKey = (product, width, length) => `${products.get(clean(product, 120))?.key || ""}|${round2(toNum(width))}|${round2(toNum(length))}`;
  const logEntry = (kind, text, ids = [], locs = [], keys = []) => entries.push({
    id: ctx.newId ? ctx.newId() : `${Date.now()}-${entries.length}`,
    at: now,
    by: String(user.id || ""),
    byName: String(user.name || ""),
    kind,
    text,
    ids: ids.slice(0, 60).map(String),
    locs: [...new Set(locs.filter(Boolean))].slice(0, 20),
    keys: [...new Set(keys.filter(Boolean))].slice(0, 20),
  });
  const pickLocation = (value) => {
    if (value === "" || value === null || value === undefined) return { loc: "" };
    const loc = normalizeBayId(value);
    if (!loc || !bayIds.has(loc)) return { error: "unknown_bay" };
    return { loc };
  };
  const indexById = new Map(inventory.map((piece, index) => [String(piece.id), index]));

  if (op === "bays-add") {
    const incoming = Array.isArray(body.bays) ? body.bays : [];
    if (!incoming.length || incoming.length > 200) return fail("invalid_bays");
    const have = new Set(bayIds);
    const added = [];
    for (const item of incoming) {
      const id = normalizeBayId(item?.id);
      if (!id) return fail("invalid_bay_id");
      if (have.has(id)) continue;
      have.add(id);
      added.push({ id, name: clean(item.name, 60), note: clean(item.note, 80) });
    }
    if (!added.length) return fail("bays_exist");
    if (bays.length + added.length > MAX_BAYS) return fail("too_many_bays");
    const ids = added.map((bay) => bay.id);
    logEntry("campate", `${added.length === 1 ? "Creata la campata" : `Create ${added.length} campate:`} ${ids.slice(0, 12).join(", ")}${ids.length > 12 ? "…" : ""}`, [], ids);
    return { bays: sortBays([...bays, ...added]), changed: [], removed: [], log: entries, message: added.length === 1 ? "Campata creata." : `${added.length} campate create.` };
  }

  if (op === "bay-update") {
    const id = normalizeBayId(body.id);
    const bay = bays.find((item) => item.id === id);
    if (!bay) return fail("unknown_bay");
    const next = { ...bay, name: clean(body.name, 60), note: clean(body.note, 80) };
    if (next.name === bay.name && next.note === bay.note) return fail("nothing_changed");
    logEntry("campate", `Campata ${id}: nome «${next.name || "—"}»${next.note ? `, ${next.note}` : ""}`, [], [id]);
    return { bays: bays.map((item) => (item.id === id ? next : item)), changed: [], removed: [], log: entries, message: "Campata aggiornata." };
  }

  if (op === "bay-remove") {
    const id = normalizeBayId(body.id);
    if (!bayIds.has(id)) return fail("unknown_bay");
    const inside = inventory.filter((piece) => (isMagazzinoPiece(piece) || isMaterialLot(piece)) && String(piece.location || "") === id).length;
    if (inside) return fail("bay_not_empty", { count: inside });
    logEntry("campate", `Tolta la campata ${id}`, [], [id]);
    return { bays: bays.filter((item) => item.id !== id), changed: [], removed: [], log: entries, message: "Campata tolta." };
  }

  if (op === "load") {
    const rows = Array.isArray(body.rows) ? body.rows : [];
    if (!rows.length || rows.length > 80) return fail("invalid_rows");
    const ref = clean(body.ref, 60);
    const plan = [];
    let total = 0;
    for (let index = 0; index < rows.length; index += 1) {
      const row = rows[index] || {};
      const product = clean(row.product, 80);
      const width = round2(toNum(row.width));
      const length = round2(toNum(row.length));
      const count = toNum(row.count);
      if (!product) return fail("invalid_product", { row: index });
      if (!(width > 0 && width <= 10) || !(length > 0 && length <= 200)) return fail("invalid_dimensions", { row: index });
      if (!(Number.isInteger(count) && count >= 1 && count <= 500)) return fail("invalid_count", { row: index });
      const place = pickLocation(row.location);
      if (place.error) return fail(place.error, { row: index });
      total += count;
      if (total > MAX_LOAD_ROLLS) return fail("too_many_rolls");
      plan.push({ product, width, length, count, loc: place.loc });
    }
    const created = [];
    for (const row of plan) {
      const rowPieces = Array.from({ length: row.count }, () => ctx.makePiece({
        product: row.product,
        width: row.width,
        length: row.length,
        pieceType: "intero",
        pieceState: "disponibile",
        units: 1,
        location: row.loc,
        note: ref ? `Carico ${ref}` : "Carico container",
        createdAt: now,
      }));
      created.push(...rowPieces);
      logEntry("carico", `Carico${ref ? ` «${ref}»` : ""}: ${plural(row.count, "bobina", "bobine")} ${row.product} ${dims(row.width, row.length)} → ${placeLabel(row.loc)}`, rowPieces.map((piece) => piece.id), [row.loc], [groupKey(row.product, row.width, row.length)]);
    }
    return { inventory: [...created, ...inventory], changed: created, removed: [], log: entries, message: `Caricate ${plural(total, "bobina", "bobine")}.`, createdIds: created.map((piece) => piece.id) };
  }

  if (op === "move") {
    const ids = [...new Set((Array.isArray(body.ids) ? body.ids : []).map((id) => String(id || "").trim()).filter(Boolean))];
    if (!ids.length || ids.length > MAX_MOVE) return fail("invalid_ids");
    const place = pickLocation(body.location);
    if (place.error) return fail(place.error);
    const next = inventory.slice();
    const changed = [];
    const groups = new Map();
    for (const id of ids) {
      const index = indexById.get(id);
      const piece = index === undefined ? null : inventory[index];
      if (!isMagazzinoPiece(piece)) return fail("piece_not_found", { id });
      const from = String(piece.location || "");
      if (from === place.loc) continue;
      const moved = { ...piece, location: place.loc };
      next[index] = moved;
      changed.push(moved);
      const type = magazzinoPieceType(piece);
      const kind = type === "intero" ? "bobina" : type;
      const key = [kind, clean(piece.product, 80), round2(toNum(piece.width)), round2(toNum(piece.length)), from].join("|");
      if (!groups.has(key)) groups.set(key, { kind, product: clean(piece.product, 80), w: piece.width, l: piece.length, from, ids: [] });
      groups.get(key).ids.push(moved.id);
    }
    if (!changed.length) return { changed: [], removed: [], log: [], message: "Era già lì." };
    for (const group of groups.values()) {
      const what = group.kind === "bobina"
        ? `${group.ids.length === 1 ? "Spostata 1 bobina" : `Spostate ${group.ids.length} bobine`}`
        : group.kind === "residuo"
          ? `${group.ids.length === 1 ? "Spostato 1 residuo" : `Spostati ${group.ids.length} residui`}`
          : `${group.ids.length === 1 ? "Spostato 1 taglio" : `Spostati ${group.ids.length} tagli`}`;
      logEntry("sposta", `${what} ${group.product} ${dims(group.w, group.l)} da ${placeLabel(group.from)} a ${placeLabel(place.loc)}`, group.ids, [group.from, place.loc], [groupKey(group.product, group.w, group.l)]);
    }
    return { inventory: next, changed, removed: [], log: entries, message: `${changed.length === 1 ? "Spostato" : `Spostati ${changed.length} pezzi`} in ${placeLabel(place.loc)}.` };
  }

  // Accessori: sposta N unità di un articolo. I lotti indicati (stesso
  // articolo, disponibili) si consumano in ordine; se di un lotto ne serve
  // solo una parte, il lotto si divide e la parte spostata diventa un lotto
  // nuovo nella campata di arrivo.
  if (op === "move-units") {
    const ids = [...new Set((Array.isArray(body.ids) ? body.ids : []).map((id) => String(id || "").trim()).filter(Boolean))];
    if (!ids.length || ids.length > MAX_MOVE) return fail("invalid_ids");
    const count = toNum(body.count);
    if (!(Number.isInteger(count) && count >= 1)) return fail("invalid_count");
    const place = pickLocation(body.location);
    if (place.error) return fail(place.error);
    const unit = clean(body.unit, 20) || "pz";
    const lots = [];
    for (const id of ids) {
      const index = indexById.get(id);
      const piece = index === undefined ? null : inventory[index];
      if (!isMaterialLot(piece)) return fail("piece_not_found", { id });
      if (String(piece.pieceState || "disponibile") !== "disponibile") return fail("piece_committed");
      lots.push({ index, piece });
    }
    const keyOf = (piece) => products.get(clean(piece.product, 120))?.key || "";
    if (new Set(lots.map(({ piece }) => keyOf(piece))).size > 1) return fail("mixed_products");
    const movable = lots.filter(({ piece }) => String(piece.location || "") !== place.loc);
    const available = movable.reduce((sum, { piece }) => sum + unitsOf(piece), 0);
    if (!available) return { changed: [], removed: [], log: [], message: "Era già lì." };
    if (count > available) return fail("not_enough_units", { available });
    const next = inventory.slice();
    const changed = [];
    const created = [];
    const fromPlaces = new Map(); // campata di partenza → unità
    let left = count;
    for (const { index, piece } of movable) {
      if (!left) break;
      const have = unitsOf(piece);
      const take = Math.min(left, have);
      const from = String(piece.location || "");
      if (take === have) {
        const moved = { ...piece, location: place.loc };
        next[index] = moved;
        changed.push(moved);
      } else {
        const rest = { ...piece, units: have - take };
        next[index] = rest;
        changed.push(rest);
        const { id: _drop, ...copy } = piece;
        created.push(ctx.makePiece({ ...copy, units: take, location: place.loc }));
      }
      fromPlaces.set(from, (fromPlaces.get(from) || 0) + take);
      left -= take;
    }
    const name = clean(lots[0].piece.product, 80);
    const touched = [...changed, ...created].map((piece) => String(piece.id));
    for (const [from, n] of fromPlaces) {
      logEntry("sposta", `${name}: ${n} ${unit} da ${placeLabel(from)} a ${placeLabel(place.loc)}`, touched, [from, place.loc], [`acc|${keyOf(lots[0].piece)}`]);
    }
    return { inventory: [...created, ...next], changed: [...changed, ...created], removed: [], log: entries, message: `${count} ${unit} in ${placeLabel(place.loc)}.` };
  }

  // Conta di una campata (fase 3). Il telefono manda quello che ha visto
  // risultare e quello che c'è davvero:
  //   rolls: [{ ids, found }]  pezzi uguali (stesso modello, misura, tipo)
  //   pieces: [{ id, found }]  residui uno per uno (true = c'è)
  //   acc: [{ ids, found, unit: { one, many } }]  accessori, in unità
  //   missing: "senza" (quello che manca resta senza campata) | "togli" (esce dall'inventario)
  //   extra: [{ kind: "intero"|"residuo"|"acc", product, width, length, count }]
  //          cose trovate nella campata che qui non risultavano (4 dic 2026)
  //   add: true = quello in più che non c'è nemmeno senza campata entra in inventario
  // Quello che manca segue «missing»; quello in più si prende prima dai pezzi
  // uguali senza campata; il resto, con «add», diventa un pezzo nuovo in questa
  // campata (senza «add», come le pagine di prima, resta solo annotato).
  // I pezzi impegnati non si contano qui.
  if (op === "count") {
    const bayId = normalizeBayId(body.bay);
    if (!bayIds.has(bayId)) return fail("unknown_bay");
    const drop = body.missing === "togli";
    const addNew = body.add === true;
    const list = (value) => (Array.isArray(value) ? value.filter(isPlainObject) : []);
    const rollLines = list(body.rolls); const pieceLines = list(body.pieces); const accLines = list(body.acc);
    const extraLines = list(body.extra);
    if (rollLines.length + pieceLines.length + accLines.length + extraLines.length > MAX_COUNT_LINES) return fail("invalid_count");
    if (extraLines.length > MAX_COUNT_EXTRA) return fail("invalid_count");
    // Righe «trovato in più» controllate prima di toccare qualcosa.
    const extras = [];
    for (const line of extraLines) {
      const kind = ["intero", "residuo", "acc"].includes(line.kind) ? line.kind : "";
      const product = clean(line.product, 80);
      const count = toNum(line.count);
      if (!kind || !product) return fail("invalid_extra");
      if (kind === "acc") {
        if (!(Number.isInteger(count) && count >= 1 && count <= 99999)) return fail("invalid_extra");
        extras.push({ kind, product, count, unitOne: clean(line.unit?.one, 20) || "pezzo", unitMany: clean(line.unit?.many, 20) || "pezzi" });
      } else {
        const width = round2(toNum(line.width)); const length = round2(toNum(line.length));
        if (!(width > 0 && width <= 10) || !(length > 0 && length <= 200)) return fail("invalid_extra");
        if (!(Number.isInteger(count) && count >= 1 && count <= MAX_COUNT_EXTRA_PIECES)) return fail("invalid_extra");
        extras.push({ kind, product, width, length, count });
      }
    }
    const free = (piece) => String(piece.pieceState || "disponibile") === "disponibile";
    const here = (piece) => String(piece.location || "") === bayId && free(piece);
    const pk = (piece) => products.get(clean(piece.product, 120))?.key || "";
    const rollKey = (piece) => [pk(piece), round2(toNum(piece.width)), round2(toNum(piece.length)), magazzinoPieceType(piece)].join("|");
    const accKey = (piece) => [pk(piece), clean(piece.variant, 60)].join("|");
    const foundOf = (line) => { const n = toNum(line.found); return Number.isInteger(n) && n >= 0 && n <= 99999 ? n : NaN; };
    const next = inventory.slice();
    const removedIdx = new Set();
    const used = new Set(); // indici già contati o presi
    const changed = []; const created = []; const removed = [];
    const touched = [];
    const notes = []; // differenze, in parole
    let checked = 0;
    const pick = (ids, test) => {
      const out = [];
      for (const id of (Array.isArray(ids) ? ids : []).slice(0, MAX_MOVE)) {
        const index = indexById.get(String(id || ""));
        if (index === undefined || used.has(index)) continue;
        const piece = inventory[index];
        if (!test(piece) || !here(piece)) continue;
        used.add(index); out.push({ index, piece });
      }
      return out;
    };
    const setPlace = ({ index, piece }, loc) => { const moved = { ...piece, location: loc }; next[index] = moved; changed.push(moved); touched.push(String(piece.id)); };
    const dropPiece = ({ index, piece }) => { removedIdx.add(index); removed.push(String(piece.id)); touched.push(String(piece.id)); };
    const lose = (item) => (drop ? dropPiece(item) : setPlace(item, ""));
    const loseText = (n, one, many, fem = false) => `${plural(n, one, many)} ${drop ? `${fem ? (n === 1 ? "tolta" : "tolte") : (n === 1 ? "tolto" : "tolti")} dall'inventario` : "senza campata"}`;
    // Unità dei lotti: sposta (dest = campata o "") o toglie (dest = null) n unità.
    const shiftUnits = (lots, n, dest) => {
      let left = n;
      for (const item of lots) {
        if (!left) break;
        const { index } = item; const piece = next[index];
        const have = unitsOf(piece); const take = Math.min(left, have);
        touched.push(String(piece.id));
        if (take === have) {
          if (dest === null) { removedIdx.add(index); removed.push(String(piece.id)); } else { const moved = { ...piece, location: dest }; next[index] = moved; changed.push(moved); }
        } else {
          const rest = { ...piece, units: have - take }; next[index] = rest; changed.push(rest);
          if (dest !== null) { const { id: _drop, ...copy } = piece; const made = ctx.makePiece({ ...copy, units: take, location: dest }); created.push(made); touched.push(String(made.id)); }
        }
        left -= take;
      }
      return n - left;
    };
    // Pezzi uguali senza campata da portare qui (quelli contati in più).
    const loose = (test) => inventory.map((piece, index) => ({ index, piece })).filter(({ index, piece }) => !used.has(index) && free(piece) && !String(piece.location || "") && test(piece));
    // Pezzi nuovi trovati nella conta: in questa campata, disponibili.
    const foundNote = `Trovato nella conta di ${bayId}`;
    const makeNew = (n, base) => {
      for (let i = 0; i < n; i += 1) {
        const made = ctx.makePiece({ ...base, pieceState: "disponibile", units: 1, location: bayId, note: foundNote, createdAt: now });
        created.push(made); touched.push(String(made.id));
      }
      return Math.max(0, n);
    };
    const makeLot = (n, base) => {
      const made = ctx.makePiece({ ...base, pieceType: "intero", pieceState: "disponibile", units: n, location: bayId, note: foundNote, createdAt: now });
      created.push(made); touched.push(String(made.id));
      return n;
    };

    for (const line of rollLines) {
      const found = foundOf(line);
      if (Number.isNaN(found)) return fail("invalid_count");
      const items = pick(line.ids, isMagazzinoPiece);
      if (!items.length) continue;
      const key = rollKey(items[0].piece);
      const same = items.filter(({ piece }) => rollKey(piece) === key);
      checked += same.length;
      const ref = same[0].piece; const what = `${clean(ref.product, 80)} ${dims(ref.width, ref.length)}`;
      const isWhole = magazzinoPieceType(ref) === "intero";
      const [one, many] = isWhole ? ["bobina", "bobine"] : ["pezzo", "pezzi"];
      const counted = (n) => (isWhole ? `contat${n === 1 ? "a" : "e"} ${n}` : `contat${n === 1 ? "o" : "i"} ${n}`);
      if (found < same.length) {
        const gone = same.slice(found);
        gone.forEach(lose);
        notes.push(`${what}: ${counted(found)} invece di ${same.length} → ${loseText(gone.length, one, many, isWhole)}`);
      } else if (found > same.length) {
        const extra = found - same.length;
        const take = loose((piece) => isMagazzinoPiece(piece) && rollKey(piece) === key).slice(0, extra);
        take.forEach((item) => { used.add(item.index); setPlace(item, bayId); });
        const missing = extra - take.length;
        const made = addNew ? makeNew(missing, { product: ref.product, width: ref.width, length: ref.length, pieceType: magazzinoPieceType(ref) }) : 0;
        notes.push(`${what}: ${counted(found)} invece di ${same.length} → ${[
          take.length && `${plural(take.length, one, many)} da senza campata a ${bayId}`,
          made && `${plural(made, one, many)} ${made === 1 ? (isWhole ? "aggiunta" : "aggiunto") : (isWhole ? "aggiunte" : "aggiunti")} all'inventario`,
          missing && !made && `${plural(missing, one, many)} in più ${missing === 1 ? "non è" : "non sono"} in inventario`,
        ].filter(Boolean).join("; ")}`);
      }
    }
    for (const line of pieceLines) {
      const items = pick([line.id], isMagazzinoPiece);
      if (!items.length) continue;
      checked += 1;
      if (line.found === false) {
        lose(items[0]);
        const piece = items[0].piece;
        const isWhole = magazzinoPieceType(piece) === "intero";
        notes.push(`${isWhole ? "bobina" : magazzinoPieceType(piece)} ${clean(piece.product, 80)} ${dims(piece.width, piece.length)}${piece.code ? ` (${piece.code})` : ""} non ${isWhole ? "trovata" : "trovato"} → ${drop ? `${isWhole ? "tolta" : "tolto"} dall'inventario` : "senza campata"}`);
      } else if (line.length !== undefined) {
        // C'è ma la misura è diversa (5 dic 2026): si corregge come «Misura».
        const { index, piece } = items[0];
        const width = round2(line.width === undefined || line.width === "" ? toNum(piece.width) : toNum(line.width));
        const length = round2(toNum(line.length));
        if (!(width > 0 && width <= 10) || !(length > 0 && length <= 200)) return fail("invalid_dimensions");
        if (Math.abs(width - toNum(piece.width)) >= 0.005 || Math.abs(length - toNum(piece.length)) >= 0.005) {
          const fixed = { ...piece, width, length, sqm: round2(width * length) };
          next[index] = fixed; changed.push(fixed); touched.push(String(piece.id));
          notes.push(`${magazzinoPieceType(piece)} ${clean(piece.product, 80)}${piece.code ? ` (${piece.code})` : ""}: misura ${dims(piece.width, piece.length)} → ${dims(width, length)}`);
        }
      }
    }
    for (const line of accLines) {
      const found = foundOf(line);
      if (Number.isNaN(found)) return fail("invalid_count");
      const lots = pick(line.ids, isMaterialLot);
      if (!lots.length) continue;
      const key = accKey(lots[0].piece);
      const same = lots.filter(({ piece }) => accKey(piece) === key);
      checked += 1;
      const have = same.reduce((sum, { piece }) => sum + unitsOf(piece), 0);
      const unitOne = clean(line.unit?.one, 20) || "pezzo"; const unitMany = clean(line.unit?.many, 20) || "pezzi";
      const units = (n) => `${n} ${n === 1 ? unitOne : unitMany}`;
      const what = clean(same[0].piece.product, 80);
      if (found < have) {
        const n = have - found;
        shiftUnits(same.slice().reverse(), n, drop ? null : "");
        notes.push(`${what}: contati ${units(found)} invece di ${have} → ${units(n)} ${drop ? "tolti dall'inventario" : "senza campata"}`);
      } else if (found > have) {
        const extra = found - have;
        const from = loose((piece) => isMaterialLot(piece) && accKey(piece) === key);
        from.forEach(({ index }) => used.add(index));
        const moved = shiftUnits(from, extra, bayId);
        const missing = extra - moved;
        const ref = same[0].piece;
        const made = addNew && missing ? makeLot(missing, { product: ref.product, variant: ref.variant || "" }) : 0;
        notes.push(`${what}: contati ${units(found)} invece di ${have} → ${[
          moved && `${units(moved)} da senza campata a ${bayId}`,
          made && `${units(made)} ${made === 1 ? "aggiunto" : "aggiunti"} all'inventario`,
          missing && !made && `${units(missing)} in più non ${missing === 1 ? "è" : "sono"} in inventario`,
        ].filter(Boolean).join("; ")}`);
      }
    }
    // Trovato in più: cose che qui non risultavano. Prima i pezzi uguali senza
    // campata, poi (con «add») pezzi nuovi in questa campata.
    for (const x of extras) {
      if (x.kind === "acc") {
        const key = [pk({ product: x.product }), ""].join("|");
        const from = loose((piece) => isMaterialLot(piece) && accKey(piece) === key);
        from.forEach(({ index }) => used.add(index));
        const moved = shiftUnits(from, x.count, bayId);
        const missing = x.count - moved;
        const made = addNew && missing ? makeLot(missing, { product: x.product, variant: "" }) : 0;
        const units = (n) => `${n} ${n === 1 ? x.unitOne : x.unitMany}`;
        notes.push(`trovati in più ${units(x.count)} ${x.product} → ${[
          moved && `${units(moved)} da senza campata`,
          made && `${units(made)} ${made === 1 ? "aggiunto" : "aggiunti"} all'inventario`,
          missing && !made && `${units(missing)} non ${missing === 1 ? "è" : "sono"} in inventario`,
        ].filter(Boolean).join("; ")}`);
        continue;
      }
      const key = [pk({ product: x.product }), x.width, x.length, x.kind].join("|");
      const take = loose((piece) => isMagazzinoPiece(piece) && rollKey(piece) === key).slice(0, x.count);
      take.forEach((item) => { used.add(item.index); setPlace(item, bayId); });
      const missing = x.count - take.length;
      const made = addNew ? makeNew(missing, { product: x.product, width: x.width, length: x.length, pieceType: x.kind }) : 0;
      const [one, many] = x.kind === "intero" ? ["bobina", "bobine"] : ["residuo", "residui"];
      const fem = x.kind === "intero";
      notes.push(`trovat${fem ? (x.count === 1 ? "a" : "e") : (x.count === 1 ? "o" : "i")} in più ${plural(x.count, one, many)} ${x.product} ${dims(x.width, x.length)} → ${[
        take.length && `${take.length} da senza campata`,
        made && `${made} ${fem ? (made === 1 ? "aggiunta" : "aggiunte") : (made === 1 ? "aggiunto" : "aggiunti")} all'inventario`,
        missing && !made && `${missing} non ${missing === 1 ? "è" : "sono"} in inventario`,
      ].filter(Boolean).join("; ")}`);
    }
    const stamp = { countedAt: now, countedBy: clean(user.name || user.email, 60) };
    const nextBays = bays.map((bay) => (bay.id === bayId ? { ...bay, ...stamp } : bay));
    const touchedIds = [...new Set(touched)];
    if (!notes.length) {
      logEntry("conta", `Conta di ${bayId}: tutto giusto${checked ? "" : " (vuota)"}`, [], [bayId]);
    } else {
      notes.forEach((text) => logEntry("conta", `Conta di ${bayId}: ${text}`, touchedIds, [bayId]));
    }
    const message = notes.length ? `Conta salvata: ${plural(notes.length, "differenza sistemata", "differenze sistemate")}.` : "Conta salvata: tutto giusto.";
    if (!changed.length && !created.length && !removed.length) return { bays: nextBays, changed: [], removed: [], log: entries, message };
    return {
      inventory: [...created, ...next.filter((_, i) => !removedIdx.has(i))],
      changed: [...changed.filter((piece) => !removed.includes(String(piece.id))), ...created],
      removed,
      bays: nextBays,
      log: entries,
      message,
      createdIds: created.map((piece) => String(piece.id)),
    };
  }

  // Taglio fuori ordine (fase 3): campioni, pezzo rovinato, uso interno…
  // Si accorcia il pezzo (stesso id, stessa campata, stessa etichetta); una
  // bobina intera tagliata diventa un residuo. Gli ordini restano a Spedizioni.
  if (op === "cut") {
    const index = indexById.get(String(body.id || ""));
    const piece = index === undefined ? null : inventory[index];
    if (!isMagazzinoPiece(piece)) return fail("piece_not_found");
    if (String(piece.pieceState || "disponibile") !== "disponibile") return fail("piece_committed");
    const length = round2(toNum(piece.length));
    const cut = round2(toNum(body.length));
    if (!(cut > 0)) return fail("invalid_cut");
    const rest = round2(length - cut);
    if (!(rest >= 0.05)) return fail("cut_too_long", { length });
    const why = clean(body.reason, MAX_CUT_REASON) || "Altro";
    const note = clean(body.note, 120);
    const width = round2(toNum(piece.width));
    const was = magazzinoPieceType(piece);
    const cutDone = { ...piece, length: rest, sqm: round2(width * rest), pieceType: "residuo", status: "residuo" };
    const next = inventory.slice();
    next[index] = cutDone;
    const label = was === "intero" ? "bobina" : "residuo";
    logEntry("taglio", `Tagliati ${fmt(cut)} m da ${label} ${clean(piece.product, 80)} ${dims(width, length)}${piece.code ? ` (${piece.code})` : ""} · ${why}${note ? `: ${note}` : ""} · resta ${dims(width, rest)} in ${placeLabel(piece.location)}`,
      [piece.id], [piece.location], [groupKey(piece.product, width, length), groupKey(piece.product, width, rest)]);
    return { inventory: next, changed: [cutDone], removed: [], log: entries, message: `Tagliato: restano ${dims(width, rest)}.` };
  }

  if (op === "fix") {
    const index = indexById.get(String(body.id || ""));
    const piece = index === undefined ? null : inventory[index];
    if (!isMagazzinoPiece(piece)) return fail("piece_not_found");
    if (piece.pieceState !== "disponibile") return fail("piece_committed");
    const width = round2(body.width === undefined || body.width === "" ? toNum(piece.width) : toNum(body.width));
    const length = round2(toNum(body.length));
    if (!(width > 0 && width <= 10) || !(length > 0 && length <= 200)) return fail("invalid_dimensions");
    if (Math.abs(width - toNum(piece.width)) < 0.005 && Math.abs(length - toNum(piece.length)) < 0.005) return fail("same_measure");
    const fixed = { ...piece, width, length, sqm: round2(width * length) };
    const next = inventory.slice();
    next[index] = fixed;
    const why = clean(body.reason, 80);
    logEntry("misura", `Misura corretta ${clean(piece.product, 80)}: ${dims(piece.width, piece.length)} → ${dims(width, length)}${why ? ` (${why})` : ""}`, [piece.id], [piece.location], [groupKey(piece.product, piece.width, piece.length), groupKey(piece.product, width, length)]);
    return { inventory: next, changed: [fixed], removed: [], log: entries, message: "Misura corretta." };
  }

  if (op === "scrap") {
    const index = indexById.get(String(body.id || ""));
    const piece = index === undefined ? null : inventory[index];
    if (!isMagazzinoPiece(piece)) return fail("piece_not_found");
    if (piece.pieceState !== "disponibile") return fail("piece_committed");
    if (magazzinoPieceType(piece) !== "residuo") return fail("not_a_residue");
    // Gli sfridi quasi mai si buttano: sotto la misura minima di vendita
    // (2 × 0,5 m) diventano campioni (detto dall'utente il 2 dic 2026).
    const why = clean(body.reason, 80) || "altro";
    const samples = /campion/i.test(why);
    const what = `residuo ${clean(piece.product, 80)} ${dims(piece.width, piece.length)}${piece.code ? ` (${piece.code})` : ""}`;
    logEntry(samples ? "campioni" : "scarto", samples
      ? `Usato per campioni: ${what} · era in ${placeLabel(piece.location)}`
      : `Tolto ${what}: ${why.toLowerCase()} · era in ${placeLabel(piece.location)}`, [piece.id], [piece.location]);
    return { inventory: inventory.filter((_, i) => i !== index), changed: [], removed: [String(piece.id)], log: entries, message: samples ? "Residuo usato per campioni." : "Residuo tolto dal magazzino." };
  }

  // Fogli di etichette nuove per i residui: prenota i codici, così due
  // persone che stampano insieme non ricevono gli stessi.
  if (op === "codes-reserve") {
    const count = toNum(body.count);
    if (!(Number.isInteger(count) && count >= 1 && count <= MAX_CODES)) return fail("invalid_count");
    const from = Number.isInteger(ctx.codeNext) && ctx.codeNext >= RESIDUE_CODE_FIRST ? ctx.codeNext : RESIDUE_CODE_FIRST;
    const to = from + count - 1;
    if (to > RESIDUE_CODE_LAST) return fail("codes_exhausted");
    const range = count === 1 ? residueCode(from) : `${residueCode(from)}–${residueCode(to)}`;
    logEntry("etichette", `Stampate ${plural(count, "etichetta", "etichette")} per i residui: ${range}`);
    return { codeNext: to + 1, codes: { from: residueCode(from), to: residueCode(to), count }, changed: [], removed: [], log: entries, message: `Codici ${range} pronti: non verranno ristampati.` };
  }

  // Attacca (code) o stacca (code "") l'etichetta di un residuo.
  if (op === "label") {
    const index = indexById.get(String(body.id || ""));
    const piece = index === undefined ? null : inventory[index];
    if (!isMagazzinoPiece(piece)) return fail("piece_not_found");
    if (magazzinoPieceType(piece) !== "residuo") return fail("label_not_residue");
    const before = String(piece.code || "");
    const wanted = String(body.code ?? "").trim();
    const code = wanted ? normalizeResidueCode(wanted) : "";
    if (wanted && !code) return fail("invalid_code");
    if (code === before) return fail(code ? "same_code" : "nothing_changed");
    if (code) {
      const printedUpTo = Number.isInteger(ctx.codeNext) ? ctx.codeNext : RESIDUE_CODE_FIRST;
      if (codeNumber(code) < RESIDUE_CODE_FIRST || codeNumber(code) >= printedUpTo) return fail("code_not_printed", { code });
      const other = inventory.find((item) => item !== piece && isMagazzinoPiece(item) && String(item.code || "") === code);
      if (other) return fail("code_in_use", { code, id: String(other.id) });
    }
    const labelled = { ...piece, code };
    const next = inventory.slice();
    next[index] = labelled;
    const what = `residuo ${clean(piece.product, 80)} ${dims(piece.width, piece.length)} · ${placeLabel(piece.location)}`;
    logEntry("etichetta", code && before
      ? `Etichetta cambiata ${before} → ${code}: ${what}`
      : code ? `Etichetta ${code} attaccata al ${what}` : `Etichetta ${before} staccata dal ${what}`,
    [piece.id], [piece.location], [groupKey(piece.product, piece.width, piece.length)]);
    return { inventory: next, changed: [labelled], removed: [], log: entries, message: code ? `Fatto: il residuo ora è ${code}.` : "Etichetta staccata." };
  }

  return fail("invalid_op");
}

// deps: readDoc(key, fallback), writeDoc(key, value),
//       saveInventory(store, { changed, removed }), storeRevision(store),
//       makePiece(base), newId(), productKeyOf(name), readBody(req), sendJson(res, status, body)
// Movimenti fatti fuori dalla pagina Magazzino: Spedizioni che impegna, libera
// o fa uscire il materiale di un ordine, e Carica giacenza / elimina / azzera /
// rinomina del gestionale. Si fotografa l'inventario prima, si confronta dopo
// e si scrive nel registro cosa è cambiato (4 dic 2026): così Movimenti e lo
// storico di una bobina raccontano tutta la storia, non solo la pagina.
export function snapshotInventory(inventory) {
  return new Map((Array.isArray(inventory) ? inventory : []).filter((piece) => piece && piece.id).map((piece) => [String(piece.id), { ...piece }]));
}

const orderLabel = (order) => {
  const raw = clean(typeof order === "object" && order ? order.orderNumber || order.name || order.id : order, 40);
  return /^\d+$/.test(raw) ? `#${raw}` : raw;
};
const stateOf = (piece) => String(piece?.pieceState || "disponibile");

export function describeInventoryChanges(before, afterInventory, { mode = "", order = "", productKeyOf, user = {}, now = new Date().toISOString(), newId } = {}) {
  const prev = before instanceof Map ? before : snapshotInventory(before);
  const after = Array.isArray(afterInventory) ? afterInventory : [];
  const afterById = new Map(after.filter((piece) => piece && piece.id).map((piece) => [String(piece.id), piece]));
  const products = canonicalProducts([...prev.values(), ...after].map((piece) => piece.product), productKeyOf);
  const measured = (piece) => toNum(piece.width) > 0 && toNum(piece.length) > 0 && unitsOf(piece) === 1;
  const keyOfPiece = (piece) => {
    const key = products.get(clean(piece.product, 120))?.key || "";
    return measured(piece) ? `${key}|${round2(toNum(piece.width))}|${round2(toNum(piece.length))}` : `acc|${key}`;
  };
  // Pezzi uguali (stesso tipo, modello, misura e posto) diventano una riga sola:
  // «3 bobine Cedro 30 mm 2 × 25 m (A1-1)».
  const group = (pieces, { place = true, type } = {}) => {
    const rows = new Map();
    for (const piece of pieces) {
      const name = clean(piece.product, 80) || "—";
      const loc = place ? String(piece.location || "") : "";
      const kind = measured(piece) ? (type ? type(piece) : magazzinoPieceType(piece)) : "lotto";
      const sig = kind === "lotto" ? `lotto|${name}|${loc}` : `${kind}|${name}|${round2(toNum(piece.width))}|${round2(toNum(piece.length))}|${loc}|${piece.code || ""}`;
      const row = rows.get(sig) || { kind, name, piece, loc, n: 0 };
      row.n += kind === "lotto" ? unitsOf(piece) : 1;
      rows.set(sig, row);
    }
    return [...rows.values()].map(({ kind, name, piece, loc, n }) => {
      const where = place ? ` (${placeLabel(loc)})` : "";
      if (kind === "lotto") return `${fmt(n)} pz ${name}${where}`;
      const words = { intero: ["bobina", "bobine"], residuo: ["residuo", "residui"], taglio: ["taglio", "tagli"] }[kind] || ["pezzo", "pezzi"];
      const code = piece.code && n === 1 ? ` ${piece.code}` : "";
      return `${n === 1 ? words[0] : `${n} ${words[1]}`} ${name} ${dims(piece.width, piece.length)}${code}${where}`;
    });
  };
  const list = (parts, max = 6) => (parts.length > max ? `${parts.slice(0, max).join(", ")} e altri ${parts.length - max}` : parts.join(", "));

  const added = after.filter((piece) => piece && piece.id && !prev.has(String(piece.id)));
  const removed = [...prev.values()].filter((piece) => !afterById.has(String(piece.id)));
  const changed = [...prev.values()].filter((piece) => afterById.has(String(piece.id))).map((was) => ({ was, now: afterById.get(String(was.id)) }));
  const ord = orderLabel(order);
  const entries = [];
  const push = (kind, text, pieces) => {
    const all = pieces.filter(Boolean);
    entries.push({
      id: newId ? newId() : `${Date.now()}-${entries.length}`,
      at: now,
      by: String(user.id || ""),
      byName: String(user.name || user.email || ""),
      kind,
      text: clean(text, 600),
      ids: [...new Set(all.map((piece) => String(piece.id)))].slice(0, 60),
      locs: [...new Set(all.map((piece) => String(piece.location || "")).filter(Boolean))].slice(0, 20),
      keys: [...new Set(all.map(keyOfPiece).filter((key) => !key.startsWith("|") && key !== "acc|"))].slice(0, 20),
    });
  };

  if (mode === "impegno") {
    const taken = changed.filter(({ was, now: cur }) => stateOf(was) !== "impegnato" && stateOf(cur) === "impegnato");
    const newCommitted = added.filter((piece) => stateOf(piece) === "impegnato");
    const residues = added.filter((piece) => stateOf(piece) === "disponibile");
    if (!taken.length && !newCommitted.length) return entries;
    // Il taglio si descrive con la sua misura, il posto è quello da cui è preso.
    const cutType = (piece) => (prev.get(String(piece.id)) && toNum(prev.get(String(piece.id)).length) === toNum(piece.length) ? magazzinoPieceType(prev.get(String(piece.id))) : "taglio");
    const parts = group([...taken.map(({ now: cur }) => cur), ...newCommitted], { type: cutType });
    const rest = residues.length ? ` · resta ${list(group(residues))}` : "";
    // Anche la versione di prima (bobina 2 × 25 m), così l'impegno compare nello storico del suo gruppo.
    push("ordine", `Impegnato per ${ord || "un ordine"}: ${list(parts)}${rest}`, [...taken.flatMap(({ was, now: cur }) => [was, cur]), ...newCommitted, ...residues]);
    return entries;
  }
  if (mode === "libera") {
    const freed = changed.filter(({ was, now: cur }) => stateOf(was) === "impegnato" && stateOf(cur) === "disponibile").map(({ now: cur }) => cur);
    const freedNew = added.filter((piece) => stateOf(piece) === "disponibile");
    const merged = removed.filter((piece) => stateOf(piece) !== "evaso");
    // Accessori: le unità impegnate tornano nel lotto da cui erano partite.
    const regrown = changed
      .filter(({ was, now: cur }) => stateOf(was) === "disponibile" && stateOf(cur) === "disponibile" && !measured(cur) && unitsOf(cur) > unitsOf(was))
      .map(({ was, now: cur }) => ({ ...cur, units: unitsOf(cur) - unitsOf(was) }));
    if (!freed.length && !freedNew.length && !regrown.length) return entries;
    push("ordine", `Liberato da ${ord || "un ordine"}: torna disponibile ${list(group([...freed, ...freedNew, ...regrown]))}`, [...freed, ...freedNew, ...regrown, ...merged]);
    return entries;
  }
  if (mode === "uscita") {
    const out = changed.filter(({ was, now: cur }) => stateOf(was) !== "evaso" && stateOf(cur) === "evaso").map(({ now: cur }) => cur);
    if (!out.length) return entries;
    push("uscita", `Uscito con ${ord || "un ordine"}: ${list(group(out, { type: (piece) => magazzinoPieceType({ ...piece, pieceState: "impegnato" }) }))}`, out);
    return entries;
  }
  if (mode === "carico") {
    if (!added.length) return entries;
    push("carico", `Caricato da Carica giacenza: ${list(group(added))}`, added);
    return entries;
  }
  if (mode === "elimina" || mode === "azzera") {
    if (!removed.length) return entries;
    const what = list(group(removed));
    push("scarto", mode === "azzera" ? `Azzerata la giacenza: tolti ${what}` : `Eliminato dall'inventario: ${what}`, removed);
    return entries;
  }
  if (mode === "rinomina") {
    const renamed = changed.filter(({ was, now: cur }) => clean(was.product, 120) !== clean(cur.product, 120));
    if (!renamed.length) return entries;
    const from = [...new Set(renamed.map(({ was }) => clean(was.product, 80)))].join(", ");
    const to = clean(renamed[0].now.product, 80);
    push("nome", `Nome cambiato: «${from}» → «${to}» su ${plural(renamed.length, "pezzo", "pezzi")}`, renamed.flatMap(({ was, now: cur }) => [was, cur]));
    return entries;
  }
  return entries;
}

// Aggiunge al registro le righe preparate da describeInventoryChanges. Mai
// bloccante: se il registro non si scrive, l'operazione vera resta valida.
export function createMagazzinoRecorder(deps) {
  let queue = Promise.resolve();
  const append = (entries) => {
    queue = queue.then(async () => {
      const logDoc = normalizeMagazzinoLog(await deps.readDoc(MAGAZZINO_LOG_KEY, null));
      await deps.writeDoc(MAGAZZINO_LOG_KEY, { version: logDoc.version + 1, entries: [...logDoc.entries, ...entries].slice(-MAX_LOG) });
    }).catch((err) => console.error("[magazzino/registro] scrittura non riuscita:", err?.message || err));
    return queue;
  };
  return {
    snapshot: (store) => snapshotInventory(store?.inventory),
    async record(before, store, { mode, order, user } = {}) {
      try {
        const entries = describeInventoryChanges(before, store?.inventory, { mode, order, user: user || {}, productKeyOf: deps.productKeyOf, newId: deps.newId });
        if (entries.length) await append(entries);
      } catch (err) {
        console.error("[magazzino/registro] movimento non descritto:", err?.message || err);
      }
    },
  };
}

export function createMagazzinoApi(deps) {
  const readBays = async () => normalizeMagazzinoBays(await deps.readDoc(MAGAZZINO_BAYS_KEY, null));
  const readLog = async () => normalizeMagazzinoLog(await deps.readDoc(MAGAZZINO_LOG_KEY, null));
  const meOf = (user) => ({ id: String(user.id || ""), name: String(user.name || user.email || ""), role: String(user.role || "") });

  // Ordini e residui adatti: se il calcolo fallisce il magazzino resta usabile.
  const extrasFor = (store) => { try { return deps.extras ? deps.extras(store) : null; } catch { return null; } };
  const stateFor = (store, user, baysDoc, logDoc) => buildMagazzinoState({
    inventory: Array.isArray(store.inventory) ? store.inventory : [],
    baysDoc,
    logDoc,
    revision: magazzinoRevision(deps.storeRevision(store), baysDoc, logDoc),
    me: meOf(user),
    productKeyOf: deps.productKeyOf,
    extras: extrasFor(store),
  });

  return async function handleMagazzinoApi(req, res, url, { store, user }) {
    if (!url.pathname.startsWith("/api/magazzino/")) return false;
    const method = String(req.method || "GET").toUpperCase();
    if (!user) {
      deps.sendJson(res, 401, { error: "unauthorized" });
      return true;
    }
    if (!MAGAZZINO_ROLES.has(String(user.role || ""))) {
      deps.sendJson(res, 403, { error: "forbidden", message: "La pagina Magazzino è per ufficio e magazzino." });
      return true;
    }

    if (url.pathname === "/api/magazzino/state" && method === "GET") {
      const [baysDoc, logDoc] = await Promise.all([readBays(), readLog()]);
      const revision = magazzinoRevision(deps.storeRevision(store), baysDoc, logDoc);
      if (url.searchParams.get("since") === revision) {
        res.writeHead(204, { "Cache-Control": "no-store" });
        res.end();
        return true;
      }
      deps.sendJson(res, 200, stateFor(store, user, baysDoc, logDoc));
      return true;
    }

    if (url.pathname === "/api/magazzino/op" && method === "POST") {
      const body = await deps.readBody(req);
      const [baysDoc, logDoc] = await Promise.all([readBays(), readLog()]);
      const result = applyMagazzinoOp({
        inventory: Array.isArray(store.inventory) ? store.inventory : [],
        bays: baysDoc.bays,
        codeNext: baysDoc.codeNext,
        body: isPlainObject(body) ? body : {},
        user,
        makePiece: deps.makePiece,
        newId: deps.newId,
        productKeyOf: deps.productKeyOf,
      });
      if (result.error) {
        const { error, ...extra } = result;
        deps.sendJson(res, 400, { error, ...extra });
        return true;
      }
      if (result.inventory) {
        store.inventory = result.inventory;
        await deps.saveInventory(store, { changed: result.changed, removed: result.removed });
      }
      let nextBays = baysDoc;
      if (result.bays || result.codeNext !== undefined) {
        nextBays = { version: baysDoc.version + 1, bays: result.bays || baysDoc.bays, codeNext: result.codeNext ?? baysDoc.codeNext };
        await deps.writeDoc(MAGAZZINO_BAYS_KEY, nextBays);
      }
      let nextLog = logDoc;
      if (result.log.length) {
        nextLog = { version: logDoc.version + 1, entries: [...logDoc.entries, ...result.log].slice(-MAX_LOG) };
        await deps.writeDoc(MAGAZZINO_LOG_KEY, nextLog);
      }
      deps.sendJson(res, 200, {
        ...stateFor(store, user, nextBays, nextLog),
        message: result.message || "",
        createdIds: result.createdIds || [],
        codes: result.codes || null,
      });
      return true;
    }

    deps.sendJson(res, 404, { error: "not_found" });
    return true;
  };
}
