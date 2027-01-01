import { Printer } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { dateTime, money, num, parseAmount, today, useData, useList, type DayJournal, type JournalData, type Money, type Shop } from '../lib';
import { Dialog, ErrorText, Field, Figures, Heading, Pager, Table, Title, useSubmit } from '../ui';

const frDay = (d: string) => d.split('-').reverse().join('/');
const Diff = ({ v }: { v: Money | null }) => (v === null ? null : <span className={num(v) < 0 ? 'text-red-700' : ''}>{money(v)}</span>);

function Tabs<T extends string>({ value, onChange, items }: { value: T; onChange: (v: T) => void; items: [T, string][] }) {
  return (
    <div className="mb-6 flex gap-1 border-b border-slate-300">
      {items.map(([k, label]) => (
        <button key={k} aria-pressed={value === k} onClick={() => onChange(k)} className={`-mb-px border-b-2 px-3 py-2 ${value === k ? 'border-brand font-medium text-brand' : 'border-transparent'}`}>{label}</button>
      ))}
    </div>
  );
}

/** Journal et Bénéfices : même code PIN que la modification du stock. Se verrouille seul après quinze minutes. */
function PinGate({ title, children }: { title: string; children: (lock: ReactNode) => ReactNode }) {
  const { data, error, reload } = useData<{ hasPin: boolean; unlockedFor: number }>('/pin');
  const unlock = useSubmit(async (d) => { await api('POST', '/pin/unlock', { pin: d.get('pin') }); await reload(); });
  const left = data?.unlockedFor ?? 0;
  useEffect(() => {
    if (!left) return;
    const t = setTimeout(() => void reload(), left + 500);
    return () => clearTimeout(t);
  }, [data]);
  if (!data) return <><ErrorText>{error}</ErrorText>{!error && 'Chargement…'}</>;
  if (left) return children(<button className="btn-secondary" onClick={async () => { await api('POST', '/pin/lock').catch(() => {}); await reload(); }}>Verrouiller</button>);
  return (
    <section><Title>{title}</Title>
      {!data.hasPin ? <><p className="mb-4">Choisissez le code PIN à 4 chiffres. Il protège le Journal, les Bénéfices et la modification du stock.</p><PinForm onSaved={() => void reload()} /></> : (
        <form onSubmit={unlock.onSubmit} className="max-w-xs space-y-4">
          <Field label="Veuillez saisir votre code PIN" name="pin" type="password" inputMode="numeric" pattern="[0-9]{4}" maxLength={4} autoComplete="off" required autoFocus />
          <ErrorText>{unlock.error || error}</ErrorText>
          <button className="btn-primary" disabled={unlock.busy}>Déverrouiller</button>
        </form>)}
    </section>
  );
}

export const Journal = () => <PinGate title="Journal">{(lock) => <JournalPages lock={lock} />}</PinGate>;
function JournalPages({ lock }: { lock: ReactNode }) {
  const [tab, setTab] = useState<'day' | 'period' | 'days'>('day');
  const [day, setDay] = useState(today());
  return (
    <section>
      <Title actions={lock}>Journal</Title>
      <Tabs value={tab} onChange={setTab} items={[['day', 'Journal du jour'], ['period', 'Journal périodique'], ['days', 'Historique']]} />
      {tab === 'day' && <Day date={day} setDate={setDay} />}
      {tab === 'period' && <Period />}
      {tab === 'days' && <Days onOpen={(d) => { setDay(d); setTab('day'); }} />}
    </section>
  );
}

function PrintButton({ data, title, closing }: { data: JournalData; title: string; closing?: { counted: string; difference: string } }) {
  const shop = useData<Shop>('/settings/shop');
  const [error, setError] = useState('');
  return (
    <>
      <button className="btn-secondary" disabled={!shop.data} onClick={async () => {
        try {
          const m = await import('../documents');
          await m.printPdf(m.journalPdf(data, title, shop.data!, closing));
        } catch (e) { setError((e as Error).message); }
      }}><Printer size={18} /> Imprimer</button>
      <ErrorText>{error}</ErrorText>
    </>
  );
}

