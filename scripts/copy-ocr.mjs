// Copie le moteur de reconnaissance de texte (Tesseract) et le dictionnaire français dans public/ocr,
// pour que l'appli lise les relevés scannés hors ligne (rien n'est téléchargé à l'usage).
import { copyFileSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const req = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'public/ocr');
mkdirSync(out, { recursive: true });
const tess = dirname(req.resolve('tesseract.js/package.json'));
const core = dirname(req.resolve('tesseract.js-core/package.json'));
const fra = dirname(req.resolve('@tesseract.js-data/fra/package.json'));
copyFileSync(join(tess, 'dist/worker.min.js'), join(out, 'worker.min.js'));
for (const f of ['tesseract-core-simd-lstm.wasm.js', 'tesseract-core-lstm.wasm.js']) copyFileSync(join(core, f), join(out, f));
// décompressé : l'empaquetage Android retire l'extension .gz des fichiers de l'APK
writeFileSync(join(out, 'fra.traineddata'), gunzipSync(readFileSync(join(fra, '4.0.0_best_int/fra.traineddata.gz'))));
rmSync(join(out, 'fra.traineddata.gz'), { force: true });
console.log('OCR : moteur et dictionnaire français copiés dans public/ocr');
