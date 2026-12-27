import { txKey } from './parser.js';
import { predict } from './ai.js';

const KEY = 'monbudget.v1';

export const DEFAULT_CATEGORIES = [
  { name: 'Revenus', color: '#16a34a', budget: 0 },
  { name: 'Courses', color: '#f59e0b', budget: 0 },
  { name: 'Logement', color: '#6366f1', budget: 0 },
  { name: 'Transport', color: '#0ea5e9', budget: 0 },
  { name: 'Abonnements', color: '#a855f7', budget: 0 },
  { name: 'Restaurants', color: '#ef4444', budget: 0 },
  { name: 'Santé', color: '#14b8a6', budget: 0 },
  { name: 'Loisirs', color: '#ec4899', budget: 0 },
  { name: 'Shopping', color: '#f97316', budget: 0 },
  { name: 'Banque', color: '#64748b', budget: 0 },
  { name: 'Épargne', color: '#22c55e', budget: 0 },
  { name: 'Virements internes', color: '#78716c', budget: 0, excluded: true },
  { name: 'Frais pro', color: '#0284c7', budget: 0, excluded: true },
  { name: 'Divers', color: '#94a3b8', budget: 0 },
];

// Règles : si le libellé contient le mot-clé → catégorie (la première qui correspond gagne)
export const DEFAULT_RULES = [
  ['virement interne', 'Virements internes'], ['vir interne', 'Virements internes'], ['vir de compte a compte', 'Virements internes'], ['virement de compte a compte', 'Virements internes'], ['vers mon compte', 'Virements internes'], ['de mon compte', 'Virements internes'],
  ['salaire', 'Revenus'], ['paie', 'Revenus'], ['caf ', 'Revenus'], ['france travail', 'Revenus'], ['pole emploi', 'Revenus'],
  ['uber eats', 'Restaurants'], ['deliveroo', 'Restaurants'], ['mcdo', 'Restaurants'], ['mc donald', 'Restaurants'], ['burger', 'Restaurants'], ['kfc', 'Restaurants'], ['restaurant', 'Restaurants'], ['pizza', 'Restaurants'], ['boulangerie', 'Courses'],
  ['carrefour', 'Courses'], ['leclerc', 'Courses'], ['auchan', 'Courses'], ['lidl', 'Courses'], ['intermarche', 'Courses'], ['super u', 'Courses'], ['monoprix', 'Courses'], ['casino', 'Courses'], ['aldi', 'Courses'], ['franprix', 'Courses'], ['picard', 'Courses'], ['biocoop', 'Courses'],
  ['loyer', 'Logement'], ['edf', 'Logement'], ['engie', 'Logement'], ['veolia', 'Logement'], ['eau ', 'Logement'], ['assurance hab', 'Logement'],
  ['sncf', 'Transport'], ['ratp', 'Transport'], ['uber', 'Transport'], ['carburant', 'Transport'], ['essence', 'Transport'], ['total', 'Transport'], ['peage', 'Transport'], ['autoroute', 'Transport'], ['blablacar', 'Transport'],
  ['netflix', 'Abonnements'], ['spotify', 'Abonnements'], ['disney', 'Abonnements'], ['prime video', 'Abonnements'], ['free mobile', 'Abonnements'], ['freebox', 'Abonnements'], ['orange', 'Abonnements'], ['sfr', 'Abonnements'], ['bouygues', 'Abonnements'], ['deezer', 'Abonnements'], ['canal', 'Abonnements'],
  ['pharmacie', 'Santé'], ['medecin', 'Santé'], ['docteur', 'Santé'], ['mutuelle', 'Santé'], ['cpam', 'Santé'], ['dentiste', 'Santé'],
  ['cinema', 'Loisirs'], ['fnac', 'Loisirs'], ['steam', 'Loisirs'], ['playstation', 'Loisirs'], ['nintendo', 'Loisirs'], ['decathlon', 'Loisirs'],
  ['amazon', 'Shopping'], ['aliexpress', 'Shopping'], ['cdiscount', 'Shopping'], ['leroy merlin', 'Shopping'], ['ikea', 'Shopping'],
  ['frais', 'Banque'], ['cotisation', 'Banque'], ['agios', 'Banque'], ['commission', 'Banque'],
  ['livret', 'Épargne'], ['epargne', 'Épargne'],
].map(([keyword, category]) => ({ keyword, category }));

const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

