import {
  BadRequestException, Body, ConflictException, Controller, Delete, Get, HttpCode, NotFoundException, Param, ParseIntPipe, Post, Put, Query,
} from '@nestjs/common';
import { Prisma, User } from '@prisma/client';
import { CurrentUser, RequirePermission } from './auth.guard';
import { audit, buildSearchText, containsText, D, fold, isDuplicateRequest, like, page, paged, sum, Tx } from './common';
import { settle } from './clients.controller';
import { CreatePurchaseDto, PurchaseLineDto, SupplierPaymentDto, UpdatePurchaseDto } from './dto';
import { EventsGateway } from './events.gateway';
import { PrismaService } from './prisma.service';
import { cleanReferences, findDuplicate, lockCatalog, recordPrice } from './products.controller';

/** Une pièce à 600 DA ou moins ne supporte aucun frais de transport. */
export const TRANSPORT_THRESHOLD = 600;

/** Répartit le transport par pièce éligible. Le reste d'arrondi, ou le tout si rien n'est éligible, est signalé. */
export function allocateTransport(total: number, lines: { quantity: number; unitPrice: number }[]) {
  const eligible = lines.reduce((n, l) => (l.unitPrice > TRANSPORT_THRESHOLD ? n + l.quantity : n), 0);
  const unit = eligible ? D(total).div(eligible).toDecimalPlaces(2, Prisma.Decimal.ROUND_DOWN) : D(0);
  return { unit, unallocated: D(total).sub(unit.mul(eligible)) };
}

const sameName = (s: string) => fold(s).replace(/\s+/g, ' ').trim();
/** Un fournisseur n'existe qu'une fois, quels que soient les majuscules, accents et espaces saisis. */
async function supplierFor(tx: Tx, name: string) {
  const known = (await tx.supplier.findMany({ orderBy: { id: 'asc' } })).find((s) => sameName(s.name) === sameName(name));
  return known ?? tx.supplier.create({ data: { name: name.replace(/\s+/g, ' ') } });
}

/** Montant dû au fournisseur : les pièces. Le transport est payé à part, au transporteur. */
const totalOf = (lines: { unitPrice: Prisma.Decimal.Value; quantity: number }[]) => sum(lines.map((l) => D(l.unitPrice).mul(l.quantity)));
function paidFor(dto: UpdatePurchaseDto) {
  const total = totalOf(dto.lines);
  if (dto.settlement === 'Comptant') return total;
  if (dto.settlement === 'Crédit') return D(0);
  if (!dto.paid) throw new BadRequestException('Indiquez le montant versé.');
  if (total.lt(dto.paid)) throw new BadRequestException(`Le montant versé dépasse le total de la facture (${total.toFixed(2)} DA).`);
  return D(dto.paid);
}
const key = (id: number) => `purchase-${id}`;

type Item = { id: number; line: PurchaseLineDto };
const withLines = { supplier: true, lines: { orderBy: { id: 'asc' as const } } } satisfies Prisma.PurchaseInclude;
type FullPurchase = Prisma.PurchaseGetPayload<{ include: typeof withLines }>;

@RequirePermission('PURCHASES')
@Controller('purchases')
export class PurchasesController {
  constructor(private db: PrismaService, private events: EventsGateway) {}

  /** Factures d'un fournisseur. */
  @Get()
  async list(@Query('unpaid') unpaid?: string, @Query('supplier') supplier?: string, @Query('q') q = '', @Query('page') p?: string) {
    // « unpaid » : toutes les factures du fournisseur qui ont encore un reste à payer
    const open = unpaid && supplier ? [...(await this.due([Number(supplier) || 0]))].filter(([, left]) => left.gt(0)).map(([id]) => id) : null;
    const rows = await this.db.purchase.findMany({
      where: {
        ...(open && { id: { in: open } }),
        ...(supplier && { supplierId: Number(supplier) || 0 }),
        ...(q && { OR: [{ supplier: { name: containsText(String(q)) } }, { supplierInvoice: containsText(String(q)) }] }),
      },
      include: { supplier: true, user: true, lines: true }, orderBy: { id: 'desc' }, ...(open ? {} : page(p)),
    });
    const due = await this.due(rows.map((r) => r.supplierId));
    const list = rows.map((r) => ({
      id: r.id, settlement: r.settlement, remaining: due.get(r.id)!, paid: totalOf(r.lines).sub(due.get(r.id)!), date: r.date, supplier: r.supplier.name, supplierInvoice: r.supplierInvoice, user: r.user.fullName,
      transportTotal: r.transportTotal, pieces: r.lines.reduce((n, l) => n + l.quantity, 0),
      total: totalOf(r.lines),
    }));
    return open ? { rows: list, more: false } : paged(list);
  }

