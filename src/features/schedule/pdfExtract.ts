/**
 * Lettura del PDF dell'orario con pdf.js: testo con posizioni e linee orizzontali della griglia.
 * Caricato solo quando si importa un orario.
 */
import type { PdfExtract, PdfText } from './parse';

type Matrix = [number, number, number, number, number, number];
const mul = (m: Matrix, n: number[]): Matrix => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
];
const apply = (m: Matrix, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

export async function extractPdf(data: ArrayBuffer): Promise<PdfExtract> {
  const pdfjs = await import('pdfjs-dist');
  const worker = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
  pdfjs.GlobalWorkerOptions.workerSrc = worker;
  const doc = await pdfjs.getDocument({ data: new Uint8Array(data) }).promise;
  try {
    const page = await doc.getPage(1);
    const tc = await page.getTextContent();
    const items: PdfText[] = [];
    for (const it of tc.items) {
      if (!('str' in it) || !it.str.trim()) continue;
      items.push({ str: it.str, x: it.transform[4], y: it.transform[5], w: it.width, h: it.height || Math.abs(it.transform[3]) });
    }
    // linee della griglia (bordi delle celle) dalle istruzioni di disegno
    const ops = await page.getOperatorList();
    const O = pdfjs.OPS;
    let ctm: Matrix = [1, 0, 0, 1, 0, 0];
    const stack: Matrix[] = [];
    const hLines: number[] = [];
    ops.fnArray.forEach((fn, k) => {
      const a = ops.argsArray[k];
      if (fn === O.save) stack.push(ctm);
      else if (fn === O.restore) ctm = stack.pop() ?? ctm;
      else if (fn === O.transform) ctm = mul(ctm, a);
      else if (fn === O.constructPath) {
        const [sub, args] = a as [number[], number[]];
        let i = 0;
        let cur: [number, number] | null = null;
        for (const s of sub) {
          if (s === O.moveTo) {
            cur = apply(ctm, args[i], args[i + 1]);
            i += 2;
          } else if (s === O.lineTo) {
            const nx = apply(ctm, args[i], args[i + 1]);
            i += 2;
            if (cur && Math.abs(cur[1] - nx[1]) < 0.5 && Math.abs(cur[0] - nx[0]) > 20) hLines.push(nx[1]);
            cur = nx;
          } else if (s === O.rectangle) {
            // rettangoli sottili usati come bordi
            const [x, y, w, h] = args.slice(i, i + 4);
            i += 4;
            if (Math.abs(h) < 2 && Math.abs(w) > 20) hLines.push(apply(ctm, x, y + h / 2)[1]);
          } else if (s === O.curveTo) i += 6;
          else if (s === O.curveTo2 || s === O.curveTo3) i += 4;
        }
      }
    });
    return { items, hLines };
  } finally {
    void doc.destroy();
  }
}