// Catégories des banques (Boursorama, Fortuneo, Crédit Agricole…) → catégories de l'appli
const BANK_CATS = [
  [/^virements? (recus?|emis|internes?)|^virement|^a categoriser|^non categorise|transaction exclue/, 'Divers'], // un virement reçu n'est pas forcément un revenu : à trier (écran Virements)
  [/salaire|revenu|allocation|remboursement recu|pension|retraite/, 'Revenus'],
  [/alimentation|supermarche|courses|epicerie|boulangerie/, 'Courses'],
  [/restaurant|\bbars?\b|fast.?food|\bcafes?\b|livraison de repas/, 'Restaurants'],
  [/carburant|transport|vehicule|auto|parking|peage|train|avion|taxi|velo/, 'Transport'],
  [/telephon|internet|abonnement|streaming|tv\b|presse/, 'Abonnements'],
  [/loyer|logement|energie|electricite|gaz|eau\b|assurance habitation|charges|travaux|bricolage/, 'Logement'],
  [/sante|pharmacie|medecin|mutuelle|optique|dentaire/, 'Santé'],
  [/loisir|sport|culture|voyage|vacances|jeux|cinema|sortie/, 'Loisirs'],
  [/achat|shopping|vetement|habillement|high.?tech|multimedia|cadeau|e-commerce/, 'Shopping'],
  [/frais bancaire|banque|commission|agios|cotisation/, 'Banque'],
  [/epargne|placement|livret/, 'Épargne'],
];
export function mapBankCategory(cat) {
  const c = norm(cat);
  for (const [re, name] of BANK_CATS) if (re.test(c)) return name;
  return null;
}

export function matchRule(label, rules) {
  const l = ' ' + norm(label) + ' ';
  const flat = ' ' + norm(label).replace(/[^a-z0-9]+/g, ' ') + ' '; // « boutique.com » ↔ « boutique com »
  for (const r of rules) if (r.keyword && (l.includes(norm(r.keyword)) || flat.includes(norm(r.keyword)))) return r.category;
  return null;
}

// Ordre : règle mot-clé → apprentissage local (si assez sûr) → catégorie par défaut
export function categorize(label, amount, rules, categories, model) {
  const rule = matchRule(label, rules);
  if (rule) return rule;
  if (model) {
    const p = predict(model, label, amount);
    if (p && p.confidence >= 0.6 && categories.some(c => c.name === p.category)) return p.category;
  }
  return amount > 0 ? 'Revenus' : 'Divers';
}

// Une catégorie venant du fichier est gardée si elle existe déjà dans l'appli
export function resolveCategory(t, state, model) {
  const byLabel = state.categories.find(c => norm(c.name) === norm(t.label).trim());
  if (byLabel) return byLabel.name; // ligne de budget « Courses ; 400 »
  if (t.category) {
    const hit = state.categories.find(c => norm(c.name) === norm(t.category));
    if (hit) return hit.name;
    const mapped = mapBankCategory(t.category);
    if (mapped && state.categories.some(c => c.name === mapped) && !matchRule(t.label, state.rules)) return mapped;
  }
  return categorize(t.label, t.amount, state.rules, state.categories, model);
}

