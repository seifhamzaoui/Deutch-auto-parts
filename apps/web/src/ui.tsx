import { fold } from './lib';
import { ArrowDownAZ, ChevronDown, X } from 'lucide-react';
import { useEffect, useId, useRef, useState, type FormEvent, type InputHTMLAttributes, type ReactNode } from 'react';

export function Field({ label, ...props }: { label: string } & InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className="block">
      <span className="mb-1 block text-sm font-medium">{label}</span>
      <input className="input" {...props} />
    </label>
  );
}

/** Champ libre avec liste : la flèche montre tout, la saisie filtre sur les premières lettres de chaque mot. */
export function Combobox<T extends { id: number | string; label: string; hint?: string }>({ label, value, onChange, options, onPick, empty }: {
  label: string; value: string; onChange: (v: string) => void; options: T[] | undefined; onPick: (o: T) => void; empty: string;
}) {
  const [open, setOpen] = useState<'all' | 'filter' | null>(null);
  const [active, setActive] = useState(-1);
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const q = open === 'filter' ? fold(value) : '';
  const rank = (o: T) => { const t = fold(o.label); return t.startsWith(q) ? 0 : t.split(/[\s-]+/).some((w) => w.startsWith(q)) ? 1 : 2; };
  const rows = open ? (options ?? []).map((o) => ({ o, r: rank(o) })).filter((x) => x.r < 2)
    .sort((a, b) => a.r - b.r || a.o.label.localeCompare(b.o.label, 'fr')).map((x) => x.o) : [];
  const show = (mode: 'all' | 'filter' | null) => { setOpen(mode); setActive(-1); };
  const pick = (o: T) => { onPick(o); show(null); };
  const move = (step: number) => {
    const next = Math.max(0, Math.min(rows.length - 1, active + step));
    setActive(next);
    document.getElementById(`${id}-${next}`)?.scrollIntoView({ block: 'nearest' });
  };
  return (
    <div className="relative" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) show(null); }}>
      <label className="mb-1 block text-sm font-medium" htmlFor={id}>{label}</label>
      <div className="relative">
        <input ref={input} id={id} className="input pr-10!" role="combobox" aria-expanded={!!open} aria-controls={`${id}-list`} autoComplete="off"
          aria-activedescendant={active >= 0 ? `${id}-${active}` : undefined} value={value}
          onChange={(e) => { onChange(e.target.value); show(e.target.value.trim() ? 'filter' : 'all'); }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); if (open) move(1); else show('all'); }
            else if (e.key === 'ArrowUp' && open) { e.preventDefault(); move(-1); }
            else if (e.key === 'Enter' && open) { e.preventDefault(); if (rows[active]) pick(rows[active]); else show(null); }
            else if (e.key === 'Escape' && open) { e.preventDefault(); show(null); }
          }} />
        <button type="button" tabIndex={-1} aria-label={`Afficher la liste : ${label}`} className="absolute inset-y-0 right-0 px-3 text-slate-600 hover:text-brand"
          onMouseDown={(e) => e.preventDefault()} onClick={() => { input.current?.focus(); show(open ? null : 'all'); }}><ChevronDown size={18} /></button>
      </div>
      {open && (rows.length > 0 || open === 'all') && (
        <ul id={`${id}-list`} role="listbox" className="absolute z-20 mt-1 max-h-72 w-full overflow-y-auto rounded-md border border-slate-300 bg-white shadow-lg" onMouseDown={(e) => e.preventDefault()}>
          {rows.map((o, i) => (
            <li key={o.id} id={`${id}-${i}`} role="option" aria-selected={i === active} onClick={() => pick(o)}
              className={`cursor-pointer px-3 py-2 ${i === active ? 'bg-slate-100' : 'hover:bg-slate-50'}`}>{o.label}{o.hint && <span className="block text-sm text-slate-600">{o.hint}</span>}</li>
          ))}
          {!rows.length && <li className="px-3 py-2 text-slate-600">{options ? empty : 'Chargement…'}</li>}
        </ul>
      )}
    </div>
  );
}

export const ErrorText = ({ children }: { children?: ReactNode }) =>
  children ? <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm break-words whitespace-pre-line text-red-700">{children}</p> : null;

export function Brand() {
  return (
    <div>
      <div className="text-lg font-bold tracking-wide">DEUTSCH AUTO PARTS</div>
      <div className="text-xs opacity-75">MERCEDES-BENZ &amp; GROUPE VAG</div>
    </div>
  );
}

