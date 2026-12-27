import { execFile, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { Client } from 'pg';

const exec = promisify(execFile);
const DATABASE = 'deutsch';

/** PostgreSQL fourni avec le logiciel : aucune installation séparée. Accessible uniquement depuis ce PC. */
export class LocalPostgres {
  private data: string;
  private password = '';

  constructor(private binDir: string, private dir: string, private port: number) {
    this.data = join(dir, 'pg');
  }

  private bin = (name: string) => join(this.binDir, process.platform === 'win32' ? `${name}.exe` : name);
  private url = (db: string) => `postgresql://postgres:${this.password}@127.0.0.1:${this.port}/${db}`;

  async start(): Promise<string> {
    mkdirSync(this.dir, { recursive: true });
    const secret = join(this.dir, 'pg-password');
    if (!existsSync(secret)) {
      if (existsSync(this.data)) throw new Error(`Fichier manquant : ${secret}. Restaurez-le avant de continuer.`);
      writeFileSync(secret, randomBytes(24).toString('hex'), { mode: 0o600 });
    }
    this.password = readFileSync(secret, 'utf8').trim();

    if (!existsSync(this.data)) {
      // Préparé à part puis renommé : une coupure pendant l'initialisation ne laisse pas une base à moitié créée.
      const tmp = `${this.data}.init`;
      rmSync(tmp, { recursive: true, force: true });
      await exec(this.bin('initdb'), [
        '-D', tmp, '-U', 'postgres', '-A', 'scram-sha-256', `--pwfile=${secret}`, '--encoding=UTF8', '--locale=C',
      ], { windowsHide: true });
      renameSync(tmp, this.data);
    }
    // Déjà démarré (redémarrage du serveur seul) : on le réutilise.
    if (!(await this.reachable())) await this.pgCtl('start', '-l', join(this.dir, 'postgres.log'),
      '-o', `-p ${this.port} -c listen_addresses=127.0.0.1 -c lc_messages=C`);

    const admin = new Client({ connectionString: this.url('postgres') });
    await admin.connect();
    try {
      const { rowCount } = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [DATABASE]);
      if (!rowCount) await admin.query(`CREATE DATABASE "${DATABASE}"`);
    } finally {
      await admin.end();
    }
    return this.url(DATABASE);
  }

  stop() {
    return this.pgCtl('stop', '-m', 'fast');
  }

  private async reachable() {
    const c = new Client({ connectionString: this.url('postgres'), connectionTimeoutMillis: 2000 });
    try {
      await c.connect();
      const { rows } = await c.query('SHOW data_directory');
      const norm = (p: string) => p.replace(/\\/g, '/').toLowerCase();
      return norm(rows[0].data_directory) === norm(this.data);
    } catch {
      return false;
    } finally {
      await c.end().catch(() => {});
    }
  }

  /** pg_ctl retire les droits administrateur au serveur, que PostgreSQL refuse sinon. */
  private pgCtl(...args: string[]) {
    return new Promise<void>((ok, ko) => {
      const p = spawn(this.bin('pg_ctl'), [args[0], '-D', this.data, '-w', '-t', '60', ...args.slice(1)], {
        stdio: 'ignore', windowsHide: true,
      });
      p.once('error', ko);
      p.once('exit', (code) =>
        code === 0 ? ok() : ko(new Error(`PostgreSQL : échec de « ${args[0]} ». Voir ${join(this.dir, 'postgres.log')}`)));
    });
  }
}

/** Applique les migrations manquantes. Chacune est atomique : en cas d'échec, la base reste inchangée. */
export async function migrate(url: string, migrationsDir: string, beforeUpgrade: () => Promise<unknown>) {
  const db = new Client({ connectionString: url });
  await db.connect();
  try {
    await db.query('SELECT pg_advisory_lock(727001)');
    await db.query(`CREATE TABLE IF NOT EXISTS "_migrations"
      ("name" text PRIMARY KEY, "checksum" text NOT NULL, "appliedAt" timestamptz NOT NULL DEFAULT now())`);
    const { rows } = await db.query('SELECT "name", "checksum" FROM "_migrations"');
    const applied = new Map<string, string>(rows.map((r) => [r.name, r.checksum]));
    const names = readdirSync(migrationsDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
    const unknown = [...applied.keys()].filter((n) => !names.includes(n));
    if (unknown.length) throw new Error('La base a été créée par une version plus récente du logiciel. Mettez ce PC à jour.');
    if (applied.size && names.some((n) => !applied.has(n))) await beforeUpgrade();
    for (const name of names) {
      const sql = readFileSync(join(migrationsDir, name, 'migration.sql'), 'utf8').replace(/\r\n/g, '\n');
      const checksum = createHash('sha256').update(sql).digest('hex');
      if (applied.has(name)) {
        if (applied.get(name) !== checksum) throw new Error(`Migration déjà appliquée puis modifiée : ${name}`);
        continue;
      }
      await db.query('BEGIN');
      try {
        await db.query(sql);
        await db.query('INSERT INTO "_migrations" ("name", "checksum") VALUES ($1, $2)', [name, checksum]);
        await db.query('COMMIT');
      } catch (e) {
        await db.query('ROLLBACK');
        throw e;
      }
      console.log(`Migration appliquée : ${name}`);
    }
  } finally {
    await db.end();
  }
}
