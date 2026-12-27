import { Plus } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, PERMISSIONS, type Permission, type User } from '../api';
import { ErrorText, Field, useSubmit } from '../ui';

export function Users({ revision }: { revision: number }) {
  const [users, setUsers] = useState<User[] | null>(null);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<User | 'new' | null>(null);

  const load = useCallback(async () => {
    try {
      setUsers(await api<User[]>('GET', '/users'));
      setError('');
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => { void load(); }, [load, revision]);

  return (
    <section>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold text-navy">Utilisateurs</h1>
        <button className="btn-primary" onClick={() => setEditing('new')}><Plus size={18} /> Nouvel employé</button>
      </div>
      <ErrorText>{error}</ErrorText>
      <ul className="divide-y divide-slate-200 border-y border-slate-200">
        {users?.map((u) => (
          <li key={u.id} className="flex items-center justify-between gap-4 py-4">
            <div className={u.active ? '' : 'opacity-60'}>
              <div className="font-medium">
                {u.fullName} <span className="font-normal text-slate-500">({u.username})</span>
                {!u.active && <span className="ml-2 text-sm text-red-700">Désactivé</span>}
              </div>
              <div className="text-sm text-slate-600">
                {u.role === 'OWNER'
                  ? 'Propriétaire, tous les droits'
                  : u.permissions.map((p) => PERMISSIONS[p]).join(', ') || 'Aucun droit'}
              </div>
            </div>
            {u.role === 'EMPLOYEE' && (
              <button className="btn-secondary" onClick={() => setEditing(u)}>Modifier</button>
            )}
          </li>
        ))}
      </ul>
      {editing && (
        <UserForm
          user={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); void load(); }}
        />
      )}
    </section>
  );
}

function UserForm({ user, onClose, onSaved }: { user: User | null; onClose: () => void; onSaved: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  const { busy, error, onSubmit } = useSubmit(async (d) => {
    const common = { fullName: d.get('fullName'), permissions: d.getAll('permissions') };
    const password = String(d.get('password'));
    if (user) {
      await api('PATCH', `/users/${user.id}`, {
        ...common, active: d.get('active') === 'on', ...(password && { password }),
      });
    } else {
      await api('POST', '/users', { ...common, username: d.get('username'), password });
    }
    onSaved();
  });
  return (
    <dialog ref={dialog} onClose={onClose} className="m-auto w-full max-w-md rounded-lg p-6 backdrop:bg-navy/60">
      <h2 className="mb-4 text-xl font-semibold text-navy">{user ? `Modifier ${user.fullName}` : 'Nouvel employé'}</h2>
      <form onSubmit={onSubmit} className="space-y-4">
        <Field label="Nom et prénom" name="fullName" defaultValue={user?.fullName} required />
        {!user && <Field label="Identifiant" name="username" autoComplete="off" autoCapitalize="none" required />}
        <Field
          label={user ? 'Nouveau mot de passe (laisser vide pour ne pas changer)' : 'Mot de passe (8 caractères minimum)'}
          name="password" type="password" minLength={8} autoComplete="new-password" required={!user}
        />
        <fieldset>
          <legend className="mb-1 text-sm font-medium">Droits</legend>
          <div className="grid gap-1 sm:grid-cols-2">
            {(Object.keys(PERMISSIONS) as Permission[]).map((p) => (
              <label key={p} className="flex items-center gap-2 py-1">
                <input type="checkbox" name="permissions" value={p} defaultChecked={user?.permissions.includes(p)} />
                {PERMISSIONS[p]}
              </label>
            ))}
          </div>
          <p className="mt-2 text-sm text-slate-600">Le Journal et les Bénéfices restent réservés au propriétaire.</p>
        </fieldset>
        {user && (
          <label className="flex items-center gap-2">
            <input type="checkbox" name="active" defaultChecked={user.active} /> Compte actif
          </label>
        )}
        <ErrorText>{error}</ErrorText>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>Annuler</button>
          <button className="btn-primary" disabled={busy}>Enregistrer</button>
        </div>
      </form>
    </dialog>
  );
}
