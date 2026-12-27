import {
  BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, HttpCode, Post, Req,
} from '@nestjs/common';
import { verify } from '@node-rs/argon2';
import { Prisma, User } from '@prisma/client';
import type { Request } from 'express';
import { AuthedRequest, CurrentUser, Public } from './auth.guard';
import { AuthService, hashPassword, hashToken, publicUser } from './auth.service';
import { ChangePasswordDto, LoginDto, SetupDto } from './dto';
import { PrismaService } from './prisma.service';
import { MIN_CLIENT_VERSION, SERVER_VERSION } from './version';

const isLoopback = (ip = '') => ip === '::1' || ip.replace('::ffff:', '').startsWith('127.');

@Controller()
export class AuthController {
  constructor(private db: PrismaService, private auth: AuthService) {}

  @Public()
  @Get('info')
  async info() {
    return {
      app: 'deutsch-auto-parts',
      version: SERVER_VERSION,
      minClientVersion: MIN_CLIENT_VERSION,
      needsSetup: (await this.db.user.count({ where: { role: 'OWNER' } })) === 0,
    };
  }

  /** Création du propriétaire : une seule fois, et uniquement depuis la machine serveur. */
  @Public()
  @Post('setup')
  async setup(@Body() dto: SetupDto, @Req() req: Request) {
    if (!isLoopback(req.socket.remoteAddress)) {
      throw new ForbiddenException('La première configuration se fait depuis le PC serveur.');
    }
    const passwordHash = await hashPassword(dto.password);
    try {
      const user = await this.db.$transaction(async (tx) => {
        const u = await tx.user.create({
          data: { username: dto.username, fullName: dto.fullName, passwordHash, role: 'OWNER' },
        });
        await tx.auditLog.create({
          data: { userId: u.id, action: 'CREATE_OWNER', entity: 'user', entityId: String(u.id) },
        });
        return u;
      });
      return await this.auth.createSession(user);
    } catch (e) {
      // L'index unique "User_single_owner" tranche aussi entre deux demandes simultanées.
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new ConflictException('Le compte propriétaire existe déjà.');
      }
      throw e;
    }
  }

  @Public()
  @Post('login')
  @HttpCode(200)
  login(@Body() dto: LoginDto, @Req() req: Request) {
    return this.auth.login(dto.username, dto.password, req.socket.remoteAddress ?? '');
  }

  @Post('logout')
  @HttpCode(204)
  logout(@Req() req: AuthedRequest) {
    return this.auth.logout(req.token);
  }

  @Get('me')
  me(@CurrentUser() user: User) {
    return publicUser(user);
  }

  @Post('me/password')
  @HttpCode(204)
  async changePassword(@CurrentUser() user: User, @Req() req: AuthedRequest, @Body() dto: ChangePasswordDto) {
    if (!(await verify(user.passwordHash, dto.currentPassword))) {
      throw new BadRequestException('Mot de passe actuel incorrect.');
    }
    const passwordHash = await hashPassword(dto.newPassword);
    await this.db.$transaction([
      this.db.user.update({ where: { id: user.id }, data: { passwordHash } }),
      this.db.session.deleteMany({ where: { userId: user.id, tokenHash: { not: hashToken(req.token) } } }),
      this.db.auditLog.create({
        data: { userId: user.id, action: 'CHANGE_PASSWORD', entity: 'user', entityId: String(user.id) },
      }),
    ]);
  }
}
