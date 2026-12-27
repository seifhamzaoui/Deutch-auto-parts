import {
  Body, ConflictException, Controller, Get, NotFoundException, Param, ParseIntPipe, Patch, Post,
} from '@nestjs/common';
import { Prisma, User } from '@prisma/client';
import { CurrentUser, OwnerOnly } from './auth.guard';
import { hashPassword, publicUser } from './auth.service';
import { CreateUserDto, UpdateUserDto } from './dto';
import { EventsGateway } from './events.gateway';
import { PrismaService } from './prisma.service';

@OwnerOnly()
@Controller('users')
export class UsersController {
  constructor(private db: PrismaService, private events: EventsGateway) {}

  @Get()
  async list() {
    return (await this.db.user.findMany({ orderBy: { id: 'asc' } })).map(publicUser);
  }

  @Post()
  async create(@Body() dto: CreateUserDto, @CurrentUser() me: User) {
    const { password, ...data } = dto;
    const passwordHash = await hashPassword(password);
    try {
      const user = await this.db.$transaction(async (tx) => {
        const u = await tx.user.create({ data: { ...data, passwordHash } });
        await tx.auditLog.create({
          data: {
            userId: me.id, action: 'CREATE', entity: 'user', entityId: String(u.id),
            details: { username: u.username, permissions: u.permissions },
          },
        });
        return u;
      });
      this.events.changed('users');
      return publicUser(user);
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new ConflictException('Cet identifiant est déjà utilisé.');
      }
      throw e;
    }
  }

  /** Un employé n'est jamais supprimé, seulement désactivé : son historique reste rattaché à lui. */
  @Patch(':id')
  async update(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateUserDto, @CurrentUser() me: User) {
    const { password, ...data } = dto;
    const passwordHash = password ? await hashPassword(password) : undefined;
    const user = await this.db.$transaction(async (tx) => {
      const before = await tx.user.findFirst({ where: { id, role: 'EMPLOYEE' } });
      if (!before) throw new NotFoundException('Employé introuvable.');
      const u = await tx.user.update({ where: { id }, data: { ...data, passwordHash } });
      if (passwordHash || !u.active) await tx.session.deleteMany({ where: { userId: id } });
      await tx.auditLog.create({
        data: {
          userId: me.id, action: 'UPDATE', entity: 'user', entityId: String(id),
          details: {
            before: { fullName: before.fullName, permissions: before.permissions, active: before.active },
            after: { fullName: u.fullName, permissions: u.permissions, active: u.active },
            passwordReset: !!passwordHash,
          },
        },
      });
      return u;
    });
    if (passwordHash || !user.active) this.events.disconnectUser(id);
    this.events.changed('users');
    return publicUser(user);
  }
}
