import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import {
  applyMagazzinoOp,
  buildMagazzinoState,
  canonicalProducts,
  createMagazzinoApi,
  createMagazzinoRecorder,
  describeInventoryChanges,
  isMagazzinoPiece,
  isMaterialLot,
  magazzinoPieceType,
  normalizeBayId,
  normalizeMagazzinoBays,
  normalizeResidueCode,
  RESIDUE_CODE_FIRST,
  snapshotInventory,
} from "../lib/magazzino.js";
import { isForSamples, magazzinoTabOf, modelRoute, wallBays, nextFreeLetter, bayGroupOf, wallLayout, LABEL_FORMATS, perSheet, buildLabelsPdf, normalizeResidueCode as viewCode, codeRange, RESIDUE_LABEL_FORMATS, routeFromScan } from "../lib/magazzino-view.js";

let seq = 0;
const makePiece = (base) => ({ id: `n${++seq}`, sqm: base.width * base.length, ...base });
const roll = (id, extra = {}) => ({ id, product: "Tasso 40 mm", width: 2, length: 25, pieceType: "intero", pieceState: "disponibile", units: 1, location: "", code: "", ...extra });
const BAYS = [{ id: "A1-1", name: "Scaffale A", note: "" }, { id: "A1-2", name: "Scaffale A", note: "" }, { id: "TERRA", name: "A terra", note: "" }];
const user = { id: "u1", name: "Mario", role: "warehouse" };

test("nomi campata: maiuscolo, niente caratteri strani", () => {
  assert.equal(normalizeBayId(" a1-1 "), "A1-1");
  assert.equal(normalizeBayId("terra"), "TERRA");
  assert.equal(normalizeBayId("a terra"), "A-TERRA");
  assert.equal(normalizeBayId("../x"), "");
  assert.equal(normalizeBayId(""), "");
  const doc = normalizeMagazzinoBays({ version: 3, bays: [{ id: "A10-1" }, { id: "a2-1" }, { id: "A2-1" }, { id: "" }] });
  assert.deepEqual(doc.bays.map((bay) => bay.id), ["A2-1", "A10-1"]);
  assert.equal(doc.version, 3);
});

test("stesso modello scritto in modi diversi → una riga sola, spessori diversi separati", () => {
  const map = canonicalProducts(["Palma", "Palma 40 mm", "Palma 40mm", "Palma 40 mm", "Ginepro 35 mm", "Ginepro 45 mm", "Ginepro", "Cedro"]);
  assert.equal(map.get("Palma").key, map.get("Palma 40 mm").key);
  assert.equal(map.get("Palma 40mm").key, map.get("Palma 40 mm").key);
  assert.equal(map.get("Palma").label, "Palma 40 mm");
  assert.notEqual(map.get("Ginepro 35 mm").key, map.get("Ginepro 45 mm").key);
  assert.notEqual(map.get("Ginepro").key, map.get("Ginepro 35 mm").key);
  assert.equal(map.get("Cedro").label, "Cedro");
});

test("la pagina mostra solo rotoli e residui ancora in magazzino", () => {
  assert.equal(isMagazzinoPiece(roll("a")), true);
  assert.equal(isMagazzinoPiece(roll("b", { pieceState: "evaso" })), false);
  assert.equal(isMagazzinoPiece(roll("c", { units: 10 })), false);
  assert.equal(isMagazzinoPiece({ id: "d", product: "Colla", units: 1 }), false);
  const state = buildMagazzinoState({
    inventory: [roll("a", { location: "A1-1" }), roll("b", { pieceState: "evaso" }), roll("c", { product: "Tasso 40mm", pieceType: "residuo", length: 7.5 })],
    baysDoc: { version: 1, bays: BAYS },
    logDoc: { version: 1, entries: [{ id: "e1", text: "x" }] },
    revision: "r1",
  });
  assert.deepEqual(state.pieces.map((piece) => piece.id), ["a", "c"]);
  assert.equal(state.pieces[0].pk, state.pieces[1].pk);
  assert.equal(state.pieces[0].loc, "A1-1");
  assert.equal(state.bays.length, 3);
  assert.equal(state.log.length, 1);
});

test("campate: creazione in blocco, doppioni saltati, tolta solo se vuota", () => {
  const added = applyMagazzinoOp({ inventory: [], bays: BAYS, body: { op: "bays-add", bays: [{ id: "a1-1" }, { id: "B1-1", name: "Scaffale B" }, { id: "B1-2" }] }, user });
  assert.equal(added.error, undefined);
  assert.deepEqual(added.bays.map((bay) => bay.id), ["A1-1", "A1-2", "B1-1", "B1-2", "TERRA"]);
  assert.match(added.log[0].text, /Create 2 campate/);
  assert.equal(applyMagazzinoOp({ inventory: [], bays: BAYS, body: { op: "bays-add", bays: [{ id: "A1-1" }] }, user }).error, "bays_exist");
  assert.equal(applyMagazzinoOp({ inventory: [], bays: BAYS, body: { op: "bays-add", bays: [{ id: "??" }] }, user }).error, "invalid_bay_id");

  const busy = applyMagazzinoOp({ inventory: [roll("a", { location: "A1-1" })], bays: BAYS, body: { op: "bay-remove", id: "A1-1" }, user });
  assert.equal(busy.error, "bay_not_empty");
  assert.equal(busy.count, 1);
  const gone = applyMagazzinoOp({ inventory: [roll("a", { location: "A1-1", pieceState: "evaso" })], bays: BAYS, body: { op: "bay-remove", id: "a1-1" }, user });
  assert.deepEqual(gone.bays.map((bay) => bay.id), ["A1-2", "TERRA"]);

  const renamed = applyMagazzinoOp({ inventory: [], bays: BAYS, body: { op: "bay-update", id: "TERRA", name: "Pavimento", note: "vicino al portone" }, user });
  assert.equal(renamed.bays.find((bay) => bay.id === "TERRA").note, "vicino al portone");
});

test("carico container: una bobina per pezzo, già nella campata giusta", () => {
  const before = [roll("old")];
  const result = applyMagazzinoOp({
    inventory: before,
    bays: BAYS,
    body: { op: "load", ref: "Container 12", rows: [
      { product: "Tasso 40 mm", width: "2", length: "25", count: 3, location: "a1-1" },
      { product: "Cedro", width: 4, length: "25,5", count: "2", location: "" },
    ] },
    user,
    makePiece,
  });
  assert.equal(result.error, undefined);
  assert.equal(result.inventory.length, 6);
  assert.equal(before.length, 1, "l'inventario di partenza non va toccato");
  assert.equal(result.changed.length, 5);
  assert.deepEqual(result.changed.map((piece) => piece.location), ["A1-1", "A1-1", "A1-1", "", ""]);
  assert.equal(result.changed[3].length, 25.5);
  assert.equal(result.changed[0].pieceType, "intero");
  assert.equal(result.changed[0].note, "Carico Container 12");
  assert.equal(result.log.length, 2);
  assert.match(result.log[0].text, /3 bobine Tasso 40 mm 2 × 25 m → A1-1/);
  assert.match(result.log[1].text, /senza campata/);

  const bad = (rows) => applyMagazzinoOp({ inventory: [], bays: BAYS, body: { op: "load", rows }, user, makePiece }).error;
  assert.equal(bad([{ product: "Tasso", width: 2, length: 25, count: 1, location: "Z9" }]), "unknown_bay");
  assert.equal(bad([{ product: "", width: 2, length: 25, count: 1 }]), "invalid_product");
  assert.equal(bad([{ product: "Tasso", width: 0, length: 25, count: 1 }]), "invalid_dimensions");
  assert.equal(bad([{ product: "Tasso", width: 2, length: 25, count: 1.5 }]), "invalid_count");
  assert.equal(bad([{ product: "Tasso", width: 2, length: 25, count: 500 }, { product: "Tasso", width: 2, length: 25, count: 501 }]), "invalid_count");
  assert.equal(bad([{ product: "Tasso", width: 2, length: 25, count: 500 }, { product: "Tasso", width: 2, length: 25, count: 500 }, { product: "Tasso", width: 2, length: 25, count: 1 }]), "too_many_rolls");
});

