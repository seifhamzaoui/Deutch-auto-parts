// Démarrage sur le PC d'un client : dossier accentué, ports déjà pris, pas de Visual C++. Teste le serveur livré.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { root, startServer } from './common.mjs';

const bundle = join(root, 'apps/desktop/bundle');
const PG = 5471;
const listen = (port, host) => new Promise((ok, ko) => {
  const s = createServer().once('error', ko).on('connection', (c) => c.destroy()).listen(port, host, () => ok(s));
});
const launch = (dir, res, port) => startServer({
  DAP_DATA_DIR: dir, DAP_PG_PORT: String(PG), PORT: String(port), DAP_PG_BIN: join(res, 'pgsql/bin'),
  DAP_MIGRATIONS: join(res, 'server/migrations'), NODE_PATH: join(res, 'server/deps'),
  PRISMA_QUERY_ENGINE_LIBRARY: join(res, 'server/query_engine-windows.dll.node'),
}, join(res, 'server/server.js'));
const pgPort = (dir) => Number(readFileSync(join(dir, 'pg/postmaster.pid'), 'utf8').split('\n')[3]);

test('dossier accentué, port de la base pris, puis port du serveur pris', { timeout: 100_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dap-neuf-'));
  const res = join(tmpdir(), `Séif Ömar ${process.pid}`);
  symlinkSync(bundle, res, 'junction');
  const busy = await listen(PG, '127.0.0.1');
  let server, web;
  try {
    server = launch(dir, res, 3071);
    await server.ready;
    assert.notEqual(pgPort(dir), PG);
    assert.equal((await fetch('http://127.0.0.1:3071/api/info')).status, 200);
    await server.stop();

    // Le port est de nouveau libre : la même base redémarre dessus.
    await new Promise((ok) => busy.close(ok));
    server = launch(dir, res, 3071);
    await server.ready;
    assert.equal(pgPort(dir), PG);
    await server.stop();

    web = await listen(3071, '0.0.0.0');
    server = launch(dir, res, 3071);
    await assert.rejects(server.ready, /Le port 3071 est déjà utilisé/);
  } finally {
    await server?.stop();
    busy.close();
    web?.close();
    rmSync(res);
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test('le runtime Visual C++ utilisé est celui fourni avec le logiciel', () => {
  // Copié hors du projet, sinon Node trouve le module dans node_modules
  const dir = mkdtempSync(join(tmpdir(), 'dap-dll-'));
  cpSync(join(bundle, 'server/deps'), dir, { recursive: true });
  const out = execFileSync(process.execPath, ['-e', `
    require('@node-rs/argon2');
    console.log(JSON.stringify(process.report.getReport().sharedObjects.filter((f) => /vcruntime/i.test(f))));
  `], { env: { ...process.env, NODE_PATH: dir }, cwd: dir, encoding: 'utf8' });
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  const dlls = JSON.parse(out);
  assert.ok(dlls.length);
  for (const f of dlls) assert.match(f, /argon2-win32-x64-msvc/i);
});
