// Cahier des charges complémentaire (0.5.0) : chaque test porte le numéro du point vérifié.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { PrismaClient } from '@prisma/client';

const base = process.env.TEST_URL;
const db = new PrismaClient();
test.after(() => db.$disconnect());
let owner, seller;
const api = async (method, path, body, token = owner) => {
  const r = await fetch(`${base}/api${path}`, {
    method, headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) }, body: body && JSON.stringify(body),
  });
  const text = await r.text();
  return { status: r.status, data: text ? JSON.parse(text) : null };
};
const ok = async (...a) => {
  const r = await api(...a);
  assert.ok(r.status < 300, `${a[0]} ${a[1]} -> ${r.status} ${JSON.stringify(r.data)}`);
  return r.data;
};
const refused = async (status, ...a) => {
  const r = await api(...a);
  assert.equal(r.status, status, `${a[0]} ${a[1]} -> ${JSON.stringify(r.data)}`);
  return r.data.message;
};
const P = 'motdepasse1';
const dayAt = (n) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Africa/Algiers' }).format(new Date(Date.now() + n * 86400_000));
const today = dayAt(0);
const line = (o) => ({ designation: 'X', brand: '', compatibleVehicles: '', references: [], location: '', quantity: 1, unitPrice: 0, salePrice: 0, ...o });
const buy = (supplier, lines, o = {}) =>
  ok('POST', '/purchases', { requestId: randomUUID(), supplier, settlement: 'Comptant', transportTotal: 0, ...o, lines: lines.map(line) });
const editBuy = (p, change = {}, each = (l) => l) => ({
  supplier: p.supplier, supplierInvoice: p.supplierInvoice ?? '', settlement: p.settlement, settlementNote: p.settlementNote, transportTotal: +p.transportTotal,
  lines: p.lines.map(({ unitTransport, finalUnitPrice, ...l }) => each({ ...l, unitPrice: +l.unitPrice, salePrice: +l.salePrice })), ...change,
});
const product = (id) => db.product.findUnique({ where: { id } });
const client = async (name) => (await ok('POST', '/clients', { name, address: '', phone: '', observation: '' })).id;
const sell = (o) => ok('POST', '/sales', { requestId: randomUUID(), type: 'STANDARD', observation: '', discount: 0, paid: 0, ...o });
const editSale = (s, o = {}) => ({
  type: s.type, clientId: s.client.id, vin: s.vin ?? undefined, observation: s.observation, discount: +s.discount, labor: +s.labor, paid: +s.paid,
  paymentMethod: s.paymentMethod, date: today, lines: s.lines.map((l) => ({ id: l.id, productId: l.productId, quantity: l.quantity, unitPrice: +l.unitPrice })), ...o,
});
const account = async (id) => ok('GET', `/clients/${id}`);
const balance = async (id) => +(await account(id)).totals.balance;
const journal = () => ok('GET', `/journal/day/${today}`);
const profitOf = async (id) => {
  const x = await db.sale.findUnique({ where: { id }, include: { lines: true } });
  return +(x.total - x.labor - x.lines.reduce((n, l) => n + l.unitCost * l.quantity, 0)).toFixed(2);
};
const pay = (id, amount) => ok('POST', `/clients/${id}/payments`, { requestId: randomUUID(), amount, observation: '' });
const consistent = async () => {
  for (const p of await db.product.findMany({ include: { movements: true } })) {
    assert.equal(p.movements.reduce((n, m) => n + m.quantity, 0), p.quantity, p.designation);
  }
};

test('préparation', async () => {
  owner = (await ok('POST', '/setup', { username: 'patron', fullName: 'Patron', password: P }, null)).token;
  await ok('POST', '/users', { username: 'vendeur', fullName: 'Vendeur', password: P, permissions: ['SALES', 'STOCK_VIEW', 'STOCK_EDIT'] });
  seller = (await ok('POST', '/login', { username: 'vendeur', password: P }, null)).token;
  await refused(409, 'POST', '/products/unlock', { pin: '4321' }, seller); // pas encore de code
  await ok('POST', '/settings/stock-pin', { pin: '4321', password: P });
  await ok('POST', '/pin/unlock', { pin: '4321' });
});