test("sposta: solo i pezzi che cambiano posto, registro leggibile", () => {
  const inventory = [roll("a"), roll("b"), roll("c", { location: "A1-2" }), roll("r", { pieceType: "residuo", length: 7 })];
  const result = applyMagazzinoOp({ inventory, bays: BAYS, body: { op: "move", ids: ["a", "b", "c", "r"], location: "A1-2" }, user });
  assert.deepEqual(result.changed.map((piece) => piece.id), ["a", "b", "r"]);
  assert.equal(result.inventory[0].location, "A1-2");
  assert.equal(inventory[0].location, "", "l'inventario di partenza non va toccato");
  assert.deepEqual(result.log.map((entry) => entry.text), [
    "Spostate 2 bobine Tasso 40 mm 2 × 25 m da senza campata a A1-2",
    "Spostato 1 residuo Tasso 40 mm 2 × 7 m da senza campata a A1-2",
  ]);
  assert.deepEqual(result.log[0].keys, ["tasso 40 mm|2|25"], "lo storico del gruppo ritrova lo spostamento");
  assert.deepEqual(result.log[0].locs, ["A1-2"]);
  const same = applyMagazzinoOp({ inventory, bays: BAYS, body: { op: "move", ids: ["c"], location: "A1-2" }, user });
  assert.equal(same.inventory, undefined);
  assert.equal(same.changed.length, 0);
  assert.equal(applyMagazzinoOp({ inventory, bays: BAYS, body: { op: "move", ids: ["zzz"], location: "A1-2" }, user }).error, "piece_not_found");
  assert.equal(applyMagazzinoOp({ inventory, bays: BAYS, body: { op: "move", ids: ["a"], location: "Q1" }, user }).error, "unknown_bay");
  const out = applyMagazzinoOp({ inventory, bays: BAYS, body: { op: "move", ids: ["c"], location: "" }, user });
  assert.equal(out.inventory[2].location, "");
});

test("misura corretta e scarto: solo pezzi disponibili, scarto solo per i residui", () => {
  const inventory = [roll("a"), roll("r", { pieceType: "residuo", length: 7, location: "A1-1" }), roll("i", { pieceType: "residuo", pieceState: "impegnato" })];
  const fixed = applyMagazzinoOp({ inventory, bays: BAYS, body: { op: "fix", id: "r", length: "6,8" }, user });
  assert.equal(fixed.inventory[1].length, 6.8);
  assert.equal(fixed.inventory[1].sqm, 13.6);
  assert.equal(applyMagazzinoOp({ inventory, bays: BAYS, body: { op: "fix", id: "r", length: 7 }, user }).error, "same_measure");
  assert.equal(applyMagazzinoOp({ inventory, bays: BAYS, body: { op: "fix", id: "i", length: 3 }, user }).error, "piece_committed");

  const scrapped = applyMagazzinoOp({ inventory, bays: BAYS, body: { op: "scrap", id: "r", reason: "Rovinato" }, user });
  assert.deepEqual(scrapped.removed, ["r"]);
  assert.equal(scrapped.inventory.length, 2);
  assert.match(scrapped.log[0].text, /^Tolto residuo Tasso 40 mm 2 × 7 m: rovinato · era in A1-1$/);
  assert.equal(scrapped.message, "Residuo tolto dal magazzino.");
  const samples = applyMagazzinoOp({ inventory, bays: BAYS, body: { op: "scrap", id: "r", reason: "Usato per campioni" }, user });
  assert.equal(samples.log[0].kind, "campioni");
  assert.equal(samples.log[0].text, "Usato per campioni: residuo Tasso 40 mm 2 × 7 m · era in A1-1");
  assert.equal(samples.message, "Residuo usato per campioni.");
  assert.equal(applyMagazzinoOp({ inventory, bays: BAYS, body: { op: "scrap", id: "a" }, user }).error, "not_a_residue");
  assert.equal(applyMagazzinoOp({ inventory, bays: BAYS, body: { op: "scrap", id: "i" }, user }).error, "piece_committed");
  assert.equal(applyMagazzinoOp({ inventory, bays: BAYS, body: { op: "boh" }, user }).error, "invalid_op");
});

function fakeRes() {
  return { status: 0, body: null, writeHead(status) { this.status = status; }, end() {} };
}

function makeApi() {
  const docs = new Map();
  const saved = [];
  const api = createMagazzinoApi({
    readDoc: async (key, fallback) => (docs.has(key) ? structuredClone(docs.get(key)) : fallback),
    writeDoc: async (key, value) => { docs.set(key, structuredClone(value)); },
    saveInventory: async (store, delta) => { store._rev = (store._rev || 0) + 1; saved.push(delta); },
    storeRevision: (store) => String(store._rev || 0),
    makePiece,
    newId: () => `e${++seq}`,
    readBody: async (req) => req.body,
    sendJson: (res, status, body) => { res.status = status; res.body = body; },
  });
  return { api, docs, saved };
}

test("API: accesso solo ufficio e magazzino", async () => {
  const { api } = makeApi();
  const url = new URL("http://x/api/magazzino/state");
  const anon = fakeRes();
  await api({ method: "GET" }, anon, url, { store: {}, user: null });
  assert.equal(anon.status, 401);
  const crew = fakeRes();
  await api({ method: "GET" }, crew, url, { store: {}, user: { id: "c", role: "crew" } });
  assert.equal(crew.status, 403);
});

test("API: campate, carico e lettura con revisione", async () => {
  const { api, docs, saved } = makeApi();
  const store = { inventory: [roll("old")] };
  const opUrl = new URL("http://x/api/magazzino/op");

  const bays = fakeRes();
  await api({ method: "POST", body: { op: "bays-add", bays: [{ id: "A1-1" }] } }, bays, opUrl, { store, user });
  assert.equal(bays.status, 200);
  assert.equal(docs.get("magazzino_campate").bays[0].id, "A1-1");
  assert.equal(saved.length, 0, "le campate non riscrivono l'inventario");

  const load = fakeRes();
  await api({ method: "POST", body: { op: "load", rows: [{ product: "Cedro", width: 2, length: 25, count: 2, location: "A1-1" }] } }, load, opUrl, { store, user });
  assert.equal(load.status, 200);
  assert.equal(store.inventory.length, 3);
  assert.equal(saved[0].changed.length, 2);
  assert.equal(load.body.createdIds.length, 2);
  assert.equal(load.body.message, "Caricate 2 bobine.");
  assert.equal(docs.get("magazzino_registro").entries.length, 2);

  const read = fakeRes();
  await api({ method: "GET" }, read, new URL("http://x/api/magazzino/state"), { store, user });
  assert.equal(read.status, 200);
  assert.equal(read.body.revision, load.body.revision);
  assert.equal(read.body.me.name, "Mario");
  const same = fakeRes();
  await api({ method: "GET" }, same, new URL(`http://x/api/magazzino/state?since=${encodeURIComponent(read.body.revision)}`), { store, user });
  assert.equal(same.status, 204);

  const bad = fakeRes();
  await api({ method: "POST", body: { op: "move", ids: ["nope"], location: "A1-1" } }, bad, opUrl, { store, user });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error, "piece_not_found");
});

// Il codice dell'etichetta segue il materiale nei tagli veri di Spedizioni
// (applyInventoryCommitment / releaseInventoryCommitmentsForOrder in server.js).
const serverSource = readFileSync(new URL("../server.js", import.meta.url), "utf8");
function serverSlice(from, to) {
  const start = serverSource.indexOf(from);
  const end = serverSource.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `slice ${from}`);
  return serverSource.slice(start, end);
}
function commitmentContext() {
  let n = 0;
  const toNumber = (value) => Number(String(value ?? 0).replace(",", ".")) || 0;
  const context = {
    toNumber,
    randomUUID: () => `id${++n}`,
    normalizeInventoryPieceType: (value) => (["intero", "residuo", "taglio"].includes(value) ? value : "intero"),
    normalizeInventoryPieceState: (value, fallback) => (["disponibile", "impegnato", "evaso"].includes(value) ? value : (fallback || "disponibile")),
    inferInventoryPieceDimensions: (item) => ({ width: toNumber(item.width), length: toNumber(item.length), sqm: toNumber(item.width) * toNumber(item.length) }),
    normalizeInventoryAllocationRecord: (item) => ({ ...item, status: item.status || "impegnato" }),
    normalizeOperations: (order) => order.operations,
    orderNumberForInventory: (order) => order.orderNumber,
    buildInventoryPieceLabel: () => "pezzo",
    buildInventorySuggestionsForOrder: () => ({ suggestions: [] }),
  };
  const code = serverSlice("function normalizeInventoryLocation", "function backfillInventoryIds")
    + serverSlice("function applyInventoryCommitment", "// Stessa condizione di \"gestito operativamente\"")
    + ";({ normalizeInventoryPieceRecord, applyInventoryCommitment, releaseInventoryCommitmentsForOrder })";
  return vm.runInNewContext(code, context);
}

