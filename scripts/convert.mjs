// Convertit la base Access de l'ancien logiciel en fichier d'import : npm run convert -- "data files/db.mdb"
// Le fichier produit contient, table par table, les colonnes de prisma/schema.prisma (userId est rempli à l'import).
import MDBReader from 'mdb-reader';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

const source = process.argv[2];
if (!source) { console.error('Usage : npm run convert -- "chemin/db.mdb" [dossier de sortie]'); process.exit(1); }
const outDir = resolve(process.argv[3] ?? dirname(source));

const mdb = new MDBReader(readFileSync(source));
const clean = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
const read = (name) => mdb.getTable(name).getData();
const key = (v) => clean(v).toUpperCase();
const r2 = (n) => Math.round(n * 100) / 100;
const fold = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const normRef = (s) => fold(s).replace(/[^a-z0-9]/g, '').toUpperCase(); // comme apps/server/src/common.ts
const group = (rows, by) => rows.reduce((m, r) => { const k = by(r); if (!m.has(k)) m.set(k, []); m.get(k).push(r); return m; }, new Map());
const french = (d) => d.toISOString().slice(0, 10).split('-').reverse().join('/');
/** Date et heure d'Alger (UTC+1 toute l'année). */
const at = (day, time) => new Date(Date.parse(day.toISOString().slice(0, 10)) + (time ? +time - Date.UTC(1899, 11, 30) : 12 * 3600_000) - 3600_000);

const stock = read('Stock');
const deleted = read('stock supprimer');
const invoices = read('Fact1');
const invoiceLines = read('Fact2');
const ledger = read('Client').sort((a, b) => a.NOperation - b.NOperation);
const clientCards = read('Solde Client');
const buys = read('Fact1Four');
const buyLines = read('Fact2Four');
const supplierLedger = read('Fournisseur');
const supplierCards = read('Fournisseurbis');
const saleTime = new Map(read('fact1client').map((r) => [r.numero, r['heure saisie']]));
const buyTime = new Map(read('fact1fournis').map((r) => [r.Numero, r['Date Saisie']]));

const T = Object.fromEntries(['Supplier', 'Client', 'Product', 'ProductReference', 'Purchase', 'PurchaseLine', 'SupplierPayment', 'PriceHistory',
  'Sale', 'SaleLine', 'SaleReturn', 'SaleReturnLine', 'Payment', 'ClientCredit', 'CashOut', 'StockMovement'].map((t) => [t, []]));
const add = (table, row) => { const r = { id: T[table].length + 1, ...row }; T[table].push(r); return r; };
const notes = { doublons: [], rembourses: [], fractions: [], ecarts: [] };
const must = (ok, message) => { if (!ok) throw new Error(`Contrôle échoué : ${message}`); };

// --- Articles : « désignation...référence » devient deux colonnes
const VISCOSITY = /^\d{1,2}-?W-?\d{2}/i; // « 5W-40 » n'est pas une référence : l'article serait confondu avec un autre bidon
const MAKER = /^(MB2?|MERCEDES|VAG|VW|VOLKSWAGEN)$/;
/** Numéro d'origine Mercedes (10 chiffres) ou Volkswagen/Audi écrit dans la désignation. */
const OEM = /(?<![A-Z0-9])(A\d{10}|[12469]\d{9}|(?=\d{0,2}[A-Z]|\d{9}[A-Z])\d[A-Z0-9][A-Z0-9]\d{6}[A-Z]{0,2})(?![A-Z0-9])/g;
function split(raw) {
  const s = clean(raw);
  const i = s.search(/\.\.+/);
  let name = clean(i < 0 ? s : s.slice(0, i)), ref = i < 0 ? '' : clean(s.slice(i).replace(/^\.+/, ''));
  if (VISCOSITY.test(ref)) {
    if (!normRef(name).includes(normRef(ref))) name = `${name} ${ref}`;
    ref = '';
  }
  return { name: name || s, ref: normRef(ref) ? ref : '' };
}
const LABOR = (s) => /MAIN D ?O[UE]/.test(key(s));

