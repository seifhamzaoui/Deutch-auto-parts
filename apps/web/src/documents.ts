import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { date, dateTime, money as screenMoney, num, type Money, type JournalData, type Sale, type Shop } from './lib';
import { desktop } from './api';
import { openPdf, renderPage } from './pdf';

// L'espace insécable fausse l'alignement à droite de jsPDF
const money = (v: Money | null | undefined) => screenMoney(v).replace(/\u00a0/g, ' ');
const NAVY: [number, number, number] = [16, 42, 67];
const GREEN: [number, number, number] = [46, 139, 87];
const RIGHT = 195;
const endY = (d: jsPDF) => (d as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY;
const imageType = (s: string) => (s.startsWith('data:image/png') ? 'PNG' : 'JPEG');

function logo(d: jsPDF, shop: Shop, x: number, y: number, maxW: number, maxH: number) {
  if (!shop.logo) return 0;
  const p = d.getImageProperties(shop.logo);
  const k = Math.min(maxW / p.width, maxH / p.height);
  d.addImage(shop.logo, imageType(shop.logo), x, y, p.width * k, p.height * k);
  return p.width * k;
}

type Rows = [string, string][];
function totals(s: Sale, withDebt: boolean): Rows {
  const returned = s.returns.reduce((n, r) => n + num(r.amount), 0);
  const parts = num(s.total) - num(s.labor);
  const rows: Rows = [];
  if (num(s.discount)) rows.push(['Sous-total', money(parts + num(s.discount))], ['Remise', `-${money(s.discount)}`]);
  if (num(s.labor)) rows.push(['Total des pièces', money(parts)], ["Main-d'œuvre", money(s.labor)]);
  rows.push([withDebt ? 'Total de cet achat' : 'Total', money(s.total)], ['Montant payé', money(s.paid)], ['Montant restant', money(s.remaining)]);
  if (num(s.paid)) rows.push(['Mode de paiement', s.paymentMethod]);
  if (returned) rows.push(['Retours', `-${money(returned)}`]);
  if (withDebt && s.debt) {
    // Des versements ou un retour ont pu réduire le reste de cette facture depuis la vente
    if (num(s.due) !== num(s.remaining)) rows.push(['Reste de cet achat à ce jour', money(s.due)]);
    rows.push(['Anciennes dettes impayées', money(s.debt.previous)], ['Solde total restant dû', money(num(s.debt.previous) + num(s.due))]);
  } else if (num(s.due) !== num(s.remaining)) rows.push(['Reste à payer à ce jour', money(s.due)]);
  return rows;
}
const isBold = (label: string) => /^(Total|Total de cet achat|Total restant à payer|Montant restant|Solde.*|Reste à payer.*|Montant versé)$/.test(label);

/** En-tête commun à tous les documents A4. */
function header(d: jsPDF, shop: Shop, title: string, info: string[]) {
  const lw = logo(d, shop, 15, 14, 40, 22);
  const x = lw ? 19 + lw : 15;
  d.setTextColor(...NAVY).setFont('helvetica', 'bold').setFontSize(17).text(shop.name.toUpperCase(), x, 20);
  d.setFont('helvetica', 'normal').setFontSize(9).text('MERCEDES-BENZ & GROUPE VAG', x, 25);
  d.setTextColor(60).text([shop.address, shop.phone, shop.legal].filter(Boolean), x, 30);
  d.setTextColor(...NAVY).setFont('helvetica', 'bold').setFontSize(15).text(title, RIGHT, 20, { align: 'right' });
  d.setFont('helvetica', 'normal').setFontSize(10).setTextColor(60).text(info.filter(Boolean), RIGHT, 26, { align: 'right' });
  d.setDrawColor(...GREEN).setLineWidth(0.8).line(15, 43, RIGHT, 43);
  d.setTextColor(0);
}
function footer(d: jsPDF, text: string) {
  for (let n = 1; n <= d.getNumberOfPages(); n++) {
    d.setPage(n).setFont('helvetica', 'normal').setFontSize(9).setTextColor(90).text(d.splitTextToSize(text, 150), 15, 287);
    d.text(`Page ${n}/${d.getNumberOfPages()}`, RIGHT, 287, { align: 'right' });
  }
  return d;
}
/** Tableau principal ; « numeric » : première colonne de chiffres, alignée à droite. */
function grid(d: jsPDF, startY: number, head: string[], body: (string | number)[][], numeric: number, widths: Record<number, number> = {}) {
  autoTable(d, {
    startY, margin: { left: 15, right: 15, bottom: 20 }, head: [head], body,
    styles: { fontSize: 9.5, cellPadding: 2.2, textColor: 20 }, headStyles: { fillColor: NAVY, textColor: 255 }, alternateRowStyles: { fillColor: [244, 247, 250] },
    columnStyles: Object.fromEntries(Object.entries(widths).map(([k, cellWidth]) => [k, { cellWidth }])),
    didParseCell: (c) => { if (c.column.index >= numeric) c.cell.styles.halign = 'right'; },
  });
}
function sums(d: jsPDF, startY: number, body: Rows, left = 105) {
  autoTable(d, {
    startY, margin: { left, right: 15, bottom: 20 }, theme: 'plain', pageBreak: 'avoid', body,
    styles: { fontSize: 10.5, cellPadding: 1.4, textColor: 0 }, columnStyles: { 1: { halign: 'right' } },
    didParseCell: (c) => { if (isBold(String((c.row.raw as string[])[0]))) c.cell.styles.fontStyle = 'bold'; },
  });
}

export function invoiceA4(s: Sale, shop: Shop, withDebt = false) {
  const d = new jsPDF({ unit: 'mm', format: 'a4' });
  header(d, shop, `FACTURE ${s.invoiceNo}`, [`Date : ${date(s.date)}`, s.dueDate ? `Échéance : ${date(s.dueDate)}` : '']);
  d.setFont('helvetica', 'bold').text(d.splitTextToSize(`Client : ${s.client.name}`, 100), 15, 51);
  d.setFont('helvetica', 'normal');
  const info = [s.client.address, s.client.phone && `Tél. : ${s.client.phone}`].filter(Boolean).flatMap((t) => d.splitTextToSize(t, 100));
  d.text(info, 15, 57);
  const car = [s.plate && `Matricule : ${s.plate}`, s.vin && `VIN : ${s.vin}`].filter(Boolean) as string[];
  d.text(car, RIGHT, 51, { align: 'right' });
  grid(d, Math.max(66, 60 + info.length * 5), ['Désignation', 'Référence', 'Qté', 'Prix unitaire', 'Total'],
    s.lines.map((l) => [l.designation, l.reference, l.quantity, money(l.unitPrice), money(l.total)]), 2, { 1: 40, 2: 14, 3: 32, 4: 34 });
  sums(d, endY(d) + 5, totals(s, withDebt));
  if (s.observation) d.setFont('helvetica', 'normal').setFontSize(9.5).text(d.splitTextToSize(`Observation : ${s.observation}`, 80), 15, endY(d) + 6);
  return footer(d, shop.footer);
}

export type PurchaseDoc = {
  id: number; date: string; supplier: string; supplierInvoice: string | null; transportTotal: Money; transportUnallocated: Money; settlement: string; settlementNote: string; paid: Money; remaining: Money;
  lines: { designation: string; brand: string; references: { value: string }[]; quantity: number; unitPrice: Money; finalUnitPrice: Money }[];
};
export function purchaseA4(p: PurchaseDoc, shop: Shop) {
  const d = new jsPDF({ unit: 'mm', format: 'a4' });
  header(d, shop, `ACHAT N° ${p.id}`, [`Date : ${date(p.date)}`, p.supplierInvoice ? `Facture fournisseur : ${p.supplierInvoice}` : '']);
  d.setFont('helvetica', 'bold').text(d.splitTextToSize(`Fournisseur : ${p.supplier}`, 170), 15, 51);
  grid(d, 60, ['Désignation', 'Marque', 'Références', 'Qté', "Prix d'achat", 'Achat final', 'Total'],
    p.lines.map((l) => [l.designation, l.brand, l.references.map((r) => r.value).join('\n'), l.quantity, money(l.unitPrice), money(l.finalUnitPrice), money(num(l.unitPrice) * l.quantity)]),
    3, { 1: 22, 2: 34, 3: 11, 4: 25, 5: 25, 6: 27 });
  const pieces = p.lines.reduce((n, l) => n + num(l.unitPrice) * l.quantity, 0);
  sums(d, endY(d) + 5, [['Total des pièces', money(pieces)], ['Transport', money(p.transportTotal)], ['Total', money(pieces + num(p.transportTotal))],
    ['Mode de règlement', p.settlement], ['Payé au fournisseur', money(p.paid)], ['Reste à payer au fournisseur', money(p.remaining)]]);
  if (p.settlementNote) d.setFont('helvetica', 'normal').setFontSize(9.5).text(d.splitTextToSize(`Observation : ${p.settlementNote}`, 80), 15, endY(d) + 6);
  return footer(d, '');
}

export function paymentReceipt(p: { id: number; date: string; amount: Money; balanceAfter: Money; observation: string; invoiceNo: string | null; paymentMethod: string }, client: { name: string; phone: string }, shop: Shop) {
  const d = new jsPDF({ unit: 'mm', format: 'a4' });
  header(d, shop, 'BON DE VERSEMENT', [`N° ${p.id}`, `Date : ${date(p.date)}`]);
  const left = num(p.balanceAfter);
  sums(d, 54, [
    ['Client', client.name], ...(client.phone ? [['Téléphone', client.phone]] as Rows : []), ['Date du paiement', date(p.date)],
    ...(p.invoiceNo ? [['Facture concernée', p.invoiceNo]] as Rows : []), ['Mode de paiement', p.paymentMethod],
    ['Montant versé', money(p.amount)], [left < 0 ? 'Avoir du client' : 'Solde restant après le paiement', money(Math.abs(left))],
    ...(p.observation ? [['Observation', p.observation]] as Rows : []),
  ], 15);
  const y = endY(d) + 14;
  d.setFont('helvetica', 'normal').setFontSize(10).text('Signature du client', 15, y).text('Cachet et signature du magasin', RIGHT, y, { align: 'right' });
  return footer(d, shop.footer);
}

/** Tous les clients qui doivent de l'argent, de la plus grande dette à la plus petite. */
export function creditsA4(rows: { name: string; phone: string; balance: Money }[], shop: Shop) {
  const d = new jsPDF({ unit: 'mm', format: 'a4' });
  header(d, shop, 'CRÉDITS DES CLIENTS', [`Au ${date(new Date().toISOString())}`]);
  const list = rows.filter((r) => num(r.balance) > 0).sort((a, b) => num(b.balance) - num(a.balance));
  grid(d, 50, ['N°', 'Client', 'Téléphone', 'Crédit restant'], list.map((r, i) => [i + 1, r.name, r.phone, money(r.balance)]), 3, { 0: 14, 2: 40, 3: 45 });
  sums(d, endY(d) + 5, [['Total', money(Math.round(list.reduce((n, r) => n + num(r.balance), 0) * 100) / 100)]]);
  return footer(d, `${list.length} client(s) débiteur(s)`);
}

export type UnpaidDoc = { invoiceNo: string; date: string; total: Money; paid: Money; returned: Money; remaining: Money };
/** Factures d'un client dont le reste dû n'est pas nul, de la plus ancienne à la plus récente. */
export function unpaidA4(rows: UnpaidDoc[], client: { name: string; phone: string }, shop: Shop) {
  const d = new jsPDF({ unit: 'mm', format: 'a4' });
  header(d, shop, 'FACTURES IMPAYÉES', [`Au ${date(new Date().toISOString())}`]);
  d.setFont('helvetica', 'bold').text(d.splitTextToSize(`Client : ${client.name}`, 170), 15, 51);
  if (client.phone) d.setFont('helvetica', 'normal').text(`Tél. : ${client.phone}`, 15, 57);
  const list = rows.filter((r) => num(r.remaining) > 0).sort((a, b) => a.date.localeCompare(b.date));
  const back = list.some((r) => num(r.returned));
  grid(d, 64, ['N° facture', 'Date', 'Montant initial', ...(back ? ['Retours'] : []), 'Total payé', 'Reste à payer'],
    list.map((r) => [r.invoiceNo, date(r.date), money(r.total), ...(back ? [num(r.returned) ? `-${money(r.returned)}` : ''] : []), money(r.paid), money(r.remaining)]), 2);
  sums(d, endY(d) + 5, [['Total restant à payer', money(Math.round(list.reduce((n, r) => n + num(r.remaining), 0) * 100) / 100)]]);
  return footer(d, `${list.length} facture(s) impayée(s)`);
}

export type StockDoc = { designation: string; brand: string; references: string[]; quantity: number };
export function stockA4(rows: StockDoc[], title: string, order: string, shop: Shop) {
  const d = new jsPDF({ unit: 'mm', format: 'a4' });
  header(d, shop, title, [`Imprimé le ${date(new Date().toISOString())}`, `Classé par ${order}`]);
  grid(d, 50, ['N°', 'Désignation', 'Marque', 'Références', 'Quantité'],
    rows.map((r, i) => [i + 1, r.designation, r.brand, r.references.join('\n'), r.quantity]), 4, { 0: 13, 2: 34, 3: 46, 4: 20 });
  return footer(d, `${rows.length} article(s)`);
}

export function invoiceTicket(s: Sale, shop: Shop, withDebt = false) {
  // Deux passages : le premier mesure la hauteur, le second crée un ticket à la bonne longueur.
  const draw = (height: number) => {
    const d = new jsPDF({ unit: 'mm', format: [80, height] });
    const W = 72;
    let y = 6;
    const line = (t: string, o: { bold?: boolean; size?: number; center?: boolean } = {}) => {
      d.setFont('helvetica', o.bold ? 'bold' : 'normal').setFontSize(o.size ?? 9);
      for (const part of d.splitTextToSize(t, W) as string[]) {
        d.text(part, o.center ? 40 : 4, y, { align: o.center ? 'center' : 'left' });
        y += (o.size ?? 9) * 0.45;
      }
    };
    const pair = (a: string, b: string, bold = false) => {
      d.setFont('helvetica', bold ? 'bold' : 'normal').setFontSize(9).text(a, 4, y).text(b, 76, y, { align: 'right' });
      y += 4.4;
    };
    const rule = () => { d.setLineWidth(0.2).line(4, y - 2, 76, y - 2); y += 2.5; };
    if (shop.logo) {
      const p = d.getImageProperties(shop.logo);
      const k = Math.min(40 / p.width, 18 / p.height);
      d.addImage(shop.logo, imageType(shop.logo), 40 - (p.width * k) / 2, 3, p.width * k, p.height * k);
      y += p.height * k + 1;
    }
    line(shop.name.toUpperCase(), { bold: true, size: 13, center: true });
    line('MERCEDES-BENZ & GROUPE VAG', { size: 7.5, center: true });
    for (const t of [shop.address, shop.phone, shop.legal]) if (t) line(t, { size: 8, center: true });
    y += 2; rule();
    pair(s.invoiceNo, dateTime(s.date), true);
    line(`Client : ${s.client.name}`);
    if (s.client.address) line(s.client.address, { size: 8 });
    if (s.client.phone) line(`Tél. : ${s.client.phone}`);
    if (s.plate) line(`Matricule : ${s.plate}`);
    if (s.vin) line(`VIN : ${s.vin}`);
    y += 1; rule();
    for (const l of s.lines) {
      line(l.designation, { bold: true });
      if (l.reference) line(`Réf. ${l.reference}`, { size: 8 });
      pair(`${l.quantity} x ${money(l.unitPrice)}`, money(l.total));
    }
    y += 1; rule();
    for (const [a, b] of totals(s, withDebt)) pair(a, b, isBold(a));
    if (s.observation) { y += 1; line(s.observation, { size: 8 }); }
    y += 3;
    if (shop.footer) line(shop.footer, { size: 8, center: true });
    return { d, y };
  };
  return draw(Math.max(81, draw(2000).y + 4)).d;
}

export function journalPdf(j: JournalData, title: string, shop: Shop, closing?: { counted: string; difference: string }) {
  const d = new jsPDF({ unit: 'mm', format: 'a4' });
  d.setTextColor(...NAVY).setFont('helvetica', 'bold').setFontSize(15).text(shop.name.toUpperCase(), 15, 18);
  d.setFontSize(12).text(title, 15, 25);
  let y = 32;
  const part = (name: string, head: string[], body: (string | number)[][], numeric: number) => {
    if (y > 260) { d.addPage(); y = 18; }
    d.setFont('helvetica', 'bold').setFontSize(11).setTextColor(...NAVY).text(name, 15, y);
    autoTable(d, {
      startY: y + 2, margin: { left: 15, right: 15 }, head: [head], body: body.length ? body : [['Aucune opération']],
      styles: { fontSize: 8.5, cellPadding: 1.6, textColor: 20 }, headStyles: { fillColor: NAVY, textColor: 255 },
      didParseCell: (c) => { if (body.length && c.column.index >= numeric) c.cell.styles.halign = 'right'; },
    });
    y = endY(d) + 9;
  };
  part('1. Ventes de pièces', ['Date', 'Client', 'N° facture', 'Mode', 'Total', 'Payé', 'Restant'],
    j.sales.map((s) => [date(s.date), s.client, s.invoiceNo, s.method, money(s.total), money(s.paid), money(s.remaining)]), 4);
  if (j.returns.length) {
    part('Retours', ['Date', 'Client', 'N° facture', 'Valeur', 'Remboursé'],
      j.returns.map((r) => [date(r.date), r.client, r.invoiceNo, money(r.amount), money(r.refunded)]), 3);
  }
  if (j.labor.length) {
    part("Main-d'œuvre (hors ventes de pièces et hors caisse)", ['Date', 'Client', 'N° facture', 'Observation', 'Montant', 'Payé', 'Restant'],
      j.labor.map((l) => [date(l.date), l.client, l.invoiceNo, l.observation, money(l.amount), money(l.paid), money(l.remaining)]), 4);
  }
  part('2. Versements reçus', ['Date', 'Client', 'N° facture', 'Mode', 'Montant'], j.payments.map((p) => [date(p.date), p.client, p.invoiceNo ?? '', p.method, money(p.amount)]), 4);
  part('3. Sorties de caisse', ['Date', 'Motif', 'Observation', 'Montant'], j.cashOuts.map((c) => [date(c.date), c.reason, c.observation, money(c.amount)]), 3);
  part('4. Encaissements par carte (hors caisse)', ['Date', 'Client', 'N° facture', 'Origine', 'Montant'],
    j.cards.map((c) => [date(c.date), c.client, c.invoiceNo ?? '', c.origin, money(c.amount)]), 4);
  const t = j.totals;
  part('Récapitulatif', ['Désignation', 'Montant'], [
    ['Fond de caisse', money(t.openingFund)], ['Ventes de pièces', money(t.sales)], ['Encaissé sur les pièces', money(t.collected)],
    ['Versements reçus', money(t.payments)], ['Encaissements en caisse (hors carte)', money(t.cashCollected)], ['Encaissement par carte', money(t.card)],
    ["Main-d'œuvre (hors caisse)", money(t.labor)], ['Crédits accordés', money(t.credits)], ['Sorties de caisse', money(t.cashOuts)],
    ...(num(t.refunds) ? [['Remboursements de retours', money(t.refunds)]] : []),
    ['Caisse théorique', money(j.theoreticalCash)],
    ...(closing ? [['Caisse réelle', closing.counted], ['Différence', closing.difference]] : []),
  ], 1);
  return d;
}

export type OrderDoc = { client?: string; designation: string; brand: string; oem: string[]; manufacturer: string[]; vehicle: string; quantity: number; observation: string };
/** Liste « À commander » ou commandes spéciales, entière ou limitée à quelques lignes. */
export function ordersA4(rows: OrderDoc[], title: string, shop: Shop) {
  const d = new jsPDF({ unit: 'mm', format: 'a4' });
  header(d, shop, title, [`Imprimé le ${date(new Date().toISOString())}`]);
  const special = rows.some((r) => r.client !== undefined);
  const cols: [string, number, (r: OrderDoc, i: number) => string | number][] = [
    ['N°', 9, (_, i) => i + 1], ...(special ? [['Client', 25, (r: OrderDoc) => r.client ?? '']] as [string, number, (r: OrderDoc) => string][] : []),
    ['Désignation', special ? 31 : 40, (r) => r.designation], ['Marque', special ? 18 : 22, (r) => r.brand], ['Réf. OEM', special ? 25 : 29, (r) => r.oem.join('\n')],
    ['Réf. fabricant', special ? 25 : 29, (r) => r.manufacturer.join('\n')], ['Véhicule', special ? 21 : 24, (r) => r.vehicle.split(', ').join('\n')],
    ['Qté', 10, (r) => r.quantity],
  ];
  cols[special ? 2 : 1][1] += 180 - cols.reduce((n, c) => n + c[1], 0); // la désignation prend la largeur restante
  autoTable(d, {
    startY: 50, margin: { left: 15, right: 15, bottom: 20 }, head: [cols.map((c) => c[0])],
    // L'observation occupe toute la largeur sous sa ligne : elle reste lisible même longue
    body: rows.flatMap((r, i) => [
      cols.map((c) => ({ content: c[2](r, i), styles: { fontStyle: c[0] === 'Désignation' || c[0] === 'Qté' ? 'bold' as const : 'normal' as const } })),
      ...(r.observation ? [[{ content: `Observation : ${r.observation}`, colSpan: cols.length, styles: { textColor: 70, fontSize: 8.5 } }]] : []),
    ]),
    rowPageBreak: 'avoid', styles: { fontSize: 9, cellPadding: 2, textColor: 20, lineColor: [200, 208, 216], lineWidth: 0.1 }, headStyles: { fillColor: NAVY, textColor: 255 }, theme: 'grid',
    columnStyles: Object.fromEntries(cols.map((c, i) => [i, { cellWidth: c[1] }])),
  });
  return footer(d, `${rows.length} article(s), ${rows.reduce((n, r) => n + r.quantity, 0)} pièce(s)`);
}

/** Pages du document en images : même rendu à l'écran, sur PC et sur téléphone. */
export async function pageImages(d: jsPDF, scale: number) {
  const doc = await openPdf(d.output('arraybuffer'));
  try {
    const out: string[] = [];
    for (let n = 1; n <= doc.numPages; n++) out.push((await renderPage(doc, n, scale)).toDataURL('image/png'));
    return out;
  } finally {
    await doc.loadingTask.destroy();
  }
}

/** Imprime exactement le PDF. Avec une imprimante, l'envoi est direct ; sinon Windows demande laquelle utiliser. */
export async function printPdf(d: jsPDF, printer?: string) {
  const box = document.createElement('div');
  box.id = 'print';
  const { width, height } = d.internal.pageSize;
  const style = document.createElement('style');
  style.textContent = `@page { size: ${width}mm ${height}mm; margin: 0; }`;
  for (const src of await pageImages(d, 3)) {
    const img = new Image();
    img.src = src;
    await img.decode();
    box.append(img);
  }
  document.body.append(box, style);
  const clean = () => { box.remove(); style.remove(); };
  if (!printer || !desktop) {
    addEventListener('afterprint', clean, { once: true });
    window.print();
    return;
  }
  try {
    const failure = await desktop.print(printer);
    if (failure) throw new Error(failure);
  } finally {
    clean();
  }
}

/** Rend false si l'utilisateur annule. */
export async function savePdf(d: jsPDF, name: string) {
  if (desktop) return !!(await desktop.savePdf(name, d.output('arraybuffer')));
  d.save(name);
  return true;
}