test("pezzo: campata e codice sopravvivono alla normalizzazione, valori strani scartati", () => {
  const { normalizeInventoryPieceRecord } = commitmentContext();
  const kept = normalizeInventoryPieceRecord({ id: "a", product: "Tasso", width: 2, length: 25, location: "a1-1", code: "r10001" });
  assert.equal(kept.location, "A1-1");
  assert.equal(kept.code, "R10001");
  const dropped = normalizeInventoryPieceRecord({ id: "b", product: "Tasso", width: 2, length: 25, location: "<script>", code: "12" });
  assert.equal(dropped.location, "");
  assert.equal(dropped.code, "");
});

test("taglio in Spedizioni: il codice passa al residuo, e torna indietro se l'impegno si libera", () => {
  const { applyInventoryCommitment, releaseInventoryCommitmentsForOrder } = commitmentContext();
  const store = {
    inventory: [{ id: "src", product: "Tasso", width: 2, length: 10, pieceType: "residuo", pieceState: "disponibile", units: 1, location: "A1-1", code: "R10001" }],
    orders: [{ id: "o1", orderNumber: "2788", operations: { warehouse: {} } }],
  };
  const done = applyInventoryCommitment(store, store.orders[0], [{ sourcePieceId: "src", product: "Tasso", width: 2, length: 4, action: "cut" }]);
  assert.equal(done.ok, true);
  const cut = store.inventory.find((piece) => piece.id === "src");
  const residue = store.inventory.find((piece) => piece.residueFromPieceId === "src");
  assert.equal(cut.code, "", "il taglio che esce non ha più l'etichetta");
  assert.equal(cut.pieceState, "impegnato");
  assert.equal(residue.code, "R10001", "l'etichetta resta sul materiale a scaffale");
  assert.equal(residue.location, "A1-1");
  assert.equal(residue.length, 6);

  residue.location = "B2-1"; // spostato prima che l'ordine venga annullato
  const released = releaseInventoryCommitmentsForOrder(store, store.orders[0]);
  assert.equal(released.ok, true);
  const back = store.inventory.find((piece) => piece.id === "src");
  assert.equal(store.inventory.length, 1);
  assert.equal(back.length, 10);
  assert.equal(back.code, "R10001");
  assert.equal(back.location, "B2-1");
  assert.equal(back.pieceState, "disponibile");
});

test("taglio da una bobina intera senza etichetta: il residuo nasce senza codice", () => {
  const { applyInventoryCommitment } = commitmentContext();
  const store = {
    inventory: [{ id: "whole", product: "Cedro", width: 2, length: 25, pieceType: "intero", pieceState: "disponibile", units: 1, location: "A1-2", code: "" }],
    orders: [{ id: "o2", orderNumber: "2791", operations: { warehouse: {} } }],
  };
  applyInventoryCommitment(store, store.orders[0], [
    { sourcePieceId: "whole", product: "Cedro", width: 2, length: 8, action: "cut" },
    { sourcePieceId: "whole", product: "Cedro", width: 2, length: 5, action: "cut" },
  ]);
  const residue = store.inventory.find((piece) => piece.residueFromPieceId === "whole");
  assert.equal(residue.code, "");
  assert.equal(residue.location, "A1-2");
  assert.equal(residue.length, 12);
  assert.ok(store.inventory.every((piece) => piece.code === ""));
});

test("bobina intera o residuo: stessa regola del gestionale", () => {
  assert.equal(magazzinoPieceType(roll("a")), "intero");
  assert.equal(magazzinoPieceType(roll("b", { length: 40 })), "intero");
  // pezzo vecchio segnato «intero» ma corto: è un residuo (o un taglio se impegnato)
  assert.equal(magazzinoPieceType(roll("c", { length: 12 })), "residuo");
  assert.equal(magazzinoPieceType(roll("d", { length: 12, pieceState: "impegnato" })), "taglio");
  assert.equal(magazzinoPieceType(roll("e", { length: 25, pieceType: "residuo" })), "residuo");
  const state = buildMagazzinoState({ inventory: [roll("c", { length: 12 })], baysDoc: { bays: BAYS }, logDoc: {} });
  assert.equal(state.pieces[0].type, "residuo");
  // numero d'ordine senza «#» davanti: la pagina lo aggiunge (prima «##3080»)
  const committed = buildMagazzinoState({ inventory: [roll("d", { length: 12, pieceState: "impegnato", committedOrderNumber: "#3080" })], baysDoc: { bays: BAYS }, logDoc: {} });
  assert.equal(committed.pieces[0].order, "3080");
  // e quindi si può togliere (prima diceva «si tolgono solo i residui»)
  const out = applyMagazzinoOp({ inventory: [roll("c", { length: 12 })], bays: normalizeMagazzinoBays({ bays: BAYS }), body: { op: "scrap", id: "c", reason: "Usato per campioni" }, user, makePiece, newId: () => "x" });
  assert.deepEqual(out.removed, ["c"]);
});

test("schede di Inventario e residui per campioni", () => {
  assert.equal(magazzinoTabOf("home"), "magazzino");
  assert.equal(magazzinoTabOf("c-A1-1"), "magazzino");
  assert.equal(magazzinoTabOf(modelRoute("Cedro 40 mm")), "magazzino");
  assert.equal(modelRoute("Erba & Co"), "m-Erba%20%26%20Co");
  assert.equal(magazzinoTabOf("p-123"), "magazzino");
  assert.equal(magazzinoTabOf("carico"), "carico");
  assert.equal(magazzinoTabOf("campate"), "etichette");
  assert.equal(isForSamples("residuo", 0.3), true);
  assert.equal(isForSamples("residuo", 0.5), false);
  assert.equal(isForSamples("intero", 0.3), false);
});

test("campate di una parete: una lettera per campata, 1 = sotto, 2 = sopra", () => {
  const w = wallBays({ wall: " Parete  lunga ", count: "6", letter: "", floors: "2" }, []);
  assert.equal(w.error, "");
  assert.deepEqual(w.list.map((b) => b.id), ["A1", "A2", "B1", "B2", "C1", "C2", "D1", "D2", "E1", "E2", "F1", "F2"]);
  assert.deepEqual(w.list[0], { id: "A1", name: "Parete lunga · campata 1", note: "sotto", letter: "A", campata: 1, floor: 1 });
  assert.equal(w.list[3].note, "sopra");
  assert.equal(bayGroupOf(w.list[5]), "Parete lunga");
  assert.equal(bayGroupOf({ id: "TERRA", name: "A terra vicino al portone" }), "Zone singole");
  // la parete dopo riparte dalla prima lettera libera
  const ids = w.list.map((b) => b.id);
  assert.equal(nextFreeLetter(ids), "G");
  assert.deepEqual(wallBays({ wall: "Fondo", count: "3", floors: "1" }, ids).list.map((b) => b.id), ["G1", "H1", "I1"]);
  // doppioni: niente creazione a metà
  const dup = wallBays({ wall: "Fondo", count: "2", letter: "F", floors: "2" }, ids);
  assert.deepEqual(dup.dup, ["F1", "F2"]);
  assert.match(dup.error, /la prima libera è la G/);
  // limiti
  assert.match(wallBays({ wall: "X", count: "5", letter: "X" }, []).error, /Z/);
  assert.match(wallBays({ wall: "X", count: "0" }, []).error, /da 1 a 26/);
  assert.equal(wallBays({ wall: "X", count: "" }, []).list.length, 0);
  assert.match(wallBays({ wall: "X", count: "2", letter: "1" }, []).error, /A alla Z/);
});

test("schema della parete: colonne = campate, righe = piani; il resto va tra le zone", () => {
  const w = wallBays({ wall: "Parete lunga", count: "3", floors: "2" }, []).list;
  const lay = wallLayout(w);
  assert.equal(lay.floors, 2);
  assert.deepEqual(lay.cols.map((c) => c.n), [1, 2, 3]);
  assert.equal(lay.cols[1].byFloor.get(2).id, "B2");
  assert.equal(wallLayout([{ id: "TERRA", name: "A terra" }]), null);
  assert.equal(wallLayout([{ id: "A1-1", name: "Scaffale A" }]), null);
  assert.equal(wallLayout([]), null);
});

