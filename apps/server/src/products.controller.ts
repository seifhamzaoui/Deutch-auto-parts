import {
  Body, ConflictException, Controller, ForbiddenException, Get, HttpCode, NotFoundException, Param, ParseIntPipe,
  Patch, Post, Query,
} from '@nestjs/common';
import type { Prisma, Product, ProductReference, User } from '@prisma/client';
import { can, CurrentUser, RequirePermission } from './auth.guard';
import { audit, buildSearchText, D, normRef, page, paged, searchFilter, Tx } from './common';
import { CreateProductDto, MatchDto, PinDto, ReferenceDto, UpdateProductDto } from './dto';
import { EventsGateway } from './events.gateway';
import { StockPin } from './pin';
import { PrismaService } from './prisma.service';

const french = new Intl.Collator('fr', { sensitivity: 'base', numeric: true });
export const seesCosts = (u: User) => can(u, 'PURCHASE_PRICES_VIEW', 'PURCHASES');
const view = (u: User, { searchText, costPurchaseId, ...p }: Product & { references: ProductReference[] }) => {
  const base = { ...p, references: p.references.map(({ type, value }) => ({ type, value })) };
  if (seesCosts(u)) return base;
  const { purchasePrice, finalPurchasePrice, ...rest } = base;
  return rest;
};

/** Écritures de fiches une à la fois : deux postes ne peuvent pas créer le même doublon. */
export const lockCatalog = (tx: Tx) => tx.$executeRaw`SELECT pg_advisory_xact_lock(727002)`;

export function cleanReferences(refs: ReferenceDto[]) {
  const seen = new Map<string, { type: ReferenceDto['type']; value: string; normalized: string }>();
  for (const r of refs) {
    const normalized = normRef(r.value) || r.value.toUpperCase();
    const key = `${r.type}|${normalized}`;
    if (!seen.has(key)) seen.set(key, { type: r.type, value: r.value, normalized });
  }
  return [...seen.values()];
}

/** Même référence et même marque = même pièce. Une référence OEM peut exister chez plusieurs marques. */
export function findDuplicate(tx: Tx, brand: string, refs: { normalized: string }[], exceptId?: number) {
  if (!refs.length) return Promise.resolve(null);
  return tx.product.findFirst({
    where: {
      id: exceptId ? { not: exceptId } : undefined,
      archived: false,
      brand: { equals: brand.replace(/[\\%_]/g, '\\$&'), mode: 'insensitive' },
      references: { some: { normalized: { in: refs.map((r) => r.normalized) } } },
    },
  });
}

export const recordPrice = (tx: Tx, p: Product, userId: number) => tx.priceHistory.create({
  data: {
    productId: p.id, purchasePrice: p.purchasePrice, finalPurchasePrice: p.finalPurchasePrice,
    salePrice: p.salePrice, userId,
  },
});

@Controller('products')
export class ProductsController {
  constructor(private db: PrismaService, private events: EventsGateway, private pin: StockPin) {}

  @RequirePermission('STOCK_VIEW', 'STOCK_EDIT', 'SALES', 'PURCHASES')
  @Get()
  async list(@CurrentUser() me: User, @Query('q') q = '', @Query('page') p?: string, @Query('sort') sort?: string) {
    const { skip, take } = page(p);
    const ids = (await this.sorted({ archived: false, ...searchFilter(String(q)) }, sort)).slice(skip, skip + take).map((r) => r.id);
    const rows = new Map((await this.db.product.findMany({
      where: { id: { in: ids } }, include: { references: { orderBy: { id: 'asc' } } },
    })).map((r) => [r.id, r]));
    return paged(ids.flatMap((id) => { const r = rows.get(id); return r ? [view(me, r)] : []; }));
  }

  /** Ordre A → Z du français (accents et majuscules ignorés), que la base ne connaît pas. Sans marque : à la fin. */
  private async sorted(where: Prisma.ProductWhereInput, sort?: string) {
    const rows = await this.db.product.findMany({ where, select: { id: true, designation: true, brand: true } });
    const byName = (a: (typeof rows)[0], b: (typeof rows)[0]) => french.compare(a.designation, b.designation) || a.id - b.id;
    return rows.sort(sort !== 'brand' ? byName
      : (a, b) => Number(!a.brand) - Number(!b.brand) || french.compare(a.brand, b.brand) || byName(a, b));
  }

  /** Toutes les lignes, pour l'impression du stock. */
  @RequirePermission('STOCK_VIEW', 'STOCK_EDIT')
  @Get('print')
  async print(@Query('available') available?: string, @Query('sort') sort?: string) {
    const where = { archived: false, ...(available === '1' && { quantity: { gt: 0 } }) };
    const order = await this.sorted(where, sort);
    const rows = new Map((await this.db.product.findMany({ where, include: { references: { orderBy: { id: 'asc' } } } })).map((r) => [r.id, r]));
    return order.flatMap(({ id }) => {
      const r = rows.get(id);
      return r ? [{ id, designation: r.designation, brand: r.brand, references: r.references.map((x) => x.value), quantity: r.quantity }] : [];
    });
  }

