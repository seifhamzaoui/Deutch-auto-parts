import { Link } from 'react-router-dom';
import { can, date, money, useApp, useData, type Money, type Shop } from '../lib';
import { ErrorText, Figures, Heading, Table, Title } from '../ui';

type Data = {
  debtors?: number; references?: number; lastSales?: { id: number; invoiceNo: string; client: string; date: string; total: Money }[];
  lastPayments?: { id: number; clientId: number; client: string; date: string; amount: Money }[];
};

export function Dashboard() {
  const { user } = useApp();
  const { data: d, error } = useData<Data>('/dashboard');
  const formula = useData<Shop>('/settings/shop').data?.formula;
  const items = d ? [
    d.references !== undefined && { label: 'Pièces différentes en stock', value: d.references },
    d.debtors !== undefined && { label: 'Clients débiteurs', value: d.debtors },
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
      {formula ? (
        <p dir="auto" className="formula mx-auto my-10 max-w-4xl whitespace-pre-line text-center text-navy">{formula}</p>
      ) : formula === '' && user.role === 'OWNER' && (
        <p className="my-10 text-center text-slate-600">La formule du tableau de bord s'affichera ici. <Link className="link" to="/parametres">Écrire la formule dans Paramètres</Link></p>
      )}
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