const productOf = new Map(); // ancienne désignation -> fiche
const byRef = new Map();
const used = new Map(); // marque|référence -> fiche : même règle de doublon que le logiciel
function product(raw, r, archived) {
  const { name, ref } = split(raw);
  const brand = clean(r.marque).replace(/^\/+$/, '');
  const p = add('Product', {
    designation: name, compatibleVehicles: '', brand, quantity: archived ? 0 : r.Stock || 0, purchasePrice: r2(r['Prix Unitaire'] || 0),
    finalPurchasePrice: r2(r['Prix Unitaire'] || 0), salePrice: r2(r['P Vente2'] || r['P Vente'] || 0), location: clean(r.localisation).replace(/^\/+$/, ''),
    searchText: '', archived, createdAt: null, updatedAt: null,
  });
  const refs = [];
  const put = (type, value) => { if (!refs.some((x) => x.normalized === normRef(value))) refs.push({ type, value, normalized: normRef(value) }); };
  if (ref) put(MAKER.test(brand) ? 'OEM' : 'MANUFACTURER', ref);
  for (const [value] of key(name).matchAll(OEM)) {
    const n = normRef(value);
    if (refs.some((x) => x.normalized === n || x.normalized === `A${n}` || `A${x.normalized}` === n)) continue;
    if (used.has(`${key(brand)}|${n}`)) continue; // la référence de marque distingue déjà les deux fiches
    put('OEM', value);
  }
  for (const x of refs) {
    add('ProductReference', { productId: p.id, ...x });
    if (archived) continue;
    const k = `${key(brand)}|${x.normalized}`;
    if (used.has(k)) notes.doublons.push([used.get(k), p, x.value]);
    else used.set(k, p);
  }
  p.searchText = [name, brand, '', ...refs.flatMap((x) => [x.value, x.normalized])].map(fold).join(' | ');
  if (!archived && ref) byRef.set(normRef(ref), byRef.has(normRef(ref)) ? null : p);
  productOf.set(key(raw), p);
  return p;
}
for (const r of stock) if (!LABOR(r.designation)) product(r.designation, r, false);
const deletedCard = new Map(deleted.map((r) => [key(r.designation), r]));
/** Fiche d'une ligne d'historique : la même désignation, la même référence si elle a été renommée, sinon une fiche archivée. */
function find(raw) {
  const k = key(raw);
  if (productOf.has(k)) return productOf.get(k);
  const ref = normRef(split(raw).ref);
  const same = ref.length >= 5 && !deletedCard.has(k) ? byRef.get(ref) : null;
  if (same) { productOf.set(k, same); return same; }
  return product(raw, deletedCard.get(k) ?? {}, true);
}

// --- Mouvements de stock, triés et cumulés à la fin
const moves = [];
const move = (p, type, quantity, date, source, reason) => moves.push({ p, type, quantity, date, source, reason });

// --- Fournisseurs et achats
const supplierOf = new Map();
for (const r of supplierCards) {
  supplierOf.set(key(r.client), add('Supplier', { name: clean(r.client), phone: clean(r.Tel), address: clean(r.adresse) }));
}
const linesOfBuy = group(buyLines, (r) => r.Numero);
for (const b of buys.map((b) => ({ ...b, when: at(b.DateAchat, buyTime.get(b.Numero)) })).sort((a, z) => a.when - z.when || a.Numero.localeCompare(z.Numero))) {
  const lines = linesOfBuy.get(b.Numero).filter((l) => l.Quantite > 0).sort((a, z) => a['Numero Ordre'] - z['Numero Ordre']);
  if (!lines.length) { must(!b['Total TTC'] && !b.Avance, `achat ${b.Numero} sans pièce`); continue; }
  const paid = b.Avance || 0;
  const p = add('Purchase', {
    supplierId: supplierOf.get(key(b.client)).id, supplierInvoice: b.Numero, date: b.when, transportTotal: 0, transportUnallocated: 0,
    settlement: paid >= b['Total TTC'] ? 'Comptant' : paid ? 'Versement' : 'Crédit', paidAtPurchase: paid, settlementNote: '',
  });
  for (const l of lines) {
    const item = find(l.designation);
    const price = r2(l['PU Achat'] || 0);
    add('PurchaseLine', { purchaseId: p.id, productId: item.id, quantity: l.Quantite, unitPrice: price, unitTransport: 0, finalUnitPrice: price, salePrice: r2(l['P Reference'] || 0) });
    add('PriceHistory', { productId: item.id, purchasePrice: price, finalPurchasePrice: price, salePrice: r2(l['P Reference'] || 0), createdAt: b.when });
    move(item, 'PURCHASE', l.Quantite, b.when, p.id, null);
  }
}
for (const r of supplierLedger.filter((r) => !r.Numero)) {
  must(!r.Credit && r.Avance > 0, `opération fournisseur ${r.NOperation}`);
  add('SupplierPayment', { supplierId: supplierOf.get(key(r.client)).id, purchaseId: null, date: at(r['Date Operation']), amount: r.Avance, observation: clean(r.Agence) });
}
for (const l of buyLines.filter((l) => l.Numero.startsWith('0000/') && l.Quantite && !LABOR(l.designation))) {
  move(find(l.designation), 'CORRECTION', l.Quantite, at(l.dateop), null, `Inventaire du ${french(l.dateop)}`);
}

