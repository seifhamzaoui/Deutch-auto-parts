import {
  BadRequestException, Body, ConflictException, Controller, Delete, Get, HttpCode, NotFoundException, Param, ParseIntPipe, Patch, Post, Query,
} from '@nestjs/common';
import { Prisma, User } from '@prisma/client';
import { can, CurrentUser, RequirePermission } from './auth.guard';
import { assertDayOpen, audit, containsText, D, dayOf, Decimal, isDuplicateRequest, moveToDay, page, paged, sum, today, Tx } from './common';
import { ClientCreditDto, ClientDto, PaymentDto, UpdatePaymentDto } from './dto';
import { EventsGateway } from './events.gateway';
import { PrismaService } from './prisma.service';

type Account = { id: number; sales: Decimal; paidAtSale: Decimal; returns: Decimal; refunded: Decimal; payments: Decimal; credits: Decimal };
/** Dette = ventes - payé à la vente - retours + remboursements + crédits ajoutés - versements. Jamais stockée, toujours recalculée. */
export const balanceOf = (a: Account) =>
  a.sales.sub(a.paidAtSale).sub(a.returns).add(a.refunded).add(a.credits).sub(a.payments);

export async function accounts(tx: Tx, ids?: number[]) {
  const filter = ids ? Prisma.sql`WHERE c."id" IN (${Prisma.join(ids.length ? ids : [0])})` : Prisma.empty;
  const rows = await tx.$queryRaw<Account[]>`
    SELECT c."id", COALESCE(s.total, 0) AS "sales", COALESCE(s.paid, 0) AS "paidAtSale",
      COALESCE(r.amount, 0) AS "returns", COALESCE(r.refunded, 0) AS "refunded", COALESCE(p.amount, 0) AS "payments",
      COALESCE(k.amount, 0) AS "credits"
    FROM "Client" c
    LEFT JOIN (SELECT "clientId", SUM("total") total, SUM("paidAtSale") paid FROM "Sale" GROUP BY 1) s ON s."clientId" = c."id"
    LEFT JOIN (SELECT x."clientId", SUM(y."amount") amount, SUM(y."refunded") refunded
      FROM "SaleReturn" y JOIN "Sale" x ON x."id" = y."saleId" GROUP BY 1) r ON r."clientId" = c."id"
    LEFT JOIN (SELECT "clientId", SUM("amount") amount FROM "Payment" GROUP BY 1) p ON p."clientId" = c."id"
    LEFT JOIN (SELECT "clientId", SUM("amount") amount FROM "ClientCredit" GROUP BY 1) k ON k."clientId" = c."id"
    ${filter}`;
  return new Map(rows.map((r) => [r.id, r]));
}

type Ledger = {
  sales: { id: number; date: Date; total: Decimal; paidAtSale: Decimal; returns: { date: Date; amount: Decimal; refunded: Decimal }[] }[];
  credits: { id: number; date: Date; amount: Decimal }[];
};
export const saleKey = (id: number) => `sale-${id}`;
export const creditKey = (id: number) => `credit-${id}`;
type Debt = { key: string; id: number; date: Date; left: Decimal };
/**
 * Reste dû par facture ou crédit, dans l'ordre des dates. Un versement rattaché ne paie que sa facture ;
 * les versements généraux soldent ensuite les dettes les plus anciennes. Sert aux clients et, à part, aux fournisseurs.
 */
