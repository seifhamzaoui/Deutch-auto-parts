import { BadRequestException, ConflictException, HttpException, Injectable } from '@nestjs/common';
import { hash, verify } from '@node-rs/argon2';
import { audit } from './common';
import { PrismaService } from './prisma.service';

const KEY = 'stockPin';

/** Code PIN défini par le propriétaire, demandé avant chaque modification d'une fiche du stock. */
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
      await audit(tx, userId, 'SET_PIN', 'setting', KEY);
    });
    this.failures.clear();
  }

  async check(pin: string, userId: number) {
    const stored = await this.stored();
    if (!stored) throw new ConflictException("L'administrateur doit d'abord définir le code PIN du stock dans Paramètres.");
    const now = Date.now();
    const f = this.failures.get(userId);
    const count = f && f.until > now ? f.count : 0;
    if (count >= 5) throw new HttpException('Trop de tentatives. Réessayez dans une minute.', 429);
    // Compté avant la vérification : des requêtes parallèles ne contournent pas la limite.
    this.failures.set(userId, { count: count + 1, until: now + 60_000 });
    if (!(await verify(stored, pin))) throw new BadRequestException('Code PIN incorrect.');
    this.failures.delete(userId);
  }
}
