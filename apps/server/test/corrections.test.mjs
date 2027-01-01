// Modifications demandées dans « edit 1 » : corrections de factures, main-d'œuvre, versements, crédits, code PIN.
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
const buy = (supplier, lines, transportTotal = 0, supplierInvoice = '') =>
  ok('POST', '/purchases', { requestId: randomUUID(), supplier, supplierInvoice, settlement: 'Comptant', transportTotal, lines: lines.map(line) });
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

test('1. fournisseur unique malgré majuscules, accents et espaces ; factures regroupées', async () => {
  await buy('Pièces Alger', [{ designation: 'A1', quantity: 2, unitPrice: 100 }], 0, 'F-10');
  await buy('  PIECES   alger ', [{ designation: 'A2', quantity: 3, unitPrice: 200 }], 0, 'F-11');
  await buy('Autre', [{ designation: 'A3', quantity: 1, unitPrice: 50 }]);
  const { rows } = await ok('GET', '/purchases/by-supplier');
  assert.deepEqual(rows.map((r) => [r.name, r.invoices, r.pieces, +r.total]), [['Autre', 1, 1, 50], ['Pièces Alger', 2, 5, 800]]);
  assert.deepEqual((await ok('GET', '/purchases/by-supplier?q=F-11')).rows.map((r) => r.name), ['Pièces Alger']);
  assert.equal((await ok('GET', '/purchases/by-supplier?q=%25')).rows.length, 0);
  assert.equal((await ok('GET', `/purchases?supplier=${rows[1].id}`)).rows.length, 2);
  assert.equal((await ok('GET', `/purchases/suppliers/${rows[1].id}`)).invoices, 2);
});

test('3. achat modifié : fiche, stock, transport, prix de revient et bénéfice suivent', async () => {
  const p = await buy('F', [
    { designation: 'Pompe', brand: 'B', references: [{ type: 'OEM', value: 'P-1' }], quantity: 10, unitPrice: 1000, salePrice: 2000 },
    { designation: 'Courroie', quantity: 10, unitPrice: 1000, salePrice: 1500 },
  ], 2000);
  const id = p.lines[0].productId;
  const c = await client('Profit');
  const s = await sell({ clientId: c, paid: 4000, lines: [{ productId: id, quantity: 2, unitPrice: 2000 }] });
  const profit = () => profitOf(s.id);
  assert.equal(await profit(), 4000 - 2 * 1100);
  const r = await ok('PUT', `/purchases/${p.id}`, editBuy(p, { supplier: 'f' }, (l) => (l.productId !== id ? l
    : { ...l, designation: 'Pompe corrigée', references: [{ type: 'OEM', value: 'P-2' }], quantity: 5, unitPrice: 1200, salePrice: 2500 })));
  // Transport : 2000 / 15 pièces = 133,33
  assert.deepEqual(r.lines.map((l) => +l.finalUnitPrice), [1333.33, 1133.33]);
  assert.equal(+r.transportUnallocated, 0.05);
  const after = await product(id);
  assert.deepEqual([after.designation, after.quantity, +after.purchasePrice, +after.finalPurchasePrice, +after.salePrice], ['Pompe corrigée', 3, 1200, 1333.33, 2500]);
  assert.equal((await ok('GET', '/products?q=P-2')).rows.length, 1);
  assert.equal((await ok('GET', '/products?q=P-1')).rows.length, 0);
  assert.equal(await profit(), 1333.34); // 4000 - 2 × 1333,33
  // Deux pièces vendues, une seule reçue finalement : le stock devient négatif
  const less = await ok('PUT', `/purchases/${p.id}`, editBuy(r, {}, (l) => (l.productId === id ? { ...l, quantity: 1 } : l)));
  assert.equal((await product(id)).quantity, -1);
  assert.equal(less.lines.length, 2);
  await refused(409, 'PUT', `/purchases/${p.id}`, editBuy(p)); // écran ouvert avant la modification
  await consistent();
});

