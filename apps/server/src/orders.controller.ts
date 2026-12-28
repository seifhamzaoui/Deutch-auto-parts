import { Body, Controller, Delete, Get, HttpCode, NotFoundException, Param, ParseIntPipe, Post, Put } from '@nestjs/common';
import type { User } from '@prisma/client';
import { CurrentUser, RequirePermission } from './auth.guard';
import { audit, isDuplicateRequest } from './common';
import { OrderDraftDto, SpecialOrderDto } from './dto';
import { EventsGateway } from './events.gateway';
import { PrismaService } from './prisma.service';

// Deux brouillons de préparation, indépendants l'un de l'autre. Rien ici ne lit ni ne modifie le stock.
const gone = () => new NotFoundException('Cette commande a déjà été supprimée.');
const view = <T extends { user: { fullName: string }; requestId: string | null; userId: number }>({ user, requestId, userId, ...o }: T) =>
  ({ ...o, user: user.fullName });

/** « À commander » : articles à demander plus tard aux fournisseurs. */
@RequirePermission('PURCHASES')
@Controller('order-drafts')
export class OrderDraftsController {
  constructor(private db: PrismaService, private events: EventsGateway) {}

  @Get()
  async list() {
    return (await this.db.orderDraft.findMany({ include: { user: true }, orderBy: { id: 'desc' } })).map(view);
  }

  @Post()
  async create(@Body() dto: OrderDraftDto, @CurrentUser() me: User) {
    try {
      await this.db.$transaction(async (tx) => {
        const o = await tx.orderDraft.create({ data: { ...dto, userId: me.id } });
        await audit(tx, me.id, 'CREATE', 'orderDraft', o.id, dto);
      });
    } catch (e) {
      if (!isDuplicateRequest(e)) throw e; // renvoi réseau : déjà enregistré
    }
    this.events.changed('orderDraft');
  }

  @Put(':id')
  @HttpCode(204)
  async update(@Param('id', ParseIntPipe) id: number, @Body() { requestId, ...data }: OrderDraftDto, @CurrentUser() me: User) {
    await this.db.$transaction(async (tx) => {
      const before = await tx.orderDraft.findUnique({ where: { id } });
      if (!before) throw gone();
      await tx.orderDraft.update({ where: { id }, data });
      await audit(tx, me.id, 'UPDATE', 'orderDraft', id, { before, after: data });
    });
    this.events.changed('orderDraft');
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Param('id', ParseIntPipe) id: number, @CurrentUser() me: User) {
    await this.db.$transaction(async (tx) => {
      const before = await tx.orderDraft.findUnique({ where: { id } });
      if (!before || !(await tx.orderDraft.deleteMany({ where: { id } })).count) throw gone();
      await audit(tx, me.id, 'DELETE', 'orderDraft', id, before);
    });
    this.events.changed('orderDraft');
  }
}

/** « Commande spéciale client » : pièces absentes du stock, demandées par un client. */
@RequirePermission('PURCHASES', 'SALES')
@Controller('special-orders')
export class SpecialOrdersController {
  constructor(private db: PrismaService, private events: EventsGateway) {}

  @Get()
  async list() {
    return (await this.db.specialOrder.findMany({ include: { user: true }, orderBy: { id: 'desc' } })).map(view);
  }

  @Post()
  async create(@Body() dto: SpecialOrderDto, @CurrentUser() me: User) {
    try {
      await this.db.$transaction(async (tx) => {
        const o = await tx.specialOrder.create({ data: { ...dto, userId: me.id } });
        await audit(tx, me.id, 'CREATE', 'specialOrder', o.id, dto);
      });
    } catch (e) {
      if (!isDuplicateRequest(e)) throw e; // renvoi réseau : déjà enregistré
    }
    this.events.changed('specialOrder');
  }

  @Put(':id')
  @HttpCode(204)
  async update(@Param('id', ParseIntPipe) id: number, @Body() { requestId, ...data }: SpecialOrderDto, @CurrentUser() me: User) {
    await this.db.$transaction(async (tx) => {
      const before = await tx.specialOrder.findUnique({ where: { id } });
      if (!before) throw gone();
      await tx.specialOrder.update({ where: { id }, data });
      await audit(tx, me.id, 'UPDATE', 'specialOrder', id, { before, after: data });
    });
    this.events.changed('specialOrder');
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Param('id', ParseIntPipe) id: number, @CurrentUser() me: User) {
    await this.db.$transaction(async (tx) => {
      const before = await tx.specialOrder.findUnique({ where: { id } });
      if (!before || !(await tx.specialOrder.deleteMany({ where: { id } })).count) throw gone();
      await audit(tx, me.id, 'DELETE', 'specialOrder', id, before);
    });
    this.events.changed('specialOrder');
  }
}
