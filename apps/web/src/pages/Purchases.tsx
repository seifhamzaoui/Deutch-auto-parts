import { FileUp, Pencil, Plus, Printer, Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { cents, date, dateTime, money, normRef, num, parseAmount, useData, useList, uuid, type Money, type Product, type Reference } from '../lib';
import { PrintDialog } from '../print';
import { Combobox, Dialog, ErrorText, Field, Figures, Heading, Pager, Search, Table, Title, useSubmit } from '../ui';
import { fromLines, toLines, VehicleInput, VehicleList, VehicleOptions } from '../vehicles';
import { ProductPicker } from './Stock';

type Supplier = { id: number; name: string; invoices: number; pieces: number; total: Money; last: string | null; paid: Money; balance: Money };
/** Un fournisseur par ligne ; ses factures sont dans sa fiche. */
export function Purchases() {
  const list = useList<Supplier>('/purchases/by-supplier');
  const debt = useData<{ total: Money }>('/purchases/debt');
  return (
    <section>
      <Title actions={<Link className="btn-primary" to="/achats/nouveau"><Plus size={18} /> Nouvel achat</Link>}>Achats et arrivages</Title>
      {debt.data && <Figures items={[{ label: 'Dettes fournisseurs', value: money(debt.data.total), strong: true }]} />}
      <Search value={list.q} onChange={list.setQ} placeholder="Fournisseur ou numéro de facture" />
      <ErrorText>{list.error}</ErrorText>
      <Table rows={list.rows} empty="Aucun fournisseur trouvé." columns={[
        { head: 'Fournisseur', cell: (r) => <Link className="link font-medium" to={`/achats/fournisseur/${r.id}`}>{r.name}</Link> },
        { head: 'Factures', num: true, cell: (r) => r.invoices }, { head: 'Pièces', num: true, cell: (r) => r.pieces },
        { head: 'Total des achats', num: true, cell: (r) => money(r.total) }, { head: 'Payé', num: true, cell: (r) => money(r.paid) },
        { head: 'Reste à payer', num: true, cell: (r) => <strong>{money(r.balance)}</strong> }, { head: 'Dernier achat', cell: (r) => date(r.last) },
      ]} />
      <Pager {...list} />
    </section>
  );
}

type Row = { id: number; date: string; supplierInvoice: string | null; user: string; transportTotal: Money; pieces: number; total: Money; settlement: string; paid: Money; remaining: Money };
type SupplierPayment = { id: number; date: string; amount: Money; observation: string; user: string; purchaseId: number | null; invoiceNo: string | null };
export function SupplierDetail() {
  const { id } = useParams();
  const supplier = useData<Supplier & { payments: SupplierPayment[] }>(`/purchases/suppliers/${id}`);
  const [paying, setPaying] = useState(false);
  const [failure, setFailure] = useState('');
  const list = useList<Row>(`/purchases?supplier=${id}`);
  const s = supplier.data;
  if (!s) return <><ErrorText>{supplier.error}</ErrorText>{supplier.error ? <Link className="link" to="/achats">Retour aux achats</Link> : 'Chargement…'}</>;
  return (
    <section>
      <Title actions={<>
        <Link className="btn-secondary" to="/achats">Tous les fournisseurs</Link>
        {num(s.balance) > 0 && <button className="btn-primary" onClick={() => setPaying(true)}>Ajouter un règlement</button>}
      </>}>{s.name}</Title>
      <Figures items={[
        { label: num(s.balance) < 0 ? 'Avoir chez ce fournisseur' : 'Dette envers ce fournisseur', value: money(Math.abs(num(s.balance))), strong: true },
        { label: 'Total des achats', value: money(s.total) }, { label: 'Total payé', value: money(s.paid) }, { label: 'Factures', value: s.invoices }, { label: 'Pièces achetées', value: s.pieces },
        { label: 'Dernier achat', value: date(s.last) },
      ]} />
      <Search value={list.q} onChange={list.setQ} placeholder="Numéro de facture" />
      <ErrorText>{list.error}</ErrorText>
      <Table rows={list.rows} empty="Aucune facture trouvée." columns={[
        { head: 'Date', cell: (r) => <Link className="link" to={`/achats/${r.id}`}>{dateTime(r.date)}</Link> },
        { head: 'Facture fournisseur', cell: (r) => r.supplierInvoice }, { head: 'Par', cell: (r) => r.user },
        { head: 'Pièces', num: true, cell: (r) => r.pieces }, { head: 'Transport', num: true, cell: (r) => money(r.transportTotal) },
        { head: 'Total achat', num: true, cell: (r) => money(r.total) }, { head: 'Règlement', cell: (r) => r.settlement },
        { head: 'Payé', num: true, cell: (r) => money(r.paid) }, { head: 'Reste à payer', num: true, cell: (r) => <strong>{money(r.remaining)}</strong> },
        { head: 'Actions', cell: (r) => <Actions id={r.id} className="link inline-flex items-center gap-1" onDeleted={() => { void list.reload(); void supplier.reload(); }} /> },
      ]} />
      <Pager {...list} />
      <Heading>Règlements versés après l'achat</Heading>
      <ErrorText>{failure}</ErrorText>
      <Table rows={s.payments} empty="Aucun règlement." columns={[
        { head: 'Date', cell: (p) => date(p.date) }, { head: 'Montant', num: true, cell: (p) => <strong>{money(p.amount)}</strong> },
        { head: 'Facture', cell: (p) => (p.purchaseId ? <Link className="link" to={`/achats/${p.purchaseId}`}>{p.invoiceNo ?? `Achat ${p.purchaseId}`}</Link> : 'Général') },
        { head: 'Observation', cell: (p) => p.observation }, { head: 'Par', cell: (p) => p.user },
        { head: 'Action', cell: (p) => <button className="link inline-flex items-center gap-1" onClick={async () => {
          if (!confirm(`Annuler le règlement de ${money(p.amount)} du ${date(p.date)} ? La dette envers ce fournisseur augmentera d'autant.`)) return;
          try { await api('DELETE', `/purchases/payments/${p.id}`); setFailure(''); } catch (e) { setFailure((e as Error).message); }
          void supplier.reload(); void list.reload();
        }}><Trash2 size={16} /> Annuler</button> },
      ]} />
      {paying && <SupplierPay supplier={s} onClose={() => setPaying(false)} onSaved={() => { setPaying(false); void supplier.reload(); void list.reload(); }} />}
    </section>
  );
}

function SupplierPay({ supplier: s, onClose, onSaved }: { supplier: Supplier; onClose: () => void; onSaved: () => void }) {
  const purchases = useData<{ rows: Row[] }>(`/purchases?supplier=${s.id}&unpaid=1`);
  const requestId = useRef(uuid());
  const { busy, error, onSubmit } = useSubmit(async (d) => {
    await api('POST', `/purchases/suppliers/${s.id}/payments`, {
      requestId: requestId.current, amount: parseAmount(String(d.get('amount'))), observation: d.get('observation'), ...(d.get('purchase') && { purchaseId: Number(d.get('purchase')) }),
    });
    onSaved();
  });
  return (
    <Dialog title={`Règlement à ${s.name}`} onClose={onClose}>
      <form onSubmit={onSubmit} className="space-y-4">
        <p>Dette envers ce fournisseur : <strong>{money(s.balance)}</strong></p>
        <label className="block"><span className="mb-1 block text-sm font-medium">Facture concernée</span>
          <select className="input" name="purchase">
            <option value="">Aucune en particulier (règlement général)</option>
            {purchases.data?.rows.map((r) => <option key={r.id} value={r.id}>{r.supplierInvoice || `Achat ${r.id}`} du {date(r.date)}, reste {money(r.remaining)}</option>)}
          </select></label>
        <Field label="Montant versé (DA)" name="amount" inputMode="decimal" required />
        <Field label="Observation" name="observation" maxLength={500} />
        <p className="text-sm text-slate-600">Ce règlement ne touche pas la caisse du Journal. S'il est pris dans la caisse, ajoutez aussi une sortie de caisse.</p>
        <ErrorText>{error || purchases.error}</ErrorText>
        <button className="btn-primary" disabled={busy}>Enregistrer le règlement</button>
      </form>
    </Dialog>
  );
}

/** Modifier, supprimer ou imprimer une facture d'achat, depuis la liste ou son détail. */
function Actions({ id, className, onDeleted }: { id: number; className: string; onDeleted: () => void }) {
  const [doc, setDoc] = useState<Detail | null>(null);
  const [error, setError] = useState('');
  const run = async (action: () => Promise<void>) => {
    setError('');
    try { await action(); } catch (e) { setError((e as Error).message); }
  };
  return (
    <>
      <span className="flex flex-wrap gap-x-4 gap-y-1">
        <Link className={className} to={`/achats/${id}/modifier`}><Pencil size={16} /> Modifier</Link>
        <button className={className} onClick={() => void run(async () => {
          if (!confirm('Supprimer cette facture d’achat ? Ses pièces seront retirées du stock, qui peut devenir négatif, et les prix de revient recalculés.')) return;
          await api('DELETE', `/purchases/${id}`);
          onDeleted();
        })}><Trash2 size={16} /> Supprimer</button>
        <button className={className} onClick={() => void run(async () => setDoc(await api<Detail>('GET', `/purchases/${id}`)))}><Printer size={16} /> Imprimer</button>
      </span>
      {error && <div className="mt-2 max-w-md whitespace-normal"><ErrorText>{error}</ErrorText></div>}
      {doc && <PrintDialog title={`Achat n° ${id}`} file={`Achat ${id} ${doc.supplier}`} make={(m, shop) => m.purchaseA4(doc, shop)} onClose={() => setDoc(null)} />}
    </>
  );
}

type Detail = {
  id: number; date: string; supplier: string; supplierId: number; supplierInvoice: string | null; user: string; transportTotal: Money; transportUnallocated: Money;
  settlement: string; settlementNote: string; paidAtPurchase: Money; paid: Money; remaining: Money;
  lines: {
    id: number; productId: number; designation: string; brand: string; compatibleVehicles: string; location: string; references: Reference[];
    quantity: number; unitPrice: Money; unitTransport: Money; finalUnitPrice: Money; salePrice: Money;
  }[];
};
export function PurchaseDetail() {
  const navigate = useNavigate();
  const { data: d, error } = useData<Detail>(`/purchases/${useParams().id}`);
  const [params] = useSearchParams();
  if (!d) return <><ErrorText>{error}</ErrorText>{!error && 'Chargement…'}</>;
  return (
    <section>
      {params.has('nouveau') && <p role="status" className="mb-4 rounded-md bg-green-50 px-3 py-2 text-green-900">
        Arrivage enregistré : {d.lines.reduce((n, l) => n + l.quantity, 0)} pièce(s) ajoutée(s) au stock. <Link className="link" to="/stock">Voir le stock</Link></p>}
      {params.has('modifiee') && <p role="status" className="mb-4 rounded-md bg-green-50 px-3 py-2 text-green-900">Facture modifiée. Le stock et les prix de revient sont à jour.</p>}
      <Title actions={<Actions id={d.id} className="btn-secondary" onDeleted={() => navigate('/achats', { replace: true })} />}>Achat du {date(d.date)}, {d.supplier}</Title>
      <p className="mb-4 text-slate-600">Enregistré par {d.user}{d.supplierInvoice && `. Facture fournisseur ${d.supplierInvoice}`}. <Link className="link" to={`/achats/fournisseur/${d.supplierId}`}>Toutes les factures de ce fournisseur</Link></p>
      <Figures items={[
        { label: 'Total des pièces', value: money(d.lines.reduce((n, l) => n + num(l.unitPrice) * l.quantity, 0)), strong: true },
        { label: 'Transport', value: money(d.transportTotal) },
        ...(num(d.transportUnallocated) ? [{ label: 'Transport non attribué', value: money(d.transportUnallocated) }] : []),
        { label: 'Mode de règlement', value: d.settlement }, { label: 'Payé', value: money(d.paid) }, { label: 'Reste à payer', value: money(d.remaining), strong: true },
      ]} />
      {d.settlementNote && <p className="mb-4">Observation du règlement : {d.settlementNote}</p>}
      <Table rows={d.lines} empty="" columns={[
        { head: 'Désignation', cell: (l) => l.designation }, { head: 'Références', cell: (l) => l.references.map((r) => r.value).join(', ') }, { head: 'Marque', cell: (l) => l.brand },
        { head: 'Quantité', num: true, cell: (l) => l.quantity },
        { head: "Prix d'achat", num: true, cell: (l) => money(l.unitPrice) }, { head: 'Transport / pièce', num: true, cell: (l) => money(l.unitTransport) },
        { head: 'Achat final', num: true, cell: (l) => <strong>{money(l.finalUnitPrice)}</strong> }, { head: 'Prix de vente', num: true, cell: (l) => money(l.salePrice) },
      ]} />
    </section>
  );
}

type Line = {
  key: string; id?: number; productId?: number; designation: string; compatibleVehicles: string; brand: string; references: Reference[]; quantity: string;
  unitPrice: string; salePrice: string; location: string; known?: Product; choices?: Product[]; check?: boolean;
};
const empty = (): Line => ({
  key: uuid(), designation: '', compatibleVehicles: '', brand: '', references: [{ type: 'OEM', value: '' }, { type: 'MANUFACTURER', value: '' }],
  quantity: '1', unitPrice: '', salePrice: '', location: '',
});
/** Rattache une ligne à une fiche existante : seules les nouvelles références sont ajoutées. */
const attach = (l: Line, p: Product): Line => ({
  ...l, productId: p.id, known: p, choices: undefined, designation: p.designation, compatibleVehicles: toLines(p.compatibleVehicles), brand: p.brand,
  references: [...p.references, ...l.references.filter((r) => r.value.trim() && !p.references.some((x) => normRef(x.value) === normRef(r.value)))],
  location: p.location, salePrice: l.salePrice || String(num(p.salePrice)), unitPrice: l.unitPrice || String(num(p.purchasePrice)),
});

export function NewPurchase() {
  return <PurchaseForm />;
}
export function EditPurchase() {
  const { data: d, error } = useData<Detail>(`/purchases/${useParams().id}`);
  if (!d) return <><ErrorText>{error}</ErrorText>{!error && 'Chargement…'}</>;
  return <PurchaseForm key={d.id} purchase={d} />;
}

function PurchaseForm({ purchase: old }: { purchase?: Detail }) {
  const navigate = useNavigate();
  const suppliers = useData<string[]>('/purchases/suppliers');
  const [supplier, setSupplier] = useState(old?.supplier ?? '');
  const [supplierInvoice, setInvoice] = useState(old?.supplierInvoice ?? '');
  const [lines, setLines] = useState<Line[]>(() => old?.lines.map((l) => ({
    key: uuid(), id: l.id, productId: l.productId, designation: l.designation, compatibleVehicles: toLines(l.compatibleVehicles), brand: l.brand, references: l.references,
    quantity: String(l.quantity), unitPrice: String(num(l.unitPrice)), salePrice: String(num(l.salePrice)), location: l.location,
  })) ?? []);
  const [hasTransport, setHasTransport] = useState(num(old?.transportTotal) > 0);
  const [transport, setTransport] = useState(num(old?.transportTotal) ? String(num(old?.transportTotal)) : '');
  const [status, setStatus] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [settling, setSettling] = useState(false);
  const requestId = useRef(uuid());
  const file = useRef<HTMLInputElement>(null);
  const set = (key: string, v: Partial<Line>) => { setError(''); setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...v } : l))); };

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

  const check = () => {
    if (!supplier.trim()) return 'Indiquez le fournisseur en haut de la page.';
    if (!(total >= 0)) return 'Montant du transport invalide.';
    for (const [i, l] of lines.entries()) {
      const at = `Ligne ${i + 1}${l.designation.trim() ? ` (${l.designation.trim()})` : ''} : `;
      if (!l.designation.trim()) return `${at}indiquez la désignation.`;
      if (!/^\d+$/.test(l.quantity) || Number(l.quantity) < 1) return `${at}la quantité doit être un nombre entier supérieur à 0.`;
      if (!l.unitPrice.trim() || !(parseAmount(l.unitPrice) >= 0)) return `${at}indiquez le prix d'achat.`;
      if (!l.salePrice.trim() || !(parseAmount(l.salePrice) >= 0)) return `${at}indiquez le prix de vente.`;
    }
    return '';
  };

  const validate = () => {
    const problem = check();
    setError(problem);
    if (!problem) setSettling(true);
  };
  const save = async (settlement: Settlement) => {
    setError(''); setBusy(true);
    try {
      const r = await api<{ id: number }>(old ? 'PUT' : 'POST', `/purchases${old ? `/${old.id}` : ''}`, {
        ...(!old && { requestId: requestId.current }), supplier, supplierInvoice, transportTotal: total, ...settlement,
        lines: lines.map((l) => ({
          id: l.id, productId: l.productId, designation: l.designation, compatibleVehicles: fromLines(l.compatibleVehicles), brand: l.brand, location: l.location,
          references: l.references.filter((x) => x.value.trim()), quantity: Number(l.quantity), unitPrice: parseAmount(l.unitPrice), salePrice: parseAmount(l.salePrice),
        })),
      });
      navigate(`/achats/${r.id}?${old ? 'modifiee' : 'nouveau'}=1`, { replace: true });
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
        {old && <Link className="btn-secondary" to={`/achats/${old.id}`}>Annuler</Link>}
      </>}>{old ? `Modifier l'achat du ${date(old.date)}` : 'Nouvel achat'}</Title>
      <div className="mb-6 grid max-w-3xl gap-4 sm:grid-cols-2">
        <Combobox label="Fournisseur" value={supplier} onChange={setSupplier} options={suppliers.data?.map((s) => ({ id: s, label: s }))} onPick={(o) => setSupplier(o.label)} empty="Aucun fournisseur enregistré." />
        <Field label="N° de facture fournisseur (facultatif)" value={supplierInvoice} onChange={(e) => setInvoice(e.target.value)} />
      </div>
      {status && <p role="status" className="mb-4">{status}</p>}
      {notice && <p role="status" className="mb-4 rounded-md bg-green-50 px-3 py-2 text-green-900">{notice}</p>}

      <Heading>Pièces de l'arrivage</Heading>
      <VehicleOptions />
      {lines.length > 0 ? (
        <div className="overflow-x-auto">
          <table className="table">
            <thead>
              <tr>{['N°', 'Désignation', 'Voitures compatibles', 'Référence OEM', 'Référence de marque', 'Marque', 'Quantité', "Prix d'achat", 'Prix de vente', 'Rayonnage', 'Achat final', ''].map((h) => (
                <th key={h} className="px-1.5!">{h}</th>))}</tr>
            </thead>
            <tbody>
              {lines.map((l, i) => <LineRow key={l.key} line={l} n={i + 1} unit={unit} set={(v) => set(l.key, v)}
                attachTo={(p) => setLines((ls) => ls.map((x) => (x.key === l.key ? attach(x, p) : x)))}
                remove={() => setLines((ls) => ls.filter((x) => x.key !== l.key))} />)}
            </tbody>
          </table>
        </div>
      ) : <p className="py-2 text-slate-600">Ajoutez une nouvelle pièce, une pièce déjà en stock, ou importez une facture.</p>}
      <div className="mb-8 mt-4 flex flex-wrap items-start gap-3">
        <button className="btn-secondary" onClick={() => setLines([...lines, empty()])}><Plus size={18} /> Ajouter une nouvelle pièce</button>
        <div className="min-w-72 flex-1"><ProductPicker placeholder="Ajouter une pièce déjà en stock" onPick={(p) => setLines([...lines, attach({ ...empty(), references: [] }, p)])} /></div>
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
      {/* Toujours visible : tant que l'arrivage n'est pas validé, rien n'entre en stock */}
      <div className="sticky bottom-0 -mx-4 space-y-3 border-t border-slate-300 bg-white px-4 py-3 md:-mx-8 md:px-8">
        <ErrorText>{error}</ErrorText>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            Total : <strong>{money((pieces || 0) + (total || 0))}</strong>
            {old ? <p className="text-sm text-amber-900">Le stock et les prix de revient seront recalculés à l'enregistrement.</p>
              : lines.length > 0 && <p className="text-sm text-amber-900">{lines.length} pièce(s) en attente, pas encore dans le stock.</p>}
          </div>
          <button className="btn-primary" disabled={busy || !lines.length} onClick={validate}>{old ? 'Enregistrer les modifications' : 'Valider et ajouter au stock'}</button>
        </div>
      </div>
      {settling && <SettlementDialog total={cents(pieces)} old={old} busy={busy} error={error} onSave={save} onClose={() => { setSettling(false); setError(''); }} />}
    </section>
  );
}