test('3. achat modifié : ligne ajoutée, ligne retirée, prix d’un achat plus récent préservé', async () => {
  const a = await buy('F', [{ designation: 'Rotule', brand: 'R', references: [{ type: 'OEM', value: 'ROT1' }], quantity: 4, unitPrice: 300, salePrice: 500 }]);
  const id = a.lines[0].productId;
  const b = await buy('F', [{ productId: id, designation: 'Rotule', quantity: 4, unitPrice: 400, salePrice: 700 }]);
  await ok('PUT', `/purchases/${a.id}`, editBuy(a, {}, (l) => ({ ...l, unitPrice: 350, salePrice: 550 })));
  assert.deepEqual([+(await product(id)).finalPurchasePrice, +(await product(id)).salePrice], [400, 700]);
  // La pièce quitte le second achat : son prix revient à celui du premier
  const r = await ok('PUT', `/purchases/${b.id}`, editBuy(b, { lines: [line({ designation: 'Biellette', quantity: 2, unitPrice: 90 })] }));
  assert.deepEqual(r.lines.map((l) => l.designation), ['Biellette']);
  const p = await product(id);
  assert.deepEqual([p.quantity, +p.finalPurchasePrice, +p.salePrice, p.costPurchaseId], [4, 350, 550, a.id]);
  await consistent();
});

test('3. achat supprimé : stock retiré, fiche inutilisée masquée, stock négatif si déjà vendu', async () => {
  const a = await buy('F', [{ designation: 'Fantôme', quantity: 4, unitPrice: 300 }]);
  await refused(403, 'DELETE', `/purchases/${a.id}`, undefined, seller);
  await ok('DELETE', `/purchases/${a.id}`);
  assert.equal((await ok('GET', '/products?q=Fant')).rows.length, 0);
  await refused(404, 'GET', `/purchases/${a.id}`);
  const b = await buy('F', [{ designation: 'Vendue', quantity: 2, unitPrice: 300 }]);
  await sell({ clientId: await client('V'), lines: [{ productId: b.lines[0].productId, quantity: 1, unitPrice: 500 }] });
  await ok('DELETE', `/purchases/${b.id}`);
  assert.equal((await product(b.lines[0].productId)).quantity, -1);
  await consistent();
});

test('4. main-d’œuvre : 20 000 + 3 000 = 23 000, Journal des pièces à 20 000', async () => {
  const b = await buy('F', [{ designation: 'Moteur', quantity: 5, unitPrice: 15000, salePrice: 20000 }]);
  const productId = b.lines[0].productId;
  const before = await journal();
  const lines = [{ productId, quantity: 1, unitPrice: 20000 }];
  const c = await client('Atelier');
  const post = (o) => ({ requestId: randomUUID(), type: 'WORKSHOP', observation: '', discount: 0, clientId: c, vin: 'VIN1234', labor: 3000, paid: 21000, lines, ...o });
  await refused(400, 'POST', '/sales', post({ type: 'STANDARD' }));
  await refused(400, 'POST', '/sales', post({ paid: 23001 }));
  await refused(400, 'POST', '/sales', post({ discount: 20001 }));
  const s = await ok('POST', '/sales', post({ paymentMethod: 'Chèque' }));
  assert.deepEqual([+s.total, +s.labor, +s.remaining, s.paymentMethod], [23000, 3000, 2000, 'Chèque']);
  assert.equal(await balance(c), 2000);
  const j = await journal();
  const row = j.sales.find((x) => x.id === s.id);
  assert.deepEqual([+row.total, +row.paid, +row.remaining, await profitOf(s.id)], [20000, 20000, 0, 5000]);
  const diff = (k) => +j.totals[k] - +before.totals[k];
  assert.deepEqual(['sales', 'collected', 'labor'].map(diff), [20000, 20000, 3000]);
  assert.equal(+j.theoreticalCash - +before.theoreticalCash, 20000); // la main-d'œuvre n'entre pas dans la caisse
  // Un retour complet rend les pièces, pas la main-d'œuvre
  const r = await ok('POST', `/sales/${s.id}/returns`, { lines: [{ saleLineId: s.lines[0].id, quantity: 1 }], refunded: 18000, reason: 'x' });
  assert.equal(+r.returns[0].amount, 20000);
  assert.equal(await balance(c), 0);
});

