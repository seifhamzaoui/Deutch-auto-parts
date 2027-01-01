import {
  BadRequestException, Body, ConflictException, Controller, Get, HttpCode, Param, Post, Query, UseGuards,
} from '@nestjs/common';
import { Prisma, User } from '@prisma/client';
import { can, CurrentUser, OwnerOnly } from './auth.guard';
import { accounts, balanceOf } from './clients.controller';
import { assertDayOpen, audit, D, page, paged, parseDay, period, sum, today, Tx } from './common';
import { CARD, CashOutDto, CloseDayDto, OpenDayDto } from './dto';
import { EventsGateway } from './events.gateway';
import { PinGuard } from './pin';
import { PrismaService } from './prisma.service';

/** Journal d'une période : sert au jour, à la clôture et au journal périodique. */
async function journal(tx: Tx, from: string, to: string) {
  const date = period(from, to);
  const [sales, returns, payments, cashOuts, days] = await Promise.all([
    tx.sale.findMany({ where: { date }, include: { client: true }, orderBy: [{ date: 'asc' }, { id: 'asc' }] }),
    tx.saleReturn.findMany({ where: { date }, include: { sale: { include: { client: true } } }, orderBy: { id: 'asc' } }),
    tx.payment.findMany({ where: { date }, include: { client: true, sale: true }, orderBy: { id: 'asc' } }),
    tx.cashOut.findMany({ where: { date }, include: { user: true }, orderBy: { id: 'asc' } }),
    tx.cashDay.findMany({ where: { date: { gte: parseDay(from), lte: parseDay(to) } } }),
  ]);
  // Ventes de pièces uniquement. Un paiement partiel couvre d'abord les pièces, puis la main-d'œuvre.
  const saleRows = sales.map((s) => {
    const parts = s.total.sub(s.labor);
    const paid = Prisma.Decimal.min(s.paidAtSale, parts);
    return { id: s.id, invoiceNo: s.invoiceNo, date: s.date, client: s.client.name, method: s.paymentMethod, total: parts, paid, remaining: parts.sub(paid) };
  });
  const laborRows = sales.filter((s) => s.labor.gt(0)).map((s) => {
    const paid = Prisma.Decimal.max(0, s.paidAtSale.sub(s.total.sub(s.labor)));
    return {
      id: s.id, invoiceNo: s.invoiceNo, date: s.date, client: s.client.name, observation: s.observation, amount: s.labor, paid, remaining: s.labor.sub(paid),
    };
  });
  const returnRows = returns.map((r) => ({
    id: r.id, saleId: r.saleId, invoiceNo: r.sale.invoiceNo, date: r.date, client: r.sale.client.name, amount: r.amount, refunded: r.refunded, reason: r.reason,
  }));
  const paymentRows = payments.map((p) => ({
    id: p.id, date: p.date, client: p.client.name, amount: p.amount, method: p.paymentMethod, saleId: p.saleId, invoiceNo: p.sale?.invoiceNo ?? null,
  }));
  // Total passé au terminal, main-d'œuvre comprise : il se compare au relevé du TPE
  const cardRows = [
    ...sales.filter((s) => s.paymentMethod === CARD && s.paidAtSale.gt(0))
      .map((s) => ({ id: `s${s.id}`, origin: 'Vente', date: s.date, client: s.client.name, saleId: s.id as number | null, invoiceNo: s.invoiceNo as string | null, amount: s.paidAtSale })),
    ...paymentRows.filter((p) => p.method === CARD).map(({ id, method, ...p }) => ({ ...p, id: `p${id}`, origin: 'Versement' })),
  ].sort((a, b) => +a.date - +b.date);
  const offCard = <T extends { method: string }>(xs: T[]) => xs.filter((x) => x.method !== CARD);
  const t = {
    openingFund: sum(days.map((d) => d.openingFund)),
    sales: sum(saleRows.map((s) => s.total)), collected: sum(saleRows.map((s) => s.paid)),
    credits: sum(saleRows.map((s) => s.remaining)), payments: sum(payments.map((p) => p.amount)),
    cashOuts: sum(cashOuts.map((c) => c.amount)), returns: sum(returnRows.map((r) => r.amount)),
    refunds: sum(returnRows.map((r) => r.refunded)),
    labor: sum(laborRows.map((l) => l.amount)), card: sum(cardRows.map((c) => c.amount)),
    cashCollected: sum([...offCard(saleRows).map((s) => s.paid), ...offCard(paymentRows).map((p) => p.amount)]),
  };
  return {
    sales: saleRows, labor: laborRows, returns: returnRows, payments: paymentRows, cards: cardRows,
    cashOuts: cashOuts.map((c) => ({
      id: c.id, date: c.date, amount: c.amount, reason: c.reason, observation: c.observation, user: c.user.fullName,
    })),
    totals: t,
    // Ni main-d'œuvre, ni carte
    theoreticalCash: t.openingFund.add(t.cashCollected).sub(t.cashOuts).sub(t.refunds),
  };
}

