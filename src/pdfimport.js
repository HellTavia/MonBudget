// Lecture des relevés de compte PDF : PDF « texte » générés par la banque, et scans (reconnaissance de texte, ocr.js)
// 1) pdf.js extrait les morceaux de texte avec leur position
// 2) on reconstruit les lignes, on repère les colonnes Débit / Crédit, puis chaque ligne qui commence par une date

import { parseAmount } from './parser.js';

const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const DATE_RE = /^(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2,4}))?$/;
const AMOUNT_RE = /^[-+]?\(?\d{1,3}(?:[   .']?\d{3})*[,.]\d{2}\)?(?:\s?(?:€|EUR))?-?$/i;
const SKIP_RE = /(ancien|nouveau|precedent)\s+solde|solde\s+(au|crediteur|debiteur|precedent|final|initial|en date)|^solde\b|total\s+des\s+(operations|mouvements)|^total\b|sous[- ]total|report\b|a\s+reporter|montant\s+total|^date\b/;
const CREDIT_HINT = /\b(vir(ement)?\s+(sepa\s+)?(recu|de|inst\s+recu)|salaire|paie|remise|avoir|rembours|caf|cpam|allocation|interets|prime|depot|versement)/;

export async function extractPdfLines(data, pdfjs) {
  const doc = await pdfjs.getDocument({ data, isEvalSupported: false, useSystemFonts: true }).promise;
  const lines = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const tc = await page.getTextContent();
    const items = tc.items
      .filter(it => it.str && it.str.trim())
      .map(it => ({ str: it.str.trim(), x: it.transform[4], y: it.transform[5], w: it.width || 0 }));
    // regroupement par ligne (même hauteur à ±2,5 pt)
    items.sort((a, b) => b.y - a.y || a.x - b.x);
    let cur = null;
    for (const it of items) {
      if (!cur || Math.abs(cur.y - it.y) > 2.5) { cur = { page: p, y: it.y, items: [] }; lines.push(cur); }
      cur.items.push(it);
    }
    for (const l of lines.filter(l => l.page === p)) l.items.sort((a, b) => a.x - b.x);
  }
  return finishLines(lines);
}

// fusionne les morceaux collés (ex. « 1 » + « 234,56 », ou un libellé découpé lettre par lettre)
export function finishLines(lines) {
  for (const l of lines) {
    const merged = [];
    for (const it of l.items) {
      const prev = merged[merged.length - 1];
      const gap = prev ? it.x - (prev.x + prev.w) : 99;
      if (prev && gap < 1.5) { prev.str += it.str; prev.w = it.x + it.w - prev.x; }
      else if (prev && gap < 6 && /^\d{1,3}$/.test(prev.str) && /^\d{3}[,.]\d{2}/.test(it.str)) { prev.str += ' ' + it.str; prev.w = it.x + it.w - prev.x; }
      else merged.push({ ...it });
    }
    l.items = merged;
    l.text = merged.map(i => i.str).join(' ');
  }
  return lines;
}

function detectPeriod(lines) {
  const all = lines.map(l => l.text).join('\n');
  const m = norm(all).match(/(?:du|periode)\s*:?\s*(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})\s*(?:au|a|-)\s*(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/);
  const fy = y => (+y < 100 ? 2000 + +y : +y);
  if (m) return { startY: fy(m[3]), startM: +m[2], endY: fy(m[6]), endM: +m[5] };
  const years = {};
  for (const r of all.matchAll(/\b\d{1,2}[/.-]\d{1,2}[/.-](20\d{2})\b/g)) years[r[1]] = (years[r[1]] || 0) + 1;
  const y = Object.entries(years).sort((a, b) => b[1] - a[1])[0]?.[0];
  return y ? { endY: +y, endM: 12, startY: +y, startM: 1 } : null;
}

export function parseStatementLines(lines, fallbackYear = new Date().getFullYear()) {
  const period = detectPeriod(lines);
  const yearFor = month => {
    if (!period) return fallbackYear;
    if (period.startY !== period.endY) return month >= period.startM ? period.startY : period.endY; // relevé à cheval sur 2 ans
    return period.endY;
  };
  let cols = null; // positions x des colonnes Débit / Crédit (répétées à chaque page)
  const out = [];
  let last = null, contCount = 0;

  for (const l of lines) {
    const t = norm(l.text);
    const deb = l.items.find(i => /^(debit|debits|sorties?|montant\s+debit|retraits?)\b/.test(norm(i.str)));
    const cre = l.items.find(i => /^(credit|credits|entrees?|montant\s+credit|versements?)\b/.test(norm(i.str)));
    if (deb && cre) { cols = { debit: deb.x + deb.w / 2, credit: cre.x + cre.w / 2, debitR: deb.x + deb.w, creditR: cre.x + cre.w }; last = null; continue; }

    const first = l.items[0];
    const dm = first && first.str.match(DATE_RE);
    // montants : les derniers éléments de la ligne qui ressemblent à un montant
    const amounts = l.items.filter((it, idx) => idx > 0 && AMOUNT_RE.test(it.str));

    if (!dm || !amounts.length) {
      // ligne de suite d'un libellé (pas de date, pas de montant)
      if (last && !dm && !amounts.length && contCount < 2 && first && first.x > last.labelX - 5 && !SKIP_RE.test(t) && !/^page\b|\bpage\s+\d|suite\b/.test(t) && l.text.length < 80) {
        last.tx.label += ' ' + l.text; contCount++;
      } else last = null;
      continue;
    }
    const d = +dm[1], mo = +dm[2];
    if (mo < 1 || mo > 12 || d < 1 || d > 31) { last = null; continue; }
    let y = dm[3] ? +dm[3] : yearFor(mo);
    if (y < 100) y += 2000;

    // libellé : entre la (ou les) date(s) et le premier montant
    const firstAmountIdx = l.items.indexOf(amounts[0]);
    const labelItems = l.items.slice(1, firstAmountIdx).filter((it, k) => !(k === 0 && DATE_RE.test(it.str)));
    const label = labelItems.map(i => i.str).join(' ').replace(/\s+/g, ' ').trim();
    if (!label || SKIP_RE.test(norm(label))) { last = null; continue; }

    // Si plusieurs montants (ex. débit + solde courant), on prend celui le plus proche d'une colonne débit/crédit
    let amtItem = amounts[0];
    if (cols && amounts.length > 1) {
      const dist = it => Math.min(Math.abs(it.x + it.w - cols.debitR), Math.abs(it.x + it.w - cols.creditR));
      amtItem = amounts.slice().sort((a, b) => dist(a) - dist(b))[0];
    }
    let amount = parseAmount(amtItem.str);
    if (isNaN(amount) || amount === 0) { last = null; continue; }

    let guessed = false;
    const explicit = /^[-+(]|-$/.test(amtItem.str.trim());
    if (!explicit) {
      if (cols) {
        const right = amtItem.x + amtItem.w, center = amtItem.x + amtItem.w / 2;
        const dD = Math.min(Math.abs(right - cols.debitR), Math.abs(center - cols.debit));
        const dC = Math.min(Math.abs(right - cols.creditR), Math.abs(center - cols.credit));
        amount = dC < dD ? Math.abs(amount) : -Math.abs(amount);
      } else {
        amount = CREDIT_HINT.test(norm(label)) ? Math.abs(amount) : -Math.abs(amount);
        guessed = true;
      }
    }
    const tx = { date: `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`, label, amount, guessed };
    out.push(tx);
    last = { tx, labelX: labelItems[0]?.x ?? first.x };
    contCount = 0;
  }
  return { transactions: out.map(t => ({ ...t, label: t.label.replace(/\s+/g, ' ').trim() })), hasColumns: !!cols, period };
}

// Point d'entrée navigateur / appli
let pdfjsPromise = null;
export async function readPdfStatement(arrayBuffer, onProgress) {
  const copy = arrayBuffer.slice(0); // pdf.js garde le tampon : copie pour une 2e lecture (scan)
  if (!pdfjsPromise) {
    pdfjsPromise = Promise.all([import('pdfjs-dist/legacy/build/pdf.js'), import('pdfjs-dist/legacy/build/pdf.worker.min.js?url')]).then(([lib, worker]) => {
      const pdfjs = lib.default?.getDocument ? lib.default : lib;
      pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
      return pdfjs;
    });
  }
  const pdfjs = await pdfjsPromise;
  let lines = await extractPdfLines(new Uint8Array(arrayBuffer), pdfjs);
  let scanned = false;
  if (!lines.length) {
    // PDF sans texte : c'est un scan → reconnaissance de texte sur le téléphone
    try {
      const { ocrPdfLines } = await import('./ocr.js');
      const doc = await pdfjs.getDocument({ data: new Uint8Array(copy), isEvalSupported: false, useSystemFonts: true }).promise;
      lines = await ocrPdfLines(doc, onProgress);
      scanned = true;
    } catch (err) {
      console.error(err);
      return { error: "Ce PDF est un scan et la lecture d'image a échoué (" + (err?.message || err) + "). Télécharge plutôt le relevé en CSV depuis ton espace bancaire." };
    }
    if (!lines.length) return { error: "Aucun texte reconnu dans ce scan. Essaie un scan plus net, ou le relevé en CSV." };
  }
  const r = parseStatementLines(lines);
  if (scanned) r.transactions.forEach(t => { t.ocr = true; });
  if (!r.transactions.length) return { error: "Aucune opération trouvée dans ce PDF. Envoie-moi un exemple anonymisé pour adapter la lecture à ta banque." };
  return { mode: 'free', source: 'pdf', scanned, ...r };
}
