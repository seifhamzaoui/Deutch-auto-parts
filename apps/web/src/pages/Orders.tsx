import { Pencil, Plus, Printer, Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { api } from '../api';
import { can, date, fold, useApp, useData, uuid, type Client, type Product } from '../lib';
import { PrintDialog } from '../print';
import { Combobox, Dialog, ErrorText, Field, Search, Table, Title, useSubmit } from '../ui';
import { fromLines, toLines, VehicleInput, VehicleList, VehicleOptions } from '../vehicles';
import { ProductPicker } from './Stock';

type Order = {
  id: number; designation: string; brand: string; oem: string[]; manufacturer: string[]; vehicle: string; quantity: number; observation: string;
  createdAt: string; user: string; inStock?: boolean; client?: string;
};
type Kind = { path: string; title: string; intro: string; add: string; empty: string; print: string; file: string; special: boolean };

/** Deux listes séparées, avec le même écran. Ce sont des brouillons : le stock n'est jamais modifié. */
export const OrderDrafts = () => <Orders key="draft" kind={{
  path: '/order-drafts', title: 'À commander', intro: 'Brouillon des articles à commander plus tard aux fournisseurs. Il ne modifie jamais le stock.',
  add: 'Ajouter un article', empty: 'Aucun article à commander.', print: 'LISTE À COMMANDER', file: 'À commander', special: false,
}} />;
export const SpecialOrders = () => <Orders key="special" kind={{
  path: '/special-orders', title: 'Commande spéciale client', intro: 'Pièces absentes du stock, demandées en priorité par des clients. Cette liste ne modifie jamais le stock.',
  add: 'Ajouter une commande spéciale', empty: 'Aucune commande spéciale.', print: 'COMMANDES SPÉCIALES', file: 'Commandes spéciales', special: true,
}} />;

function Orders({ kind }: { kind: Kind }) {
  const { data, error, reload } = useData<Order[]>(kind.path);
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<number[]>([]);
  const [edit, setEdit] = useState<Order | 'new' | null>(null);
  const [printing, setPrinting] = useState<Order[] | null>(null);
  const [failure, setFailure] = useState('');
  const words = fold(q).split(/\s+/).filter(Boolean);
  const rows = data?.filter((o) => {
    const text = fold([o.client, o.designation, o.brand, o.vehicle, ...o.oem, ...o.manufacturer].join(' '));
    return words.every((w) => text.includes(w));
  });
  const chosen = data?.filter((o) => picked.includes(o.id)) ?? [];
  const remove = async (o: Order) => {
    if (!confirm(`Supprimer « ${o.designation} »${o.client ? ` demandé par ${o.client}` : ''} de la liste ?`)) return;
    try { await api('DELETE', `${kind.path}/${o.id}`); setFailure(''); } catch (e) { setFailure((e as Error).message); }
    void reload();
  };
  const refs = (list: string[]) => <ul className="min-w-28">{list.map((r) => <li key={r}>{r}</li>)}</ul>;
  const action = 'link inline-flex items-center gap-1 whitespace-nowrap';
  return (
    <section>
      <Title actions={<>
        {chosen.length > 0 && <button className="btn-secondary" onClick={() => setPrinting(chosen)}><Printer size={18} /> Imprimer la sélection ({chosen.length})</button>}
        <button className="btn-secondary" disabled={!data?.length} onClick={() => setPrinting(data!)}><Printer size={18} /> Imprimer toute la liste</button>
        <button className="btn-primary" onClick={() => setEdit('new')}><Plus size={18} /> {kind.add}</button>
      </>}>{kind.title}</Title>
      <p className="mb-4 text-slate-600">{kind.intro}</p>
      <Search value={q} onChange={setQ} placeholder={kind.special ? 'Client, désignation, référence, marque ou véhicule' : 'Désignation, référence, marque ou véhicule'} />
      <ErrorText>{failure || error}</ErrorText>
      <Table rows={rows} empty={q ? 'Aucun résultat.' : kind.empty} columns={[
        { head: 'Choisir', cell: (o) => <input type="checkbox" aria-label={`Choisir ${o.designation}`} checked={picked.includes(o.id)}
          onChange={(e) => setPicked(e.target.checked ? [...picked, o.id] : picked.filter((x) => x !== o.id))} /> },
        ...(kind.special ? [{ head: 'Client', cell: (o: Order) => <strong>{o.client}</strong> }] : []),
        { head: 'Désignation', cell: (o) => <div className="min-w-40"><span className="font-medium">{o.designation}</span>{!kind.special && <span className="block text-sm text-slate-600">{o.inStock ? 'Article du stock' : 'Nouvel article'}</span>}</div> },
        { head: 'Quantité', num: true, cell: (o) => <strong>{o.quantity}</strong> }, { head: 'Marque', cell: (o) => o.brand }, { head: 'Références OEM', cell: (o) => refs(o.oem) }, { head: 'Références fabricant', cell: (o) => refs(o.manufacturer) },
        { head: kind.special ? 'Véhicule concerné' : 'Véhicule', cell: (o) => <VehicleList value={o.vehicle} /> },
        { head: 'Observation', cell: (o) => o.observation && <div className="min-w-56">{o.observation}</div> }, { head: 'Ajouté', cell: (o) => <span className="text-sm">{date(o.createdAt)}<span className="block text-slate-600">{o.user}</span></span> },
        { head: 'Actions', cell: (o) => (
          <div className="space-y-1">
            <button className={action} onClick={() => setEdit(o)}><Pencil size={16} /> Modifier</button><br />
            <button className={action} onClick={() => void remove(o)}><Trash2 size={16} /> Supprimer</button><br />
            <button className={action} onClick={() => setPrinting([o])}><Printer size={16} /> Imprimer</button>
          </div>) },
      ]} />
      {edit && <OrderForm kind={kind} order={edit === 'new' ? null : edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); void reload(); }} />}
      {printing && <PrintDialog title={printing.length === 1 ? `Imprimer « ${printing[0].designation} »` : `Imprimer ${printing.length} articles`} file={kind.file}
        make={(m, shop) => m.ordersA4(printing, printing.length === 1 && kind.special ? 'COMMANDE SPÉCIALE' : kind.print, shop)} onClose={() => setPrinting(null)} />}
    </section>
  );
}

