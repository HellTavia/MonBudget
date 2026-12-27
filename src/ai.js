// IA de Mon Budget
// 1) Apprentissage local : classifieur bayésien naïf entraîné sur TES opérations déjà classées (hors ligne, instantané)
// 2) Ollama : un vrai modèle de langage sur ton PC (même moteur que l'appli IA Locale) pour classer et analyser

import { budgetMonth, isCounted } from './store.js';

const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const STOP = new Set(['cb', 'carte', 'prlv', 'prelevement', 'sepa', 'vir', 'virement', 'recu', 'emis', 'inst', 'instantane', 'paiement', 'achat', 'facture', 'fact', 'de', 'du', 'des', 'la', 'le', 'les', 'et', 'en', 'au', 'aux', 'pour', 'par', 'sur', 'ref', 'mandat', 'ech', 'europeen', 'fr', 'sa', 'sas', 'sarl', 'www', 'com', 'http', 'https', 'eur', 'x']);

export function tokenize(label) {
  const words = norm(label).replace(/\d+/g, ' ').split(/[^a-z]+/).filter(w => w.length >= 2 && !STOP.has(w));
  const out = [...words];
  for (let i = 0; i < words.length - 1; i++) out.push(words[i] + '_' + words[i + 1]); // paires : « super_u », « uber_eats »
  return out;
}

export function trainModel(transactions) {
  const cats = {}; let docs = 0; const vocab = new Set();
  for (const t of transactions) {
    if (!t.category || (t.category === 'Divers' && !t.manualCat)) continue; // « Divers » par défaut n'apprend rien
    const w = t.manualCat ? 3 : 1; // les corrections faites à la main comptent plus
    const c = (cats[t.category] ||= { docs: 0, words: {}, total: 0, pos: 0 });
    c.docs += w; docs += w;
    if (t.amount > 0) c.pos += w;
    for (const tok of new Set(tokenize(t.label))) { c.words[tok] = (c.words[tok] || 0) + w; c.total += w; vocab.add(tok); }
  }
  return { cats, docs, vocabSize: vocab.size, vocab };
}

export function predict(model, label, amount) {
  if (!model || !model.docs) return null;
  const toks = tokenize(label).filter(t => model.vocab.has(t));
  if (!toks.length) return null; // aucun mot connu : pas de devinette au hasard
  const V = model.vocabSize + 1;
  const scores = Object.entries(model.cats).map(([name, c]) => {
    let s = Math.log(c.docs / model.docs);
    const pSign = amount > 0 ? (c.pos + 0.5) / (c.docs + 1) : (c.docs - c.pos + 0.5) / (c.docs + 1);
    s += Math.log(pSign);
    for (const t of toks) s += Math.log(((c.words[t] || 0) + 0.3) / (c.total + 0.3 * V));
    return [name, s];
  }).sort((a, b) => b[1] - a[1]);
  const max = scores[0][1];
  const sum = scores.reduce((a, [, s]) => a + Math.exp(s - max), 0);
  return { category: scores[0][0], confidence: 1 / sum, known: toks.length };
}

/* ---------------- Ollama ---------------- */

// Requêtes HTTP : via le pont natif Android (pas de souci de CORS ni de http en clair), sinon fetch
let reqId = 0;
const pending = {};
if (typeof window !== 'undefined') {
  window.__nativeHttp = (id, status, body) => {
    const p = pending[id]; if (!p) return; delete pending[id];
    status > 0 ? p.resolve({ status, body }) : p.reject(new Error(body || 'Connexion impossible'));
  };
}
async function http(method, url, body, timeoutMs = 300000) {
  if (typeof window !== 'undefined' && window.MonBudgetNative?.http) {
    const id = ++reqId;
    const res = await new Promise((resolve, reject) => {
      pending[id] = { resolve, reject };
      window.MonBudgetNative.http(id, method, url, body ? JSON.stringify(body) : '', timeoutMs);
    });
    if (res.status >= 400) throw new Error(`Erreur ${res.status} : ${res.body.slice(0, 200)}`);
    return JSON.parse(res.body);
  }
  const ctrl = new AbortController(); const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined, signal: ctrl.signal });
    const txt = await r.text();
    if (!r.ok) throw new Error(`Erreur ${r.status} : ${txt.slice(0, 200)}`);
    return JSON.parse(txt);
  } finally { clearTimeout(timer); }
}

const base = url => url.replace(/\/+$/, '');

export async function ollamaModels(url, timeoutMs = 8000) {
  const r = await http('GET', base(url) + '/api/tags', null, timeoutMs);
  return (r.models || []).map(m => m.name);
}

// Moteur utilisé : le PC (Ollama) ou IA Locale sur ce téléphone (serveur 127.0.0.1:11434, même API)
export const PHONE_URL = 'http://127.0.0.1:11434';
export async function resolveEngine(ai) {
  const pc = { kind: 'pc', url: ai.url, model: ai.model, label: 'PC · ' + (ai.model || '?') };
  const phone = { kind: 'phone', url: ai.phoneUrl || PHONE_URL, model: ai.phoneModel || '', label: 'Téléphone (IA Locale)' + (ai.phoneModel ? ' · ' + ai.phoneModel.replace(/\.gguf$/i, '') : '') };
  const where = ai.where || 'auto';
  if (where === 'pc' || (where === 'auto' && !ai.phoneEnabled)) {
    if (!ai.model) throw new Error("Choisis un modèle pour le PC (bouton Tester).");
    return pc;
  }
  if (where === 'phone') return phone;
  // Auto : le PC s'il répond vite, sinon le téléphone
  if (ai.model) {
    try { await ollamaModels(ai.url, 2500); return pc; } catch { /* PC injoignable */ }
  }
  try { await ollamaModels(phone.url, 2500); return phone; } catch {
    throw new Error("Ni le PC ni IA Locale ne répondent. Allume le PC (ou ton VPN), ou active « Serveur local » dans IA Locale sur ce téléphone.");
  }
}