test('5. code PIN du stock : défini par le propriétaire, vérifié par le serveur', async () => {
  const b = await buy('F', [{ designation: 'Alternateur', quantity: 5, unitPrice: 700, salePrice: 900 }]);
  const id = b.lines[0].productId;
  const body = (o) => ({ designation: 'Alternateur', brand: 'Bosch', compatibleVehicles: 'Golf 7', references: [], location: 'A1', salePrice: 950, quantity: 5, expected: 5, reason: '', pin: '4321', ...o });
  await refused(403, 'POST', '/settings/stock-pin', { pin: '4321', password: P }, seller);
  await refused(400, 'POST', '/settings/stock-pin', { pin: '4321', password: 'faux' });
  assert.equal(await refused(400, 'POST', '/products/unlock', { pin: '0000' }, seller), 'Code PIN incorrect.');
  await ok('POST', '/products/unlock', { pin: '4321' }, seller);
  await refused(400, 'PATCH', `/products/${id}`, body({ pin: '1111' }), seller);
  await refused(400, 'PATCH', `/products/${id}`, body({ pin: undefined }), seller);
  await ok('PATCH', `/products/${id}`, body({ quantity: 7, reason: 'Inventaire' }), seller);
  const p = await product(id);
  assert.deepEqual([p.quantity, +p.salePrice, p.brand, +p.purchasePrice], [7, 950, 'Bosch', 700]);
  await refused(409, 'PATCH', `/products/${id}`, body({ quantity: 9 }), seller); // le stock affiché n'était plus le bon
  await ok('PATCH', `/products/${id}`, body({ salePrice: 960 }), seller); // quantité non touchée : conservée
  assert.equal((await product(id)).quantity, 7);
  const rs = [];
  for (let i = 0; i < 6; i++) rs.push((await api('POST', '/products/unlock', { pin: '0000' }, seller)).status);
  assert.deepEqual(rs, [400, 400, 400, 400, 400, 429]);
  await consistent();
});

test('7. versements : modification, annulation, solde après chaque versement', async () => {
  const b = await buy('F', [{ designation: 'Turbo', quantity: 5, unitPrice: 7000 }]);
  const c = await client('Versements');
  const s = await sell({ clientId: c, lines: [{ productId: b.lines[0].productId, quantity: 1, unitPrice: 10000 }] });
  const a = await pay(c, 3000);
  const z = await pay(c, 2000);
  let d = await account(c);
  assert.deepEqual(d.payments.map((p) => [+p.amount, +p.balanceAfter]), [[2000, 5000], [3000, 7000]]);
  const edit = (id, o) => ['PATCH', `/clients/payments/${id}`, { amount: 3000, date: today, observation: '', ...o }];
  await refused(409, ...edit(a.id, { amount: 8000.01 }));
  await refused(400, ...edit(a.id, { date: dayAt(2) }));
  await refused(409, ...edit(a.id, { date: dayAt(-1) })); // avant la dette
  await refused(403, ...edit(a.id, {}), seller);
  await ok(...edit(a.id, { amount: 4000, observation: 'corrigé' }));
  d = await account(c);
  assert.deepEqual(d.payments.map((p) => [+p.amount, +p.balanceAfter]), [[2000, 4000], [4000, 6000]]);
  // Facture d'il y a cinq jours : le versement peut alors être daté du même jour, après elle
  await ok('PUT', `/sales/${s.id}`, editSale(s, { date: dayAt(-5) }));
  await ok(...edit(a.id, { amount: 4000, date: dayAt(-5) }));
  assert.equal(+(await account(c)).payments.find((p) => p.id === a.id).balanceAfter, 6000);
  await ok('DELETE', `/clients/payments/${z.id}`);
  assert.equal(await balance(c), 6000);
  await refused(404, 'DELETE', `/clients/payments/${z.id}`);
  assert.ok(await db.auditLog.count({ where: { entity: 'payment', action: 'CANCEL', entityId: String(z.id) } }));
});

