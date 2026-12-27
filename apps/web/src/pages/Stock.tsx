import { Clock, Plus, Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { api } from '../api';
import { can, dateTime, money, num, parseAmount, useApp, useData, useDebounced, useList, type Money, type Page, type Product, type Reference } from '../lib';
import { fromLines, toLines, VehicleInput, VehicleList, VehicleOptions } from '../vehicles';
import { Dialog, ErrorText, Field, Heading, Pager, Search, Table, Title, useSubmit } from '../ui';

const RefList = ({ product: p, type }: { product: Product; type: Reference['type'] }) =>
  <ul className="min-w-28">{p.references.filter((r) => r.type === type).map((r) => <li key={r.value}>{r.value}</li>)}</ul>;
const refs = (p: Product) => p.references.map((r) => r.value).join(', ');

export function Stock() {
  const { user } = useApp();
  const list = useList<Product>('/products');
  const [edit, setEdit] = useState<Product | 'new' | null>(null);
  const [fix, setFix] = useState<Product | null>(null);
  const [history, setHistory] = useState<Product | null>(null);
  const editor = can(user, 'STOCK_EDIT');
  const costs = can(user, 'PURCHASE_PRICES_VIEW', 'PURCHASES');
  const sees = can(user, 'STOCK_VIEW', 'STOCK_EDIT');
  const close = () => { setEdit(null); setFix(null); };
  return (
    <section>
      <Title actions={editor && <button className="btn-primary" onClick={() => setEdit('new')}><Plus size={18} /> Nouvelle pièce</button>}>Stock</Title>
      <Search autoFocus value={list.q} onChange={list.setQ} placeholder="Désignation, référence, marque ou véhicule" />
      <ErrorText>{list.error}</ErrorText>
      <Table rows={list.rows} empty={list.q ? 'Aucune pièce ne contient cette recherche.' : 'Le stock est vide. Enregistrez un achat ou créez une pièce.'} columns={[
        { head: 'Désignation', cell: (p) => (
          <div className="min-w-48">
            <span className="flex items-start gap-2">
              {editor ? <button className="link font-medium" onClick={() => setEdit(p)}>{p.designation}</button> : <span className="font-medium">{p.designation}</span>}
              {sees && <button aria-label={`Historique de ${p.designation}`} title="Historique" className="mt-1 text-slate-500 hover:text-brand" onClick={() => setHistory(p)}><Clock size={16} /></button>}
            </span>
          </div>) },
        { head: 'Voitures compatibles', cell: (p) => <VehicleList value={p.compatibleVehicles} /> },
        { head: 'Référence OEM', cell: (p) => <RefList product={p} type="OEM" /> },
        { head: 'Référence de marque', cell: (p) => <RefList product={p} type="MANUFACTURER" /> },
        { head: 'Marque', cell: (p) => p.brand },
        { head: 'Quantité', num: true, cell: (p) => editor
          ? <button className={`link tabular-nums ${p.quantity ? '' : 'text-red-700'}`} title="Corriger la quantité" onClick={() => setFix(p)}>{p.quantity}</button>
          : <span className={p.quantity ? '' : 'text-red-700'}>{p.quantity}</span> },
        { head: 'Prix', num: true, cell: (p) => <strong>{money(p.salePrice)}</strong> },
        { head: 'Rayonnage', cell: (p) => p.location },
        ...(costs ? [
          { head: "Prix d'achat", num: true, cell: (p: Product) => money(p.purchasePrice) },
          { head: 'Achat final', num: true, cell: (p: Product) => money(p.finalPurchasePrice) }] : []),
      ]} />
      <Pager {...list} />
      {edit && <ProductForm product={edit === 'new' ? null : edit} costs={costs} onClose={() => setEdit(null)} onSaved={() => { close(); void list.reload(); }} />}
      {fix && <Correction product={fix} onClose={() => setFix(null)} onSaved={() => { close(); void list.reload(); }} />}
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

function ProductForm({ product: p, costs, onClose, onSaved }: { product: Product | null; costs: boolean; onClose: () => void; onSaved: () => void }) {
  const [references, setRefs] = useState<Reference[]>(p?.references ?? [{ type: 'OEM', value: '' }, { type: 'MANUFACTURER', value: '' }]);
  const [vehicles, setVehicles] = useState(toLines(p?.compatibleVehicles ?? ''));
  const { busy, error, onSubmit } = useSubmit(async (d) => {
    const body = {
      designation: d.get('designation'), brand: d.get('brand'), compatibleVehicles: fromLines(vehicles), location: d.get('location'),
      salePrice: parseAmount(String(d.get('salePrice'))), references: references.filter((r) => r.value.trim()),
      ...(costs && { purchasePrice: parseAmount(String(d.get('purchasePrice'))) }),
    };
    await (p ? api('PATCH', `/products/${p.id}`, body) : api('POST', '/products', { ...body, quantity: Number(d.get('quantity')) }));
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
          {!p && <Field label="Quantité initiale" name="quantity" type="number" min={0} step={1} defaultValue={0} required />}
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

function Correction({ product: p, onClose, onSaved }: { product: Product; onClose: () => void; onSaved: () => void }) {
  const { busy, error, onSubmit } = useSubmit(async (d) => {
    await api('POST', `/products/${p.id}/correction`, { quantity: Number(d.get('quantity')), expected: p.quantity, reason: d.get('reason') });
    onSaved();
  });
  return (
    <Dialog title={`Corriger la quantité : ${p.designation}`} onClose={onClose}>
      <form onSubmit={onSubmit} className="space-y-4">
        <p>Quantité enregistrée : <strong>{p.quantity}</strong></p>
        <Field label="Quantité réelle" name="quantity" type="number" min={0} step={1} defaultValue={p.quantity} required autoFocus />
        <Field label="Motif" name="reason" placeholder="Inventaire, pièce cassée…" required />
        <ErrorText>{error}</ErrorText>
        <button className="btn-primary" disabled={busy}>Corriger le stock</button>
      </form>
    </Dialog>
  );
}

type Hist = {
  purchases: { id: number; supplier: string; date: string; quantity: number; unitPrice?: Money; finalUnitPrice?: Money }[];
  sales: { id: number; client: string; invoiceNo: string; date: string; quantity: number; returned: number; unitPrice: Money }[];
  movements: { id: string; type: string; date: string; quantity: number; quantityAfter: number; reason: string | null; user: string }[];
  prices: { id: number; date: string; user: string; salePrice: Money; purchasePrice?: Money; finalPurchasePrice?: Money }[];
};
const MOVES: Record<string, string> = { PURCHASE: 'Achat', SALE: 'Vente', SALE_RETURN: 'Retour', CORRECTION: 'Correction' };

function History({ product: p, costs, onClose }: { product: Product; costs: boolean; onClose: () => void }) {
  const { data: h, error } = useData<Hist>(`/products/${p.id}/history`);
  return (
    <Dialog side title={p.designation} onClose={onClose}>
      <ErrorText>{error}</ErrorText>
      <Heading>Historique des achats</Heading>
      <Table rows={h?.purchases} empty="Aucun achat." columns={[
        { head: 'Fournisseur', cell: (x) => x.supplier }, { head: 'Date', cell: (x) => dateTime(x.date) }, { head: 'Quantité', num: true, cell: (x) => x.quantity },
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
export function ProductPicker({ onPick, placeholder, allowEmpty }: { onPick: (p: Product) => void; placeholder: string; allowEmpty?: boolean }) {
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
          if (fresh && q.trim() === query && data?.rows.length === 1 && (allowEmpty || data.rows[0].quantity)) pick(data.rows[0]);
        }} />
      <ErrorText>{error}</ErrorText>
      {q.trim() && data && (
        <ul className="absolute z-10 mt-1 max-h-96 w-full overflow-y-auto rounded-md border border-slate-300 bg-white shadow-lg">
          {data.rows.map((p) => (
            <li key={p.id} className="border-b border-slate-100 last:border-0">
              <button type="button" disabled={!allowEmpty && !p.quantity} onClick={() => pick(p)} className="flex w-full justify-between gap-4 px-3 py-2 text-left hover:bg-slate-50 disabled:opacity-60">
                <span><strong>{p.designation}</strong> {p.brand}<span className="block text-sm text-slate-600">{refs(p)}{p.location && ` · ${p.location}`}</span></span>
                <span className="whitespace-nowrap text-right">{money(p.salePrice)}<span className={`block text-sm ${p.quantity ? 'text-slate-600' : 'text-red-700'}`}>{p.quantity ? `${p.quantity} en stock` : 'Épuisée'}</span></span>
              </button>
            </li>
          ))}
          {!data.rows.length && <li className="px-3 py-2 text-slate-600">Aucune pièce trouvée.</li>}
        </ul>
      )}
    </div>
  );
}