  /** Noms, pour la liste déroulante. */
  @Get('suppliers')
  async suppliers() {
    return (await this.db.supplier.findMany({ orderBy: { name: 'asc' } })).map((s) => s.name);
  }

  /** Une ligne par fournisseur, avec le cumul de ses factures. */
  @Get('by-supplier')
  async bySupplier(@Query('q') q = '', @Query('page') p?: string) {
    const { skip, take } = page(p);
    return paged(await this.supplierRows(Prisma.sql`
      AND (s."name" ILIKE ${`%${like(String(q).trim())}%`}
        OR EXISTS (SELECT 1 FROM "Purchase" y WHERE y."supplierId" = s."id" AND y."supplierInvoice" ILIKE ${`%${like(String(q).trim())}%`}))`,
    Prisma.sql`ORDER BY lower(s."name"), s."id" OFFSET ${skip} LIMIT ${take}`));
  }

  /** Dettes fournisseurs : jamais mêlées aux créances clients. */
  @Get('debt')
  async debt() {
    return { total: sum((await this.supplierRows(Prisma.empty, Prisma.empty)).filter((r) => r.balance.gt(0)).map((r) => r.balance)) };
  }

  @Get('suppliers/:id')
  async supplier(@Param('id', ParseIntPipe) id: number) {
    const [row] = await this.supplierRows(Prisma.sql`AND s."id" = ${id}`, Prisma.empty);
    if (!row) throw new NotFoundException('Aucune facture pour ce fournisseur.');
    const payments = await this.db.supplierPayment.findMany({ where: { supplierId: id }, include: { user: true, purchase: true }, orderBy: { id: 'desc' } });
    return {
      ...row,
      payments: payments.map((p) => ({
        id: p.id, date: p.date, amount: p.amount, observation: p.observation, user: p.user.fullName, purchaseId: p.purchaseId,
        invoiceNo: p.purchase?.supplierInvoice ?? null,
      })),
    };
  }

  /** Reste dû sur chaque facture de ces fournisseurs. */
  private async due(supplierIds: number[], tx: Tx = this.db) {
    const suppliers = await tx.supplier.findMany({
      where: { id: { in: supplierIds } }, include: { purchases: { include: { lines: true } }, payments: true },
    });
    const out = new Map<number, Prisma.Decimal>();
    for (const s of suppliers) {
      const left = settle(
        s.purchases.map((p) => ({ key: key(p.id), id: p.id, date: p.date, left: totalOf(p.lines).sub(p.paidAtPurchase) })),
        s.payments.map((p) => ({ key: p.purchaseId === null ? null : key(p.purchaseId), amount: p.amount })));
      for (const p of s.purchases) out.set(p.id, left.get(key(p.id))!);
    }
    return out;
  }

  /** Règlement versé à un fournisseur : sans effet sur la caisse ni sur les comptes clients. */
  @Post('suppliers/:id/payments')
  async pay(@Param('id', ParseIntPipe) id: number, @Body() dto: SupplierPaymentDto, @CurrentUser() me: User) {
    try {
      await this.db.$transaction(async (tx) => {
        await lockCatalog(tx); // même verrou que les factures d'achat
        if (await tx.supplierPayment.findUnique({ where: { requestId: dto.requestId } })) return;
        const [row] = await this.supplierRows(Prisma.sql`AND s."id" = ${id}`, Prisma.empty, tx);
        if (!row) throw new NotFoundException('Fournisseur introuvable.');
        let left = row.balance;
        if (dto.purchaseId !== undefined) {
          if (!(await tx.purchase.findFirst({ where: { id: dto.purchaseId, supplierId: id } }))) throw new NotFoundException("Cette facture n'existe pas pour ce fournisseur.");
          left = (await this.due([id], tx)).get(dto.purchaseId)!;
        }
        if (left.lt(dto.amount)) throw new ConflictException(`Le règlement dépasse le reste à payer (${Prisma.Decimal.max(0, left).toFixed(2)} DA).`);
        const p = await tx.supplierPayment.create({ data: { ...dto, supplierId: id, userId: me.id } });
        await audit(tx, me.id, 'CREATE', 'supplierPayment', p.id, { supplier: row.name, amount: dto.amount, purchaseId: dto.purchaseId, observation: dto.observation });
      });
    } catch (e) {
      if (!isDuplicateRequest(e)) throw e;
    }
    this.events.changed('purchases');
  }