test('8, 9 et 15. crédit ajouté, dettes antérieures sur la facture, liste des crédits', async () => {
  const b = await buy('F', [{ designation: 'Disque', quantity: 9, unitPrice: 700 }]);
  const lines = [{ productId: b.lines[0].productId, quantity: 1, unitPrice: 1000 }];
  const c = await client('Ancienne dette');
  const before = await journal();
  const credit = { requestId: randomUUID(), amount: 5000, reason: 'Ancien carnet', observation: 'Avant logiciel' };
  await refused(400, 'POST', `/clients/${c}/credits`, { ...credit, reason: '' });
  const k = await ok('POST', `/clients/${c}/credits`, credit);
  assert.equal((await ok('POST', `/clients/${c}/credits`, credit)).id, k.id); // renvoi réseau : compté une fois
  let d = await account(c);
  assert.deepEqual([+d.totals.balance, d.credits[0].reason, d.credits[0].observation], [5000, 'Ancien carnet', 'Avant logiciel']);
  const j = await journal();
  assert.deepEqual([j.totals.sales, j.theoreticalCash], [before.totals.sales, before.theoreticalCash]); // ni vente ni caisse
  const s = await sell({ clientId: c, paid: 400, lines });
  assert.deepEqual([+s.debt.previous, +s.debt.current], [5000, 600]);
  assert.equal(+s.total, 1000); // la dette n'entre jamais dans la facture
  assert.ok(!('debt' in await ok('GET', `/sales/${s.id}`, undefined, seller)));
  await pay(c, 5100); // solde d'abord le crédit, plus ancien
  const v = (await ok('GET', `/sales/${s.id}`)).debt;
  assert.deepEqual([+v.previous, +v.current], [0, 500]);
  await refused(400, 'DELETE', `/clients/credits/${k.id}`);
  const x = await ok('POST', `/clients/${c}/credits`, { ...credit, requestId: randomUUID(), amount: 100 });
  await ok('DELETE', `/clients/credits/${x.id}`);
  assert.equal(await balance(c), 500);
  const cr = await ok('GET', '/clients/credits');
  assert.equal(+cr.rows.find((r) => r.id === c).balance, 500);
  assert.equal(+cr.totalDebt, cr.rows.reduce((n, r) => n + Math.max(0, +r.balance), 0));
  assert.ok((await ok('GET', '/clients/all')).some((r) => r.id === c && +r.balance === 500));
  assert.ok((await ok('GET', '/clients/all', undefined, seller)).every((r) => !('balance' in r)));
});

test('10. un VIN, une ligne par facture', async () => {
  const b = await buy('F', [1, 2, 3].map((n) => ({ designation: `Filtre ${n}`, quantity: 5, unitPrice: 100 })));
  const c = await client('VIN');
  const lines = b.lines.map((l) => ({ productId: l.productId, quantity: 1, unitPrice: 200 }));
  for (let i = 0; i < 2; i++) await sell({ type: 'WORKSHOP', vin: 'WVWZZZ999', clientId: c, observation: 'Révision', lines });
  const found = await ok('GET', '/sales/vehicles?vin=wvwzzz');
  assert.deepEqual(found.map((v) => [v.vin, v.invoices]), [['WVWZZZ999', 2]]);
  const rows = await ok('GET', '/sales/vehicle/wvwzzz999');
  assert.deepEqual(rows.map((r) => [r.lines.length, +r.total, r.observation]), [[3, 600, 'Révision'], [3, 600, 'Révision']]);
});

