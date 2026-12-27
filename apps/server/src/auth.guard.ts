import {
  CanActivate, createParamDecorator, ExecutionContext, ForbiddenException,
  Injectable, SetMetadata, UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Permission, User } from '@prisma/client';
import type { Request } from 'express';
import { AuthService } from './auth.service';

export type AuthedRequest = Request & { user: User; token: string };

/** Accessible sans connexion. Toute autre route exige une session. */
export const Public = () => SetMetadata('public', true);
/** Réservé au propriétaire : Journal, Bénéfices, utilisateurs, sauvegardes. */
export const OwnerOnly = () => SetMetadata('ownerOnly', true);
/** Exige au moins un de ces droits (le propriétaire les possède tous). */
export const RequirePermission = (...p: Permission[]) => SetMetadata('permission', p);
export const can = (user: User, ...p: Permission[]) => user.role === 'OWNER' || p.some((x) => user.permissions.includes(x));

export const CurrentUser = createParamDecorator(
  (_: unknown, ctx: ExecutionContext) => ctx.switchToHttp().getRequest<AuthedRequest>().user,
);

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private reflector: Reflector, private auth: AuthService) {}

  async canActivate(ctx: ExecutionContext) {
    if (ctx.getType() !== 'http') return true; // Socket.IO : session vérifiée à la connexion
    const meta = <T>(key: string) =>
      this.reflector.getAllAndOverride<T>(key, [ctx.getHandler(), ctx.getClass()]);
    if (meta<boolean>('public')) return true;

    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
    const user = await this.auth.resolve(token);
    if (!user || !token) throw new UnauthorizedException('Session expirée. Reconnectez-vous.');
    req.user = user;
    req.token = token;

    if (user.role === 'OWNER') return true;
    const permission = meta<Permission[]>('permission');
    if (meta<boolean>('ownerOnly') || (permission && !can(user, ...permission))) {
      throw new ForbiddenException('Accès non autorisé.');
    }
    return true;
  }
}
