import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { PrismaClient } from '@prisma/client';

const base = process.env.TEST_URL;
const db = new PrismaClient();
test.after(() => db.$disconnect());
let owner, seller, sellerId;
const api = async (method, path, body, token = owner) => {
  const r = await fetch(`${base}/api${path}`, {
    method, headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  const text = await r.text();
  return { status: r.status, data: text ? JSON.parse(text) : null };
};
const ok = async (...a) => {
  const r = await api(...a);
  assert.ok(r.status < 300, `${a[0]} ${a[1]} -> ${r.status} ${JSON.stringify(r.data)}`);
  return r.data;
};
const P = 'motdepasse1';
const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Africa/Algiers' }).format(new Date());
const line = (o) => ({ designation: 'X', brand: '', compatibleVehicles: '', references: [], location: '', quantity: 1, unitPrice: 0, salePrice: 0, ...o });
const ref = (value, type = 'OEM') => ({ type, value });
const buy = (lines, transportTotal = 0, o = {}) =>
  ({ requestId: randomUUID(), supplier: 'Fournisseur A', settlement: 'Comptant', transportTotal, lines: lines.map(line), ...o });
const sale = (o) => ({ requestId: randomUUID(), type: 'STANDARD', observation: '', discount: 0, paid: 0, ...o });
const find = async (q, token) => (await ok('GET', `/products?q=${encodeURIComponent(q)}`, undefined, token)).rows;
const newClient = (name) => ok('POST', '/clients', { name, address: '', phone: '', observation: '' });
const stock = async (designation, quantity, cost, price) =>
  (await ok('POST', '/purchases', buy([{ designation, quantity, unitPrice: cost, salePrice: price }])), (await find(designation))[0]);

test('préparation', async () => {
  owner = (await ok('POST', '/setup', { username: 'patron', fullName: 'Patron', password: P }, null)).token;
  sellerId = (await ok('POST', '/users', { username: 'vendeur', fullName: 'Vendeur', password: P, permissions: ['SALES', 'STOCK_VIEW'] })).id;
  seller = (await ok('POST', '/login', { username: 'vendeur', password: P }, null)).token;
});

test('transport : exemple du cahier des charges (10 000 DA, seuil 600 DA)', async () => {
  const r = await ok('POST', '/purchases', buy([
    { designation: 'Filtre A', quantity: 20, unitPrice: 500 }, { designation: 'Pompe B', quantity: 30, unitPrice: 1500 },
    { designation: 'Courroie C', quantity: 70, unitPrice: 800 },
  ], 10000));
  assert.deepEqual(r.lines.map((l) => [+l.unitTransport, +l.finalUnitPrice]).sort((a, b) => a[1] - b[1]), [[0, 500], [100, 900], [100, 1600]]);
  assert.equal(+r.transportUnallocated, 0);
});

test('transport : 600 DA exclu, aucune pièce éligible signalée, arrondi sans perte', async () => {
  const a = await ok('POST', '/purchases', buy([{ designation: 'Joint 600', quantity: 3, unitPrice: 600 }], 1000));
  assert.deepEqual([+a.lines[0].unitTransport, +a.transportUnallocated], [0, 1000]);
  const b = await ok('POST', '/purchases', buy([{ designation: 'Bras 601', quantity: 3, unitPrice: 600.01 }], 1000));
  assert.deepEqual([+b.lines[0].unitTransport, +b.transportUnallocated], [333.33, 0.01]);
});

test('références multiples, doublons et prix : une seule fiche, historique conservé', async () => {
  await ok('POST', '/purchases', buy([{
    designation: 'Pompe à eau', brand: 'Pierburg', compatibleVehicles: 'Mercedes OM651', location: 'Rayon A - Étagère 2',
    references: [ref('A651 200 13 01'), ref('06A-115-561 B'), ref('7.02851', 'MANUFACTURER')], quantity: 5, unitPrice: 9000, salePrice: 12000,
  }]));
  // Même pièce saisie sans l'avoir choisie dans le stock, avec une nouvelle référence et un prix plus bas
  await ok('POST', '/purchases', buy([{
    designation: 'POMPE EAU', brand: 'pierburg', references: [ref('a6512001301'), ref('A651 200 99 99')], quantity: 2, unitPrice: 8500, salePrice: 12000,
  }]));
  for (const q of ['A651 200 13 01', '06A115561B', '06a-115', '702851', 'A6512009999', 'pompe a eau', 'pierburg OM651']) {
    const rows = await find(q);
    assert.equal(rows.length, 1, q);
    assert.deepEqual([rows[0].quantity, +rows[0].purchasePrice, rows[0].location, rows[0].references.length], [7, 8500, 'Rayon A - Étagère 2', 4], q);
  }
  const h = await ok('GET', `/products/${(await find('702851'))[0].id}/history`);
  assert.deepEqual(h.purchases.map((x) => +x.unitPrice), [8500, 9000]);
  assert.equal(h.prices.length, 2);
  // Même référence OEM chez une autre marque : fiche distincte
  const other = { designation: 'Pompe Febi', brand: 'Febi', compatibleVehicles: '', references: [ref('A6512001301')], salePrice: 1, location: '', quantity: 0 };
  assert.equal((await api('POST', '/products', other)).status, 201);
  assert.equal((await api('POST', '/products', other)).status, 409);
});

test('recherche : uniquement des résultats qui contiennent la saisie', async () => {
  const has = (r) => JSON.stringify(r).toLowerCase();
  assert.ok((await find('651')).length >= 2);
  for (const r of await find('651')) assert.ok(has(r).includes('651'));
  for (const r of await find('POM 651')) assert.ok(has(r).includes('pom') && has(r).includes('651'));
  assert.equal((await find('zzz')).length, 0);
  assert.equal((await find('%')).length, 0);
  assert.equal((await find('_')).length, 0);
});

test('vente à crédit, versement et solde (exemple 20 000 + 10 000)', async () => {
  const p = await stock('Turbo', 10, 7000, 10000);
  const c = await newClient('Client Crédit');
  const lines = (quantity) => [{ productId: p.id, quantity, unitPrice: 10000 }];
  const s = await ok('POST', '/sales', sale({ clientId: c.id, lines: lines(2), dueDate: '2020-01-01' }));
  assert.match(s.invoiceNo, /^FAC-\d{3}$/);
  await ok('POST', '/sales', sale({ clientId: c.id, lines: lines(1) }));
  assert.equal((await find('Turbo'))[0].quantity, 7);
  let d = await ok('GET', `/clients/${c.id}`);
  assert.equal(+d.totals.balance, 30000);
  let cr = (await ok('GET', '/clients/credits?q=Client%20Cr')).rows[0];
  assert.equal(+cr.overdue, 20000);
  const pay = { requestId: randomUUID(), amount: 5000, observation: '' };
  await ok('POST', `/clients/${c.id}/payments`, pay);
  await ok('POST', `/clients/${c.id}/payments`, pay); // renvoi réseau : compté une fois
  d = await ok('GET', `/clients/${c.id}`);
  assert.equal(+d.totals.balance, 25000);
  assert.deepEqual(d.sales.map((x) => +x.remaining), [10000, 15000]); // la plus ancienne d'abord
  assert.equal((await api('POST', `/clients/${c.id}/payments`, { ...pay, requestId: randomUUID(), amount: 25000.01 })).status, 409);
  await ok('POST', `/clients/${c.id}/payments`, { ...pay, requestId: randomUUID(), amount: 25000 });
  cr = (await ok('GET', '/clients/credits?q=Client%20Cr')).rows[0];
  assert.deepEqual([+cr.balance, +cr.overdue], [0, 0]);
});

test('versements simultanés : la dette ne devient pas négative', async () => {
  const p = await stock('Alternateur', 1, 700, 1000);
  const c = await newClient('Client Double');
  await ok('POST', '/sales', sale({ clientId: c.id, lines: [{ productId: p.id, quantity: 1, unitPrice: 1000 }] }));
  const rs = await Promise.all([1, 2, 3].map(() => api('POST', `/clients/${c.id}/payments`, { requestId: randomUUID(), amount: 1000, observation: '' })));
  assert.equal(rs.filter((r) => r.status === 201).length, 1);
});

test('ventes simultanées : stock négatif exact, factures sans trou ni doublon', async () => {
  const [a, b] = [await stock('Disque avant', 5, 700, 1000), await stock('Disque arrière', 5, 700, 1000)];
  const c = await newClient('Client Simultané');
  const rs = await Promise.all(Array.from({ length: 10 }, (_, i) => api('POST', '/sales', sale({
    clientId: c.id, paid: 2000,
    lines: (i % 2 ? [a, b] : [b, a]).map((p) => ({ productId: p.id, quantity: 1, unitPrice: 1000 })),
  }))));
  assert.ok(rs.every((r) => r.status === 201));
  assert.deepEqual((await find('Disque')).map((p) => p.quantity), [-5, -5]);
  const nos = (await db.sale.findMany({ orderBy: { id: 'asc' } })).map((s) => +s.invoiceNo.slice(4)).sort((x, y) => x - y);
  assert.deepEqual(nos, nos.map((_, i) => i + 1));
});

test('vente renvoyée deux fois : une seule facture', async () => {
  const p = await stock('Bougie', 4, 100, 200);
  const c = await newClient('Client Réseau');
  const body = sale({ clientId: c.id, paid: 200, lines: [{ productId: p.id, quantity: 1, unitPrice: 200 }] });
  const rs = await Promise.all([ok('POST', '/sales', body), ok('POST', '/sales', body)]);
  assert.equal(rs[0].id, rs[1].id);
  assert.equal((await find('Bougie'))[0].quantity, 3);
});

test('vente refusée : montants incohérents, pièce inconnue', async () => {
  const p = (await find('Bougie'))[0];
  const lines = [{ productId: p.id, quantity: 1, unitPrice: 200 }];
  const client = { name: 'Fantôme', address: '', phone: '', observation: '' };
  for (const o of [{ paid: 201 }, { discount: 201 }, { paid: -1 }, { lines: [] }, { paid: 0.001 }]) {
    assert.equal((await api('POST', '/sales', sale({ client, lines, ...o }))).status, 400, JSON.stringify(o));
  }
  assert.equal((await api('POST', '/sales', sale({ client, lines: [{ ...lines[0], productId: 999999 }] }))).status, 404);
  assert.equal(await db.client.count({ where: { name: 'Fantôme' } }), 0);
});

test('vente atelier retrouvée par VIN', async () => {
  const p = (await find('702851'))[0];
  await ok('POST', '/sales', sale({
    type: 'WORKSHOP', vin: 'wdd 204 0021a123456', paid: 12000, observation: 'Vidange',
    client: { name: 'Garage Oran', address: 'Oran', phone: '05', observation: '' }, lines: [{ productId: p.id, quantity: 1, unitPrice: 12000 }],
  }));
  const [v] = await ok('GET', '/sales/vehicle/WDD2040021A123456');
  assert.deepEqual([v.client.name, v.vin, v.lines[0].oem.length, v.lines[0].manufacturer.length], ['Garage Oran', 'WDD2040021A123456', 3, 1]);
  assert.ok(!JSON.stringify(v).includes('unitCost'));
});

test('retours : remise au prorata, dette réduite avant remboursement', async () => {
  const p = await stock('Rotule', 3, 50, 100);
  const c = await newClient('Client Retour');
  const s = await ok('POST', '/sales', sale({ clientId: c.id, discount: 100, paid: 150, lines: [{ productId: p.id, quantity: 3, unitPrice: 100 }] }));
  const l = s.lines[0].id;
  const back = (quantity, refunded) => api('POST', `/sales/${s.id}/returns`, { lines: [{ saleLineId: l, quantity }], refunded, reason: 'Défaut' });
  assert.equal((await back(1, 16.68)).status, 409); // vaut 66,67 dont 50 de dette
  assert.equal((await back(1, 16.67)).status, 201);
  assert.equal((await back(3, 0)).status, 409);
  const r = await back(2, 133.33);
  assert.equal(r.status, 201);
  assert.equal(r.data.returns.reduce((n, x) => n + +x.amount, 0), 200);
  assert.equal(+(await ok('GET', `/clients/${c.id}`)).totals.balance, 0);
  assert.equal((await find('Rotule'))[0].quantity, 3);
});

test('droits : prix d’achat, Journal, Bénéfices et audit cachés aux employés', async () => {
  const [p] = await find('Turbo', seller);
  assert.ok(!('purchasePrice' in p) && !('finalPurchasePrice' in p));
  const h = await ok('GET', `/products/${p.id}/history`, undefined, seller);
  assert.ok(!JSON.stringify([h.purchases, h.prices]).match(/unitPrice|urchasePrice/));
  for (const path of [`/journal/day/${today}`, '/journal/days', `/journal/period?from=${today}&to=${today}`, `/profits?from=${today}&to=${today}`,
    '/pin', '/audit', '/backups', '/purchases', '/clients/credits']) {
    assert.equal((await api('GET', path, undefined, seller)).status, 403, path);
  }
  const dash = await ok('GET', '/dashboard', undefined, seller);
  assert.ok(!('debtors' in dash) && 'lastSales' in dash);
  // Même avec tous les droits attribuables
  await ok('PATCH', `/users/${sellerId}`, { permissions: ['STOCK_VIEW', 'STOCK_EDIT', 'PURCHASE_PRICES_VIEW', 'PURCHASES', 'SALES', 'CLIENTS', 'CREDITS', 'INVOICES'] });
  assert.equal((await api('GET', `/journal/day/${today}`, undefined, seller)).status, 403);
  assert.equal((await api('GET', '/pin', undefined, seller)).status, 403);
});

test('journal : code PIN obligatoire, le même pour les Bénéfices et le stock', async () => {
  const urls = [`/journal/day/${today}`, '/journal/days', `/journal/period?from=${today}&to=${today}`, `/profits?from=${today}&to=${today}`];
  const statuses = async () => { const out = []; for (const u of urls) out.push((await api('GET', u)).status); return [...new Set(out)]; };
  assert.deepEqual(await statuses(), [403]);
  assert.equal((await api('POST', '/journal/open', { date: today, openingFund: 1 })).status, 403);
  assert.equal((await api('POST', '/settings/stock-pin', { pin: '1234', password: 'faux' })).status, 400);
  assert.equal((await api('POST', '/settings/stock-pin', { pin: '12a4', password: P })).status, 400);
  await ok('POST', '/settings/stock-pin', { pin: '1234', password: P });
  assert.equal((await api('POST', '/pin/unlock', { pin: '0000' })).status, 400);
  assert.deepEqual(await statuses(), [403]);
  await ok('POST', '/pin/unlock', { pin: '1234' });
  assert.deepEqual(await statuses(), [200]);
  await ok('POST', '/settings/stock-pin', { pin: '1234', password: P }); // code redéfini : tout se verrouille
  assert.deepEqual(await statuses(), [403]);
  await ok('POST', '/pin/unlock', { pin: '1234' });
});

test('journal : formules de caisse, clôture bloquante, réouverture', async () => {
  await ok('POST', '/journal/open', { date: today, openingFund: 3000 });
  await ok('POST', '/journal/cash-outs', { amount: 500, reason: 'Transport', observation: '' });
  const j = await ok('GET', `/journal/day/${today}`);
  const t = Object.fromEntries(Object.entries(j.totals).map(([k, v]) => [k, +v]));
  const near = (a, b) => assert.ok(Math.abs(a - b) < 0.005, `${a} != ${b}`);
  near(t.credits, t.sales - t.collected);
  near(t.cashCollected, t.collected + t.payments); // rien par carte
  near(t.payments, 31000);
  near(t.refunds, 150);
  near(+j.theoreticalCash, 3000 + t.collected + t.payments - 500 - 150);
  const turbo = j.sales.find((s) => +s.total === 20000);
  assert.deepEqual([+turbo.paid, +turbo.remaining], [0, 20000]);
  assert.ok(!/profit/i.test(JSON.stringify(j)));
  await ok('POST', `/journal/day/${today}/close`, { countedCash: +j.theoreticalCash - 3000 });
  assert.equal(+(await ok('GET', '/journal/days')).rows[0].difference, -3000);
  const p = (await find('Bougie'))[0];
  const body = sale({ clientId: 1, lines: [{ productId: p.id, quantity: 1, unitPrice: 200 }] });
  assert.equal((await api('POST', '/sales', body)).status, 409);
  assert.equal((await api('POST', '/journal/cash-outs', { amount: 1, reason: 'x', observation: '' })).status, 409);
  await ok('POST', `/journal/day/${today}/reopen`);
  const per = await ok('GET', `/journal/period?from=${today}&to=${today}`);
  assert.deepEqual(per.totals, j.totals);
  assert.equal((await api('GET', '/journal/period?from=2026-02-30&to=2026-03-01')).status, 400);
});

test('bénéfices : total exact, verrouillage et tentatives limitées', async () => {
  const url = `/profits?from=${today}&to=${today}`;
  const r = await ok('GET', url);
  const sales = await db.sale.findMany({ include: { lines: true, returns: { include: { lines: { include: { saleLine: true } } } } } });
  const expected = sales.reduce((n, s) => n + (s.total - s.labor) - s.lines.reduce((m, l) => m + l.unitCost * l.quantity, 0)
    - s.returns.reduce((m, x) => m + +x.amount - x.lines.reduce((k, l) => k + l.saleLine.unitCost * l.quantity, 0), 0), 0);
  assert.ok(Math.abs(+r.total - expected) < 0.005, `${r.total} != ${expected}`);
  assert.ok(r.rows.some((x) => x.designation === 'Turbo' && +x.unitProfit === 3000)); // bénéfice même non payé
  for (const x of r.rows) assert.equal(+x.profit, +((x.unitPrice - x.unitCost) * x.quantity).toFixed(2));
  await ok('POST', '/pin/lock');
  assert.equal((await api('GET', url)).status, 403);
  const rs = [];
  for (let i = 0; i < 6; i++) rs.push((await api('POST', '/pin/unlock', { pin: '0000' })).status);
  assert.deepEqual(rs, [400, 400, 400, 400, 400, 429]);
});

test('mouvements : leur somme redonne le stock de chaque pièce', async () => {
  for (const p of await db.product.findMany({ include: { movements: true } })) {
    assert.equal(p.movements.reduce((n, m) => n + m.quantity, 0), p.quantity, p.designation);
  }
});

test('sauvegarde puis restauration : données identiques, numérotation poursuivie', async () => {
  const snap = async () => JSON.stringify([
    await db.product.findMany({ orderBy: { id: 'asc' }, include: { references: { orderBy: { id: 'asc' } } } }), await db.user.findMany({ orderBy: { id: 'asc' } }),
    await db.sale.findMany({ orderBy: { id: 'asc' }, include: { lines: true, returns: true } }), await db.payment.findMany({ orderBy: { id: 'asc' } }), await db.counter.findMany(),
  ]);
  const before = await snap();
  const { name } = await ok('POST', '/backups');
  const p = await stock('Après sauvegarde', 1, 1, 2);
  assert.notEqual(await snap(), before);
  assert.equal((await api('POST', '/backups/restore', { file: '../x', password: P })).status, 400);
  assert.equal((await api('POST', '/backups/restore', { file: name, password: 'faux' })).status, 400);
  await ok('POST', '/backups/restore', { file: name, password: P });
  assert.equal(await snap(), before);
  assert.equal((await api('GET', '/me')).status, 401);
  owner = (await ok('POST', '/login', { username: 'patron', password: P }, null)).token;
  assert.equal((await stock('Nouvelle pièce', 1, 1, 2)).id, p.id);
  await assert.rejects(db.auditLog.deleteMany()); // historiques de nouveau protégés
});
