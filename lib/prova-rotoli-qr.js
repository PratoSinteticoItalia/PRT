// Pagina di prova «Rotoli con QR» (/prova-rotoli, dic 2026).
//
// Mostra come funzionerebbero etichette QR, tagli e conta a scansione, con
// DATI FINTI tenuti in un documento a parte (mai store.inventory, mai
// inventory_items). Serve solo come dimostrazione finché l'utente non decide
// se e come portare i QR nell'inventario vero.
//
// La pagina parla con un archivio minimo a documenti:
//   GET  /api/prova-rotoli/store?since=<versione>  → 204 se invariato, altrimenti { version, docs, me }
//   POST /api/prova-rotoli/op { op, path, data }    → set | update (unione profonda) | delete
//   POST /api/prova-rotoli/reset                    → torna ai dati di partenza (solo ufficio)
//   GET  /api/prova-rotoli/names?ids=a,b            → { id: { name } } per lo storico
// Accesso: solo utenti del portale con ruolo ufficio o magazzino.

import { PROVA_ROTOLI_SEED } from "./prova-rotoli-qr-seed.js";

const PATH_RE = /^(pieces|orders|meta|stock|pending)\/[A-Za-z0-9_-]{1,40}$/;
// Forma dei dati. Se cambia (come il 1 dic 2026: bobine intere contate per
// campata, etichette solo sui residui) lo stato salvato col formato vecchio
// viene sostituito dai nuovi dati di partenza alla prima lettura.
const SCHEMA = 2;
const ALLOWED_ROLES = new Set(["office", "warehouse"]);
const MAX_DOC_BYTES = 50_000;
const MAX_STATE_BYTES = 1_500_000;
const MAX_DOCS = 400;

const isPlainObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);

function deepMerge(base, patch) {
  const out = { ...base };
  for (const key of Object.keys(patch)) {
    out[key] = isPlainObject(patch[key]) && isPlainObject(out[key]) ? deepMerge(out[key], patch[key]) : patch[key];
  }
  return out;
}

export function freshProvaRotoliState() {
  return { version: 1, schema: SCHEMA, docs: JSON.parse(JSON.stringify(PROVA_ROTOLI_SEED)) };
}

export function normalizeProvaRotoliState(raw) {
  if (!isPlainObject(raw) || !isPlainObject(raw.docs) || !Number.isFinite(Number(raw.version))) {
    return freshProvaRotoliState();
  }
  if (Number(raw.schema) !== SCHEMA) {
    // Formato vecchio: dati nuovi, ma versione più alta così le pagine aperte si aggiornano.
    const fresh = freshProvaRotoliState();
    fresh.version = Number(raw.version) + 1;
    return fresh;
  }
  return { version: Number(raw.version), schema: SCHEMA, docs: raw.docs };
}

// Applica un'operazione allo stato (che viene modificato). Ritorna null se va
// bene, altrimenti il codice d'errore da mandare alla pagina.
export function applyProvaRotoliOp(state, input) {
  const op = String(input?.op || "");
  const path = String(input?.path || "");
  const data = input?.data;
  if (!PATH_RE.test(path)) return "invalid_path";
  if (op === "delete") {
    delete state.docs[path];
  } else if (op === "set" || op === "update") {
    if (!isPlainObject(data)) return "invalid_argument";
    if (JSON.stringify(data).length > MAX_DOC_BYTES) return "doc_too_large";
    if (op === "update" && !state.docs[path]) return "not_found";
    if (op === "set" && !state.docs[path] && Object.keys(state.docs).length >= MAX_DOCS) return "too_many_docs";
    const next = op === "set" ? data : deepMerge(state.docs[path], data);
    if (JSON.stringify(next).length > MAX_DOC_BYTES) return "doc_too_large";
    state.docs[path] = next;
  } else {
    return "invalid_op";
  }
  if (JSON.stringify(state.docs).length > MAX_STATE_BYTES) return "state_too_large";
  state.version += 1;
  return null;
}

export function canUseProvaRotoli(user) {
  return Boolean(user) && ALLOWED_ROLES.has(String(user.role || ""));
}

// deps: loadState(), saveState(state), getUser(req) → {id,name,role}|null,
//       listUserNames(ids) → {id: name}, readBody(req), sendJson(res, status, body)
export function createProvaRotoliApi(deps) {
  let writeChain = Promise.resolve();
  let memo = null; // { state, at }

  const load = async () => {
    if (memo && Date.now() - memo.at < 1000) return memo.state;
    const state = normalizeProvaRotoliState(await deps.loadState());
    memo = { state, at: Date.now() };
    return state;
  };
  const serialized = (task) => {
    const run = writeChain.then(task, task);
    writeChain = run.catch(() => {});
    return run;
  };
  const publicState = (state, user) => ({ version: state.version, docs: state.docs, me: { id: user.id, name: user.name } });

  return async function handleProvaRotoliApi(req, res, url) {
    if (!url.pathname.startsWith("/api/prova-rotoli/")) return false;
    const method = String(req.method || "GET").toUpperCase();
    const user = await deps.getUser(req);
    if (!user) {
      deps.sendJson(res, 401, { error: "unauthorized", message: "Accedi al portale per aprire la prova." });
      return true;
    }
    if (!canUseProvaRotoli(user)) {
      deps.sendJson(res, 403, { error: "forbidden", message: "La prova è per ufficio e magazzino." });
      return true;
    }

    if (url.pathname === "/api/prova-rotoli/store" && method === "GET") {
      const state = await load();
      const since = Number(url.searchParams.get("since"));
      if (Number.isFinite(since) && since === state.version) {
        res.writeHead(204, { "Cache-Control": "no-store" });
        res.end();
        return true;
      }
      deps.sendJson(res, 200, publicState(state, user));
      return true;
    }

    if (url.pathname === "/api/prova-rotoli/op" && method === "POST") {
      const body = await deps.readBody(req);
      const result = await serialized(async () => {
        memo = null;
        const state = await load();
        const error = applyProvaRotoliOp(state, body);
        if (error) {
          memo = null;
          return { error };
        }
        await deps.saveState(state);
        memo = { state, at: Date.now() };
        return { state };
      });
      if (result.error) deps.sendJson(res, 400, { error: result.error, code: "invalid_argument" });
      else deps.sendJson(res, 200, publicState(result.state, user));
      return true;
    }

    if (url.pathname === "/api/prova-rotoli/reset" && method === "POST") {
      if (user.role !== "office") {
        deps.sendJson(res, 403, { error: "forbidden" });
        return true;
      }
      const state = await serialized(async () => {
        const current = await load();
        const fresh = freshProvaRotoliState();
        fresh.version = current.version + 1;
        await deps.saveState(fresh);
        memo = { state: fresh, at: Date.now() };
        return fresh;
      });
      deps.sendJson(res, 200, publicState(state, user));
      return true;
    }

    if (url.pathname === "/api/prova-rotoli/names" && method === "GET") {
      const ids = String(url.searchParams.get("ids") || "").split(",").map((id) => id.trim()).filter(Boolean).slice(0, 50);
      const names = await deps.listUserNames(ids);
      const out = {};
      for (const id of ids) if (names[id]) out[id] = { name: names[id] };
      deps.sendJson(res, 200, out);
      return true;
    }

    deps.sendJson(res, 404, { error: "not_found" });
    return true;
  };
}