type Settlement = { settlement: string; paid?: number; settlementNote: string };
const CHOICES = [['Comptant', 'La facture est entièrement réglée'], ['Versement', 'Une partie est payée maintenant'], ['Crédit', 'Rien n’est payé maintenant']] as const;
function SettlementDialog({ total, old, busy, error, onSave, onClose }: {
  total: number; old?: Detail; busy: boolean; error: string; onSave: (s: Settlement) => Promise<void>; onClose: () => void;
}) {
  const [mode, setMode] = useState(old?.settlement ?? '');
  const [paid, setPaid] = useState(old?.settlement === 'Versement' ? String(num(old.paidAtPurchase)) : '');
  const [note, setNote] = useState(old?.settlementNote ?? '');
  const amount = mode === 'Comptant' ? total : mode === 'Versement' ? parseAmount(paid) : 0;
  return (
    <Dialog title="Choisir le mode de règlement" onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void onSave({ settlement: mode, settlementNote: note, ...(mode === 'Versement' && { paid: amount }) }); }}>
        <p>Montant dû au fournisseur, hors transport : <strong>{money(total)}</strong></p>
        <fieldset className="space-y-2">
          <legend className="sr-only">Mode de règlement</legend>
          {CHOICES.map(([k, hint]) => (
            <label key={k} className={`flex cursor-pointer items-center gap-3 rounded-md border px-4 py-3 ${mode === k ? 'border-brand bg-blue-50' : 'border-slate-300'}`}>
              <input type="radio" name="settlement" required checked={mode === k} onChange={() => setMode(k)} /><span><strong className="block">{k}</strong>{hint}</span></label>
          ))}
        </fieldset>
        {mode === 'Versement' && <Field label="Montant versé (DA)" inputMode="decimal" value={paid} onChange={(e) => setPaid(e.target.value)} required autoFocus />}
        {mode && <p>Payé : <strong>{money(amount || 0)}</strong>. Reste à payer : <strong>{money(cents(total - (amount || 0)))}</strong></p>}
        <Field label="Observation" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
        <ErrorText>{error}</ErrorText>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>Annuler</button>
          <button className="btn-primary" disabled={busy}>Confirmer</button>
        </div>
      </form>
    </Dialog>
  );
}

