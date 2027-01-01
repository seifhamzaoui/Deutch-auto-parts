import { Clock, Pencil, Plus, Printer, Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { can, dateTime, money, num, parseAmount, useApp, useData, useDebounced, useList, type Money, type Page, type Product, type Reference } from '../lib';
import type { StockDoc } from '../documents';
import { PrintDialog } from '../print';
import { fromLines, toLines, VehicleInput, VehicleList, VehicleOptions } from '../vehicles';
import { Dialog, ErrorText, Field, Heading, Pager, Search, Table, Title, useSubmit } from '../ui';

const RefList = ({ product: p, type }: { product: Product; type: Reference['type'] }) =>
  <ul className="min-w-28">{p.references.filter((r) => r.type === type).map((r) => <li key={r.value}>{r.value}</li>)}</ul>;
const refs = (p: Product) => p.references.map((r) => r.value).join(', ');

/** 20 et plus : vert foncé ; 15 à 19 : vert clair ; 6 à 14 : bleu ; 5 et moins, ou négatif : rouge. */
const stockColor = (n: number) => (n >= 20 ? 'bg-green-800 text-white' : n >= 15 ? 'bg-green-200 text-green-950' : n >= 6 ? 'bg-blue-600 text-white' : 'bg-red-600 text-white');

export function Stock() {
  const { user } = useApp();
  const [sort, setSort] = useState<'designation' | 'brand'>('designation');
  const list = useList<Product>(`/products?sort=${sort}`);
  const [removing, setRemoving] = useState<Product | null>(null);
  const [printing, setPrinting] = useState(false);
  const by = (key: typeof sort) => ({ active: sort === key, onClick: () => setSort(key) });
  const [edit, setEdit] = useState<Product | 'new' | null>(null);
  const [unlock, setUnlock] = useState<Product | null>(null);
  const [pin, setPin] = useState('');
  const [history, setHistory] = useState<Product | null>(null);
  const editor = can(user, 'STOCK_EDIT');
  const costs = can(user, 'PURCHASE_PRICES_VIEW', 'PURCHASES');
  const sees = can(user, 'STOCK_VIEW', 'STOCK_EDIT');
  return (
    <section>
      <Title actions={<>
        {sees && <button className="btn-secondary" onClick={() => setPrinting(true)}><Printer size={18} /> Imprimer le stock</button>}
        {editor && <button className="btn-primary" onClick={() => setEdit('new')}><Plus size={18} /> Nouvelle pièce</button>}
      </>}>Stock</Title>
      <Search autoFocus value={list.q} onChange={list.setQ} placeholder="Désignation, référence, marque ou véhicule" />
      <ErrorText>{list.error}</ErrorText>
      <Table rows={list.rows} empty={list.q ? 'Aucune pièce ne contient cette recherche.' : 'Le stock est vide. Enregistrez un achat ou créez une pièce.'} columns={[
        { head: 'Désignation', sort: by('designation'), cell: (p) => (
          <div className="min-w-40">
            <span className="flex items-start gap-2">
              <span className="font-medium">{p.designation}</span>
              {sees && <button aria-label={`Historique de ${p.designation}`} title="Historique" className="mt-1 text-slate-500 hover:text-brand" onClick={() => setHistory(p)}><Clock size={16} /></button>}
            </span>
          </div>) },
        { head: 'Voitures compatibles', cell: (p) => <VehicleList value={p.compatibleVehicles} /> },
        { head: 'Référence OEM', cell: (p) => <RefList product={p} type="OEM" /> },
        { head: 'Référence de marque', cell: (p) => <RefList product={p} type="MANUFACTURER" /> },
        { head: 'Marque', sort: by('brand'), cell: (p) => p.brand },
        { head: 'Quantité', num: true, cell: (p) => <span className={`inline-block min-w-10 rounded px-2 text-center font-semibold ${stockColor(p.quantity)}`}>{p.quantity}</span> },
        { head: 'Prix de vente', num: true, cell: (p) => <strong>{money(p.salePrice)}</strong> },
        { head: 'Rayonnage', cell: (p) => p.location },
        ...(editor ? [{ head: 'Action', cell: (p: Product) => (
          <div className="space-y-1 whitespace-nowrap">
            <button className="link inline-flex items-center gap-1" aria-label={`Modifier ${p.designation}`} onClick={() => setUnlock(p)}><Pencil size={16} /> Modifier</button><br />
            <button className="link inline-flex items-center gap-1" aria-label={`Supprimer ${p.designation}`} onClick={() => setRemoving(p)}><Trash2 size={16} /> Supprimer</button>
          </div>) }] : []),
      ]} />
      <Pager {...list} />
      {edit && <ProductForm product={edit === 'new' ? null : edit} costs={costs} pin={pin} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); void list.reload(); }} />}
      {unlock && <PinDialog onClose={() => setUnlock(null)} onUnlocked={(code) => { setPin(code); setEdit(unlock); setUnlock(null); }} />}
      {removing && <RemoveDialog product={removing} onClose={() => setRemoving(null)} onDone={() => { setRemoving(null); void list.reload(); }} />}
      {printing && <StockPrint onClose={() => setPrinting(false)} />}
      {history && <History product={history} costs={costs} onClose={() => setHistory(null)} />}
    </section>
  );
}

