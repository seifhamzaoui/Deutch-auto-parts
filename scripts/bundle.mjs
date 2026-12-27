// Prépare apps/desktop/bundle : serveur en un seul fichier + PostgreSQL, inclus ensuite dans l'installateur.
import { build } from 'esbuild';
import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { buildServer, pgNative, root, serverDir } from './common.mjs';

const out = join(root, 'apps/desktop/bundle');
const server = join(out, 'server');
await buildServer();
rmSync(out, { recursive: true, force: true });
mkdirSync(server, { recursive: true });

await build({
  entryPoints: [join(serverDir, 'dist/main.js')],
  outfile: join(server, 'server.js'),
  bundle: true, platform: 'node', target: 'node22', format: 'cjs', keepNames: true, logLevel: 'error',
  // @node-rs/argon2 est natif ; les autres sont des modules optionnels de NestJS, non utilisés.
  external: ['@node-rs/argon2', '@nestjs/microservices', '@nestjs/microservices/*',
    'class-transformer/storage', 'pg-native', 'bufferutil', 'utf-8-validate'],
});
const modules = join(root, 'node_modules');
for (const p of ['@node-rs/argon2', '@node-rs/argon2-win32-x64-msvc']) {
  cpSync(join(modules, p), join(server, 'deps', p), { recursive: true });
}
cpSync(join(modules, '.prisma/client/query_engine-windows.dll.node'), join(server, 'query_engine-windows.dll.node'));
cpSync(join(serverDir, 'prisma/migrations'), join(server, 'migrations'), { recursive: true });
cpSync(pgNative, join(out, 'pgsql'), { recursive: true });
// Runtime Visual C++ requis par PostgreSQL et argon2, absent des PC neufs : Windows le cherche à côté de chaque module
for (const dll of ['vcruntime140.dll', 'vcruntime140_1.dll', 'msvcp140.dll']) {
  for (const dir of ['pgsql/bin', 'server/deps/@node-rs/argon2-win32-x64-msvc']) {
    cpSync(join(process.env.SystemRoot, 'System32', dll), join(out, dir, dll));
  }
}
console.log('Serveur et PostgreSQL prêts dans apps/desktop/bundle');
