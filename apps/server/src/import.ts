import { BadRequestException } from '@nestjs/common';
import type { Request } from 'express';
import { gunzipSync } from 'node:zlib';
import { Client } from 'pg';
import { ident, insertRows, migrations, resetSequences } from './backup';

const FORMAT = 'deutsch-auto-parts-import';
const MAX_UPLOAD = 50 * 1024 * 1024;
const MAX_TEXT = 400 * 1024 * 1024;

/** Tables importables, dans l'ordre des clés étrangères. « user » : la ligne est attribuée au propriétaire qui importe. */
const TABLES: { name: string; user?: boolean }[] = [
  { name: 'Supplier' }, { name: 'Client' }, { name: 'Product' }, { name: 'ProductReference' },
  { name: 'Purchase', user: true }, { name: 'PurchaseLine' }, { name: 'SupplierPayment', user: true }, { name: 'PriceHistory', user: true },
  { name: 'Sale', user: true }, { name: 'SaleLine' }, { name: 'SaleReturn', user: true }, { name: 'SaleReturnLine' },
  { name: 'Payment', user: true }, { name: 'ClientCredit', user: true }, { name: 'CashOut', user: true }, { name: 'StockMovement', user: true },
];

export async function readUpload(req: Request) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req as AsyncIterable<Buffer>) {
    size += c.length;
    if (size > MAX_UPLOAD) throw new BadRequestException('Fichier trop volumineux.');
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

function parse(data: Buffer) {
  try {
    const lines = gunzipSync(data, { maxOutputLength: MAX_TEXT }).toString('utf8').split('\n');
    const head = JSON.parse(lines[0]) as { format: string; schema: string };
    if (head.format !== FORMAT || lines.at(-1) !== '{"end":true}') throw new Error();
    const tables = new Map<string, string[]>();
    for (let i = 1; i < lines.length - 1;) {
      const { table, rows } = JSON.parse(lines[i]) as { table: string; rows: number };
      const records = lines.slice(i + 1, Math.min(i + 1 + rows, lines.length - 1));
      if (!TABLES.some((t) => t.name === table) || tables.has(table) || records.length !== rows) throw new Error();
      tables.set(table, records);
      i += rows + 1;
    }
    return { head, tables };
  } catch {
    throw new Error("Ce fichier n'est pas un fichier d'import valide, ou il est incomplet.");
  }
}

/**
 * Remplace les données commerciales par celles du fichier ; utilisateurs, paramètres et commandes à préparer sont conservés.
 * Toutes les règles de la base s'appliquent. À la moindre erreur, rien n'est modifié.
 */
export async function importData(url: string, data: Buffer, userId: number) {
  const { head, tables } = parse(data);
  const db = new Client({ connectionString: url });
  await db.connect();
  try {
    if (!(await migrations(db)).includes(head.schema)) {
      throw new Error('Ce fichier a été préparé pour une version plus récente du logiciel. Mettez le serveur à jour.');
    }
    await db.query('BEGIN');
    await db.query("SET LOCAL lock_timeout = '20s'");
    await db.query(`TRUNCATE ${[...TABLES.map((t) => t.name), 'CashDay'].map(ident).join(', ')}`);
    const counts: Record<string, number> = {};
    for (const { name, user } of TABLES) {
      const records = tables.get(name) ?? [];
      counts[name] = records.length;
      if (!records.length) continue;
      try {
        await insertRows(db, name, records, user ? { userId } : {});
      } catch (e) {
        throw new Error(`Import refusé, aucune donnée n'a été changée. Table ${name} : ${(e as Error).message}`);
      }
    }
    await db.query('ANALYZE');
    await db.query('SELECT link_purchase_costs()');
    await resetSequences(db);
    await db.query('COMMIT');
    return counts;
  } catch (e) {
    await db.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    await db.end();
  }
}
