import { useEffect, useState } from 'react';
import { api, desktop, type Info, type UpdateState } from '../api';
import { ErrorText, Figures, Title } from '../ui';

const RELEASES = 'https://github.com/seifhamzaoui/Deutch-auto-parts/releases/latest';

export function useUpdate() {
  const [state, setState] = useState<UpdateState>({ status: 'unavailable' });
  useEffect(() => {
    if (!desktop) return;
    const off = desktop.onUpdate(setState);
    void desktop.getUpdate().then(setState);
    return off;
  }, []);
  return state;
}

export function Updates() {
  const u = useUpdate();
  const [server, setServer] = useState('');
  const [error, setError] = useState('');
  useEffect(() => { api<Info>('GET', '/info').then((i) => setServer(i.version), (e) => setError(e.message)); }, []);
  const busy = u.status === 'checking' || u.status === 'downloading';
  return (
    <section className="max-w-2xl">
      <Title>Mises à jour</Title>
      <ErrorText>{error}</ErrorText>
      <Figures items={[
        ...(desktop ? [{ label: 'Version de ce PC', value: desktop.version, strong: true }] : []), { label: 'Version du serveur', value: server || '…' },
      ]} />
      {!desktop ? (
        <p>Les mises à jour s'installent depuis le logiciel PC, dans cette même page. Vous pouvez aussi <a className="link" href={RELEASES} target="_blank" rel="noreferrer">télécharger la dernière version sur GitHub</a>.</p>
      ) : (
        <>
          <p role="status" className="mb-4">
            {u.status === 'unavailable' && "Les mises à jour fonctionnent uniquement dans le logiciel installé."}
            {u.status === 'idle' && 'Recherchez une nouvelle version sur GitHub. Internet est nécessaire.'}
            {u.status === 'checking' && 'Recherche en cours…'}
            {u.status === 'none' && 'Ce PC a la dernière version.'}
            {u.status === 'downloading' && `Téléchargement de la version ${u.version} : ${u.percent ?? 0} %. Vous pouvez continuer à travailler.`}
            {u.status === 'ready' && `La version ${u.version} est prête. Terminez votre saisie : le logiciel va redémarrer.`}
            {u.status === 'error' && 'Mise à jour impossible. Vérifiez la connexion Internet, puis réessayez.'}
          </p>
          {u.status === 'downloading' && <progress className="mb-4 w-full" max={100} value={u.percent ?? 0} />}
          {u.status === 'ready'
            ? <button className="btn-primary" onClick={() => desktop!.installUpdate()}>Installer et redémarrer</button>
            : <button className="btn-primary" disabled={busy || u.status === 'unavailable'} onClick={() => desktop!.checkUpdate()}>Rechercher une mise à jour</button>}
          <p className="mt-6 text-sm text-slate-600">Mettez d'abord à jour le PC serveur, quand personne ne travaille : les autres postes sont coupés pendant l'installation. Les données sont sauvegardées si la base doit évoluer.</p>
        </>
      )}
    </section>
  );
}
