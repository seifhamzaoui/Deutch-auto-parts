import { Pencil, Plus, Printer, Trash2 } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../api';
import { can, date, fold, isoDay, money, num, parseAmount, PAYMENT_METHODS, today, useApp, useData, useDebounced, useList, uuid, type Client, type Money } from '../lib';
import { PrintDialog } from '../print';
import { Combobox, Dialog, ErrorText, Field, Figures, Heading, Pager, Search, Table, Title, useSubmit } from '../ui';

export function Clients() {
  const { user } = useApp();
  const list = useList<Client>('/clients');
  const [adding, setAdding] = useState(false);
  return (
    <section>
      <Title actions={can(user, 'CLIENTS') && <button className="btn-primary" onClick={() => setAdding(true)}><Plus size={18} /> Nouveau client</button>}>Clients</Title>
      <Search autoFocus value={list.q} onChange={list.setQ} placeholder="Nom ou téléphone" />
      <ErrorText>{list.error}</ErrorText>
      <Table rows={list.rows} empty="Aucun client trouvé." columns={[
        { head: 'Nom', cell: (c) => <Link className="link font-medium" to={`/clients/${c.id}`}>{c.name}</Link> },
        { head: 'Téléphone', cell: (c) => c.phone }, { head: 'Adresse', cell: (c) => c.address },
        { head: 'Dette restante', num: true, cell: (c) => money(c.balance) },
      ]} />
      <Pager {...list} />
      {adding && <ClientForm onClose={() => setAdding(false)} onSaved={() => { setAdding(false); void list.reload(); }} />}
    </section>
  );
}

function ClientForm({ client: c, onClose, onSaved }: { client?: Client; onClose: () => void; onSaved: () => void }) {
  const { busy, error, onSubmit } = useSubmit(async (d) => {
    const body = { name: d.get('name'), phone: d.get('phone'), address: d.get('address'), observation: d.get('observation') };
    await (c ? api('PATCH', `/clients/${c.id}`, body) : api('POST', '/clients', body));
    onSaved();
  });
  return (
    <Dialog title={c ? 'Modifier le client' : 'Nouveau client'} onClose={onClose}>
      <form onSubmit={onSubmit} className="space-y-4">
        <Field label="Nom et prénom / Nom commercial" name="name" defaultValue={c?.name} required />
        <Field label="Téléphone" name="phone" type="tel" defaultValue={c?.phone} />
        <Field label="Adresse" name="address" defaultValue={c?.address} />
        <Field label="Observation" name="observation" defaultValue={c?.observation} />
        <ErrorText>{error}</ErrorText>
        <button className="btn-primary" disabled={busy}>Enregistrer</button>
      </form>
    </Dialog>
  );
}

