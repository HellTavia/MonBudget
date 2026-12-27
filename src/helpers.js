// Aides : enveloppe Frais pro, estimation des paiements carte en attente, part pro d'un débit carte mensuel
import { accOf, isDeferredCard, budgetMonth, bookDate } from './store.js';

const PRO = 'Frais pro';
const days = d => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 864e5;
const addDays = (d, k) => new Date((days(d) + k) * 864e5).toISOString().slice(0, 10);
const r2 = v => Math.round(v * 100) / 100;
const fr = v => v.toLocaleString('fr-FR', { maximumFractionDigits: 2 });

// « 12,50 + 34 + 8,90 » → 55,40 (plusieurs tickets à mettre à part d'un coup)
export function parseSum(s) {
  const parts = String(s || '').replace(/\s/g, '').split('+').filter(Boolean);
  if (!parts.length) return 0;
  let total = 0;
  for (const p of parts) {
    const v = parseFloat(p.replace(',', '.'));
    if (!isFinite(v)) return NaN;
    total += Math.abs(v);
  }
  return r2(total);
}

// Enveloppe Frais pro : compte virtuel « ton employeur te doit X € », tous comptes confondus.
// avances (sorties Frais pro) − remboursements (entrées Frais pro), depuis la date de départ choisie.
export function proEnvelope(state) {
  const from = state.pro?.envFrom || '';
  const base = state.pro?.envStart || 0;
  const txs = state.transactions.filter(t => t.category === PRO && t.date >= from).sort((a, b) => b.date.localeCompare(a.date));
  const advanced = txs.filter(t => t.amount < 0).reduce((a, t) => a - t.amount, 0);
  const repaid = txs.filter(t => t.amount > 0).reduce((a, t) => a + t.amount, 0);
  return { owed: r2(base + advanced - repaid), advanced: r2(advanced), repaid: r2(repaid), base, from, txs, count: txs.length };
}

// Paiements carte pas encore dans le fichier exporté : estimation à partir de l'historique du compte
//  - carte à débit différé : achats depuis le dernier prélèvement ≈ débit moyen × part du mois écoulée
//  - carte classique : dépense carte moyenne par jour × délai moyen avant passage sur le compte
const CARD_RE = /\bCARTE (\d\d)\/(\d\d)\/(\d\d)\b/i;
export const cardDate = t => { const m = CARD_RE.exec(t.label || ''); return m ? `20${m[3]}-${m[2]}-${m[1]}` : null; };

export function estimatePending(state, accId, today) {
  const txs = state.transactions.filter(t => accOf(t) === accId && !t.correction);
  if (!txs.length) return null;
  const defs = txs.filter(t => isDeferredCard(t, state) && !t.splitOf).sort((a, b) => a.date.localeCompare(b.date));
  if (defs.length >= 2) {
    // un débit et sa partie séparée (frais pro) forment un seul prélèvement
    const full = t => t.amount + txs.filter(x => x.splitOf === t.id).reduce((a, x) => a + x.amount, 0);
    const last3 = defs.slice(-3).map(full);
    const avg = -last3.reduce((a, v) => a + v, 0) / last3.length;
    const cur = today.slice(0, 7);
    const dim = new Date(+cur.slice(0, 4), +cur.slice(5, 7), 0).getDate();
    const dayN = +today.slice(8, 10);
    // le débit des achats du mois dernier est-il déjà passé ?
    const prevPaid = defs.some(t => budgetMonth(t, state) === addDays(`${cur}-01`, -1).slice(0, 7) && t.date <= today);
    const value = r2((prevPaid ? 0 : avg) + avg * dayN / dim);
    return { value, how: prevPaid
      ? `≈ ${dayN} jours d'achats au rythme de tes 3 derniers débits (${fr(r2(avg))} € par mois)`
      : `débit du mois dernier pas encore prélevé (≈ ${fr(r2(avg))} €) + ${dayN} jours de ce mois-ci` };
  }
  const cards = txs.filter(t => t.amount < 0 && cardDate(t) && days(today) - days(t.date) <= 90);
  if (cards.length < 5) return null;
  const lag = cards.reduce((a, t) => a + Math.max(0, days(bookDate(t)) - days(cardDate(t))), 0) / cards.length;
  const first = cards.reduce((m, t) => (cardDate(t) < m ? cardDate(t) : m), today);
  const span = Math.max(30, days(today) - days(first));
  const perDay = -cards.reduce((a, t) => a + t.amount, 0) / span;
  const lastOp = txs.reduce((m, t) => (t.date > m ? t.date : m), '');
  // jours sans opération entre la dernière ligne du fichier et aujourd'hui, plus le délai habituel
  const wait = Math.min(10, Math.max(0, days(today) - days(lastOp)) + lag);
  const value = r2(perDay * wait);
  return { value, how: `≈ ${fr(r2(perDay))} € de carte par jour × ${fr(Math.round(wait * 10) / 10)} jours (délai moyen de passage : ${fr(Math.round(lag * 10) / 10)} j)` };
}

// Part frais pro d'un débit carte mensuel : remboursements de l'employeur que rien n'explique encore
// fenêtre = du 1er du mois des achats jusqu'à 40 jours après le prélèvement
export function suggestProPart(state, tx) {
  if (!isDeferredCard(tx, state)) return null;
  const m = budgetMonth(tx, state);
  const from = `${m}-01`, to = addDays(tx.date, 40);
  const inWin = t => t.date >= from && t.date <= to && t.category === PRO;
  const repaid = state.transactions.filter(t => inWin(t) && t.amount > 0).reduce((a, t) => a + t.amount, 0);
  const advanced = state.transactions.filter(t => inWin(t) && t.amount < 0).reduce((a, t) => a - t.amount, 0);
  const already = -state.transactions.filter(t => t.splitOf === tx.id).reduce((a, t) => a + t.amount, 0);
  // un remboursement peut couvrir une avance plus ancienne (hors fenêtre) : on borne par l'enveloppe
  const env = proEnvelope(state);
  const unexplained = r2(Math.min(repaid - advanced, -env.owed));
  const info = { repaid: r2(repaid), advanced: r2(advanced), already: r2(already), envOwed: env.owed };
  if (unexplained < 1) return { value: 0, ...info };
  return { value: r2(Math.min(unexplained, Math.abs(tx.amount))), ...info };
}
