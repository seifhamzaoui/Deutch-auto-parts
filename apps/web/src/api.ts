import { io } from 'socket.io-client';

export const PERMISSIONS = {
  STOCK_VIEW: 'Consulter le stock',
  STOCK_EDIT: 'Modifier le stock',
  PURCHASE_PRICES_VIEW: "Voir les prix d'achat",
  PURCHASES: 'Achats et arrivages',
  SALES: 'Ventes',
  CLIENTS: 'Clients',
  CREDITS: 'Crédits et versements',
  INVOICES: 'Factures',
} as const;
export type Permission = keyof typeof PERMISSIONS;

export type User = {
  id: number;
  username: string;
  fullName: string;
  role: 'OWNER' | 'EMPLOYEE';
  permissions: Permission[];
  active: boolean;
};
export type Info = { app: string; version: string; minClientVersion: string; needsSetup: boolean };

export type UpdateState = {
  status: 'unavailable' | 'idle' | 'checking' | 'none' | 'downloading' | 'ready' | 'error'; version?: string; percent?: number;
};

/** Fourni par le logiciel PC (apps/desktop/src/preload.ts), absent sur téléphone. */
type Desktop = {
  version: string;
  getServer(): Promise<string | null>;
  setServer(url: string): Promise<{ ok: true } | { ok: false; error: string }>;
  startLocalServer(): Promise<{ ok: true } | { ok: false; error: string }>;
  getUpdate(): Promise<UpdateState>;
  checkUpdate(): void;
  installUpdate(): void;
  onUpdate(cb: (s: UpdateState) => void): () => void;
  printers(): Promise<{ name: string; label: string; isDefault: boolean }[]>;
  /** Envoie la page à l'imprimante sans autre fenêtre. Rend un message en cas d'échec. */
  print(printer: string): Promise<string>;
  /** Demande le nom et le dossier. Rend le chemin, ou null si l'utilisateur annule. */
  savePdf(name: string, data: ArrayBuffer): Promise<string | null>;
  connectEvents(token: string | null): void;
  onEvent(cb: (event: string, data?: unknown) => void): () => void;
};
declare global {
  interface Window { desktop?: Desktop }
}
export const desktop = window.desktop;

const KEY = 'dap.token';
export const getToken = () => localStorage.getItem(KEY);
export const setToken = (t: string | null) =>
  t ? localStorage.setItem(KEY, t) : localStorage.removeItem(KEY);

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}
let onExpired = () => {};
export const setOnExpired = (fn: () => void) => { onExpired = fn; };

export async function api<T = void>(method: string, path: string, body?: unknown, extra: Record<string, string> = {}): Promise<T> {
  const token = getToken();
  const file = body instanceof Blob;
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: {
        ...(body !== undefined && { 'content-type': file ? 'application/octet-stream' : 'application/json' }),
        ...extra,
        ...(token && { authorization: `Bearer ${token}` }),
      },
      body: body === undefined || file ? body : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'Serveur injoignable. Vérifiez le réseau et le PC serveur.');
  }
  const text = await res.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* réponse non JSON : traitée comme une erreur */ }
  if (!res.ok) {
    if (res.status === 401 && token) onExpired();
    const m = data?.message;
    throw new ApiError(res.status, (Array.isArray(m) ? m[0] : m) ?? 'Erreur du serveur.');
  }
  return data as T;
}

/** Écoute les changements faits sur les autres postes. */
export function subscribe(onChanged: (entity: string) => void, onOnline: (online: boolean) => void) {
  const handle = (event: string, data?: unknown) => {
    if (event === 'ready') onOnline(true);
    if (event === 'disconnect' || event === 'connect_error') onOnline(false);
    if (event === 'changed') onChanged(data as string);
  };
  const token = getToken();
  if (desktop) {
    const off = desktop.onEvent(handle);
    desktop.connectEvents(token);
    return () => { off(); desktop.connectEvents(null); };
  }
  const socket = io({ auth: { token } });
  for (const ev of ['ready', 'disconnect', 'connect_error', 'changed']) socket.on(ev, (d) => handle(ev, d));
  return () => { socket.close(); };
}

export const isOlder = (a: string, b: string) => {
  const [x, y] = [a, b].map((v) => v.split('-')[0].split('.').map(Number));
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i];
  return false;
};