/** Un versement concerne soit une facture précise, soit le compte du client en général. */
function PaymentForm({ id, name, balance, onClose, onSaved }: { id: number; name: string; balance: Money; onClose: () => void; onSaved: () => void }) {
  const client = useData<Detail>(`/clients/${id}`);
  const [linked, setLinked] = useState<boolean | null>(null);
  const [number, setNumber] = useState('');
  const requestId = useRef(uuid());
  const unpaid = client.data?.sales.filter((s) => num(s.remaining) > 0);
  const typed = fold(number);
  const invoice = unpaid?.find((s) => fold(s.invoiceNo) === typed || (/^\d+$/.test(typed) && Number(s.invoiceNo.replace(/\D/g, '')) === Number(typed)));
  const { busy, error, onSubmit } = useSubmit(async (d) => {
    if (linked && !invoice) throw new Error("Aucune facture impayée de ce client ne porte ce numéro.");
    await api('POST', `/clients/${id}/payments`, {
      requestId: requestId.current, amount: parseAmount(String(d.get('amount'))), paymentMethod: d.get('method'), observation: d.get('observation'), ...(linked && { saleId: invoice!.id }),
    });
    onSaved();
  });
  return (
    <Dialog title={`Versement de ${name}`} onClose={onClose}>
      {linked === null ? <>
        <p className="mb-4">Dette restante : <strong>{money(balance)}</strong></p>
        <p className="mb-4">Ce versement concerne-t-il une facture existante ?</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <button className="btn-secondary" onClick={() => setLinked(true)}>Oui</button>
          <button className="btn-secondary" onClick={() => setLinked(false)}>Non</button>
        </div>
        <ErrorText>{client.error}</ErrorText>
      </> : (
        <form onSubmit={onSubmit} className="space-y-4">
          {linked ? <>
            <Combobox label="Numéro de la facture" value={number} onChange={setNumber} onPick={(o) => setNumber(o.label)} empty="Aucune facture impayée."
              options={unpaid?.map((s) => ({ id: s.id, label: s.invoiceNo, hint: `${date(s.date)} · reste ${money(s.remaining)}` }))} />
            {invoice && <p>{invoice.invoiceNo} du {date(invoice.date)}, reste à payer : <strong>{money(invoice.remaining)}</strong></p>}
          </> : <p>Versement général. Dette restante : <strong>{money(balance)}</strong></p>}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Montant versé (DA)" name="amount" inputMode="decimal" required />
            <Method />
          </div>
          <Field label="Observation" name="observation" />
          <ErrorText>{error || client.error}</ErrorText>
          <div className="flex gap-2">
            <button className="btn-primary" disabled={busy}>Enregistrer le versement</button>
            <button type="button" className="btn-secondary" onClick={() => setLinked(null)}>Retour</button>
          </div>
        </form>)}
    </Dialog>
  );
}
const Method = ({ value }: { value?: string }) => (
  <label className="block"><span className="mb-1 block text-sm font-medium">Mode de paiement</span>
    <select className="input" name="method" defaultValue={value}>{PAYMENT_METHODS.map((m) => <option key={m}>{m}</option>)}</select></label>
);

function CreditForm({ id, name, onClose, onSaved }: { id: number; name: string; onClose: () => void; onSaved: () => void }) {
  const requestId = useRef(uuid());
  const { busy, error, onSubmit } = useSubmit(async (d) => {
    await api('POST', `/clients/${id}/credits`, {
      requestId: requestId.current, amount: parseAmount(String(d.get('amount'))), reason: d.get('reason'), observation: d.get('observation'),
    });
    onSaved();
  });
  return (
    <Dialog title={`Ajouter un nouveau crédit : ${name}`} onClose={onClose}>
      <form onSubmit={onSubmit} className="space-y-4">
        <Field label="Montant du crédit (DA)" name="amount" inputMode="decimal" required autoFocus />
        <Field label="Motif" name="reason" maxLength={200} required />
        <Field label="Observation" name="observation" maxLength={1000} />
        <ErrorText>{error}</ErrorText>
        <button className="btn-primary" disabled={busy}>Ajouter le crédit</button>
      </form>
    </Dialog>
  );
}

function PaymentEdit({ payment: p, onClose, onSaved }: { payment: Payment; onClose: () => void; onSaved: () => void }) {
  const { busy, error, onSubmit } = useSubmit(async (d) => {
    await api('PATCH', `/clients/payments/${p.id}`, { amount: parseAmount(String(d.get('amount'))), date: d.get('date'), paymentMethod: d.get('method'), observation: d.get('observation') });
    onSaved();
  });
  return (
    <Dialog title="Modifier le versement" onClose={onClose}>
      <form onSubmit={onSubmit} className="space-y-4">
        <Field label="Montant versé (DA)" name="amount" inputMode="decimal" defaultValue={num(p.amount)} required autoFocus />
        <Field label="Date du versement" name="date" type="date" max={today()} defaultValue={isoDay(p.date)} required />
        <Method value={p.paymentMethod} />
        <Field label="Observation" name="observation" defaultValue={p.observation} />
        <ErrorText>{error}</ErrorText>
        <button className="btn-primary" disabled={busy}>Enregistrer</button>
      </form>
    </Dialog>
  );
}

