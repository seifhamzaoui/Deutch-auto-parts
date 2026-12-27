import { api, desktop, setToken, type User } from '../api';
import { CenterCard, ErrorText, Field, useSubmit } from '../ui';

type Session = { token: string; user: User };
type Props = { onLogin: (u: User) => void };

const checkConfirm = (d: FormData) => {
  if (d.get('password') !== d.get('confirm')) throw new Error('Les mots de passe ne correspondent pas.');
};

export function Login({ onLogin, onChangeServer }: Props & { onChangeServer: () => void }) {
  const { busy, error, onSubmit } = useSubmit(async (d) => {
    const s = await api<Session>('POST', '/login', { username: d.get('username'), password: d.get('password') });
    setToken(s.token);
    onLogin(s.user);
  });
  return (
    <CenterCard title="Connexion">
      <form onSubmit={onSubmit} className="space-y-4">
        <Field label="Identifiant" name="username" autoComplete="username" autoCapitalize="none" autoFocus required />
        <Field label="Mot de passe" name="password" type="password" autoComplete="current-password" required />
        <ErrorText>{error}</ErrorText>
        <button className="btn-primary w-full" disabled={busy}>Se connecter</button>
      </form>
      {desktop && (
        <button className="w-full text-sm text-brand hover:underline" onClick={onChangeServer}>
          Changer l'adresse du serveur
        </button>
      )}
    </CenterCard>
  );
}

export function Setup({ onLogin }: Props) {
  const { busy, error, onSubmit } = useSubmit(async (d) => {
    checkConfirm(d);
    const s = await api<Session>('POST', '/setup', {
      username: d.get('username'), fullName: d.get('fullName'), password: d.get('password'),
    });
    setToken(s.token);
    onLogin(s.user);
  });
  return (
    <CenterCard title="Compte propriétaire">
      <p className="text-sm text-slate-600">
        Première utilisation : créez le compte du propriétaire. Cette étape se fait depuis le PC serveur.
      </p>
      <form onSubmit={onSubmit} className="space-y-4">
        <Field label="Nom et prénom" name="fullName" required autoFocus />
        <Field label="Identifiant" name="username" autoComplete="username" autoCapitalize="none" required />
        <Field label="Mot de passe (8 caractères minimum)" name="password" type="password" minLength={8} autoComplete="new-password" required />
        <Field label="Confirmer le mot de passe" name="confirm" type="password" autoComplete="new-password" required />
        <ErrorText>{error}</ErrorText>
        <button className="btn-primary w-full" disabled={busy}>Créer le compte</button>
      </form>
    </CenterCard>
  );
}

/** Premier lancement du logiciel PC : le même installateur sert au serveur et aux postes. */
export function ChooseRole({ onSaved, onJoin }: { onSaved: () => void; onJoin: () => void }) {
  const { busy, error, onSubmit } = useSubmit(async () => {
    const r = await desktop!.startLocalServer();
    if (!r.ok) throw new Error(r.error);
    onSaved();
  });
  return (
    <CenterCard title="Installation de ce PC">
      <form onSubmit={onSubmit} className="space-y-2">
        <button className="btn-primary w-full" disabled={busy}>
          {busy ? 'Préparation de la base de données…' : 'Ce PC est le serveur du magasin'}
        </button>
        <p className="text-sm text-slate-600">À choisir sur un seul PC. Il garde toutes les données et doit rester allumé.</p>
      </form>
      <div className="space-y-2">
        <button className="btn-secondary w-full" disabled={busy} onClick={onJoin}>Rejoindre un serveur existant</button>
        <p className="text-sm text-slate-600">Pour tous les autres PC du magasin.</p>
      </div>
      <ErrorText>{error}</ErrorText>
    </CenterCard>
  );
}

export function ServerAddress({ current, onSaved }: { current: string; onSaved: () => void }) {
  const { busy, error, onSubmit } = useSubmit(async (d) => {
    const r = await desktop!.setServer(String(d.get('url')));
    if (!r.ok) throw new Error(r.error);
    onSaved();
  });
  return (
    <CenterCard title="Adresse du serveur">
      <form onSubmit={onSubmit} className="space-y-4">
        <Field label="Adresse du PC serveur" name="url" defaultValue={current} placeholder="192.168.1.10" required autoFocus />
        <ErrorText>{error}</ErrorText>
        <button className="btn-primary w-full" disabled={busy}>{busy ? 'Vérification…' : 'Enregistrer'}</button>
      </form>
    </CenterCard>
  );
}

export function ChangePassword() {
  const { busy, error, onSubmit } = useSubmit(async (d) => {
    checkConfirm(d);
    await api('POST', '/me/password', { currentPassword: d.get('current'), newPassword: d.get('password') });
    alert('Mot de passe modifié.');
    location.hash = '#/';
  });
  return (
    <section className="max-w-sm">
      <h1 className="mb-6 text-2xl font-semibold text-navy">Mon mot de passe</h1>
      <form onSubmit={onSubmit} className="space-y-4">
        <Field label="Mot de passe actuel" name="current" type="password" autoComplete="current-password" required />
        <Field label="Nouveau mot de passe" name="password" type="password" minLength={8} autoComplete="new-password" required />
        <Field label="Confirmer" name="confirm" type="password" autoComplete="new-password" required />
        <ErrorText>{error}</ErrorText>
        <button className="btn-primary" disabled={busy}>Enregistrer</button>
      </form>
    </section>
  );
}
