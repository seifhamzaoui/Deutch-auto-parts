import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, net, protocol, Tray } from 'electron';
import { autoUpdater } from 'electron-updater';
import { fork, type ChildProcess } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { networkInterfaces } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { io, type Socket } from 'socket.io-client';

const ORIGIN = 'app://deutsch';
const WEB = app.isPackaged ? join(process.resourcesPath, 'web') : resolve(__dirname, '../../web/dist');
const CSP = [
  "default-src 'self'", "script-src 'self' 'wasm-unsafe-eval'", "worker-src 'self' blob:", "connect-src 'self' data: blob:",
  "style-src 'self' 'unsafe-inline'", "font-src 'self' data: blob:", "img-src 'self' data: blob:", "object-src 'none'",
].join('; ');
let win: BrowserWindow | null = null;
let socket: Socket | null = null;

// --- Adresse du serveur, enregistrée sur chaque PC ---
const configFile = () => join(app.getPath('userData'), 'config.json');
let server: string | null = null;
/** Vrai si ce PC héberge les données du magasin. */
let isServer = false;
/** Port du serveur : choisi une fois à la mise en service, car les autres postes enregistrent cette adresse. */
let port = Number(process.env.DAP_PORT ?? 3000);
function loadServer() {
  try {
    const config = JSON.parse(readFileSync(configFile(), 'utf8'));
    server = config.server ?? null;
    isServer = config.isServer === true;
    if (isServer && server && !process.env.DAP_PORT) port = Number(new URL(server).port) || port;
  } catch {
    server = null; // premier lancement ou fichier illisible : l'adresse sera redemandée
  }
}

function saveServer(url: string, local: boolean) {
  server = url;
  isServer = local;
  writeFileSync(configFile(), JSON.stringify({ server, isServer }));
}

async function setServer(input: string) {
  if (isServer) return { ok: false, error: 'Ce PC est le serveur du magasin : son adresse ne peut pas être changée.' };
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(input.trim()) ? input.trim() : `http://${input.trim()}`);
  } catch {
    return { ok: false, error: 'Adresse invalide.' };
  }
  if (!url.port && url.protocol === 'http:') url.port = '3000';
  try {
    const res = await net.fetch(`${url.origin}/api/info`, { signal: AbortSignal.timeout(5000) });
    const info = await res.json();
    if (info.app !== 'deutsch-auto-parts') throw new Error();
  } catch {
    return { ok: false, error: `Aucun serveur Deutsch Auto Parts trouvé à l'adresse ${url.origin}.` };
  }
  saveServer(url.origin, false);
  return { ok: true };
}

// --- Serveur du magasin, inclus dans le logiciel et lancé seulement sur le PC choisi ---
const RES = app.isPackaged ? process.resourcesPath : resolve(__dirname, '../bundle');
// Hors du dossier d'installation : conservé lors des mises à jour et d'une désinstallation.
const DATA = process.env.DAP_DATA_DIR ?? join(process.env.ProgramData ?? app.getPath('appData'), 'DeutschAutoParts');
let child: ChildProcess | null = null;
let starting: Promise<void> | null = null;
let quitting = false;
let tray: Tray | null = null;

function startServer(): Promise<void> {
  if (quitting) return Promise.reject(new Error('Le logiciel se ferme.'));
  starting ??= new Promise<void>((ok, ko) => {
    mkdirSync(DATA, { recursive: true });
    const p = fork(join(RES, 'server/server.js'), [], {
      cwd: DATA, silent: true, windowsHide: true,
      env: {
        ...process.env, ELECTRON_RUN_AS_NODE: '1', PORT: String(port), DAP_DATA_DIR: DATA,
        DAP_PG_BIN: join(RES, 'pgsql/bin'), DAP_MIGRATIONS: join(RES, 'server/migrations'), DAP_WEB: WEB,
        NODE_PATH: join(RES, 'server/deps'),
        PRISMA_QUERY_ENGINE_LIBRARY: join(RES, 'server/query_engine-windows.dll.node'),
      },
    });
    child = p;
    const log = (b: Buffer) => appendFileSync(join(DATA, 'serveur.log'), b);
    p.stdout?.on('data', log);
    p.stderr?.on('data', log);
    p.on('message', (m: { type: string; message?: string }) => {
      if (m.type === 'ready') ok();
      else ko(new Error(m.message));
    });
    p.once('error', ko);
    p.once('exit', (code) => {
      child = null;
      starting = null;
      ko(new Error(`Le serveur s'est arrêté (code ${code}). Détails : ${join(DATA, 'serveur.log')}`));
      if (isServer && !quitting) setTimeout(() => { startServer().catch(() => {}); }, 5000);
    });
  });
  return starting;
}

async function stopServer() {
  const p = child;
  if (!p) return;
  await new Promise<void>((done) => {
    p.once('exit', () => done());
    if (p.connected) p.send('shutdown');
  });
}

