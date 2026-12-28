import {
  BadRequestException, Body, ConflictException, Controller, Get, NotFoundException, Param, ParseIntPipe, Post, Put, Query,
} from '@nestjs/common';
import { Prisma, User } from '@prisma/client';
import { can, CurrentUser, RequirePermission } from './auth.guard';
import { accounts, balanceOf, lockClient, remainingDebts, saleKey } from './clients.controller';
import { assertDayOpen, audit, containsText, D, dayOf, Decimal, isDuplicateRequest, moveToDay, page, paged, parseDay, round2, sum, Tx } from './common';
import { CreateReturnDto, CreateSaleDto, UpdateSaleDto } from './dto';
import { EventsGateway } from './events.gateway';
import { PrismaService } from './prisma.service';

const full = {
  client: true, user: true,
  lines: { include: { product: { include: { references: true } }, returnLines: true }, orderBy: { id: 'asc' as const } },
  returns: { include: { user: true, lines: true }, orderBy: { id: 'asc' as const } },
} satisfies Prisma.SaleInclude;
type FullSale = Prisma.SaleGetPayload<{ include: typeof full }>;

/** Vue d'une facture. Le prix de revient (unitCost) n'est jamais envoyé ici. */
const view = (s: FullSale) => ({
  id: s.id, invoiceNo: s.invoiceNo, type: s.type, date: s.date, plate: s.plate, vin: s.vin, observation: s.observation,
  client: { id: s.client.id, name: s.client.name, address: s.client.address, phone: s.client.phone },
  user: s.user.fullName, discount: s.discount, labor: s.labor, total: s.total, paid: s.paidAtSale, paymentMethod: s.paymentMethod, remaining: s.total.sub(s.paidAtSale),
  dueDate: s.dueDate,
  lines: s.lines.map((l) => ({
    id: l.id, productId: l.productId, inStock: l.product.quantity, designation: l.designation, reference: l.reference, quantity: l.quantity, unitPrice: l.unitPrice,
    total: l.unitPrice.mul(l.quantity), returned: l.returnLines.reduce((n, r) => n + r.quantity, 0),
    oem: l.product.references.filter((r) => r.type === 'OEM').map((r) => r.value),
    manufacturer: l.product.references.filter((r) => r.type === 'MANUFACTURER').map((r) => r.value),
  })),
  returns: s.returns.map((r) => ({
    id: r.id, date: r.date, amount: r.amount, refunded: r.refunded, reason: r.reason, user: r.user.fullName,
    pieces: r.lines.reduce((n, l) => n + l.quantity, 0),
  })),
});

/** Nombre de pièces par fiche. */
function pieces(lines: { productId: number; quantity: number }[]) {
  const out = new Map<number, number>();
  for (const l of lines) out.set(l.productId, (out.get(l.productId) ?? 0) + l.quantity);
  return out;
}

const cleanVin = (s?: string) => s?.replace(/[\s-]/g, '').toUpperCase() || null;

@Controller('sales')
export class SalesController {
  constructor(private db: PrismaService, private events: EventsGateway) {}

  @RequirePermission('SALES', 'INVOICES')
  @Get()
  async list(@Query('q') q = '', @Query('page') p?: string) {
    const text = containsText(String(q));
    const rows = await this.db.sale.findMany({
      where: q ? {
        OR: [{ invoiceNo: text }, { client: { name: text } }, { plate: text }, { vin: containsText(cleanVin(String(q)) ?? '') }],
      } : {},
      include: { client: true, returns: true }, orderBy: { id: 'desc' }, ...page(p),
    });
    return paged(rows.map((s) => ({
      id: s.id, invoiceNo: s.invoiceNo, date: s.date, client: s.client.name, type: s.type, plate: s.plate, total: s.total,
      paid: s.paidAtSale, remaining: s.total.sub(s.paidAtSale), returned: sum(s.returns.map((r) => r.amount)),
    })));
  }

  /** Factures d'un véhicule. */
  @RequirePermission('SALES', 'INVOICES')
  @Get('vehicle')
  async vehicle(@Query('vin') vin = '') {
    const v = cleanVin(String(vin));
    if (!v || v.length < 4) throw new BadRequestException('Saisissez au moins 4 caractères du VIN.');
    return (await this.db.sale.findMany({ where: { vin: containsText(v) }, include: full, orderBy: [{ date: 'desc' }, { id: 'desc' }], take: 200 })).map(view);
  }

