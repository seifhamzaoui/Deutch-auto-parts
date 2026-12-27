// npm run dev : serveur + base sur http://localhost:3000, interface rechargée à chaud sur http://localhost:5173
import { watch } from 'node:fs';
import { join } from 'node:path';
import { buildServer, node, root, serverDir, startServer, vite } from './common.mjs';

const env = { DAP_DATA_DIR: join(root, '.data') };
await buildServer();
let server = startServer(env);
await server.ready;
const web = node([vite], { cwd: join(root, 'apps/web') });

let timer, busy = false, again = false;
const restart = async () => {
  if (busy) { again = true; return; }
  busy = true;
  try {
    await server.stop();
    await buildServer();
    server = startServer(env);
    await server.ready;
  } catch (e) {
    console.error(e.message);
  }
  busy = false;
  if (again) { again = false; void restart(); }
};
for (const dir of ['src', 'prisma']) {
  watch(join(serverDir, dir), { recursive: true }, () => { clearTimeout(timer); timer = setTimeout(restart, 300); });
}
const stop = async () => { web.kill(); await server.stop(); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