type Payment = { id: number; date: string; amount: Money; observation: string; user: string; balanceAfter: Money; paymentMethod: string; saleId: number | null; invoiceNo: string | null };
type Detail = Client & {
  totals: Record<'purchases' | 'paidAtSale' | 'payments' | 'paid' | 'balance', Money>;
  sales: { id: number; invoiceNo: string; date: string; observation: string; total: Money; paid: Money; paidAtSale: Money; returned: Money; credit: Money; remaining: Money; dueDate: string | null }[];
  credits: { id: number; date: string; amount: Money; reason: string; observation: string; user: string; remaining: Money }[];
  payments: Payment[];
};
export function ClientDetail() {
  const { user } = useApp();
  const { data: c, error, reload } = useData<Detail>(`/clients/${useParams().id}`);
  const [open, setOpen] = useState<'edit' | 'pay' | 'credit' | 'unpaid' | null>(null);
  const [editing, setEditing] = useState<Payment | null>(null);
  const [receipt, setReceipt] = useState<Payment | null>(null);
  const [failure, setFailure] = useState('');
  if (!c) return <><ErrorText>{error}</ErrorText>{!error && 'Chargement…'}</>;
  const saved = () => { setOpen(null); setEditing(null); setFailure(''); void reload(); };
  const invoice = (s: { id: number; invoiceNo: string }) => (can(user, 'SALES', 'INVOICES') ? <Link className="link" to={`/factures/${s.id}`}>{s.invoiceNo}</Link> : s.invoiceNo);
  const credits = can(user, 'CREDITS');
  const cancel = async (path: string, question: string) => {
    if (!confirm(question)) return;
    try { await api('DELETE', path); saved(); } catch (e) { setFailure((e as Error).message); }
  };
  const history = [
    ...c.sales.filter((s) => num(s.credit) > 0).map((s) => ({
      id: `s${s.id}`, date: s.date, origin: <>Facture {invoice(s)}</>, observation: '', amount: s.credit, remaining: s.remaining, dueDate: s.dueDate, action: null as ReactNode,
    })),
    ...c.credits.map((k) => ({
      id: `c${k.id}`, date: k.date, origin: <>{k.reason}</>, observation: k.observation, amount: k.amount, remaining: k.remaining, dueDate: null,
      action: credits && <button className="link inline-flex items-center gap-1" onClick={() => void cancel(`/clients/credits/${k.id}`, `Annuler le crédit de ${money(k.amount)} (${k.reason}) ? Il sera retiré du compte du client.`)}><Trash2 size={16} /> Annuler</button>,
    })),
  ].sort((a, b) => b.date.localeCompare(a.date));
  const balance = num(c.totals.balance);
  const unpaid = c.sales.filter((s) => num(s.remaining) > 0);
  return (
    <section>
      <Title actions={<>
        {can(user, 'CLIENTS') && <button className="btn-secondary" onClick={() => setOpen('edit')}>Modifier</button>}
        <button className="btn-secondary" disabled={!unpaid.length} onClick={() => setOpen('unpaid')}><Printer size={18} /> Imprimer les factures impayées</button>
        {credits && <button className="btn-secondary" onClick={() => setOpen('credit')}>Ajouter un nouveau crédit</button>}
        {credits && balance > 0 && <button className="btn-primary" onClick={() => setOpen('pay')}>Ajouter un versement</button>}
      </>}>{c.name}</Title>
      <p className="mb-4 text-slate-600">{[c.phone, c.address, c.observation].filter(Boolean).join(' · ')}</p>
      <ErrorText>{failure || error}</ErrorText>
      <Figures items={[
        { label: balance < 0 ? 'Avoir du client' : 'Dette restante', value: money(Math.abs(balance)), strong: true },
        { label: 'Total des achats', value: money(c.totals.purchases) }, { label: 'Total payé', value: money(c.totals.paid) },
        { label: 'Dont versements', value: money(c.totals.payments) },
      ]} />
      <Heading>Factures</Heading>
      <Table rows={c.sales} empty="Aucune facture." columns={[
        { head: 'N° facture', cell: invoice }, { head: 'Date', cell: (s) => date(s.date) }, { head: 'Observation', cell: (s) => s.observation }, { head: 'Total', num: true, cell: (s) => money(s.total) },
        { head: 'Payé à la vente', num: true, cell: (s) => money(s.paidAtSale) }, { head: 'Retours', num: true, cell: (s) => (num(s.returned) ? money(s.returned) : '') },
        { head: 'Reste dû', num: true, cell: (s) => <strong>{money(s.remaining)}</strong> }, { head: 'Échéance', cell: (s) => date(s.dueDate) },
      ]} />
      <Heading>Historique des crédits</Heading>
      <Table rows={history} empty="Aucun crédit accordé." columns={[
        { head: 'Date', cell: (s) => date(s.date) }, { head: 'Motif', cell: (s) => s.origin }, { head: 'Observation', cell: (s) => s.observation },
        { head: 'Crédit', num: true, cell: (s) => money(s.amount) }, { head: 'Reste dû', num: true, cell: (s) => money(s.remaining) },
        { head: 'État', cell: (s) => (num(s.remaining) ? (s.dueDate && s.dueDate.slice(0, 10) < today() ? <span className="text-red-700">En retard</span> : 'En cours') : 'Soldé') },
        ...(c.credits.length && credits ? [{ head: 'Action', cell: (s: (typeof history)[0]) => s.action }] : []),
      ]} />
      <Heading>Versements</Heading>
      <Table rows={c.payments} empty="Aucun versement." columns={[
        { head: 'Date', cell: (p) => date(p.date) }, { head: 'Montant', num: true, cell: (p) => <strong>{money(p.amount)}</strong> },
        { head: 'Facture', cell: (p) => (p.saleId ? invoice({ id: p.saleId, invoiceNo: p.invoiceNo! }) : 'Général') }, { head: 'Mode', cell: (p) => p.paymentMethod },
        { head: 'Solde après', num: true, cell: (p) => money(p.balanceAfter) }, { head: 'Reçu par', cell: (p) => p.user }, { head: 'Observation', cell: (p) => p.observation },
        { head: 'Actions', cell: (p) => (
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            {credits && <button className="link inline-flex items-center gap-1" title="Modifier le versement" onClick={() => setEditing(p)}><Pencil size={16} /> Modifier</button>}
            {credits && <button className="link inline-flex items-center gap-1" title="Annuler le versement" onClick={() => void cancel(`/clients/payments/${p.id}`, `Annuler le versement de ${money(p.amount)} du ${date(p.date)} ? La dette du client augmentera d'autant.`)}><Trash2 size={16} /> Annuler</button>}
            <button className="link inline-flex items-center gap-1" title="Imprimer le bon de versement" onClick={() => setReceipt(p)}><Printer size={16} /> Bon de versement</button>
          </div>) },
      ]} />
      {open === 'edit' && <ClientForm client={c} onClose={() => setOpen(null)} onSaved={saved} />}
      {open === 'credit' && <CreditForm id={c.id} name={c.name} onClose={() => setOpen(null)} onSaved={saved} />}
      {editing && <PaymentEdit payment={editing} onClose={() => setEditing(null)} onSaved={saved} />}
      {receipt && <PrintDialog title="Bon de versement" file={`Versement ${receipt.id} ${c.name}`} make={(m, shop) => m.paymentReceipt(receipt, c, shop)} onClose={() => setReceipt(null)} />}
      {open === 'unpaid' && <PrintDialog title={`Factures impayées : ${c.name}`} file={`Factures impayées ${c.name}`} make={(m, shop) => m.unpaidA4(unpaid, c, shop)} onClose={() => setOpen(null)} />}
      {open === 'pay' && <PaymentForm id={c.id} name={c.name} balance={balance} onClose={() => setOpen(null)} onSaved={saved} />}
    </section>
  );
}