  @Delete('payments/:id')
  @HttpCode(204)
  async cancelPayment(@Param('id', ParseIntPipe) id: number, @CurrentUser() me: User) {
    await this.db.$transaction(async (tx) => {
      await lockCatalog(tx);
      const p = await tx.supplierPayment.findUnique({ where: { id }, include: { supplier: true } });
      if (!p) throw new NotFoundException('Règlement introuvable.');
      await tx.supplierPayment.delete({ where: { id } });
      await audit(tx, me.id, 'CANCEL', 'supplierPayment', id, { supplier: p.supplier.name, amount: p.amount, date: p.date, purchaseId: p.purchaseId, observation: p.observation });
    });
    this.events.changed('purchases');
  }

  private supplierRows(where: Prisma.Sql, tail: Prisma.Sql, tx: Tx = this.db) {
    return tx.$queryRaw<{
      id: number; name: string; invoices: number; pieces: number; total: Prisma.Decimal; last: Date | null; paid: Prisma.Decimal; balance: Prisma.Decimal;
    }[]>`
      SELECT s."id", s."name", COALESCE(x."invoices", 0) AS "invoices", COALESCE(x."pieces", 0) AS "pieces", COALESCE(x."total", 0) AS "total", x."last",
        COALESCE(x."paid", 0) + COALESCE(k."amount", 0) AS "paid", COALESCE(x."total", 0) - COALESCE(x."paid", 0) - COALESCE(k."amount", 0) AS "balance"
      FROM "Supplier" s
      LEFT JOIN (SELECT p."supplierId", COUNT(*)::int "invoices", COALESCE(SUM(l."pieces"), 0)::int "pieces", COALESCE(SUM(l."total"), 0) "total",
          MAX(p."date") "last", SUM(p."paidAtPurchase") "paid"
        FROM "Purchase" p LEFT JOIN (SELECT "purchaseId", SUM("quantity") "pieces", SUM("quantity" * "unitPrice") "total" FROM "PurchaseLine" GROUP BY 1) l
          ON l."purchaseId" = p."id" GROUP BY 1) x ON x."supplierId" = s."id"
      LEFT JOIN (SELECT "supplierId", SUM("amount") "amount" FROM "SupplierPayment" GROUP BY 1) k ON k."supplierId" = s."id"
      WHERE (x."invoices" > 0 OR k."amount" > 0) ${where} ${tail}`;
  }

  @Get(':id')
  async get(@Param('id', ParseIntPipe) id: number) {
    const r = await this.db.purchase.findUnique({
      where: { id },
      include: {
        supplier: true, user: true,
        lines: { include: { product: { include: { references: { orderBy: { id: 'asc' } } } } }, orderBy: { id: 'asc' } },
      },
    });
    if (!r) throw new NotFoundException('Achat introuvable.');
    const remaining = (await this.due([r.supplierId])).get(id)!;
    return {
      settlement: r.settlement, settlementNote: r.settlementNote, paidAtPurchase: r.paidAtPurchase, paid: totalOf(r.lines).sub(remaining), remaining,
      id: r.id, date: r.date, supplier: r.supplier.name, supplierId: r.supplierId, supplierInvoice: r.supplierInvoice, user: r.user.fullName,
      transportTotal: r.transportTotal, transportUnallocated: r.transportUnallocated,
      lines: r.lines.map((l) => ({
        id: l.id, productId: l.productId, designation: l.product.designation, brand: l.product.brand,
        compatibleVehicles: l.product.compatibleVehicles, location: l.product.location,
        references: l.product.references.map(({ type, value }) => ({ type, value })), quantity: l.quantity,
        unitPrice: l.unitPrice, unitTransport: l.unitTransport, finalUnitPrice: l.finalUnitPrice, salePrice: l.salePrice,
      })),
    };
  }