export function References({ value, onChange }: { value: Reference[]; onChange: (r: Reference[]) => void }) {
  const set = (i: number, r: Partial<Reference>) => onChange(value.map((x, k) => (k === i ? { ...x, ...r } : x)));
  return (
    <div className="space-y-2">
      <div className="text-sm font-medium">Références</div>
      {value.map((r, i) => (
        <div key={i} className="flex gap-2">
          <select aria-label="Type de référence" className="input-sm w-auto!" value={r.type} onChange={(e) => set(i, { type: e.target.value as Reference['type'] })}>
            <option value="OEM">OEM</option><option value="MANUFACTURER">Marque</option>
          </select>
          <input aria-label="Référence" className="input-sm" maxLength={80} value={r.value} onChange={(e) => set(i, { value: e.target.value })} />
          <button type="button" aria-label="Supprimer la référence" className="px-1 text-slate-500 hover:text-red-700" onClick={() => onChange(value.filter((_, k) => k !== i))}><Trash2 size={18} /></button>
        </div>
      ))}
      <button type="button" className="link text-sm" onClick={() => onChange([...value, { type: value.some((r) => r.type === 'OEM') ? 'MANUFACTURER' : 'OEM', value: '' }])}>+ Ajouter une référence</button>
    </div>
  );
}

function ProductForm({ product: p, costs, pin, onClose, onSaved }: { product: Product | null; costs: boolean; pin: string; onClose: () => void; onSaved: () => void }) {
  const [references, setRefs] = useState<Reference[]>(p?.references ?? [{ type: 'OEM', value: '' }, { type: 'MANUFACTURER', value: '' }]);
  const [quantity, setQuantity] = useState(String(p?.quantity ?? 0));
  const [vehicles, setVehicles] = useState(toLines(p?.compatibleVehicles ?? ''));
  const { busy, error, onSubmit } = useSubmit(async (d) => {
    const body = {
      designation: d.get('designation'), brand: d.get('brand'), compatibleVehicles: fromLines(vehicles), location: d.get('location'),
      salePrice: parseAmount(String(d.get('salePrice'))), references: references.filter((r) => r.value.trim()),
      ...(costs && { purchasePrice: parseAmount(String(d.get('purchasePrice'))) }),
    };
    await (p ? api('PATCH', `/products/${p.id}`, { ...body, quantity: Number(quantity), expected: p.quantity, reason: d.get('reason') ?? '', pin })
      : api('POST', '/products', { ...body, quantity: Number(quantity) }));
    onSaved();
  });
  return (
    <Dialog title={p ? 'Modifier la pièce' : 'Nouvelle pièce'} onClose={onClose}>
      <form onSubmit={onSubmit} className="space-y-4">
        <Field label="Désignation" name="designation" defaultValue={p?.designation} maxLength={200} required />
        <div><div className="mb-1 text-sm font-medium">Voitures compatibles</div>
          <VehicleOptions /><VehicleInput label="Voitures compatibles" value={vehicles} onChange={setVehicles} /></div>
        <References value={references} onChange={setRefs} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Marque" name="brand" defaultValue={p?.brand} />
          <Field label="Rayonnage" name="location" defaultValue={p?.location} placeholder="Rayon A - Étagère 2" />
          {costs && <Field label="Prix d'achat (DA)" name="purchasePrice" inputMode="decimal" defaultValue={p ? num(p.purchasePrice) : ''} />}
          <Field label="Prix de vente (DA)" name="salePrice" inputMode="decimal" defaultValue={p ? num(p.salePrice) : ''} required />
          <Field label={p ? 'Quantité' : 'Quantité initiale'} type="number" min={p ? undefined : 0} step={1} value={quantity} onChange={(e) => setQuantity(e.target.value)} required />
          {p && Number(quantity) !== p.quantity && <Field label="Motif du changement de quantité" name="reason" maxLength={200} placeholder="Inventaire, pièce cassée…" />}
        </div>
        <ErrorText>{error}</ErrorText>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>Annuler</button>
          <button className="btn-primary" disabled={busy}>Enregistrer</button>
        </div>
      </form>
    </Dialog>
  );
}