// --- Clients
const firstSeen = new Map();
for (const r of ledger) { const d = at(r['Date Operation']); if (!(firstSeen.get(key(r.Client)) <= d)) firstSeen.set(key(r.Client), d); }
const clientOf = new Map();
for (const r of clientCards) {
  const legal = [['RC', r.RC], ['NIF', r.Code], ['NIS', r.nis], ['Compte', r.Compte]].filter(([, v]) => clean(v)).map(([k, v]) => `${k} : ${clean(v)}`);
  clientOf.set(key(r.Client), add('Client', {
    name: clean(r.Client), address: clean(r.Adresse), phone: clean(r.Tel), observation: legal.join(', '), createdAt: firstSeen.get(key(r.Client)) ?? at(r['Date Operation'] ?? new Date()),
  }));
}

// --- Ventes, retours et versements
const METHOD = 'Espèces';
const payments = [], returns = [];
const linesOfSale = group(invoiceLines, (r) => r.Numero);
const sold = []; // lignes vendues, pour rattacher les retours
const isReturn = (l) => l.Quantite < 0 || l['Prix Unitaire'] < 0;
const sorted = invoices.map((f) => ({ ...f, when: at(f.DateAchat, saleTime.get(f.Numero)) })).sort((a, b) => a.when - b.when || a.Numero.localeCompare(b.Numero));
for (const f of sorted) {
  const all = linesOfSale.get(f.Numero).sort((a, b) => a['Numero Ordre'] - b['Numero Ordre']);
  const back = all.filter(isReturn), sales = all.filter((l) => !isReturn(l));
  const clientId = clientOf.get(key(f.client)).id;
  const backAmount = -back.reduce((n, l) => n + l.Montant, 0);
  const avance = f.Avance || 0;
  for (const l of back) {
    const refund = sales.length || avance ? -l.Montant : 0;
    returns.push({ f, l, clientId, refund });
  }
  if (!sales.length) { must(avance === 0 || avance === -backAmount, `retour ${f.Numero}`); continue; }
  const labor = r2(sales.filter((l) => LABOR(l.designation)).reduce((n, l) => n + l.Montant, 0));
  const discount = f.Remise || 0;
  const total = r2(sales.reduce((n, l) => n + l.Montant, 0) - discount);
  const received = avance + backAmount;
  const paid = Math.min(received, total);
  if (received > total) payments.push({ clientId, date: f.when, amount: r2(received - total), observation: `Versement avec la facture ${f.Numero}` });
  const sale = add('Sale', {
    invoiceNo: f.Numero, type: labor || key(f.client) === 'VENTE ATELIER' ? 'WORKSHOP' : 'STANDARD', date: f.when, clientId, plate: null, vin: null,
    observation: key(f.obs) === 'FACTURE NON PAYEE' ? '' : clean(f.obs), discount, labor, total, paymentMethod: METHOD, paidAtSale: paid, dueDate: null,
  });
  for (const l of sales) {
    if (LABOR(l.designation)) continue;
    const p = find(l.designation), { name, ref } = split(l.designation);
    const whole = Number.isInteger(l.Quantite);
    if (!whole) notes.fractions.push(`${f.Numero} : ${l.Quantite} × ${l['Prix Unitaire']} DA devient 1 × ${l.Montant} DA (${name})`);
    const quantity = whole ? l.Quantite : 1;
    // Bénéfice non calculé par l'ancien logiciel : son prix de revient est alors dans « marge »
    const cost = !l.benefice && l.marge ? l.marge * l.Quantite : l.Montant - (l.benefice || 0);
    const line = add('SaleLine', {
      saleId: sale.id, productId: p.id, designation: whole ? name : `${name} (${l.Quantite})`, reference: ref, quantity,
      unitPrice: r2(l.Montant / quantity), unitCost: Math.max(0, r2(cost / quantity)),
    });
    sold.push({ line, k: key(l.designation), sale, left: quantity });
    move(p, 'SALE', -quantity, f.when, sale.id, f.Numero);
  }
}
for (const { f, l, clientId, refund } of returns) {
  const n = Math.abs(l.Quantite), amount = -l.Montant, price = Math.abs(l['Prix Unitaire']);
  const p = find(l.designation);
  const from = sold.filter((s) => (s.k === key(l.designation) || s.line.productId === p.id) && s.sale.date <= f.when && s.left >= n && (s.sale.clientId === clientId || refund === amount))
    .sort((a, b) => (b.sale.clientId === clientId) - (a.sale.clientId === clientId) || (b.line.unitPrice === price) - (a.line.unitPrice === price) || b.sale.date - a.sale.date)[0];
  if (from) {
    from.left -= n;
    const r = add('SaleReturn', { saleId: from.sale.id, date: f.when, amount, refunded: refund, reason: `Retour (facture ${f.Numero})` });
    add('SaleReturnLine', { returnId: r.id, saleLineId: from.line.id, quantity: n });
    move(p, 'SALE_RETURN', n, f.when, r.id, `Retour (facture ${f.Numero})`);
  } else {
    must(refund === amount, `retour ${f.Numero} sans vente d'origine`);
    add('CashOut', { date: f.when, amount, reason: `Remboursement client, facture ${f.Numero}`, observation: `${n} × ${split(l.designation).name}` });
    move(p, 'CORRECTION', n, f.when, null, `Retour (facture ${f.Numero})`);
    notes.rembourses.push(`${f.Numero} du ${french(f.DateAchat)} : ${n} × ${clean(l.designation)}, ${amount} DA`);
  }
}
for (const r of ledger.filter((r) => !r.Numero)) {
  const clientId = clientOf.get(key(r.Client)).id, date = at(r['Date Operation']), text = clean(r.Agence);
  if (r.Avance) payments.push({ clientId, date, amount: r.Avance, observation: text });
  if (r.Credit) add('ClientCredit', { clientId, date, amount: r.Credit, reason: text || 'Crédit', observation: '' });
}
for (const p of payments.sort((a, b) => a.date - b.date)) add('Payment', { ...p, saleId: null, paymentMethod: METHOD });