  @RequirePermission('SALES', 'INVOICES')
  @Get(':id')
  async get(@Param('id', ParseIntPipe) id: number, @CurrentUser() me: User) {
    const s = await this.db.sale.findUnique({ where: { id }, include: full });
    if (!s) throw new NotFoundException('Facture introuvable.');
    return { ...view(s), ...(can(me, 'CLIENTS', 'CREDITS') && { debt: await this.debtAt(s) }) };
  }

  /** Dettes antérieures à cette facture, et reste dû sur elle aujourd'hui : utilisés seulement à l'impression. */
  private async debtAt(s: FullSale) {
    const c = await this.db.client.findUniqueOrThrow({
      where: { id: s.clientId }, include: { sales: { include: { returns: true } }, credits: true, payments: true },
    });
    const own = saleKey(s.id);
    const debts = [...remainingDebts(c, sum(c.payments.map((p) => p.amount)))];
    const at = debts.findIndex(([key]) => key === own); // déjà dans l'ordre des dates
    return { previous: sum(debts.slice(0, at).map(([, left]) => left)), current: debts[at][1] };
  }

  @RequirePermission('SALES')
  @Post()
  async create(@Body() dto: CreateSaleDto, @CurrentUser() me: User) {
    const { vin, labor, total } = this.check(dto);
    try {
      const id = await this.db.$transaction(async (tx) => {
        await assertDayOpen(tx);
        const clientId = await this.clientFor(tx, dto);
        await lockClient(tx, clientId);

        const wanted = pieces(dto.lines);
        const after = await this.moveStock(tx, new Map([...wanted].map(([k, n]) => [k, -n])));
        const { value: number } = await tx.counter.upsert({
          where: { name: 'invoice' }, create: { name: 'invoice', value: 1 }, update: { value: { increment: 1 } },
        });
        const sale = await tx.sale.create({
          data: {
            requestId: dto.requestId, invoiceNo: `FAC-${String(number).padStart(3, '0')}`, type: dto.type, clientId, vin,
            observation: dto.observation, discount: dto.discount, labor, total, paidAtSale: dto.paid, paymentMethod: dto.paymentMethod,
            dueDate: dto.dueDate && total.gt(dto.paid) ? parseDay(dto.dueDate) : null, userId: me.id,
            lines: { create: await this.newLines(tx, dto.lines) },
          },
        });
        for (const [productId, quantity] of wanted) {
          await tx.stockMovement.create({
            data: {
              productId, type: 'SALE', quantity: -quantity, quantityAfter: after.get(productId)!, sourceId: sale.id,
              reason: sale.invoiceNo, userId: me.id,
            },
          });
        }
        await audit(tx, me.id, 'CREATE', 'sale', sale.id, { invoiceNo: sale.invoiceNo, total, labor, paid: dto.paid, discount: dto.discount });
        return sale.id;
      }, { timeout: 30_000, maxWait: 15_000 });
      this.events.changed('sales');
      return this.get(id, me);
    } catch (e) {
      if (!isDuplicateRequest(e)) throw e;
      return this.get((await this.db.sale.findUniqueOrThrow({ where: { requestId: dto.requestId } })).id, me);
    }
  }