const lockDay = (tx: Tx, date: string) => tx.$executeRaw`SELECT 1 FROM "CashDay" WHERE "date" = ${date}::date FOR UPDATE`;

@OwnerOnly()
@UseGuards(PinGuard)
@Controller('journal')
export class JournalController {
  constructor(private db: PrismaService, private events: EventsGateway) {}

  @Get('day/:date')
  async day(@Param('date') date: string) {
    const day = await this.db.cashDay.findUnique({ where: { date: parseDay(date) } });
    return {
      date, isToday: date === today(),
      day: day && {
        openingFund: day.openingFund, closedAt: day.closedAt, theoreticalCash: day.theoreticalCash, countedCash: day.countedCash,
        difference: day.closedAt ? day.countedCash!.sub(day.theoreticalCash!) : null,
      },
      ...(await journal(this.db, date, date)),
      // Une journée clôturée garde la caisse théorique calculée à sa clôture
      ...(day?.closedAt && { theoreticalCash: day.theoreticalCash! }),
    };
  }

  @Get('period')
  async period(@Query('from') from: string, @Query('to') to: string) {
    return { from, to, ...(await journal(this.db, from, to)) };
  }

  @Get('days')
  async days(@Query('page') p?: string) {
    const rows = await this.db.cashDay.findMany({ orderBy: { date: 'desc' }, include: { closedBy: true }, ...page(p) });
    return paged(rows.map((d) => ({
      date: d.date.toISOString().slice(0, 10), openingFund: d.openingFund, theoreticalCash: d.theoreticalCash,
      countedCash: d.countedCash, closedAt: d.closedAt, closedBy: d.closedBy?.fullName ?? null,
      difference: d.closedAt ? d.countedCash!.sub(d.theoreticalCash!) : null,
    })));
  }

  /** Ouvre la journée, ou corrige le fond de caisse tant qu'elle n'est pas clôturée. */
  @Post('open')
  @HttpCode(204)
  async open(@Body() dto: OpenDayDto, @CurrentUser() me: User) {
    const date = parseDay(dto.date);
    if (dto.date > today()) throw new BadRequestException('Cette date est dans le futur.');
    await this.db.$transaction(async (tx) => {
      await lockDay(tx, dto.date);
      const day = await tx.cashDay.findUnique({ where: { date } });
      if (day?.closedAt) throw new ConflictException('Cette journée est clôturée.');
      await tx.cashDay.upsert({
        where: { date }, create: { date, openingFund: dto.openingFund, openedById: me.id }, update: { openingFund: dto.openingFund },
      });
      await audit(tx, me.id, day ? 'UPDATE' : 'OPEN', 'cashDay', dto.date, { before: day?.openingFund, after: dto.openingFund });
    });
    this.events.changed('journal');
  }

  @Post('day/:date/close')
  @HttpCode(204)
  async close(@Param('date') date: string, @Body() dto: CloseDayDto, @CurrentUser() me: User) {
    const key = parseDay(date);
    await this.db.$transaction(async (tx) => {
      await lockDay(tx, date); // attend la fin des ventes en cours
      const day = await tx.cashDay.findUnique({ where: { date: key } });
      if (!day) throw new ConflictException("Saisissez d'abord le fond de caisse.");
      if (day.closedAt) throw new ConflictException('Cette journée est déjà clôturée.');
      const { theoreticalCash } = await journal(tx, date, date);
      await tx.cashDay.update({
        where: { date: key }, data: { theoreticalCash, countedCash: dto.countedCash, closedAt: new Date(), closedById: me.id },
      });
      await audit(tx, me.id, 'CLOSE', 'cashDay', date, { theoreticalCash, countedCash: dto.countedCash });
    }, { timeout: 30_000 });
    this.events.changed('journal');
  }

  @Post('day/:date/reopen')
  @HttpCode(204)
  async reopen(@Param('date') date: string, @CurrentUser() me: User) {
    const key = parseDay(date);
    await this.db.$transaction(async (tx) => {
      await lockDay(tx, date);
      const day = await tx.cashDay.findUnique({ where: { date: key } });
      if (!day?.closedAt) throw new ConflictException("Cette journée n'est pas clôturée.");
      await tx.cashDay.update({ where: { date: key }, data: { theoreticalCash: null, countedCash: null, closedAt: null, closedById: null } });
      // L'ancienne clôture reste dans l'historique
      await audit(tx, me.id, 'REOPEN', 'cashDay', date, { theoreticalCash: day.theoreticalCash, countedCash: day.countedCash });
    });
    this.events.changed('journal');
  }