  @Post()
  async create(@Body() dto: CreatePurchaseDto, @CurrentUser() me: User) {
    const { unit, unallocated } = allocateTransport(dto.transportTotal, dto.lines);
    const settlement = { settlement: dto.settlement, paidAtPurchase: paidFor(dto), settlementNote: dto.settlementNote ?? '' };
    try {
      const result = await this.db.$transaction(async (tx) => {
        await lockCatalog(tx);
        const supplier = await supplierFor(tx, dto.supplier);
        const purchase = await tx.purchase.create({
          data: {
            ...settlement, requestId: dto.requestId, supplierId: supplier.id, supplierInvoice: dto.supplierInvoice || null,
            transportTotal: dto.transportTotal, transportUnallocated: unallocated, userId: me.id,
          },
        });

        // 1. Retrouver ou créer chaque fiche
        const items: Item[] = [];
        for (const line of dto.lines) items.push({ id: await this.productFor(tx, line, purchase.id, me.id), line });

        // 2. Stock et prix, toujours dans l'ordre des fiches (pas d'interblocage avec une vente)
        items.sort((a, b) => a.id - b.id);
        for (const { id, line } of items) {
          const price = await this.addLine(tx, purchase.id, id, line, unit);
          const p = await tx.product.update({
            where: { id },
            data: {
              quantity: { increment: line.quantity }, purchasePrice: line.unitPrice, finalPurchasePrice: price,
              salePrice: line.salePrice, archived: false, costPurchaseId: purchase.id,
            },
          });
          await recordPrice(tx, p, me.id);
          // Pièce vendue avant son premier achat : son coût, inconnu alors, devient celui de cet arrivage
          if (p.quantity < line.quantity) {
            await tx.saleLine.updateMany({ where: { productId: id, unitCost: 0, costPurchaseId: null }, data: { unitCost: price, costPurchaseId: purchase.id } });
          }
          await tx.stockMovement.create({
            data: {
              productId: id, type: 'PURCHASE', quantity: line.quantity, quantityAfter: p.quantity,
              sourceId: purchase.id, userId: me.id,
            },
          });
        }
        await audit(tx, me.id, 'CREATE', 'purchase', purchase.id, { supplier: supplier.name, lines: items.length, ...settlement });
        return purchase;
      }, { timeout: 60_000, maxWait: 15_000 });
      this.events.changed('purchases');
      return this.get(result.id);
    } catch (e) {
      if (!isDuplicateRequest(e)) throw e;
      return this.get((await this.db.purchase.findUniqueOrThrow({ where: { requestId: dto.requestId } })).id);
    }
  }

  /** Corrige une facture : fiches, stock, prix de revient et bénéfices des ventes concernées suivent. */
  @Put(':id')
  async update(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdatePurchaseDto, @CurrentUser() me: User) {
    const { unit, unallocated } = allocateTransport(dto.transportTotal, dto.lines);
    const paidAtPurchase = paidFor(dto);
    await this.db.$transaction(async (tx) => {
      const old = await this.lock(tx, id);
      const rest = new Map(old.lines.map((l) => [l.id, l]));
      const items: Item[] = [];
      for (const line of dto.lines) {
        if (line.id === undefined) {
          items.push({ id: await this.productFor(tx, line, id, me.id), line });
          continue;
        }
        const known = rest.get(line.id);
        if (!known) throw new ConflictException('Cette facture a été modifiée entre-temps. Rouvrez-la et recommencez.');
        rest.delete(line.id);
        await this.updateCard(tx, known.productId, line, id, me.id);
        items.push({ id: known.productId, line });
      }
      const supplier = await supplierFor(tx, dto.supplier);
      const linked = sum((await tx.supplierPayment.findMany({ where: { purchaseId: id } })).map((p) => p.amount));
      if (linked.gt(0) && supplier.id !== old.supplierId) {
        throw new ConflictException("Des règlements sont rattachés à cette facture : son fournisseur ne peut plus être changé. Annulez d'abord ces règlements.");
      }
      if (linked.gt(0) && paidAtPurchase.add(linked).gt(totalOf(dto.lines))) {
        throw new ConflictException(`Des règlements (${linked.toFixed(2)} DA) sont déjà rattachés à cette facture : le montant payé dépasserait son total. Corrigez le mode de règlement ou annulez ces règlements.`);
      }
      await this.rewrite(tx, old, items, unit, `Achat ${id} modifié`, me.id);
      await tx.purchase.update({
        where: { id },
        data: {
          supplierId: supplier.id, supplierInvoice: dto.supplierInvoice || null,
          transportTotal: dto.transportTotal, transportUnallocated: unallocated,
          settlement: dto.settlement, paidAtPurchase, settlementNote: dto.settlementNote ?? '',
        },
      });
      await audit(tx, me.id, 'UPDATE', 'purchase', id, {
        before: this.summary(old), after: this.summary(await tx.purchase.findUniqueOrThrow({ where: { id }, include: withLines })),
      });
    }, { timeout: 60_000, maxWait: 15_000 });
    this.events.changed('purchases');
    return this.get(id);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Param('id', ParseIntPipe) id: number, @CurrentUser() me: User) {
    await this.db.$transaction(async (tx) => {
      const old = await this.lock(tx, id);
      if (await tx.supplierPayment.count({ where: { purchaseId: id } })) throw new ConflictException("Des règlements sont rattachés à cette facture. Annulez-les d'abord dans la fiche du fournisseur.");
      await this.rewrite(tx, old, [], D(0), `Achat ${id} supprimé`, me.id);
      await tx.purchase.delete({ where: { id } });
      await audit(tx, me.id, 'DELETE', 'purchase', id, this.summary(old));
    }, { timeout: 60_000, maxWait: 15_000 });
    this.events.changed('purchases');
  }

