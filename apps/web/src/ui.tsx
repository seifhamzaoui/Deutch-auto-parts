import { X } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent, type InputHTMLAttributes, type ReactNode } from 'react';

export function Field({ label, ...props }: { label: string } & InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className="block">
      <span className="mb-1 block text-sm font-medium">{label}</span>
      <input className="input" {...props} />
    </label>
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

export type Column<T> = { head: string; cell: (row: T) => ReactNode; num?: boolean };
export function Table<T extends { id: number | string }>({ rows, columns, empty }: {
  rows: T[] | undefined; columns: Column<T>[]; empty: string;
}) {
  if (!rows) return <p className="py-6 text-slate-600">Chargement…</p>;
  if (!rows.length) return <p className="py-6 text-slate-600">{empty}</p>;
  return (
    <div className="overflow-x-auto">
      <table className="table">
        <thead><tr>{columns.map((c) => <th key={c.head} className={c.num ? 'num' : ''}>{c.head}</th>)}</tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>{columns.map((c) => <td key={c.head} className={c.num ? 'num' : ''}>{c.cell(r)}</td>)}</tr>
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

export function Dialog({ title, onClose, children, side }: {
  title: string; onClose: () => void; children: ReactNode; side?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return (
    <dialog ref={ref} onClose={onClose} className={`p-6 backdrop:bg-navy/60 ${side
      ? 'ml-auto mr-0 my-0 h-dvh max-h-dvh w-full max-w-3xl' : 'm-auto w-full max-w-2xl rounded-lg'}`}>
      <div className="mb-4 flex items-start justify-between gap-4">
        <h2 className="text-xl font-semibold text-navy">{title}</h2>
        <button type="button" aria-label="Fermer" onClick={onClose}><X /></button>
      </div>
      {children}
    </dialog>
  );
}
