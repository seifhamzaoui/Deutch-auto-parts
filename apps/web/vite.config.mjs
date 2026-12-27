import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { cpSync, mkdirSync } from 'node:fs';
import { defineConfig } from 'vite';

// OCR et polices PDF servis localement : tout doit fonctionner sans Internet.
const modules = new URL('../../node_modules/', import.meta.url);
const pub = new URL('./public/vendor/', import.meta.url);
mkdirSync(pub, { recursive: true });
for (const [from, to] of [
  ['tesseract.js/dist/worker.min.js', 'ocr/worker.min.js'],
  ['tesseract.js-core/tesseract-core-lstm.wasm.js', 'ocr/tesseract-core-lstm.wasm.js'],
  ['tesseract.js-core/tesseract-core-simd-lstm.wasm.js', 'ocr/tesseract-core-simd-lstm.wasm.js'],
  ['@tesseract.js-data/fra/4.0.0_best_int/fra.traineddata.gz', 'ocr/fra.traineddata.gz'],
  ['pdfjs-dist/standard_fonts', 'pdf/standard_fonts'],
  ['pdfjs-dist/cmaps', 'pdf/cmaps'],
  ['pdfjs-dist/wasm', 'pdf/wasm'],
]) cpSync(new URL(from, modules), new URL(to, pub), { recursive: true });

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: { chunkSizeWarningLimit: 1500 },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': 'http://127.0.0.1:3000',
      '/socket.io': { target: 'http://127.0.0.1:3000', ws: true },
    },
  },
});
