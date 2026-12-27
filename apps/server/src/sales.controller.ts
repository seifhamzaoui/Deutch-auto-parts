import {
  BadRequestException, Body, ConflictException, Controller, Get, NotFoundException, Param, ParseIntPipe, Post, Query,
} from '@nestjs/common';
import { Prisma, User } from '@prisma/client';
import { CurrentUser, RequirePermission } from './auth.guard';
import { accounts, balanceOf, lockClient } from './clients.controller';
import { assertDayOpen, audit, containsText, D, Decimal, isDuplicateRequest, page, paged, parseDay, round2, sum } from './common';
import { CreateReturnDto, CreateSaleDto } from './dto';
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
  user: s.user.fullName, discount: s.discount, total: s.total, paid: s.paidAtSale, remaining: s.total.sub(s.paidAtSale),
  dueDate: s.dueDate,
  lines: s.lines.map((l) => ({
    id: l.id, designation: l.designation, reference: l.reference, quantity: l.quantity, unitPrice: l.unitPrice,
    total: l.unitPrice.mul(l.quantity), returned: l.returnLines.reduce((n, r) => n + r.quantity, 0),
    oem: l.product.references.filter((r) => r.type === 'OEM').map((r) => r.value),
    manufacturer: l.product.references.filter((r) => r.type === 'MANUFACTURER').map((r) => r.value),
  })),
  returns: s.returns.map((r) => ({
    id: r.id, date: r.date, amount: r.amount, refunded: r.refunded, reason: r.reason, user: r.user.fullName,
    pieces: r.lines.reduce((n, l) => n + l.quantity, 0),
  })),
});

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

  /** Historique des pièces vendues pour un véhicule. */
  @RequirePermission('SALES', 'INVOICES')
  @Get('vehicle')
  async vehicle(@Query('vin') vin = '') {
    const v = cleanVin(String(vin));
    if (!v || v.length < 4) throw new BadRequestException('Saisissez au moins 4 caractères du VIN.');
    return (await this.db.sale.findMany({ where: { vin: containsText(v) }, include: full, orderBy: { id: 'desc' }, take: 200 })).map(view);
  }

  @RequirePermission('SALES', 'INVOICES')
  @Get(':id')
  async get(@Param('id', ParseIntPipe) id: number) {
    const s = await this.db.sale.findUnique({ where: { id }, include: full });
    if (!s) throw new NotFoundException('Facture introuvable.');
    return view(s);
  }

  @RequirePermission('SALES')
  @Post()
  async create(@Body() dto: CreateSaleDto, @CurrentUser() me: User) {
    if (!dto.clientId === !dto.client) throw new BadRequestException('Choisissez un client ou créez-en un.');
    const vin = cleanVin(dto.vin);
    const plate = dto.plate?.toUpperCase() || null;
    if (dto.type === 'WORKSHOP' && !vin && !plate) {
      throw new BadRequestException('Vente atelier : indiquez le matricule ou le VIN du véhicule.');
    }
    const subtotal = sum(dto.lines.map((l) => D(l.unitPrice).mul(l.quantity)));
    const total = subtotal.sub(dto.discount);
    if (total.lt(0)) throw new BadRequestException('La remise dépasse le total.');
    if (total.lt(dto.paid)) throw new BadRequestException('Le montant payé dépasse le total de la facture.');
    try {
      const id = await this.db.$transaction(async (tx) => {
        await assertDayOpen(tx);
        const clientId = dto.clientId ?? (await tx.client.create({ data: dto.client! })).id;
        await lockClient(tx, clientId);
        if (!(await tx.client.findUnique({ where: { id: clientId } }))) throw new NotFoundException('Client introuvable.');

        // Décrément conditionnel, dans l'ordre des fiches : deux postes ne vendent jamais la même dernière pièce.
        const wanted = new Map<number, number>();
        for (const l of dto.lines) wanted.set(l.productId, (wanted.get(l.productId) ?? 0) + l.quantity);
        const after = new Map<number, number>();
        for (const [productId, quantity] of [...wanted].sort((a, b) => a[0] - b[0])) {
          const { count } = await tx.product.updateMany({
            where: { id: productId, quantity: { gte: quantity } }, data: { quantity: { decrement: quantity } },
          });
          const p = await tx.product.findUnique({ where: { id: productId } });
          if (!p) throw new NotFoundException('Pièce introuvable.');
          if (!count) throw new ConflictException(`Stock insuffisant pour « ${p.designation} » : il en reste ${p.quantity}.`);
          after.set(productId, p.quantity);
        }
        const products = new Map((await tx.product.findMany({
          where: { id: { in: [...wanted.keys()] } }, include: { references: { orderBy: { id: 'asc' } } },
        })).map((p) => [p.id, p]));

        const { value: number } = await tx.counter.upsert({
          where: { name: 'invoice' }, create: { name: 'invoice', value: 1 }, update: { value: { increment: 1 } },
        });
        const sale = await tx.sale.create({
          data: {
            requestId: dto.requestId, invoiceNo: `FAC-${String(number).padStart(3, '0')}`, type: dto.type, clientId, plate, vin,
            observation: dto.observation, discount: dto.discount, total, paidAtSale: dto.paid,
            dueDate: dto.dueDate && total.gt(dto.paid) ? parseDay(dto.dueDate) : null, userId: me.id,
            lines: {
              create: dto.lines.map((l) => {
                const p = products.get(l.productId)!;
                const ref = p.references.find((r) => r.type === 'MANUFACTURER') ?? p.references[0];
                return {
                  productId: p.id, designation: p.designation, reference: ref?.value ?? '', quantity: l.quantity,
                  unitPrice: l.unitPrice, unitCost: p.finalPurchasePrice,
                };
              }),
            },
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
        await audit(tx, me.id, 'CREATE', 'sale', sale.id, { invoiceNo: sale.invoiceNo, total, paid: dto.paid, discount: dto.discount });
        return sale.id;
      }, { timeout: 30_000, maxWait: 15_000 });
      this.events.changed('sales');
      return this.get(id);
    } catch (e) {
      if (!isDuplicateRequest(e)) throw e;
      return this.get((await this.db.sale.findUniqueOrThrow({ where: { requestId: dto.requestId } })).id);
    }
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
      const gross = sale.total.add(sale.discount);
      const net = (v: Decimal): Decimal => (gross.isZero() ? D(0) : round2(v.mul(sale.total).div(gross)));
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
    return this.get(id);
  }
}