test("etichette delle campate: i tre formati stanno su un A4 e il QR ha il bordo bianco", () => {
  assert.deepEqual(Object.keys(LABEL_FORMATS), ["big", "mid", "small"]);
  assert.deepEqual(Object.values(LABEL_FORMATS).map(perSheet), [4, 8, 21]);
  for (const F of Object.values(LABEL_FORMATS)) {
    assert.ok(F.x0 + (F.cols - 1) * F.dx + F.w <= 210.01, `${F.label}: troppo larga`);
    assert.ok(F.y0 + (F.rows - 1) * F.dy + F.h <= 297.01, `${F.label}: troppo alta`);
    assert.ok(F.qr < F.w && F.qr < F.h);
  }
  assert.ok(LABEL_FORMATS.big.qr >= 2.5 * LABEL_FORMATS.small.qr, "le grandi devono avere un QR molto più grande");
});

test("etichette delle campate: PDF a fogli pieni, senza quadratini sparsi", () => {
  // jsPDF finto: conta pagine, rettangoli e scritte.
  const calls = { pages: 1, rects: 0, texts: [] };
  class FakePdf {
    addPage() { calls.pages += 1; }
    setFillColor() {} setTextColor() {} setFont() {} setFontSize(n) { this.size = n; }
    getTextWidth(t) { return String(t).length * (this.size || 10) * 0.2; }
    splitTextToSize(t) { return [t]; }
    rect() { calls.rects += 1; }
    text(t) { calls.texts.push(Array.isArray(t) ? t.join(" ") : t); }
    output() { return new ArrayBuffer(8); }
  }
  // QR finto 3×3 con una riga tutta nera: diventa un solo rettangolo.
  const qr = () => ({ getModuleCount: () => 3, isDark: (r, c) => r === 0 || (r === 2 && c === 1) });
  const items = Array.from({ length: 5 }, (_, i) => ({ url: `u${i}`, big: `A${i + 1}`, l1: "Parete · campata 1", l2: i % 2 ? "sopra" : "sotto" }));
  buildLabelsPdf(items, 1, LABEL_FORMATS.big, { jsPDF: FakePdf, qr });
  assert.equal(calls.pages, 2); // 4 per foglio: la quinta va sul secondo
  assert.equal(calls.rects, 5 * 2); // riga nera unita + il quadratino in basso
  assert.ok(calls.texts.includes("A1") && calls.texts.includes("SOTTO") && calls.texts.includes("SOPRA"));
});

// Etichette dei residui (3 dic 2026): fogli di codici nuovi, assegnati alla
// prima scansione; un codice stampato non torna mai uguale su un altro foglio.
test("codici dei residui: si scrivono come si vuole, diventano R + 5 cifre", () => {
  for (const fn of [normalizeResidueCode, viewCode]) {
    assert.equal(fn(" r 10001 "), "R10001");
    assert.equal(fn("10002"), "R10002");
    assert.equal(fn("R123"), "");
    assert.equal(fn("A1"), "");
    assert.equal(fn(""), "");
  }
  assert.deepEqual(codeRange("R10019", 3), ["R10019", "R10020", "R10021"]);
  assert.equal(RESIDUE_CODE_FIRST, 10001);
  assert.deepEqual(RESIDUE_LABEL_FORMATS, ["small", "mid"]);
  assert.equal(normalizeMagazzinoBays({ bays: [] }).codeNext, 10001);
  assert.equal(normalizeMagazzinoBays({ bays: [], codeNext: 10022 }).codeNext, 10022);
  assert.equal(normalizeMagazzinoBays({ bays: [], codeNext: 5 }).codeNext, 10001);
});

test("stampa dei codici: prenota il blocco successivo, mai due volte gli stessi", () => {
  const first = applyMagazzinoOp({ inventory: [], bays: BAYS, codeNext: 10001, body: { op: "codes-reserve", count: 21 }, user });
  assert.deepEqual(first.codes, { from: "R10001", to: "R10021", count: 21 });
  assert.equal(first.codeNext, 10022);
  assert.equal(first.log[0].kind, "etichette");
  assert.equal(first.log[0].text, "Stampate 21 etichette per i residui: R10001–R10021");
  const second = applyMagazzinoOp({ inventory: [], bays: BAYS, codeNext: first.codeNext, body: { op: "codes-reserve", count: 1 }, user });
  assert.deepEqual(second.codes, { from: "R10022", to: "R10022", count: 1 });
  for (const count of [0, 211, 2.5, "x"]) {
    assert.equal(applyMagazzinoOp({ inventory: [], bays: BAYS, codeNext: 10001, body: { op: "codes-reserve", count }, user }).error, "invalid_count");
  }
  assert.equal(applyMagazzinoOp({ inventory: [], bays: BAYS, codeNext: 99990, body: { op: "codes-reserve", count: 21 }, user }).error, "codes_exhausted");
});

test("etichetta su un residuo: attacca, cambia, stacca; mai su due residui né sulle bobine intere", () => {
  const inventory = [
    roll("w", { location: "A1-1" }),
    roll("r1", { pieceType: "residuo", length: 7.5, location: "A1-1" }),
    roll("r2", { pieceType: "residuo", length: 3, location: "TERRA", code: "R10002" }),
    roll("gone", { pieceType: "residuo", length: 4, pieceState: "evaso", code: "R10003" }),
  ];
  const ctx = (body) => applyMagazzinoOp({ inventory, bays: BAYS, codeNext: 10022, body, user });

  const put = ctx({ op: "label", id: "r1", code: "10001" });
  assert.equal(put.changed[0].code, "R10001");
  assert.equal(put.inventory[1].code, "R10001");
  assert.equal(put.log[0].kind, "etichetta");
  assert.equal(put.log[0].text, "Etichetta R10001 attaccata al residuo Tasso 40 mm 2 × 7,5 m · A1-1");
  assert.deepEqual(put.log[0].ids, ["r1"]);
  assert.equal(put.message, "Fatto: il residuo ora è R10001.");

  const used = ctx({ op: "label", id: "r1", code: "R10002" });
  assert.equal(used.error, "code_in_use");
  assert.equal(used.id, "r2");
  // Il codice di un pezzo già uscito si può riusare.
  assert.equal(ctx({ op: "label", id: "r1", code: "R10003" }).changed[0].code, "R10003");

  const changed = ctx({ op: "label", id: "r2", code: "R10010" });
  assert.equal(changed.log[0].text, "Etichetta cambiata R10002 → R10010: residuo Tasso 40 mm 2 × 3 m · TERRA");
  const removed = ctx({ op: "label", id: "r2", code: "" });
  assert.equal(removed.changed[0].code, "");
  assert.equal(removed.log[0].text, "Etichetta R10002 staccata dal residuo Tasso 40 mm 2 × 3 m · TERRA");
  assert.equal(removed.message, "Etichetta staccata.");

  assert.equal(ctx({ op: "label", id: "w", code: "R10001" }).error, "label_not_residue");
  assert.equal(ctx({ op: "label", id: "r1", code: "R10022" }).error, "code_not_printed");
  assert.equal(ctx({ op: "label", id: "r1", code: "R00042" }).error, "code_not_printed");
  assert.equal(ctx({ op: "label", id: "r1", code: "ciao" }).error, "invalid_code");
  assert.equal(ctx({ op: "label", id: "r2", code: "R10002" }).error, "same_code");
  assert.equal(ctx({ op: "label", id: "r1", code: "" }).error, "nothing_changed");
  assert.equal(ctx({ op: "label", id: "nope", code: "R10001" }).error, "piece_not_found");
  assert.equal(inventory[1].code, "", "l'inventario di partenza non cambia");
});

