import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { date, dateTime, money as screenMoney, num, type Money, type JournalData, type Sale, type Shop } from './lib';
import { openPdf, renderPage } from './pdf';

// L'espace insécable fausse l'alignement à droite de jsPDF
const money = (v: Money | null | undefined) => screenMoney(v).replace(/\u00a0/g, ' ');
const NAVY: [number, number, number] = [16, 42, 67];
const GREEN: [number, number, number] = [46, 139, 87];
const endY = (d: jsPDF) => (d as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY;
const imageType = (s: string) => (s.startsWith('data:image/png') ? 'PNG' : 'JPEG');

function logo(d: jsPDF, shop: Shop, x: number, y: number, maxW: number, maxH: number) {
  if (!shop.logo) return 0;
  const p = d.getImageProperties(shop.logo);
  const k = Math.min(maxW / p.width, maxH / p.height);
  d.addImage(shop.logo, imageType(shop.logo), x, y, p.width * k, p.height * k);
  return p.width * k;
}

function totals(s: Sale): [string, string][] {
  const returned = s.returns.reduce((n, r) => n + num(r.amount), 0);
  return [
    ...(num(s.discount) ? [['Sous-total', money(num(s.total) + num(s.discount))], ['Remise', `-${money(s.discount)}`]] as [string, string][] : []),
    ['Total', money(s.total)], ['Montant payé', money(s.paid)], ['Montant restant', money(s.remaining)],
    ...(returned ? [['Retours', `-${money(returned)}`]] as [string, string][] : []),
  ];
}

export function invoiceA4(s: Sale, shop: Shop) {
  const d = new jsPDF({ unit: 'mm', format: 'a4' });
  const right = 195;
  const lw = logo(d, shop, 15, 14, 40, 22);
  const x = lw ? 19 + lw : 15;
  d.setTextColor(...NAVY).setFont('helvetica', 'bold').setFontSize(17).text(shop.name.toUpperCase(), x, 20);
  d.setFont('helvetica', 'normal').setFontSize(9).text('MERCEDES-BENZ & GROUPE VAG', x, 25);
  d.setTextColor(60).text([shop.address, shop.phone, shop.legal].filter(Boolean), x, 30);
  d.setTextColor(...NAVY).setFont('helvetica', 'bold').setFontSize(15).text(`FACTURE ${s.invoiceNo}`, right, 20, { align: 'right' });
  d.setFont('helvetica', 'normal').setFontSize(10).setTextColor(60).text(`Date : ${date(s.date)}`, right, 26, { align: 'right' });
  if (s.dueDate) d.text(`Échéance : ${date(s.dueDate)}`, right, 31, { align: 'right' });
  d.setDrawColor(...GREEN).setLineWidth(0.8).line(15, 43, right, 43);

  d.setTextColor(0).setFont('helvetica', 'bold').text(d.splitTextToSize(`Client : ${s.client.name}`, 100), 15, 51);
  d.setFont('helvetica', 'normal');
  const info = [s.client.address, s.client.phone && `Tél. : ${s.client.phone}`].filter(Boolean).flatMap((t) => d.splitTextToSize(t, 100));
  d.text(info, 15, 57);
  const car = [s.plate && `Matricule : ${s.plate}`, s.vin && `VIN : ${s.vin}`].filter(Boolean) as string[];
  d.text(car, right, 51, { align: 'right' });

  autoTable(d, {
    startY: Math.max(66, 60 + info.length * 5), margin: { left: 15, right: 15, bottom: 20 },
    head: [['Désignation', 'Référence', 'Qté', 'Prix unitaire', 'Total']],
    body: s.lines.map((l) => [l.designation, l.reference, l.quantity, money(l.unitPrice), money(l.total)]),
    styles: { fontSize: 9.5, cellPadding: 2.2, textColor: 20 }, headStyles: { fillColor: NAVY, textColor: 255 },
    alternateRowStyles: { fillColor: [244, 247, 250] },
    columnStyles: { 1: { cellWidth: 40 }, 2: { halign: 'right', cellWidth: 14 }, 3: { halign: 'right', cellWidth: 32 }, 4: { halign: 'right', cellWidth: 34 } },
    didParseCell: (c) => { if (c.section === 'head' && c.column.index > 1) c.cell.styles.halign = 'right'; },
  });
  autoTable(d, {
    startY: endY(d) + 5, margin: { left: 115, right: 15, bottom: 20 }, theme: 'plain', pageBreak: 'avoid',
    body: totals(s), styles: { fontSize: 10.5, cellPadding: 1.4 }, columnStyles: { 1: { halign: 'right' } },
    didParseCell: (c) => { if (/^(Total|Montant restant)$/.test(String((c.row.raw as string[])[0]))) c.cell.styles.fontStyle = 'bold'; },
  });
  if (s.observation) d.setFontSize(9.5).text(d.splitTextToSize(`Observation : ${s.observation}`, 90), 15, endY(d) + 6);
  for (let n = 1; n <= d.getNumberOfPages(); n++) {
    d.setPage(n).setFontSize(9).setTextColor(90).text(d.splitTextToSize(shop.footer, 150), 15, 287);
    d.text(`Page ${n}/${d.getNumberOfPages()}`, right, 287, { align: 'right' });
  }
  return d;
}

export function invoiceTicket(s: Sale, shop: Shop) {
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
    for (const [a, b] of totals(s)) pair(a, b, a === 'Total' || a === 'Montant restant');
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
  part('1. Ventes', ['Date', 'Client', 'N° facture', 'Total', 'Payé', 'Restant', 'Bénéfice'],
    j.sales.map((s) => [date(s.date), s.client, s.invoiceNo, money(s.total), money(s.paid), money(s.remaining), money(s.profit)]), 3);
  if (j.returns.length) {
    part('Retours', ['Date', 'Client', 'N° facture', 'Valeur', 'Remboursé', 'Bénéfice'],
      j.returns.map((r) => [date(r.date), r.client, r.invoiceNo, money(r.amount), money(r.refunded), money(r.profit)]), 3);
  }
  part('2. Versements reçus', ['Date', 'Client', 'Montant'], j.payments.map((p) => [date(p.date), p.client, money(p.amount)]), 2);
  part('3. Sorties de caisse', ['Date', 'Motif', 'Observation', 'Montant'], j.cashOuts.map((c) => [date(c.date), c.reason, c.observation, money(c.amount)]), 3);
  part('4. Bénéfices par facture', ['Client', 'N° facture', 'Total payé', 'Reste à payer', 'Bénéfice'],
    j.sales.map((s) => [s.client, s.invoiceNo, money(s.paid), money(s.remaining), money(s.profit)]), 2);
  const t = j.totals;
  part('Récapitulatif', ['Désignation', 'Montant'], [
    ['Fond de caisse', money(t.openingFund)], ['Total des ventes', money(t.sales)], ['Encaissé sur les ventes', money(t.collected)],
    ['Versements reçus', money(t.payments)], ['Crédits accordés', money(t.credits)], ['Sorties de caisse', money(t.cashOuts)],
    ...(num(t.refunds) ? [['Remboursements de retours', money(t.refunds)]] : []),
    ['Bénéfice', money(t.profit)], ['Caisse théorique', money(j.theoreticalCash)],
    ...(closing ? [['Caisse réelle', closing.counted], ['Différence', closing.difference]] : []),
  ], 1);
  return d;
}

/** Imprime exactement le PDF : même rendu sur PC et téléphone. */
export async function printPdf(d: jsPDF) {
  const doc = await openPdf(d.output('arraybuffer'));
  const box = document.createElement('div');
  box.id = 'print';
  const { width, height } = d.internal.pageSize;
  const style = document.createElement('style');
  style.textContent = `@page { size: ${width}mm ${height}mm; margin: 0; }`;
  try {
    for (let n = 1; n <= doc.numPages; n++) {
      const img = new Image();
      img.src = (await renderPage(doc, n, 3)).toDataURL('image/png');
      await img.decode();
      box.append(img);
    }
    document.body.append(box, style);
    const clean = () => { box.remove(); style.remove(); };
    addEventListener('afterprint', clean, { once: true });
    window.print();
  } finally {
    await doc.loadingTask.destroy();
  }
}
