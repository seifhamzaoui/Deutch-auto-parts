import { useState, type FormEvent, type InputHTMLAttributes, type ReactNode } from 'react';

export function Field({ label, ...props }: { label: string } & InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className="block">
      <span className="mb-1 block text-sm font-medium">{label}</span>
      <input className="input" {...props} />
    </label>
  );
}

export const ErrorText = ({ children }: { children?: ReactNode }) =>
  children ? <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{children}</p> : null;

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