async function chat(engine, messages, json) {
  const phone = engine.kind === 'phone';
  const r = await http('POST', base(engine.url) + '/api/chat', {
    model: engine.model, messages, stream: false, ...(json ? { format: 'json' } : {}),
    options: { temperature: json ? 0 : 0.4, num_ctx: phone ? 4096 : 8192, ...(phone ? { num_predict: json ? 900 : 700 } : {}) },
  }, phone ? 900000 : 300000);
  return r.message?.content || r.response || '';
}

// JSON parfois entouré de texte ou d'un bloc ``` (petits modèles)
function parseLooseJSON(content) {
  try { return JSON.parse(content); } catch { /* on cherche le bloc */ }
  const s = String(content).replace(/<think>[\s\S]*?<\/think>/g, '').replace(/```(json)?/gi, '');
  const a = s.search(/[[{]/), b = Math.max(s.lastIndexOf('}'), s.lastIndexOf(']'));
  if (a >= 0 && b > a) { try { return JSON.parse(s.slice(a, b + 1)); } catch { /* illisible */ } }
  return null;
}

// Classe une liste d'opérations parmi les catégories existantes (par paquets de 30)
export async function ollamaClassify(engine, items, categories, onProgress) {
  const names = categories.map(c => c.name);
  const out = [];
  const size = engine.kind === 'phone' ? 12 : 30; // le téléphone est bien plus lent : petits paquets
  for (let i = 0; i < items.length; i += size) {
    const batch = items.slice(i, i + size);
    const lines = batch.map((t, j) => `${j}. "${t.label}" ${t.amount > 0 ? '+' : ''}${t.amount.toFixed(2)} €`).join('\n');
    const content = await chat(engine, [
      { role: 'system', content: "Tu classes des opérations bancaires françaises. Tu réponds uniquement en JSON. Utilise exclusivement les catégories fournies, écrites exactement pareil. Indices : CB = paiement carte, PRLV = prélèvement, VIR = virement. Un montant positif est une entrée d'argent." },
      { role: 'user', content: `Catégories autorisées : ${names.join(', ')}.\n\nOpérations :\n${lines}\n\nRéponds au format {"r":[{"i":0,"c":"Catégorie","raison":"2-5 mots"}]} avec une entrée par opération.` },
    ], true);
    const parsed = parseLooseJSON(content);
    if (!parsed) throw new Error("Réponse de l'IA illisible. Essaie un modèle plus gros (ex. qwen2.5:7b sur le PC).");
    const arr = Array.isArray(parsed) ? parsed : parsed.r || parsed.resultats || Object.values(parsed).find(Array.isArray) || [];
    for (const x of arr) {
      const t = batch[+x.i];
      const cat = names.find(n => norm(n) === norm(x.c || x.categorie));
      if (t && cat) out.push({ id: t.id, category: cat, reason: x.raison || x.reason || '' });
    }
    onProgress?.(Math.min(items.length, i + size), items.length);
  }
  return out;
}

// Résumé chiffré envoyé à l'IA (pas tout l'historique brut)
export function monthSummary(state, month) {
  const all = state.transactions;
  const prev = (() => { const [y, m] = month.split('-').map(Number); const d = new Date(y, m - 2, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; })();
  const sumBy = m => {
    const tx = all.filter(t => budgetMonth(t, state) === m && isCounted(t, state));
    const cat = {}; tx.filter(t => t.amount < 0).forEach(t => (cat[t.category] = (cat[t.category] || 0) - t.amount));
    return { inc: tx.filter(t => t.amount > 0).reduce((a, t) => a + t.amount, 0), out: tx.filter(t => t.amount < 0).reduce((a, t) => a - t.amount, 0), cat, tx };
  };
  const cur = sumBy(month), old = sumBy(prev);
  const r = n => Math.round(n * 100) / 100;
  const merchants = {};
  cur.tx.filter(t => t.amount < 0).forEach(t => { const k = t.label.replace(/\d{2}\/\d{2}(\/\d{2,4})?/g, '').replace(/\s+/g, ' ').trim(); merchants[k] = (merchants[k] || 0) - t.amount; });
  return {
    mois: month,
    entrees: r(cur.inc), sorties: r(cur.out), solde_du_mois: r(cur.inc - cur.out),
    sorties_par_categorie: Object.fromEntries(Object.entries(cur.cat).sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, r(v)])),
    mois_precedent: { entrees: r(old.inc), sorties: r(old.out), sorties_par_categorie: Object.fromEntries(Object.entries(old.cat).map(([k, v]) => [k, r(v)])) },
    budgets: Object.fromEntries(state.categories.filter(c => c.budget > 0).map(c => [c.name, c.budget])),
    plus_gros_postes: Object.entries(merchants).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, v]) => `${k} : ${r(v)} €`),
    nombre_operations: cur.tx.length,
  };
}

export async function ollamaAnalyze(engine, summary, question) {
  return chat(engine, [
    { role: 'system', content: "Tu es un conseiller budgétaire bienveillant et concret. Tu réponds en français, en texte simple (pas de tableau), en 150 à 300 mots. Tu t'appuies uniquement sur les chiffres fournis, sans inventer. Tu ne donnes pas de conseil d'investissement." },
    { role: 'user', content: `Voici le résumé de mon budget (JSON) :\n${JSON.stringify(summary, null, 1)}\n\n${question || "Analyse mes dépenses de ce mois : ce qui a changé par rapport au mois précédent, les postes qui pèsent le plus, les dépassements de budget, et 3 pistes d'économies réalistes."}` },
  ], false);
}