function RefsInput({ label, value, onChange }: { label: string; value: string[]; onChange: (v: string[]) => void }) {
  return (
    <div className="space-y-1">
      <div className="mb-1 text-sm font-medium">{label}</div>
      {value.map((r, i) => (
        <div key={i} className="flex gap-1">
          <input aria-label={i ? `${label} (${i + 1})` : label} className="input-sm" maxLength={80} value={r} onChange={(e) => onChange(value.map((x, k) => (k === i ? e.target.value : x)))} />
          <button type="button" aria-label={`Supprimer la référence ${r}`} className="px-1 text-slate-500 hover:text-red-700" onClick={() => onChange(value.filter((_, k) => k !== i))}><Trash2 size={16} /></button>
        </div>
      ))}
      <button type="button" className="link text-sm" onClick={() => onChange([...value, ''])}>+ Ajouter une référence</button>
    </div>
  );
}

function OrderForm({ kind, order: o, onClose, onSaved }: { kind: Kind; order: Order | null; onClose: () => void; onSaved: () => void }) {
  const { user } = useApp();
  // Nouvel article « À commander » : on demande d'abord s'il existe dans le stock
  const [step, setStep] = useState<'ask' | 'pick' | 'form'>(o || kind.special ? 'form' : 'ask');
  const [inStock, setInStock] = useState(o?.inStock ?? false);
  const [text, setText] = useState({ client: o?.client ?? '', designation: o?.designation ?? '', brand: o?.brand ?? '', quantity: String(o?.quantity ?? 1), observation: o?.observation ?? '' });
  const [oem, setOem] = useState(o?.oem ?? ['']);
  const [manufacturer, setManufacturer] = useState(o?.manufacturer ?? ['']);
  const [vehicle, setVehicle] = useState(toLines(o?.vehicle ?? ''));
  const clients = useData<Client[]>(kind.special && can(user, 'CLIENTS', 'CREDITS', 'SALES') ? '/clients/all' : null);
  const requestId = useRef(uuid());
  const { busy, error, onSubmit } = useSubmit(async () => {
    const { client, quantity, ...rest } = text;
    if (kind.special && !client.trim()) throw new Error('Indiquez le nom du client.');
    const body = {
      ...rest, quantity: Number(quantity), oem, manufacturer, vehicle: fromLines(vehicle), ...(kind.special ? { client } : { inStock }),
    };
    await (o ? api('PUT', `${kind.path}/${o.id}`, body) : api('POST', kind.path, { ...body, requestId: requestId.current }));
    onSaved();
  });
  const pick = (p: Product) => {
    const of = (type: string) => p.references.filter((r) => r.type === type).map((r) => r.value);
    setText({ ...text, designation: p.designation, brand: p.brand });
    setOem(of('OEM')); setManufacturer(of('MANUFACTURER')); setVehicle(toLines(p.compatibleVehicles));
    setInStock(true); setStep('form');
  };
  const input = (label: string, key: keyof typeof text, more = {}) => <Field label={label} value={text[key]} onChange={(e) => setText({ ...text, [key]: e.target.value })} {...more} />;
  return (
    <Dialog title={o ? `Modifier « ${o.designation} »` : kind.add} onClose={onClose}>
      {step === 'ask' && <>
        <p className="mb-4">Cet article existe-t-il déjà dans le stock ?</p>
        <div className="space-y-3">
          <button className="btn-secondary w-full" onClick={() => setStep('pick')}>Oui, le choisir dans le stock</button>
          <button className="btn-secondary w-full" onClick={() => setStep('form')}>Non, c'est un nouvel article</button>
        </div></>}
      {step === 'pick' && <div className="min-h-96">
        <ProductPicker allowEmpty onPick={pick} placeholder="Désignation, référence, marque ou véhicule" />
        <button className="link mt-4" onClick={() => setStep('form')}>Article introuvable : le saisir comme nouvel article</button></div>}
      {step === 'form' && (
        <form onSubmit={onSubmit} className="space-y-4">
          <VehicleOptions />
          {kind.special && <Combobox label="Nom du client" value={text.client} onChange={(client) => setText({ ...text, client })} empty="Aucun client enregistré."
            options={(clients.data ?? []).map((c) => ({ id: c.id, label: c.name, hint: c.phone }))} onPick={(c) => setText({ ...text, client: c.label })} />}
          <div className="grid gap-4 sm:grid-cols-2">
            {input(kind.special ? 'Désignation de la pièce' : 'Désignation', 'designation', { maxLength: 200, required: true })}
            {input('Marque', 'brand', { maxLength: 100 })}
            <RefsInput label="Références OEM" value={oem} onChange={setOem} />
            <RefsInput label="Références fabricant" value={manufacturer} onChange={setManufacturer} />
            <div><div className="mb-1 text-sm font-medium">{kind.special ? 'Véhicule concerné' : 'Véhicule'}</div><VehicleInput label="Véhicule" value={vehicle} onChange={setVehicle} /></div>
            {input(kind.special ? 'Quantité demandée' : 'Quantité à commander', 'quantity', { type: 'number', min: 1, step: 1, required: true })}
          </div>
          {input('Observation', 'observation', { maxLength: 1000 })}
          <ErrorText>{error}</ErrorText>
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-secondary" onClick={onClose}>Annuler</button>
            <button className="btn-primary" disabled={busy}>{o ? 'Enregistrer' : 'Ajouter à la liste'}</button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