const part = async (designation, quantity, unitPrice, salePrice, o) => (await buy('F', [{ designation, quantity, unitPrice, salePrice, ...o }])).lines[0].productId;
const names = async (path) => (await ok('GET', path)).rows.map((p) => p.designation);
const totals = async () => { const j = await journal(); return { ...Object.fromEntries(Object.entries(j.totals).map(([k, v]) => [k, +v])), cash: +j.theoreticalCash }; };
const gap = (a, b, keys) => keys.map((k) => +(b[k] - a[k]).toFixed(2));

test('1. main-d’œuvre : 50 000 + 10 000 de pièces et 5 000 de main-d’œuvre, caisse à 60 000', async () => {
  const id = await part('Culasse', 5, 30000, 50000);
  const a = await totals();
  const c = await client('Garage 1');
  await sell({ clientId: c, paid: 50000, lines: [{ productId: id, quantity: 1, unitPrice: 50000 }] });
  const s = await sell({ clientId: c, type: 'WORKSHOP', labor: 5000, paid: 15000, observation: 'Montage', lines: [{ productId: id, quantity: 1, unitPrice: 10000 }] });
  const b = await totals();
  assert.deepEqual(gap(a, b, ['sales', 'labor', 'cashCollected', 'cash']), [60000, 5000, 60000, 60000]);
  const row = (await journal()).labor.find((l) => l.id === s.id);
  assert.deepEqual([row.invoiceNo, row.observation, +row.amount, +row.paid], [s.invoiceNo, 'Montage', 5000, 5000]);
});

test('3. vente atelier sans VIN', async () => {
  const id = await part('Joint', 5, 10, 20);
  const s = await sell({ clientId: await client('Sans VIN'), type: 'WORKSHOP', vin: '', paid: 20, lines: [{ productId: id, quantity: 1, unitPrice: 20 }] });
  assert.equal(s.vin, null);
  await refused(400, 'GET', '/sales/vehicles?vin=');
});

test('4. un dossier par VIN, factures indépendantes', async () => {
  const id = await part('Filtre VIN', 9, 10, 100);
  const c = await client('Dossier');
  for (const [vin, quantity] of [['WDB1111111', 1], ['WDB1111111', 2], ['WDB1222222', 3]]) {
    await sell({ type: 'WORKSHOP', vin, clientId: c, lines: [{ productId: id, quantity, unitPrice: 100 }] });
  }
  assert.deepEqual((await ok('GET', '/sales/vehicles?vin=wdb1')).map((v) => [v.vin, v.invoices]).sort(), [['WDB1111111', 2], ['WDB1222222', 1]]);
  assert.deepEqual((await ok('GET', '/sales/vehicle/WDB1111111')).map((s) => [+s.total, s.lines.length]), [[200, 1], [100, 1]]);
  await refused(404, 'GET', '/sales/vehicle/WDB');
});

test('5. stock négatif : 0, vente de 1, puis achat de 5 donne 4 ; coût repris de l’achat', async () => {
  const id = (await ok('POST', '/products', { designation: 'Négatif', brand: 'N', compatibleVehicles: '', references: [], salePrice: 100, location: '', quantity: 0 })).id;
  const s = await sell({ clientId: await client('Négatif'), paid: 100, lines: [{ productId: id, quantity: 1, unitPrice: 100 }] });
  assert.equal((await product(id)).quantity, -1);
  await buy('F', [{ productId: id, designation: 'Négatif', brand: 'N', quantity: 5, unitPrice: 60, salePrice: 100 }]);
  assert.deepEqual([(await product(id)).quantity, await profitOf(s.id)], [4, 40]);
  await consistent();
});