const cell = 'px-1.5! align-top';
function LineRow({ line: l, n, unit, set, attachTo, remove }: {
  line: Line; n: number; unit: number; set: (v: Partial<Line>) => void; attachTo: (p: Product) => void; remove: () => void;
}) {
  const price = parseAmount(l.unitPrice);
  const input = (label: string, key: 'designation' | 'brand' | 'quantity' | 'unitPrice' | 'salePrice' | 'location', width: string, more = {}) => (
    <input aria-label={`${label}, ligne ${n}`} className={`input-sm ${width}`} value={l[key]} {...more}
      onChange={(e) => set({ [key]: e.target.value, ...(key === 'quantity' || key === 'unitPrice' ? { check: false } : {}) })} />
  );
  return (
    <tr className={l.check ? 'bg-amber-50' : ''}>
      <td className={`${cell} pt-4!`}>{n}</td>
      <td className={cell}>
        {l.known ? <div className="w-48 pt-1.5 font-medium">{l.designation}</div> : input('Désignation', 'designation', 'w-48!', { maxLength: 200, autoFocus: !l.designation })}
        <div className={`mt-1 text-sm ${l.known ? 'text-green-800' : 'text-slate-600'}`}>{l.known ? `Déjà en stock : ${l.known.quantity}` : l.id ? 'Fiche du stock' : 'Nouvelle fiche'}</div>
        {l.check && <div className="text-sm text-amber-900">Lecture incertaine : à vérifier</div>}
        {l.known && <button className="link text-sm" onClick={() => set({ productId: undefined, known: undefined })}>Créer une nouvelle fiche</button>}
        {l.choices && <div className="w-48 text-sm">Référence déjà connue. Même pièce ?{l.choices.map((p) => (
          <button key={p.id} className="link block" onClick={() => attachTo(p)}>{p.designation} {p.brand}</button>))}</div>}
      </td>
      <td className={cell}><div className="w-48">{l.known ? <div className="pt-1.5"><VehicleList value={l.compatibleVehicles} /></div>
        : <VehicleInput label={`Voitures compatibles, ligne ${n}`} value={l.compatibleVehicles} onChange={(compatibleVehicles) => set({ compatibleVehicles })} />}</div></td>
      {(['OEM', 'MANUFACTURER'] as const).map((type) => <td key={type} className={cell}><RefCell line={l} n={n} type={type} set={set} /></td>)}
      <td className={cell}>{l.known ? <div className="w-28 pt-1.5">{l.brand}</div> : input('Marque', 'brand', 'w-28!')}</td>
      <td className={cell}>{input('Quantité', 'quantity', 'w-20!', { type: 'number', min: 1, step: 1 })}</td>
      <td className={cell}>{input("Prix d'achat", 'unitPrice', 'w-28!', { inputMode: 'decimal' })}</td>
      <td className={cell}>{input('Prix de vente', 'salePrice', 'w-28!', { inputMode: 'decimal' })}</td>
      <td className={cell}>{input('Rayonnage', 'location', 'w-36!')}</td>
      <td className={`${cell} num pt-4!`}><strong>{money(price + (price > 600 ? unit : 0) || 0)}</strong></td>
      <td className={`${cell} pt-4!`}><button aria-label={`Supprimer la ligne ${n}`} title="Supprimer" className="text-slate-500 hover:text-red-700" onClick={remove}><Trash2 size={18} /></button></td>
    </tr>
  );
}

/** Références d'un type, l'une sous l'autre. Celles de la fiche existante sont affichées sans être modifiables. */
function RefCell({ line: l, n, type, set }: { line: Line; n: number; type: Reference['type']; set: (v: Partial<Line>) => void }) {
  const label = type === 'OEM' ? 'Référence OEM' : 'Référence de marque';
  return (
    <div className="w-36 space-y-1">
      {l.references.map((r, i) => r.type !== type ? null : l.known?.references.some((k) => k.type === type && k.value === r.value)
        ? <div key={i} className="pt-1.5 text-sm">{r.value}</div>
        : <input key={i} aria-label={`${label}, ligne ${n}`} className="input-sm" maxLength={80} value={r.value}
            onChange={(e) => set({ references: l.references.map((x, k) => (k === i ? { ...x, value: e.target.value } : x)) })} />)}
      <button className="link text-sm" onClick={() => set({ references: [...l.references, { type, value: '' }] })}>+ Ajouter</button>
    </div>
  );
}
