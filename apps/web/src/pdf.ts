import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { parseInvoice, type Word } from './invoiceParser';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
const vendor = new URL('vendor/', document.baseURI).href;
export const openPdf = (data: ArrayBuffer) => pdfjs.getDocument({
  data, standardFontDataUrl: `${vendor}pdf/standard_fonts/`, cMapUrl: `${vendor}pdf/cmaps/`, cMapPacked: true, wasmUrl: `${vendor}pdf/wasm/`,
}).promise;

/** Le mode « print » continue même si la fenêtre est cachée ou réduite. */
export async function renderPage(doc: pdfjs.PDFDocumentProxy, n: number, scale: number) {
  const page = await doc.getPage(n);
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  await page.render({ canvas, viewport, intent: 'print' }).promise;
  return canvas;
}

async function ocr(doc: pdfjs.PDFDocumentProxy, onProgress: (s: string) => void) {
  const { createWorker, OEM, PSM } = await import('tesseract.js');
  const worker = await createWorker('fra', OEM.LSTM_ONLY, {
    workerPath: `${vendor}ocr/worker.min.js`, corePath: `${vendor}ocr`, langPath: `${vendor}ocr`,
    workerBlobURL: false, cacheMethod: 'none',
  });
  try {
    await worker.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_BLOCK, preserve_interword_spaces: '1' });
    const pages: Word[][] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      onProgress(`Lecture du document scanné : page ${n} sur ${doc.numPages}…`);
      const canvas = await renderPage(doc, n, 3);
      const { data } = await worker.recognize(canvas, {}, { blocks: true });
      const words = (data.blocks ?? []).flatMap((b) => b.paragraphs.flatMap((p) => p.lines.flatMap((l) => l.words.map((w) => ({
        text: w.text.replace(/[|_]/g, ''), x: w.bbox.x0, w: w.bbox.x1 - w.bbox.x0,
        // Hauteur de la ligne : celle d'un mot varie selon ses lettres
        y: l.bbox.y0, h: l.bbox.y1 - l.bbox.y0,
      })))));
      pages.push(words);
    }
    return pages;
  } finally {
    await worker.terminate();
  }
}

export async function readInvoice(file: File, onProgress: (s: string) => void) {
  if (file.size > 30_000_000) throw new Error('Fichier trop volumineux (30 Mo maximum).');
  onProgress('Lecture du PDF…');
  let doc: pdfjs.PDFDocumentProxy;
  try {
    doc = await openPdf(await file.arrayBuffer());
  } catch {
    throw new Error("Ce fichier n'est pas un PDF lisible, ou il est protégé par un mot de passe.");
  }
  try {
    if (doc.numPages > 30) throw new Error('Ce document dépasse 30 pages.');
    let pages: Word[][] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const { height } = page.getViewport({ scale: 1 });
      const { items } = await page.getTextContent();
      pages.push(items.flatMap((i) => {
        if (!('str' in i) || !i.str.trim()) return [];
        const h = i.height || Math.hypot(i.transform[2], i.transform[3]);
        return [{ text: i.str, x: i.transform[4], y: height - i.transform[5] - h, w: i.width, h }];
      }));
    }
    // Presque aucun texte : le PDF est une image scannée
    const scanned = pages.reduce((n, p) => n + p.reduce((m, w) => m + w.text.length, 0), 0) < 40 * doc.numPages;
    if (scanned) pages = await ocr(doc, onProgress);
    return { ...parseInvoice(pages), scanned };
  } finally {
    await doc.loadingTask.destroy();
  }
}