test('11. vente modifiée : pièces, prix, client et date ; stock, bénéfice et soldes suivent', async () => {
  const b = await buy('F', [{ designation: 'P1', quantity: 5, unitPrice: 100 }, { designation: 'P2', quantity: 5, unitPrice: 200 }]);
  const [p1, p2] = b.lines.map((l) => l.productId);
  const [c1, c2] = [await client('Avant'), await client('Après')];
  const s = await sell({ clientId: c1, paid: 100, lines: [{ productId: p1, quantity: 3, unitPrice: 300 }] });
  const put = (o) => ['PUT', `/sales/${s.id}`, editSale(s, o)];
  const kept = { id: s.lines[0].id, productId: p1, quantity: 1, unitPrice: 350 };
  await refused(400, ...put({ paid: 901 }));
  await refused(409, ...put({ lines: [{ ...kept, productId: p2 }] }));
  await refused(400, ...put({ date: dayAt(1) }));
  const r = await ok(...put({ clientId: c2, lines: [kept, { productId: p2, quantity: 2, unitPrice: 400 }] }));
  assert.deepEqual([r.invoiceNo, +r.total, r.lines.length], [s.invoiceNo, 1150, 2]);
  assert.deepEqual([(await product(p1)).quantity, (await product(p2)).quantity], [4, 3]);
  assert.deepEqual([await balance(c1), await balance(c2)], [0, 1050]);
  const row = (await journal()).sales.find((x) => x.id === s.id);
  assert.deepEqual([+row.total, await profitOf(s.id)], [1150, 1150 - 100 - 400]);
  // Date changée : la vente quitte le journal du jour
  const m = await ok('PUT', `/sales/${s.id}`, editSale(r, { date: dayAt(-3) }));
  assert.equal(new Date(m.date).getTime(), new Date(s.date).getTime() - 3 * 86400_000);
  assert.ok(!(await journal()).sales.some((x) => x.id === s.id));
  // Facture avec retour : les informations restent modifiables, pas les pièces
  await ok('POST', `/sales/${s.id}/returns`, { lines: [{ saleLineId: m.lines[0].id, quantity: 1 }], refunded: 0, reason: 'x' });
  await refused(409, 'PUT', `/sales/${s.id}`, editSale(m, { date: dayAt(-3), discount: 10 }));
  assert.equal((await ok('PUT', `/sales/${s.id}`, editSale(m, { date: dayAt(-3), observation: 'Corrigée' }))).observation, 'Corrigée');
  await consistent();
});

test('11. journée clôturée : la caisse ne change qu’après réouverture par le propriétaire', async () => {
  const day = dayAt(-8);
  const b = await buy('F', [{ designation: 'Clôture', quantity: 5, unitPrice: 100 }]);
  const c = await client('Clôture');
  const s = await sell({ clientId: c, paid: 200, lines: [{ productId: b.lines[0].productId, quantity: 1, unitPrice: 300 }] });
  await ok('POST', '/journal/open', { date: day, openingFund: 0 });
  await ok('POST', `/journal/day/${day}/close`, { countedCash: 0 });
  assert.match(await refused(409, 'PUT', `/sales/${s.id}`, editSale(s, { date: day })), /est clôturée/);
  await refused(403, 'POST', `/journal/day/${day}/reopen`, undefined, seller);
  await ok('POST', `/journal/day/${day}/reopen`);
  const m = await ok('PUT', `/sales/${s.id}`, editSale(s, { date: day }));
  const { theoreticalCash } = await ok('GET', `/journal/day/${day}`);
  assert.equal(+theoreticalCash, 200);
  await ok('POST', `/journal/day/${day}/close`, { countedCash: 200 });
  await refused(409, 'PUT', `/sales/${s.id}`, editSale(m, { date: day, paid: 100 }));
  await ok('PUT', `/sales/${s.id}`, editSale(m, { date: day, observation: 'sans effet sur la caisse' }));
});

test('12 et 13. tableau de bord : deux indicateurs ; formule enregistrée', async () => {
  const d = await ok('GET', '/dashboard');
  assert.deepEqual(Object.keys(d).sort(), ['debtors', 'lastPayments', 'lastSales', 'references']);
  const shop = await ok('GET', '/settings/shop');
  assert.equal(shop.formula, '');
  await ok('PUT', '/settings/shop', { ...shop, formula: 'نص تجريبي\nligne 2' });
  assert.equal((await ok('GET', '/settings/shop', undefined, seller)).formula, 'نص تجريبي\nligne 2');
});