test("API: i codici stampati restano nel documento delle campate, le campate non li azzerano", async () => {
  const { api, docs, saved } = makeApi();
  const store = { inventory: [roll("r1", { pieceType: "residuo", length: 6, location: "" })] };
  const opUrl = new URL("http://x/api/magazzino/op");

  const reserve = fakeRes();
  await api({ method: "POST", body: { op: "codes-reserve", count: 21 } }, reserve, opUrl, { store, user });
  assert.equal(reserve.status, 200);
  assert.deepEqual(reserve.body.codes, { from: "R10001", to: "R10021", count: 21 });
  assert.equal(reserve.body.codeNext, 10022);
  assert.equal(docs.get("magazzino_campate").codeNext, 10022);
  assert.equal(saved.length, 0, "prenotare i codici non riscrive l'inventario");

  const bays = fakeRes();
  await api({ method: "POST", body: { op: "bays-add", bays: [{ id: "B1" }] } }, bays, opUrl, { store, user });
  assert.equal(docs.get("magazzino_campate").codeNext, 10022, "creare campate non fa ripartire i codici");

  const again = fakeRes();
  await api({ method: "POST", body: { op: "codes-reserve", count: 1 } }, again, opUrl, { store, user });
  assert.equal(again.body.codes.from, "R10022");

  const label = fakeRes();
  await api({ method: "POST", body: { op: "label", id: "r1", code: "R10005" } }, label, opUrl, { store, user });
  assert.equal(label.status, 200);
  assert.equal(store.inventory[0].code, "R10005");
  assert.equal(saved.at(-1).changed[0].code, "R10005");
  assert.equal(label.body.pieces[0].code, "R10005");
});

test("etichette dei residui nel PDF: codice grande e QR verso /magazzino#r-<codice>", () => {
  const texts = []; const urls = [];
  class FakePdf {
    constructor() { this.pages = 1; }
    setFillColor() {} setTextColor() {} setFont() {} setFontSize() {}
    getTextWidth(t) { return String(t).length * 2; }
    rect() {} addPage() { this.pages += 1; }
    splitTextToSize(t) { return [String(t)]; }
    text(t) { texts.push([].concat(t).join(" ")); }
    output() { return new ArrayBuffer(8); }
  }
  const qr = (url) => { urls.push(url); return { getModuleCount: () => 21, isDark: (r, c) => (r + c) % 3 === 0 }; };
  const items = codeRange("R10001", 2).map((code) => ({ url: `https://portale.example/magazzino#r-${code}`, big: code, l1: "Residuo", l2: "Attaccala al tubo", foot: "e inquadrala" }));
  buildLabelsPdf(items, 1, LABEL_FORMATS.small, { jsPDF: FakePdf, qr });
  assert.deepEqual(urls, ["https://portale.example/magazzino#r-R10001", "https://portale.example/magazzino#r-R10002"]);
  assert.ok(texts.includes("R10001") && texts.includes("R10002"));
  assert.ok(texts.includes("Attaccala al tubo"));
});

// Accessori nelle campate (3 dic 2026)
const lot = (id, extra = {}) => ({ id, product: "Colla bicomponente", width: 0, length: 0, pieceType: "intero", pieceState: "disponibile", units: 12, location: "", code: "", createdAt: "2026-11-01T10:00:00Z", ...extra });

test("accessori: sono lotti a quantità, nello stato con unità e campata", () => {
  assert.equal(isMaterialLot(lot("g")), true);
  assert.equal(isMaterialLot(lot("g", { pieceState: "evaso" })), false);
  assert.equal(isMaterialLot(roll("a")), false, "un rotolo con misura non è un lotto");
  assert.equal(isMaterialLot(roll("a", { units: 5 })), true, "più rotoli nello stesso record si contano a unità");
  assert.equal(isMaterialLot({ id: "x", product: "  " }), false);
  const state = buildMagazzinoState({
    inventory: [roll("a", { location: "A1-1" }), lot("g", { location: "A1-2" }), lot("h", { pieceState: "impegnato", units: 2, committedOrderNumber: "#1042" }), lot("z", { pieceState: "evaso" })],
    baysDoc: { version: 1, bays: BAYS }, logDoc: { version: 1, entries: [] }, revision: "r1",
  });
  assert.deepEqual(state.pieces.map((piece) => piece.id), ["a"]);
  assert.deepEqual(state.lots.map((x) => [x.id, x.u, x.loc, x.state, x.order]), [["g", 12, "A1-2", "disponibile", ""], ["h", 2, "", "impegnato", "1042"]]);
  assert.equal(state.lots[0].pk, state.lots[1].pk);
  assert.equal(state.lots[0].product, "Colla bicomponente");
  const busy = applyMagazzinoOp({ inventory: [lot("g", { location: "A1-2" })], bays: BAYS, body: { op: "bay-remove", id: "A1-2" }, user });
  assert.equal(busy.error, "bay_not_empty", "una campata con accessori non si toglie");
});

test("accessori: si spostano a unità, il lotto si divide se ne sposti una parte", () => {
  const inventory = [lot("g", { units: 12 }), lot("h", { units: 5, createdAt: "2026-11-05T10:00:00Z" }), roll("a")];
  const ctx = (body) => ({ inventory, bays: BAYS, body: { op: "move-units", ...body }, user, makePiece, newId: () => `e${++seq}` });

  const all = applyMagazzinoOp(ctx({ ids: ["g"], count: 12, location: "A1-1", unit: "secchi" }));
  assert.equal(all.error, undefined);
  assert.equal(all.inventory.length, 3, "tutto il lotto: nessun lotto nuovo");
  assert.equal(all.inventory.find((x) => x.id === "g").location, "A1-1");
  assert.equal(inventory[0].location, "", "l'inventario di partenza non va toccato");
  assert.equal(all.message, "12 secchi in A1-1.");
  assert.equal(all.log[0].text, "Colla bicomponente: 12 secchi da senza campata a A1-1");
  assert.deepEqual(all.log[0].locs, ["A1-1"]);

  const part = applyMagazzinoOp(ctx({ ids: ["g", "h"], count: 15, location: "A1-2", unit: "secchi" }));
  assert.equal(part.error, undefined);
  assert.equal(part.inventory.length, 4, "il secondo lotto si divide");
  const g = part.inventory.find((x) => x.id === "g"); const h = part.inventory.find((x) => x.id === "h");
  const split = part.inventory.find((x) => !["g", "h", "a"].includes(x.id));
  assert.equal(g.location, "A1-2"); assert.equal(g.units, 12);
  assert.equal(h.location, ""); assert.equal(h.units, 2, "nel posto di prima restano 2");
  assert.equal(split.location, "A1-2"); assert.equal(split.units, 3);
  assert.equal(split.product, "Colla bicomponente"); assert.equal(split.createdAt, "2026-11-05T10:00:00Z");
  assert.deepEqual(part.changed.map((x) => x.id).sort(), ["g", "h", split.id].sort());
  assert.equal(part.log.length, 1);
  assert.equal(part.log[0].text, "Colla bicomponente: 15 secchi da senza campata a A1-2");
  assert.ok(part.log[0].ids.includes(split.id));

  assert.equal(applyMagazzinoOp(ctx({ ids: ["g", "h"], count: 18, location: "A1-2" })).error, "not_enough_units");
  assert.equal(applyMagazzinoOp(ctx({ ids: ["g", "h"], count: 18, location: "A1-2" })).available, 17);
  assert.equal(applyMagazzinoOp(ctx({ ids: ["g"], count: 0, location: "A1-2" })).error, "invalid_count");
  assert.equal(applyMagazzinoOp(ctx({ ids: ["g"], count: 1.5, location: "A1-2" })).error, "invalid_count");
  assert.equal(applyMagazzinoOp(ctx({ ids: ["a"], count: 1, location: "A1-2" })).error, "piece_not_found", "i rotoli si spostano con «move»");
  assert.equal(applyMagazzinoOp(ctx({ ids: ["g"], count: 1, location: "Q9" })).error, "unknown_bay");
  const mixed = [...inventory, lot("p", { product: "Picchetti a U", units: 100 })];
  assert.equal(applyMagazzinoOp({ ...ctx({ ids: ["g", "p"], count: 2, location: "A1-1" }), inventory: mixed }).error, "mixed_products");
  const committed = [lot("k", { pieceState: "impegnato" })];
  assert.equal(applyMagazzinoOp({ ...ctx({ ids: ["k"], count: 1, location: "A1-1" }), inventory: committed }).error, "piece_committed");
  const there = applyMagazzinoOp({ ...ctx({ ids: ["g"], count: 2, location: "A1-1" }), inventory: [lot("g", { location: "A1-1" })] });
  assert.equal(there.inventory, undefined);
  assert.equal(there.message, "Era già lì.");
});

