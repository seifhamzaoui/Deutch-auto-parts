import {
  BadRequestException, Body, CanActivate, ConflictException, Controller, ExecutionContext, ForbiddenException, Get, HttpCode, HttpException, Injectable, Post, Req,
} from '@nestjs/common';
import { hash, verify } from '@node-rs/argon2';
import { AuthedRequest, OwnerOnly } from './auth.guard';
import { hashToken } from './auth.service';
import { audit } from './common';
import { PinDto } from './dto';
import { PrismaService } from './prisma.service';

const KEY = 'stockPin';
const MINUTES = 15;

/** Code PIN unique, défini par le propriétaire : modification du stock, Journal et Bénéfices. */
@Injectable()
export class StockPin {
  private failures = new Map<number, { count: number; until: number }>();
  constructor(private db: PrismaService) {}

  private async stored() {
    return (await this.db.setting.findUnique({ where: { key: KEY } }))?.value as string | undefined;
  }
  isSet = async () => !!(await this.stored());

  async set(pin: string, userId: number) {
    const value = await hash(pin);
    await this.db.$transaction(async (tx) => {
      await tx.setting.upsert({ where: { key: KEY }, create: { key: KEY, value }, update: { value } });
      await tx.session.updateMany({ data: { profitUntil: null } }); // l'ancien code n'ouvre plus rien
      await audit(tx, userId, 'SET_PIN', 'setting', KEY);
    });
    this.failures.clear();
  }

  async check(pin: string, userId: number) {
    const stored = await this.stored();
    if (!stored) throw new ConflictException("L'administrateur doit d'abord définir le code PIN dans Paramètres.");
    const now = Date.now();
    const f = this.failures.get(userId);
    const count = f && f.until > now ? f.count : 0;
    if (count >= 5) throw new HttpException('Trop de tentatives. Réessayez dans une minute.', 429);
    // Compté avant la vérification : des requêtes parallèles ne contournent pas la limite.
    this.failures.set(userId, { count: count + 1, until: now + 60_000 });
    if (!(await verify(stored, pin))) throw new BadRequestException('Code PIN incorrect.');
    this.failures.delete(userId);
  }

  /** Temps restant avant le verrouillage, en millisecondes. */
  async unlockedFor(req: AuthedRequest) {
    const s = await this.db.session.findUnique({ where: { tokenHash: hashToken(req.token) } });
    return Math.max(0, +(s?.profitUntil ?? 0) - Date.now());
  }
  async setUnlocked(req: AuthedRequest, open: boolean) {
    await this.db.session.update({
      where: { tokenHash: hashToken(req.token) }, data: { profitUntil: open ? new Date(Date.now() + MINUTES * 60_000) : null },
    });
  }
}

/** Refuse l'accès tant que le code PIN n'a pas été saisi dans cette session. */
@Injectable()
export class PinGuard implements CanActivate {
  constructor(private pin: StockPin) {}
  async canActivate(ctx: ExecutionContext) {
    if (await this.pin.unlockedFor(ctx.switchToHttp().getRequest<AuthedRequest>())) return true;
    throw new ForbiddenException('Module verrouillé. Saisissez le code PIN.');
  }
}

/** Ouvre le Journal et les Bénéfices pour quinze minutes. */
@OwnerOnly()
@Controller('pin')
export class PinController {
  constructor(private pin: StockPin) {}

  @Get()
  async status(@Req() req: AuthedRequest) {
    return { hasPin: await this.pin.isSet(), unlockedFor: await this.pin.unlockedFor(req) };
  }

  @Post('unlock')
  @HttpCode(204)
  async unlock(@Body() dto: PinDto, @Req() req: AuthedRequest) {
    await this.pin.check(dto.pin, req.user.id);
    await this.pin.setUnlocked(req, true);
  }

  @Post('lock')
  @HttpCode(204)
  lock(@Req() req: AuthedRequest) {
    return this.pin.setUnlocked(req, false);
  }
}