export function settle(debts: Debt[], payments: { key: string | null; amount: Decimal }[]) {
  const keys = new Set(debts.map((d) => d.key));
  const own = (key: string) => sum(payments.filter((p) => p.key === key).map((p) => p.amount));
  const due = debts.map((d) => ({ ...d, left: d.left.sub(own(d.key)) })).sort((a, b) => +a.date - +b.date || a.id - b.id);
  let pool = sum(payments.filter((p) => !p.key || !keys.has(p.key)).map((p) => p.amount));
  pool = pool.add(sum(due.filter((d) => d.left.lt(0)).map((d) => d.left.neg())));
  const out = new Map<string, Decimal>();
  for (const { key, left } of due) {
    const used = left.gt(0) ? Prisma.Decimal.min(left, pool) : D(0);
    pool = pool.sub(used);
    out.set(key, left.gt(0) ? left.sub(used) : D(0));
  }
  return out;
}
export function remainingDebts(c: Ledger & { payments: { saleId: number | null; amount: Decimal }[] }) {
  return settle([
    ...c.sales.map((s) => ({
      key: saleKey(s.id), id: s.id, date: s.date, left: s.total.sub(s.paidAtSale).sub(sum(s.returns.map((r) => r.amount.sub(r.refunded)))),
    })),
    ...c.credits.map((k) => ({ key: creditKey(k.id), id: k.id, date: k.date, left: k.amount })),
  ], c.payments.map((p) => ({ key: p.saleId === null ? null : saleKey(p.saleId), amount: p.amount })));
}
/** Valeur d'une facture encore due ou déjà payée, retours déduits : total = retours + payé + reste. */
export const paidOn = (s: { total: Decimal; returns: { amount: Decimal }[] }, left: Decimal) =>
  s.total.sub(sum(s.returns.map((r) => r.amount))).sub(left);

type Paid = { id: number; date: Date; amount: Decimal };
/** Solde du client juste après un versement, d'après les opérations datées jusqu'à lui. */
function balanceAfter(c: Ledger & { payments: Paid[] }, p: { id: number; date: Date }) {
  const past = <T extends { date: Date }>(xs: T[]) => xs.filter((x) => x.date <= p.date);
  return sum(past(c.sales).map((s) => s.total.sub(s.paidAtSale)))
    .add(sum(past(c.credits).map((k) => k.amount)))
    .sub(sum(past(c.sales.flatMap((s) => s.returns)).map((r) => r.amount.sub(r.refunded))))
    .sub(sum(c.payments.filter((x) => x.date < p.date || (+x.date === +p.date && x.id <= p.id)).map((x) => x.amount)));
}

export const lockClient = (tx: Tx, id: number) => tx.$executeRaw`SELECT 1 FROM "Client" WHERE "id" = ${id} FOR UPDATE`;
const ledger = { sales: { include: { returns: true } }, credits: true, payments: true } satisfies Prisma.ClientInclude;

@Controller('clients')
export class ClientsController {
  constructor(private db: PrismaService, private events: EventsGateway) {}

  @RequirePermission('CLIENTS', 'CREDITS', 'SALES')
  @Get()
  async list(@CurrentUser() me: User, @Query('q') q = '', @Query('page') p?: string) {
    const rows = await this.db.client.findMany({
      where: q ? { OR: [{ name: containsText(String(q)) }, { phone: containsText(String(q)) }] } : {},
      orderBy: [{ name: 'asc' }, { id: 'asc' }], ...page(p),
    });
    return paged(await this.withBalance(me, rows));
  }

  /** Tous les clients, pour la liste déroulante. */
  @RequirePermission('CLIENTS', 'CREDITS', 'SALES')
  @Get('all')
  async all(@CurrentUser() me: User) {
    return this.withBalance(me, await this.db.client.findMany({ orderBy: { id: 'asc' } }));
  }

  private async withBalance<T extends { id: number }>(me: User, rows: T[]) {
    if (!can(me, 'CLIENTS', 'CREDITS')) return rows;
    const acc = await accounts(this.db, rows.length > 100 ? undefined : rows.map((r) => r.id));
    return rows.map((r) => ({ ...r, balance: balanceOf(acc.get(r.id)!) }));
  }