  /** Voitures déjà saisies, proposées dans les listes. */
  @RequirePermission('STOCK_EDIT', 'PURCHASES', 'SALES')
  @Get('vehicles')
  async vehicles() {
    const rows = await this.db.product.findMany({
      where: { archived: false, compatibleVehicles: { not: '' } }, distinct: ['compatibleVehicles'], select: { compatibleVehicles: true },
    });
    return [...new Set(rows.flatMap((r) => r.compatibleVehicles.split(/[,;\n]/)).map((v) => v.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'fr'));
  }

  /** Compare les références d'une facture aux fiches existantes. */
  @RequirePermission('PURCHASES')
  @Post('match')
  @HttpCode(200)
  async match(@Body() dto: MatchDto, @CurrentUser() me: User) {
    const wanted = [...new Set(dto.references.map(normRef).filter(Boolean))];
    const rows = await this.db.product.findMany({
      where: { archived: false, references: { some: { normalized: { in: wanted } } } },
      include: { references: true },
    });
    return rows.map((r) => ({ ...view(me, r), matched: r.references.map((x) => x.normalized).filter((n) => wanted.includes(n)) }));
  }

  @RequirePermission('STOCK_EDIT')
  @Post()
  async create(@Body() dto: CreateProductDto, @CurrentUser() me: User) {
    if (dto.purchasePrice !== undefined && !seesCosts(me)) throw new ForbiddenException("Vous ne pouvez pas saisir le prix d'achat.");
    const refs = cleanReferences(dto.references);
    const { references, quantity, purchasePrice = 0, ...data } = dto;
    const product = await this.db.$transaction(async (tx) => {
      await lockCatalog(tx);
      const dup = await findDuplicate(tx, dto.brand, refs);
      if (dup) throw new ConflictException(`Cette pièce existe déjà : « ${dup.designation} » (${dup.brand}).`);
      const p = await tx.product.create({
        data: {
          ...data, quantity, purchasePrice, finalPurchasePrice: purchasePrice,
          searchText: buildSearchText(dto, refs.map((r) => r.value)), references: { create: refs },
        },
        include: { references: true },
      });
      await recordPrice(tx, p, me.id);
      if (quantity) {
        await tx.stockMovement.create({
          data: { productId: p.id, type: 'CORRECTION', quantity, quantityAfter: quantity, reason: 'Stock initial', userId: me.id },
        });
      }
      await audit(tx, me.id, 'CREATE', 'product', p.id, { designation: p.designation, quantity });
      return p;
    });
    this.events.changed('products');
    return view(me, product);
  }

  @RequirePermission('STOCK_EDIT')
  @Patch(':id')
  async update(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateProductDto, @CurrentUser() me: User) {
    await this.pin.check(dto.pin, me.id);
    const refs = cleanReferences(dto.references);
    const { references, purchasePrice, pin, expected, reason, ...data } = dto;
    const product = await this.db.$transaction(async (tx) => {
      await lockCatalog(tx);
      await tx.$executeRaw`SELECT 1 FROM "Product" WHERE "id" = ${id} FOR UPDATE`;
      const before = await tx.product.findUnique({ where: { id }, include: { references: true } });
      if (!before) throw new NotFoundException('Pièce introuvable.');
      // La quantité affichée doit encore être la bonne : une vente a pu avoir lieu entre-temps.
      if (dto.quantity !== expected && before.quantity !== expected) {
        throw new ConflictException(`Le stock a changé entre-temps : il en reste ${before.quantity}. Vérifiez la quantité et recommencez.`);
      }
      const quantity = dto.quantity === expected ? before.quantity : dto.quantity;
      const newCost = purchasePrice !== undefined && !before.purchasePrice.eq(purchasePrice);
      if (newCost && !seesCosts(me)) throw new ForbiddenException("Vous ne pouvez pas modifier le prix d'achat.");
      const dup = await findDuplicate(tx, dto.brand, refs, id);
      if (dup) throw new ConflictException(`Une autre fiche utilise déjà cette référence : « ${dup.designation} » (${dup.brand}).`);
      await tx.productReference.deleteMany({ where: { productId: id } });
      const p = await tx.product.update({
        where: { id },
        data: {
          ...data, quantity,
          // Prix d'achat corrigé à la main : la part de transport connue est conservée
          ...(newCost && {
            costPurchaseId: null, purchasePrice, finalPurchasePrice: D(purchasePrice).add(before.finalPurchasePrice.sub(before.purchasePrice)),
          }),
          searchText: buildSearchText(dto, refs.map((r) => r.value)), references: { create: refs },
        },
        include: { references: { orderBy: { id: 'asc' } } },
      });
      if (quantity !== before.quantity) {
        await tx.stockMovement.create({
          data: {
            productId: id, type: 'CORRECTION', quantity: quantity - before.quantity, quantityAfter: quantity,
            reason: reason || 'Fiche modifiée', userId: me.id,
          },
        });
      }
      if (newCost || !before.salePrice.eq(p.salePrice)) await recordPrice(tx, p, me.id);
      const snap = (x: typeof p) => ({
        designation: x.designation, brand: x.brand, compatibleVehicles: x.compatibleVehicles, location: x.location, quantity: x.quantity,
        purchasePrice: x.purchasePrice, salePrice: x.salePrice, references: x.references.map((r) => r.value),
      });
      await audit(tx, me.id, 'UPDATE', 'product', id, { before: snap(before), after: snap(p) });
      return p;
    });
    this.events.changed('products');
    return view(me, product);
  }

  /** Demandé au clic sur « Modifier ». Le code est vérifié de nouveau à l'enregistrement. */
  @RequirePermission('STOCK_EDIT')
  @Post('unlock')
  @HttpCode(204)
  unlock(@Body() dto: PinDto, @CurrentUser() me: User) {
    return this.pin.check(dto.pin, me.id);
  }

  /** Retire la fiche du stock. Les factures et l'historique qui la citent sont conservés. */
  @RequirePermission('STOCK_EDIT')
  @Post(':id/delete')
  @HttpCode(204)
  async remove(@Param('id', ParseIntPipe) id: number, @Body() dto: PinDto, @CurrentUser() me: User) {
    await this.pin.check(dto.pin, me.id);
    await this.db.$transaction(async (tx) => {
      await lockCatalog(tx);
      await tx.$executeRaw`SELECT 1 FROM "Product" WHERE "id" = ${id} FOR UPDATE`;
      const p = await tx.product.findUnique({ where: { id } });
      if (!p || p.archived) throw new NotFoundException('Cet article a déjà été supprimé.');
      await tx.product.update({ where: { id }, data: { archived: true, quantity: 0 } });
      if (p.quantity) {
        await tx.stockMovement.create({
          data: { productId: id, type: 'CORRECTION', quantity: -p.quantity, quantityAfter: 0, reason: 'Article supprimé', userId: me.id },
        });
      }
      await audit(tx, me.id, 'DELETE', 'product', id, { designation: p.designation, brand: p.brand, quantity: p.quantity });
    });
    this.events.changed('products');
  }

  @RequirePermission('STOCK_VIEW', 'STOCK_EDIT', 'SALES')
  @Get(':id/history')
  async history(@Param('id', ParseIntPipe) id: number, @CurrentUser() me: User) {
    const costs = seesCosts(me);
    const [purchases, sales, movements, prices] = await Promise.all([
      this.db.purchaseLine.findMany({
        where: { productId: id }, orderBy: { id: 'desc' }, include: { purchase: { include: { supplier: true } } },
      }),
      this.db.saleLine.findMany({
        where: { productId: id }, orderBy: { id: 'desc' },
        include: { sale: { include: { client: true } }, returnLines: true },
      }),
      this.db.stockMovement.findMany({ where: { productId: id }, orderBy: { id: 'desc' }, include: { user: true } }),
      this.db.priceHistory.findMany({ where: { productId: id }, orderBy: { id: 'desc' }, include: { user: true } }),
    ]);
    return {
      purchases: purchases.map((l) => ({
        id: l.id, supplier: l.purchase.supplier.name, invoiceNo: l.purchase.supplierInvoice || `Achat ${l.purchaseId}`, date: l.purchase.date, quantity: l.quantity,
        ...(costs && { unitPrice: l.unitPrice, finalUnitPrice: l.finalUnitPrice }),
      })),
      sales: sales.map((l) => ({
        id: l.id, client: l.sale.client.name, invoiceNo: l.sale.invoiceNo, date: l.sale.date, quantity: l.quantity,
        returned: l.returnLines.reduce((a, r) => a + r.quantity, 0), unitPrice: l.unitPrice,
      })),
      movements: movements.map((m) => ({
        id: String(m.id), type: m.type, date: m.createdAt, quantity: m.quantity, quantityAfter: m.quantityAfter,
        reason: m.reason, user: m.user.fullName,
      })),
      prices: prices.map((p) => ({
        id: p.id, date: p.createdAt, user: p.user.fullName, salePrice: p.salePrice,
        ...(costs && { purchasePrice: p.purchasePrice, finalPurchasePrice: p.finalPurchasePrice }),
      })),
    };
  }
}