  @Post('cash-outs')
  async cashOut(@Body() dto: CashOutDto, @CurrentUser() me: User) {
    const c = await this.db.$transaction(async (tx) => {
      await assertDayOpen(tx);
      const row = await tx.cashOut.create({ data: { ...dto, userId: me.id } });
      await audit(tx, me.id, 'CREATE', 'cashOut', row.id, dto);
      return row;
    });
    this.events.changed('journal');
    return { id: c.id };
  }
}

@OwnerOnly()
@UseGuards(PinGuard)
@Controller('profits')
export class ProfitsController {
  constructor(private db: PrismaService) {}

  @Get()
  async profits(@Query('from') from: string, @Query('to') to: string) {
    const date = period(from, to);
    const [sales, returns] = await Promise.all([
      this.db.sale.findMany({ where: { date }, include: { lines: true } }),
      this.db.saleReturn.findMany({ where: { date }, include: { lines: { include: { saleLine: true } } } }),
    ]);
    // Une ligne par pièce, prix d'achat final et prix de vente : la formule reste exacte sur chaque ligne.
    const rows = new Map<string, {
      productId: number; designation: string; reference: string; unitCost: ReturnType<typeof D>; unitPrice: ReturnType<typeof D>; quantity: number;
    }>();
    const add = (l: (typeof sales)[number]['lines'][number], quantity: number) => {
      const key = `${l.productId}|${l.unitCost}|${l.unitPrice}`;
      const row = rows.get(key);
      if (row) row.quantity += quantity;
      else rows.set(key, { productId: l.productId, designation: l.designation, reference: l.reference, unitCost: l.unitCost, unitPrice: l.unitPrice, quantity });
    };
    for (const s of sales) for (const l of s.lines) add(l, l.quantity);
    let discounts = sum(sales.map((s) => s.discount));
    for (const r of returns) {
      for (const l of r.lines) add(l.saleLine, -l.quantity);
      discounts = discounts.sub(sum(r.lines.map((l) => l.saleLine.unitPrice.mul(l.quantity))).sub(r.amount));
    }
    const list = [...rows.values()].filter((r) => r.quantity).map((r) => {
      const unitProfit = r.unitPrice.sub(r.unitCost);
      return { ...r, unitProfit, profit: unitProfit.mul(r.quantity) };
    }).sort((a, b) => b.profit.comparedTo(a.profit));
    const gross = sum(list.map((r) => r.profit));
    return { from, to, rows: list, gross, discounts, total: gross.sub(discounts) };
  }
}

@Controller()
export class DashboardController {
  constructor(private db: PrismaService) {}

  /** Chaque chiffre n'est envoyé qu'aux utilisateurs autorisés à le voir. */
  @Get('dashboard')
  async dashboard(@CurrentUser() me: User) {
    const credits = can(me, 'CREDITS');
    const stock = can(me, 'STOCK_VIEW', 'STOCK_EDIT');
    const sales = can(me, 'SALES', 'INVOICES');
    const balances = credits ? [...(await accounts(this.db)).values()].map(balanceOf).filter((b) => b.gt(0)) : [];
    return {
      ...(credits && {
        debtors: balances.length,
        lastPayments: (await this.db.payment.findMany({ include: { client: true }, orderBy: { id: 'desc' }, take: 5 }))
          .map((p) => ({ id: p.id, clientId: p.clientId, client: p.client.name, date: p.date, amount: p.amount })),
      }),
      ...(stock && {
        references: await this.db.product.count({ where: { archived: false, quantity: { gt: 0 } } }),
      }),
      ...(sales && {
        lastSales: (await this.db.sale.findMany({ include: { client: true }, orderBy: { id: 'desc' }, take: 5 }))
          .map((s) => ({ id: s.id, invoiceNo: s.invoiceNo, client: s.client.name, date: s.date, total: s.total })),
      }),
    };
  }

  @OwnerOnly()
  @Get('audit')
  async audit(@Query('entity') entity?: string, @Query('page') p?: string) {
    const rows = await this.db.auditLog.findMany({
      where: entity ? { entity: String(entity) } : {}, include: { user: true }, orderBy: { id: 'desc' }, ...page(p),
    });
    return paged(rows.map((r) => ({
      id: String(r.id), date: r.createdAt, user: r.user?.fullName ?? 'Système', action: r.action, entity: r.entity,
      entityId: r.entityId, details: r.details,
    })));
  }
}