// --- Mouvements : le cumul doit finir sur le stock actuel
const now = new Date();
const movesOf = group(moves, (m) => m.p.id);
const everything = [];
for (const p of T.Product) {
  const list = (movesOf.get(p.id) ?? []).sort((a, b) => a.date - b.date || b.quantity - a.quantity);
  const gap = p.quantity - list.reduce((n, m) => n + m.quantity, 0);
  p.createdAt = list[0]?.date ?? now;
  p.updatedAt = list.at(-1)?.date ?? now;
  if (gap && p.archived) list.push({ p, type: 'CORRECTION', quantity: gap, date: p.updatedAt, source: null, reason: "Article supprimé dans l'ancien logiciel" });
  else if (gap) {
    list.unshift({ p, type: 'CORRECTION', quantity: gap, date: p.createdAt, source: null, reason: "Écart repris de l'ancien logiciel" });
    notes.ecarts.push(`${p.designation} (${p.brand}) : écart de ${gap}, stock repris ${p.quantity}`);
  }
  let after = 0;
  for (const m of list) { after += m.quantity; m.after = after; }
  must(after === p.quantity, `stock de ${p.designation}`);
  everything.push(...list);
  const last = T.PriceHistory.filter((h) => h.productId === p.id).sort((a, b) => b.createdAt - a.createdAt)[0];
  if (!p.archived && (!last || last.purchasePrice !== p.purchasePrice || last.salePrice !== p.salePrice)) {
    add('PriceHistory', { productId: p.id, purchasePrice: p.purchasePrice, finalPurchasePrice: p.finalPurchasePrice, salePrice: p.salePrice, createdAt: now });
  }
}
everything.sort((a, b) => a.date - b.date); // tri stable : l'ordre de chaque fiche est gardé
for (const m of everything) {
  add('StockMovement', { productId: m.p.id, type: m.type, quantity: m.quantity, quantityAfter: m.after, sourceId: m.source, reason: m.reason, createdAt: m.date });
}

