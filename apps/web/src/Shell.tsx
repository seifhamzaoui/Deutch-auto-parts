import {
  BarChart3, BookOpen, CreditCard, FileText, KeyRound, LayoutDashboard, LogOut, Menu,
  Package, ShoppingCart, Truck, UserCog, Users as UsersIcon, X, type LucideIcon,
} from 'lucide-react';
import { useState } from 'react';
import { Navigate, NavLink, Route, Routes } from 'react-router-dom';
import type { Permission, User } from './api';
import { ChangePassword } from './pages/Auth';
import { Users } from './pages/Users';
import { Brand } from './ui';

/** `to` absent = module pas encore développé. */
type Item = { label: string; icon: LucideIcon; to?: string; permission?: Permission; ownerOnly?: boolean };
const MENU: Item[] = [
  { label: 'Tableau de bord', icon: LayoutDashboard, to: '/' },
  { label: 'Stock', icon: Package, permission: 'STOCK_VIEW' },
  { label: 'Achats', icon: Truck, permission: 'PURCHASES' },
  { label: 'Ventes', icon: ShoppingCart, permission: 'SALES' },
  { label: 'Clients', icon: UsersIcon, permission: 'CLIENTS' },
  { label: 'Crédits', icon: CreditCard, permission: 'CREDITS' },
  { label: 'Factures', icon: FileText, permission: 'INVOICES' },
  { label: 'Journal', icon: BookOpen, ownerOnly: true },
  { label: 'Bénéfices', icon: BarChart3, ownerOnly: true },
  { label: 'Utilisateurs', icon: UserCog, to: '/utilisateurs', ownerOnly: true },
];

type Props = { user: User; online: boolean; revision: number; onLogout: () => void };

export function Shell({ user, online, revision, onLogout }: Props) {
  const [open, setOpen] = useState(false);
  const owner = user.role === 'OWNER';
  const items = MENU.filter((i) => owner || (!i.ownerOnly && (!i.permission || user.permissions.includes(i.permission))));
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
          {items.map(({ label, icon: Icon, to }) =>
            to ? (
              <NavLink key={label} to={to} end onClick={() => setOpen(false)}
                className={({ isActive }) => `${row} ${isActive ? 'bg-brand' : 'hover:bg-navy-light'}`}>
                <Icon size={18} /> {label}
              </NavLink>
            ) : (
              <div key={label} aria-disabled className={`${row} text-white/60`}>
                <Icon size={18} /> {label} <span className="ml-auto text-xs">À venir</span>
              </div>
            ),
          )}
        </nav>
        <div className="mt-4 space-y-1 border-t border-white/20 pt-4 text-sm">
          <div className="px-3 pb-2">{user.fullName}</div>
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
            <Route path="/" element={
              <section>
                <h1 className="text-2xl font-semibold text-navy">Bonjour {user.fullName}</h1>
                <p className="mt-2 text-slate-600">Les chiffres du magasin apparaîtront ici avec les modules Stock et Ventes.</p>
              </section>
            } />
            {owner && <Route path="/utilisateurs" element={<Users revision={revision} />} />}
            <Route path="/mot-de-passe" element={<ChangePassword />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </div>
      </main>
    </div>
  );
}
