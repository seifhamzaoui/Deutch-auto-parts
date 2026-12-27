import { Plus } from 'lucide-react';
import { useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../api';
import { can, date, dateTime, money, num, parseAmount, today, useApp, useData, useDebounced, useList, uuid, type Client, type Money } from '../lib';
import { Dialog, ErrorText, Field, Figures, Heading, Pager, Search, Table, Title, useSubmit } from '../ui';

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

function PaymentForm({ id, name, balance, onClose, onSaved }: { id: number; name: string; balance: Money; onClose: () => void; onSaved: () => void }) {
  const requestId = useRef(uuid());
  const { busy, error, onSubmit } = useSubmit(async (d) => {
    await api('POST', `/clients/${id}/payments`, { requestId: requestId.current, amount: parseAmount(String(d.get('amount'))), observation: d.get('observation') });
    onSaved();
  });
  return (
    <Dialog title={`Versement de ${name}`} onClose={onClose}>
      <form onSubmit={onSubmit} className="space-y-4">
        <p>Dette restante : <strong>{money(balance)}</strong></p>
        <Field label="Montant versé (DA)" name="amount" inputMode="decimal" required autoFocus />
        <Field label="Observation" name="observation" />
        <ErrorText>{error}</ErrorText>
        <button className="btn-primary" disabled={busy}>Enregistrer le versement</button>
      </form>
    </Dialog>
  );
}

type Detail = Client & {
  totals: Record<'purchases' | 'paidAtSale' | 'payments' | 'paid' | 'balance', Money>;
  sales: { id: number; invoiceNo: string; date: string; total: Money; paidAtSale: Money; returned: Money; credit: Money; remaining: Money; dueDate: string | null }[];
  payments: { id: number; date: string; amount: Money; observation: string; user: string }[];
};
export function ClientDetail() {
  const { user } = useApp();
  const { data: c, error, reload } = useData<Detail>(`/clients/${useParams().id}`);
  const [open, setOpen] = useState<'edit' | 'pay' | null>(null);
  if (!c) return <><ErrorText>{error}</ErrorText>{!error && 'Chargement…'}</>;
  const saved = () => { setOpen(null); void reload(); };
  const balance = num(c.totals.balance);
  const invoice = (s: Detail['sales'][0]) => (can(user, 'SALES', 'INVOICES') ? <Link className="link" to={`/factures/${s.id}`}>{s.invoiceNo}</Link> : s.invoiceNo);
  return (
    <section>
      <Title actions={<>
        {can(user, 'CLIENTS') && <button className="btn-secondary" onClick={() => setOpen('edit')}>Modifier</button>}
        {can(user, 'CREDITS') && balance > 0 && <button className="btn-primary" onClick={() => setOpen('pay')}>Nouveau versement</button>}
      </>}>{c.name}</Title>
      <p className="mb-4 text-slate-600">{[c.phone, c.address, c.observation].filter(Boolean).join(' · ')}</p>
      <ErrorText>{error}</ErrorText>
      <Figures items={[
        { label: balance < 0 ? 'Avoir du client' : 'Dette restante', value: money(Math.abs(balance)), strong: true },
        { label: 'Total des achats', value: money(c.totals.purchases) }, { label: 'Total payé', value: money(c.totals.paid) },
        { label: 'Dont versements', value: money(c.totals.payments) },
      ]} />
      <Heading>Factures</Heading>
      <Table rows={c.sales} empty="Aucune facture." columns={[
        { head: 'N° facture', cell: invoice }, { head: 'Date', cell: (s) => date(s.date) }, { head: 'Total', num: true, cell: (s) => money(s.total) },
        { head: 'Payé à la vente', num: true, cell: (s) => money(s.paidAtSale) }, { head: 'Retours', num: true, cell: (s) => (num(s.returned) ? money(s.returned) : '') },
        { head: 'Reste dû', num: true, cell: (s) => <strong>{money(s.remaining)}</strong> }, { head: 'Échéance', cell: (s) => date(s.dueDate) },
      ]} />
      <Heading>Historique des crédits</Heading>
      <Table rows={c.sales.filter((s) => num(s.credit) > 0)} empty="Aucun crédit accordé." columns={[
        { head: 'Date', cell: (s) => date(s.date) }, { head: 'N° facture', cell: invoice }, { head: 'Crédit accordé', num: true, cell: (s) => money(s.credit) },
        { head: 'État', cell: (s) => (num(s.remaining) ? (s.dueDate && s.dueDate.slice(0, 10) < today() ? <span className="text-red-700">En retard</span> : 'En cours') : 'Soldé') },
      ]} />
      <Heading>Versements</Heading>
      <Table rows={c.payments} empty="Aucun versement." columns={[
        { head: 'Date', cell: (p) => dateTime(p.date) }, { head: 'Montant', num: true, cell: (p) => money(p.amount) },
        { head: 'Reçu par', cell: (p) => p.user }, { head: 'Observation', cell: (p) => p.observation },
      ]} />
      {open === 'edit' && <ClientForm client={c} onClose={() => setOpen(null)} onSaved={saved} />}
      {open === 'pay' && <PaymentForm id={c.id} name={c.name} balance={balance} onClose={() => setOpen(null)} onSaved={saved} />}
    </section>
  );
}

type Credit = { id: number; name: string; phone: string; balance: Money; payments: Money; lastPayment: string | null; overdue: Money; oldestDue: string | null };
export function Credits() {
  const [q, setQ] = useState('');
  const [tab, setTab] = useState<'debt' | 'late' | 'settled'>('debt');
  const [pay, setPay] = useState<Credit | null>(null);
  const query = useDebounced(q.trim());
  const { data: d, error, reload } = useData<{ rows: Credit[]; totalDebt: Money; totalPayments: Money; totalOverdue: Money }>(`/clients/credits?q=${encodeURIComponent(query)}`);
  const groups = {
    debt: d?.rows.filter((r) => num(r.balance) > 0), late: d?.rows.filter((r) => num(r.overdue) > 0), settled: d?.rows.filter((r) => num(r.balance) <= 0),
  };
  return (
    <section>
      <Title>Gestion des crédits</Title>
      <ErrorText>{error}</ErrorText>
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