test('commandes à préparer : deux listes indépendantes, sans effet sur le stock ni la caisse', async () => {
  const world = async () => JSON.stringify([await db.product.findMany({ orderBy: { id: 'asc' } }), await db.stockMovement.count(), await db.purchase.count(), await db.sale.count(), await db.client.count(), (await journal()).totals]);
  const before = await world();
  const item = (o) => ({ requestId: randomUUID(), designation: 'Injecteur', brand: 'Bosch', oem: [' A651 ', 'A651', ''], manufacturer: ['0445'], vehicle: 'Sprinter 906', quantity: 4, observation: '', ...o });
  const lists = async () => [await ok('GET', '/order-drafts'), await ok('GET', '/special-orders')];
  const one = item({ inStock: true });
  await ok('POST', '/order-drafts', one);
  await ok('POST', '/order-drafts', one); // renvoi réseau : enregistré une fois
  let [a, b] = await lists();
  assert.deepEqual([a.length, b.length, a[0].oem, a[0].inStock, a[0].user], [1, 0, ['A651'], true, 'Patron']);
  await ok('POST', '/special-orders', item({ client: 'Karim' }), seller);
  await refused(400, 'POST', '/special-orders', item({ client: ' ' }));
  await refused(400, 'POST', '/order-drafts', item({ inStock: false, quantity: 0 }));
  await refused(403, 'GET', '/order-drafts', undefined, seller);
  [a, b] = await lists();
  await ok('PUT', `/special-orders/${b[0].id}`, { ...item({ client: 'Karim B.' }), requestId: undefined, quantity: 2, oem: ['X1', 'X2'], manufacturer: [] });
  [a, b] = await lists();
  assert.deepEqual([b[0].client, b[0].quantity, b[0].oem, b[0].manufacturer, a[0].quantity], ['Karim B.', 2, ['X1', 'X2'], [], 4]);
  assert.equal(await world(), before);
  // Conservées par une sauvegarde puis une restauration, références comprises
  const { name } = await ok('POST', '/backups');
  const kept = JSON.stringify(await lists());
  await ok('DELETE', `/order-drafts/${a[0].id}`);
  await refused(404, 'DELETE', `/order-drafts/${a[0].id}`);
  assert.deepEqual((await lists()).map((l) => l.length), [0, 1]);
  await ok('POST', '/backups/restore', { file: name, password: P });
  owner = (await ok('POST', '/login', { username: 'patron', password: P }, null)).token;
  seller = (await ok('POST', '/login', { username: 'vendeur', password: P }, null)).token;
  assert.equal(JSON.stringify(await lists()), kept);
});

test('données antérieures : le lien entre coût et achat est retrouvé', async () => {
  const links = async () => JSON.stringify([
    await db.product.findMany({ where: { costPurchaseId: { not: null } }, select: { id: true, costPurchaseId: true }, orderBy: { id: 'asc' } })]);
  const before = await links();
  await db.product.updateMany({ data: { costPurchaseId: null } });
  await db.$executeRaw`SELECT link_purchase_costs()`;
  assert.equal(await links(), before);
});

test('corrections simultanées : stock et historique restent cohérents', async () => {
  const b = await buy('F', [{ designation: 'S1', quantity: 20, unitPrice: 100 }, { designation: 'S2', quantity: 20, unitPrice: 100 }]);
  const ids = b.lines.map((l) => l.productId);
  const c = await client('Simultané');
  const s = await sell({ clientId: c, lines: ids.map((productId) => ({ productId, quantity: 2, unitPrice: 200 })) });
  const rs = await Promise.all([
    api('PUT', `/purchases/${b.id}`, editBuy(b, {}, (l) => ({ ...l, quantity: 18 }))),
    ...[3, 4, 5].map((q) => api('PUT', `/sales/${s.id}`, editSale(s, { lines: editSale(s).lines.map((l) => ({ ...l, quantity: q })) }))),
    ...[1, 2, 3].map(() => api('POST', '/sales', { requestId: randomUUID(), type: 'STANDARD', observation: '', discount: 0, paid: 0, clientId: c, lines: [...ids].reverse().map((productId) => ({ productId, quantity: 1, unitPrice: 200 })) })),
  ]);
  assert.deepEqual(rs.map((r) => r.status), [200, 200, 200, 200, 201, 201, 201]);
  const sold = (await db.sale.findUnique({ where: { id: s.id }, include: { lines: true } })).lines[0].quantity;
  assert.deepEqual((await Promise.all(ids.map(product))).map((p) => p.quantity), [15 - sold, 15 - sold]);
  await consistent();
});
