import { useState } from 'react';
import { api } from '../api';
import { dateTime, useData, type Shop } from '../lib';
import { Dialog, ErrorText, Field, Heading, Table, Title, useSubmit } from '../ui';
import { PinForm } from './Owner';

const Done = ({ children }: { children: string }) => (children ? <p role="status" className="text-green-800">{children}</p> : null);

export function Settings() {
  const shop = useData<Shop>('/settings/shop');
  const [pinSaved, setPinSaved] = useState('');
  return (
    <section>
      <Title>Paramètres</Title>
      <Heading>Informations du magasin</Heading>
      <ErrorText>{shop.error}</ErrorText>
      {shop.data && <ShopForm shop={shop.data} />}
      <Backups />
      <ImportData />
      <Heading>Code PIN</Heading>
      <p className="mb-4 max-w-2xl text-slate-600">Un seul code pour tout : modifier ou supprimer un article du stock, ouvrir le Journal et les Bénéfices.</p>
      <PinForm onSaved={() => setPinSaved('Code PIN enregistré.')} />
      <Done>{pinSaved}</Done>
    </section>
  );
}

function ShopForm({ shop }: { shop: Shop }) {
  const [logo, setLogo] = useState(shop.logo);
  const [saved, setSaved] = useState('');
  const { busy, error, onSubmit } = useSubmit(async (d) => {
    setSaved('');
    await api('PUT', '/settings/shop', { name: d.get('name'), address: d.get('address'), phone: d.get('phone'), legal: d.get('legal'), footer: d.get('footer'), formula: d.get('formula'), logo });
    setSaved('Informations enregistrées.');
  });
  return (
    <form onSubmit={onSubmit} className="max-w-xl space-y-4">
      <Field label="Nom du magasin" name="name" defaultValue={shop.name} required />
      <Field label="Adresse" name="address" defaultValue={shop.address} />
      <Field label="Téléphone" name="phone" defaultValue={shop.phone} />
      <Field label="RC, NIF, NIS (facultatif)" name="legal" defaultValue={shop.legal} />
      <Field label="Message en bas de facture" name="footer" defaultValue={shop.footer} />
      <label className="block"><span className="mb-1 block text-sm font-medium">Formule au centre du tableau de bord</span>
        <textarea name="formula" className="input" dir="auto" rows={3} maxLength={1000} defaultValue={shop.formula} /></label>
      <Field label="Logo (PNG ou JPEG, 500 Ko maximum)" type="file" accept="image/png,image/jpeg" onChange={(e) => {
        const f = e.target.files?.[0];
        if (!f) return;
        const r = new FileReader();
        r.onload = () => setLogo(String(r.result));
        r.readAsDataURL(f);
      }} />
      {logo && <div className="flex items-center gap-4"><img src={logo} alt="Logo" className="max-h-20" /><button type="button" className="link" onClick={() => setLogo('')}>Retirer le logo</button></div>}
      <ErrorText>{error}</ErrorText><Done>{saved}</Done>
      <button className="btn-primary" disabled={busy}>Enregistrer</button>
    </form>
  );
}

type Files = { dir: string; localDir: string; available: boolean; error: string; files: { name: string; size: number; date: string; external: boolean }[] };
function Backups() {
  const { data: b, error, reload } = useData<Files>('/backups');
  const [restore, setRestore] = useState('');
  const [message, setMessage] = useState('');
  const dir = useSubmit(async (d) => { await api('PUT', '/backups/dir', { dir: d.get('dir') }); await reload(); });
  const now = useSubmit(async () => {
    setMessage('');
    const r = await api<{ warning: string }>('POST', '/backups');
    setMessage(r.warning ? '' : 'Sauvegarde effectuée.');
    await reload();
  });
  return (
    <>
      <Heading>Sauvegardes</Heading>
      <p className="mb-4 max-w-2xl text-slate-600">Une sauvegarde automatique est faite toutes les 6 heures quand le serveur est allumé. Les 60 dernières sont conservées.</p>
      <ErrorText>{error || b?.error || (b && !b.available ? `Le dossier ${b.dir} est inaccessible. Vérifiez que le disque est branché.` : '')}</ErrorText>
      {b && !b.dir && <p className="mb-3 max-w-2xl rounded-md bg-amber-100 px-3 py-2 text-amber-900">Les sauvegardes sont seulement sur le PC serveur. Indiquez un disque externe : si ce PC tombe en panne, vos données seront protégées.</p>}
      {b && (
        <form key={b.dir} onSubmit={dir.onSubmit} className="mb-4 flex max-w-xl flex-wrap items-end gap-2">
          <div className="min-w-64 flex-1"><Field label="Dossier sur un disque externe du PC serveur" name="dir" defaultValue={b.dir} placeholder="E:\Sauvegardes" /></div>
          <button className="btn-secondary" disabled={dir.busy}>Enregistrer</button>
        </form>
      )}
      <ErrorText>{dir.error || now.error}</ErrorText>
      <form onSubmit={now.onSubmit} className="mb-4 flex items-center gap-3"><button className="btn-primary" disabled={now.busy}>Sauvegarder maintenant</button><Done>{message}</Done></form>
      <div className="max-h-96 overflow-y-auto">
        <Table rows={b?.files.map((f) => ({ ...f, id: f.name }))} empty="Aucune sauvegarde pour le moment." columns={[
          { head: 'Date', cell: (f) => dateTime(f.date) }, { head: 'Fichier', cell: (f) => <span className="text-sm">{f.name}</span> },
          { head: 'Taille', num: true, cell: (f) => `${Math.max(1, Math.round(f.size / 1024))} Ko` }, { head: 'Disque externe', cell: (f) => (f.external ? 'Oui' : 'Non') },
          { head: 'Action', cell: (f) => <button className="link" onClick={() => setRestore(f.name)}>Restaurer</button> },
        ]} />
      </div>
      {restore && <Restore file={restore} onClose={() => setRestore('')} />}
    </>
  );
}

