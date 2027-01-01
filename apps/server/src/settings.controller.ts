import {
  BadRequestException, Body, Controller, Get, Headers, HttpCode, OnModuleDestroy, OnModuleInit, Post, Put, Req,
} from '@nestjs/common';
import { verify } from '@node-rs/argon2';
import type { User } from '@prisma/client';
import type { Request } from 'express';
import { accessSync, constants, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { CurrentUser, OwnerOnly } from './auth.guard';
import { BACKUP_NAME, createBackup, listBackups, pruneBackups, restoreBackup, writeSafely } from './backup';
import { audit } from './common';
import { BackupDirDto, RestoreDto, SetPinDto, ShopDto } from './dto';
import { EventsGateway } from './events.gateway';
import { importData, readUpload } from './import';
import { StockPin } from './pin';
import { PrismaService } from './prisma.service';

const SHOP: ShopDto = { name: 'Deutsch Auto Parts', address: 'Oran, Algérie', phone: '', legal: '', footer: 'Merci de votre confiance.', formula: '', logo: '' };
const EVERY_MS = 6 * 3600_000;
export const localBackupDir = () => join(process.env.DAP_DATA_DIR!, 'sauvegardes');

@Controller()
export class SettingsController implements OnModuleInit, OnModuleDestroy {
  private timer: NodeJS.Timeout;
  private running: Promise<unknown> = Promise.resolve();
  /** Dernière erreur de copie vers le support externe, affichée au propriétaire. */
  private lastError = '';

  constructor(private db: PrismaService, private events: EventsGateway, private stockPin: StockPin) {}

  onModuleInit() {
    const check = async () => {
      const last = listBackups(localBackupDir())[0];
      if (!last || Date.now() - +last.date > EVERY_MS) await this.backup();
    };
    this.timer = setInterval(() => void check().catch((e) => console.error('Sauvegarde automatique :', e)), 10 * 60_000);
    setTimeout(() => void check().catch((e) => console.error('Sauvegarde automatique :', e)), 60_000).unref();
  }
  async onModuleDestroy() {
    clearInterval(this.timer);
    await this.running.catch(() => {});
  }

  private async get<T>(key: string, fallback: T): Promise<T> {
    return ((await this.db.setting.findUnique({ where: { key } }))?.value as T | undefined) ?? fallback;
  }
  private set(key: string, value: object | string, me: User) {
    return this.db.$transaction(async (tx) => {
      await tx.setting.upsert({ where: { key }, create: { key, value }, update: { value } });
      await audit(tx, me.id, 'UPDATE', 'setting', key);
    });
  }

  /** Une sauvegarde à la fois : sur ce PC, puis copiée sur le support externe s'il est configuré. */
  private backup(suffix = '') {
    const job = this.running.catch(() => {}).then(async () => {
      const name = await createBackup(process.env.DATABASE_URL!, localBackupDir(), suffix);
      pruneBackups(localBackupDir());
      this.lastError = '';
      const dir = await this.get('backupDir', '');
      if (dir) {
        try {
          accessSync(dir, constants.W_OK);
          writeSafely(join(dir, name), readFileSync(join(localBackupDir(), name)));
          pruneBackups(dir);
        } catch {
          this.lastError = `Copie impossible vers ${dir}. Vérifiez que le disque est branché.`;
        }
      }
      return name;
    });
    this.running = job;
    return job;
  }

  @Get('settings/shop')
  async shop() {
    return { ...SHOP, ...(await this.get('shop', SHOP)) };
  }

  @OwnerOnly()
  @Put('settings/shop')
  @HttpCode(204)
  async setShop(@Body() dto: ShopDto, @CurrentUser() me: User) {
    await this.set('shop', { ...dto }, me);
    this.events.changed('settings');
  }

  @OwnerOnly()
  @Post('settings/stock-pin')
  @HttpCode(204)
  async setStockPin(@Body() dto: SetPinDto, @CurrentUser() me: User) {
    if (!(await verify(me.passwordHash, dto.password))) throw new BadRequestException('Mot de passe incorrect.');
    await this.stockPin.set(dto.pin, me.id);
  }

  @OwnerOnly()
  @Get('backups')
  async backups() {
    const dir = await this.get('backupDir', '');
    let external: ReturnType<typeof listBackups> = [];
    try { if (dir) external = listBackups(dir); } catch { /* support débranché : signalé ci-dessous */ }
    const files = new Map([...external, ...listBackups(localBackupDir())].map((f) => [f.name, f]));
    return {
      dir, localDir: localBackupDir(), available: !dir || existsSync(dir), error: this.lastError,
      files: [...files.values()].sort((a, b) => b.name.localeCompare(a.name))
        .map((f) => ({ ...f, external: external.some((x) => x.name === f.name) })),
    };
  }

  @OwnerOnly()
  @Put('backups/dir')
  @HttpCode(204)
  async setDir(@Body() dto: BackupDirDto, @CurrentUser() me: User) {
    if (dto.dir) {
      if (!isAbsolute(dto.dir)) throw new BadRequestException('Indiquez un chemin complet, par exemple E:\\Sauvegardes.');
      if (resolve(dto.dir) === resolve(localBackupDir())) throw new BadRequestException('Choisissez un autre disque que celui du serveur.');
      try {
        mkdirSync(dto.dir, { recursive: true });
        accessSync(dto.dir, constants.W_OK);
      } catch {
        throw new BadRequestException("Dossier inaccessible depuis le PC serveur.");
      }
    }
    await this.set('backupDir', dto.dir, me);
  }

  @OwnerOnly()
  @Post('backups')
  async create(@CurrentUser() me: User) {
    const name = await this.backup();
    await audit(this.db, me.id, 'BACKUP', 'setting', name);
    return { name, warning: this.lastError };
  }

  @OwnerOnly()
  @Post('backups/restore')
  @HttpCode(204)
  async restore(@Body() dto: RestoreDto, @CurrentUser() me: User) {
    if (!(await verify(me.passwordHash, dto.password))) throw new BadRequestException('Mot de passe incorrect.');
    if (!BACKUP_NAME.test(dto.file)) throw new BadRequestException('Fichier invalide.');
    const file = [localBackupDir(), await this.get('backupDir', '')].filter(Boolean).map((d) => join(d, dto.file)).find(existsSync);
    if (!file) throw new BadRequestException('Sauvegarde introuvable.');
    const data = readFileSync(file); // lu avant : la sauvegarde de sécurité peut supprimer les plus anciennes
    await this.backup('avantrestauration');
    try {
      await restoreBackup(process.env.DATABASE_URL!, data);
    } catch (e) {
      throw new BadRequestException((e as Error).message);
    }
    await this.db.auditLog.create({ data: { action: 'RESTORE', entity: 'setting', entityId: dto.file } });
    this.events.disconnectAll();
  }

  /** Fichier envoyé tel quel (application/octet-stream), mot de passe dans l'en-tête, encodé comme une URL. */
  @OwnerOnly()
  @Post('import')
  @HttpCode(200)
  async import(@Req() req: Request, @Headers('x-password') password: string | undefined, @CurrentUser() me: User) {
    const data = await readUpload(req);
    let plain = '';
    try { plain = decodeURIComponent(password ?? ''); } catch { /* en-tête mal formé : refusé ci-dessous */ }
    if (!(await verify(me.passwordHash, plain))) throw new BadRequestException('Mot de passe incorrect.');
    const backup = await this.backup('avantimport');
    let counts: Record<string, number>;
    try {
      counts = await importData(process.env.DATABASE_URL!, data, me.id);
    } catch (e) {
      throw new BadRequestException((e as Error).message);
    }
    await audit(this.db, me.id, 'IMPORT', 'setting', 'import', { ...counts, backup });
    for (const entity of ['products', 'purchases', 'clients', 'sales', 'journal']) this.events.changed(entity);
    return { counts, backup };
  }
}
