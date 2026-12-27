// Test de la lecture d'un relevé scanné (npm run test:ocr) : demande pdftoppm (poppler-utils).
// Le scan d'exemple est le relevé « texte » d'exemple, imprimé en image, légèrement penché et bruité.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWorker } from 'tesseract.js';
import { wordsToLines, OCR_SCALE } from './ocr.js';
import { parseStatementLines } from './pdfimport.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'ocr-'));
const r = spawnSync('pdftoppm', ['-r', String(72 * OCR_SCALE), '-gray', '-png', join(root, 'exemples/releve-scan.pdf'), join(dir, 'p')]);
if (r.status !== 0) { console.log('pdftoppm absent : test OCR ignoré'); process.exit(0); }
const worker = await createWorker('fra', 1, { langPath: join(root, 'node_modules/@tesseract.js-data/fra/4.0.0_best_int'), cacheMethod: 'none' });
const lines = [];
const pages = readdirSync(dir).filter(f => f.endsWith('.png')).sort();
for (let i = 0; i < pages.length; i++) {
  const { data } = await worker.recognize(join(dir, pages[i]), {}, { blocks: true, text: false });
  lines.push(...wordsToLines(data.blocks.flatMap(b => b.paragraphs.flatMap(p => p.lines)), i + 1));
}
await worker.terminate();
const res = parseStatementLines(lines);
if (process.env.SHOW) { for (const l of lines) console.log(l.text); console.log(res.transactions); }
// mêmes montants que le relevé « texte » d'origine
assert.deepEqual(res.transactions.map(t => t.amount), [2150, -54.2, -650, -89, -61.35, -13.49, -38.72, -12.9, 120, -14.8, -1042.99, -2.5]);
assert.equal(res.transactions[0].date, '2026-10-01');
console.log('Test OCR (relevé scanné) OK ✔');
