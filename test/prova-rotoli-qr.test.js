import test from "node:test";
import assert from "node:assert/strict";
import {
  applyProvaRotoliOp,
  canUseProvaRotoli,
  createProvaRotoliApi,
  freshProvaRotoliState,
  normalizeProvaRotoliState,
} from "../lib/prova-rotoli-qr.js";

test("i dati di partenza sono una copia nuova ogni volta", () => {
  const a = freshProvaRotoliState();
  const b = freshProvaRotoliState();
  a.docs["pieces/R0103"].loc = "altrove";
  assert.notEqual(b.docs["pieces/R0103"].loc, "altrove");
  assert.ok(Object.keys(a.docs).some((key) => key.startsWith("stock/")));
  assert.ok(Object.keys(a.docs).some((key) => key.startsWith("orders/")));
});

test("update unisce gli oggetti e sostituisce le liste", () => {
  const state = freshProvaRotoliState();
  const before = state.version;
  assert.equal(applyProvaRotoliOp(state, { op: "update", path: "meta/count", data: { open: true, seen: { R0103: 1 } } }), null);
  assert.equal(applyProvaRotoliOp(state, { op: "update", path: "meta/count", data: { seen: { R0104: 2 } } }), null);
  assert.deepEqual(state.docs["meta/count"].seen, { R0103: 1, R0104: 2 });
  assert.equal(applyProvaRotoliOp(state, { op: "update", path: "pieces/R0103", data: { history: [] } }), null);
  assert.deepEqual(state.docs["pieces/R0103"].history, []);
  assert.equal(state.version, before + 3);
});

test("percorsi e operazioni non validi vengono rifiutati senza cambiare versione", () => {
  const state = freshProvaRotoliState();
  const before = state.version;
  assert.equal(applyProvaRotoliOp(state, { op: "set", path: "users/u1", data: {} }), "invalid_path");
  assert.equal(applyProvaRotoliOp(state, { op: "set", path: "pieces/../x", data: {} }), "invalid_path");
  assert.equal(applyProvaRotoliOp(state, { op: "update", path: "pieces/R9999", data: { loc: "A1-1" } }), "not_found");
  assert.equal(applyProvaRotoliOp(state, { op: "set", path: "pieces/R0200", data: [] }), "invalid_argument");
  assert.equal(applyProvaRotoliOp(state, { op: "drop", path: "pieces/R0103" }), "invalid_op");
  assert.equal(applyProvaRotoliOp(state, { op: "set", path: "pieces/R0200", data: { note: "x".repeat(60_000) } }), "doc_too_large");
  assert.equal(state.version, before);
});

test("stato salvato rovinato → si riparte dai dati di partenza", () => {
  assert.equal(normalizeProvaRotoliState(null).version, 1);
  assert.equal(normalizeProvaRotoliState({ version: "x", docs: {} }).version, 1);
  const kept = normalizeProvaRotoliState({ version: 7, schema: freshProvaRotoliState().schema, docs: { "meta/seq": { next: 1 } } });
  assert.equal(kept.version, 7);
  assert.deepEqual(kept.docs, { "meta/seq": { next: 1 } });
});

test("stato col formato vecchio → dati nuovi con versione più alta", () => {
  const old = normalizeProvaRotoliState({ version: 40, docs: { "pieces/R0101": { kind: "intero" } } });
  assert.equal(old.version, 41);
  assert.equal(old.docs["pieces/R0101"], undefined);
  assert.ok(old.docs["stock/tasso40mm-200x2500-A1-1"]);
  assert.ok(old.docs["pending/Pdemo1"]);
});

test("solo ufficio e magazzino possono usare la prova", () => {
  assert.equal(canUseProvaRotoli({ role: "office" }), true);
  assert.equal(canUseProvaRotoli({ role: "warehouse" }), true);
  assert.equal(canUseProvaRotoli({ role: "crew" }), false);
  assert.equal(canUseProvaRotoli({ role: "rivenditore" }), false);
  assert.equal(canUseProvaRotoli(null), false);
});

function fakeRes() {
  return {
    status: 0, body: null,
    writeHead(status) { this.status = status; },
    end() {},
  };
}

function makeApi(user) {
  let saved = null;
  const api = createProvaRotoliApi({
    loadState: async () => saved,
    saveState: async (state) => { saved = JSON.parse(JSON.stringify(state)); },
    getUser: async () => user,
    listUserNames: async (ids) => Object.fromEntries(ids.map((id) => [id, `Nome ${id}`])),
    readBody: async (req) => req.body,
    sendJson: (res, status, body) => { res.status = status; res.body = body; },
  });
  return { api, saved: () => saved };
}

test("API: senza accesso 401, ruolo non ammesso 403", async () => {
  const url = new URL("http://x/api/prova-rotoli/store");
  const anon = fakeRes();
  await makeApi(null).api({ method: "GET" }, anon, url);
  assert.equal(anon.status, 401);
  const crew = fakeRes();
  await makeApi({ id: "u3", name: "Squadra", role: "crew" }).api({ method: "GET" }, crew, url);
  assert.equal(crew.status, 403);
});

test("API: scrittura, lettura con versione e reset solo per ufficio", async () => {
  const { api, saved } = makeApi({ id: "u1", name: "Ufficio", role: "office" });
  const read = fakeRes();
  await api({ method: "GET" }, read, new URL("http://x/api/prova-rotoli/store?since=-1"));
  assert.equal(read.status, 200);
  assert.equal(read.body.me.id, "u1");

  const write = fakeRes();
  await api({ method: "POST", body: { op: "update", path: "pieces/R0103", data: { loc: "B2-2" } } }, write, new URL("http://x/api/prova-rotoli/op"));
  assert.equal(write.status, 200);
  assert.equal(saved().docs["pieces/R0103"].loc, "B2-2");

  const same = fakeRes();
  await api({ method: "GET" }, same, new URL(`http://x/api/prova-rotoli/store?since=${write.body.version}`));
  assert.equal(same.status, 204);

  const bad = fakeRes();
  await api({ method: "POST", body: { op: "set", path: "users/x", data: {} } }, bad, new URL("http://x/api/prova-rotoli/op"));
  assert.equal(bad.status, 400);

  const reset = fakeRes();
  await api({ method: "POST" }, reset, new URL("http://x/api/prova-rotoli/reset"));
  assert.equal(reset.status, 200);
  assert.notEqual(saved().docs["pieces/R0103"].loc, "B2-2");
  assert.ok(reset.body.version > write.body.version);

  const warehouse = makeApi({ id: "u2", name: "Magazzino", role: "warehouse" });
  const denied = fakeRes();
  await warehouse.api({ method: "POST" }, denied, new URL("http://x/api/prova-rotoli/reset"));
  assert.equal(denied.status, 403);
});
