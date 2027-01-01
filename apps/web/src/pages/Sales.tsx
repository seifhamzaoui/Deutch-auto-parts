import { Clock, Pencil, Printer, Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api } from '../api';
import {
  can, cents, date, dateTime, fold, isoDay, money, num, parseAmount, PAYMENT_METHODS, today, useApp, useData, useDebounced, useList, uuid,
  type Client, type Money, type Product, type Sale, type SaleReturn, type Shop,
} from '../lib';
import { InvoicePrint } from '../print';
import { Combobox, Dialog, ErrorText, Field, Figures, Heading, Pager, Search, Table, Title, useSubmit } from '../ui';
import { History, ProductPicker } from './Stock';

/** « stock » : quantité vendable, y compris les pièces déjà sur la facture modifiée. */
type Item = {
  id: number; lineId?: number; productId: number; designation: string; brand: string; references: string[]; location: string; stock: number; quantity: string; price: string;
};

export function NewSale() {
  return <SaleForm />;
}
export function EditSale() {
  const { data: s, error } = useData<Sale>(`/sales/${useParams().id}`);
  if (!s) return <><ErrorText>{error}</ErrorText>{!error && 'Chargement…'}</>;
  return <SaleForm key={s.id} sale={s} />;
}

function SaleForm({ sale: s }: { sale?: Sale }) {
  const navigate = useNavigate();
  const { user } = useApp();
  const [history, setHistory] = useState<Item | null>(null);
  const clients = useData<Client[]>('/clients/all');
  const [client, setClient] = useState<Client | null>(s ? { ...s.client, observation: '' } : null);
  const [fresh, setFresh] = useState({ name: '', address: '', phone: '' });
  const [items, setItems] = useState<Item[]>(() => s?.lines.map((l) => ({
    id: l.id, lineId: l.id, productId: l.productId, designation: l.designation, brand: '', references: [...l.oem, ...l.manufacturer], location: '',
    stock: l.inStock + l.quantity, quantity: String(l.quantity), price: String(num(l.unitPrice)),
  })) ?? []);
  const [workshop, setWorkshop] = useState(s?.type === 'WORKSHOP');
  const [vin, setVin] = useState(s?.vin ?? '');
  const [observation, setObservation] = useState(s?.observation ?? '');
  const [labor, setLabor] = useState(s && num(s.labor) ? String(num(s.labor)) : '');
  const [discount, setDiscount] = useState(s && num(s.discount) ? String(num(s.discount)) : '');
  const [paid, setPaid] = useState(s ? String(num(s.paid)) : '');
  const [method, setMethod] = useState(s?.paymentMethod ?? PAYMENT_METHODS[0]);
  const [dueDate, setDueDate] = useState(s?.dueDate?.slice(0, 10) ?? '');
  const [day, setDay] = useState(s ? isoDay(s.date) : today());
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const requestId = useRef(uuid());

  const set = (id: number, v: Partial<Item>) => setItems((xs) => xs.map((x) => (x.id === id ? { ...x, ...v } : x)));
  const add = (p: Product) => setItems((xs) => (xs.some((x) => x.productId === p.id)
    ? xs.map((x) => (x.productId === p.id ? { ...x, quantity: String(Number(x.quantity) + 1) } : x))
    : [...xs, {
      id: -p.id, productId: p.id, designation: p.designation, brand: p.brand, references: p.references.map((r) => r.value), location: p.location,
      stock: p.quantity, quantity: '1', price: String(num(p.salePrice)),
    }]));
  const parts = cents(items.reduce((n, i) => n + (Number(i.quantity) || 0) * (parseAmount(i.price) || 0), 0));
  const work = workshop ? parseAmount(labor) || 0 : 0;
  const total = cents(parts - (parseAmount(discount) || 0) + work);
  const left = cents(total - (parseAmount(paid) || 0));
  const options = clients.data?.map((c) => ({ ...c, label: c.name, hint: [c.phone, c.address].filter(Boolean).join(' · ') }));
  const typed = fold(fresh.name);
  const twin = typed ? options?.find((c) => fold(c.name) === typed) : undefined;

  const save = async () => {
    setError('');
    if (!client && !fresh.name.trim()) return setError('Choisissez un client ou saisissez son nom.');
    if (paid.trim() === '') return setError('Indiquez le montant payé (0 pour une vente à crédit).');
    setBusy(true);
    try {
      const body = {
        type: workshop ? 'WORKSHOP' : 'STANDARD', ...(client ? { clientId: client.id } : { client: { ...fresh, observation: '' } }),
        ...(workshop && { vin, labor: parseAmount(labor) }), observation, discount: parseAmount(discount), paid: parseAmount(paid), paymentMethod: method,
        ...(left > 0 && dueDate && { dueDate }),
        lines: items.map((i) => ({ id: i.lineId, productId: i.productId, quantity: Number(i.quantity), unitPrice: parseAmount(i.price) })),
      };
      const r = s ? await api<Sale>('PUT', `/sales/${s.id}`, { ...body, date: day }) : await api<Sale>('POST', '/sales', { ...body, requestId: requestId.current });
      navigate(`/factures/${r.id}?${s ? 'modifiee' : 'nouvelle'}=1`, { replace: true });
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <section>
      <Title actions={s && <Link className="btn-secondary" to={`/factures/${s.id}`}>Annuler</Link>}>{s ? `Modifier la facture ${s.invoiceNo}` : 'Nouvelle vente'}</Title>
      {!!s?.returns.length && <p className="mb-4 rounded-md bg-amber-100 px-3 py-2 text-amber-900">Cette facture a un retour enregistré : ses pièces, ses prix et sa remise ne peuvent plus être modifiés.</p>}

      <Heading>1. Informations du client</Heading>
      {client ? (
        <p className="flex flex-wrap items-center gap-3"><strong>{client.name}</strong> {[client.phone, client.address].filter(Boolean).join(' · ')}
          {num(client.balance) > 0 && <span className="text-red-700">Doit déjà {money(client.balance)}</span>}
          <button className="link" onClick={() => setClient(null)}>Changer</button></p>
      ) : (
        <div className="max-w-4xl">
          <div className="grid gap-4 sm:grid-cols-3">
            <Combobox label="Nom du client" value={fresh.name} onChange={(name) => setFresh({ ...fresh, name })} options={options} onPick={setClient} empty="Aucun client enregistré." />
            <Field label="Téléphone" type="tel" value={fresh.phone} onChange={(e) => setFresh({ ...fresh, phone: e.target.value })} />
            <Field label="Adresse" value={fresh.address} onChange={(e) => setFresh({ ...fresh, address: e.target.value })} />
          </div>
          <ErrorText>{clients.error}</ErrorText>
          {twin ? <p className="mt-2 text-sm">Un client porte déjà ce nom : <button className="link" onClick={() => setClient(twin)}>choisir {twin.name}{twin.phone && ` (${twin.phone})`}</button></p>
            : typed && <p className="mt-2 text-sm text-slate-600">Nouveau client : sa fiche sera créée avec la vente.</p>}
        </div>
      )}
      {s && <div className="mt-4 max-w-xs"><Field label="Date de la facture" type="date" max={today()} value={day} onChange={(e) => e.target.value && setDay(e.target.value)} /></div>}

      <Heading>2. Articles vendus</Heading>
      <ProductPicker onPick={add} placeholder="Désignation, référence, marque ou véhicule" />
      <div className="my-4">
        <Table rows={items} empty="Recherchez une pièce pour l'ajouter à la vente." columns={[
          { head: 'Désignation', cell: (i) => <div className="min-w-40"><strong>{i.designation}</strong> {i.brand} <button type="button" aria-label={`Historique de ${i.designation}`} title="Historique" className="align-middle text-slate-500 hover:text-brand" onClick={() => setHistory(i)}><Clock size={16} /></button>{i.location && <span className="block text-sm text-slate-600">{i.location}</span>}</div> },
          { head: 'Références', cell: (i) => <ul className="min-w-28">{i.references.map((r) => <li key={r}>{r}</li>)}</ul> },
          { head: 'Quantité', cell: (i) => <><input aria-label={`Quantité de ${i.designation}`} type="number" min={1} className="input-sm w-20!" value={i.quantity} onChange={(e) => set(i.id, { quantity: e.target.value })} />
            <span className={`block text-sm ${Number(i.quantity) > i.stock ? 'text-red-700' : 'text-slate-600'}`}>{i.stock} en stock</span></> },
          { head: 'Prix de vente (DA)', cell: (i) => <input aria-label={`Prix de ${i.designation}`} inputMode="decimal" className="input-sm w-32!" value={i.price} onChange={(e) => set(i.id, { price: e.target.value })} /> },
          { head: 'Total', num: true, cell: (i) => money((Number(i.quantity) || 0) * (parseAmount(i.price) || 0)) },
          { head: 'Retirer', cell: (i) => <button aria-label={`Retirer ${i.designation}`} className="text-slate-500 hover:text-red-700" onClick={() => setItems(items.filter((x) => x.id !== i.id))}><Trash2 size={18} /></button> },
        ]} />
      </div>
      <label className="flex items-center gap-2"><input type="checkbox" checked={workshop} onChange={(e) => setWorkshop(e.target.checked)} /> Vente atelier</label>
      <div className="mt-3 grid max-w-4xl gap-4 sm:grid-cols-3">
        {workshop && <>
          <Field label="VIN (facultatif)" value={vin} onChange={(e) => setVin(e.target.value)} />
          <Field label="Montant de la main-d'œuvre" inputMode="decimal" value={labor} onChange={(e) => setLabor(e.target.value)} />
        </>}
        <Field label="Observation" value={observation} onChange={(e) => setObservation(e.target.value)} />
      </div>

      <Heading>3. Paiement</Heading>
      <Figures items={[
        ...(work ? [{ label: 'Total des pièces', value: money(total - work) }, { label: "Main-d'œuvre", value: money(work) }] : []),
        { label: 'Montant total de la facture', value: money(total), strong: true }, { label: 'Reste à payer', value: money(left) },
      ]} />
      <div className="grid max-w-4xl gap-4 sm:grid-cols-4">
        <Field label="Remise (DA)" inputMode="decimal" value={discount} onChange={(e) => setDiscount(e.target.value)} />
        <div>
          <Field label="Montant payé (DA)" inputMode="decimal" value={paid} onChange={(e) => setPaid(e.target.value)} />
          <button className="link mt-1 text-sm" onClick={() => setPaid(String(total))}>Tout payer</button>
        </div>
        <label className="block"><span className="mb-1 block text-sm font-medium">Mode de paiement</span>
          <select className="input" value={method} onChange={(e) => setMethod(e.target.value)}>{PAYMENT_METHODS.map((m) => <option key={m}>{m}</option>)}</select></label>
        {left > 0 && paid !== '' && <Field label="Échéance (facultatif)" type="date" min={s ? undefined : today()} value={dueDate} onChange={(e) => setDueDate(e.target.value)} />}
      </div>
      <div className="mt-4"><ErrorText>{error}</ErrorText></div>
      <button className="btn-primary mt-4" disabled={busy || !items.length} onClick={() => void save()}>{s ? 'Enregistrer les modifications' : 'Valider la vente'}</button>
      {history && <History product={{ id: history.productId, designation: history.designation }} costs={can(user, 'PURCHASE_PRICES_VIEW', 'PURCHASES')} onClose={() => setHistory(null)} />}
    </section>
  );
}

type Row = { id: number; invoiceNo: string; date: string; client: string; type: string; plate: string | null; observation: string; total: Money; paid: Money; remaining: Money; returned: Money };
export function Invoices() {
  const { user } = useApp();
  const list = useList<Row>('/sales');
  return (
    <section>
      <Title>Factures</Title>
      <Search autoFocus value={list.q} onChange={list.setQ} placeholder="N° de facture, client, matricule ou VIN" />
      <ErrorText>{list.error}</ErrorText>
      <Table rows={list.rows} empty="Aucune facture trouvée." columns={[
        { head: 'N° facture', cell: (s) => <Link className="link font-medium whitespace-nowrap" to={`/factures/${s.id}`}>{s.invoiceNo}</Link> }, { head: 'Date', cell: (s) => dateTime(s.date) },
        { head: 'Client', cell: (s) => <>{s.client}{s.type === 'WORKSHOP' && <span className="block text-sm text-slate-600">Atelier {s.plate}</span>}</> },
        { head: 'Observation', cell: (s) => s.observation }, { head: 'Total', num: true, cell: (s) => money(s.total) }, { head: 'Payé', num: true, cell: (s) => money(s.paid) },
        { head: 'À payer', num: true, cell: (s) => <strong>{money(s.remaining)}</strong> }, { head: 'Retours', num: true, cell: (s) => (num(s.returned) ? money(s.returned) : '') },
        ...(can(user, 'SALES') ? [{ head: 'Action', cell: (s: Row) => <Link className="inline-flex items-center gap-1 text-brand hover:underline" to={`/factures/${s.id}/modifier`} aria-label={`Modifier ${s.invoiceNo}`}><Pencil size={16} /> Modifier</Link> }] : []),
      ]} />
      <Pager {...list} />
    </section>
  );
}

export function InvoiceDetail() {
  const { user } = useApp();
  const [params] = useSearchParams();
  const { data: s, error, reload } = useData<Sale>(`/sales/${useParams().id}`);
  const shop = useData<Shop>('/settings/shop');
  const [returning, setReturning] = useState<'new' | SaleReturn | null>(null);
  const [printing, setPrinting] = useState<'A4' | 'ticket' | null>(null);
  if (!s || !shop.data) return <><ErrorText>{error || shop.error}</ErrorText>{!error && 'Chargement…'}</>;
  return (
    <section>
      {params.has('modifiee') && <p role="status" className="mb-4 rounded-md bg-green-50 px-3 py-2 text-green-900">Facture modifiée. Le stock et les comptes sont à jour.</p>}
      {params.has('nouvelle') && <p role="status" className="mb-4 rounded-md bg-green-50 px-3 py-2 text-green-900">Vente enregistrée. <Link className="link" to="/vente">Nouvelle vente</Link></p>}
      <Title actions={<>
        <button className="btn-primary" onClick={() => setPrinting('A4')}><Printer size={18} /> Imprimer A4</button>
        <button className="btn-primary" onClick={() => setPrinting('ticket')}><Printer size={18} /> Imprimer ticket</button>
        {can(user, 'SALES') && <Link className="btn-secondary" to={`/factures/${s.id}/modifier`}><Pencil size={18} /> Modifier</Link>}
      </>}>Facture {s.invoiceNo}</Title>
      <ErrorText>{error}</ErrorText>
      <p>{can(user, 'CLIENTS', 'CREDITS') ? <Link className="link font-medium" to={`/clients/${s.client.id}`}>{s.client.name}</Link> : <strong>{s.client.name}</strong>} {[s.client.phone, s.client.address].filter(Boolean).join(' · ')}</p>
      <p className="text-slate-600">{dateTime(s.date)}, par {s.user}{s.dueDate && `. Échéance : ${date(s.dueDate)}`}</p>
      {s.type === 'WORKSHOP' && <p>Vente atelier. {s.plate && `Matricule : ${s.plate}. `}{s.vin && `VIN : ${s.vin}`}</p>}
      {s.observation && <p>Observation : {s.observation}</p>}
      <div className="mt-4"><Figures items={[
        { label: 'Total', value: money(s.total), strong: true }, ...(num(s.labor) ? [{ label: "Dont main-d'œuvre", value: money(s.labor) }] : []), ...(num(s.discount) ? [{ label: 'Remise accordée', value: money(s.discount) }] : []),
        { label: `Payé à la vente (${s.paymentMethod})`, value: money(s.paid) }, { label: 'Restant à la vente', value: money(s.remaining) },
        ...(num(s.due) !== num(s.remaining) ? [{ label: 'Reste à payer à ce jour', value: money(s.due), strong: true }] : []),
      ]} /></div>
      <Table rows={s.lines} empty="" columns={[
        { head: 'Désignation', cell: (l) => l.designation }, { head: 'Réf. OEM', cell: (l) => l.oem.join(', ') }, { head: 'Réf. de marque', cell: (l) => l.manufacturer.join(', ') },
        { head: 'Quantité', num: true, cell: (l) => (l.returned ? `${l.quantity} (${l.returned} rendue${l.returned > 1 ? 's' : ''})` : l.quantity) },
        { head: 'Prix unitaire', num: true, cell: (l) => money(l.unitPrice) }, { head: 'Total', num: true, cell: (l) => money(l.total) },
      ]} />
      {s.returns.length > 0 && <><Heading>Pièces rendues</Heading>
        <Table rows={s.returns} empty="" columns={[
          { head: 'Date', cell: (r) => dateTime(r.date) }, { head: 'Pièces', num: true, cell: (r) => r.pieces }, { head: 'Valeur', num: true, cell: (r) => money(r.amount) },
          { head: 'Remboursé', num: true, cell: (r) => money(r.refunded) }, { head: 'Motif', cell: (r) => r.reason }, { head: 'Par', cell: (r) => r.user },
          ...(can(user, 'SALES') ? [{ head: 'Action', cell: (r: SaleReturn) => <button className="link inline-flex items-center gap-1" onClick={() => setReturning(r)}><Pencil size={16} /> Modifier</button> }] : []),
        ]} /></>}
      {can(user, 'SALES') && s.lines.some((l) => l.returned < l.quantity) && <button className="btn-secondary mt-6" onClick={() => setReturning('new')}>Enregistrer un retour</button>}
      {printing && <InvoicePrint sale={s} shop={shop.data} format={printing} onClose={() => setPrinting(null)} />}
      {returning && <ReturnForm sale={s} old={returning === 'new' ? undefined : returning} onClose={() => setReturning(null)} onSaved={() => { setReturning(null); void reload(); }} />}
    </section>
  );
}

function ReturnForm({ sale, old, onClose, onSaved }: { sale: Sale; old?: SaleReturn; onClose: () => void; onSaved: () => void }) {
  const { busy, error, onSubmit } = useSubmit(async (d) => {
    const lines = sale.lines.map((l) => ({ saleLineId: l.id, quantity: Number(d.get(`q${l.id}`) ?? 0) })).filter((l) => l.quantity);
    await api(old ? 'PUT' : 'POST', `/sales/${sale.id}/returns${old ? `/${old.id}` : ''}`, { lines, refunded: parseAmount(String(d.get('refunded'))), reason: d.get('reason') });
    onSaved();
  });
  const had = (id: number) => old?.lines.find((l) => l.saleLineId === id)?.quantity ?? 0;
  const max = (l: Sale['lines'][number]) => l.quantity - l.returned + had(l.id);
  return (
    <Dialog title={`${old ? 'Modifier le retour' : 'Retour'} sur ${sale.invoiceNo}`} onClose={onClose}>
      <form onSubmit={onSubmit} className="space-y-4">
        {sale.lines.filter((l) => max(l) > 0).map((l) => (
          <Field key={l.id} label={`${l.designation} : pièces rendues (maximum ${max(l)})`} name={`q${l.id}`} type="number" min={0} max={max(l)} defaultValue={had(l.id)} />
        ))}
        <Field label="Montant remboursé en espèces (DA)" name="refunded" inputMode="decimal" defaultValue={num(old?.refunded)} />
        <p className="text-sm text-slate-600">Les pièces reviennent en stock. Leur valeur réduit d'abord la dette du client ; seul le reste peut être remboursé.</p>
        <Field label="Motif" name="reason" defaultValue={old?.reason} required />
        <ErrorText>{error}</ErrorText>
        <button className="btn-primary" disabled={busy}>{old ? 'Enregistrer les modifications' : 'Valider le retour'}</button>
      </form>
    </Dialog>
  );
}

export function Vehicle() {
  const [q, setQ] = useState('');
  const vin = useDebounced(q.replace(/[\s-]/g, ''), 250);
  const { data, error } = useData<{ vin: string; invoices: number; last: string }[]>(vin.length >= 4 ? `/sales/vehicles?vin=${encodeURIComponent(vin)}` : null);
  return (
    <section>
      <Title>Recherche par VIN</Title>
      <Search autoFocus value={q} onChange={setQ} placeholder="VIN / numéro de châssis (4 caractères minimum)" />
      <ErrorText>{error}</ErrorText>
      {vin.length >= 4 && <Table rows={data?.map((v) => ({ ...v, id: v.vin }))} empty="Aucune facture pour ce véhicule." columns={[
        { head: 'VIN', cell: (v) => <Link className="link font-medium" to={`/vehicule/${encodeURIComponent(v.vin)}`}>{v.vin}</Link> },
        { head: 'Factures', num: true, cell: (v) => v.invoices }, { head: 'Dernière facture', cell: (v) => date(v.last) },
      ]} />}
    </section>
  );
}

/** Dossier d'un véhicule : ses factures, chacune avec son propre contenu et ses propres montants. */
export function VehicleFile() {
  const { vin } = useParams();
  const { data, error } = useData<Sale[]>(`/sales/vehicle/${encodeURIComponent(vin!)}`);
  return (
    <section>
      <Title actions={<Link className="btn-secondary" to="/vehicule">Nouvelle recherche</Link>}>VIN : {vin}</Title>
      <ErrorText>{error}</ErrorText>
      {data?.map((s) => (
        <article key={s.id} className="mb-8">
          <Heading><Link className="link" to={`/factures/${s.id}`}>{s.invoiceNo}</Link> du {date(s.date)}</Heading>
          <p>{s.client.name}{s.observation && `. Observation : ${s.observation}`}</p>
          <p className="mb-2">Total : <strong>{money(s.total)}</strong>{num(s.labor) > 0 && `, dont main-d'œuvre ${money(s.labor)}`}</p>
          <Table rows={s.lines} empty="" columns={[
            { head: 'Désignation', cell: (l) => l.designation }, { head: 'Référence', cell: (l) => l.reference }, { head: 'Quantité', num: true, cell: (l) => l.quantity },
            { head: 'Prix unitaire', num: true, cell: (l) => money(l.unitPrice) }, { head: 'Total', num: true, cell: (l) => money(l.total) },
          ]} />
        </article>
      ))}
    </section>
  );
}