  @RequirePermission('CREDITS')
  @Get('credits')
  async credits(@Query('q') q = '') {
    const acc = await accounts(this.db);
    const clients = await this.db.client.findMany({
      where: { ...(q ? { name: containsText(String(q)) } : {}), OR: [{ sales: { some: {} } }, { credits: { some: {} } }] },
      include: {
        sales: { include: { returns: true } }, credits: true,
        payments: { orderBy: [{ date: 'desc' }, { id: 'desc' }] },
      },
      orderBy: { name: 'asc' },
    });
    const limit = new Date(`${today()}T00:00:00Z`);
    const rows = clients
      // Seuls les clients ayant déjà eu un crédit
      .filter((c) => c.credits.length || c.sales.some((s) => s.total.gt(s.paidAtSale)))
      .map((c) => {
        const a = acc.get(c.id)!;
        const left = remainingDebts(c);
        const late = c.sales.filter((s) => s.dueDate && s.dueDate < limit && left.get(saleKey(s.id))!.gt(0));
        return {
          id: c.id, name: c.name, phone: c.phone, balance: balanceOf(a), payments: a.payments,
          lastPayment: c.payments[0]?.date ?? null, overdue: sum(late.map((s) => left.get(saleKey(s.id))!)),
          oldestDue: late.map((s) => s.dueDate!).sort((x, y) => +x - +y)[0] ?? null,
        };
      });
    return {
      rows,
      totalDebt: sum(rows.filter((r) => r.balance.gt(0)).map((r) => r.balance)),
      totalPayments: sum(rows.map((r) => r.payments)),
      totalOverdue: sum(rows.map((r) => r.overdue)),
    };
  }

  @RequirePermission('CLIENTS', 'CREDITS')
  @Get(':id')
  async get(@Param('id', ParseIntPipe) id: number) {
    const c = await this.db.client.findUnique({
      where: { id },
      include: {
        sales: { include: { returns: true }, orderBy: [{ date: 'desc' }, { id: 'desc' }] },
        credits: { include: { user: true }, orderBy: [{ date: 'desc' }, { id: 'desc' }] },
        payments: { include: { user: true, sale: true }, orderBy: [{ date: 'desc' }, { id: 'desc' }] },
      },
    });
    if (!c) throw new NotFoundException('Client introuvable.');
    const a = (await accounts(this.db, [id])).get(id)!;
    const left = remainingDebts(c);
    return {
      id: c.id, name: c.name, address: c.address, phone: c.phone, observation: c.observation,
      totals: {
        purchases: a.sales.sub(a.returns), paidAtSale: a.paidAtSale.sub(a.refunded), payments: a.payments,
        paid: a.paidAtSale.sub(a.refunded).add(a.payments), balance: balanceOf(a),
      },
      sales: c.sales.map((s) => ({
        id: s.id, invoiceNo: s.invoiceNo, date: s.date, observation: s.observation, paid: paidOn(s, left.get(saleKey(s.id))!), total: s.total, paidAtSale: s.paidAtSale, dueDate: s.dueDate,
        returned: sum(s.returns.map((r) => r.amount)), credit: s.total.sub(s.paidAtSale), remaining: left.get(saleKey(s.id)),
      })),
      credits: c.credits.map((k) => ({
        id: k.id, date: k.date, amount: k.amount, reason: k.reason, observation: k.observation, user: k.user.fullName,
        remaining: left.get(creditKey(k.id)),
      })),
      payments: c.payments.map((p) => ({
        id: p.id, date: p.date, amount: p.amount, observation: p.observation, user: p.user.fullName, paymentMethod: p.paymentMethod,
        saleId: p.saleId, invoiceNo: p.sale?.invoiceNo ?? null, balanceAfter: balanceAfter(c, p),
      })),
    };
  }

  @RequirePermission('CLIENTS')
  @Post()
  async create(@Body() dto: ClientDto, @CurrentUser() me: User) {
    const client = await this.db.$transaction(async (tx) => {
      const c = await tx.client.create({ data: dto });
      await audit(tx, me.id, 'CREATE', 'client', c.id, { name: c.name });
      return c;
    });
    this.events.changed('clients');
    return client;
  }

  @RequirePermission('CLIENTS')
  @Patch(':id')
  async update(@Param('id', ParseIntPipe) id: number, @Body() dto: ClientDto, @CurrentUser() me: User) {
    const client = await this.db.$transaction(async (tx) => {
      const before = await tx.client.findUnique({ where: { id } });
      if (!before) throw new NotFoundException('Client introuvable.');
      const c = await tx.client.update({ where: { id }, data: dto });
      await audit(tx, me.id, 'UPDATE', 'client', id, { before, after: c });
      return c;
    });
    this.events.changed('clients');
    return client;
  }

