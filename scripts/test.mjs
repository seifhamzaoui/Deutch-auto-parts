// npm test : vraie base PostgreSQL temporaire, vrai serveur, tests de l'API.
// --bundle : teste le serveur tel qu'il est livré dans l'installateur.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildServer, done, node, prisma, root, run, startServer } from './common.mjs';

const bundle = process.argv.includes('--bundle');
const dir = mkdtempSync(join(tmpdir(), 'dap-test-'));
const PORT = bundle ? '3056' : '3055';
const PG_PORT = bundle ? '5456' : '5455';
const out = join(root, 'apps/desktop/bundle');
let server, code = 1;
try {
  if (!bundle) await buildServer();
  const start = async () => {
    server = startServer({
      DAP_DATA_DIR: dir, DAP_PG_PORT: PG_PORT, PORT,
      ...(bundle && {
        DAP_PG_BIN: join(out, 'pgsql/bin'), DAP_MIGRATIONS: join(out, 'server/migrations'),
        NODE_PATH: join(out, 'server/deps'),
        PRISMA_QUERY_ENGINE_LIBRARY: join(out, 'server/query_engine-windows.dll.node'),
      }),
    }, bundle ? join(out, 'server/server.js') : undefined);
    await server.ready;
  };
  await start();
  const DATABASE_URL = `postgresql://postgres:${readFileSync(join(dir, 'pg-password'), 'utf8')}@127.0.0.1:${PG_PORT}/deutsch`;
  const env = { ...process.env, DATABASE_URL, TEST_URL: `http://127.0.0.1:${PORT}` };
  if (!bundle) {
    // La migration SQL doit correspondre au schéma Prisma
    await run([prisma, 'migrate', 'diff', '--from-schema-datasource', 'prisma/schema.prisma',
      '--to-schema-datamodel', 'prisma/schema.prisma'], { env });
  }
  code = await done(node(['--test', 'test/api.test.mjs'], { env }));
  // Arrêt puis redémarrage : les données doivent être conservées
  await server.stop();
  await start();
  const info = await (await fetch(`${env.TEST_URL}/api/info`)).json();
  if (info.needsSetup) throw new Error('Données perdues après redémarrage');
  console.log('Redémarrage : données conservées');
} catch (e) {
  console.error(e.message);
  code = 1;
} finally {
  await server?.stop();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
process.exit(code);