const portFree = (p: number) => new Promise<boolean>((ok) => {
  const s = createServer();
  s.once('error', () => ok(false));
  s.listen({ port: p, host: '0.0.0.0', exclusive: true }, () => s.close(() => ok(true)));
});

async function startLocalServer() {
  try {
    if (!isServer && !child) {
      const first = port;
      while (port < first + 20 && !(await portFree(port))) port++;
    }
    await startServer();
    saveServer(`http://127.0.0.1:${port}`, true);
    enableServerMode();
    return { ok: true };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/** Le PC serveur continue de servir les autres postes quand la fenêtre est fermée. */
function enableServerMode() {
  if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: true, args: ['--hidden'] });
  if (tray) return;
  // Carré bleu 16x16 en attendant le logo
  const pixels = Buffer.alloc(16 * 16 * 4);
  for (let i = 0; i < pixels.length; i += 4) pixels.set([0xd2, 0x76, 0x19, 0xff], i); // BGRA
  tray = new Tray(nativeImage.createFromBitmap(pixels, { width: 16, height: 16 }));
  tray.setToolTip('Deutsch Auto Parts : serveur du magasin');
  tray.on('click', showWindow);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Ouvrir', click: showWindow },
    { label: 'Adresse pour les autres appareils', click: showAddresses },
    { type: 'separator' },
    { label: 'Arrêter le serveur et quitter', click: confirmQuit },
  ]));
}

function showAddresses() {
  const urls = Object.values(networkInterfaces()).flat()
    .filter((i) => i && i.family === 'IPv4' && !i.internal).map((i) => `http://${i!.address}:${port}`);
  void dialog.showMessageBox({
    type: 'info', title: 'Adresse du serveur', message: urls.join('\n') || 'Aucun réseau détecté.',
    detail: "Saisissez cette adresse sur les autres PC, ou ouvrez-la dans le navigateur d'un téléphone connecté au même réseau.",
  });
}

async function confirmQuit() {
  const { response } = await dialog.showMessageBox({
    type: 'warning', title: 'Arrêter le serveur', message: 'Les autres postes ne pourront plus travailler.',
    buttons: ['Arrêter', 'Annuler'], defaultId: 1, cancelId: 1,
  });
  if (response === 0) app.quit();
}

function showWindow() {
  if (!win) createWindow();
  if (win?.isMinimized()) win.restore();
  win?.focus();
}

// --- L'interface est servie depuis le logiciel ; seul /api est relayé vers le serveur local ---
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

async function handle(request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (url.origin !== ORIGIN && url.host !== 'deutsch') return new Response(null, { status: 404 });
  if (url.pathname.startsWith('/api/')) {
    if (isServer) await startServer().catch(() => {});
    if (!server) return Response.json({ message: 'Adresse du serveur non configurée.' }, { status: 503 });
    const headers = new Headers();
    for (const h of ['authorization', 'x-password', 'content-type']) {
      const v = request.headers.get(h);
      if (v) headers.set(h, v);
    }
    const body = ['GET', 'HEAD'].includes(request.method) ? undefined : await request.arrayBuffer();
    try {
      return await net.fetch(server + url.pathname + url.search, { method: request.method, headers, body });
    } catch {
      return Response.json({ message: 'Serveur injoignable. Vérifiez le réseau et le PC serveur.' }, { status: 502 });
    }
  }
  const file = resolve(WEB, `.${decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname)}`);
  if (!file.startsWith(WEB + sep) || !existsSync(file)) return new Response(null, { status: 404 });
  const res = await net.fetch(pathToFileURL(file).href);
  const headers = new Headers(res.headers);
  headers.set('content-security-policy', CSP);
  return new Response(res.body, { headers });
}

function connectEvents(token: string | null) {
  socket?.removeAllListeners();
  socket?.close();
  socket = null;
  if (!token || !server) return;
  socket = io(server, { auth: { token }, forceNew: true });
  for (const ev of ['ready', 'changed', 'disconnect', 'connect_error']) {
    socket.on(ev, (data?: unknown) => {
      if (win && !win.isDestroyed()) win.webContents.send('events', ev, typeof data === 'string' ? data : undefined);
    });
  }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 800, minWidth: 380, minHeight: 600, backgroundColor: '#102a43', autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      contextIsolation: true, sandbox: true, nodeIntegration: false,
      additionalArguments: [`--app-version=${app.getVersion()}`],
    },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(`${ORIGIN}/`)) e.preventDefault(); });
  win.on('closed', () => { win = null; connectEvents(null); });
  void win.loadURL(`${ORIGIN}/`);
}

