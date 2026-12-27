// Analyse de fichiers CSV / TXT de relevés bancaires (formats français et internationaux)

// --- Décodage : UTF-8 sinon Windows-1252 (fréquent dans les exports de banques françaises)
export function decodeBuffer(buf) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf).replace(/^﻿/, '');
  } catch {
    return new TextDecoder('windows-1252').decode(buf);
  }
}

// --- Montants : "1 234,56", "-12.50", "12,50 €", "1.234,56", "(12,00)", "+45"
export function parseAmount(raw) {
  if (raw == null) return NaN;
  let s = String(raw).trim().replace(/[\u2212\u2012\u2013\u2014\uFE63\uFF0D]/g, '-');
  if (!s) return NaN;
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  s = s.replace(/[\s  €$£]|EUR|USD/gi, '');
  if (s.endsWith('-')) { neg = !neg; s = s.slice(0, -1); }
  if (s.startsWith('-')) { neg = !neg; s = s.slice(1); }
  else if (s.startsWith('+')) s = s.slice(1);
  if (!/^[\d.,']+$/.test(s)) return NaN;
  s = s.replace(/'/g, '');
  const lastComma = s.lastIndexOf(','), lastDot = s.lastIndexOf('.');
  if (lastComma >= 0 && lastDot >= 0) {
    const dec = lastComma > lastDot ? ',' : '.';
    const thou = dec === ',' ? '.' : ',';
    s = s.split(thou).join('').replace(dec, '.');
  } else if (lastComma >= 0) {
    const parts = s.split(',');
    // "1,234,567" = séparateurs de milliers ; sinon virgule décimale
    s = parts.length > 2 && parts.slice(1).every(p => p.length === 3) ? parts.join('') : s.replace(',', '.');
  } else if (lastDot >= 0) {
    const parts = s.split('.');
    if (parts.length > 2) s = parts.slice(1).every(p => p.length === 3) ? parts.join('') : NaN;
  }
  const n = parseFloat(s);
  if (!isFinite(n)) return NaN;
  return Math.round((neg ? -n : n) * 100) / 100;
}

// --- Dates → AAAA-MM-JJ
const MOIS = { janv: 1, jan: 1, fevr: 2, fev: 2, feb: 2, mars: 3, mar: 3, avr: 4, apr: 4, mai: 5, may: 5, juin: 6, jun: 6, juil: 7, jul: 7, aout: 8, aug: 8, sept: 9, sep: 9, oct: 10, nov: 11, dec: 12 };
export function parseDate(raw) {
  if (!raw) return null;
  const s = String(raw).trim();
  let y, m, d, r;
  if ((r = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/))) [, y, m, d] = r;
  else if ((r = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/))) [, d, m, y] = r;
  else if ((r = s.match(/^(\d{1,2})\s+([a-zéû.]+)\s+(\d{2,4})/i))) {
    const k = r[2].toLowerCase().normalize('NFD').replace(/[̀-ͯ.]/g, '');
    m = MOIS[k] || MOIS[k.slice(0, 4)] || MOIS[k.slice(0, 3)];
    d = r[1]; y = r[3];
    if (!m) return null;
  } else if ((r = s.match(/^(\d{4})(\d{2})(\d{2})$/))) [, y, m, d] = r;
  else return null;
  y = +y; m = +m; d = +d;
  if (y < 100) y += 2000;
  if (m > 12 && d <= 12) [m, d] = [d, m]; // format US mm/dd
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

// --- Découpage CSV avec guillemets
function splitLine(line, sep) {
  const out = []; let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; }
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === sep) { out.push(cur.trim()); cur = ''; }
    else cur += c;
  }
  out.push(cur.trim());
  return out;
}

// Découpage CSV complet : gère les champs entre guillemets qui contiennent des retours à la ligne
// (ex. Boursorama : "CARTE 01/10/26 BOUTIQUE.COM⏎CB*1234")
export function parseRecords(text, sep) {
  const rows = []; let row = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; }
      else if (c === '\r' || c === '\n') { if (!(c === '\n' && text[i - 1] === '\r')) cur += ' '; }
      else cur += c;
    } else if (c === '"' && cur.trim() === '') { q = true; cur = ''; }
    else if (c === sep) { row.push(cur.trim()); cur = ''; }
    else if (c === '\r' || c === '\n') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cur.trim()); cur = '';
      if (row.some(x => x !== '')) rows.push(row);
      row = [];
    } else cur += c;
  }
  row.push(cur.trim());
  if (row.some(x => x !== '')) rows.push(row);
  return rows.map(r => r.map(x => x.replace(/\s+/g, ' ')));
}

