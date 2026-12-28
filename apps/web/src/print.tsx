import type { jsPDF } from 'jspdf';
import { FileDown, Monitor, Printer } from 'lucide-react';
import { useEffect, useState } from 'react';
import { desktop } from './api';
import { money, useData, type Sale, type Shop } from './lib';
import { Dialog, ErrorText } from './ui';

type Documents = typeof import('./documents');
export type Make = (m: Documents, shop: Shop) => jsPDF;
const PRINTER = 'dap.printerA4';

/** « Imprimer A4 » : imprimante, aperçu à l'écran ou fichier PDF. */
export function PrintDialog({ title, file, make, onClose }: { title: string; file: string; make: Make; onClose: () => void }) {
  const shop = useData<Shop>('/settings/shop');
  const [printers, setPrinters] = useState<{ name: string; label: string; isDefault: boolean }[]>([]);
  const [printer, setPrinter] = useState('');
  const [pages, setPages] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    void desktop?.printers().then((list) => {
      setPrinters(list);
      const last = localStorage.getItem(PRINTER);
      setPrinter((list.find((p) => p.name === last) ?? list.find((p) => p.isDefault) ?? list[0])?.name ?? '');
    }).catch(() => {});
  }, []);
  const run = async (action: (m: Documents, doc: jsPDF) => Promise<unknown>) => {
    setBusy(true); setError('');
    try {
      const m = await import('./documents');
      await action(m, make(m, shop.data!));
    } catch (e) {
      setError(`Opération impossible : ${(e as Error).message}`);
    }
    setBusy(false);
  };
  const print = () => run(async (m, doc) => {
    if (printer) localStorage.setItem(PRINTER, printer);
    await m.printPdf(doc, printer || undefined);
    onClose();
  });
  const wait = busy || !shop.data;
  if (pages) {
    return (
      <Dialog wide title={`Aperçu : ${title}`} onClose={onClose}>
        <div className="max-h-[70vh] space-y-4 overflow-y-auto bg-slate-200 p-4">
          {pages.map((src, i) => <img key={i} src={src} alt={`Page ${i + 1}`} className="mx-auto w-full max-w-3xl bg-white shadow" />)}
        </div>
        <ErrorText>{error}</ErrorText>
        <div className="mt-4 flex justify-end gap-2">
          <button className="btn-secondary" onClick={onClose}>Quitter</button>
          <button className="btn-primary" disabled={wait} onClick={() => void print()}><Printer size={18} /> Imprimer quand même</button>
        </div>
      </Dialog>
    );
  }
  const choice = 'flex w-full items-center gap-3 rounded-md border border-slate-300 px-4 py-3 text-left hover:bg-slate-50 disabled:opacity-50';
  return (
    <Dialog title={title} onClose={onClose}>
      <div className="space-y-3">
        <button className={choice} disabled={wait} onClick={() => void print()}><Printer /> <span><strong className="block">Sortie imprimante</strong>Envoyer directement à l'imprimante</span></button>
        {printers.length > 0 && (
          <label className="flex items-center gap-2 pl-4 text-sm">Imprimante A4
            <select className="input-sm w-auto! max-w-full" value={printer} onChange={(e) => setPrinter(e.target.value)}>
              {printers.map((p) => <option key={p.name} value={p.name}>{p.label}</option>)}
            </select></label>
        )}
        <button className={choice} disabled={wait} onClick={() => void run(async (m, doc) => setPages(await m.pageImages(doc, 2)))}><Monitor /> <span><strong className="block">Sortie écran</strong>Voir le document avant d'imprimer</span></button>
        <button className={choice} disabled={wait} onClick={() => void run(async (m, doc) => { if (await m.savePdf(doc, `${file}.pdf`)) onClose(); })}><FileDown /> <span><strong className="block">Sortie PDF</strong>Choisir le nom du fichier et le dossier</span></button>
        <ErrorText>{error || shop.error}</ErrorText>
      </div>
    </Dialog>
  );
}

/** Impression d'une facture : si le client a une ancienne dette, demande d'abord s'il faut la montrer. */
export function InvoicePrint({ sale: s, shop, format, onClose }: { sale: Sale; shop: Shop; format: 'A4' | 'ticket'; onClose: () => void }) {
  const old = Number(s.debt?.previous ?? 0);
  const [withDebt, setWithDebt] = useState<boolean | null>(old > 0 ? null : false);
  const [error, setError] = useState('');
  const ticket = async (debt: boolean) => {
    try {
      const m = await import('./documents');
      await m.printPdf(m.invoiceTicket(s, shop, debt));
      onClose();
    } catch (e) { setError(`Impression impossible : ${(e as Error).message}`); }
  };
  useEffect(() => { if (format === 'ticket' && withDebt !== null) void ticket(withDebt); }, [withDebt]);
  if (withDebt === null) {
    return (
      <Dialog title={`Imprimer ${s.invoiceNo}`} onClose={onClose}>
        <p className="mb-4">{s.client.name} a d'anciennes dettes impayées : <strong>{money(old)}</strong>. Que doit montrer la facture ?</p>
        <div className="space-y-3">
          <button className="btn-secondary w-full" onClick={() => setWithDebt(true)}>Facture avec le solde total restant à payer</button>
          <button className="btn-secondary w-full" onClick={() => setWithDebt(false)}>Facture de l'achat actuel uniquement</button>
        </div>
        <p className="mt-4 text-sm text-slate-600">Ce choix ne change que le papier : les dettes restent dans le compte du client.</p>
      </Dialog>
    );
  }
  if (format === 'A4') return <PrintDialog title={`Imprimer ${s.invoiceNo}`} file={s.invoiceNo} make={(m, x) => m.invoiceA4(s, x, withDebt)} onClose={onClose} />;
  return error ? <Dialog title={`Imprimer ${s.invoiceNo}`} onClose={onClose}><ErrorText>{error}</ErrorText></Dialog> : null;
}