  private summary = (p: FullPurchase) => ({
    supplier: p.supplier.name, supplierInvoice: p.supplierInvoice, transportTotal: p.transportTotal,
    settlement: p.settlement, paid: p.paidAtPurchase, settlementNote: p.settlementNote,
    lines: p.lines.map((l) => ({ productId: l.productId, quantity: l.quantity, unitPrice: l.unitPrice, finalUnitPrice: l.finalUnitPrice, salePrice: l.salePrice })),
  });

  /** Verrouille la facture puis ses pièces, dans l'ordre des fiches comme les ventes. */
  private async lock(tx: Tx, id: number) {
    await lockCatalog(tx);
    const p = await tx.purchase.findUnique({ where: { id }, include: withLines });
    if (!p) throw new NotFoundException('Achat introuvable.');
    await tx.$queryRaw`SELECT "id" FROM "Product" WHERE "id" IN (SELECT "productId" FROM "PurchaseLine" WHERE "purchaseId" = ${id}) ORDER BY "id" FOR UPDATE`;
    return p;
  }

  /** Fiche existante (choisie, ou reconnue par sa référence et sa marque), sinon nouvelle fiche. */
  private async productFor(tx: Tx, line: PurchaseLineDto, purchaseId: number, userId: number) {
    const refs = cleanReferences(line.references);
    const id = line.productId ?? (await findDuplicate(tx, line.brand, refs))?.id;
    if (id === undefined) {
      const p = await tx.product.create({
        data: {
          designation: line.designation, brand: line.brand, compatibleVehicles: line.compatibleVehicles,
          location: line.location, references: { create: refs },
          searchText: buildSearchText(line, refs.map((r) => r.value)),
        },
      });
      await audit(tx, userId, 'CREATE', 'product', p.id, { designation: line.designation, purchaseId });
      return p.id;
    }
    const known = await tx.product.findUnique({ where: { id }, include: { references: true } });
    if (!known) throw new NotFoundException(`Pièce introuvable : ${line.designation}`);
    const fresh = refs.filter((r) => !known.references.some((k) => k.type === r.type && k.normalized === r.normalized));
    await tx.product.update({
      where: { id },
      data: {
        location: line.location || known.location, references: { create: fresh },
        searchText: buildSearchText(known, [...known.references, ...fresh].map((r) => r.value)),
      },
    });
    return id;
  }

  /** Corrige la désignation, la marque, les voitures et les références depuis la facture. */
  private async updateCard(tx: Tx, id: number, line: PurchaseLineDto, purchaseId: number, userId: number) {
    const refs = cleanReferences(line.references);
    const before = await tx.product.findUniqueOrThrow({ where: { id }, include: { references: { orderBy: { id: 'asc' } } } });
    const snap = (p: { designation: string; brand: string; compatibleVehicles: string; location: string }, r: { type: string; value: string }[]) => ({
      designation: p.designation, brand: p.brand, compatibleVehicles: p.compatibleVehicles, location: p.location,
      references: r.map((x) => `${x.type} ${x.value}`),
    });
    const [a, b] = [snap(before, before.references), snap(line, refs)];
    if (JSON.stringify(a) === JSON.stringify(b)) return;
    const dup = await findDuplicate(tx, line.brand, refs, id);
    if (dup) throw new ConflictException(`Une autre fiche utilise déjà cette référence : « ${dup.designation} » (${dup.brand}).`);
    await tx.productReference.deleteMany({ where: { productId: id } });
    await tx.product.update({
      where: { id },
      data: {
        designation: line.designation, brand: line.brand, compatibleVehicles: line.compatibleVehicles, location: line.location,
        references: { create: refs }, searchText: buildSearchText(line, refs.map((r) => r.value)),
      },
    });
    await audit(tx, userId, 'UPDATE', 'product', id, { purchaseId, before: a, after: b });
  }

