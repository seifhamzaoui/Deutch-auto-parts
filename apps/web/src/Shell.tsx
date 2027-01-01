import {
  BarChart3, BookOpen, Car, ClipboardList, Star, CreditCard, FileText, History, KeyRound, LayoutDashboard, LogOut, Menu,
  Package, RefreshCw, Settings, ShoppingCart, Truck, UserCog, Users as UsersIcon, X, type LucideIcon,
} from 'lucide-react';
import { useState } from 'react';
import { Navigate, NavLink, Route, Routes } from 'react-router-dom';
import type { Permission, User } from './api';
import { can } from './lib';
import { ChangePassword } from './pages/Auth';
import { ClientDetail, Clients, Credits } from './pages/Clients';
import { Dashboard } from './pages/Dashboard';
import { OrderDrafts, SpecialOrders } from './pages/Orders';
import { AuditLog, Journal, Profits } from './pages/Owner';
import { EditPurchase, NewPurchase, PurchaseDetail, Purchases, SupplierDetail } from './pages/Purchases';
import { EditSale, InvoiceDetail, Invoices, NewSale, Vehicle, VehicleFile } from './pages/Sales';
import { Settings as SettingsPage } from './pages/Settings';
import { Stock } from './pages/Stock';
import { Updates, useUpdate } from './pages/Updates';
import { Users } from './pages/Users';
import { Brand } from './ui';

type Item = { label: string; icon: LucideIcon; to: string; permission?: Permission[]; ownerOnly?: boolean; exact?: boolean };
const MENU: Item[] = [
  { label: 'Tableau de bord', icon: LayoutDashboard, to: '/', exact: true },
  { label: 'Nouvelle vente', icon: ShoppingCart, to: '/vente', permission: ['SALES'] },
  { label: 'Stock', icon: Package, to: '/stock', permission: ['STOCK_VIEW', 'STOCK_EDIT'] },
  { label: 'Achats', icon: Truck, to: '/achats', permission: ['PURCHASES'] },
  { label: 'À commander', icon: ClipboardList, to: '/a-commander', permission: ['PURCHASES'] },
  { label: 'Commande spéciale client', icon: Star, to: '/commandes-speciales', permission: ['PURCHASES', 'SALES'] },
  { label: 'Factures', icon: FileText, to: '/factures', permission: ['SALES', 'INVOICES'] },
  { label: 'Clients', icon: UsersIcon, to: '/clients', permission: ['CLIENTS', 'CREDITS'] },
  { label: 'Crédits', icon: CreditCard, to: '/credits', permission: ['CREDITS'] },
  { label: 'Recherche VIN', icon: Car, to: '/vehicule', permission: ['SALES', 'INVOICES'] },
  { label: 'Journal', icon: BookOpen, to: '/journal', ownerOnly: true },
  { label: 'Bénéfices', icon: BarChart3, to: '/benefices', ownerOnly: true },
  { label: 'Utilisateurs', icon: UserCog, to: '/utilisateurs', ownerOnly: true },
  { label: 'Historique', icon: History, to: '/historique', ownerOnly: true },
  { label: 'Paramètres', icon: Settings, to: '/parametres', ownerOnly: true },
];

type Props = { user: User; online: boolean; revision: number; onLogout: () => void };

