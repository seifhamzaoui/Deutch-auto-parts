import { Link } from 'react-router-dom';
import { can, date, money, useApp, useData, type Money } from '../lib';
import { ErrorText, Figures, Heading, Table, Title } from '../ui';

type Data = {
  turnoverToday?: Money; turnoverMonth?: Money; totalDebt?: Money; debtors?: number; paymentsTotal?: Money; references?: number;
  outOfStock?: number; lastSales?: { id: number; invoiceNo: string; client: string; date: string; total: Money }[];
  lastPayments?: { id: number; clientId: number; client: string; date: string; amount: Money }[];
};

export function Dashboard() {
  const { user } = useApp();
  const { data: d, error } = useData<Data>('/dashboard');
  const items = d ? [
    d.turnoverToday !== undefined && { label: "Chiffre d'affaires du jour", value: money(d.turnoverToday), strong: true },
    d.turnoverMonth !== undefined && { label: "Chiffre d'affaires du mois", value: money(d.turnoverMonth), strong: true },
    d.totalDebt !== undefined && { label: 'Créances restantes', value: money(d.totalDebt) },
    d.debtors !== undefined && { label: 'Clients débiteurs', value: d.debtors },
    d.paymentsTotal !== undefined && { label: 'Total des versements reçus', value: money(d.paymentsTotal) },
    d.references !== undefined && { label: 'Pièces différentes en stock', value: d.references },
    d.outOfStock !== undefined && { label: 'Pièces épuisées', value: d.outOfStock },
  ].filter((x) => !!x) : [];
  const links = [
    ['/vente', 'Nouvelle vente', can(user, 'SALES')], ['/achats/nouveau', 'Nouvel achat', can(user, 'PURCHASES')],
    ['/stock', 'Stock', can(user, 'STOCK_VIEW', 'STOCK_EDIT')], ['/clients', 'Clients', can(user, 'CLIENTS')],
    ['/credits', 'Crédits', can(user, 'CREDITS')], ['/journal', 'Journal', user.role === 'OWNER'],
    ['/factures', 'Factures', can(user, 'SALES', 'INVOICES')], ['/vehicule', 'Recherche par VIN', can(user, 'SALES', 'INVOICES')],
  ] as const;
  return (
    <section>
      <Title>Tableau de bord</Title>
      <div className="mb-6 flex flex-wrap gap-2">
        {links.filter((l) => l[2]).map(([to, label], i) => (
          <Link key={to} to={to} className={i === 0 ? 'btn-primary' : 'btn-secondary'}>{label}</Link>
        ))}
      </div>
      <ErrorText>{error}</ErrorText>
      {items.length > 0 && <Figures items={items} />}
      <div className="grid gap-x-10 lg:grid-cols-2">
        {d?.lastSales && (
          <div><Heading>Dernières ventes</Heading>
            <Table rows={d.lastSales} empty="Aucune vente pour le moment." columns={[
              { head: 'Facture', cell: (s) => <Link className="link" to={`/factures/${s.id}`}>{s.invoiceNo}</Link> },
              { head: 'Client', cell: (s) => s.client }, { head: 'Date', cell: (s) => date(s.date) },
              { head: 'Total', num: true, cell: (s) => money(s.total) },
            ]} /></div>
        )}
        {d?.lastPayments && (
          <div><Heading>Derniers versements</Heading>
            <Table rows={d.lastPayments} empty="Aucun versement pour le moment." columns={[
              { head: 'Client', cell: (p) => <Link className="link" to={`/clients/${p.clientId}`}>{p.client}</Link> },
              { head: 'Date', cell: (p) => date(p.date) }, { head: 'Montant', num: true, cell: (p) => money(p.amount) },
            ]} /></div>
        )}
      </div>
    </section>
  );
}