test('6. retour modifié : stock, dette, remboursement ; refus au-delà de la vente', async () => {
  const id = await part('Retour', 10, 50, 100);
  const c = await client('Retour');
  const s = await sell({ clientId: c, paid: 300, lines: [{ productId: id, quantity: 5, unitPrice: 100 }] });
  const saleLineId = s.lines[0].id;
  const body = (quantity, refunded) => ({ lines: [{ saleLineId, quantity }], refunded, reason: 'Défaut' });
  const r = (await ok('POST', `/sales/${s.id}/returns`, body(1, 0))).returns[0];
  assert.deepEqual([(await product(id)).quantity, await balance(c)], [6, 100]);
  const a = await totals();
  const m = await ok('PUT', `/sales/${s.id}/returns/${r.id}`, body(3, 100));
  assert.deepEqual([(await product(id)).quantity, await balance(c), m.returns.length, +m.returns[0].amount], [8, 0, 1, 300]);
  assert.deepEqual(gap(a, await totals(), ['returns', 'refunds', 'cash']), [200, 100, -100]);
  await refused(409, 'PUT', `/sales/${s.id}/returns/${r.id}`, body(6, 0));
  await refused(409, 'PUT', `/sales/${s.id}/returns/${r.id}`, body(3, 101));
  await refused(404, 'PUT', `/sales/${s.id}/returns/999999`, body(1, 0));
  await ok('PUT', `/sales/${s.id}/returns/${r.id}`, body(2, 0));
  assert.deepEqual([(await product(id)).quantity, await balance(c)], [7, 0]);
  await consistent();
});

test('8 et 9. versement sur une facture précise ou général ; factures impayées', async () => {
  const id = await part('Versement', 10, 50, 1000);
  const c = await client('Versement');
  const bill = () => sell({ clientId: c, lines: [{ productId: id, quantity: 1, unitPrice: 1000 }] });
  const [s1, s2, s3] = [await bill(), await bill(), await bill()];
  const give = (o) => ['POST', `/clients/${c}/payments`, { requestId: randomUUID(), observation: '', ...o }];
  const left = async () => { const d = await account(c); return [s1, s2, s3].map((s) => +d.sales.find((x) => x.id === s.id).remaining); };
  await ok(...give({ amount: 400, saleId: s2.id }));
  assert.deepEqual(await left(), [1000, 600, 1000]);
  await refused(409, ...give({ amount: 601, saleId: s2.id }));
  await ok(...give({ amount: 1100 })); // général : la plus ancienne d'abord
  assert.deepEqual(await left(), [0, 500, 1000]);
  const other = await client('Autre');
  await refused(404, 'POST', `/clients/${other}/payments`, { requestId: randomUUID(), observation: '', amount: 1, saleId: s2.id }).catch((e) => assert.match(e.message, /409|dette/));
  await ok(...give({ amount: 1000, saleId: s3.id }));
  const d = await account(c);
  assert.deepEqual([await left(), +d.totals.balance, d.payments[0].invoiceNo, d.payments[1].invoiceNo], [[0, 500, 0], 500, s3.invoiceNo, null]);
  for (const s of d.sales) assert.equal(+s.total - +s.returned - +s.paid, +s.remaining);
  // Même reste partout : fiche client, liste des factures, facture
  assert.equal(+(await ok('GET', '/sales')).rows.find((x) => x.id === s2.id).remaining, 500);
  assert.equal(+(await ok('GET', `/sales/${s2.id}`)).due, 500);
  // Le client d'une facture ayant un versement rattaché ne change plus
  await refused(409, 'PUT', `/sales/${s2.id}`, editSale(s2, { clientId: other }));
  await refused(409, 'PUT', `/sales/${s2.id}`, editSale(s2, { paid: 700 }));
});

