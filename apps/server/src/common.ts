import { BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

export type Tx = Prisma.TransactionClient;
export type Decimal = Prisma.Decimal;
export const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);
export const sum = (xs: Prisma.Decimal.Value[]) => xs.reduce<Decimal>((a, b) => a.add(b), D(0));
export const round2 = (d: Decimal) => d.toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);

// L'Algérie est à UTC+1 toute l'année : le jour comptable ne dépend pas du réglage du PC.
export const dayOf = (d: Date) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Africa/Algiers' }).format(d);
export const today = () => dayOf(new Date());
export function parseDay(s: string | undefined) {
  const d = new Date(`${s}T00:00:00Z`);
  if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s) || isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) {
    throw new BadRequestException('Date invalide.');
  }
  return d;
}
/** Bornes horaires d'une période, dates de début et de fin incluses. */
export function period(from: string | undefined, to: string | undefined) {
  const a = parseDay(from).getTime();
  const b = parseDay(to).getTime();
  if (a > b) throw new BadRequestException('La date de début doit précéder la date de fin.');
  return { gte: new Date(a - 3600_000), lt: new Date(b + 23 * 3600_000) };
}

/** Même heure, à un autre jour. */
export function moveToDay(date: Date, day: string) {
  if (day > today()) throw new BadRequestException('Cette date est dans le futur.');
  return new Date(+date + (+parseDay(day) - +parseDay(dayOf(date))));
}

/** Refuse toute opération de caisse une fois la journée clôturée (verrou partagé avec la clôture). */
export async function assertDayOpen(tx: Tx, day = today()) {
  const rows = await tx.$queryRaw<{ closedAt: Date | null }[]>`
    SELECT "closedAt" FROM "CashDay" WHERE "date" = ${day}::date FOR SHARE`;
  if (rows[0]?.closedAt) {
    throw new ConflictException(`La journée${day === today() ? '' : ` du ${day.split('-').reverse().join('/')}`} est clôturée. Le propriétaire peut la rouvrir depuis le Journal.`);
  }
}

export const audit = (
  tx: Tx, userId: number, action: string, entity: string, entityId: number | string, details?: unknown,
) => tx.auditLog.create({
  data: {
    userId, action, entity, entityId: String(entityId),
    details: details === undefined ? undefined : JSON.parse(JSON.stringify(details)),
  },
});

export const fold = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
export const normRef = (s: string) => fold(s).replace(/[^a-z0-9]/g, '').toUpperCase();
export const buildSearchText = (p: { designation: string; brand: string; compatibleVehicles: string }, refs: string[]) =>
  [p.designation, p.brand, p.compatibleVehicles, ...refs.flatMap((r) => [r, normRef(r)])].map(fold).join(' | ');

export const like = (s: string) => s.replace(/[\\%_]/g, '\\$&');
/** Chaque mot saisi doit réellement figurer dans la fiche. */
export function searchFilter(q: string): Prisma.ProductWhereInput {
  const words = fold(q).split(/\s+/).filter(Boolean).slice(0, 10);
  return {
    AND: words.map((w) => {
      const ref = normRef(w).toLowerCase();
      return {
        OR: [{ searchText: { contains: like(w) } }, ...(ref.length >= 3 && ref !== w ? [{ searchText: { contains: ref } }] : [])],
      };
    }),
  };
}
export const containsText = (q: string) => ({ contains: like(q.trim()), mode: 'insensitive' as const });

export const page = (n?: string) => {
  const p = Math.max(0, Math.min(100_000, Math.trunc(Number(n)) || 0));
  return { skip: p * 50, take: 51 };
};
export const paged = <T>(rows: T[]) => ({ rows: rows.slice(0, 50), more: rows.length > 50 });

export const isDuplicateRequest = (e: unknown) =>
  e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002' &&
  JSON.stringify(e.meta ?? {}).includes('requestId');
