// Lecture des relevés PDF scannés (images) : reconnaissance de texte hors ligne (Tesseract, français).
// Tout tourne sur le téléphone : moteur et dictionnaire sont dans l'appli (dossier /ocr), rien n'est téléchargé.
// Les mots reconnus, avec leur position, sont remis en lignes comme pour un PDF « texte », puis lus pareil.
import { finishLines } from './pdfimport.js';

export const OCR_SCALE = 3; // rendu à 216 ppp : bon compromis lisibilité / mémoire

// inclinaison du scan : pente médiane des lignes de base trouvées par Tesseract
function skewOf(tLines) {
  const slopes = tLines.map(l => l.baseline).filter(b => b && b.x1 - b.x0 > 150).map(b => (b.y1 - b.y0) / (b.x1 - b.x0)).sort((a, b) => a - b);
  return slopes.length ? slopes[Math.floor(slopes.length / 2)] : 0;
}

// lignes Tesseract (mots en pixels de l'image) → lignes au format de extractPdfLines (unités PDF, y vers le haut)
export function wordsToLines(tLines, page = 1, scale = OCR_SCALE) {
  const slope = skewOf(tLines);
  const words = tLines.flatMap(l => l.words || []);
  const ws = words
    // un chiffre est gardé même si Tesseract doute (il donne parfois 0 % à un montant bien lu)
    .filter(w => w.text && w.text.trim() && ((w.confidence ?? 100) > 20 || /\d/.test(w.text)))
    .map(w => {
      const cx = (w.bbox.x0 + w.bbox.x1) / 2, cy = (w.bbox.y0 + w.bbox.y1) / 2;
      // on redresse : un mot à droite d'une ligne penchée revient à la hauteur de son début
      return { str: w.text.trim(), x: w.bbox.x0 / scale, w: (w.bbox.x1 - w.bbox.x0) / scale, yc: (cy - slope * cx) / scale, h: (w.bbox.y1 - w.bbox.y0) / scale };
    });
  if (!ws.length) return [];
  const hs = ws.map(w => w.h).sort((a, b) => a - b);
  const tol = Math.max(2, hs[Math.floor(hs.length / 2)] * 0.5);
  ws.sort((a, b) => a.yc - b.yc || a.x - b.x);
  // regroupement par rangée : la mise en page de Tesseract coupe souvent un tableau en colonnes
  const rows = [];
  for (const w of ws) {
    const row = rows.find(r => Math.abs(r.yc - w.yc) <= tol);
    if (row) { row.items.push(w); row.yc = row.items.reduce((a, x) => a + x.yc, 0) / row.items.length; }
    else rows.push({ yc: w.yc, items: [w] });
  }
  rows.sort((a, b) => a.yc - b.yc);
  const lines = rows.map(r => ({ page, y: -r.yc, items: r.items.sort((a, b) => a.x - b.x).map(it => ({ str: it.str, x: it.x, y: -r.yc, w: it.w })) }));
  // les espaces entre mots (≈ 2-3 pt) restent des séparations ; « 1 » + « 234,56 » est recollé par finishLines
  return finishLines(lines);
}

let workerPromise = null;
async function getWorker(onProgress) {
  if (!workerPromise) {
    workerPromise = (async () => {
      const [{ createWorker }, { simd }] = await Promise.all([import('tesseract.js'), import('wasm-feature-detect')]);
      const base = new URL('ocr/', document.baseURI).href;
      const core = (await simd()) ? 'tesseract-core-simd-lstm.wasm.js' : 'tesseract-core-lstm.wasm.js';
      return createWorker('fra', 1, {
        workerPath: base + 'worker.min.js',
        corePath: base + core,
        langPath: base.replace(/\/$/, ''),
        workerBlobURL: false,
        cacheMethod: 'none',
        gzip: false,
        logger: m => onProgress?.(m),
      });
    })();
    workerPromise.catch(() => { workerPromise = null; });
  }
  return workerPromise;
}

// doc = document pdf.js déjà ouvert ; renvoie les lignes de toutes les pages (10 pages au plus)
export async function ocrPdfLines(doc, onProgress) {
  const pages = Math.min(doc.numPages, 10);
  onProgress?.(`Préparation de la lecture du scan…`);
  const worker = await getWorker();
  const lines = [];
  for (let p = 1; p <= pages; p++) {
    onProgress?.(`Lecture du scan : page ${p} / ${pages}…`);
    const page = await doc.getPage(p);
    const vp = page.getViewport({ scale: OCR_SCALE });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(vp.width); canvas.height = Math.ceil(vp.height);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    const { data } = await worker.recognize(canvas, {}, { blocks: true, text: false });
    const tLines = (data.blocks || []).flatMap(b => (b.paragraphs || []).flatMap(pa => pa.lines || []));
    lines.push(...wordsToLines(tLines, p));
    canvas.width = canvas.height = 0; // libère la mémoire tout de suite
  }
  return lines;
}
