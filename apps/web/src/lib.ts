import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { api, type Permission, type User } from './api';

export type AppState = { user: User; revision: number };
export const AppContext = createContext<AppState>(null!);
export const useApp = () => useContext(AppContext);
export const can = (u: User, ...p: Permission[]) => u.role === 'OWNER' || p.some((x) => u.permissions.includes(x));

/** Les montants arrivent de l'API sous forme de texte, pour ne perdre aucun centime. */
export type Money = string | number;
export const num = (v: Money | null | undefined) => Number(v ?? 0);
export function money(v: Money | null | undefined, unit = true) {
  const n = Math.round(num(v) * 100) / 100;
  const [int, dec] = Math.abs(n).toFixed(2).split('.');
  return `${n < 0 ? '-' : ''}${int.replace(/\B(?=(\d{3})+$)/g, '\u00a0')}${dec === '00' ? '' : `,${dec}`}${unit ? '\u00a0DA' : ''}`;
}
/** Accepte « 1 500,50 » comme « 1500.50 ». Rend NaN si la saisie n'est pas un nombre. */
export const parseAmount = (s: string) => {
  const t = s.replace(/[\s\u00a0\u202f]/g, '').replace(',', '.');
  return t === '' ? 0 : /^-?\d+(\.\d+)?$/.test(t) ? Number(t) : NaN;
};
export const cents = (n: number) => Math.round(n * 100) / 100;

const tz = 'Africa/Algiers';
export const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: tz }).format(new Date());
/** Jour au format AAAA-MM-JJ, pour les champs de date. */
export const isoDay = (d: string) => new Intl.DateTimeFormat('sv-SE', { timeZone: tz }).format(new Date(d));
export const fold = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
export const date = (d: string | null | undefined) => (d ? new Intl.DateTimeFormat('fr-FR', { timeZone: tz }).format(new Date(d)) : '');
export const dateTime = (d: string) =>
  new Intl.DateTimeFormat('fr-FR', { timeZone: tz, dateStyle: 'short', timeStyle: 'short' }).format(new Date(d));

/** crypto.randomUUID n'existe pas sur téléphone en http:// : même résultat avec getRandomValues. */
export function uuid() {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 15) | 64;
  b[8] = (b[8] & 63) | 128;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
export const normRef = (s: string) => s.normalize('NFD').replace(/[^A-Za-z0-9]/g, '').toUpperCase();

/** Lit l'API, et relit quand un autre poste modifie des données. Ignore les réponses dépassées. */
export function useData<T>(path: string | null) {
  const { revision } = useApp();
  const [state, setState] = useState<{ path: string | null; data?: T; error: string }>({ path: null, error: '' });
  const seq = useRef(0);
  const reload = useCallback(async () => {
    const n = ++seq.current;
    if (!path) return;
    try {
      const data = await api<T>('GET', path);
      if (n === seq.current) setState({ path, data, error: '' });
    } catch (e) {
      if (n === seq.current) setState((s) => ({ path, data: s.path === path ? s.data : undefined, error: (e as Error).message }));
    }
  }, [path]);
  useEffect(() => { void reload(); }, [reload, revision]);
  return { data: path ? state.data : undefined, fresh: state.path === path, error: state.error, reload };
}

export function useDebounced<T>(value: T, ms = 150) {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

export type Page<T> = { rows: T[]; more: boolean };
/** Liste avec recherche instantanée et pagination. */
export function useList<T>(path: string) {
  const [q, setQ] = useState('');
  const [page, setPage] = useState(0);
  const query = useDebounced(q.trim());
  useEffect(() => setPage(0), [query, path]);
  const sep = path.includes('?') ? '&' : '?';
  const r = useData<Page<T>>(`${path}${sep}q=${encodeURIComponent(query)}&page=${page}`);
  return { ...r, rows: r.data?.rows, more: !!r.data?.more, q, setQ, page, setPage };
}

export const PAYMENT_METHODS = ['Espèces', 'Chèque', 'Virement', 'Carte'];
export type Reference = { type: 'OEM' | 'MANUFACTURER'; value: string };
export type Product = {
  id: number; designation: string; compatibleVehicles: string; brand: string; quantity: number;
  purchasePrice?: Money; finalPurchasePrice?: Money; salePrice: Money; location: string; references: Reference[];
};
export type Client = { id: number; name: string; address: string; phone: string; observation: string; balance?: Money };
export type SaleLine = {
  id: number; productId: number; inStock: number; designation: string; reference: string; quantity: number; unitPrice: Money; total: Money; returned: number;
  oem: string[]; manufacturer: string[];
};
export type Sale = {
  id: number; invoiceNo: string; type: 'STANDARD' | 'WORKSHOP'; date: string; plate: string | null; vin: string | null;
  observation: string; client: { id: number; name: string; address: string; phone: string }; user: string;
  discount: Money; labor: Money; total: Money; paid: Money; paymentMethod: string; remaining: Money; dueDate: string | null; lines: SaleLine[];
  /** Dettes antérieures à la facture et reste dû sur elle aujourd'hui, selon les droits */
  debt?: { previous: Money; current: Money };
  /** Reste dû aujourd'hui, versements et retours déduits */
  due: Money;
  returns: SaleReturn[];
};
export type SaleReturn = { id: number; date: string; amount: Money; refunded: Money; reason: string; user: string; pieces: number; lines: { saleLineId: number; quantity: number }[] };
export type Shop = { name: string; address: string; phone: string; legal: string; footer: string; formula: string; logo: string };
export type JournalData = {
  sales: { id: number; invoiceNo: string; date: string; client: string; method: string; total: Money; paid: Money; remaining: Money }[];
  labor: { id: number; invoiceNo: string; date: string; client: string; observation: string; amount: Money; paid: Money; remaining: Money }[];
  returns: { id: number; invoiceNo: string; date: string; client: string; amount: Money; refunded: Money; reason: string }[];
  payments: { id: number; date: string; client: string; amount: Money; method: string; saleId: number | null; invoiceNo: string | null }[];
  cards: { id: string; origin: string; date: string; client: string; saleId: number | null; invoiceNo: string | null; amount: Money }[];
  cashOuts: { id: number; date: string; amount: Money; reason: string; observation: string; user: string }[];
  totals: Record<'openingFund' | 'sales' | 'collected' | 'credits' | 'payments' | 'cashOuts' | 'returns' | 'refunds' | 'labor' | 'card' | 'cashCollected', Money>;
  theoreticalCash: Money;
};
export type DayJournal = JournalData & {
  date: string; isToday: boolean;
  day: { openingFund: Money; closedAt: string | null; theoreticalCash: Money | null; countedCash: Money | null; difference: Money | null } | null;
};
