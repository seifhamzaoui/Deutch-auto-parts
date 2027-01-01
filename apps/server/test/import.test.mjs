// Import d'un fichier .dapimport : données fictives.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { PrismaClient } from '@prisma/client';

const base = process.env.TEST_URL;
const db = new PrismaClient();
test.after(() => db.$disconnect());
const P = 'motdepassé1';
let owner, seller;
const api = async (method, path, body, token = owner) => {
  const r = await fetch(`${base}/api${path}`, {
    method, headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) }, body: body && JSON.stringify(body),
  });
  const text = await r.text();
  assert.ok(r.status < 300, `${method} ${path} -> ${r.status} ${text}`);
  return text ? JSON.parse(text) : null;
};
const send = async (data, { password = P, token = owner } = {}) => {
  const r = await fetch(`${base}/api/import`, {
    method: 'POST', headers: { 'content-type': 'application/octet-stream', authorization: `Bearer ${token}`, 'x-password': encodeURIComponent(password) }, body: data,
  });
  return { status: r.status, data: await r.json() };
};

const d = '2026-05-04T10:00:00.000Z';
const tables = () => ({
  Supplier: [{ id: 1, name: 'Ancien fournisseur', phone: '', address: '' }],
  Client: [{ id: 1, name: 'Ancien client', address: '', phone: '', observation: '', createdAt: d }],
  Product: [{
    id: 7, designation: 'Filtre importé', compatibleVehicles: '', brand: 'Mann', quantity: -1, purchasePrice: 500, finalPurchasePrice: 500, salePrice: 900,
    location: 'A-1', searchText: 'filtre importe | mann |  | hu-7 | hu7', archived: false, createdAt: d, updatedAt: d,
  }],
  ProductReference: [{ id: 1, productId: 7, type: 'MANUFACTURER', value: 'HU-7', normalized: 'HU7' }],
  Purchase: [{ id: 3, supplierId: 1, supplierInvoice: '0001/2026', date: d, transportTotal: 0, transportUnallocated: 0, settlement: 'Crédit', paidAtPurchase: 0, settlementNote: '' }],
  PurchaseLine: [{ id: 1, purchaseId: 3, productId: 7, quantity: 2, unitPrice: 500, unitTransport: 0, finalUnitPrice: 500, salePrice: 900 }],
  Sale: [{
    id: 9, invoiceNo: '00001/2026', type: 'STANDARD', date: d, clientId: 1, plate: null, vin: null, observation: '', discount: 0, labor: 0, total: 2700,
    paymentMethod: 'Espèces', paidAtSale: 700, dueDate: null,
  }],
  SaleLine: [{ id: 1, saleId: 9, productId: 7, designation: 'Filtre importé', reference: 'HU-7', quantity: 3, unitPrice: 900, unitCost: 500 }],
  Payment: [{ id: 1, clientId: 1, date: d, amount: 500, observation: 'Observation', saleId: null, paymentMethod: 'Espèces' }],
  StockMovement: [
    { id: 1, productId: 7, type: 'PURCHASE', quantity: 2, quantityAfter: 2, sourceId: 3, reason: null, createdAt: d },
    { id: 2, productId: 7, type: 'SALE', quantity: -3, quantityAfter: -1, sourceId: 9, reason: '00001/2026', createdAt: d },
  ],
});
const pack = (t, head = {}) => gzipSync([
  JSON.stringify({ format: 'deutsch-auto-parts-import', schema: '0005_reglements', ...head }),
  ...Object.entries(t).flatMap(([table, rows]) => [JSON.stringify({ table, rows: rows.length }), ...rows.map((r) => JSON.stringify(r))]),
  JSON.stringify({ end: true }),
].join('\n'));

test('préparation', async () => {
  owner = (await api('POST', '/setup', { username: 'patron', fullName: 'Patron', password: P }, null)).token;
  await api('POST', '/users', { username: 'vendeur', fullName: 'Vendeur', password: P, permissions: ['SALES', 'STOCK_EDIT'] });
  seller = (await api('POST', '/login', { username: 'vendeur', password: P }, null)).token;
  await api('POST', '/products', { designation: 'Article actuel', brand: '', compatibleVehicles: '', references: [], location: '', quantity: 4, purchasePrice: 10, salePrice: 20 });
  await api('PUT', '/settings/shop', { name: 'Mon magasin', address: '', phone: '', legal: '', footer: '', formula: '', logo: '' });
});

test('les fichiers refusés ne changent rien', async () => {
  const bad = tables();
  bad.Sale[0].paidAtSale = 9999;
  const orphan = tables();
  orphan.SaleLine[0].productId = 555;
  for (const [data, options, status] of [
    [pack(tables()), { password: 'faux' }, 400], [pack(tables()), { token: seller }, 403], [Buffer.from('bonjour'), {}, 400],
    [pack(tables()).subarray(0, 300), {}, 400], [pack({ User: [{ id: 99 }] }), {}, 400], [pack(tables(), { schema: '0099_futur' }), {}, 400],
    [pack(bad), {}, 400], [pack(orphan), {}, 400],
  ]) assert.equal((await send(data, options)).status, status);
  assert.deepEqual((await db.product.findMany()).map((p) => p.designation), ['Article actuel']);
});

test('import : données remplacées, comptes et paramètres conservés', async () => {
  const r = await send(pack(tables()));
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.counts.Sale, 1);
  assert.match(r.data.backup, /-avantimport\.dapbackup$/);
  assert.ok((await api('GET', '/backups')).files.some((f) => f.name === r.data.backup));
  assert.equal((await api('GET', '/settings/shop')).name, 'Mon magasin');
  assert.equal(await db.user.count(), 2);

  const { rows } = await api('GET', '/products?q=hu7');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].quantity, -1);
  const sale = await db.sale.findFirst({ include: { lines: true, user: true } });
  assert.equal(sale.user.username, 'patron');
  assert.equal(sale.lines[0].costPurchaseId, 3); // le prix de revient suivra une correction de l'achat
  assert.equal(+(await api('GET', '/clients/1')).totals.balance, 1500);
  assert.equal(+(await api('GET', '/purchases/debt')).total, 1000);
});

test('le travail continue après un import, et un nouvel import ne crée pas de doublons', async () => {
  const s = await api('POST', '/sales', { requestId: randomUUID(), type: 'STANDARD', clientId: 1, observation: '', discount: 0, paid: 900, lines: [{ productId: 7, quantity: 1, unitPrice: 900 }] });
  assert.equal(s.id, 10);
  assert.equal(s.invoiceNo, 'FAC-001');
  assert.equal((await send(pack(tables()))).status, 200);
  assert.equal(await db.sale.count(), 1);
  assert.equal(await db.product.count(), 1);
});