test("API: lo spostamento degli accessori salva il lotto nuovo e lo stato li mostra", async () => {
  const { api, docs, saved } = makeApi();
  docs.set("magazzino_campate", { version: 1, bays: BAYS });
  const store = { inventory: [lot("g", { units: 10 })] };
  const res = fakeRes();
  await api({ method: "POST", body: { op: "move-units", ids: ["g"], count: 4, location: "A1-1", unit: "secchi" } }, res, new URL("http://x/api/magazzino/op"), { store, user });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(store.inventory.length, 2);
  assert.deepEqual(res.body.lots.map((x) => [x.u, x.loc]).sort(), [[4, "A1-1"], [6, ""]]);
  assert.equal(saved.at(-1).changed.length, 2);
  assert.equal(res.body.message, "4 secchi in A1-1.");
});

// Fase 3: conta per campata e taglio fuori ordine (3 dic 2026)
test("campate: la data dell'ultima conta resta nel documento", () => {
  const doc = normalizeMagazzinoBays({ version: 1, bays: [{ id: "A1", countedAt: "2026-12-03T10:00:00.000Z", countedBy: "Mario" }, { id: "A2", countedAt: "ieri" }] });
  assert.equal(doc.bays[0].countedAt, "2026-12-03T10:00:00.000Z");
  assert.equal(doc.bays[0].countedBy, "Mario");
  assert.equal(doc.bays[1].countedAt, undefined, "una data non valida si scarta");
});

test("conta: tutto giusto segna solo la data; quello che manca resta senza campata o esce", () => {
  const now = "2026-12-03T18:00:00.000Z";
  const inventory = [
    roll("a", { location: "A1-1" }), roll("b", { location: "A1-1" }), roll("c", { location: "A1-1" }),
    roll("r", { location: "A1-1", pieceType: "residuo", length: 7.5, code: "R10001" }),
    roll("t", { location: "A1-1", pieceState: "impegnato", length: 6 }),
    roll("x", { location: "A1-2" }),
  ];
  const ctx = (body) => ({ inventory, bays: BAYS, body: { op: "count", bay: "A1-1", ...body }, user, now, makePiece, newId: () => `e${++seq}` });

  const ok = applyMagazzinoOp(ctx({ rolls: [{ ids: ["a", "b", "c"], found: 3 }], pieces: [{ id: "r", found: true }] }));
  assert.equal(ok.error, undefined);
  assert.equal(ok.inventory, undefined, "niente da cambiare nell'inventario");
  assert.equal(ok.bays.find((bay) => bay.id === "A1-1").countedAt, now);
  assert.equal(ok.bays.find((bay) => bay.id === "A1-1").countedBy, "Mario");
  assert.equal(ok.bays.find((bay) => bay.id === "A1-2").countedAt, undefined);
  assert.equal(ok.log[0].text, "Conta di A1-1: tutto giusto");
  assert.equal(ok.message, "Conta salvata: tutto giusto.");

  const loose = applyMagazzinoOp(ctx({ rolls: [{ ids: ["a", "b", "c", "x", "t"], found: 1 }], pieces: [{ id: "r", found: false }] }));
  assert.equal(loose.inventory.length, inventory.length);
  assert.deepEqual(loose.inventory.filter((p) => p.location === "" ).map((p) => p.id).sort(), ["b", "c", "r"]);
  assert.equal(loose.inventory.find((p) => p.id === "x").location, "A1-2", "un pezzo di un'altra campata non si tocca");
  assert.equal(loose.inventory.find((p) => p.id === "t").location, "A1-1", "gli impegnati non si contano");
  assert.deepEqual(loose.log.map((e) => e.text), [
    "Conta di A1-1: Tasso 40 mm 2 × 25 m: contata 1 invece di 3 → 2 bobine senza campata",
    "Conta di A1-1: residuo Tasso 40 mm 2 × 7,5 m (R10001) non trovato → senza campata",
  ]);
  assert.equal(loose.message, "Conta salvata: 2 differenze sistemate.");

  const gone = applyMagazzinoOp(ctx({ missing: "togli", rolls: [{ ids: ["a", "b", "c"], found: 2 }], pieces: [{ id: "r", found: false }] }));
  assert.deepEqual(gone.removed.sort(), ["c", "r"]);
  assert.equal(gone.inventory.length, inventory.length - 2);
  assert.equal(gone.log[0].text, "Conta di A1-1: Tasso 40 mm 2 × 25 m: contate 2 invece di 3 → 1 bobina tolta dall'inventario");
  assert.equal(gone.log[1].text, "Conta di A1-1: residuo Tasso 40 mm 2 × 7,5 m (R10001) non trovato → tolto dall'inventario");

  assert.equal(applyMagazzinoOp(ctx({ rolls: [{ ids: ["a"], found: -1 }] })).error, "invalid_count");
  assert.equal(applyMagazzinoOp(ctx({ rolls: [{ ids: ["a"], found: "tre" }] })).error, "invalid_count");
  assert.equal(applyMagazzinoOp({ ...ctx({}), body: { op: "count", bay: "Q9" } }).error, "unknown_bay");
  const empty = applyMagazzinoOp({ ...ctx({}), body: { op: "count", bay: "TERRA" } });
  assert.equal(empty.log[0].text, "Conta di TERRA: tutto giusto (vuota)");
});

test("conta: il residuo c'è ma con un'altra misura, si corregge insieme alla conta", () => {
  const inventory = [roll("r", { location: "A1-1", pieceType: "residuo", length: 8.5, code: "R10001" }), roll("s", { location: "A1-1", pieceType: "residuo", length: 6 })];
  const ctx = (pieces) => ({ inventory, bays: BAYS, body: { op: "count", bay: "A1-1", pieces }, user, makePiece, newId: () => `e${++seq}` });
  const fixed = applyMagazzinoOp(ctx([{ id: "r", found: true, width: 2, length: 6 }, { id: "s", found: true }]));
  assert.equal(fixed.error, undefined);
  const r = fixed.inventory.find((p) => p.id === "r");
  assert.equal(r.length, 6); assert.equal(r.sqm, 12); assert.equal(r.code, "R10001", "l'etichetta resta"); assert.equal(r.location, "A1-1");
  assert.deepEqual(fixed.changed.map((p) => p.id), ["r"]);
  assert.equal(fixed.log[0].text, "Conta di A1-1: residuo Tasso 40 mm (R10001): misura 2 × 8,5 m → 2 × 6 m");
  const same = applyMagazzinoOp(ctx([{ id: "r", found: true, width: 2, length: 8.5 }]));
  assert.equal(same.inventory, undefined, "stessa misura: niente da cambiare");
  assert.equal(applyMagazzinoOp(ctx([{ id: "r", found: true, width: 2, length: 0 }])).error, "invalid_dimensions");
  const gone = applyMagazzinoOp(ctx([{ id: "r", found: false, width: 2, length: 6 }]));
  assert.equal(gone.inventory.find((p) => p.id === "r").length, 8.5, "se manca, la misura non si tocca");
});

test("conta: quelle in più si prendono dai pezzi uguali senza campata", () => {
  const inventory = [roll("a", { location: "A1-1" }), roll("l1"), roll("l2", { length: 20 }), roll("l3")];
  const result = applyMagazzinoOp({ inventory, bays: BAYS, body: { op: "count", bay: "A1-1", rolls: [{ ids: ["a"], found: 4 }] }, user, makePiece });
  assert.deepEqual(result.changed.map((p) => p.id).sort(), ["l1", "l3"], "solo quelli della stessa misura");
  assert.equal(result.inventory.find((p) => p.id === "l2").location, "");
  assert.equal(result.log[0].text, "Conta di A1-1: Tasso 40 mm 2 × 25 m: contate 4 invece di 1 → 2 bobine da senza campata a A1-1; 1 bobina in più non è in inventario");
});