export function CenterCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-navy p-4">
      <div className="w-full max-w-sm overflow-hidden rounded-lg bg-white">
        <div className="border-b-4 border-accent p-6 text-center text-navy"><Brand /></div>
        <div className="space-y-4 p-6">
          <h1 className="text-xl font-semibold">{title}</h1>
          {children}
        </div>
      </div>
    </main>
  );
}

/** Gère l'envoi d'un formulaire : blocage du double clic et affichage de l'erreur. */
export function useSubmit(action: (data: FormData) => Promise<unknown>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const onSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (busy) return;
    const data = new FormData(e.currentTarget);
    setBusy(true);
    setError('');
    try {
      await action(data);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, onSubmit };
}

export function Title({ children, actions }: { children: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-2xl font-semibold text-navy">{children}</h1>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}
export const Heading = ({ children }: { children: ReactNode }) =>
  <h2 className="mb-2 mt-8 text-lg font-semibold text-navy">{children}</h2>;

export function Search({ value, onChange, placeholder, autoFocus }: {
  value: string; onChange: (v: string) => void; placeholder: string; autoFocus?: boolean;
}) {
  return (
    <input type="search" className="input mb-4 max-w-xl" aria-label={placeholder} placeholder={placeholder}
      value={value} onChange={(e) => onChange(e.target.value)} autoFocus={autoFocus} />
  );
}

export type Column<T> = { head: string; cell: (row: T) => ReactNode; num?: boolean; sort?: { active: boolean; onClick: () => void } };
export function Table<T extends { id: number | string }>({ rows, columns, empty }: {
  rows: T[] | undefined; columns: Column<T>[]; empty: string;
}) {
  if (!rows) return <p className="py-6 text-slate-600">Chargement…</p>;
  if (!rows.length) return <p className="py-6 text-slate-600">{empty}</p>;
  // Sur ordinateur, les boutons restent visibles à droite quand le tableau est plus large que l'écran
  const style = (c: Column<T>) => (c.num ? 'num' : /^Actions?$/.test(c.head) ? 'md:sticky md:right-0 md:bg-white' : '');
  return (
    <div className="overflow-x-auto">
      <table className="table">
        <thead><tr>{columns.map((c) => <th key={c.head} className={style(c)} aria-sort={c.sort?.active ? 'ascending' : undefined}>
          {c.sort ? <button className={`inline-flex items-center gap-1 ${c.sort.active ? 'font-semibold text-brand' : 'hover:text-brand'}`} title={`Trier par ${c.head.toLowerCase()} (A → Z)`} onClick={c.sort.onClick}>{c.head} <ArrowDownAZ size={16} /></button> : c.head}</th>)}</tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>{columns.map((c) => <td key={c.head} className={style(c)}>{c.cell(r)}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
export function Pager({ page, more, setPage }: { page: number; more: boolean; setPage: (n: number) => void }) {
  if (!page && !more) return null;
  return (
    <div className="mt-4 flex items-center gap-3">
      <button className="btn-secondary" disabled={!page} onClick={() => setPage(page - 1)}>Précédent</button>
      <span className="text-sm text-slate-600">Page {page + 1}</span>
      <button className="btn-secondary" disabled={!more} onClick={() => setPage(page + 1)}>Suivant</button>
    </div>
  );
}

/** Chiffres clés sur une ligne, séparés par un filet. */
export function Figures({ items }: { items: { label: string; value: ReactNode; strong?: boolean }[] }) {
  return (
    <dl className="mb-6 grid grid-cols-2 gap-x-6 gap-y-4 border-y border-slate-200 py-4 md:grid-cols-4">
      {items.map((i) => (
        <div key={i.label}>
          <dt className="text-sm text-slate-600">{i.label}</dt>
          <dd className={`text-xl tabular-nums ${i.strong ? 'font-bold text-navy' : 'font-medium'}`}>{i.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Dialog({ title, onClose, children, side, wide }: {
  title: string; onClose: () => void; children: ReactNode; side?: boolean; wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return (
    <dialog ref={ref} onClose={onClose} className={`p-6 backdrop:bg-navy/60 ${side
      ? 'ml-auto mr-0 my-0 h-dvh max-h-dvh w-full max-w-3xl' : `m-auto w-full rounded-lg ${wide ? 'max-w-5xl' : 'max-w-2xl'}`}`}>
      <div className="mb-4 flex items-start justify-between gap-4">
        <h2 className="text-xl font-semibold text-navy">{title}</h2>
        <button type="button" aria-label="Fermer" onClick={onClose}><X /></button>
      </div>
      {children}
    </dialog>
  );
}