function Day({ date, setDate }: { date: string; setDate: (d: string) => void }) {
  const { data: j, error, reload } = useData<DayJournal>(`/journal/day/${date}`);
  const [open, setOpen] = useState<'out' | 'close' | 'fund' | null>(null);
  const [failure, setFailure] = useState('');
  const saved = () => { setOpen(null); void reload(); };
  const closed = !!j?.day?.closedAt;
  const reopen = async () => {
    if (!confirm('Rouvrir la journée ? La clôture actuelle restera dans l’historique des opérations.')) return;
    try { await api('POST', `/journal/day/${date}/reopen`); setFailure(''); void reload(); } catch (e) { setFailure((e as Error).message); }
  };
  return (
    <>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <label><span className="mb-1 block text-sm font-medium">Journée</span>
          <input type="date" className="input" max={today()} value={date} onChange={(e) => e.target.value && setDate(e.target.value)} /></label>
        {j && <PrintButton data={j} title={`Journal du ${frDay(date)}`} closing={closed ? { counted: money(j.day!.countedCash), difference: money(j.day!.difference) } : undefined} />}
        {j?.isToday && !closed && <button className="btn-secondary" onClick={() => setOpen('out')}>Nouvelle sortie de caisse</button>}
        {j?.day && !closed && <button className="btn-secondary" onClick={() => setOpen('fund')}>Modifier le fond de caisse</button>}
        {j?.day && !closed && <button className="btn-primary" onClick={() => setOpen('close')}>Clôturer la journée</button>}
        {closed && <button className="btn-secondary" onClick={() => void reopen()}>Rouvrir la journée</button>}
      </div>
      <ErrorText>{failure || error}</ErrorText>
      {j && !j.day && <FundForm key={date} date={date} onSaved={saved} />}
      {j?.day?.closedAt && (
        <Figures items={[
          { label: 'Caisse théorique', value: money(j.day.theoreticalCash) }, { label: 'Caisse réelle', value: money(j.day.countedCash) },
          { label: 'Différence', value: <Diff v={j.day.difference} />, strong: true }, { label: 'Clôturée le', value: dateTime(j.day.closedAt) },
        ]} />
      )}
      {j && <Content j={j} />}
      {open === 'fund' && <Dialog title="Fond de caisse" onClose={() => setOpen(null)}><FundForm date={date} current={num(j?.day?.openingFund)} onSaved={saved} /></Dialog>}
      {open === 'out' && <CashOut onClose={() => setOpen(null)} onSaved={saved} />}
      {open === 'close' && j && <CloseDay date={date} expected={j.theoreticalCash} onClose={() => setOpen(null)} onSaved={saved} />}
    </>
  );
}

function FundForm({ date, current, onSaved }: { date: string; current?: number; onSaved: () => void }) {
  const { busy, error, onSubmit } = useSubmit(async (d) => {
    await api('POST', '/journal/open', { date, openingFund: parseAmount(String(d.get('fund'))) });
    onSaved();
  });
  return (
    <form onSubmit={onSubmit} className="mb-6 max-w-sm space-y-3">
      <Field label={`Fond de caisse du ${frDay(date)} (DA)`} name="fund" inputMode="decimal" defaultValue={current} required />
      <ErrorText>{error}</ErrorText>
      <button className="btn-primary" disabled={busy}>Enregistrer le fond de caisse</button>
    </form>
  );
}

