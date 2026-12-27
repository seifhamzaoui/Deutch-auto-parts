import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, desktop, getToken, isOlder, setOnExpired, setToken, subscribe, type Info, type User } from './api';
import { AppContext } from './lib';
import { ChooseRole, Login, ServerAddress, Setup } from './pages/Auth';
import { Shell } from './Shell';
import { CenterCard, ErrorText } from './ui';

type View = 'loading' | 'role' | 'server' | 'offline' | 'outdated' | 'setup' | 'login' | 'app';

export function App() {
  const [view, setView] = useState<View>('loading');
  const [server, setServer] = useState('');
  const [error, setError] = useState('');
  const [user, setUser] = useState<User | null>(null);
  const [online, setOnline] = useState(true);
  const [revision, setRevision] = useState(0);

  const signedIn = useCallback((u: User) => { setUser(u); setOnline(true); setView('app'); }, []);

  const start = useCallback(async () => {
    try {
      if (desktop) {
        const url = await desktop.getServer();
        setServer(url ?? '');
        if (!url) return setView('role');
      }
      const info = await api<Info>('GET', '/info');
      if (desktop && isOlder(desktop.version, info.minClientVersion)) return setView('outdated');
      if (info.needsSetup) return setView('setup');
      if (!getToken()) return setView('login');
      signedIn(await api<User>('GET', '/me'));
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return; // déjà renvoyé vers la connexion
      setError((e as Error).message);
      setView('offline');
    }
  }, [signedIn]);

  useEffect(() => {
    setOnExpired(() => { setToken(null); setUser(null); setView('login'); });
    void start();
  }, [start]);

  const userId = user?.id;
  useEffect(() => {
    if (!userId) return;
    const refresh = () => {
      setRevision((r) => r + 1);
      // Droits éventuellement modifiés par le propriétaire
      api<User>('GET', '/me').then(setUser).catch(() => {});
    };
    return subscribe(
      () => refresh(),
      (isOnline) => { setOnline(isOnline); if (isOnline) refresh(); },
    );
  }, [userId]);

  // Socket.IO ne se reconnecte pas seul quand le serveur ferme la session : /me tranche.
  useEffect(() => {
    if (online || !userId) return;
    const t = setInterval(() => { api<User>('GET', '/me').catch(() => {}); }, 3000);
    return () => clearInterval(t);
  }, [online, userId]);

  const logout = async () => {
    await api('POST', '/logout').catch(() => {});
    setToken(null);
    setUser(null);
    setView('login');
  };

  if (view === 'app' && user) {
    return <AppContext value={{ user, revision }}><Shell user={user} online={online} revision={revision} onLogout={logout} /></AppContext>;
  }
  if (view === 'login') return <Login onLogin={signedIn} onChangeServer={() => setView('server')} />;
  if (view === 'setup') return <Setup onLogin={signedIn} />;
  if (view === 'role') {
    return <ChooseRole onSaved={() => { setView('loading'); void start(); }} onJoin={() => setView('server')} />;
  }
  if (view === 'server') return <ServerAddress current={server} onSaved={() => { setView('loading'); void start(); }} />;
  if (view === 'outdated') {
    return (
      <CenterCard title="Mise à jour nécessaire">
        <p>Cette version n'est plus compatible avec le serveur. La mise à jour se télécharge si Internet est disponible ; le logiciel proposera ensuite de redémarrer.</p>
      </CenterCard>
    );
  }
  if (view === 'offline') {
    return (
      <CenterCard title="Serveur injoignable">
        <ErrorText>{error}</ErrorText>
        <button className="btn-primary w-full" onClick={() => void start()}>Réessayer</button>
        {desktop && <button className="btn-secondary w-full" onClick={() => setView('server')}>Changer l'adresse</button>}
      </CenterCard>
    );
  }
  return <CenterCard title="Chargement…">{null}</CenterCard>;
}