function ImportData() {
  const [file, setFile] = useState<File>();
  const [done, setDone] = useState('');
  return (
    <>
      <Heading>Importer des données</Heading>
      <p className="mb-4 max-w-2xl text-slate-600">Reprend les articles, achats, ventes, clients et fournisseurs d'un fichier préparé depuis votre ancien logiciel (.dapimport).</p>
      <label className="btn-secondary inline-block cursor-pointer focus-within:outline-2">Choisir un fichier
        <input type="file" accept=".dapimport" className="sr-only" onChange={(e) => { setDone(''); setFile(e.target.files?.[0]); e.target.value = ''; }} /></label>
      <div className="mt-3"><Done>{done}</Done></div>
      {file && <ImportDialog file={file} onClose={() => setFile(undefined)} onDone={(m) => { setFile(undefined); setDone(m); }} />}
    </>
  );
}

function ImportDialog({ file, onClose, onDone }: { file: File; onClose: () => void; onDone: (message: string) => void }) {
  const { busy, error, onSubmit } = useSubmit(async (d) => {
    const { counts: n, backup } = await api<{ counts: Record<string, number>; backup: string }>('POST', '/import', file, { 'x-password': encodeURIComponent(String(d.get('password'))) });
    const num = (t: string) => (n[t] ?? 0).toLocaleString('fr-FR');
    onDone(`Import terminé : ${num('Product')} articles (anciens articles supprimés compris), ${num('Purchase')} achats, ${num('Sale')} ventes, ${num('Client')} clients et ${num('Supplier')} fournisseurs. Sauvegarde de l'état précédent : ${backup}`);
  });
  return (
    <Dialog title="Importer des données" onClose={onClose}>
      <form onSubmit={onSubmit} className="space-y-4">
        <p>Fichier : <strong>{file.name}</strong></p>
        <p>Le stock, les achats, les ventes, les clients, les fournisseurs et le journal actuels seront <strong>remplacés</strong> par ceux du fichier. Les utilisateurs, les paramètres, le code PIN et les commandes à préparer sont conservés. Une sauvegarde est faite juste avant.</p>
        <Field label="Votre mot de passe" name="password" type="password" autoComplete="current-password" required />
        <ErrorText>{error}</ErrorText>
        <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Annuler</button><button className="btn-primary" disabled={busy}>{busy ? 'Import en cours…' : 'Remplacer et importer'}</button></div>
      </form>
    </Dialog>
  );
}

function Restore({ file, onClose }: { file: string; onClose: () => void }) {
  const { busy, error, onSubmit } = useSubmit(async (d) => {
    await api('POST', '/backups/restore', { file, password: d.get('password') });
    location.reload();
  });
  return (
    <Dialog title="Restaurer une sauvegarde" onClose={onClose}>
      <form onSubmit={onSubmit} className="space-y-4">
        <p>Toutes les données actuelles seront remplacées par celles de <strong>{file}</strong>. Une sauvegarde de l'état actuel est faite juste avant. Tous les utilisateurs devront se reconnecter.</p>
        <Field label="Votre mot de passe" name="password" type="password" autoComplete="current-password" required />
        <ErrorText>{error}</ErrorText>
        <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Annuler</button><button className="btn-primary" disabled={busy}>Remplacer les données</button></div>
      </form>
    </Dialog>
  );
}