function RemoveDialog({ product: p, onClose, onDone }: { product: Product; onClose: () => void; onDone: () => void }) {
  const { busy, error, onSubmit } = useSubmit(async (d) => {
    await api('POST', `/products/${p.id}/delete`, { pin: d.get('pin') });
    onDone();
  });
  return (
    <Dialog title="Supprimer l'article" onClose={onClose}>
      <form onSubmit={onSubmit} className="space-y-4">
        <p>Supprimer <strong>{p.designation}</strong>{p.brand && ` (${p.brand})`} du stock ? {p.quantity !== 0 && `Son stock actuel est de ${p.quantity}. `}Les factures déjà enregistrées ne changent pas.</p>
        <div className="max-w-xs"><Field label="Veuillez saisir votre code PIN" name="pin" type="password" inputMode="numeric" pattern="[0-9]{4}" maxLength={4} autoComplete="off" required autoFocus /></div>
        <ErrorText>{error}</ErrorText>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>Annuler</button>
          <button className="btn-primary" disabled={busy}>Confirmer</button>
        </div>
      </form>
    </Dialog>
  );
}

/** Type de liste, puis classement, puis impression. */
function StockPrint({ onClose }: { onClose: () => void }) {
  const [available, setAvailable] = useState<boolean | null>(null);
  const [rows, setRows] = useState<StockDoc[] | null>(null);
  const [order, setOrder] = useState('');
  const [error, setError] = useState('');
  const load = async (sort: string, label: string) => {
    setError('');
    try { setRows(await api<StockDoc[]>('GET', `/products/print?available=${available ? 1 : 0}&sort=${sort}`)); setOrder(label); } catch (e) { setError((e as Error).message); }
  };
  const title = available ? 'Stock disponible' : 'Stock complet';
  if (rows) return <PrintDialog title={`${title} : ${rows.length} article(s)`} file={title} make={(m, shop) => m.stockA4(rows, title.toUpperCase(), order, shop)} onClose={onClose} />;
  return (
    <Dialog title="Imprimer le stock" onClose={onClose}>
      <p className="mb-4">{available === null ? 'Quelle liste imprimer ?' : `${title}. Quel classement ?`}</p>
      <div className="space-y-3">
        {available === null ? <>
          <button className="btn-secondary w-full" onClick={() => setAvailable(false)}>Stock complet (avec les quantités nulles et négatives)</button>
          <button className="btn-secondary w-full" onClick={() => setAvailable(true)}>Stock disponible (quantité supérieure à 0)</button>
        </> : <>
          <button className="btn-secondary w-full" onClick={() => void load('designation', 'désignation')}>Par désignation (A → Z)</button>
          <button className="btn-secondary w-full" onClick={() => void load('brand', 'marque')}>Par marque (A → Z)</button>
        </>}
      </div>
      <ErrorText>{error}</ErrorText>
    </Dialog>
  );
}

function PinDialog({ onClose, onUnlocked }: { onClose: () => void; onUnlocked: (pin: string) => void }) {
  const { user } = useApp();
  const { busy, error, onSubmit } = useSubmit(async (d) => {
    const pin = String(d.get('pin'));
    await api('POST', '/products/unlock', { pin });
    onUnlocked(pin);
  });
  return (
    <Dialog title="Modification protégée" onClose={onClose}>
      <form onSubmit={onSubmit} className="max-w-xs space-y-4">
        <Field label="Veuillez saisir votre code PIN" name="pin" type="password" inputMode="numeric" pattern="[0-9]{4}" maxLength={4} autoComplete="off" required autoFocus />
        <ErrorText>{error}</ErrorText>
        {user.role === 'OWNER' && error.includes('Paramètres') && <Link className="link block" to="/parametres">Définir le code PIN</Link>}
        <button className="btn-primary" disabled={busy}>Valider</button>
      </form>
    </Dialog>
  );
}

type Hist = {
  purchases: { id: number; supplier: string; invoiceNo: string; date: string; quantity: number; unitPrice?: Money; finalUnitPrice?: Money }[];
  sales: { id: number; client: string; invoiceNo: string; date: string; quantity: number; returned: number; unitPrice: Money }[];
  movements: { id: string; type: string; date: string; quantity: number; quantityAfter: number; reason: string | null; user: string }[];
  prices: { id: number; date: string; user: string; salePrice: Money; purchasePrice?: Money; finalPurchasePrice?: Money }[];
};
const MOVES: Record<string, string> = { PURCHASE: 'Achat', SALE: 'Vente', SALE_RETURN: 'Retour', CORRECTION: 'Correction' };