  @RequirePermission('CREDITS')
  @Post(':id/payments')
  async pay(@Param('id', ParseIntPipe) id: number, @Body() dto: PaymentDto, @CurrentUser() me: User) {
    try {
      const payment = await this.db.$transaction(async (tx) => {
        await assertDayOpen(tx);
        await lockClient(tx, id);
        const known = await tx.payment.findUnique({ where: { requestId: dto.requestId } });
        if (known) return known;
        const a = (await accounts(tx, [id])).get(id);
        if (!a) throw new NotFoundException('Client introuvable.');
        if (balanceOf(a).lt(dto.amount)) {
          throw new ConflictException(`Le versement dépasse la dette restante (${balanceOf(a).toFixed(2)} DA).`);
        }
        if (dto.saleId !== undefined) {
          this.assertRoom(await tx.client.findUniqueOrThrow({ where: { id }, include: ledger }), dto.saleId, dto.amount);
        }
        const p = await tx.payment.create({ data: { ...dto, clientId: id, userId: me.id } });
        await audit(tx, me.id, 'CREATE', 'payment', p.id, { clientId: id, amount: dto.amount, saleId: dto.saleId, paymentMethod: p.paymentMethod });
        return p;
      });
      this.events.changed('payments');
      return { id: payment.id, balance: balanceOf((await accounts(this.db, [id])).get(id)!) };
    } catch (e) {
      if (isDuplicateRequest(e)) throw new ConflictException('Ce versement est déjà enregistré.');
      throw e;
    }
  }

  /** Un versement rattaché ne dépasse jamais le reste dû de sa facture. */
  private assertRoom(c: Prisma.ClientGetPayload<{ include: typeof ledger }>, saleId: number, amount: number) {
    const sale = c.sales.find((s) => s.id === saleId);
    if (!sale) throw new NotFoundException("Cette facture n'existe pas pour ce client.");
    const left = remainingDebts(c).get(saleKey(saleId))!;
    if (left.lt(amount)) throw new ConflictException(`Le versement dépasse le reste dû de ${sale.invoiceNo} (${left.toFixed(2)} DA).`);
  }

  @RequirePermission('CREDITS')
  @Patch('payments/:id')
  @HttpCode(204)
  async updatePayment(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdatePaymentDto, @CurrentUser() me: User) {
    await this.db.$transaction(async (tx) => {
      const { before, client } = await this.lockPayment(tx, id);
      const day = dayOf(before.date);
      const moved = dto.date !== day;
      const paymentMethod = dto.paymentMethod ?? before.paymentMethod;
      if (moved || !before.amount.eq(dto.amount) || paymentMethod !== before.paymentMethod) {
        await assertDayOpen(tx, day);
        if (moved) await assertDayOpen(tx, dto.date);
      }
      const balance = balanceOf((await accounts(tx, [client.id])).get(client.id)!).add(before.amount);
      if (before.amount.lt(dto.amount) && balance.lt(dto.amount)) {
        throw new ConflictException(`Le versement dépasse la dette restante (${balance.toFixed(2)} DA).`);
      }
      if (before.saleId !== null) {
        const sale = client.sales.find((s) => s.id === before.saleId)!;
        if (dto.date < dayOf(sale.date)) throw new ConflictException(`Ce versement concerne ${sale.invoiceNo}, du ${dayOf(sale.date).split('-').reverse().join('/')} : il ne peut pas la précéder.`);
        if (before.amount.lt(dto.amount)) this.assertRoom({ ...client, payments: client.payments.filter((p) => p.id !== id) }, before.saleId, dto.amount);
      }
      let date = before.date;
      if (moved) {
        // Placé après les dettes de ce même jour, dont l'heure n'a pas de sens pour l'utilisateur
        const sameDay = [...client.sales, ...client.credits].map((x) => x.date).filter((d) => dayOf(d) === dto.date);
        date = new Date(Math.max(+moveToDay(before.date, dto.date), ...sameDay.map(Number)));
        const after = balanceAfter({ ...client, payments: client.payments.map((p) => (p.id === id ? { ...p, date, amount: D(dto.amount) } : p)) }, { id, date });
        if (after.lt(0)) {
          throw new ConflictException(`À cette date, le client ne devait que ${Prisma.Decimal.max(0, after.add(dto.amount)).toFixed(2)} DA.`);
        }
      }
      const p = await tx.payment.update({ where: { id }, data: { amount: dto.amount, date, paymentMethod, observation: dto.observation } });
      await audit(tx, me.id, 'UPDATE', 'payment', id, {
        client: client.name, before: { amount: before.amount, date: before.date, paymentMethod: before.paymentMethod, observation: before.observation },
        after: { amount: p.amount, date: p.date, paymentMethod, observation: p.observation },
      });
    });
    this.events.changed('payments');
  }

