/**
 * Extrait les lignes d'une facture fournisseur à partir de mots positionnés (texte du PDF ou OCR).
 * Le résultat est toujours vérifié par l'utilisateur avant d'entrer en stock.
 */
export type Word = { text: string; x: number; y: number; w: number; h: number };
export type ParsedLine = {
  designation: string; reference: string; brand: string; quantity: number | null; unitPrice: number | null;
  total: number | null;
  /** Vrai si une valeur manque ou si quantité × prix ne redonne pas le montant */
  check: boolean;
};
type Cell = { text: string; x: number; r: number };
type Field = 'designation' | 'reference' | 'brand' | 'quantity' | 'unitPrice' | 'total';

const fold = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

export function parseNumber(input: string): number | null {
  let s = input.replace(/(da|dzd|eur|€)\.?$/i, '').replace(/[\s\u00a0\u202f']/g, '');
  if (!/^\d[\d.,]*$/.test(s)) return null;
  const last = Math.max(s.lastIndexOf(','), s.lastIndexOf('.'));
  if (last >= 0) {
    const decimals = s.length - last - 1;
    const single = s.indexOf(s[last]) === last;
    // Un seul séparateur suivi de 3 chiffres : séparateur de milliers (1.500), sauf 0,500
    const isDecimal = decimals !== 3 || (single && s.startsWith('0')) ;
    const digits = (t: string) => t.replace(/[.,]/g, '');
    s = isDecimal && (single || /[.,]/.test(s.slice(0, last))) ? `${digits(s.slice(0, last))}.${s.slice(last + 1)}` : digits(s);
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function toRows(words: Word[]): Cell[][] {
  const rows: { y: number; h: number; words: Word[] }[] = [];
  for (const w of words.filter((x) => x.text.trim()).sort((a, b) => a.y + a.h / 2 - (b.y + b.h / 2))) {
    const yc = w.y + w.h / 2;
    const row = rows.at(-1);
    if (row && Math.abs(yc - row.y) < Math.max(row.h, w.h) * 0.55) {
      row.words.push(w);
      row.y += (yc - row.y) / row.words.length;
    } else rows.push({ y: yc, h: w.h, words: [w] });
  }
  return rows.map((row) => {
    const cells: Cell[] = [];
    for (const w of row.words.sort((a, b) => a.x - b.x)) {
      const c = cells.at(-1);
      const gap = c ? w.x - c.r : Infinity;
      if (c && gap < w.h * 0.8) {
        c.text += (gap > w.h * 0.1 ? ' ' : '') + w.text.trim();
        c.r = Math.max(c.r, w.x + w.w);
      } else cells.push({ text: w.text.trim(), x: w.x, r: w.x + w.w });
    }
    return cells;
  });
}

const HEADERS: [Field, RegExp][] = [
  ['quantity', /^(qte|qtes|quantite|qty|qt|nbre|nb)\b/],
  ['unitPrice', /^(p\.? ?u\b|pu\b|prix|p\.? unit|unit)/],
  ['total', /^(montant|total|amount|mt\b)/],
  ['reference', /^(ref|code|oem|n° ?art|article n)/],
  ['brand', /^(marque|brand|fabricant)/],
  ['designation', /^(design|descr|libelle|article|produit|piece)/],
];
const END = /^(sous[- ]?total|total|net a payer|tva|t\.v\.a|montant (ht|ttc|total)|remise|timbre|arrete|mode de|base ht)/;
const REF = /\b(?=[A-Z0-9.\-/]*\d[A-Z0-9.\-/]*\d[A-Z0-9.\-/]*\d)[A-Z0-9][A-Z0-9.\-/]{4,}\b/i;

function findHeader(row: Cell[]) {
  const cols: { field: Field; x: number; r: number }[] = [];
  for (const c of row) {
    const t = fold(c.text);
    const hit = HEADERS.find(([f, re]) => re.test(t) && !cols.some((k) => k.field === f));
    if (hit) cols.push({ field: hit[0], x: c.x, r: c.r });
  }
  const has = (f: Field) => cols.some((c) => c.field === f);
  return (has('designation') || has('reference')) && (has('quantity') || has('unitPrice')) && cols.length >= 3 ? cols : null;
}

function finish(l: ParsedLine): ParsedLine {
  if (l.quantity === null && l.unitPrice && l.total) {
    const q = l.total / l.unitPrice;
    if (Math.abs(q - Math.round(q)) < 0.001) l.quantity = Math.round(q);
  }
  if (l.unitPrice === null && l.quantity && l.total !== null) l.unitPrice = Math.round((l.total / l.quantity) * 100) / 100;
  if (!l.reference) l.reference = REF.exec(l.designation)?.[0] ?? '';
  l.check = !l.designation || !l.quantity || !Number.isInteger(l.quantity) || l.unitPrice === null ||
    (l.total !== null && Math.abs(l.quantity * l.unitPrice - l.total) > Math.max(0.05, l.quantity * 0.006));
  return l;
}

export function parseInvoice(pages: Word[][]): { invoiceNo: string; lines: ParsedLine[] } {
  const lines: ParsedLine[] = [];
  let cols: ReturnType<typeof findHeader> = null;
  let invoiceNo = '';
  for (const words of pages) {
    let inTable = false;
    for (const row of toRows(words)) {
      const text = row.map((c) => c.text).join(' ');
      invoiceNo ||= /facture\s*(?:n\s*[°ºo.]*)?\s*[:#]?\s*((?=[A-Z\-/]*\d)[A-Z0-9][A-Z0-9\-/]+)/i.exec(text)?.[1] ?? '';
      const header = findHeader(row);
      if (header) { cols = header; inTable = true; continue; }
      if (END.test(fold(row[0].text))) { inTable = false; continue; }

      if (cols && inTable) {
        const v: Partial<Record<Field, string>> = {};
        for (const c of row) {
          // Colonne dont l'en-tête est le plus proche ; un texte ne va pas dans une colonne de nombres
          const isNum = parseNumber(c.text) !== null;
          const best = cols
            .filter((k) => isNum || !['quantity', 'unitPrice', 'total'].includes(k.field))
            .map((k) => ({ f: k.field, d: Math.max(0, k.x - c.r, c.x - k.r) + Math.abs((k.x + k.r - c.x - c.r) / 2) / 1000 }))
            .sort((a, b) => a.d - b.d)[0];
          if (best) v[best.f] = v[best.f] ? `${v[best.f]} ${c.text}` : c.text;
        }
        const n = (f: Field) => (v[f] === undefined ? null : parseNumber(v[f]!));
        const [quantity, unitPrice, total] = [n('quantity'), n('unitPrice'), n('total')];
        const prev = lines.at(-1);
        if (quantity === null && unitPrice === null && total === null) {
          if (v.designation && prev) prev.designation += ` ${v.designation}`; // désignation sur deux lignes
          continue;
        }
        lines.push(finish({
          designation: v.designation ?? '', reference: v.reference ?? '', brand: v.brand ?? '', quantity, unitPrice, total, check: false,
        }));
      } else if (!cols) {
        // Sans en-tête reconnu : on ne garde que les lignes où quantité × prix = montant
        const nums = row.map((c, i) => ({ i, n: parseNumber(c.text) })).filter((x): x is { i: number; n: number } => x.n !== null);
        for (let k = nums.length - 3; k >= 0; k--) {
          const [a, b, c] = nums.slice(k, k + 3);
          if (a.n > 0 && b.n > 0 && Math.abs(a.n * b.n - c.n) < 0.05) {
            const [q, p] = Number.isInteger(a.n) ? [a.n, b.n] : [b.n, a.n];
            const before = row.slice(0, a.i).map((x) => x.text).filter((t) => !/^\d{1,3}$/.test(t)).join(' ');
            if (/[a-z]{2}/i.test(before)) {
              lines.push(finish({ designation: before, reference: '', brand: '', quantity: q, unitPrice: p, total: c.n, check: false }));
            }
            break;
          }
        }
      }
    }
  }
  return { invoiceNo, lines };
}