  /** Corrige une facture : le stock, le chiffre d'affaires, le bénéfice et le solde du client suivent. */
  @RequirePermission('SALES')
  @Put(':id')
  async update(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateSaleDto, @CurrentUser() me: User) {
    const { vin, labor, total } = this.check(dto);
    await this.db.$transaction(async (tx) => {
      const found = await tx.sale.findUnique({ where: { id }, select: { clientId: true } });
      if (!found) throw new NotFoundException('Facture introuvable.');
      const clientId = await this.clientFor(tx, dto);
      for (const c of [...new Set([found.clientId, clientId])].sort((a, b) => a - b)) await lockClient(tx, c);
      const old = await tx.sale.findUniqueOrThrow({ where: { id }, include: full });
      if (old.clientId !== found.clientId) throw new ConflictException('Cette facture a été modifiée entre-temps. Rouvrez-la et recommencez.');

      // La caisse d'une journée clôturée ne change plus ; le reste de la facture peut être corrigé.
      const day = dayOf(old.date);
      const moved = dto.date !== day;
      if (!old.paidAtSale.eq(dto.paid) || (moved && dto.paid > 0)) {
        await assertDayOpen(tx, day);
        if (moved) await assertDayOpen(tx, dto.date);
      }

      const kept = new Map<number, (typeof dto.lines)[number]>();
      for (const l of dto.lines) {
        if (l.id === undefined) continue;
        const known = old.lines.find((x) => x.id === l.id);
        if (!known || known.productId !== l.productId || kept.has(l.id)) {
          throw new ConflictException('Cette facture a été modifiée entre-temps. Rouvrez-la et recommencez.');
        }
        kept.set(l.id, l);
      }
      const added = dto.lines.filter((l) => l.id === undefined);
      // Les retours ont été valorisés avec ces prix : les changer fausserait les montants déjà rendus.
      const same = !added.length && old.discount.eq(dto.discount) &&
        old.lines.every((l) => kept.get(l.id)?.quantity === l.quantity && l.unitPrice.eq(kept.get(l.id)!.unitPrice));
      if (old.returns.length && !same) {
        throw new ConflictException('Cette facture a un retour enregistré : ses pièces, ses prix et sa remise ne peuvent plus être modifiés.');
      }

      const delta = pieces(old.lines);
      for (const [productId, n] of pieces(dto.lines)) delta.set(productId, (delta.get(productId) ?? 0) - n);
      for (const [k, n] of delta) if (!n) delta.delete(k);
      const after = await this.moveStock(tx, delta);
      for (const [productId, quantity] of delta) {
        await tx.stockMovement.create({
          data: {
            productId, type: 'CORRECTION', quantity, quantityAfter: after.get(productId)!, sourceId: id, reason: `${old.invoiceNo} modifiée`, userId: me.id,
          },
        });
      }

      // Une ligne conservée garde son prix de revient ; une ligne ajoutée prend le prix actuel.
      await tx.saleLine.deleteMany({ where: { saleId: id, id: { notIn: [...kept.keys()] } } });
      for (const [lineId, l] of kept) await tx.saleLine.update({ where: { id: lineId }, data: { quantity: l.quantity, unitPrice: l.unitPrice } });
      const sale = await tx.sale.update({
        where: { id },
        data: {
          type: dto.type, clientId, vin, observation: dto.observation, discount: dto.discount, labor, total, paidAtSale: dto.paid,
          paymentMethod: dto.paymentMethod, date: moved ? moveToDay(old.date, dto.date) : old.date,
          dueDate: dto.dueDate && total.gt(dto.paid) ? parseDay(dto.dueDate) : null, lines: { create: await this.newLines(tx, added) },
        },
        include: full,
      });
      const snap = (s: FullSale) => ({
        client: s.client.name, date: s.date, type: s.type, vin: s.vin, observation: s.observation, discount: s.discount, labor: s.labor, total: s.total,
        paid: s.paidAtSale, paymentMethod: s.paymentMethod,
        lines: s.lines.map((l) => ({ designation: l.designation, quantity: l.quantity, unitPrice: l.unitPrice })),
      });
      await audit(tx, me.id, 'UPDATE', 'sale', id, { invoiceNo: old.invoiceNo, before: snap(old), after: snap(sale) });
    }, { timeout: 30_000, maxWait: 15_000 });
    this.events.changed('sales');
    return this.get(id, me);
  }

  /** Règles de montants, communes à la création et à la modification. */
  private check(dto: CreateSaleDto | UpdateSaleDto) {
    if (!dto.clientId === !dto.client) throw new BadRequestException('Choisissez un client ou créez-en un.');
    const vin = dto.type === 'WORKSHOP' ? cleanVin(dto.vin) : null;
    if (dto.type === 'WORKSHOP' && !vin) throw new BadRequestException('Vente atelier : indiquez le VIN du véhicule.');
    const labor = D(dto.labor ?? 0);
    if (dto.type !== 'WORKSHOP' && !labor.isZero()) throw new BadRequestException("La main-d'œuvre est réservée aux ventes atelier.");
    const parts = sum(dto.lines.map((l) => D(l.unitPrice).mul(l.quantity))).sub(dto.discount);
    if (parts.lt(0)) throw new BadRequestException('La remise dépasse le total des pièces.');
    const total = parts.add(labor);
    if (total.lt(dto.paid)) throw new BadRequestException('Le montant payé dépasse le total de la facture.');
    return { vin, labor, total };
  }

  private async clientFor(tx: Tx, dto: CreateSaleDto | UpdateSaleDto) {
    if (!dto.clientId) return (await tx.client.create({ data: dto.client! })).id;
    if (!(await tx.client.findUnique({ where: { id: dto.clientId } }))) throw new NotFoundException('Client introuvable.');
    return dto.clientId;
  }

