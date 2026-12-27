import { Download, Printer, Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api } from '../api';
import {
  can, cents, date, dateTime, money, num, parseAmount, today, useApp, useData, useDebounced, useList, uuid,
  type Client, type Money, type Page, type Product, type Sale, type Shop,
} from '../lib';
import { Dialog, ErrorText, Field, Figures, Heading, Pager, Search, Table, Title, useSubmit } from '../ui';
import { ProductPicker } from './Stock';

type Item = { product: Product; quantity: string; price: string };
export function NewSale() {
  const navigate = useNavigate();
  const [client, setClient] = useState<Client | null>(null);
  const [fresh, setFresh] = useState({ name: '', address: '', phone: '' });
  const [items, setItems] = useState<Item[]>([]);
  const [workshop, setWorkshop] = useState(false);
  const [plate, setPlate] = useState('');
  const [vin, setVin] = useState('');
  const [observation, setObservation] = useState('');
  const [discount, setDiscount] = useState('');
  const [paid, setPaid] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const requestId = useRef(uuid());
  const term = useDebounced(fresh.name.trim());
  const found = useData<Page<Client>>(!client && term ? `/clients?q=${encodeURIComponent(term)}` : null);

  const set = (id: number, v: Partial<Item>) => setItems((xs) => xs.map((x) => (x.product.id === id ? { ...x, ...v } : x)));
  const add = (p: Product) => setItems((xs) => (xs.some((x) => x.product.id === p.id)
    ? xs.map((x) => (x.product.id === p.id ? { ...x, quantity: String(Math.min(p.quantity, Number(x.quantity) + 1)) } : x))
    : [...xs, { product: p, quantity: '1', price: String(num(p.salePrice)) }]));
  const sub = cents(items.reduce((n, i) => n + (Number(i.quantity) || 0) * (parseAmount(i.price) || 0), 0));
  const total = cents(sub - (parseAmount(discount) || 0));
  const left = cents(total - (parseAmount(paid) || 0));

  const save = async () => {
    setError('');
    if (!client && !fresh.name.trim()) return setError('Choisissez un client ou saisissez son nom.');
    if (paid.trim() === '') return setError('Indiquez le montant payé (0 pour une vente à crédit).');
    setBusy(true);
    try {
      const s = await api<Sale>('POST', '/sales', {
        requestId: requestId.current, type: workshop ? 'WORKSHOP' : 'STANDARD', ...(client ? { clientId: client.id } : { client: { ...fresh, observation: '' } }),
        ...(workshop && { plate, vin }), observation, discount: parseAmount(discount), paid: parseAmount(paid), ...(left > 0 && dueDate && { dueDate }),
        lines: items.map((i) => ({ productId: i.product.id, quantity: Number(i.quantity), unitPrice: parseAmount(i.price) })),
      });
      navigate(`/factures/${s.id}?nouvelle=1`, { replace: true });
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <section>
      <Title>Nouvelle vente</Title>
      <Heading>Pièces</Heading>
      <ProductPicker onPick={add} placeholder="Désignation, référence, marque ou véhicule" />
      <div className="my-4">
        <Table rows={items.map((i) => ({ ...i, id: i.product.id }))} empty="Recherchez une pièce pour l'ajouter à la vente." columns={[
          { head: 'Désignation', cell: (i) => <div className="min-w-40"><strong>{i.product.designation}</strong> {i.product.brand}<span className="block text-sm text-slate-600">{i.product.references[0]?.value}{i.product.location && ` · ${i.product.location}`}</span></div> },
          { head: 'Quantité', cell: (i) => <><input aria-label={`Quantité de ${i.product.designation}`} type="number" min={1} max={i.product.quantity} className="input-sm w-20!" value={i.quantity} onChange={(e) => set(i.id, { quantity: e.target.value })} />
            <span className={`block text-sm ${Number(i.quantity) > i.product.quantity ? 'text-red-700' : 'text-slate-600'}`}>{i.product.quantity} en stock</span></> },
          { head: 'Prix unitaire (DA)', cell: (i) => <input aria-label={`Prix de ${i.product.designation}`} inputMode="decimal" className="input-sm w-32!" value={i.price} onChange={(e) => set(i.id, { price: e.target.value })} /> },
          { head: 'Total', num: true, cell: (i) => money((Number(i.quantity) || 0) * (parseAmount(i.price) || 0)) },
          { head: 'Retirer', cell: (i) => <button aria-label={`Retirer ${i.product.designation}`} className="text-slate-500 hover:text-red-700" onClick={() => setItems(items.filter((x) => x.product.id !== i.id))}><Trash2 size={18} /></button> },
        ]} />
      </div>

      <Heading>Client</Heading>
      {client ? (
        <p className="flex flex-wrap items-center gap-3"><strong>{client.name}</strong> {[client.phone, client.address].filter(Boolean).join(' · ')}
          {num(client.balance) > 0 && <span className="text-red-700">Doit déjà {money(client.balance)}</span>}
          <button className="link" onClick={() => setClient(null)}>Changer</button></p>
      ) : (
        <div className="max-w-3xl">
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Nom du client" value={fresh.name} onChange={(e) => setFresh({ ...fresh, name: e.target.value })} autoComplete="off" />
            <Field label="Téléphone" type="tel" value={fresh.phone} onChange={(e) => setFresh({ ...fresh, phone: e.target.value })} />
            <Field label="Adresse" value={fresh.address} onChange={(e) => setFresh({ ...fresh, address: e.target.value })} />
          </div>
          {term && found.data && (found.data.rows.length ? (
            <div className="mt-2 text-sm">Clients existants :{' '}
              {found.data.rows.slice(0, 8).map((c) => <button key={c.id} className="link mr-3" onClick={() => setClient(c)}>{c.name}{c.phone && ` (${c.phone})`}</button>)}
            </div>
          ) : <p className="mt-2 text-sm text-slate-600">Nouveau client : sa fiche sera créée avec la vente.</p>)}
        </div>
      )}

      <label className="mt-6 flex items-center gap-2"><input type="checkbox" checked={workshop} onChange={(e) => setWorkshop(e.target.checked)} /> Vente atelier</label>
      <div className="mt-3 grid max-w-3xl gap-4 sm:grid-cols-2">
        {workshop && <>
          <Field label="Matricule du véhicule" value={plate} onChange={(e) => setPlate(e.target.value)} />
          <Field label="VIN / Numéro de châssis" value={vin} onChange={(e) => setVin(e.target.value)} />
        </>}
        <div className="sm:col-span-2"><Field label="Observation" value={observation} onChange={(e) => setObservation(e.target.value)} /></div>
      </div>

      <Heading>Paiement</Heading>
      <div className="grid max-w-3xl gap-4 sm:grid-cols-3">
        <Field label="Remise (DA)" inputMode="decimal" value={discount} onChange={(e) => setDiscount(e.target.value)} />
        <div>
          <Field label="Montant payé (DA)" inputMode="decimal" value={paid} onChange={(e) => setPaid(e.target.value)} />
          <button className="link mt-1 text-sm" onClick={() => setPaid(String(total))}>Tout payer</button>
        </div>
        {left > 0 && paid !== '' && <Field label="Échéance du crédit (facultatif)" type="date" min={today()} value={dueDate} onChange={(e) => setDueDate(e.target.value)} />}
      </div>
      <div className="mt-6"><Figures items={[
        { label: 'Total à payer', value: money(total), strong: true }, { label: 'Reste à payer', value: money(left) },
      ]} /></div>
      <ErrorText>{error}</ErrorText>
      <button className="btn-primary mt-4" disabled={busy || !items.length} onClick={() => void save()}>Valider la vente</button>
    </section>
  );
}

type Row = { id: number; invoiceNo: string; date: string; client: string; type: string; plate: string | null; total: Money; paid: Money; remaining: Money; returned: Money };
export function Invoices() {
  const list = useList<Row>('/sales');
  return (
    <section>
      <Title>Factures</Title>
      <Search autoFocus value={list.q} onChange={list.setQ} placeholder="N° de facture, client, matricule ou VIN" />
      <ErrorText>{list.error}</ErrorText>
      <Table rows={list.rows} empty="Aucune facture trouvée." columns={[
        { head: 'N° facture', cell: (s) => <Link className="link font-medium" to={`/factures/${s.id}`}>{s.invoiceNo}</Link> }, { head: 'Date', cell: (s) => dateTime(s.date) },
        { head: 'Client', cell: (s) => <>{s.client}{s.type === 'WORKSHOP' && <span className="block text-sm text-slate-600">Atelier {s.plate}</span>}</> },
        { head: 'Total', num: true, cell: (s) => money(s.total) }, { head: 'Payé à la vente', num: true, cell: (s) => money(s.paid) },
        { head: 'Restant à la vente', num: true, cell: (s) => money(s.remaining) }, { head: 'Retours', num: true, cell: (s) => (num(s.returned) ? money(s.returned) : '') },
      ]} />
      <Pager {...list} />
    </section>
  );
}

export function InvoiceDetail() {
  const { user } = useApp();
  const isNew = useSearchParams()[0].has('nouvelle');
  const { data: s, error, reload } = useData<Sale>(`/sales/${useParams().id}`);
  const shop = useData<Shop>('/settings/shop');
  const [returning, setReturning] = useState(false);
  const [failure, setFailure] = useState('');
  if (!s || !shop.data) return <><ErrorText>{error || shop.error}</ErrorText>{!error && 'Chargement…'}</>;
  const output = async (format: 'A4' | 'Ticket', print: boolean) => {
    setFailure('');
    try {
      const m = await import('../documents');
      const doc = format === 'A4' ? m.invoiceA4(s, shop.data!) : m.invoiceTicket(s, shop.data!);
      if (print) await m.printPdf(doc);
      else doc.save(`${s.invoiceNo}${format === 'Ticket' ? '-ticket' : ''}.pdf`);
    } catch (e) {
      setFailure(`Impression impossible : ${(e as Error).message}`);
    }
  };
  return (
    <section>
      {isNew && <p role="status" className="mb-4 rounded-md bg-green-50 px-3 py-2 text-green-900">Vente enregistrée. <Link className="link" to="/vente">Nouvelle vente</Link></p>}
      <Title actions={<>
        <button className="btn-primary" onClick={() => void output('A4', true)}><Printer size={18} /> Imprimer A4</button>
        <button className="btn-primary" onClick={() => void output('Ticket', true)}><Printer size={18} /> Imprimer ticket</button>
        <button className="btn-secondary" onClick={() => void output('A4', false)}><Download size={18} /> PDF A4</button>
        <button className="btn-secondary" onClick={() => void output('Ticket', false)}><Download size={18} /> PDF ticket</button>
      </>}>Facture {s.invoiceNo}</Title>
      <ErrorText>{failure || error}</ErrorText>
      <p>{can(user, 'CLIENTS', 'CREDITS') ? <Link className="link font-medium" to={`/clients/${s.client.id}`}>{s.client.name}</Link> : <strong>{s.client.name}</strong>} {[s.client.phone, s.client.address].filter(Boolean).join(' · ')}</p>
      <p className="text-slate-600">{dateTime(s.date)}, par {s.user}{s.dueDate && `. Échéance : ${date(s.dueDate)}`}</p>
      {s.type === 'WORKSHOP' && <p>Vente atelier. {s.plate && `Matricule : ${s.plate}. `}{s.vin && `VIN : ${s.vin}`}</p>}
      {s.observation && <p>Observation : {s.observation}</p>}
      <div className="mt-4"><Figures items={[
        { label: 'Total', value: money(s.total), strong: true }, ...(num(s.discount) ? [{ label: 'Remise accordée', value: money(s.discount) }] : []),
        { label: 'Payé à la vente', value: money(s.paid) }, { label: 'Restant à la vente', value: money(s.remaining) },
      ]} /></div>
      <Table rows={s.lines} empty="" columns={[
        { head: 'Désignation', cell: (l) => l.designation }, { head: 'Référence', cell: (l) => l.reference },
        { head: 'Quantité', num: true, cell: (l) => (l.returned ? `${l.quantity} (${l.returned} rendue${l.returned > 1 ? 's' : ''})` : l.quantity) },
        { head: 'Prix unitaire', num: true, cell: (l) => money(l.unitPrice) }, { head: 'Total', num: true, cell: (l) => money(l.total) },
      ]} />
      {s.returns.length > 0 && <><Heading>Retours</Heading>
        <Table rows={s.returns} empty="" columns={[
          { head: 'Date', cell: (r) => dateTime(r.date) }, { head: 'Pièces', num: true, cell: (r) => r.pieces }, { head: 'Valeur', num: true, cell: (r) => money(r.amount) },
          { head: 'Remboursé', num: true, cell: (r) => money(r.refunded) }, { head: 'Motif', cell: (r) => r.reason }, { head: 'Par', cell: (r) => r.user },
        ]} /></>}
      {can(user, 'SALES') && s.lines.some((l) => l.returned < l.quantity) && <button className="btn-secondary mt-6" onClick={() => setReturning(true)}>Enregistrer un retour</button>}
      {returning && <ReturnForm sale={s} onClose={() => setReturning(false)} onSaved={() => { setReturning(false); void reload(); }} />}
    </section>
  );
}

function ReturnForm({ sale, onClose, onSaved }: { sale: Sale; onClose: () => void; onSaved: () => void }) {
  const { busy, error, onSubmit } = useSubmit(async (d) => {
    const lines = sale.lines.map((l) => ({ saleLineId: l.id, quantity: Number(d.get(`q${l.id}`) ?? 0) })).filter((l) => l.quantity);
    await api('POST', `/sales/${sale.id}/returns`, { lines, refunded: parseAmount(String(d.get('refunded'))), reason: d.get('reason') });
    onSaved();
  });
  return (
    <Dialog title={`Retour sur ${sale.invoiceNo}`} onClose={onClose}>
      <form onSubmit={onSubmit} className="space-y-4">
        {sale.lines.filter((l) => l.returned < l.quantity).map((l) => (
          <Field key={l.id} label={`${l.designation} : pièces rendues (maximum ${l.quantity - l.returned})`} name={`q${l.id}`} type="number" min={0} max={l.quantity - l.returned} defaultValue={0} />
        ))}
        <Field label="Montant remboursé en espèces (DA)" name="refunded" inputMode="decimal" defaultValue="0" />
        <p className="text-sm text-slate-600">Les pièces reviennent en stock. Leur valeur réduit d'abord la dette du client ; seul le reste peut être remboursé.</p>
        <Field label="Motif" name="reason" required />
        <ErrorText>{error}</ErrorText>
        <button className="btn-primary" disabled={busy}>Valider le retour</button>
      </form>
    </Dialog>
  );
}

export function Vehicle() {
  const [q, setQ] = useState('');
  const vin = useDebounced(q.replace(/[\s-]/g, ''), 250);
  const { data, error } = useData<Sale[]>(vin.length >= 4 ? `/sales/vehicle?vin=${encodeURIComponent(vin)}` : null);
  const rows = data?.flatMap((s) => s.lines.map((l) => ({ ...l, sale: s })));
  return (
    <section>
      <Title>Recherche par VIN</Title>
      <Search autoFocus value={q} onChange={setQ} placeholder="VIN / numéro de châssis (4 caractères minimum)" />
      <ErrorText>{error}</ErrorText>
      {vin.length >= 4 && <Table rows={rows} empty="Aucune pièce vendue pour ce véhicule." columns={[
        { head: 'Date', cell: (l) => date(l.sale.date) }, { head: 'Client', cell: (l) => l.sale.client.name },
        { head: 'Véhicule', cell: (l) => <>{l.sale.plate}<span className="block text-sm text-slate-600">{l.sale.vin}</span></> },
        { head: 'Désignation', cell: (l) => l.designation }, { head: 'Réf. OEM', cell: (l) => l.oem.join(', ') }, { head: 'Réf. de marque', cell: (l) => l.manufacturer.join(', ') },
        { head: 'Quantité', num: true, cell: (l) => l.quantity }, { head: 'Prix', num: true, cell: (l) => money(l.unitPrice) },
        { head: 'Observation', cell: (l) => l.sale.observation }, { head: 'Facture', cell: (l) => <Link className="link" to={`/factures/${l.sale.id}`}>{l.sale.invoiceNo}</Link> },
      ]} />}
    </section>
  );
}