  @RequirePermission('CREDITS')
  @Delete('payments/:id')
  @HttpCode(204)
  async cancelPayment(@Param('id', ParseIntPipe) id: number, @CurrentUser() me: User) {
    await this.db.$transaction(async (tx) => {
      const { before, client } = await this.lockPayment(tx, id);
      await assertDayOpen(tx, dayOf(before.date));
      await tx.payment.delete({ where: { id } });
      await audit(tx, me.id, 'CANCEL', 'payment', id, { client: client.name, amount: before.amount, date: before.date, observation: before.observation });
    });
    this.events.changed('payments');
  }

  private async lockPayment(tx: Tx, id: number) {
    const found = await tx.payment.findUnique({ where: { id } });
    if (!found) throw new NotFoundException('Versement introuvable.');
    await lockClient(tx, found.clientId);
    const client = await tx.client.findUniqueOrThrow({ where: { id: found.clientId }, include: ledger });
    const before = client.payments.find((p) => p.id === id);
    if (!before) throw new NotFoundException('Versement introuvable.');
    return { before, client };
  }

  /** Dette ajoutée à la main : ni vente, ni mouvement de caisse. */
  @RequirePermission('CREDITS')
  @Post(':id/credits')
  async addCredit(@Param('id', ParseIntPipe) id: number, @Body() dto: ClientCreditDto, @CurrentUser() me: User) {
    try {
      const credit = await this.db.$transaction(async (tx) => {
        await lockClient(tx, id);
        const known = await tx.clientCredit.findUnique({ where: { requestId: dto.requestId } });
        if (known) return known;
        if (!(await tx.client.findUnique({ where: { id } }))) throw new NotFoundException('Client introuvable.');
        const k = await tx.clientCredit.create({ data: { ...dto, clientId: id, userId: me.id } });
        await audit(tx, me.id, 'CREATE', 'credit', k.id, { clientId: id, amount: dto.amount, reason: dto.reason, observation: dto.observation });
        return k;
      });
      this.events.changed('credits');
      return { id: credit.id };
    } catch (e) {
      if (isDuplicateRequest(e)) throw new ConflictException('Ce crédit est déjà enregistré.');
      throw e;
    }
  }

  @RequirePermission('CREDITS')
  @Delete('credits/:id')
  @HttpCode(204)
  async cancelCredit(@Param('id', ParseIntPipe) id: number, @CurrentUser() me: User) {
    await this.db.$transaction(async (tx) => {
      const found = await tx.clientCredit.findUnique({ where: { id }, include: { client: true } });
      if (!found) throw new NotFoundException('Crédit introuvable.');
      await lockClient(tx, found.clientId);
      if (balanceOf((await accounts(tx, [found.clientId])).get(found.clientId)!).lt(found.amount)) {
        throw new BadRequestException("Ce crédit a déjà été remboursé, au moins en partie. Annulez d'abord les versements concernés.");
      }
      await tx.clientCredit.delete({ where: { id } });
      await audit(tx, me.id, 'CANCEL', 'credit', id, { client: found.client.name, amount: found.amount, reason: found.reason, observation: found.observation });
    });
    this.events.changed('credits');
  }
}
