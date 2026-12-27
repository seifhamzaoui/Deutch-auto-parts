import { FileUp, Plus, Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from '../api';
import { cents, date, dateTime, money, normRef, num, parseAmount, useData, useList, uuid, type Money, type Product, type Reference } from '../lib';
import { ErrorText, Field, Figures, Pager, Search, Table, Title } from '../ui';
import { ProductPicker, References } from './Stock';

type Row = { id: number; date: string; supplier: string; supplierInvoice: string | null; user: string; transportTotal: Money; pieces: number; total: Money };
export function Purchases() {
  const list = useList<Row>('/purchases');
  return (
    <section>
      <Title actions={<Link className="btn-primary" to="/achats/nouveau"><Plus size={18} /> Nouvel achat</Link>}>Achats et arrivages</Title>
      <Search value={list.q} onChange={list.setQ} placeholder="Fournisseur ou numéro de facture" />
      <ErrorText>{list.error}</ErrorText>
      <Table rows={list.rows} empty="Aucun achat trouvé." columns={[
        { head: 'Date', cell: (r) => <Link className="link" to={`/achats/${r.id}`}>{dateTime(r.date)}</Link> },
        { head: 'Fournisseur', cell: (r) => r.supplier }, { head: 'Facture fournisseur', cell: (r) => r.supplierInvoice }, { head: 'Par', cell: (r) => r.user },
        { head: 'Pièces', num: true, cell: (r) => r.pieces }, { head: 'Transport', num: true, cell: (r) => money(r.transportTotal) },
        { head: 'Total achat', num: true, cell: (r) => money(r.total) },
      ]} />
      <Pager {...list} />
    </section>
  );
}

type Detail = {
  id: number; date: string; supplier: string; supplierInvoice: string | null; user: string; transportTotal: Money; transportUnallocated: Money;
  lines: { id: number; designation: string; brand: string; quantity: number; unitPrice: Money; unitTransport: Money; finalUnitPrice: Money; salePrice: Money }[];
};
export function PurchaseDetail() {
  const { data: d, error } = useData<Detail>(`/purchases/${useParams().id}`);
  if (!d) return <><ErrorText>{error}</ErrorText>{!error && 'Chargement…'}</>;
  return (
    <section>
      <Title>Achat du {date(d.date)}, {d.supplier}</Title>
      <p className="mb-4 text-slate-600">Enregistré par {d.user}{d.supplierInvoice && `. Facture fournisseur ${d.supplierInvoice}`}</p>
      <Figures items={[
        { label: 'Total des pièces', value: money(d.lines.reduce((n, l) => n + num(l.unitPrice) * l.quantity, 0)), strong: true },
        { label: 'Transport', value: money(d.transportTotal) },
        ...(num(d.transportUnallocated) ? [{ label: 'Transport non attribué', value: money(d.transportUnallocated) }] : []),
      ]} />
      <Table rows={d.lines} empty="" columns={[
        { head: 'Désignation', cell: (l) => l.designation }, { head: 'Marque', cell: (l) => l.brand }, { head: 'Quantité', num: true, cell: (l) => l.quantity },
        { head: "Prix d'achat", num: true, cell: (l) => money(l.unitPrice) }, { head: 'Transport / pièce', num: true, cell: (l) => money(l.unitTransport) },
        { head: 'Achat final', num: true, cell: (l) => <strong>{money(l.finalUnitPrice)}</strong> }, { head: 'Prix de vente', num: true, cell: (l) => money(l.salePrice) },
      ]} />
    </section>
  );
}

type Line = {
  key: string; productId?: number; designation: string; compatibleVehicles: string; brand: string; references: Reference[]; quantity: string;
  unitPrice: string; salePrice: string; location: string; known?: Product; choices?: Product[]; check?: boolean;
};
const empty = (): Line => ({
  key: uuid(), designation: '', compatibleVehicles: '', brand: '', references: [{ type: 'OEM', value: '' }, { type: 'MANUFACTURER', value: '' }],
  quantity: '1', unitPrice: '', salePrice: '', location: '',
});
/** Rattache une ligne à une fiche existante : seules les nouvelles références sont ajoutées. */
const attach = (l: Line, p: Product): Line => ({
  ...l, productId: p.id, known: p, choices: undefined, designation: p.designation, compatibleVehicles: p.compatibleVehicles, brand: p.brand,
  references: [...p.references, ...l.references.filter((r) => r.value.trim() && !p.references.some((x) => normRef(x.value) === normRef(r.value)))],
  location: p.location, salePrice: l.salePrice || String(num(p.salePrice)), unitPrice: l.unitPrice || String(num(p.purchasePrice)),
});

export function NewPurchase() {
  const navigate = useNavigate();
  const suppliers = useData<string[]>('/purchases/suppliers');
  const [supplier, setSupplier] = useState('');
  const [supplierInvoice, setInvoice] = useState('');
  const [lines, setLines] = useState<Line[]>([]);
  const [hasTransport, setHasTransport] = useState(false);
  const [transport, setTransport] = useState('');
  const [status, setStatus] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const requestId = useRef(uuid());
  const file = useRef<HTMLInputElement>(null);
  const set = (key: string, v: Partial<Line>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...v } : l)));

  const importPdf = async (f: File) => {
    setError(''); setNotice(''); setBusy(true);
    try {
      const { readInvoice } = await import('../pdf');
      const r = await readInvoice(f, setStatus);
      if (!r.lines.length) throw new Error("Aucune ligne de pièce reconnue dans ce PDF. Saisissez l'achat à la main.");
      setStatus('Comparaison avec le stock…');
      const matches = await api<(Product & { matched: string[] })[]>('POST', '/products/match', { references: r.lines.map((l) => l.reference.slice(0, 80)).filter(Boolean) });
      const added = r.lines.map((l): Line => {
        const line: Line = {
          ...empty(), designation: l.designation.slice(0, 200), brand: l.brand.slice(0, 100), check: l.check,
          references: l.reference ? [{ type: 'MANUFACTURER', value: l.reference.slice(0, 80) }] : [],
          quantity: l.quantity === null ? '' : String(l.quantity), unitPrice: l.unitPrice === null ? '' : String(l.unitPrice),
        };
        const found = l.reference ? matches.filter((p) => p.matched.includes(normRef(l.reference))) : [];
        const same = found.filter((p) => l.brand && p.brand.toLowerCase() === l.brand.toLowerCase());
        const one = same.length === 1 ? same[0] : found.length === 1 && !l.brand ? found[0] : null;
        return one ? attach(line, one) : { ...line, choices: found.length ? found : undefined };
      });
      setLines((ls) => [...ls, ...added]);
      if (r.invoiceNo) setInvoice((v) => v || r.invoiceNo);
      const checks = added.filter((l) => l.check).length;
      setNotice(`${added.length} ligne(s) lue(s)${r.scanned ? ' par reconnaissance de texte (document scanné)' : ''}, dont ${added.filter((l) => l.known).length} déjà en stock. ` +
        `${checks ? `${checks} ligne(s) à vérifier en priorité. ` : ''}Vérifiez le tableau : le stock ne change qu'après validation.`);
    } catch (e) {
      setError((e as Error).message);
    }
    setStatus(''); setBusy(false);
  };

  // Même règle que le serveur : pièces à 600 DA ou moins exclues, division par le nombre de pièces éligibles
  const total = hasTransport ? parseAmount(transport) : 0;
  const eligible = lines.filter((l) => parseAmount(l.unitPrice) > 600).reduce((n, l) => n + (Number(l.quantity) || 0), 0);
  const unit = eligible && total > 0 ? Math.floor(cents(total) * 100 / eligible + 1e-6) / 100 : 0;
  const pieces = lines.reduce((n, l) => n + parseAmount(l.unitPrice || '0') * (Number(l.quantity) || 0), 0);

  const save = async () => {
    setError(''); setBusy(true);
    try {
      const r = await api<{ id: number }>('POST', '/purchases', {
        requestId: requestId.current, supplier, supplierInvoice, transportTotal: total,
        lines: lines.map((l) => ({
          productId: l.productId, designation: l.designation, compatibleVehicles: l.compatibleVehicles, brand: l.brand, location: l.location,
          references: l.references.filter((x) => x.value.trim()), quantity: Number(l.quantity), unitPrice: parseAmount(l.unitPrice), salePrice: parseAmount(l.salePrice),
        })),
      });
      navigate(`/achats/${r.id}`, { replace: true });
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <section>
      <Title actions={<>
        <input ref={file} type="file" accept="application/pdf" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void importPdf(f); }} />
        <button className="btn-secondary" disabled={busy} onClick={() => file.current?.click()}><FileUp size={18} /> Importer une facture</button>
      </>}>Nouvel achat</Title>
      <div className="mb-6 grid max-w-3xl gap-4 sm:grid-cols-2">
        <Field label="Fournisseur" list="suppliers" value={supplier} onChange={(e) => setSupplier(e.target.value)} />
        <datalist id="suppliers">{suppliers.data?.map((s) => <option key={s} value={s} />)}</datalist>
        <Field label="N° de facture fournisseur (facultatif)" value={supplierInvoice} onChange={(e) => setInvoice(e.target.value)} />
      </div>
      {status && <p role="status" className="mb-4">{status}</p>}
      {notice && <p role="status" className="mb-4 rounded-md bg-green-50 px-3 py-2 text-green-900">{notice}</p>}

      <ol className="mb-4 divide-y divide-slate-300 border-y border-slate-300">
        {lines.map((l, i) => (
          <li key={l.key} className={`space-y-3 py-5 ${l.check ? 'bg-amber-50' : ''}`}>
            <div className="flex flex-wrap items-center gap-3">
              <strong>{i + 1}. {l.known ? l.known.designation : l.designation || 'Pièce'}</strong>
              <span className={`text-sm ${l.known ? 'text-accent' : 'text-slate-600'}`}>{l.known ? `Déjà en stock (${l.known.quantity})` : 'Nouvelle fiche'}</span>
              {l.check && <span className="text-sm text-amber-900">Lecture incertaine : vérifiez cette ligne</span>}
              {l.known && <button className="link text-sm" onClick={() => set(l.key, { productId: undefined, known: undefined })}>Créer plutôt une nouvelle fiche</button>}
              <button aria-label={`Supprimer la ligne ${i + 1}`} className="ml-auto text-slate-500 hover:text-red-700" onClick={() => setLines(lines.filter((x) => x.key !== l.key))}><Trash2 size={18} /></button>
            </div>
            {l.choices && (
              <div className="text-sm">Cette référence existe déjà. Même pièce ?{' '}
                {l.choices.map((p) => <button key={p.id} className="link mr-3" onClick={() => setLines((ls) => ls.map((x) => (x.key === l.key ? attach(x, p) : x)))}>{p.designation} {p.brand}</button>)}
              </div>
            )}
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {!l.known && <>
                <Field label="Désignation" value={l.designation} onChange={(e) => set(l.key, { designation: e.target.value })} />
                <Field label="Véhicules compatibles" value={l.compatibleVehicles} onChange={(e) => set(l.key, { compatibleVehicles: e.target.value })} />
                <Field label="Marque" value={l.brand} onChange={(e) => set(l.key, { brand: e.target.value })} />
              </>}
              <Field label="Emplacement" value={l.location} onChange={(e) => set(l.key, { location: e.target.value })} />
              <Field label="Quantité" type="number" min={1} step={1} value={l.quantity} onChange={(e) => set(l.key, { quantity: e.target.value, check: false })} />
              <Field label="Prix d'achat unitaire (DA)" inputMode="decimal" value={l.unitPrice} onChange={(e) => set(l.key, { unitPrice: e.target.value, check: false })} />
              <Field label="Prix de vente unitaire (DA)" inputMode="decimal" value={l.salePrice} onChange={(e) => set(l.key, { salePrice: e.target.value })} />
              <div className="self-end pb-2 text-sm text-slate-600">
                Achat final : <strong className="text-slate-800">{money(parseAmount(l.unitPrice) + (parseAmount(l.unitPrice) > 600 ? unit : 0) || 0)}</strong>
              </div>
            </div>
            <div className="max-w-xl"><References value={l.references} onChange={(references) => set(l.key, { references })} /></div>
          </li>
        ))}
      </ol>
      <div className="mb-8 space-y-2">
        <ProductPicker allowEmpty placeholder="Ajouter une pièce déjà en stock" onPick={(p) => setLines([...lines, attach({ ...empty(), references: [] }, p)])} />
        <button className="btn-secondary" onClick={() => setLines([...lines, empty()])}><Plus size={18} /> Ajouter une nouvelle pièce</button>
      </div>

      <fieldset className="mb-6">
        <legend className="mb-2 font-medium">Des frais de transport ont-ils été payés ?</legend>
        <div className="flex gap-6">
          <label className="flex items-center gap-2"><input type="radio" checked={!hasTransport} onChange={() => setHasTransport(false)} /> Non</label>
          <label className="flex items-center gap-2"><input type="radio" checked={hasTransport} onChange={() => setHasTransport(true)} /> Oui</label>
        </div>
        {hasTransport && (
          <div className="mt-3 max-w-sm space-y-2">
            <Field label="Montant total du transport (DA)" inputMode="decimal" value={transport} onChange={(e) => setTransport(e.target.value)} />
            {total > 0 && (eligible
              ? <p className="text-sm">{money(total)} ÷ {eligible} pièces éligibles = <strong>{money(unit)} par pièce</strong>. Les pièces à 600 DA ou moins sont exclues.</p>
              : <p className="text-sm text-amber-900">Aucune pièce ne dépasse 600 DA : {money(total)} de transport ne seront attribués à aucune pièce.</p>)}
          </div>
        )}
      </fieldset>
      <Figures items={[{ label: 'Total des pièces', value: money(pieces || 0), strong: true }, { label: 'Total avec transport', value: money((pieces || 0) + (total || 0)) }]} />
      <ErrorText>{error}</ErrorText>
      <button className="btn-primary mt-4" disabled={busy || !lines.length} onClick={() => void save()}>Valider l'arrivage</button>
    </section>
  );
}
