import { fork, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const serverDir = join(root, 'apps/server');
const require = createRequire(import.meta.url);

export const pgNative = join(root, 'node_modules/@embedded-postgres/windows-x64/native');
export const prisma = require.resolve('prisma/build/index.js');
export const tsc = require.resolve('typescript/bin/tsc');
export const vite = join(root, 'node_modules/vite/bin/vite.js');

export const node = (args, opts = {}) => spawn(process.execPath, args, { stdio: 'inherit', cwd: serverDir, ...opts });
export const done = (child) =>
  child.exitCode !== null ? Promise.resolve(child.exitCode) : new Promise((ok) => child.once('exit', (c) => ok(c ?? 1)));
export const run = async (args, opts) => {
  if ((await done(node(args, opts))) !== 0) throw new Error(`Échec : ${args.join(' ')}`);
};

export async function buildServer() {
  // Un serveur en marche verrouille le client Prisma : on ne le régénère que si le schéma a changé.
  const stamp = join(root, 'node_modules/.prisma/dap-schema-hash');
  const hash = createHash('sha256').update(readFileSync(join(serverDir, 'prisma/schema.prisma'))).digest('hex');
  if (!existsSync(stamp) || readFileSync(stamp, 'utf8') !== hash) {
    await run([prisma, 'generate', '--no-hints'], { env: { ...process.env, DATABASE_URL: 'postgresql://x@localhost/x' } });
    writeFileSync(stamp, hash);
  }
  await run([tsc, '-p', 'tsconfig.json']);
}

/** Démarre le serveur (avec sa base) et attend qu'il soit prêt. */
export function startServer(env, entry = join(serverDir, 'dist/main.js')) {
  const child = fork(entry, { cwd: serverDir, env: { ...process.env, DAP_PG_BIN: join(pgNative, 'bin'), ...env } });
  const ready = new Promise((ok, ko) => {
    child.on('message', (m) => (m.type === 'ready' ? ok() : ko(new Error(m.message))));
    child.once('exit', (c) => ko(new Error(`Serveur arrêté (code ${c})`)));
  });
  const stop = () => { if (child.connected) child.send('shutdown'); return done(child); };
  return { child, ready, stop };
}