test("conta: accessori in unità, di meno (senza campata o fuori) e di più", () => {
  const inventory = [lot("g", { location: "A1-1", units: 12 }), lot("h", { units: 5 })];
  const ctx = (body) => ({ inventory, bays: BAYS, body: { op: "count", bay: "A1-1", ...body }, user, makePiece, newId: () => `e${++seq}` });
  const unit = { one: "secchio", many: "secchi" };

  const less = applyMagazzinoOp(ctx({ acc: [{ ids: ["g"], found: 10, unit }] }));
  assert.equal(less.inventory.find((p) => p.id === "g").units, 10);
  const split = less.inventory.find((p) => !["g", "h"].includes(p.id));
  assert.equal(split.units, 2); assert.equal(split.location, "");
  assert.equal(less.log[0].text, "Conta di A1-1: Colla bicomponente: contati 10 secchi invece di 12 → 2 secchi senza campata");

  const out = applyMagazzinoOp(ctx({ missing: "togli", acc: [{ ids: ["g"], found: 9, unit }] }));
  assert.equal(out.inventory.length, 2);
  assert.equal(out.inventory.find((p) => p.id === "g").units, 9);
  const none = applyMagazzinoOp(ctx({ missing: "togli", acc: [{ ids: ["g"], found: 0, unit }] }));
  assert.deepEqual(none.removed, ["g"]);

  const more = applyMagazzinoOp(ctx({ acc: [{ ids: ["g"], found: 15, unit }] }));
  const moved = more.inventory.filter((p) => p.location === "A1-1").reduce((sum, p) => sum + p.units, 0);
  assert.equal(moved, 15);
  assert.equal(more.inventory.find((p) => p.id === "h").units, 2, "dal lotto senza campata ne restano 2");
  assert.equal(more.log[0].text, "Conta di A1-1: Colla bicomponente: contati 15 secchi invece di 12 → 3 secchi da senza campata a A1-1");
});

// Trovato in più nella conta (4 dic 2026): prima dai senza campata, poi (con «add») pezzi nuovi.
test("conta: quelle in più che non ci sono nemmeno senza campata entrano in inventario solo con «add»", () => {
  const inventory = [roll("a", { location: "A1-1" }), roll("l1")];
  const base = { op: "count", bay: "A1-1", rolls: [{ ids: ["a"], found: 3 }] };
  const now = "2026-12-04T09:00:00.000Z";
  const old = applyMagazzinoOp({ inventory, bays: BAYS, body: base, user, makePiece, now });
  assert.equal(old.inventory.length, 2, "senza «add» (pagine di prima) non si crea niente");
  const added = applyMagazzinoOp({ inventory, bays: BAYS, body: { ...base, add: true }, user, makePiece, now });
  assert.equal(added.inventory.length, 3);
  const made = added.inventory.find((p) => !["a", "l1"].includes(p.id));
  assert.equal(made.location, "A1-1");
  assert.equal(made.pieceState, "disponibile");
  assert.equal(made.pieceType, "intero");
  assert.equal(made.product, "Tasso 40 mm");
  assert.equal(made.note, "Trovato nella conta di A1-1");
  assert.deepEqual(added.createdIds, [made.id]);
  assert.equal(added.inventory.find((p) => p.id === "l1").location, "A1-1");
  assert.equal(added.log[0].text, "Conta di A1-1: Tasso 40 mm 2 × 25 m: contate 3 invece di 1 → 1 bobina da senza campata a A1-1; 1 bobina aggiunta all'inventario");

  const acc = [lot("g", { location: "A1-1", units: 12 })];
  const more = applyMagazzinoOp({ inventory: acc, bays: BAYS, body: { op: "count", bay: "A1-1", add: true, acc: [{ ids: ["g"], found: 14, unit: { one: "secchio", many: "secchi" } }] }, user, makePiece });
  assert.equal(more.inventory.filter((p) => p.location === "A1-1").reduce((sum, p) => sum + p.units, 0), 14);
  assert.equal(more.log[0].text, "Conta di A1-1: Colla bicomponente: contati 14 secchi invece di 12 → 2 secchi aggiunti all'inventario");
});

test("conta: si aggiunge quello che non risultava (bobine, residui, accessori)", () => {
  const inventory = [roll("a", { location: "A1-1" }), roll("l1", { product: "Cedro 30 mm", pieceType: "residuo", length: 7 }), lot("h", { units: 3 })];
  const body = {
    op: "count", bay: "A1-1", add: true,
    rolls: [{ ids: ["a"], found: 1 }],
    extra: [
      { kind: "residuo", product: "Cedro 30 mm", width: 2, length: 7, count: 2 },
      { kind: "intero", product: "Betulla", width: "2", length: "25", count: 1 },
      { kind: "acc", product: "Colla bicomponente", count: 5, unit: { one: "secchio", many: "secchi" } },
    ],
  };
  const result = applyMagazzinoOp({ inventory, bays: BAYS, body, user, makePiece });
  assert.equal(result.error, undefined);
  const here = result.inventory.filter((p) => p.location === "A1-1");
  assert.equal(result.inventory.find((p) => p.id === "l1").location, "A1-1", "il residuo uguale senza campata viene portato qui");
  assert.equal(here.filter((p) => p.product === "Cedro 30 mm" && p.pieceType === "residuo").length, 2);
  assert.equal(here.filter((p) => p.product === "Betulla" && p.pieceType === "intero" && p.width === 2 && p.length === 25).length, 1);
  assert.equal(here.filter((p) => p.product === "Colla bicomponente").reduce((sum, p) => sum + p.units, 0), 5);
  assert.equal(result.inventory.find((p) => p.id === "h").location, "A1-1", "il lotto senza campata (3) si sposta tutto qui");
  assert.deepEqual(result.log.map((e) => e.text), [
    "Conta di A1-1: trovati in più 2 residui Cedro 30 mm 2 × 7 m → 1 da senza campata; 1 aggiunto all'inventario",
    "Conta di A1-1: trovata in più 1 bobina Betulla 2 × 25 m → 1 aggiunta all'inventario",
    "Conta di A1-1: trovati in più 5 secchi Colla bicomponente → 3 secchi da senza campata; 2 secchi aggiunti all'inventario",
  ]);
  assert.equal(result.createdIds.length, 3);

  const bad = (extra) => applyMagazzinoOp({ inventory, bays: BAYS, body: { op: "count", bay: "A1-1", add: true, extra: [extra] }, user, makePiece }).error;
  assert.equal(bad({ kind: "residuo", product: "", width: 2, length: 7, count: 1 }), "invalid_extra");
  assert.equal(bad({ kind: "residuo", product: "Cedro", width: 0, length: 7, count: 1 }), "invalid_extra");
  assert.equal(bad({ kind: "intero", product: "Cedro", width: 2, length: 25, count: 0 }), "invalid_extra");
  assert.equal(bad({ kind: "tappeto", product: "Cedro", width: 2, length: 25, count: 1 }), "invalid_extra");
  assert.equal(bad({ kind: "acc", product: "Colla", count: 1.5 }), "invalid_extra");
});

test("taglio fuori ordine: il pezzo si accorcia e resta dov'è con la sua etichetta", () => {
  const inventory = [roll("a", { location: "A1-1" }), roll("r", { pieceType: "residuo", length: 7.5, code: "R10002", location: "A1-2" }), roll("t", { pieceState: "impegnato" })];
  const ctx = (body) => ({ inventory, bays: BAYS, body: { op: "cut", ...body }, user });
  const whole = applyMagazzinoOp(ctx({ id: "a", length: 3, reason: "Campioni" }));
  assert.equal(whole.error, undefined);
  const a = whole.inventory.find((p) => p.id === "a");
  assert.equal(a.length, 22); assert.equal(a.sqm, 44); assert.equal(a.location, "A1-1");
  assert.equal(magazzinoPieceType(a), "residuo", "una bobina tagliata diventa un residuo");
  assert.equal(whole.log[0].text, "Tagliati 3 m da bobina Tasso 40 mm 2 × 25 m · Campioni · resta 2 × 22 m in A1-1");
  assert.equal(whole.message, "Tagliato: restano 2 × 22 m.");
  assert.equal(inventory[0].length, 25, "l'inventario di partenza non va toccato");

  const res = applyMagazzinoOp(ctx({ id: "r", length: "2,5", reason: "Rovinato", note: "bagnato" }));
  const r = res.inventory.find((p) => p.id === "r");
  assert.equal(r.length, 5); assert.equal(r.code, "R10002"); assert.equal(r.location, "A1-2");
  assert.match(res.log[0].text, /\(R10002\) · Rovinato: bagnato · resta 2 × 5 m in A1-2$/);

  assert.equal(applyMagazzinoOp(ctx({ id: "a", length: 0 })).error, "invalid_cut");
  assert.equal(applyMagazzinoOp(ctx({ id: "a", length: 25 })).error, "cut_too_long");
  assert.equal(applyMagazzinoOp(ctx({ id: "t", length: 1 })).error, "piece_committed");
  assert.equal(applyMagazzinoOp(ctx({ id: "zz", length: 1 })).error, "piece_not_found");
});

