import { Body, ConflictException, Controller, Get, NotFoundException, Param, ParseIntPipe, Patch, Post, Query } from '@nestjs/common';
import { Prisma, User } from '@prisma/client';
import { can, CurrentUser, RequirePermission } from './auth.guard';
import { assertDayOpen, audit, containsText, D, Decimal, isDuplicateRequest, page, paged, sum, today, Tx } from './common';
import { ClientDto, PaymentDto } from './dto';
import { EventsGateway } from './events.gateway';
import { PrismaService } from './prisma.service';

type Account = { id: number; sales: Decimal; paidAtSale: Decimal; returns: Decimal; refunded: Decimal; payments: Decimal };
/** Dette = ventes - payé à la vente - retours + remboursements - versements. Jamais stockée, toujours recalculée. */
export const balanceOf = (a: Account) => a.sales.sub(a.paidAtSale).sub(a.returns).add(a.refunded).sub(a.payments);

export async function accounts(tx: Tx, ids?: number[]) {
  const filter = ids ? Prisma.sql`WHERE c."id" IN (${Prisma.join(ids.length ? ids : [0])})` : Prisma.empty;
  const rows = await tx.$queryRaw<Account[]>`
    SELECT c."id", COALESCE(s.total, 0) AS "sales", COALESCE(s.paid, 0) AS "paidAtSale",
      COALESCE(r.amount, 0) AS "returns", COALESCE(r.refunded, 0) AS "refunded", COALESCE(p.amount, 0) AS "payments"
    FROM "Client" c
    LEFT JOIN (SELECT "clientId", SUM("total") total, SUM("paidAtSale") paid FROM "Sale" GROUP BY 1) s ON s."clientId" = c."id"
    LEFT JOIN (SELECT x."clientId", SUM(y."amount") amount, SUM(y."refunded") refunded
      FROM "SaleReturn" y JOIN "Sale" x ON x."id" = y."saleId" GROUP BY 1) r ON r."clientId" = c."id"
    LEFT JOIN (SELECT "clientId", SUM("amount") amount FROM "Payment" GROUP BY 1) p ON p."clientId" = c."id"
    ${filter}`;
  return new Map(rows.map((r) => [r.id, r]));
}

type OpenSale = { id: number; total: Decimal; paidAtSale: Decimal; returns: { amount: Decimal; refunded: Decimal }[] };
/** Les versements soldent les factures les plus anciennes d'abord. Rend le reste dû par facture. */
export function remainingBySale(sales: OpenSale[], payments: Decimal) {
  const due = sales.map((s) => ({
    id: s.id, left: s.total.sub(s.paidAtSale).sub(sum(s.returns.map((r) => r.amount.sub(r.refunded)))),
  }));
  let pool = payments.add(sum(due.filter((d) => d.left.lt(0)).map((d) => d.left.neg())));
  const out = new Map<number, Decimal>();
  for (const { id, left } of due.sort((a, b) => a.id - b.id)) {
    const used = left.gt(0) ? Prisma.Decimal.min(left, pool) : D(0);
    pool = pool.sub(used);
    out.set(id, left.gt(0) ? left.sub(used) : D(0));
  }
  return out;
}

export const lockClient = (tx: Tx, id: number) => tx.$executeRaw`SELECT 1 FROM "Client" WHERE "id" = ${id} FOR UPDATE`;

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
    if (!can(me, 'CLIENTS', 'CREDITS')) return paged(rows);
    const acc = await accounts(this.db, rows.map((r) => r.id));
    return paged(rows.map((r) => ({ ...r, balance: balanceOf(acc.get(r.id)!) })));
  }

  @RequirePermission('CREDITS')
  @Get('credits')
  async credits(@Query('q') q = '') {
    const acc = await accounts(this.db);
    const clients = await this.db.client.findMany({
      where: { ...(q ? { name: containsText(String(q)) } : {}), sales: { some: {} } },
      include: {
        sales: { include: { returns: true } },
        payments: { orderBy: { id: 'desc' }, take: 1 },
      },
      orderBy: { name: 'asc' },
    });
    const limit = new Date(`${today()}T00:00:00Z`);
    const rows = clients
      // Seuls les clients ayant déjà eu un crédit
      .filter((c) => c.sales.some((s) => s.total.gt(s.paidAtSale)))
      .map((c) => {
        const a = acc.get(c.id)!;
        const left = remainingBySale(c.sales, a.payments);
        const late = c.sales.filter((s) => s.dueDate && s.dueDate < limit && left.get(s.id)!.gt(0));
        return {
          id: c.id, name: c.name, phone: c.phone, balance: balanceOf(a), payments: a.payments,
          lastPayment: c.payments[0]?.date ?? null, overdue: sum(late.map((s) => left.get(s.id)!)),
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
        sales: { include: { returns: true }, orderBy: { id: 'desc' } },
        payments: { include: { user: true }, orderBy: { id: 'desc' } },
      },
    });
    if (!c) throw new NotFoundException('Client introuvable.');
    const a = (await accounts(this.db, [id])).get(id)!;
    const left = remainingBySale(c.sales, a.payments);
    return {
      id: c.id, name: c.name, address: c.address, phone: c.phone, observation: c.observation,
      totals: {
        purchases: a.sales.sub(a.returns), paidAtSale: a.paidAtSale.sub(a.refunded), payments: a.payments,
        paid: a.paidAtSale.sub(a.refunded).add(a.payments), balance: balanceOf(a),
      },
      sales: c.sales.map((s) => ({
        id: s.id, invoiceNo: s.invoiceNo, date: s.date, total: s.total, paidAtSale: s.paidAtSale, dueDate: s.dueDate,
        returned: sum(s.returns.map((r) => r.amount)), credit: s.total.sub(s.paidAtSale), remaining: left.get(s.id),
      })),
      payments: c.payments.map((p) => ({
        id: p.id, date: p.date, amount: p.amount, observation: p.observation, user: p.user.fullName,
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
        const p = await tx.payment.create({ data: { ...dto, clientId: id, userId: me.id } });
        await audit(tx, me.id, 'CREATE', 'payment', p.id, { clientId: id, amount: dto.amount });
        return p;
      });
      this.events.changed('payments');
      return { id: payment.id, balance: balanceOf((await accounts(this.db, [id])).get(id)!) };
    } catch (e) {
      if (isDuplicateRequest(e)) throw new ConflictException('Ce versement est déjà enregistré.');
      throw e;
    }
  }
}
