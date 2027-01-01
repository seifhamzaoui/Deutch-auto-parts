import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, renameSync, statSync, unlinkSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { Client } from 'pg';

const FORMAT = 'deutsch-auto-parts-backup';
export const BACKUP_NAME = /^deutsch-\d{8}-\d{6}(-[a-z]+)?\.dapbackup$/;
const KEEP = 60;
export const ident = (s: string) => `"${s.replace(/"/g, '""')}"`;

const tables = async (db: Client) => (await db.query(`
  SELECT table_name AS name FROM information_schema.tables
  WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name NOT IN ('Session', '_migrations')
  ORDER BY 1`)).rows.map((r) => r.name as string);
export const migrations = async (db: Client) =>
  (await db.query('SELECT "name" FROM "_migrations" ORDER BY 1')).rows.map((r) => r.name as string);

/** Copie complète et cohérente de la base, prise sans bloquer les postes. */
export async function createBackup(url: string, dir: string, suffix = '') {
  mkdirSync(dir, { recursive: true });
  const db = new Client({ connectionString: url });
  await db.connect();
  try {
    await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const out = [JSON.stringify({ format: FORMAT, createdAt: new Date().toISOString(), migrations: await migrations(db) })];
    for (const t of await tables(db)) {
      const { rows } = await db.query(`SELECT row_to_json(x)::text AS r FROM ${ident(t)} x`);
      out.push(JSON.stringify({ table: t, rows: rows.length }), ...rows.map((r) => r.r));
    }
    out.push(JSON.stringify({ end: true }));
    await db.query('COMMIT');
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
    const name = `deutsch-${stamp}${suffix && `-${suffix}`}.dapbackup`;
    writeSafely(join(dir, name), gzipSync(out.join('\n')));
    return name;
  } finally {
    await db.end();
  }
}

/** Écrit sur le disque avant de donner son nom définitif au fichier : pas de sauvegarde tronquée. */
export function writeSafely(file: string, data: Buffer) {
  const fd = openSync(`${file}.tmp`, 'w');
  try {
    writeSync(fd, data);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(`${file}.tmp`, file);
}

export const listBackups = (dir: string) => (existsSync(dir) ? readdirSync(dir) : [])
  .filter((f) => BACKUP_NAME.test(f)).sort().reverse()
  .map((name) => { const s = statSync(join(dir, name)); return { name, size: s.size, date: s.mtime }; });

export function pruneBackups(dir: string) {
  for (const { name } of listBackups(dir).slice(KEEP)) unlinkSync(join(dir, name));
}

/** Enregistre des lignes JSON dont les champs portent le nom des colonnes. « fixed » ajoute la même valeur à chaque ligne. */
export async function insertRows(db: Client, table: string, records: string[], fixed: Record<string, number> = {}) {
  const cols = Object.keys(JSON.parse(records[0])).map(ident);
  const into = [...cols, ...Object.keys(fixed).map(ident)].join(', ');
  const from = [...cols, ...Object.keys(fixed).map((_, i) => `$${i + 2}::int`)].join(', ');
  for (let k = 0; k < records.length; k += 1000) {
    await db.query(
      `INSERT INTO ${ident(table)} (${into}) SELECT ${from} FROM json_populate_recordset(NULL::${ident(table)}, $1::json)`,
      [`[${records.slice(k, k + 1000).join(',')}]`, ...Object.values(fixed)]);
  }
}

/** Les numéros automatiques reprennent après le dernier utilisé. */
export async function resetSequences(db: Client) {
  const seqs = await db.query(`
    SELECT table_name AS t, column_name AS c FROM information_schema.columns
    WHERE table_schema = 'public' AND column_default LIKE 'nextval(%'`);
  for (const { t, c } of seqs.rows) {
    await db.query(`SELECT setval(pg_get_serial_sequence($1, $2), COALESCE((SELECT MAX(${ident(c)}) FROM ${ident(t)}), 0) + 1, false)`,
      [ident(t), c]);
  }
}

/** Remplace toutes les données. En cas d'erreur, rien n'est modifié. */
export async function restoreBackup(url: string, data: Buffer) {
  let lines: string[];
  let head: { format?: string; migrations?: string[] };
  try {
    lines = gunzipSync(data).toString('utf8').split('\n');
    head = JSON.parse(lines[0]);
    if (head.format !== FORMAT || lines.at(-1) !== '{"end":true}') throw new Error();
  } catch {
    throw new Error('Fichier de sauvegarde illisible ou incomplet.');
  }
  const db = new Client({ connectionString: url });
  await db.connect();
  try {
    const known = await migrations(db);
    if (head.migrations!.some((m) => !known.includes(m))) {
      throw new Error('Cette sauvegarde vient d’une version plus récente du logiciel. Mettez le serveur à jour.');
    }
    await db.query('BEGIN');
    await db.query("SET LOCAL lock_timeout = '20s'");
    // Déclencheurs suspendus pendant la copie (historiques en ajout seul, ordre des clés étrangères)
    await db.query('SET LOCAL session_replication_role = replica');
    const current = await tables(db);
    await db.query(`TRUNCATE ${[...current, 'Session'].map(ident).join(', ')}`);
    for (let i = 1; i < lines.length - 1;) {
      const { table, rows } = JSON.parse(lines[i]) as { table: string; rows: number };
      if (!current.includes(table)) throw new Error(`Table inconnue dans la sauvegarde : ${table}`);
      const records = lines.slice(i + 1, i + 1 + rows);
      if (records.length !== rows) throw new Error('Fichier de sauvegarde incomplet.');
      i += rows + 1;
      if (!rows) continue;
      await insertRows(db, table, records);
    }
    if (!(await db.query(`SELECT 1 FROM "User" WHERE "role" = 'OWNER'`)).rowCount) {
      throw new Error('Cette sauvegarde ne contient aucun compte propriétaire.');
    }
    if (!head.migrations!.includes('0003_corrections')) await db.query('SELECT link_purchase_costs()');
    if (!head.migrations!.includes('0005_reglements')) await db.query('SELECT upgrade_settlements()');
    await resetSequences(db);
    await db.query('COMMIT');
  } catch (e) {
    await db.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    await db.end();
  }
}
