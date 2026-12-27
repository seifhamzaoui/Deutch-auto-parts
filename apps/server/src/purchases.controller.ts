import { Body, Controller, Get, NotFoundException, Param, ParseIntPipe, Post, Query } from '@nestjs/common';
import { Prisma, User } from '@prisma/client';
import { CurrentUser, RequirePermission } from './auth.guard';
import { audit, buildSearchText, containsText, D, isDuplicateRequest, page, paged, sum } from './common';
import { CreatePurchaseDto } from './dto';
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

@RequirePermission('PURCHASES')
@Controller('purchases')
export class PurchasesController {
  constructor(private db: PrismaService, private events: EventsGateway) {}

  @Get()
  async list(@Query('q') q = '', @Query('page') p?: string) {
    const rows = await this.db.purchase.findMany({
      where: q ? { OR: [{ supplier: { name: containsText(String(q)) } }, { supplierInvoice: containsText(String(q)) }] } : {},
      include: { supplier: true, user: true, lines: true }, orderBy: { id: 'desc' }, ...page(p),
    });
    return paged(rows.map((r) => ({
      id: r.id, date: r.date, supplier: r.supplier.name, supplierInvoice: r.supplierInvoice, user: r.user.fullName,
      transportTotal: r.transportTotal, pieces: r.lines.reduce((n, l) => n + l.quantity, 0),
      total: sum(r.lines.map((l) => l.unitPrice.mul(l.quantity))),
    })));
  }

  @Get('suppliers')
  async suppliers() {
    return (await this.db.supplier.findMany({ orderBy: { name: 'asc' } })).map((s) => s.name);
  }

  @Get(':id')
  async get(@Param('id', ParseIntPipe) id: number) {
    const r = await this.db.purchase.findUnique({
      where: { id }, include: { supplier: true, user: true, lines: { include: { product: true }, orderBy: { id: 'asc' } } },
    });
    if (!r) throw new NotFoundException('Achat introuvable.');
    return {
      id: r.id, date: r.date, supplier: r.supplier.name, supplierInvoice: r.supplierInvoice, user: r.user.fullName,
      transportTotal: r.transportTotal, transportUnallocated: r.transportUnallocated,
      lines: r.lines.map((l) => ({
        id: l.id, designation: l.product.designation, brand: l.product.brand, quantity: l.quantity,
        unitPrice: l.unitPrice, unitTransport: l.unitTransport, finalUnitPrice: l.finalUnitPrice, salePrice: l.salePrice,
      })),
    };
  }

  @Post()
  async create(@Body() dto: CreatePurchaseDto, @CurrentUser() me: User) {
    const { unit, unallocated } = allocateTransport(dto.transportTotal, dto.lines);
    try {
      const result = await this.db.$transaction(async (tx) => {
        await lockCatalog(tx);
        const supplier =
          (await tx.supplier.findFirst({ where: { name: { equals: dto.supplier.replace(/[\\%_]/g, '\\$&'), mode: 'insensitive' } } })) ??
          (await tx.supplier.create({ data: { name: dto.supplier } }));
        const purchase = await tx.purchase.create({
          data: {
            requestId: dto.requestId, supplierId: supplier.id, supplierInvoice: dto.supplierInvoice || null,
            transportTotal: dto.transportTotal, transportUnallocated: unallocated, userId: me.id,
          },
        });

        // 1. Retrouver ou créer chaque fiche
        const items: { id: number; line: (typeof dto.lines)[number] }[] = [];
        for (const line of dto.lines) {
          const refs = cleanReferences(line.references);
          let id = line.productId ?? (await findDuplicate(tx, line.brand, refs))?.id;
          if (id === undefined) {
            id = (await tx.product.create({
              data: {
                designation: line.designation, brand: line.brand, compatibleVehicles: line.compatibleVehicles,
                location: line.location, references: { create: refs },
                searchText: buildSearchText(line, refs.map((r) => r.value)),
              },
            })).id;
            await audit(tx, me.id, 'CREATE', 'product', id, { designation: line.designation, purchaseId: purchase.id });
          } else {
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
          }
          items.push({ id, line });
        }

        // 2. Stock et prix, toujours dans l'ordre des fiches (pas d'interblocage avec une vente)
        items.sort((a, b) => a.id - b.id);
        for (const { id, line } of items) {
          const unitTransport = line.unitPrice > TRANSPORT_THRESHOLD ? unit : D(0);
          const finalUnitPrice = D(line.unitPrice).add(unitTransport);
          const p = await tx.product.update({
            where: { id },
            data: {
              quantity: { increment: line.quantity }, purchasePrice: line.unitPrice, finalPurchasePrice: finalUnitPrice,
              salePrice: line.salePrice, archived: false,
            },
          });
          await recordPrice(tx, p, me.id);
          await tx.purchaseLine.create({
            data: {
              purchaseId: purchase.id, productId: id, quantity: line.quantity, unitPrice: line.unitPrice,
              unitTransport, finalUnitPrice, salePrice: line.salePrice,
            },
          });
          await tx.stockMovement.create({
            data: {
              productId: id, type: 'PURCHASE', quantity: line.quantity, quantityAfter: p.quantity,
              sourceId: purchase.id, userId: me.id,
            },
          });
        }
        await audit(tx, me.id, 'CREATE', 'purchase', purchase.id, { supplier: supplier.name, lines: items.length });
        return purchase;
      }, { timeout: 60_000, maxWait: 15_000 });
      this.events.changed('purchases');
      return this.get(result.id);
    } catch (e) {
      if (!isDuplicateRequest(e)) throw e;
      return this.get((await this.db.purchase.findUniqueOrThrow({ where: { requestId: dto.requestId } })).id);
    }
  }
}
