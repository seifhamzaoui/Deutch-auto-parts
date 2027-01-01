// npm run demo : démonstration avec des données fictives, séparée des vraies données (http://127.0.0.1:3100).
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildServer, root, startServer } from './common.mjs';

const dir = join(root, '.data/demo');
const access = join(dir, 'acces.json');
const base = 'http://127.0.0.1:3100/api';
mkdirSync(dir, { recursive: true });
await buildServer();
const server = startServer({ DAP_DATA_DIR: dir, PORT: '3100', DAP_PG_PORT: '5434' });
await server.ready;
const stop = async () => { await server.stop(); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

let token;
const post = async (path, body) => {
  const r = await fetch(base + path, {
    method: 'POST', headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) }, body: JSON.stringify(body),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`${path} : ${text}`);
  return text && JSON.parse(text);
};
const get = async (path) => (await fetch(base + path, { headers: { authorization: `Bearer ${token}` } })).json();

if ((await get('/info')).needsSetup) {
  const pass = () => randomBytes(9).toString('base64url');
  const accounts = { proprietaire: { username: 'demo-patron', password: pass() }, employe: { username: 'demo', password: pass() } };
  writeFileSync(access, JSON.stringify(accounts, null, 2));
  token = (await post('/setup', { ...accounts.proprietaire, fullName: 'Patron Démo' })).token;
  await post('/users', {
    ...accounts.employe, fullName: 'Employé Démo',
    permissions: ['STOCK_VIEW', 'STOCK_EDIT', 'PURCHASE_PRICES_VIEW', 'PURCHASES', 'SALES', 'CLIENTS', 'CREDITS', 'INVOICES'],
  });
  const part = (designation, brand, compatibleVehicles, oem, ref, quantity, unitPrice, salePrice, location) => ({
    designation, brand, compatibleVehicles, quantity, unitPrice, salePrice, location,
    references: [{ type: 'OEM', value: oem }, { type: 'MANUFACTURER', value: ref }],
  });
  await post('/purchases', { requestId: randomUUID(), supplier: 'Fournisseur Démo Alger', supplierInvoice: 'DEMO-001', settlement: 'Comptant', transportTotal: 9000, lines: [
    part('Pompe à eau', 'Pierburg', 'Mercedes OM651', 'DEMO-651-200', 'PB-DEMO-01', 8, 9000, 12500, 'Rayon A - Étagère 2'),
    part('Filtre à huile', 'Mahle', 'VW Golf 7, Audi A3', 'DEMO-115-562', 'OX-DEMO-02', 40, 550, 900, 'Rayon B - Étagère 1'),
    part('Bras de suspension', 'Febi', 'Audi A4 B8', 'DEMO-407-151', 'FB-DEMO-03', 6, 4500, 6800, 'Rayon C - Étagère 3'),
    part('Disque de frein avant', 'Brembo', 'Seat Leon, Skoda Octavia', 'DEMO-615-301', 'BR-DEMO-04', 12, 5200, 7500, 'Rayon C - Étagère 1'),
    part('Courroie accessoire', 'Contitech', 'VW Passat 2.0 TDI', 'DEMO-903-137', 'CT-DEMO-05', 15, 1400, 2200, 'Rayon A - Étagère 4'),
    part('Bougie de préchauffage', 'Beru', 'Mercedes OM646', 'DEMO-159-600', 'BE-DEMO-06', 24, 1100, 1800, 'Rayon B - Étagère 3'),
  ] });
  const products = (await get('/products')).rows;
  const line = (name, quantity) => { const p = products.find((x) => x.designation === name); return { productId: p.id, quantity, unitPrice: Number(p.salePrice) }; };
  const client = (name) => ({ name, address: 'Oran', phone: '0500 00 00 00', observation: 'Client fictif' });
  const sale = (o) => post('/sales', { requestId: randomUUID(), type: 'STANDARD', observation: '', discount: 0, ...o });
  await post('/journal/open', { date: new Intl.DateTimeFormat('sv-SE', { timeZone: 'Africa/Algiers' }).format(new Date()), openingFund: 3000 });
  await sale({ client: client('Client Démo A'), paid: 14300, lines: [line('Pompe à eau', 1), line('Filtre à huile', 2)] });
  const s = await sale({ client: client('Client Démo B'), paid: 5000, lines: [line('Disque de frein avant', 2)] });
  await sale({ client: client('Garage Démo'), type: 'WORKSHOP', vin: 'WDDDEMO0000000001', labor: 1500, paid: 8300, observation: 'Montage atelier', lines: [line('Bras de suspension', 1)] });
  await post(`/clients/${s.client.id}/payments`, { requestId: randomUUID(), amount: 4000, observation: 'Premier versement' });
  await post('/journal/cash-outs', { amount: 500, reason: 'Transport', observation: '' });
}
console.log(existsSync(access) ? readFileSync(access, 'utf8') : '');
console.log('DEMO READY http://127.0.0.1:3100');
