import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import net from "node:net";
import vm from "node:vm";
import pg from "pg";

// 3 dic 2026: "Instance failed — Exited with status 1" su Render, 502 per
// tutti. Il database aveva chiuso le connessioni ("Connection terminated
// unexpectedly"): quelle in prestito dal pool (pool.connect(), per esempio il
// lucchetto di withApiStateLock) non avevano un ascoltatore 'error' perché
// pg-pool toglie il suo durante il prestito, e Node ha spento il server.

const server = readFileSync(new URL("../server.js", import.meta.url), "utf8");
const poolSource = server
  .slice(server.indexOf("async function getPgPool()"), server.indexOf("function withOperationTimeout("))
  .replace('const pgModule = await import("pg");', "const pgModule = PG;");
const dropSource = server.slice(
  server.indexOf("function isPgConnectionDropError(err)"),
  server.indexOf('process.on("uncaughtException"'),
);

// Finto Postgres: accetta la connessione (AuthenticationOk + ReadyForQuery) e
// poi può chiuderle tutte di colpo, come il database su Render.
async function fakePostgres() {
  const sockets = new Set();
  const srv = net.createServer((sock) => {
    sockets.add(sock);
    sock.on("error", () => {});
    sock.on("close", () => sockets.delete(sock));
    sock.once("data", () => {
      sock.write(Buffer.from([0x52, 0, 0, 0, 8, 0, 0, 0, 0, 0x5a, 0, 0, 0, 5, 0x49]));
    });
  });
  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  return {
    url: `postgres://u@127.0.0.1:${srv.address().port}/db`,
    dropAll() { for (const sock of sockets) sock.destroy(); },
    close: () => new Promise((resolve) => srv.close(resolve)),
  };
}

async function loadGetPgPool(url) {
  const logged = [];
  const context = vm.createContext({
    PG: pg, USE_POSTGRES: true, DATABASE_URL: url, DB_OPERATION_TIMEOUT_MS: 2000, pgPool: null,
    console: { log() {}, warn() {}, error: (...args) => logged.push(args.join(" ")) },
  });
  vm.runInContext(poolSource, context);
  const pool = await vm.runInContext("getPgPool()", context);
  return { pool, logged };
}

const tick = (ms = 50) => new Promise((resolve) => setTimeout(resolve, ms));

test("senza correzione: una connessione in prestito dal pool non ha nessun ascoltatore 'error'", async () => {
  const db = await fakePostgres();
  const pool = new pg.Pool({ connectionString: db.url });
  pool.on("error", () => {});
  const client = await pool.connect();
  assert.equal(client.listenerCount("error"), 0, "è questo che faceva crollare il server");
  client.release();
  await pool.end();
  await db.close();
});

test("getPgPool: il database che chiude una connessione in prestito non spegne il server", async () => {
  const db = await fakePostgres();
  const { pool, logged } = await loadGetPgPool(db.url);
  const lockClient = await pool.connect();
  assert.ok(lockClient.listenerCount("error") >= 1);

  db.dropAll();
  await tick();
  assert.ok(logged.some((line) => line.includes("connessione in uso chiusa dal database")), logged.join("\n"));

  // La connessione rotta viene scartata e il pool ne apre una nuova.
  lockClient.release();
  assert.equal(pool.totalCount, 0);
  const fresh = await pool.connect();
  assert.ok(fresh.listenerCount("error") >= 1);
  fresh.release();
  await pool.end();
  await db.close();
});

test("rete di sicurezza: riconosce solo le connessioni chiuse dalla libreria pg", async () => {
  const db = await fakePostgres();
  const client = new pg.Client({ connectionString: db.url });
  const errors = [];
  client.on("error", (err) => errors.push(err));
  await client.connect();
  db.dropAll();
  await tick();
  await db.close();
  assert.equal(errors.length, 1);

  const context = vm.createContext({});
  vm.runInContext(dropSource, context);
  const isDrop = context.isPgConnectionDropError;
  assert.equal(isDrop(errors[0]), true, errors[0].stack);
  assert.equal(isDrop(new TypeError("Cannot read properties of undefined")), false);
  assert.equal(isDrop(new Error("Connection terminated unexpectedly")), false, "stesso testo ma non da pg: il server si ferma come prima");
  assert.equal(isDrop(null), false);
});