type Credit = { id: number; name: string; phone: string; balance: Money; payments: Money; lastPayment: string | null; overdue: Money; oldestDue: string | null };
export function Credits() {
  const [q, setQ] = useState('');
  const [tab, setTab] = useState<'debt' | 'late' | 'settled'>('debt');
  const [pay, setPay] = useState<Credit | null>(null);
  const [all, setAll] = useState<Credit[] | null>(null);
  const [failure, setFailure] = useState('');
  // Toujours tous les clients, même si une recherche est en cours à l'écran
  const printAll = async () => {
    setFailure('');
    try { setAll((await api<{ rows: Credit[] }>('GET', '/clients/credits')).rows); } catch (e) { setFailure((e as Error).message); }
  };
  const query = useDebounced(q.trim());
  const { data: d, error, reload } = useData<{ rows: Credit[]; totalDebt: Money; totalPayments: Money; totalOverdue: Money }>(`/clients/credits?q=${encodeURIComponent(query)}`);
  const groups = {
    debt: d?.rows.filter((r) => num(r.balance) > 0), late: d?.rows.filter((r) => num(r.overdue) > 0), settled: d?.rows.filter((r) => num(r.balance) <= 0),
  };
  return (
    <section>
      <Title actions={<button className="btn-secondary" onClick={() => void printAll()}><Printer size={18} /> Imprimer les crédits de tous les clients</button>}>Gestion des crédits</Title>
      <ErrorText>{failure || error}</ErrorText>
      {all && <PrintDialog title="Crédits de tous les clients" file={`Crédits clients ${today()}`} make={(m, shop) => m.creditsA4(all, shop)} onClose={() => setAll(null)} />}
      {d && <Figures items={[
        { label: 'Total des créances', value: money(d.totalDebt), strong: true }, { label: 'Clients débiteurs', value: groups.debt!.length },
        { label: 'En retard', value: money(d.totalOverdue) }, { label: 'Versements reçus', value: money(d.totalPayments) },
      ]} />}
      <Search value={q} onChange={setQ} placeholder="Rechercher un client" />
      <div className="mb-3 flex gap-1 border-b border-slate-300">
        {([['debt', 'Débiteurs'], ['late', 'Retards de paiement'], ['settled', 'Soldés']] as const).map(([k, label]) => (
          <button key={k} aria-pressed={tab === k} onClick={() => setTab(k)} className={`-mb-px border-b-2 px-3 py-2 ${tab === k ? 'border-brand font-medium text-brand' : 'border-transparent'}`}>
            {label} ({groups[k]?.length ?? 0})
          </button>
        ))}
      </div>
      <Table rows={groups[tab]} empty="Aucun client dans cette liste." columns={[
        { head: 'Client', cell: (r) => <Link className="link font-medium" to={`/clients/${r.id}`}>{r.name}</Link> }, { head: 'Téléphone', cell: (r) => r.phone },
        { head: 'Dette restante', num: true, cell: (r) => <strong>{money(r.balance)}</strong> },
        { head: 'En retard', num: true, cell: (r) => (num(r.overdue) ? <span className="text-red-700">{money(r.overdue)}<span className="block text-sm">depuis le {date(r.oldestDue)}</span></span> : '') },
        { head: 'Versements', num: true, cell: (r) => money(r.payments) }, { head: 'Dernier versement', cell: (r) => date(r.lastPayment) },
        { head: 'Action', cell: (r) => num(r.balance) > 0 && <button className="link" onClick={() => setPay(r)}>Versement</button> },
      ]} />
      {pay && <PaymentForm id={pay.id} name={pay.name} balance={pay.balance} onClose={() => setPay(null)} onSaved={() => { setPay(null); void reload(); }} />}
    </section>
  );
}
