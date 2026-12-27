import { HttpException, Injectable, UnauthorizedException } from '@nestjs/common';
import { hash, verify } from '@node-rs/argon2';
import type { User } from '@prisma/client';
import { createHash, randomBytes } from 'node:crypto';
import { PrismaService } from './prisma.service';

const SESSION_MS = 12 * 3600_000;
const MAX_FAILURES = 5;
const LOCK_MS = 60_000;

export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
export const hashPassword = (password: string) => hash(password);

export const publicUser = (u: User) => ({
  id: u.id,
  username: u.username,
  fullName: u.fullName,
  role: u.role,
  permissions: u.permissions,
  active: u.active,
});

@Injectable()
export class AuthService {
  private failures = new Map<string, { count: number; until: number }>();
  /** Vérifié quand l'identifiant n'existe pas, pour que le temps de réponse ne le révèle pas. */
  private dummyHash = hash(randomBytes(16).toString('hex'));

  constructor(private db: PrismaService) {}

  async login(username: string, password: string, ip: string) {
    const key = `${ip}|${username}`;
    const now = Date.now();
    for (const [k, f] of this.failures) if (f.until <= now) this.failures.delete(k);

    const entry = this.failures.get(key) ?? { count: 0, until: 0 };
    if (entry.count >= MAX_FAILURES) {
      throw new HttpException('Trop de tentatives. Réessayez dans une minute.', 429);
    }
    // Compté avant la vérification : des requêtes parallèles ne contournent pas la limite.
    this.failures.set(key, { count: entry.count + 1, until: now + LOCK_MS });

    const user = await this.db.user.findUnique({ where: { username } });
    const ok = await verify(user?.passwordHash ?? (await this.dummyHash), password);
    if (!user || !ok || !user.active) {
      throw new UnauthorizedException('Identifiant ou mot de passe incorrect.');
    }
    this.failures.delete(key);
    return this.createSession(user);
  }

  async createSession(user: User) {
    const token = randomBytes(32).toString('base64url');
    await this.db.session.deleteMany({ where: { expiresAt: { lt: new Date() } } });
    await this.db.session.create({
      data: { tokenHash: hashToken(token), userId: user.id, expiresAt: new Date(Date.now() + SESSION_MS) },
    });
    return { token, user: publicUser(user) };
  }

  async resolve(token: string | undefined): Promise<User | null> {
    if (!token) return null;
    const session = await this.db.session.findUnique({
      where: { tokenHash: hashToken(token) },
      include: { user: true },
    });
    if (!session || session.expiresAt < new Date() || !session.user.active) return null;
    return session.user;
  }

  async logout(token: string) {
    await this.db.session.deleteMany({ where: { tokenHash: hashToken(token) } });
  }
}