// --- Contrôle : soldes recalculés avec les règles du logiciel, comparés à ceux de l'ancien
const total = (rows, f) => r2(rows.reduce((n, r) => n + f(r), 0));
const saleById = new Map(T.Sale.map((s) => [s.id, s]));
let clientDebt = 0, supplierDebt = 0;
for (const r of clientCards) {
  const { id, name } = clientOf.get(key(r.Client)), mine = (x) => x.clientId === id;
  const balance = r2(total(T.Sale.filter(mine), (s) => s.total - s.paidAtSale) + total(T.ClientCredit.filter(mine), (c) => c.amount) - total(T.Payment.filter(mine), (p) => p.amount)
    - total(T.SaleReturn.filter((x) => mine(saleById.get(x.saleId))), (x) => x.amount - x.refunded));
  must(balance === (r.Solde || 0), `solde du client ${name} : ${balance} au lieu de ${r.Solde}`);
  clientDebt += balance;
}
for (const r of supplierCards) {
  const { id, name } = supplierOf.get(key(r.client));
  const mine = T.Purchase.filter((p) => p.supplierId === id), ids = new Set(mine.map((p) => p.id));
  const balance = r2(total(T.PurchaseLine.filter((l) => ids.has(l.purchaseId)), (l) => l.quantity * l.unitPrice) - total(mine, (p) => p.paidAtPurchase)
    - total(T.SupplierPayment.filter((p) => p.supplierId === id), (p) => p.amount));
  must(balance === (r.Solde || 0), `solde du fournisseur ${name} : ${balance} au lieu de ${r.Solde}`);
  supplierDebt += balance;
}

mkdirSync(outDir, { recursive: true });
const out = [JSON.stringify({ format: 'deutsch-auto-parts-import', schema: '0005_reglements', createdAt: now })];
for (const [table, rows] of Object.entries(T)) out.push(JSON.stringify({ table, rows: rows.length }), ...rows.map((r) => JSON.stringify(r)));
out.push(JSON.stringify({ end: true }));
const file = join(outDir, 'deutsch-donnees.dapimport');
writeFileSync(file, gzipSync(out.join('\n')));

const show = (p) => `${p.designation} [stock ${p.quantity}, achat ${p.purchasePrice}, vente ${p.salePrice}]`;
const list = (title, rows) => `${title} (${rows.length})\n${rows.map((r) => `  - ${r}`).join('\n') || '  aucun'}\n`;
writeFileSync(join(outDir, 'deutsch-a-verifier.txt'), `\ufeff${[
  `Données converties le ${french(now)}\n`,
  ...Object.entries(T).map(([t, rows]) => `${t} : ${rows.length}`),
  `Dettes clients : ${clientDebt} DA\nDettes fournisseurs : ${supplierDebt} DA`,
  `Valeur du stock au prix d'achat (quantités positives) : ${total(T.Product, (p) => Math.max(0, p.quantity) * p.purchasePrice)} DA\n`,
  list('Articles ayant la même marque et la même référence : à fusionner ou à corriger', notes.doublons.map(([a, b, v]) => `${a.brand} ${v} : ${show(a)} / ${show(b)}`)),
  list('Articles en stock négatif', T.Product.filter((p) => p.quantity < 0).map((p) => `${p.designation} (${p.brand}) : ${p.quantity}`)),
  list('Articles sans prix de vente', T.Product.filter((p) => !p.archived && !p.salePrice).map(show)),
  list("Retours sans vente d'origine, repris comme sorties de caisse", notes.rembourses),
  list('Quantités décimales', notes.fractions),
  list('Stocks que l’historique n’explique pas', notes.ecarts),
].join('\n')}`.replace(/\n/g, '\r\n'));
console.log(Object.entries(T).map(([t, rows]) => `${t} ${rows.length}`).join(', '));
console.log(`Soldes vérifiés. Clients ${clientDebt} DA, fournisseurs ${supplierDebt} DA.\n${file}`);