export function Shell({ user, online, revision, onLogout }: Props) {
  const [open, setOpen] = useState(false);
  const update = useUpdate();
  const owner = user.role === 'OWNER';
  const items = MENU.filter((i) => owner || (!i.ownerOnly && (!i.permission || can(user, ...i.permission))));
  const row = 'flex w-full items-center gap-3 rounded-md px-3 py-2 text-left';

  return (
    <div className="min-h-dvh md:flex">
      <header className="flex items-center justify-between bg-navy p-4 text-white md:hidden">
        <Brand />
        <button aria-label={open ? 'Fermer le menu' : 'Ouvrir le menu'} aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? <X /> : <Menu />}
        </button>
      </header>
      <aside className={`${open ? 'flex' : 'hidden'} flex-col bg-navy p-4 text-white md:sticky md:top-0 md:flex md:h-dvh md:w-64 md:shrink-0 md:overflow-y-auto`}>
        <div className="mb-6 hidden border-b-2 border-accent pb-4 md:block"><Brand /></div>
        <nav className="flex-1 space-y-1">
          {items.map(({ label, icon: Icon, to, exact }) => (
            <NavLink key={to} to={to} end={exact} onClick={() => setOpen(false)}
              className={({ isActive }) => `${row} ${isActive ? 'bg-brand' : 'hover:bg-navy-light'}`}>
              <Icon size={18} /> {label}
            </NavLink>
          ))}
        </nav>
        <div className="mt-4 space-y-1 border-t border-white/20 pt-4 text-sm">
          <div className="px-3 pb-2">{user.fullName}</div>
          <NavLink to="/mises-a-jour" onClick={() => setOpen(false)} className={`${row} hover:bg-navy-light`}>
            <RefreshCw size={16} /> Mises à jour
            {update.status === 'ready' && <span className="ml-auto rounded bg-accent px-1.5 text-xs">Prête</span>}
          </NavLink>
          <NavLink to="/mot-de-passe" onClick={() => setOpen(false)} className={`${row} hover:bg-navy-light`}>
            <KeyRound size={16} /> Mot de passe
          </NavLink>
          <button className={`${row} hover:bg-navy-light`} onClick={onLogout}><LogOut size={16} /> Se déconnecter</button>
        </div>
      </aside>
      <main className="min-w-0 flex-1">
        {!online && (
          <p role="status" className="bg-amber-100 px-4 py-2 text-sm text-amber-900">
            Connexion au serveur interrompue. Nouvelle tentative en cours…
          </p>
        )}
        <div className="p-4 md:p-8">
          <Routes>
            <Route path="/" element={<Dashboard />} />
            {can(user, 'SALES') && <Route path="/vente" element={<NewSale />} />}
            {can(user, 'SALES') && <Route path="/factures/:id/modifier" element={<EditSale />} />}
            {can(user, 'STOCK_VIEW', 'STOCK_EDIT') && <Route path="/stock" element={<Stock />} />}
            {can(user, 'PURCHASES', 'SALES') && <Route path="/commandes-speciales" element={<SpecialOrders />} />}
            {can(user, 'PURCHASES') && <>
              <Route path="/a-commander" element={<OrderDrafts />} />
              <Route path="/achats" element={<Purchases />} />
              <Route path="/achats/nouveau" element={<NewPurchase />} />
              <Route path="/achats/fournisseur/:id" element={<SupplierDetail />} />
              <Route path="/achats/:id" element={<PurchaseDetail />} />
              <Route path="/achats/:id/modifier" element={<EditPurchase />} />
            </>}
            {can(user, 'SALES', 'INVOICES') && <>
              <Route path="/factures" element={<Invoices />} />
              <Route path="/factures/:id" element={<InvoiceDetail />} />
              <Route path="/vehicule" element={<Vehicle />} />
              <Route path="/vehicule/:vin" element={<VehicleFile />} />
            </>}
            {can(user, 'CLIENTS', 'CREDITS') && <>
              <Route path="/clients" element={<Clients />} />
              <Route path="/clients/:id" element={<ClientDetail />} />
            </>}
            {can(user, 'CREDITS') && <Route path="/credits" element={<Credits />} />}
            {owner && <>
              <Route path="/journal" element={<Journal />} />
              <Route path="/benefices" element={<Profits />} />
              <Route path="/utilisateurs" element={<Users revision={revision} />} />
              <Route path="/historique" element={<AuditLog />} />
              <Route path="/parametres" element={<SettingsPage />} />
            </>}
            <Route path="/mises-a-jour" element={<Updates />} />
            <Route path="/mot-de-passe" element={<ChangePassword />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </div>
      </main>
    </div>
  );
}