test('10 et 11. achats : comptant, versement (100 000 − 30 000 = 70 000), crédit ; comptes clients intacts', async () => {
  const world = async () => JSON.stringify([await ok('GET', '/clients/credits'), (await journal()).totals, (await ok('GET', '/dashboard')).debtors]);
  const before = await world();
  const lines = [{ designation: 'Boîte', quantity: 10, unitPrice: 10000, salePrice: 15000 }];
  const post = (o) => ['POST', '/purchases', { requestId: randomUUID(), supplier: 'Dette SARL', transportTotal: 900, lines: lines.map(line), ...o }];
  await refused(400, ...post({}));
  await refused(400, ...post({ settlement: 'Versement' }));
  await refused(400, ...post({ settlement: 'Versement', paid: 100001 }));
  const v = await ok(...post({ settlement: 'Versement', paid: 30000, settlementNote: 'Chèque 12', supplierInvoice: 'V-1' }));
  assert.deepEqual([v.settlement, +v.paid, +v.remaining, v.settlementNote], ['Versement', 30000, 70000, 'Chèque 12']);
  const k = await ok(...post({ settlement: 'Crédit' }));
  const q = await ok(...post({ settlement: 'Comptant' }));
  assert.deepEqual([+k.remaining, +q.remaining], [100000, 0]);
  const debt = async () => +(await ok('GET', '/purchases/debt')).total;
  assert.equal(await debt(), 170000);
  const sid = v.supplierId;
  const give = (o) => ['POST', `/purchases/suppliers/${sid}/payments`, { requestId: randomUUID(), observation: '', ...o }];
  await refused(409, ...give({ amount: 70001, purchaseId: v.id }));
  await ok(...give({ amount: 20000, purchaseId: v.id, observation: 'Solde partiel' }));
  await ok(...give({ amount: 60000 })); // général : solde d'abord la plus ancienne
  const rest = async () => Object.fromEntries((await ok('GET', `/purchases?supplier=${sid}`)).rows.map((r) => [r.id, +r.remaining]));
  assert.deepEqual(await rest(), { [v.id]: 0, [k.id]: 90000, [q.id]: 0 });
  assert.deepEqual((await ok('GET', `/purchases?supplier=${sid}&unpaid=1`)).rows.map((r) => r.id), [k.id]);
  await refused(409, ...give({ amount: 90001 }));
  await refused(409, 'DELETE', `/purchases/${v.id}`);
  const s = await ok('GET', `/purchases/suppliers/${sid}`);
  assert.deepEqual([+s.balance, +s.paid, s.payments.length, s.payments[1].invoiceNo], [90000, 210000, 2, 'V-1']);
  await ok('DELETE', `/purchases/payments/${s.payments[0].id}`);
  await ok('DELETE', `/purchases/payments/${s.payments[1].id}`);
  assert.equal(await debt(), 170000);
  // Mode corrigé après coup
  const m = await ok('PUT', `/purchases/${k.id}`, editBuy(k, { settlement: 'Comptant' }));
  assert.deepEqual([+m.remaining, await debt()], [0, 70000]);
  assert.equal(await world(), before);
  await refused(403, 'GET', '/purchases/debt', undefined, seller);
});

test('12. tri du stock par désignation et par marque, sans marque à la fin', async () => {
  for (const [designation, brand] of [['ZZT écrou', 'Valeo'], ['zzt Arbre', ''], ['ZZT Écran', 'bosch'], ['ZZT Filtre', 'Élring']]) await part(designation, 1, 1, 2, { brand });
  assert.deepEqual(await names('/products?q=zzt&sort=designation'), ['zzt Arbre', 'ZZT Écran', 'ZZT écrou', 'ZZT Filtre']);
  assert.deepEqual(await names('/products?q=zzt&sort=brand'), ['ZZT Écran', 'ZZT Filtre', 'ZZT écrou', 'zzt Arbre']);
});