function CashOut({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const { busy, error, onSubmit } = useSubmit(async (d) => {
    await api('POST', '/journal/cash-outs', { amount: parseAmount(String(d.get('amount'))), reason: d.get('reason'), observation: d.get('observation') });
    onSaved();
  });
  return (
    <Dialog title="Nouvelle sortie de caisse" onClose={onClose}>
      <form onSubmit={onSubmit} className="space-y-4">
        <Field label="Montant (DA)" name="amount" inputMode="decimal" required autoFocus />
        <Field label="Motif" name="reason" list="reasons" required />
        <datalist id="reasons">{['Dépense personnelle', 'Transport', 'Achat', 'Autre dépense'].map((r) => <option key={r} value={r} />)}</datalist>
        <Field label="Observation (facultatif)" name="observation" />
        <ErrorText>{error}</ErrorText>
        <button className="btn-primary" disabled={busy}>Enregistrer la sortie</button>
      </form>
    </Dialog>
  );
}

function CloseDay({ date, expected, onClose, onSaved }: { date: string; expected: Money; onClose: () => void; onSaved: () => void }) {
  const [counted, setCounted] = useState('');
  const { busy, error, onSubmit } = useSubmit(async () => {
    await api('POST', `/journal/day/${date}/close`, { countedCash: parseAmount(counted) });
    onSaved();
  });
  return (
    <Dialog title={`Clôture du ${frDay(date)}`} onClose={onClose}>
      <form onSubmit={onSubmit} className="space-y-4">
        <p>Caisse théorique : <strong>{money(expected)}</strong></p>
        <Field label="Montant réel compté en caisse (DA)" inputMode="decimal" value={counted} onChange={(e) => setCounted(e.target.value)} required autoFocus />
        {counted && <p>Différence : <strong><Diff v={(parseAmount(counted) || 0) - num(expected)} /></strong></p>}
        <p className="text-sm text-slate-600">Après la clôture, aucune vente ni aucun versement ne peut être enregistré ce jour, sauf si vous rouvrez la journée.</p>
        <ErrorText>{error}</ErrorText>
        <button className="btn-primary" disabled={busy}>Clôturer la journée</button>
      </form>
    </Dialog>
  );
}

function Content({ j }: { j: JournalData }) {
  const t = j.totals;
  const laborPart = useRef<HTMLDivElement>(null);
  const invoice = (s: { id: number; invoiceNo: string }) => <Link className="link" to={`/factures/${s.id}`}>{s.invoiceNo}</Link>;
  const linked = (p: { saleId: number | null; invoiceNo: string | null }) => p.saleId !== null && invoice({ id: p.saleId, invoiceNo: p.invoiceNo! });
  return (
    <>
      <Figures items={[
        { label: 'Caisse théorique', value: money(j.theoreticalCash), strong: true }, { label: 'Encaissement par carte', value: money(t.card), strong: true },
        { label: 'Ventes de pièces', value: money(t.sales) }, { label: 'Encaissé sur les pièces', value: money(t.collected) },
        { label: "Main-d'œuvre (hors caisse)", value: num(t.labor) ? <button className="text-brand hover:underline" onClick={() => laborPart.current?.scrollIntoView({ behavior: 'smooth' })}>{money(t.labor)}</button> : money(0) },
        { label: 'Versements reçus', value: money(t.payments) }, { label: 'Encaissements en caisse (hors carte)', value: money(t.cashCollected) },
        { label: 'Crédits accordés', value: money(t.credits) }, { label: 'Sorties de caisse', value: money(t.cashOuts) },
        { label: 'Fond de caisse', value: money(t.openingFund) }, ...(num(t.refunds) ? [{ label: 'Remboursements de retours', value: money(t.refunds) }] : []),
      ]} />
      <Heading>1. Ventes de pièces</Heading>
      <Table rows={j.sales} empty="Aucune vente." columns={[
        { head: 'Heure', cell: (s) => dateTime(s.date) }, { head: 'Client', cell: (s) => s.client }, { head: 'N° facture', cell: invoice }, { head: 'Mode', cell: (s) => s.method }, { head: 'Total des pièces', num: true, cell: (s) => money(s.total) },
        { head: 'Montant payé', num: true, cell: (s) => money(s.paid) }, { head: 'Montant restant', num: true, cell: (s) => money(s.remaining) },
      ]} />
      {j.labor.length > 0 && <div ref={laborPart}><Heading>Main-d'œuvre</Heading>
        <p className="mb-2 text-sm text-slate-600">Revenu de prestation, suivi à part : il n'entre ni dans les ventes de pièces ni dans la caisse théorique.</p>
        <Table rows={j.labor} empty="" columns={[
          { head: 'Client', cell: (l) => l.client }, { head: 'N° facture', cell: invoice }, { head: 'Observation', cell: (l) => l.observation }, { head: 'Montant', num: true, cell: (l) => money(l.amount) },
          { head: 'Payé', num: true, cell: (l) => money(l.paid) }, { head: 'Restant', num: true, cell: (l) => money(l.remaining) },
        ]} /></div>}
      {j.returns.length > 0 && <><Heading>Retours</Heading>
        <Table rows={j.returns} empty="" columns={[
          { head: 'Client', cell: (r) => r.client }, { head: 'N° facture', cell: (r) => r.invoiceNo }, { head: 'Motif', cell: (r) => r.reason }, { head: 'Valeur', num: true, cell: (r) => money(r.amount) },
          { head: 'Remboursé', num: true, cell: (r) => money(r.refunded) },
        ]} /></>}
      <Heading>2. Versements reçus</Heading>
      <Table rows={j.payments} empty="Aucun versement." columns={[
        { head: 'Client', cell: (p) => p.client }, { head: 'Date', cell: (p) => dateTime(p.date) }, { head: 'N° facture', cell: (p) => linked(p) }, { head: 'Mode', cell: (p) => p.method }, { head: 'Montant versé', num: true, cell: (p) => money(p.amount) }]} />
      <Heading>3. Sorties de caisse</Heading>
      <Table rows={j.cashOuts} empty="Aucune sortie de caisse." columns={[
        { head: 'Date', cell: (c) => dateTime(c.date) }, { head: 'Motif', cell: (c) => c.reason }, { head: 'Observation', cell: (c) => c.observation }, { head: 'Montant', num: true, cell: (c) => money(c.amount) }]} />
      <Heading>4. Encaissements par carte</Heading>
      <Table rows={j.cards} empty="Aucun encaissement par carte." columns={[
        { head: 'Client', cell: (c) => c.client }, { head: 'Date', cell: (c) => dateTime(c.date) }, { head: 'N° facture', cell: (c) => linked(c) },
        { head: 'Origine', cell: (c) => c.origin }, { head: 'Montant', num: true, cell: (c) => <strong>{money(c.amount)}</strong> }]} />
    </>
  );
}

function Range({ value, onChange }: { value: { from: string; to: string }; onChange: (v: { from: string; to: string }) => void }) {
  return (
    <>{([['from', 'Du'], ['to', 'Au']] as const).map(([k, label]) => (
      <label key={k}><span className="mb-1 block text-sm font-medium">{label}</span>
        <input type="date" className="input" value={value[k]} onChange={(e) => e.target.value && onChange({ ...value, [k]: e.target.value })} /></label>
    ))}</>
  );
}
const monthStart = () => `${today().slice(0, 8)}01`;

function Period() {
  const [r, setR] = useState({ from: monthStart(), to: today() });
  const { data: j, error } = useData<JournalData>(`/journal/period?from=${r.from}&to=${r.to}`);
  return (
    <>
      <div className="mb-4 flex flex-wrap items-end gap-3"><Range value={r} onChange={setR} />
        {j && <PrintButton data={j} title={`Journal du ${frDay(r.from)} au ${frDay(r.to)}`} />}</div>
      <ErrorText>{error}</ErrorText>
      {j && <Content j={j} />}
    </>
  );
}

type DayRow = { date: string; openingFund: Money; theoreticalCash: Money | null; countedCash: Money | null; closedAt: string | null; closedBy: string | null; difference: Money | null };
function Days({ onOpen }: { onOpen: (d: string) => void }) {
  const list = useList<DayRow>('/journal/days');
  return (
    <>
      <p className="mb-3 text-slate-600">Pour une date précise, choisissez-la dans « Journal du jour ».</p>
      <ErrorText>{list.error}</ErrorText>
      <Table rows={list.rows?.map((d) => ({ ...d, id: d.date }))} empty="Aucune journée enregistrée." columns={[
        { head: 'Journée', cell: (d) => <button className="link" onClick={() => onOpen(d.date)}>{frDay(d.date)}</button> }, { head: 'Fond de caisse', num: true, cell: (d) => money(d.openingFund) },
        { head: 'Caisse théorique', num: true, cell: (d) => d.closedAt && money(d.theoreticalCash) }, { head: 'Caisse réelle', num: true, cell: (d) => d.closedAt && money(d.countedCash) },
        { head: 'Différence', num: true, cell: (d) => <Diff v={d.difference} /> }, { head: 'Clôture', cell: (d) => (d.closedAt ? `${dateTime(d.closedAt)}, ${d.closedBy}` : 'Non clôturée') },
      ]} />
      <Pager {...list} />
    </>
  );
}

export const Profits = () => <PinGate title="Bénéfices">{(lock) => <ProfitReport lock={lock} />}</PinGate>;

type ProfitRow = { productId: number; designation: string; reference: string; unitCost: Money; unitPrice: Money; unitProfit: Money; quantity: number; profit: Money };
function ProfitReport({ lock }: { lock: ReactNode }) {
  const [r, setR] = useState({ from: monthStart(), to: today() });
  const { data: d, error } = useData<{ rows: ProfitRow[]; gross: Money; discounts: Money; total: Money }>(`/profits?from=${r.from}&to=${r.to}`);
  const month = (m: string) => {
    if (!m) return;
    const [y, n] = m.split('-').map(Number);
    setR({ from: `${m}-01`, to: new Date(Date.UTC(y, n, 0)).toISOString().slice(0, 10) });
  };
  return (
    <section>
      <Title actions={lock}>Bénéfices</Title>
      <div className="mb-6 flex flex-wrap items-end gap-3">
        <label><span className="mb-1 block text-sm font-medium">Mois</span><input type="month" className="input" max={today().slice(0, 7)} value={r.from.slice(0, 7)} onChange={(e) => month(e.target.value)} /></label>
        <span className="pb-2 text-slate-600">ou</span><Range value={r} onChange={setR} />
      </div>
      <ErrorText>{error}</ErrorText>
      {d && <>
        <Figures items={[{ label: 'Bénéfice total', value: money(d.total), strong: true },
          ...(num(d.discounts) ? [{ label: 'Bénéfice avant remises', value: money(d.gross) }, { label: 'Remises accordées', value: money(d.discounts) }] : [])]} />
        <Table rows={d.rows.map((x) => ({ ...x, id: `${x.productId}|${x.unitCost}|${x.unitPrice}` }))} empty="Aucune vente sur cette période." columns={[
          { head: 'Désignation', cell: (x) => x.designation }, { head: 'Référence', cell: (x) => x.reference }, { head: 'Achat final', num: true, cell: (x) => money(x.unitCost) },
          { head: 'Prix de vente', num: true, cell: (x) => money(x.unitPrice) }, { head: 'Bénéfice unitaire', num: true, cell: (x) => money(x.unitProfit) },
          { head: 'Quantité vendue', num: true, cell: (x) => x.quantity }, { head: 'Bénéfice total', num: true, cell: (x) => <strong>{money(x.profit)}</strong> },
        ]} />
      </>}
    </section>
  );
}

export function PinForm({ onSaved }: { onSaved: () => void }) {
  const { busy, error, onSubmit } = useSubmit(async (d) => {
    if (d.get('pin') !== d.get('confirm')) throw new Error('Les deux codes sont différents.');
    await api('POST', '/settings/stock-pin', { pin: d.get('pin'), password: d.get('password') });
    onSaved();
  });
  const pin = { type: 'password', inputMode: 'numeric', pattern: '[0-9]{4}', maxLength: 4, autoComplete: 'off', required: true } as const;
  return (
    <form onSubmit={onSubmit} className="max-w-sm space-y-4">
      <Field label="Nouveau code PIN (4 chiffres)" name="pin" {...pin} />
      <Field label="Confirmer le code PIN" name="confirm" {...pin} />
      <Field label="Votre mot de passe" name="password" type="password" autoComplete="current-password" required />
      <ErrorText>{error}</ErrorText>
      <button className="btn-primary" disabled={busy}>Enregistrer le code</button>
    </form>
  );
}

const ENTITIES: Record<string, string> = {
  product: 'Pièces', purchase: 'Achats', sale: 'Ventes', return: 'Retours', client: 'Clients', payment: 'Versements', supplierPayment: 'Règlements fournisseurs', credit: 'Crédits ajoutés', orderDraft: 'À commander', specialOrder: 'Commandes spéciales',
  cashOut: 'Sorties de caisse', cashDay: 'Journées', user: 'Utilisateurs', setting: 'Paramètres',
};
const ACTIONS: Record<string, string> = {
  CREATE: 'Création', UPDATE: 'Modification', DELETE: 'Suppression', CANCEL: 'Annulation', CORRECT_STOCK: 'Correction de stock', CREATE_OWNER: 'Création du propriétaire', CHANGE_PASSWORD: 'Mot de passe changé',
  SET_PIN: 'Code PIN changé', OPEN: 'Ouverture', CLOSE: 'Clôture', REOPEN: 'Réouverture', BACKUP: 'Sauvegarde', RESTORE: 'Restauration', IMPORT: 'Import',
};
export function AuditLog() {
  const [entity, setEntity] = useState('');
  const list = useList<{ id: string; date: string; user: string; action: string; entity: string; entityId: string; details: unknown }>(`/audit${entity && `?entity=${entity}`}`);
  return (
    <section>
      <Title>Historique des opérations</Title>
      <label className="mb-4 block max-w-xs"><span className="mb-1 block text-sm font-medium">Type d'opération</span>
        <select className="input" value={entity} onChange={(e) => setEntity(e.target.value)}>
          <option value="">Toutes</option>{Object.entries(ENTITIES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select></label>
      <ErrorText>{list.error}</ErrorText>
      <Table rows={list.rows} empty="Aucune opération." columns={[
        { head: 'Date', cell: (a) => dateTime(a.date) }, { head: 'Utilisateur', cell: (a) => a.user }, { head: 'Opération', cell: (a) => ACTIONS[a.action] ?? a.action },
        { head: 'Élément', cell: (a) => `${ENTITIES[a.entity] ?? a.entity} ${a.entityId ?? ''}` },
        { head: 'Détails', cell: (a) => a.details !== null && <details><summary className="cursor-pointer text-brand">Voir</summary><pre className="max-w-xl whitespace-pre-wrap text-xs">{JSON.stringify(a.details, null, 1)}</pre></details> },
      ]} />
      <Pager {...list} />
    </section>
  );
}
