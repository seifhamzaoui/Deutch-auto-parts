import { execFile, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { Client } from 'pg';

const exec = promisify(execFile);
const DATABASE = 'deutsch';

const canListen = (port: number, host: string) => new Promise<boolean>((ok) => {
  const s = createServer();
  s.once('error', () => ok(false));
  s.listen({ port, host, exclusive: true }, () => s.close(() => ok(true)));
});

/** Premier port libre : celui prévu peut être pris par un autre logiciel ou réservé par Windows. */
async function freePort(from: number) {
  for (let port = from; port < from + 100; port++) {
    if ((await canListen(port, '127.0.0.1')) && (await canListen(port, '0.0.0.0'))) return port;
  }
  throw new Error(`PostgreSQL : aucun port libre entre ${from} et ${from + 99}.`);
}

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
    this.useAsciiPath();

    if (!existsSync(this.data)) {
      // Préparé à part puis renommé : une coupure pendant l'initialisation ne laisse pas une base à moitié créée.
      const tmp = `${this.data}.init`;
      rmSync(tmp, { recursive: true, force: true });
      await exec(this.bin('initdb'), [
        '-D', tmp, '-U', 'postgres', '-A', 'scram-sha-256', `--pwfile=${secret}`, '--encoding=UTF8', '--locale=C',
      ], { windowsHide: true });
      renameSync(tmp, this.data);
    }
    // Déjà démarré (redémarrage du serveur seul) : on le réutilise, sur le port qu'il occupe.
    const wanted = this.port;
    const running = this.runningPort();
    if (running) this.port = running;
    if (!running || !(await this.reachable())) {
      for (let attempt = 1; ; attempt++) {
        this.port = await freePort(wanted);
        try {
          await this.pgCtl('start', '-l', this.log, '-o', `-p ${this.port} -c listen_addresses=127.0.0.1 -c lc_messages=C`);
          break;
        } catch (e) {
          // Port pris par un autre programme entre la vérification et le démarrage : on en choisit un autre.
          if (attempt === 3 || (await canListen(this.port, '127.0.0.1'))) throw e;
        }
      }
    }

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

  private get log() { return join(this.dir, 'postgres.log'); }

  /** Port noté par PostgreSQL dans son fichier de verrou (4e ligne). */
  private runningPort() {
    try {
      return Number(readFileSync(join(this.data, 'postmaster.pid'), 'utf8').split('\n')[3]) || null;
    } catch {
      return null;
    }
  }

  /** PostgreSQL ne démarre pas depuis un dossier accentué (« C:\\Users\\Séif ») : on y accède par un lien sans accent. */
  private useAsciiPath() {
    if (process.platform !== 'win32' || /^[\x20-\x7e]*$/.test(this.binDir)) return;
    const link = join(this.dir, 'pgsql');
    if (lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink()) rmSync(link);
    symlinkSync(dirname(this.binDir), link, 'junction');
    this.binDir = join(link, basename(this.binDir));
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
    const before = this.readLog().length;
    return new Promise<void>((ok, ko) => {
      const p = spawn(this.bin('pg_ctl'), [args[0], '-D', this.data, '-w', '-t', '180', ...args.slice(1)], {
        stdio: 'ignore', windowsHide: true,
      });
      p.once('error', ko);
      p.once('exit', (code) =>
        code === 0 ? ok() : ko(new Error([
          `PostgreSQL : échec de « ${args[0]} » (code ${code}).`,
          this.readLog().slice(before).trim().slice(-800),
          `Détails : ${this.log}`,
        ].filter(Boolean).join('\n'))));
    });
  }

  private readLog() {
    try {
      return readFileSync(this.log, 'latin1');
    } catch {
      return '';
    }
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