// --- Impression et enregistrement des documents ---
async function printPage(printer: string) {
  if (!win) return 'Fenêtre fermée.';
  const target = win.webContents;
  if (!(await target.getPrintersAsync()).some((p) => p.name === printer)) return 'Imprimante introuvable. Vérifiez son branchement.';
  return new Promise<string>((done) => {
    target.print({ silent: true, deviceName: printer, pageSize: 'A4', margins: { marginType: 'none' } },
      (ok, reason) => done(ok ? '' : reason || "L'imprimante n'a pas accepté le document."));
  });
}

async function savePdf(name: string, data: ArrayBuffer) {
  const { filePath } = await dialog.showSaveDialog(win!, {
    title: 'Enregistrer le PDF', defaultPath: join(app.getPath('desktop'), name.replace(/[<>:"/\\|?*]/g, '-')),
    filters: [{ name: 'PDF', extensions: ['pdf'] }],
  });
  if (!filePath) return null;
  await writeFile(filePath, Buffer.from(data));
  return filePath;
}

// --- Mises à jour par GitHub Releases. Sans Internet, le logiciel continue normalement. ---
type UpdateState = { status: 'unavailable' | 'idle' | 'checking' | 'none' | 'downloading' | 'ready' | 'error'; version?: string; percent?: number };
let update: UpdateState = { status: 'unavailable' };
function setUpdate(state: UpdateState) {
  update = state;
  if (win && !win.isDestroyed()) win.webContents.send('update', state);
}
function checkUpdates() {
  if (['unavailable', 'checking', 'downloading', 'ready'].includes(update.status)) return;
  autoUpdater.checkForUpdates().catch(() => {}); // l'échec est signalé par l'événement « error »
}
/** La base est arrêtée avant l'installation : ses fichiers font partie de ceux à remplacer. */
async function installUpdate() {
  if (update.status !== 'ready') return;
  quitting = true;
  await stopServer();
  autoUpdater.quitAndInstall(true, true);
}

function startUpdates() {
  const testConfig = process.env.DAP_UPDATE_CONFIG;
  if (!app.isPackaged && !testConfig) return;
  if (testConfig) {
    autoUpdater.updateConfigPath = testConfig;
    autoUpdater.forceDevUpdateConfig = true;
  }
  update = { status: 'idle' };
  autoUpdater.on('checking-for-update', () => setUpdate({ status: 'checking' }));
  autoUpdater.on('update-not-available', () => setUpdate({ status: 'none' }));
  autoUpdater.on('update-available', (i) => setUpdate({ status: 'downloading', version: i.version, percent: 0 }));
  autoUpdater.on('download-progress', (p) => setUpdate({ ...update, status: 'downloading', percent: Math.round(p.percent) }));
  autoUpdater.on('error', (e) => {
    console.warn('Mise à jour impossible :', e.message);
    setUpdate({ status: 'error' });
  });
  autoUpdater.on('update-downloaded', async ({ version }) => {
    setUpdate({ status: 'ready', version });
    const { response } = await dialog.showMessageBox({
      type: 'info', title: 'Mise à jour', message: `La version ${version} est prête.`,
      detail: "Terminez votre saisie avant de redémarrer. Sinon, elle s'installera à la fermeture du logiciel.",
      buttons: ['Redémarrer maintenant', 'Plus tard'], defaultId: 1, cancelId: 1,
    });
    if (response === 0) await installUpdate();
  });
  checkUpdates();
  setInterval(checkUpdates, 4 * 3600_000);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', showWindow);
  app.on('window-all-closed', () => { if (!isServer) app.quit(); });
  // Base de données arrêtée proprement avant de quitter, y compris pour une mise à jour
  app.on('will-quit', (e) => {
    quitting = true;
    if (!child) return;
    e.preventDefault();
    void stopServer().then(() => app.quit());
  });
  void app.whenReady().then(() => {
    loadServer();
    protocol.handle('app', handle);
    ipcMain.handle('server:get', () => server);
    ipcMain.handle('server:set', (_, url: unknown) => setServer(String(url)));
    ipcMain.handle('server:start-local', startLocalServer);
    ipcMain.handle('print:list', async () => (await win?.webContents.getPrintersAsync() ?? []).map((p) => ({
      name: p.name, label: p.displayName || p.name, isDefault: !!(p as { isDefault?: boolean }).isDefault,
    })));
    ipcMain.handle('print:page', (_, printer: unknown) => printPage(String(printer)));
    ipcMain.handle('pdf:save', (_, name: unknown, data: ArrayBuffer) => savePdf(String(name), data));
    ipcMain.handle('update:get', () => update);
    ipcMain.on('update:check', checkUpdates);
    ipcMain.on('update:install', () => void installUpdate());
    ipcMain.on('events:connect', (_, token: string | null) => connectEvents(token));
    if (isServer) {
      enableServerMode();
      startServer().catch((e) => dialog.showErrorBox('Serveur du magasin', e.message));
    }
    if (!process.argv.includes('--hidden')) createWindow();
    startUpdates();
  });
}
