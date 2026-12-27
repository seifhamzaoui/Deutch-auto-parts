import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseInvoice, parseNumber } from '../apps/web/src/invoiceParser.ts';

const row = (y, ...cells) => cells.map(([x, text, right]) => {
  const w = text.length * 5;
  return { text, x: right ? x - w : x, y, w, h: 10 };
});
const lines = (r) => r.lines.map((l) => [l.reference, l.designation, l.quantity, l.unitPrice, l.check]);

test('nombres : formats français et anglais', () => {
  for (const [s, n] of [['1 500,00', 1500], ['1.500,00', 1500], ['1,500.00', 1500], ['1500.5', 1500.5], ['12', 12], ['1.500', 1500],
    ['1.250.000,50', 1250000.5], ['0,500', 0.5], ['2 400 DA', 2400], ['OE 125', null], ['', null], ['1.250.000', 1250000]]) {
    assert.equal(parseNumber(s), n, s);
  }
});
test('tableau avec en-têtes, désignation sur deux lignes, totaux ignorés', () => {
  const r = parseInvoice([[
    ...row(10, [20, 'FACTURE N° FA-2026/118']),
    ...row(50, [20, 'Référence'], [120, 'Désignation'], [320, 'Qté'], [400, 'P.U. HT'], [500, 'Montant']),
    ...row(70, [20, 'A6512001301'], [120, 'Pompe à eau'], [335, '4', 1], [435, '9 000,00', 1], [540, '36 000,00', 1]),
    ...row(82, [120, 'OM651 complète']),
    ...row(100, [20, 'OX153D3'], [120, 'Filtre à huile'], [335, '10', 1], [435, '650,00', 1], [540, '6 500,00', 1]),
    ...row(115, [20, 'BR-22'], [120, 'Bras'], [335, '2', 1], [435, '100,00', 1], [540, '999,00', 1]),
    ...row(140, [400, 'Total HT'], [540, '42 500,00', 1]),
  ]]);
  assert.equal(r.invoiceNo, 'FA-2026/118');
  assert.deepEqual(lines(r), [
    ['A6512001301', 'Pompe à eau OM651 complète', 4, 9000, false], ['OX153D3', 'Filtre à huile', 10, 650, false], ['BR-22', 'Bras', 2, 100, true]]);
});
test('sans en-tête : seules les lignes cohérentes sont gardées', () => {
  const r = parseInvoice([[
    ...row(10, [20, 'Oran le'], [120, '12'], [200, '05'], [300, '2026']),
    ...row(30, [20, 'Courroie 6PK1555'], [320, '3'], [400, '800,00'], [500, '2 400,00']),
  ]]);
  assert.deepEqual(lines(r), [['6PK1555', 'Courroie 6PK1555', 3, 800, false]]);
});