export function History({ product: p, costs, onClose }: { product: { id: number; designation: string }; costs: boolean; onClose: () => void }) {
  const { data: h, error } = useData<Hist>(`/products/${p.id}/history`);
  return (
    <Dialog side title={p.designation} onClose={onClose}>
      <ErrorText>{error}</ErrorText>
      <Heading>Historique des achats</Heading>
      <Table rows={h?.purchases} empty="Aucun achat." columns={[
        { head: 'Fournisseur', cell: (x) => x.supplier }, { head: 'Date', cell: (x) => dateTime(x.date) }, { head: 'Facture', cell: (x) => x.invoiceNo }, { head: 'Quantité', num: true, cell: (x) => x.quantity },
        ...(costs ? [{ head: "Prix d'achat", num: true, cell: (x: Hist['purchases'][0]) => money(x.unitPrice) }, { head: 'Prix final', num: true, cell: (x: Hist['purchases'][0]) => money(x.finalUnitPrice) }] : []),
      ]} />
      <Heading>Historique des ventes</Heading>
      <Table rows={h?.sales} empty="Aucune vente." columns={[
        { head: 'Client', cell: (x) => x.client }, { head: 'Date', cell: (x) => dateTime(x.date) }, { head: 'Facture', cell: (x) => x.invoiceNo },
        { head: 'Quantité', num: true, cell: (x) => (x.returned ? `${x.quantity} (${x.returned} rendue${x.returned > 1 ? 's' : ''})` : x.quantity) },
        { head: 'Prix de vente', num: true, cell: (x) => money(x.unitPrice) },
      ]} />
      <Heading>Évolution des prix</Heading>
      <Table rows={h?.prices} empty="Aucun prix." columns={[
        { head: 'Date', cell: (x) => dateTime(x.date) }, { head: 'Par', cell: (x) => x.user },
        ...(costs ? [{ head: 'Achat', num: true, cell: (x: Hist['prices'][0]) => money(x.purchasePrice) }, { head: 'Achat final', num: true, cell: (x: Hist['prices'][0]) => money(x.finalPurchasePrice) }] : []),
        { head: 'Vente', num: true, cell: (x) => money(x.salePrice) },
      ]} />
      <Heading>Mouvements de stock</Heading>
      <Table rows={h?.movements} empty="Aucun mouvement." columns={[
        { head: 'Date', cell: (x) => dateTime(x.date) }, { head: 'Opération', cell: (x) => <>{MOVES[x.type]}{x.reason && <div className="text-sm text-slate-600">{x.reason}</div>}</> },
        { head: 'Par', cell: (x) => x.user }, { head: 'Quantité', num: true, cell: (x) => (x.quantity > 0 ? `+${x.quantity}` : x.quantity) },
        { head: 'Stock après', num: true, cell: (x) => x.quantityAfter },
      ]} />
    </Dialog>
  );
}

/** Recherche instantanée d'une pièce, utilisée par les ventes et les achats. */
export function ProductPicker({ onPick, placeholder }: { onPick: (p: Product) => void; placeholder: string }) {
  const [q, setQ] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const query = useDebounced(q.trim());
  const { data, fresh, error } = useData<Page<Product>>(query ? `/products?q=${encodeURIComponent(query)}` : null);
  const pick = (p: Product) => { onPick(p); setQ(''); input.current?.focus(); };
  return (
    <div className="relative max-w-3xl">
      <input ref={input} type="search" className="input" aria-label={placeholder} placeholder={placeholder} value={q} onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter') return;
          e.preventDefault(); // un lecteur ou la touche Entrée choisit la pièce si elle est seule
          if (fresh && q.trim() === query && data?.rows.length === 1) pick(data.rows[0]);
        }} />
      <ErrorText>{error}</ErrorText>
      {q.trim() && data && (
        <ul className="absolute z-10 mt-1 max-h-96 w-full overflow-y-auto rounded-md border border-slate-300 bg-white shadow-lg">
          {data.rows.map((p) => (
            <li key={p.id} className="border-b border-slate-100 last:border-0">
              <button type="button" onClick={() => pick(p)} className="flex w-full justify-between gap-4 px-3 py-2 text-left hover:bg-slate-50">
                <span><strong>{p.designation}</strong> {p.brand}<span className="block text-sm text-slate-600">{refs(p)}{p.location && ` · ${p.location}`}</span></span>
                <span className="whitespace-nowrap text-right">{money(p.salePrice)}<span className={`block text-sm ${p.quantity > 0 ? 'text-slate-600' : 'text-red-700'}`}>{`${p.quantity} en stock`}</span></span>
              </button>
            </li>
          ))}
          {!data.rows.length && <li className="px-3 py-2 text-slate-600">Aucune pièce trouvée.</li>}
        </ul>
      )}
    </div>
  );
}