  private async addLine(tx: Tx, purchaseId: number, productId: number, line: PurchaseLineDto, unit: Prisma.Decimal) {
    const unitTransport = line.unitPrice > TRANSPORT_THRESHOLD ? unit : D(0);
    const finalUnitPrice = D(line.unitPrice).add(unitTransport);
    await tx.purchaseLine.create({
      data: {
        purchaseId, productId, quantity: line.quantity, unitPrice: line.unitPrice, unitTransport, finalUnitPrice, salePrice: line.salePrice,
      },
    });
    return finalUnitPrice;
  }

  /** Remplace les lignes d'une facture et reporte l'écart sur le stock et les prix de revient. */
  private async rewrite(tx: Tx, old: FullPurchase, items: Item[], unit: Prisma.Decimal, reason: string, userId: number) {
    await tx.purchaseLine.deleteMany({ where: { purchaseId: old.id } });
    for (const { id, line } of items) await this.addLine(tx, old.id, id, line, unit);

    for (const id of [...new Set([...old.lines.map((l) => l.productId), ...items.map((i) => i.id)])].sort((a, b) => a - b)) {
      const mine = items.filter((i) => i.id === id);
      const before = old.lines.filter((l) => l.productId === id);
      const delta = mine.reduce((n, i) => n + i.line.quantity, 0) - before.reduce((n, l) => n + l.quantity, 0);
      if (delta) {
        // Peut rendre le stock négatif si ces pièces ont déjà été vendues
        const p = await tx.product.update({ where: { id }, data: { quantity: { increment: delta }, ...(delta > 0 && { archived: false }) } });
        await tx.stockMovement.create({
          data: { productId: id, type: 'CORRECTION', quantity: delta, quantityAfter: p.quantity, sourceId: old.id, reason, userId },
        });
      }
      await this.recost(tx, old, id, before.at(-1)?.salePrice, userId);
    }
  }

  /** Recalcule le prix actuel de la pièce et le coût des ventes qui venaient de cette facture. */
  private async recost(tx: Tx, old: FullPurchase, id: number, oldSalePrice: Prisma.Decimal | undefined, userId: number) {
    const lines = await tx.purchaseLine.findMany({ where: { productId: id }, orderBy: [{ purchaseId: 'desc' }, { id: 'desc' }] });
    const mine = lines.find((l) => l.purchaseId === old.id);
    const before = await tx.product.findUniqueOrThrow({ where: { id } });

    // Prix actuel : seulement s'il venait de cette facture, ou si elle devient la dernière de cette pièce
    const isSource = before.costPurchaseId === old.id;
    const source = mine ? (isSource || (!oldSalePrice && lines[0] === mine) ? mine : null) : isSource ? lines[0] ?? null : null;
    if (source) {
      const salePrice = !oldSalePrice || (mine ? !mine.salePrice.eq(oldSalePrice) : before.salePrice.eq(oldSalePrice)) ? source.salePrice : before.salePrice;
      const p = await tx.product.update({
        where: { id },
        data: { purchasePrice: source.unitPrice, finalPurchasePrice: source.finalUnitPrice, salePrice, costPurchaseId: source.purchaseId },
      });
      const changed = (['purchasePrice', 'finalPurchasePrice', 'salePrice'] as const).some((k) => !p[k].eq(before[k]));
      if (changed) await recordPrice(tx, p, userId);
    } else if (isSource) {
      await tx.product.update({ where: { id }, data: { costPurchaseId: null } });
    }

    // Ventes déjà faites au coût de cette facture ; si la pièce n'y est plus, coût de l'achat précédent
    const cost = mine ?? lines.find((l) => l.purchaseId < old.id) ?? lines[0];
    await tx.saleLine.updateMany({
      where: { productId: id, costPurchaseId: old.id },
      data: cost ? { unitCost: cost.finalUnitPrice, costPurchaseId: cost.purchaseId } : { costPurchaseId: null },
    });

    // Fiche créée par cette facture et jamais utilisée ailleurs : elle disparaît avec elle
    if (!lines.length && before.quantity === 0 && !(await tx.saleLine.count({ where: { productId: id } })) &&
      await tx.auditLog.count({ where: { entity: 'product', entityId: String(id), action: 'CREATE', details: { path: ['purchaseId'], equals: old.id } } })) {
      await tx.product.update({ where: { id }, data: { archived: true } });
    }
  }
}