function detectSeparator(lines) {
  const cands = [';', '\t', ',', '|'];
  let best = null, bestScore = 0;
  for (const sep of cands) {
    const counts = lines.slice(0, 40).map(l => splitLine(l, sep).length).filter(n => n > 1);
    if (counts.length < Math.min(2, lines.length)) continue;
    const freq = {}; counts.forEach(n => (freq[n] = (freq[n] || 0) + 1));
    const [n, f] = Object.entries(freq).sort((a, b) => b[1] - a[1])[0];
    const score = f * Math.min(+n, 8);
    if (score > bestScore) { bestScore = score; best = sep; }
  }
  return best;
}

const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
// en-têtes qui ne sont jamais le montant d'une opération
const NOT_AMOUNT = /solde|balance|n°|numero|num\b|compte|account|reference|ref\b|iban|cumul/;
const HINTS = {
  date: ['date operation', 'date op', 'date', 'jour', 'booking'],
  valueDate: ['date de valeur', 'date valeur', 'dateval', 'value date'],
  label: ['libelle', 'description', 'intitule', 'label', 'operation', 'detail', 'motif', 'nature', 'beneficiaire', 'tiers', 'memo', 'payee'],
  amount: ['montant', 'amount', 'somme', 'mouvement', 'debit/credit', 'debit / credit', 'valeur', 'total'],
  debit: ['debit', 'sortie', 'depense', 'withdrawal'],
  credit: ['credit', 'entree', 'recette', 'deposit', 'revenu'],
  category: ['categorie', 'category', 'poste'],
  kind: ['entree/sortie', 'sens', 'type', 'nature'],
  account: ['numero de compte', 'numero compte', 'n° de compte', 'n° compte', 'no de compte', 'num compte', 'accountnum', 'account number', 'iban'],
  opType: ['type operation', "type d'operation", 'type de transaction', 'nature operation', 'type de mouvement'],
  accountName: ['nom du compte', 'libelle du compte', 'libelle compte', 'intitule du compte', 'accountlabel', 'account name'],
};