  /** Décrément conditionnel, dans l'ordre des fiches : deux postes ne vendent jamais la même dernière pièce. */
  private async moveStock(tx: Tx, delta: Map<number, number>) {
    const after = new Map<number, number>();
    for (const [productId, n] of [...delta].sort((a, b) => a[0] - b[0])) {
      const { count } = await tx.product.updateMany({
        where: { id: productId, quantity: { gte: -n } }, data: { quantity: { increment: n }, ...(n > 0 && { archived: false }) },
      });
      const p = await tx.product.findUnique({ where: { id: productId } });
      if (!p) throw new NotFoundException('Pièce introuvable.');
      if (!count) throw new ConflictException(`Stock insuffisant pour « ${p.designation} » : il en reste ${p.quantity}.`);
      after.set(productId, p.quantity);
    }
    return after;
  }

  /** Copie la désignation, la référence et le prix de revient du moment. */
  private async newLines(tx: Tx, lines: CreateSaleDto['lines']) {
    const products = new Map((await tx.product.findMany({
      where: { id: { in: lines.map((l) => l.productId) } }, include: { references: { orderBy: { id: 'asc' } } },
    })).map((p) => [p.id, p]));
    return lines.map((l) => {
      const p = products.get(l.productId)!;
      const ref = p.references.find((r) => r.type === 'MANUFACTURER') ?? p.references[0];
      return {
        productId: p.id, designation: p.designation, reference: ref?.value ?? '', quantity: l.quantity,
        unitPrice: l.unitPrice, unitCost: p.finalPurchasePrice, costPurchaseId: p.costPurchaseId,
      };
    });
  }

  @RequirePermission('SALES')
  @Post(':id/returns')
  async createReturn(@Param('id', ParseIntPipe) id: number, @Body() dto: CreateReturnDto, @CurrentUser() me: User) {
    if (new Set(dto.lines.map((l) => l.saleLineId)).size !== dto.lines.length) throw new BadRequestException('Pièce en double.');
    await this.db.$transaction(async (tx) => {
      await assertDayOpen(tx);
      const found = await tx.sale.findUnique({ where: { id }, select: { clientId: true } });
      if (!found) throw new NotFoundException('Facture introuvable.');
      await lockClient(tx, found.clientId); // sérialise aussi deux retours sur la même facture
      const sale = await tx.sale.findUniqueOrThrow({ where: { id }, include: full });

      const back = new Map(dto.lines.map((l) => [l.saleLineId, l.quantity]));
      let before = D(0);
      let now = D(0);
      for (const l of sale.lines) {
        const done = l.returnLines.reduce((n, r) => n + r.quantity, 0);
        const qty = back.get(l.id) ?? 0;
        if (done + qty > l.quantity) throw new ConflictException(`« ${l.designation} » : ${l.quantity - done} pièce(s) au maximum.`);
        before = before.add(l.unitPrice.mul(done));
        now = now.add(l.unitPrice.mul(done + qty));
        back.delete(l.id);
      }
      if (back.size) throw new BadRequestException("Une pièce n'appartient pas à cette facture.");
      // Remise répartie au prorata, en cumulé : un retour complet redonne exactement le total payé.
      const parts = sale.total.sub(sale.labor);
      const gross = parts.add(sale.discount);
      const net = (v: Decimal): Decimal => (gross.isZero() ? D(0) : round2(v.mul(parts).div(gross)));
      const amount = net(now).sub(net(before));

      const balance = balanceOf((await accounts(tx, [sale.clientId])).get(sale.clientId)!);
      const maxRefund = Prisma.Decimal.max(0, Prisma.Decimal.min(amount, amount.sub(balance)));
      if (maxRefund.lt(dto.refunded)) {
        throw new ConflictException(
          `Remboursement maximum : ${maxRefund.toFixed(2)} DA. Le retour réduit d'abord la dette du client.`);
      }
      const ret = await tx.saleReturn.create({
        data: { saleId: id, amount, refunded: dto.refunded, reason: dto.reason, userId: me.id, lines: { create: dto.lines } },
      });
      const items = dto.lines.map((l) => ({ productId: sale.lines.find((x) => x.id === l.saleLineId)!.productId, quantity: l.quantity }));
      for (const { productId, quantity } of items.sort((a, b) => a.productId - b.productId)) {
        const p = await tx.product.update({ where: { id: productId }, data: { quantity: { increment: quantity } } });
        await tx.stockMovement.create({
          data: {
            productId, type: 'SALE_RETURN', quantity, quantityAfter: p.quantity, sourceId: ret.id,
            reason: `Retour ${sale.invoiceNo} : ${dto.reason}`, userId: me.id,
          },
        });
      }
      await audit(tx, me.id, 'CREATE', 'return', ret.id, { invoiceNo: sale.invoiceNo, amount, refunded: dto.refunded, reason: dto.reason });
    }, { timeout: 30_000, maxWait: 15_000 });
    this.events.changed('sales');
    return this.get(id, me);
  }
}