// Paie reçue en fin de mois → comptée pour le mois suivant (le mois où elle sert)
export const DEFAULT_SHIFT = { enabled: true, day: 25, minAmount: 200, categories: ['Revenus'] };
const nextMonth = m => { const [y, mo] = m.split('-').map(Number); return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`; };

// Mois « budgétaire » d'une opération : choix manuel > règle de décalage > mois réel
// Débit différé de carte (« DEBIT MENSUEL CARTE » du début de mois) : ce sont les achats du mois précédent
export const DEFAULT_DEFERRED = { enabled: true, day: 10 };
// Frais pro avancés puis remboursés : hors budget (ni vraie dépense, ni vrai revenu)
export const DEFAULT_PRO = { payer: '', salaryMin: 1500, keywords: 'airbnb, uber, bolt, heetch, g7, freenow, booking.com' };
const PRO_CAT = { name: 'Frais pro', color: '#0ea5e9', budget: 0, excluded: true };
const normTxt = x => (x || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
export function applyPro(state) {
  const pro = { ...DEFAULT_PRO, ...(state.pro || {}) };
  const payer = normTxt(pro.payer).trim();
  const kws = normTxt(pro.keywords).split(/[,;\n]/).map(k => k.trim()).filter(Boolean);
  const categories = state.categories.some(c => c.name === PRO_CAT.name) ? state.categories.map(c => (c.name === PRO_CAT.name ? { ...c, excluded: true } : c)) : [...state.categories, PRO_CAT];
  let count = 0;
  const transactions = state.transactions.map(t => {
    if (t.manualCat || t.transferId) return t;
    const l = normTxt(t.label);
    const isPro = (payer && t.amount > 0 && l.includes(payer) && t.amount < (pro.salaryMin || 1500)) || (t.amount < 0 && kws.some(k => l.includes(k)));
    if (isPro && t.category !== PRO_CAT.name) { count++; return { ...t, category: PRO_CAT.name }; }
    if (payer && t.amount >= (pro.salaryMin || 1500) && l.includes(payer) && t.category !== 'Revenus' && categories.some(c => c.name === 'Revenus')) { count++; return { ...t, category: 'Revenus' }; }
    return t;
  });
  return { state: { ...state, categories, transactions }, count };
}
// Paie : virement de l'employeur (mot réglé dans Frais pro) au-dessus du seuil
const normCache = new WeakMap();
const normOf = t => { let v = normCache.get(t); if (v === undefined) { v = normTxt(t.label); normCache.set(t, v); } return v; };
export const isSalary = (t, state) => {
  const payer = normTxt(state.pro?.payer).trim();
  return !!payer && t.amount >= (state.pro?.salaryMin || 1500) && normOf(t).includes(payer);
};
const DEFERRED_RE = /^debit\b|debit (mensuel|differe)|facture (carte|cb)|releve (carte|cb)|carte a debit differe|total carte/;
export const isDeferredCard = (t, state) => {
  const df = state.deferred || DEFAULT_DEFERRED;
  return df.enabled !== false && t.amount <= -20 && +t.date.slice(8, 10) <= (df.day || 10) && DEFERRED_RE.test(norm(t.label));
};
const prevMonth = m => { const [y, mo] = m.split('-').map(Number); return mo === 1 ? `${y - 1}-12` : `${y}-${String(mo - 1).padStart(2, '0')}`; };

export function budgetMonth(t, state) {
  if (t.budgetMonth) return t.budgetMonth;
  const real = t.date.slice(0, 7);
  if (isDeferredCard(t, state)) return prevMonth(real);
  const sh = state.shift;
  if (sh?.enabled && t.amount >= (sh.minAmount || 0) && +t.date.slice(8, 10) >= sh.day && (state.pro?.payer ? isSalary(t, state) : ((sh.categories || []).includes(t.category) || (t.amount >= 1500 && !t.transferId && /^vir/i.test(t.label || ''))))) return nextMonth(real);
  return real;
}
// Catégorie « hors budget » (virements entre tes comptes) : ne compte ni en entrée ni en sortie
export const isCounted = (t, state) => !state.categories.find(c => c.name === t.category)?.excluded;

// Solde de la banque (colonne Solde des imports) en fin de journée ≤ jour donné
export const accOf = t => t.accountId || 'main';
export const inScope = (t, state) => !state.activeAccount || state.activeAccount === 'all' || accOf(t) === state.activeAccount;
export const scopedAccounts = state => (state.activeAccount && state.activeAccount !== 'all' ? state.accounts.filter(a => a.id === state.activeAccount) : state.accounts);

// Solde donné par la banque pour un compte, en fin de journée ≤ jour :
// solde courant ligne par ligne, ou solde du compte à la date de l'export (Boursorama)
export function bankBalanceAt(state, day, accId) {
  let best = null;
  const acc = accId ? state.accounts.find(a => a.id === accId) : null;
  if (acc?.bankBalance && acc.bankBalance.date <= day) best = { date: acc.bankBalance.date, balance: acc.bankBalance.value, seq: Infinity, fromExport: true };
  for (const t of state.transactions) {
    if (t.balance == null || t.date > day || (accId && accOf(t) !== accId)) continue;
    if (!best || t.date > best.date || (t.date === best.date && !best.fromExport && t.importId === best.importId && (t.seq ?? 0) > (best.seq ?? 0))) best = t;
  }
  // la colonne Solde de l'export part du solde « disponible » (empreintes déjà déduites) alors que
  // ces empreintes ne sont pas des lignes du fichier : tout l'historique est décalé de leur montant
  const p = acc?.pendingAtExport || 0;
  return best && p ? { ...best, balance: best.balance + p } : best;
}
// Découvert autorisé connu : si le solde recalculé passe en dessous, c'est qu'il manque des opérations
// avant cette date dans les fichiers → l'historique de ce compte n'est fiable qu'à partir du lendemain
export function reliableFrom(state, accId) {
  const acc = state.accounts.find(a => a.id === accId);
  if (!acc || !(acc.overdraftLimit > 0)) return null;
  const txs = state.transactions.filter(t => accOf(t) === accId).sort((a, b) => bookDate(a).localeCompare(bookDate(b)));
  // le solde reste le même jusqu'à l'opération suivante : fiable à partir du jour de la 1re opération qui le ramène dans la limite
  let bal = accStart(acc), from = null, bad = txs.length && bal < -acc.overdraftLimit - 1;
  for (let i = 0; i < txs.length; i++) {
    bal += txs[i].amount;
    const d = bookDate(txs[i]);
    if (i + 1 < txs.length && bookDate(txs[i + 1]) === d) continue; // solde de fin de journée
    if (bal < -acc.overdraftLimit - 1) { bad = true; from = null; }
    else if (bad) { bad = false; from = d; }
  }
  if (bad) return new Date().toISOString().slice(0, 10);
  return from;
}
export const accStart = a => (a.startBalance || 0) + (a.pendingAtExport || 0);
// date à laquelle l'opération pèse vraiment sur le solde (date de valeur si connue)
export const bookDate = t => t.valueDate || t.date;
// mode 'value' (par défaut) : solde réel, à la date de valeur ; mode 'op' : à la date d'opération (comme la colonne Solde de certains exports)
export const appBalanceAt = (state, day, accId, mode = 'value') => {
  const accs = accId ? state.accounts.filter(a => a.id === accId) : state.accounts;
  const d = mode === 'op' ? t => t.date : bookDate;
  return accs.reduce((a, x) => a + accStart(x), 0) + state.transactions.filter(t => d(t) <= day && (!accId || accOf(t) === accId)).reduce((a, t) => a + t.amount, 0);
};

// Virements entre tes propres comptes : −X sur un compte, +X sur un autre, à 4 jours près → « Virements internes »
export function linkTransfers(state) {
  if (state.accounts.length < 2 || !state.categories.some(c => c.name === 'Virements internes')) return { state, count: 0 };
  const days = d => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 864e5;
  const free = state.transactions.filter(t => !t.transferId && (!t.manualCat || t.category === 'Virements internes'));
  const outs = free.filter(t => t.amount < 0), ins = free.filter(t => t.amount > 0);
  const pairs = [];
  for (const o of outs) for (const i of ins) {
    if (accOf(o) === accOf(i) || Math.abs(o.amount + i.amount) > 0.005) continue;
    const gap = Math.abs(days(o.date) - days(i.date));
    if (gap <= 4) pairs.push([gap, o, i]);
  }
  pairs.sort((a, b) => a[0] - b[0]);
  const used = new Set(), link = {};
  for (const [, o, i] of pairs) {
    if (used.has(o.id) || used.has(i.id)) continue;
    used.add(o.id); used.add(i.id);
    const id = 'tr' + o.id; link[o.id] = id; link[i.id] = id;
  }
  const count = Object.keys(link).length / 2;
  if (!count) return { state, count };
  return { state: { ...state, transactions: state.transactions.map(t => (link[t.id] ? { ...t, transferId: link[t.id], category: 'Virements internes' } : t)) }, count };
}

export const isShifted = (t, state) => budgetMonth(t, state) !== t.date.slice(0, 7);

export const DEFAULT_AI = { learn: true, url: 'http://192.168.1.10:11434', model: '', where: 'auto', phoneEnabled: true, phoneUrl: 'http://127.0.0.1:11434', phoneModel: '' };

export function initialState() {
  return { version: 4, accounts: [{ id: 'main', name: 'Compte principal', number: '', startBalance: 0 }], activeAccount: 'all', transactions: [], categories: DEFAULT_CATEGORIES, rules: DEFAULT_RULES, startBalance: 0, theme: 'auto', imports: [], ai: DEFAULT_AI, plans: [], shift: DEFAULT_SHIFT, deferred: DEFAULT_DEFERRED };
}

export function loadState() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return initialState();
    let s = { ...initialState(), ...JSON.parse(raw) };
    s.ai = { ...DEFAULT_AI, ...(s.ai || {}) };
    s.shift = { ...DEFAULT_SHIFT, ...(s.shift || {}) };
    s.deferred = { ...DEFAULT_DEFERRED, ...(s.deferred || {}) };
    s.pro = { ...DEFAULT_PRO, ...(s.pro || {}) };
    if (Array.isArray(s.categories) && !s.categories.some(c => c.name === PRO_CAT.name)) s.categories = [...s.categories, PRO_CAT];
    if ((s.version || 1) < 2) { // ajout de la catégorie « Virements internes » (hors budget)
      if (!s.categories.some(c => c.name === 'Virements internes')) s.categories = [...s.categories.filter(c => c.name !== 'Divers'), DEFAULT_CATEGORIES.find(c => c.name === 'Virements internes'), ...s.categories.filter(c => c.name === 'Divers')];
      const extra = DEFAULT_RULES.filter(r => r.category === 'Virements internes' && !s.rules.some(x => x.keyword === r.keyword));
      s.rules = [...extra, ...s.rules];
      s.version = 2;
    }
    if (s.version < 3 || !Array.isArray(s.accounts) || !s.accounts.length) { // passage au multi-comptes
      s.accounts = [{ id: 'main', name: 'Compte principal', number: '', startBalance: s.startBalance || 0 }];
      s.transactions = s.transactions.map(t => (t.accountId ? t : { ...t, accountId: 'main' }));
      s.activeAccount = 'all';
      s.version = 3;
    }
    if (s.version < 4) { // v4 : solde Boursorama = solde à l'export (pas un solde ligne par ligne)
      s = migrateExportBalances(s);
      s.version = 4;
    }
    return s;
  } catch {
    return initialState();
  }
}

export function saveState(s) {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* stockage plein ou indisponible */ }
}

export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

export function existingKeys(state) {
  return new Set(state.transactions.map(t => accOf(t) + '|' + txKey(t)));
}

export const fmt = n => (n < 0 ? '−' : '') + Math.abs(n).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €';
export const monthOf = d => d.slice(0, 7);
export const monthLabel = m => {
  const [y, mo] = m.split('-').map(Number);
  return new Date(y, mo - 1, 1).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });
};

// Données importées avant la v1.8 : les soldes « constants » par import deviennent le solde du compte à l'export
export function migrateExportBalances(s) {
  const byImp = {};
  for (const t of s.transactions) if (t.balance != null) (byImp[(t.accountId || 'main') + '|' + (t.importId || '')] ||= []).push(t);
  const exportBal = {}; const strip = new Set();
  const impDate = id => (s.imports || []).find(i => i.id === id)?.date?.slice(0, 10) || '0000';
  for (const [k, list] of Object.entries(byImp)) {
    const ord = [...list].sort((a, b) => a.date.localeCompare(b.date) || (a.seq ?? 0) - (b.seq ?? 0));
    let ok = 0;
    for (let i = 1; i < ord.length; i++) if (Math.abs(ord[i - 1].balance + ord[i].amount - ord[i].balance) < 0.015) ok++;
    if (ord.length > 1 && ok / (ord.length - 1) >= 0.6) continue;
    list.forEach(t => strip.add(t.id));
    const acc = k.split('|')[0];
    const freq = {}; list.forEach(t => (freq[t.balance] = (freq[t.balance] || 0) + 1));
    const value = +Object.entries(freq).sort((a, b) => b[1] - a[1])[0][0];
    // le solde est celui du jour de l'export : on prend l'import le plus récent
    const maxTx = list.reduce((m, t) => (t.date > m ? t.date : m), '0000');
    const id = k.split('|')[1], d = impDate(id);
    const date = d > maxTx ? d : maxTx;
    if (!exportBal[acc] || d > exportBal[acc].imp || (d === exportBal[acc].imp && date > exportBal[acc].date)) exportBal[acc] = { value, date, imp: d };
  }
  if (!strip.size) return s;
  const transactions = s.transactions.map(t => (strip.has(t.id) ? (({ balance, ...r }) => r)(t) : t));
  const accounts = s.accounts.map(a => {
    const eb = exportBal[a.id];
    if (!eb) return a;
    const sum = transactions.filter(t => (t.accountId || 'main') === a.id && t.date <= eb.date).reduce((x, t) => x + t.amount, 0);
    return { ...a, bankBalance: { value: eb.value, date: eb.date }, startBalance: Math.round((eb.value - sum) * 100) / 100 };
  });
  return { ...s, transactions, accounts };
}