// Devine le rôle de chaque colonne à partir de l'en-tête et du contenu
export function guessMapping(header, rows) {
  const map = { date: -1, label: -1, amount: -1, debit: -1, credit: -1, category: -1, kind: -1, balance: -1, account: -1, accountName: -1, opType: -1, valueDate: -1 };
  const used = new Set();
  const h = (header || []).map(norm);
  if (header) {
    for (const role of ['account', 'accountName', 'opType', 'debit', 'credit', 'amount', 'date', 'valueDate', 'category', 'kind', 'label']) {
      for (const hint of HINTS[role]) {
        const i = h.findIndex((x, j) => !used.has(j) && x.includes(hint) && !((role === 'amount' || role === 'debit' || role === 'credit') && NOT_AMOUNT.test(x)) && !(role === 'debit' && x.includes('credit')) && !(role === 'credit' && x.includes('debit')) && !(role !== 'date' && role !== 'valueDate' && x.includes('date')) && !(role === 'date' && x.includes('valeur') && h.some(y => y.includes('operation'))));
        if (i >= 0) { map[role] = i; used.add(i); break; }
      }
    }
  }
  const ncol = Math.max(...rows.slice(0, 20).map(r => r.length), header ? header.length : 0);
  const sample = rows.slice(0, 30);
  const ratio = (j, fn) => { const v = sample.map(r => r[j]).filter(x => x && x.trim()); return v.length ? v.filter(fn).length / v.length : 0; };
  // colonne « Type » de valeurs Entrée/Sortie (souvent avec des montants tous positifs)
  if (map.kind >= 0 && ratio(map.kind, x => kindSign(x) !== 0) < 0.7) { used.delete(map.kind); if (map.label < 0) map.label = -1; map.kind = -1; }
  if (map.kind < 0) for (let j = 0; j < ncol; j++) if (!used.has(j) && ratio(j, x => kindSign(x) !== 0) > 0.8) { map.kind = j; used.add(j); break; }
  if (map.date < 0) for (let j = 0; j < ncol; j++) if (!used.has(j) && ratio(j, x => parseDate(x)) > 0.8) { map.date = j; used.add(j); break; }
  // Colonne Solde : sert à vérifier/trouver la vraie colonne montant (solde précédent + montant = solde).
  // Certains exports (Boursorama en français) ont DEUX colonnes « Solde » : l'une est le montant, l'autre le solde du jour.
  const isNum = j => ratio(j, x => !isNaN(parseAmount(x))) > 0.8;
  const hasDec = j => ratio(j, x => /[.,]\d{1,2}\s*(€|eur)?-?$/i.test(x.trim())) > 0.5;
  const notId = j => ratio(j, x => /^\d{6,}$/.test(x.trim())) < 0.3; // numéros de compte
  const roleCols = new Set([map.date, map.label, map.category, map.kind, map.account, map.accountName, map.debit, map.credit].filter(x => x >= 0));
  const numCols = [];
  for (let j = 0; j < ncol; j++) if (!roleCols.has(j) && isNum(j) && notId(j)) numCols.push(j);
  const big = rows.slice(0, 400);
  const pairScore = (a, b) => {
    let ok = 0, n = 0;
    for (let i = 1; i < big.length; i++) {
      const b0 = parseAmount(big[i - 1][b]), b1 = parseAmount(big[i][b]), a0 = parseAmount(big[i - 1][a]), a1 = parseAmount(big[i][a]);
      if ([b0, b1, a0, a1].some(isNaN)) continue;
      n++;
      if (Math.abs(b0 + a1 - b1) < 0.015 || Math.abs(b1 + a0 - b0) < 0.015) ok++; // ordre croissant ou décroissant
    }
    const rowS = n ? ok / n : 0;
    if (map.date < 0) return rowS;
    // solde de fin de journée (même valeur sur toutes les lignes du jour)
    const days = new Map();
    for (const r of big) {
      const d = parseDate(r[map.date]), av = parseAmount(r[a]), bv = parseAmount(r[b]);
      if (!d || isNaN(av) || isNaN(bv)) continue;
      const x = days.get(d) || { sum: 0, bals: new Set() };
      x.sum += av; x.bals.add(Math.round(bv * 100)); days.set(d, x);
    }
    const ds = [...days.keys()].sort();
    let dok = 0;
    for (let i = 1; i < ds.length; i++) {
      const prev = days.get(ds[i - 1]), cur = days.get(ds[i]);
      if ([...cur.bals].some(v => [...prev.bals].some(u => Math.abs(u + Math.round(cur.sum * 100) - v) <= 1))) dok++;
    }
    const dayS = ds.length > 2 ? dok / (ds.length - 1) : 0;
    return Math.max(rowS, dayS);
  };
  let pair = null;
  if (map.debit < 0 && map.credit < 0 && numCols.length >= 2 && numCols.length <= 6) {
    for (const a of numCols) for (const b of numCols) {
      if (a === b) continue;
      const sc = pairScore(a, b);
      if (sc >= 0.6 && (!pair || sc > pair.sc + 0.02)) pair = { a, b, sc };
    }
  }
  if (pair) {
    if (map.amount >= 0) used.delete(map.amount);
    map.amount = pair.a; map.balance = pair.b; used.add(pair.a); used.add(pair.b);
  }
  const balanceCol = pair ? pair.b : h.findIndex((x, j) => /solde|balance/.test(x) && j !== map.amount);
  if (!pair && balanceCol >= 0) { map.balance = balanceCol; used.add(balanceCol); }
  const candidates = [];
  for (let j = 0; j < ncol; j++) if (!used.has(j) && j !== balanceCol && !NOT_AMOUNT.test(h[j] || '') && isNum(j) && notId(j)) candidates.push(j);
  if (map.amount < 0 && map.debit < 0 && map.credit < 0) {
    // de gauche à droite : le montant vient avant le solde dans tous les relevés
    let j = candidates.find(j => !used.has(j) && hasDec(j)) ?? candidates.find(j => !used.has(j));
    // plan B : n'importe quelle colonne de nombres à décimales (sauf le solde), de gauche à droite
    if (j === undefined) for (let k = 0; k < ncol; k++) if (!used.has(k) && k !== balanceCol && ratio(k, x => !isNaN(parseAmount(x))) > 0.5 && hasDec(k)) { j = k; break; }
    if (j !== undefined) { map.amount = j; used.add(j); }
  }
  if (map.label < 0) {
    let bestJ = -1, bestLen = 0;
    for (let j = 0; j < ncol; j++) {
      if (used.has(j)) continue;
      const len = sample.reduce((a, r) => a + (r[j] && isNaN(parseAmount(r[j])) ? r[j].length : 0), 0);
      if (len > bestLen) { bestLen = len; bestJ = j; }
    }
    map.label = bestJ;
  }
  return map;
}

