// npm test : chaque suite a sa propre base PostgreSQL temporaire et son vrai serveur, en parallèle.
// --bundle : teste le serveur tel qu'il est livré dans l'installateur.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildServer, done, node, prisma, root, run, startServer } from './common.mjs';

const bundle = process.argv.includes('--bundle');
const out = join(root, 'apps/desktop/bundle');

async function suite(name, n) {
  const dir = mkdtempSync(join(tmpdir(), 'dap-test-'));
  const PORT = String(3055 + n);
  const PG_PORT = String(5455 + n);
  let server;
  try {
    const start = async () => {
      server = startServer({
        DAP_DATA_DIR: dir, DAP_PG_PORT: PG_PORT, PORT,
        ...(bundle && {
          DAP_PG_BIN: join(out, 'pgsql/bin'), DAP_MIGRATIONS: join(out, 'server/migrations'), NODE_PATH: join(out, 'server/deps'),
          PRISMA_QUERY_ENGINE_LIBRARY: join(out, 'server/query_engine-windows.dll.node'),
        }),
      }, bundle ? join(out, 'server/server.js') : undefined);
      await server.ready;
    };
    await start();
    const DATABASE_URL = `postgresql://postgres:${readFileSync(join(dir, 'pg-password'), 'utf8')}@127.0.0.1:${PG_PORT}/deutsch`;
    const env = { ...process.env, DATABASE_URL, TEST_URL: `http://127.0.0.1:${PORT}` };
    // Les migrations SQL doivent correspondre au schéma Prisma
    if (!bundle && n === 0) {
      await run([prisma, 'migrate', 'diff', '--from-schema-datasource', 'prisma/schema.prisma',
        '--to-schema-datamodel', 'prisma/schema.prisma'], { env });
    }
    const code = await done(node(['--test', `test/${name}.test.mjs`], { env }));
    // Arrêt puis redémarrage : les données doivent être conservées
    await server.stop();
    await start();
    const info = await (await fetch(`${env.TEST_URL}/api/info`)).json();
    if (info.needsSetup) throw new Error('Données perdues après redémarrage');
    console.log(`${name} : ${code ? 'ÉCHEC' : 'réussi'}, données conservées après redémarrage`);
    return code;
  } catch (e) {
    console.error(`${name} :`, e.message);
    return 1;
  } finally {
    await server?.stop();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

if (!bundle) await buildServer();
const codes = await Promise.all(['api', 'metier', 'corrections', 'reglements', 'import'].map((name, i) => suite(name, i * 2 + (bundle ? 1 : 0))));
process.exit(Math.max(...codes));