test("registro: Spedizioni che impegna, libera e fa uscire finisce in Movimenti", () => {
  const start = [roll("a", { location: "A1-1", code: "R10001", length: 18 }), roll("b", { location: "A1-2" }), { id: "c", product: "Colla bicomponente", width: 0, length: 0, units: 10, pieceState: "disponibile", location: "TERRA" }];
  const before = snapshotInventory(start);
  // Taglio di 6 m dal residuo «a» (resta 12 m con il codice), bobina «b» intera, 3 secchi di colla.
  const after = [
    { ...start[0], length: 6, pieceType: "taglio", pieceState: "impegnato", code: "" },
    { ...start[0], id: "a2", length: 12, pieceType: "residuo", pieceState: "disponibile" },
    { ...start[1], pieceState: "impegnato" },
    { ...start[2], units: 7 },
    { ...start[2], id: "c2", units: 3, pieceState: "impegnato" },
  ];
  const [commit] = describeInventoryChanges(before, after, { mode: "impegno", order: { orderNumber: "2950" }, user });
  assert.equal(commit.kind, "ordine");
  assert.match(commit.text, /^Impegnato per #2950: /);
  assert.match(commit.text, /taglio Tasso 40 mm 2 × 6 m \(A1-1\)/);
  assert.match(commit.text, /bobina Tasso 40 mm 2 × 25 m \(A1-2\)/);
  assert.match(commit.text, /3 pz Colla bicomponente \(TERRA\)/);
  assert.match(commit.text, /resta residuo Tasso 40 mm 2 × 12 m R10001 \(A1-1\)/);
  assert.deepEqual(commit.ids.sort(), ["a", "a2", "b", "c2"]);
  assert.ok(commit.keys.includes("tasso 40 mm|2|25"));
  assert.ok(commit.keys.includes("tasso 40 mm|2|18"), "anche il gruppo da cui è stato tagliato");
  assert.equal(commit.byName, "Mario");

  const out = describeInventoryChanges(snapshotInventory(after), after.map((p) => (p.pieceState === "impegnato" ? { ...p, pieceState: "evaso" } : p)), { mode: "uscita", order: "#2950" });
  assert.equal(out[0].kind, "uscita");
  assert.match(out[0].text, /^Uscito con #2950: taglio Tasso 40 mm 2 × 6 m/);

  const freed = describeInventoryChanges(snapshotInventory(after), start, { mode: "libera", order: "2950" });
  assert.match(freed[0].text, /^Liberato da #2950: torna disponibile /);
  assert.match(freed[0].text, /3 pz Colla bicomponente \(TERRA\)/, "le unità tornano nel lotto e si dice");
  assert.ok(freed[0].ids.includes("a2"), "il residuo riunito resta nello storico");

  // Niente cambiato → niente righe.
  assert.deepEqual(describeInventoryChanges(before, start, { mode: "impegno", order: "1" }), []);
});

test("registro: carico, elimina, azzera e rinomina dal gestionale", () => {
  const start = [roll("a"), roll("b"), roll("c", { product: "Mogano" })];
  const added = [roll("n1", { location: "A1-1" }), roll("n2", { location: "A1-1" }), ...start];
  assert.equal(describeInventoryChanges(snapshotInventory(start), added, { mode: "carico" })[0].text, "Caricato da Carica giacenza: 2 bobine Tasso 40 mm 2 × 25 m (A1-1)");
  assert.equal(describeInventoryChanges(snapshotInventory(start), start.slice(1), { mode: "elimina" })[0].text, "Eliminato dall'inventario: bobina Tasso 40 mm 2 × 25 m (senza campata)");
  assert.equal(describeInventoryChanges(snapshotInventory(start), [start[2]], { mode: "azzera" })[0].kind, "scarto");
  const renamed = describeInventoryChanges(snapshotInventory(start), [start[0], start[1], { ...start[2], product: "Mogano 40 mm" }], { mode: "rinomina" });
  assert.equal(renamed[0].text, "Nome cambiato: «Mogano» → «Mogano 40 mm» su 1 pezzo");
  assert.equal(renamed[0].kind, "nome");
});

test("registro: le righe si aggiungono al documento, un errore non blocca", async () => {
  const docs = new Map([["magazzino_registro", { version: 4, entries: [{ id: "x", kind: "sposta", text: "vecchia" }] }]]);
  const rec = createMagazzinoRecorder({ readDoc: async (key, fallback) => docs.get(key) ?? fallback, writeDoc: async (key, value) => { docs.set(key, value); }, newId: () => "id1" });
  const store = { inventory: [roll("a")] };
  const before = rec.snapshot(store);
  store.inventory = [];
  await rec.record(before, store, { mode: "elimina", user });
  const log = docs.get("magazzino_registro");
  assert.equal(log.version, 5);
  assert.equal(log.entries.length, 2);
  assert.equal(log.entries[1].kind, "scarto");
  const broken = createMagazzinoRecorder({ readDoc: async () => { throw new Error("db giù"); }, writeDoc: async () => {} });
  const quiet = console.error; console.error = () => {};
  try { await broken.record(before, store, { mode: "elimina" }); } finally { console.error = quiet; }
});

test("Inquadra: dal QR alla schermata giusta", () => {
  assert.equal(routeFromScan("https://portale.pratosinteticoitalia.it/magazzino#c-a1"), "c-A1");
  assert.equal(routeFromScan("http://localhost:4183/magazzino#c-D2"), "c-D2");
  assert.equal(routeFromScan("https://portale.pratosinteticoitalia.it/magazzino#r-R10012"), "r-R10012");
  assert.equal(routeFromScan("https://portale.pratosinteticoitalia.it/magazzino#r-10012"), "r-R10012");
  assert.equal(routeFromScan("R10003"), "r-R10003");
  assert.equal(routeFromScan(" r10003 "), "r-R10003");
  assert.equal(routeFromScan("https://portale.pratosinteticoitalia.it/prova-rotoli#R0101"), "");
  assert.equal(routeFromScan("https://esempio.it/altro#c-A1"), "");
  assert.equal(routeFromScan("javascript:alert(1)//magazzino#c-A1"), "");
  assert.equal(routeFromScan("https://portale.pratosinteticoitalia.it/magazzino#c-A1<img>"), "");
  assert.equal(routeFromScan(""), "");
});

test("stato: ordini per il prelievo e residui adatti arrivano dal server", () => {
  const extras = { orders: [{ id: "o1", n: "3080", who: "Mario Rossi", city: "Bari", lane: "prepare" }], fits: { c: [{ oid: "o2", n: "3090", who: "Anna", w: 2, l: 6 }] } };
  const state = buildMagazzinoState({ inventory: [roll("c", { length: 12 }), roll("d", { length: 7.5, pieceState: "impegnato", committedOrderId: "o1", committedOrderNumber: "#3080", residueFromPieceId: "z" })], baysDoc: { bays: BAYS }, logDoc: {}, extras });
  assert.deepEqual(state.orders, extras.orders);
  assert.deepEqual(state.fits, extras.fits);
  const cut = state.pieces.find((p) => p.id === "d");
  assert.equal(cut.oid, "o1");
  assert.equal(cut.order, "3080");
  assert.equal(cut.from, "z");
  const plain = buildMagazzinoState({ inventory: [], baysDoc: { bays: BAYS }, logDoc: {} });
  assert.deepEqual(plain.orders, []);
  assert.deepEqual(plain.fits, {});
});

test("API: se il calcolo degli ordini si rompe il magazzino si apre lo stesso", async () => {
  let sent = null;
  const api = createMagazzinoApi({
    readDoc: async (key, fallback) => fallback, writeDoc: async () => {}, saveInventory: async () => {},
    storeRevision: () => "1", makePiece: (x) => x, newId: () => "n", productKeyOf: (x) => String(x).toLowerCase(),
    extras: () => { throw new Error("rotto"); },
    readBody: async () => ({}), sendJson: (res, status, body) => { sent = { status, body }; },
  });
  const url = new URL("http://x/api/magazzino/state");
  await api({ method: "GET" }, { writeHead() {}, end() {} }, url, { store: { inventory: [roll("a")] }, user: { id: "u", role: "warehouse" } });
  assert.equal(sent.status, 200);
  assert.equal(sent.body.pieces.length, 1);
  assert.deepEqual(sent.body.orders, []);
});