export function kindSign(v) {
  const s = norm(v).trim();
  if (/^(sortie|sorties|debit|depense|depenses|retrait|-|d|s|out|expense|charge|charges)$/.test(s)) return -1;
  if (/^(entree|entrees|credit|recette|recettes|revenu|revenus|depot|\+|c|e|in|income)$/.test(s)) return 1;
  return 0;
}

// Lignes texte libres : "12/10/2026 Courses Carrefour -45,20"
function parseFreeText(lines) {
  const out = [];
  const re = /^\s*(\d{1,4}[-/.]\d{1,2}[-/.]\d{1,4})\s+(.+?)\s+([-+]?\(?[\d\s .,']*\d(?:[.,]\d{1,2})?\)?\s*(?:€|EUR)?-?)\s*$/i;
  for (const l of lines) {
    const m = l.match(re);
    if (!m) continue;
    const date = parseDate(m[1]); const amount = parseAmount(m[3]);
    if (date && !isNaN(amount)) out.push({ date, label: m[2].trim(), amount });
  }
  return out;
}

// Point d'entrée : renvoie { mode, header, rows, mapping, separator } pour l'écran d'aperçu
export function analyzeText(text) {
  const lines = text.split(/\r\n|\n|\r/).filter(l => l.trim());
  if (!lines.length) return { error: 'Fichier vide.' };
  // Texte libre en priorité si la majorité des lignes ressemble à « date libellé montant »
  const free = parseFreeText(lines);
  if (free.length && free.length >= lines.length * 0.5) return { mode: 'free', transactions: free };
  const sep = detectSeparator(lines);
  if (!sep) {
    const tx = parseFreeText(lines);
    if (tx.length) return { mode: 'free', transactions: tx };
    return { error: "Format non reconnu : aucune colonne ni ligne « date libellé montant » trouvée." };
  }
  let rows = parseRecords(text.replace(/^\uFEFF/, ''), sep);
  // nombre de colonnes dominant → ignorer les lignes d'en-tête de banque (n° de compte, solde...)
  const freq = {}; rows.forEach(r => (freq[r.length] = (freq[r.length] || 0) + 1));
  const ncol = +Object.entries(freq).filter(([n]) => +n > 1).sort((a, b) => b[1] - a[1])[0][0];
  const firstData = rows.findIndex((r, i) => r.length >= ncol - 1 && rows[i + 1] && rows[i + 1].length >= ncol - 1);
  rows = rows.slice(Math.max(0, firstData)).filter(r => r.length >= Math.max(2, ncol - 1));
  let header = null;
  const first = rows[0];
  const looksHeader = first && !first.some(c => parseDate(c)) && first.filter(c => !isNaN(parseAmount(c))).length === 0;
  if (looksHeader) { header = first; rows = rows.slice(1); }
  return { mode: 'table', separator: sep, header, rows, mapping: guessMapping(header, rows) };
}

// Applique le mapping → transactions
export function buildTransactions(rows, map, opts = {}) {
  const out = []; let skipped = 0;
  for (const r of rows) {
    const date = parseDate(r[map.date]);
    let amount = NaN;
    if (map.amount >= 0) amount = parseAmount(r[map.amount]);
    else {
      const d = map.debit >= 0 ? parseAmount(r[map.debit]) : NaN;
      const c = map.credit >= 0 ? parseAmount(r[map.credit]) : NaN;
      if (!isNaN(d) && d !== 0) amount = -Math.abs(d);
      else if (!isNaN(c)) amount = Math.abs(c);
      else if (!isNaN(d)) amount = 0;
    }
    if (map.kind >= 0 && !isNaN(amount)) { const k = kindSign(r[map.kind]); if (k) amount = k * Math.abs(amount); }
    if (opts.invert && !isNaN(amount)) amount = -amount;
    if ((!date && !opts.noDate) || isNaN(amount) || amount === 0) { skipped++; continue; }
    const label = (map.label >= 0 ? r[map.label] : '') || '(sans libellé)';
    const category = map.category >= 0 ? r[map.category] : '';
    let lab = label.replace(/\s+/g, ' ').trim();
    if (map.opType >= 0 && r[map.opType]) {
      const ot = String(r[map.opType]).toLowerCase();
      if (/vir/.test(ot) && !/^vir/i.test(lab)) lab = 'VIR ' + lab;
      else if (/prel|prlv/.test(ot) && !/^(prlv|prel)/i.test(lab)) lab = 'PRLV ' + lab;
    }
    const t = { date, label: lab, amount, category };
    // date de valeur = date à laquelle la banque débite vraiment (sert au solde, pas au budget)
    if (map.valueDate >= 0) { const vd = parseDate(r[map.valueDate]); if (vd && vd !== date) t.valueDate = vd; }
    if (map.balance >= 0) { const b = parseAmount(r[map.balance]); if (!isNaN(b)) t.balance = b; }
    if (map.account >= 0 && r[map.account]) t.accountNum = r[map.account].replace(/\s/g, '');
    if (map.accountName >= 0 && r[map.accountName]) t.accountName = r[map.accountName];
    out.push(t);
  }
  // ordre chronologique dans le fichier (les banques exportent souvent du plus récent au plus ancien)
  const desc = out.length > 1 && out[0].date && out[0].date > out[out.length - 1].date;
  out.forEach((t, i) => { t.seq = desc ? out.length - 1 - i : i; });
  return { transactions: out, skipped, ...classifyBalances(out) };
}

// La colonne Solde est-elle un solde « courant » (après chaque opération) ou le solde du compte
// au moment de l'export, répété sur toutes les lignes (cas de Boursorama) ?
export function classifyBalances(txs) {
  const withB = txs.filter(t => t.balance != null);
  if (withB.length < 2) { txs.forEach(t => delete t.balance); return {}; }
  const groups = {};
  for (const t of withB) (groups[t.accountNum || ''] ||= []).push(t);
  const exportBalances = {};
  let running = true;
  for (const [acc, list] of Object.entries(groups)) {
    const ord = [...list].sort((a, b) => a.seq - b.seq);
    let ok = 0, n = 0;
    for (let i = 1; i < ord.length; i++) { n++; if (Math.abs(ord[i - 1].balance + ord[i].amount - ord[i].balance) < 0.015) ok++; }
    const distinct = new Set(list.map(t => t.balance.toFixed(2))).size;
    if (n && ok / n >= 0.6) continue; // vrai solde courant : on le garde ligne par ligne
    // solde de fin de journée (identique sur toutes les lignes d'un même jour)
    const days = new Map();
    for (const t of list) { const x = days.get(t.date) || { sum: 0, bals: new Set() }; x.sum += t.amount; x.bals.add(Math.round(t.balance * 100)); days.set(t.date, x); }
    const ds = [...days.keys()].sort();
    let dok = 0;
    for (let i = 1; i < ds.length; i++) { const p = days.get(ds[i - 1]), c = days.get(ds[i]); if ([...c.bals].some(v => [...p.bals].some(u => Math.abs(u + Math.round(c.sum * 100) - v) <= 1))) dok++; }
    if (ds.length > 2 && dok / (ds.length - 1) >= 0.6) continue;
    running = false;
    if (distinct <= 2) {
      // solde du compte à l'export : la valeur la plus fréquente, à la date la plus récente du fichier
      const freq = {}; list.forEach(t => (freq[t.balance] = (freq[t.balance] || 0) + 1));
      const value = +Object.entries(freq).sort((a, b) => b[1] - a[1])[0][0];
      exportBalances[acc] = { value, date: list.reduce((m, t) => (t.date > m ? t.date : m), '0000') };
    }
    list.forEach(t => delete t.balance);
  }
  return running ? { balanceKind: 'running' } : { balanceKind: Object.keys(exportBalances).length ? 'export' : 'none', exportBalances };
}

export const txKey = t => `${t.date}|${t.amount.toFixed(2)}|${norm(t.label).replace(/\s+/g, ' ').trim()}`;
