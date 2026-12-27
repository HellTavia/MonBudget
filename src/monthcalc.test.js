// Tests du rapprochement « résultat du mois → solde réel avant la paie » (données fictives)
import assert from 'node:assert/strict';
import { reconcile, endOfBudgetMonth, pendingCardEstimate } from './monthcalc.js';
import { DEFAULT_CATEGORIES, DEFAULT_SHIFT, DEFAULT_DEFERRED } from './store.js';

let n = 0;
const tx = (accountId, date, amount, label, category = 'Courses', extra = {}) => ({ id: 'x' + n++, accountId, date, amount, label, category, ...extra });
const cats = [...DEFAULT_CATEGORIES.filter(c => c.name !== 'Frais pro'), { name: 'Frais pro', color: '#000', budget: 0, excluded: true }];
if (!cats.some(c => c.name === 'Virements internes')) cats.push({ name: 'Virements internes', color: '#000', budget: 0, excluded: true });
const state = {
  accounts: [{ id: 'bo', name: 'Bourso', startBalance: -150 }, { id: 'ce', name: 'CE', startBalance: 40, pendingAtExport: 310 }],
  categories: cats, shift: DEFAULT_SHIFT, deferred: DEFAULT_DEFERRED,
  pro: { payer: 'acme', salaryMin: 1500, keywords: 'uber' },
  transactions: [
    // août : paie le 28 (comptée en septembre)
    tx('bo', '2026-08-10', -400, 'CARTE LIDL'),
    tx('bo', '2026-08-28', 2400, 'VIR ACME SALAIRE', 'Revenus'),
    tx('bo', '2026-08-30', -60, 'CARTE 29/08/26 RESTO', 'Restaurants'),
    // septembre
    tx('ce', '2026-09-04', -280, 'DEBIT MENSUEL CARTE', 'Divers'),
    tx('bo', '2026-09-05', -900, 'PRLV LOYER', 'Logement'),
    tx('bo', '2026-09-12', -45, 'UBER TRIP', 'Frais pro'),
    tx('bo', '2026-09-15', -200, 'VIR VERS CE', 'Virements internes', { transferId: 't1' }),
    tx('ce', '2026-09-15', 200, 'VIR DE BOURSO', 'Virements internes', { transferId: 't1' }),
    tx('bo', '2026-09-20', -700, 'CARTE AUCHAN'),
    tx('bo', '2026-09-29', 2450, 'VIR ACME SALAIRE', 'Revenus'),
    tx('bo', '2026-09-30', -80, 'CARTE 29/09/26 BAR', 'Restaurants'),
    // octobre
    tx('ce', '2026-10-05', -350, 'DEBIT MENSUEL CARTE', 'Divers'),
    tx('bo', '2026-10-05', -900, 'PRLV LOYER', 'Logement'),
    tx('bo', '2026-10-08', 45, 'VIR ACME NOTE DE FRAIS', 'Frais pro'),
    tx('bo', '2026-10-18', -950, 'CARTE CARREFOUR'),
    tx('bo', '2026-10-29', 2460, 'VIR ACME SALAIRE', 'Revenus'),
    tx('bo', '2026-10-30', -120, 'CARTE 30/10/26 PLEIN', 'Transport'),
    // novembre (en cours)
    tx('bo', '2026-11-02', -90, 'CARTE 01/11/26 COURSES'),
  ],
};
const today = '2026-11-03';
const all = state.transactions;
const accs = state.accounts;

for (const m of ['2026-09', '2026-10', '2026-11']) {
  const r = reconcile(state, all, accs, m, today);
  assert.ok(r, 'rapprochement ' + m);
  const sumItems = r.items.reduce((a, x) => a + x.v, 0);
  assert.ok(Math.abs(r.start + r.result + sumItems - r.end) < 0.011, `${m} : ${r.start} + ${r.result} + ${sumItems} ≠ ${r.end}`);
  assert.equal(r.gap, 0, `${m} : reste inexpliqué ${r.gap}`);
  assert.equal(r.end, Math.round(endOfBudgetMonth(state, all, accs, m, today) * 100) / 100);
}

// octobre : le débit carte d'octobre n'est pas encore là → on prend l'encours saisi (310), pas la moyenne
const est = pendingCardEstimate(state, all, accs, '2026-10', today);
assert.deepEqual(est, { value: -310, source: 'encours' });
const oct = reconcile(state, all, accs, '2026-10', today);
// budget d'octobre : paie de fin sept 2450 − loyer 900 − carrefour 950 − plein 120 − débit carte estimé 310
assert.equal(oct.result, Math.round((2450 - 900 - 950 - 120 - 310) * 100) / 100);
// septembre : le débit de septembre (prélevé le 5/10) est connu → pas d'estimation
assert.equal(pendingCardEstimate(state, all, accs, '2026-09', today), null);
// un seul compte : les virements internes deviennent des décalages « hors budget », le total reste juste
const solo = reconcile(state, all.filter(t => t.accountId === 'bo'), [accs[0]], '2026-09', today);
assert.equal(solo.gap, 0);
assert.ok(solo.items.some(x => x.key === 'hors'));
if (process.env.SHOW) for (const m of ['2026-09', '2026-10', '2026-11']) console.log(JSON.stringify(reconcile(state, all, accs, m, today)));
console.log('Tests du rapprochement mensuel OK ✔');