test('14. article supprimé avec le code PIN ; factures conservées ; impression du stock', async () => {
  const id = await part('À supprimer', 3, 10, 20);
  const s = await sell({ clientId: await client('Suppr'), paid: 20, lines: [{ productId: id, quantity: 1, unitPrice: 20 }] });
  await refused(400, 'POST', `/products/${id}/delete`, { pin: '0000' }, seller);
  assert.equal((await names('/products?q=supprimer')).length, 1);
  await ok('POST', `/products/${id}/delete`, { pin: '4321' }, seller);
  assert.equal((await names('/products?q=supprimer')).length, 0);
  await refused(404, 'POST', `/products/${id}/delete`, { pin: '4321' }, seller);
  assert.equal((await ok('GET', `/sales/${s.id}`)).lines[0].designation, 'À supprimer');
  const empty = await ok('POST', '/products', { designation: 'Vide', brand: '', compatibleVehicles: '', references: [], salePrice: 1, location: '', quantity: 0 });
  const all = await ok('GET', '/products/print?sort=designation');
  const some = await ok('GET', '/products/print?available=1&sort=brand');
  assert.ok(all.some((p) => p.id === empty.id) && !all.some((p) => p.id === id));
  assert.ok(some.length && some.every((p) => p.quantity > 0) && !some.some((p) => p.id === empty.id));
  await consistent();
});

test('15. carte : ventes et versements comptés à part, hors caisse théorique', async () => {
  const id = await part('Carte', 9, 10, 1000);
  const c = await client('Carte');
  const a = await totals();
  const lines = [{ productId: id, quantity: 1, unitPrice: 1000 }];
  const s = await sell({ clientId: c, paid: 600, paymentMethod: 'Carte', lines });
  await sell({ clientId: c, paid: 1000, lines });
  const p = await ok('POST', `/clients/${c}/payments`, { requestId: randomUUID(), amount: 300, paymentMethod: 'Carte', observation: '', saleId: s.id });
  await pay(c, 100);
  let b = await totals();
  assert.deepEqual(gap(a, b, ['sales', 'card', 'cashCollected', 'cash']), [2000, 900, 1100, 1100]);
  assert.deepEqual((await journal()).cards.filter((x) => x.client === 'Carte').map((x) => [x.origin, x.invoiceNo, +x.amount]), [['Vente', s.invoiceNo, 600], ['Versement', s.invoiceNo, 300]]);
  await ok('PATCH', `/clients/payments/${p.id}`, { amount: 300, date: today, paymentMethod: 'Espèces', observation: '' });
  b = await totals();
  assert.deepEqual(gap(a, b, ['card', 'cash']), [600, 1400]);
});

test('16, 17 et 18. observation dans les listes ; historique ouvert au vendeur', async () => {
  const id = await part('Historique', 5, 10, 20);
  const c = await client('Observation');
  const s = await sell({ clientId: c, observation: 'À livrer', paid: 5, lines: [{ productId: id, quantity: 1, unitPrice: 20 }] });
  const row = (await ok('GET', '/sales')).rows.find((x) => x.id === s.id);
  assert.deepEqual([row.observation, +row.total, +row.paid, +row.remaining], ['À livrer', 20, 5, 15]);
  assert.equal((await account(c)).sales[0].observation, 'À livrer');
  await ok('POST', '/users', { username: 'caisse', fullName: 'Caisse', password: P, permissions: ['SALES'] });
  const token = (await ok('POST', '/login', { username: 'caisse', password: P }, null)).token;
  const h = await ok('GET', `/products/${id}/history`, undefined, token);
  assert.equal(h.sales.length, 1);
  assert.ok(!JSON.stringify(h.purchases).includes('unitPrice'));
});

test('mise à jour : anciens achats considérés réglés, code des Bénéfices repris', async () => {
  const x = await buy('Ancien', [{ designation: 'Ancien', quantity: 2, unitPrice: 500 }], { settlement: 'Crédit' });
  await db.purchase.update({ where: { id: x.id }, data: { settlement: 'Comptant' } }); // état d'une facture d'avant la 0.5.0
  await db.$executeRaw`SELECT upgrade_settlements()`;
  assert.equal(+(await ok('GET', `/purchases/${x.id}`)).remaining, 0);
  await ok('POST', '/pin/unlock', { pin: '4321' }); // le code du stock reste prioritaire
});
