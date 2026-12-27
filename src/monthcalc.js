// Calculs « fin de mois » partagés par le Bilan : jour de référence (veille de la paie), disponible réel,
// et rapprochement entre le résultat budget du mois et le solde réel juste avant la paie.
import { appBalanceAt, budgetMonth, isCounted, isDeferredCard, accOf, bookDate, monthOf } from './store.js';

export const shiftMonth = (m, k) => { const [y, mo] = m.split('-').map(Number); const d = new Date(y, mo - 1 + k, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
export const dayBefore = d => { const x = new Date(d + 'T12:00:00'); x.setDate(x.getDate() - 1); return x.toISOString().slice(0, 10); };

// 1re paie reçue ce mois-ci et comptée le mois suivant
export function payOf(all, m, state) {
  return all.filter(t => monthOf(t.date) === m && t.amount > 0 && budgetMonth(t, state) !== m).sort((a, b) => a.date.localeCompare(b.date))[0] || null;
}

// jour de référence d'un mois : aujourd'hui (mois en cours), veille de la paie, ou dernier jour
export function refDay(all, m, state, today) {
  const cur = today.slice(0, 7);
  if (m === cur) return today;
  const pay = payOf(all, m, state);
  return pay ? dayBefore(pay.date) : `${m}-31`;
}

// carte à débit différé : achats déjà faits mais prélevés plus tard → déduits du disponible au jour D
export function deferredPending(state, a, D) {
  const allDefs = state.transactions.filter(t => accOf(t) === a.id && isDeferredCard(t, state));
  if (!allDefs.length) return 0;
  // la partie « Frais pro » (hors budget) d'un débit carte est remboursée : elle ne pèse pas sur ton vrai disponible
  const defs = allDefs.filter(t => !t.noPending && isCounted(t, state));
  const later = defs.filter(t => budgetMonth(t, state) <= monthOf(D) && bookDate(t) > D);
  let sum = later.reduce((x, t) => x + t.amount, 0);
  // débit des achats de ce mois-ci pas encore dans le fichier : c'est l'encours saisi (paiements en attente)
  const lastDef = allDefs.reduce((m, t) => (budgetMonth(t, state) > m ? budgetMonth(t, state) : m), '');
  if (monthOf(D) > lastDef) sum -= a.pendingAtExport || 0;
  return sum;
}

// paiements carte déjà faits mais pas encore sur le compte au jour D, pour un compte
export function pendingAt(state, a, D, today) {
  return D >= today ? -(a.pendingAtExport || 0) : deferredPending(state, a, D);
}

// disponible réel (tous comptes donnés) au jour de référence du mois
export function endOfBudgetMonth(state, all, accs, m, today) {
  if (m > today.slice(0, 7)) return null;
  const D = refDay(all, m, state, today);
  if (!all.some(t => bookDate(t) <= D)) return null;
  return accs.reduce((x, a) => x + appBalanceAt(state, D, a.id) + pendingAt(state, a, D, today), 0);
}

// débit carte différé d'un mois terminé, pas encore dans les fichiers (il arrive début du mois suivant)
// → l'encours saisi s'il couvre ce mois (mois qui vient de se terminer), sinon la moyenne des 3 derniers débits
export function pendingCardEstimate(state, all, accs, m, today) {
  const cur = today.slice(0, 7);
  const deferredAll = all.filter(t => isDeferredCard(t, state)).sort((a, b) => a.date.localeCompare(b.date));
  if (!deferredAll.length || m >= cur) return null;
  if (deferredAll.some(t => budgetMonth(t, state) === m)) return null;
  const lastDefMonth = budgetMonth(deferredAll[deferredAll.length - 1], state);
  if (m <= lastDefMonth) return null;
  const defAccs = accs.filter(a => deferredAll.some(t => accOf(t) === a.id));
  const encours = defAccs.reduce((x, a) => x + (a.pendingAtExport || 0), 0);
  if (m === shiftMonth(cur, -1) && encours > 0.005) return { value: -encours, source: 'encours' };
  if (deferredAll.length < 2) return null;
  const last = deferredAll.slice(-3);
  return { value: last.reduce((a, t) => a + t.amount, 0) / last.length, source: 'moyenne' };
}

// Rapprochement : résultat budget du mois + découvert repris + décalages = disponible réel avant la paie
// Chaque décalage est une vraie somme d'opérations : le total tombe juste au centime.
export function reconcile(state, all, accs, m, today) {
  const prev = shiftMonth(m, -1);
  const end = endOfBudgetMonth(state, all, accs, m, today);
  const start = endOfBudgetMonth(state, all, accs, prev, today);
  if (end == null || start == null) return null;
  const Dm = refDay(all, m, state, today), Dp = refDay(all, prev, state, today);
  const accIds = new Set(accs.map(a => a.id));
  const mine = all.filter(t => accIds.has(accOf(t)));
  const budgetTx = mine.filter(t => isCounted(t, state) && budgetMonth(t, state) === m);
  const inc = budgetTx.filter(t => t.amount > 0).reduce((a, t) => a + t.amount, 0);
  const out = budgetTx.filter(t => t.amount < 0).reduce((a, t) => a + t.amount, 0);
  const est = pendingCardEstimate(state, all, accs, m, today);
  const result = inc + out + (est ? est.value : 0);
  const inWin = t => bookDate(t) > Dp && bookDate(t) <= Dm;
  const sum = arr => arr.reduce((a, t) => a + t.amount, 0);
  const pend = D => accs.reduce((x, a) => x + pendingAt(state, a, D, today), 0);
  const def = t => isDeferredCard(t, state);
  // carte : débits différés (comptés le mois des achats) et paiements en attente
  const card = sum(mine.filter(t => inWin(t) && isCounted(t, state) && budgetMonth(t, state) < m && def(t)))
    - sum(budgetTx.filter(t => !inWin(t) && def(t)))
    + pend(Dm) - pend(Dp) - (est ? est.value : 0);
  const prevTail = sum(mine.filter(t => inWin(t) && isCounted(t, state) && budgetMonth(t, state) < m && !def(t)));
  const thisTail = -sum(budgetTx.filter(t => bookDate(t) > Dm && !def(t)));
  const early = -sum(budgetTx.filter(t => bookDate(t) <= Dp && !def(t)));
  const nextIn = sum(mine.filter(t => inWin(t) && isCounted(t, state) && budgetMonth(t, state) > m));
  const horsTx = mine.filter(t => inWin(t) && !isCounted(t, state));
  const pro = sum(horsTx.filter(t => t.category === 'Frais pro'));
  const hors = sum(horsTx.filter(t => t.category !== 'Frais pro'));
  const r2 = v => Math.round(v * 100) / 100;
  const items = [
    { key: 'card', v: card },
    { key: 'prevTail', v: prevTail },
    { key: 'thisTail', v: thisTail },
    { key: 'early', v: early },
    { key: 'nextIn', v: nextIn },
    { key: 'pro', v: pro },
    { key: 'hors', v: hors },
  ].map(x => ({ ...x, v: r2(x.v) })).filter(x => Math.abs(x.v) >= 0.01);
  const shifts = r2(items.reduce((a, x) => a + x.v, 0));
  // reste éventuel (arrondis) : rangé avec la carte pour que tout tombe juste
  const gap = r2(end - start - result - shifts);
  return { m, prev, Dm, Dp, start: r2(start), end: r2(end), inc: r2(inc), out: r2(out), est, result: r2(result), items, shifts: r2(shifts + gap), gap };
}
