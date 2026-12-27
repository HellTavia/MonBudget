// Tests : enveloppe Frais pro, estimation des paiements en attente, part pro d'un débit carte (données fictives)
import assert from 'node:assert/strict';
import { parseSum, proEnvelope, estimatePending, suggestProPart } from './helpers.js';
import { DEFAULT_CATEGORIES, DEFAULT_DEFERRED } from './store.js';

assert.equal(parseSum('12,50 + 34 + 8,90'), 55.4);
assert.equal(parseSum('20'), 20);
assert.ok(Number.isNaN(parseSum('12 + abc')));

let n = 0;
const tx = (accountId, date, amount, label, category = 'Courses', extra = {}) => ({ id: 'h' + n++, accountId, date, amount, label, category, ...extra });
const base = { categories: DEFAULT_CATEGORIES, deferred: DEFAULT_DEFERRED, accounts: [{ id: 'bo' }, { id: 'ce' }] };

// enveloppe : 45 + 120 avancés, 45 remboursés → 120 dus ; date de départ + dû initial
const s1 = { ...base, pro: {}, transactions: [
  tx('bo', '2026-08-02', -30, 'UBER', 'Frais pro'),
  tx('bo', '2026-09-12', -45, 'UBER', 'Frais pro'),
  tx('ce', '2026-09-20', -120, 'HOTEL', 'Frais pro'),
  tx('bo', '2026-10-08', 45, 'VIR ACME FRAIS', 'Frais pro'),
  tx('bo', '2026-10-09', -50, 'CARTE LIDL'),
] };
assert.equal(proEnvelope(s1).owed, 150);
assert.equal(proEnvelope({ ...s1, pro: { envFrom: '2026-09-01', envStart: 10 } }).owed, 130);

// débit différé : 3 débits de 300, 330, 360 ; au 03/11 celui d'octobre n'est pas passé
const s2 = { ...base, transactions: [
  tx('ce', '2026-08-05', -300, 'DEBIT MENSUEL CARTE', 'Divers'),
  tx('ce', '2026-09-04', -330, 'DEBIT MENSUEL CARTE', 'Divers'),
  tx('ce', '2026-10-05', -360, 'DEBIT MENSUEL CARTE', 'Divers'),
] };
const e1 = estimatePending(s2, 'ce', '2026-11-03');
assert.equal(e1.value, Math.round((330 + 330 * 3 / 30) * 100) / 100);
// une fois le débit de novembre passé : seulement les jours du mois
s2.transactions.push(tx('ce', '2026-11-05', -340, 'DEBIT MENSUEL CARTE', 'Divers'));
const e2 = estimatePending(s2, 'ce', '2026-11-15');
assert.ok(e2.value > 150 && e2.value < 180, String(e2.value));

// carte classique : 10 achats de 20 € sur 30 jours, passés 2 jours après → ~20/3 € par jour × (délai)
const cards = [];
for (let i = 0; i < 10; i++) {
  const d = String(1 + i * 3).padStart(2, '0');
  const b = String(3 + i * 3).padStart(2, '0');
  cards.push(tx('bo', `2026-10-${b}`, -20, `CARTE ${d}/10/26 COMMERCE`));
}
const e3 = estimatePending({ ...base, transactions: cards }, 'bo', '2026-10-31');
assert.ok(e3 && e3.value > 5 && e3.value < 60, JSON.stringify(e3));

// part pro : 200 remboursés en octobre, 45 d'avances notées → 155 à séparer du débit de début novembre
const debit = tx('ce', '2026-11-04', -900, 'DEBIT MENSUEL CARTE', 'Divers');
const s3 = { ...base, transactions: [
  debit,
  tx('bo', '2026-10-12', -45, 'UBER', 'Frais pro'),
  tx('bo', '2026-10-20', 45, 'VIR ACME FRAIS', 'Frais pro'),
  tx('bo', '2026-11-10', 155, 'VIR ACME FRAIS', 'Frais pro'),
] };
assert.equal(suggestProPart(s3, debit).value, 155);
// remboursement d'une avance plus ancienne (septembre, hors fenêtre) : pas à mettre sur le débit
const s4 = { ...base, transactions: [debit, tx('bo', '2026-09-12', -45, 'UBER', 'Frais pro'), tx('bo', '2026-10-08', 45, 'VIR ACME FRAIS', 'Frais pro'), tx('bo', '2026-10-21', 180, 'VIR ACME FRAIS', 'Frais pro')] };
assert.equal(suggestProPart(s4, debit).value, 180);
// après séparation, plus rien à proposer
s3.transactions.push({ ...debit, id: 'sp', amount: -155, category: 'Frais pro', splitOf: debit.id, label: 'DEBIT MENSUEL CARTE (partie Frais pro)' });
assert.equal(suggestProPart(s3, debit).value, 0);
assert.equal(suggestProPart(s3, debit).already, 155);
// pas un débit carte → pas de suggestion
assert.equal(suggestProPart(s3, s3.transactions[1]), null);
console.log('Tests des aides (frais pro, empreintes) OK ✔');
