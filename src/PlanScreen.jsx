import { useMemo, useState } from 'react';
import Importer from './Importer.jsx';
import { tokenize } from './ai.js';
import { fmt, monthLabel, uid, categorize, budgetMonth, isCounted, inScope } from './store.js';
import { saveFile } from './files.js';

const shiftMonth = (m, k) => { const [y, mo] = m.split('-').map(Number); const d = new Date(y, mo - 1 + k, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };

// Associe chaque ligne prévue à une opération réelle du mois (même sens, montant proche ou mêmes mots)
const normS = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
// Ligne « enveloppe » : libellé = nom de catégorie (ex. « Courses 300 € ») → suivie au total de la catégorie
export const isEnvelope = p => normS(p.label) === normS(p.category);

export function matchPlans(plans, txs) {
  const used = new Set();
  const res = {};
  const sorted = plans.filter(p => !isEnvelope(p)).sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));
  for (const p of sorted) {
    const pt = new Set(tokenize(p.label));
    let best = null, bestScore = 0;
    for (const t of txs) {
      if (used.has(t.id) || Math.sign(t.amount) !== Math.sign(p.amount)) continue;
      const diff = Math.abs(Math.abs(t.amount) - Math.abs(p.amount)) / Math.abs(p.amount);
      const overlap = tokenize(t.label).filter(w => pt.has(w)).length;
      let score = 0;
      if (overlap) score += 2 + overlap;
      if (diff <= 0.02) score += 3; else if (diff <= 0.1) score += 1.5;
      if (t.category === p.category) score += 1;
      if (!overlap && diff > 0.02) score = 0; // sans mot commun, il faut le montant quasi exact
      if (score >= 3 && score > bestScore) { best = t; bestScore = score; }
    }
    if (best) { used.add(best.id); res[p.id] = best; }
  }
  return res;
}

export default function PlanScreen({ state, setState, model, month, setMonth, notify, onCat }) {
  const [mode, setMode] = useState('view');
  const [edit, setEdit] = useState(null);
  const plans = (state.plans || []).filter(p => p.month === month);
  const real = state.transactions.filter(t => inScope(t, state) && budgetMonth(t, state) === month && isCounted(t, state));
  const matches = useMemo(() => matchPlans(plans, real), [plans, real]);
  const color = n => state.categories.find(c => c.name === n)?.color || '#94a3b8';

  if (mode === 'import') {
    return <Importer target="plan" state={state} model={model} setState={setState} notify={notify} initialMonth={month}
      done={m => { setMonth(m); setMode('view'); }} onCancel={() => setMode('view')} />;
  }

  const pIn = plans.filter(p => p.amount > 0).reduce((a, p) => a + p.amount, 0);
  const pOut = plans.filter(p => p.amount < 0).reduce((a, p) => a - p.amount, 0);
  const rIn = real.filter(t => t.amount > 0).reduce((a, t) => a + t.amount, 0);
  const rOut = real.filter(t => t.amount < 0).reduce((a, t) => a - t.amount, 0);

  const cats = {};
  plans.filter(p => p.amount < 0).forEach(p => { (cats[p.category] ||= { plan: 0, real: 0 }).plan -= p.amount; });
  real.filter(t => t.amount < 0).forEach(t => { (cats[t.category] ||= { plan: 0, real: 0 }).real -= t.amount; });
  const catRows = Object.entries(cats).sort((a, b) => Math.max(b[1].plan, b[1].real) - Math.max(a[1].plan, a[1].real));
  const matchedIds = new Set(Object.values(matches).map(t => t.id));
  const envSpent = p => real.filter(t => t.category === p.category && Math.sign(t.amount) === Math.sign(p.amount) && !matchedIds.has(t.id)).reduce((a, t) => a + Math.abs(t.amount), 0);
  const done = plans.filter(p => matches[p.id] || (isEnvelope(p) && envSpent(p) >= Math.abs(p.amount))).length;

  const copyTo = (from, to) => {
    const src = (state.plans || []).filter(p => p.month === from);
    if (!src.length) return notify(`Aucune ligne prévue en ${monthLabel(from)}.`);
    const exist = (state.plans || []).filter(p => p.month === to);
    if (exist.length && !confirm(`${monthLabel(to)} a déjà ${exist.length} ligne(s). Ajouter quand même celles de ${monthLabel(from)} ?`)) return;
    setState(s => ({ ...s, plans: [...(s.plans || []), ...src.map(p => ({ ...p, id: uid(), month: to }))] }));
    notify(`${src.length} ligne(s) copiée(s) vers ${monthLabel(to)}`);
    return true;
  };
  const savePlan = p => {
    setState(s => ({ ...s, plans: (s.plans || []).some(x => x.id === p.id) ? s.plans.map(x => (x.id === p.id ? p : x)) : [...(s.plans || []), p] }));
    setEdit(null);
  };
  const delPlan = id => { setState(s => ({ ...s, plans: s.plans.filter(p => p.id !== id) })); setEdit(null); };
  const exportPlan = async () => {
    const lines = ['Type;Libellé;Montant;Catégorie', ...plans.map(p => [p.amount >= 0 ? 'Entrée' : 'Sortie', p.label, Math.abs(p.amount).toFixed(2).replace('.', ','), p.category].join(';'))];
    try { await saveFile(`budget-prevu-${month}.csv`, '﻿' + lines.join('\r\n'), 'text/csv'); } catch (e) { notify('Export impossible : ' + (e?.message || e)); }
  };

  return (
    <>
      <section className="kpis">
        <button className="kpi click" onClick={() => onCat?.({ kind: 'in' })}><small>Entrées prévues ›</small><b className="pos">{fmt(pIn)}</b><em>Réel : {fmt(rIn)}</em></button>
        <button className="kpi click" onClick={() => onCat?.({ kind: 'out' })}><small>Sorties prévues ›</small><b className="neg">{fmt(-pOut)}</b><em>Réel : {fmt(-rOut)}</em></button>
        <div className="kpi"><small>Solde prévu</small><b className={pIn - pOut >= 0 ? 'pos' : 'neg'}>{fmt(pIn - pOut)}</b><em>Réel : {fmt(rIn - rOut)}</em></div>
        <div className="kpi"><small>Reste à dépenser</small><b className={pOut - rOut >= 0 ? 'pos' : 'neg'}>{fmt(pOut - rOut)}</b><em>{done}/{plans.length} ligne{plans.length > 1 ? 's' : ''} passée{done > 1 ? 's' : ''}</em></div>
      </section>

      {!plans.length && (
        <section className="card empty">
          <p className="big">Pas encore de budget pour {monthLabel(month)}</p>
          <p className="muted">Importe ton fichier budget, ajoute des lignes à la main, ou reprends celles du mois précédent.</p>
        </section>
      )}

      <section className="card">
        <div className="stack">
          <button className="primary" onClick={() => setMode('import')}>Importer un fichier budget</button>
          <div className="row">
            <button onClick={() => setEdit({ id: uid(), month, label: '', amount: -0, category: 'Divers', isNew: true })}>+ Ajouter une ligne</button>
            {plans.length ? <button onClick={() => copyTo(month, shiftMonth(month, 1)) && setMonth(shiftMonth(month, 1))}>Copier vers le mois suivant</button>
              : <button onClick={() => copyTo(shiftMonth(month, -1), month)}>Reprendre le mois précédent</button>}
          </div>
        </div>
      </section>

      {catRows.length > 0 && (
        <section className="card">
          <h2>Prévu / réel par catégorie <small className="muted">· touche pour le détail</small></h2>
          {catRows.map(([c, v]) => {
            const max = Math.max(v.plan, v.real, 1), over = v.plan > 0 && v.real > v.plan;
            return (
              <div key={c} className="pr click" role="button" tabIndex={0} onClick={() => onCat?.(c)}>
                <div className="budget-top"><span><span className="dot inl" style={{ background: color(c) }} />{c}</span><span className={over ? 'neg' : ''}>{fmt(-v.real).replace('−', '')} / {v.plan ? fmt(v.plan) : 'non prévu'}</span></div>
                <div className="bar dbl">
                  <i className="planbar" style={{ width: (v.plan / max) * 100 + '%' }} />
                  <i style={{ width: (v.real / max) * 100 + '%', background: over ? 'var(--neg)' : color(c) }} />
                </div>
              </div>
            );
          })}
          <p className="legend"><span className="sw plan" /> Prévu <span className="sw" style={{ background: 'var(--accent)', marginLeft: 8 }} /> Réel</p>
        </section>
      )}

      {plans.length > 0 && (
        <section className="card">
          <h2>Lignes prévues</h2>
          {[...plans].sort((a, b) => b.amount - a.amount).map(p => {
            const m = matches[p.id];
            if (isEnvelope(p)) {
              const sp = envSpent(p), lim = Math.abs(p.amount), pct = Math.min(1, sp / lim);
              return (
                <button key={p.id} className="tx" onClick={() => setEdit(p)}>
                  <span className={'chk env' + (sp > lim && p.amount < 0 ? ' over' : '')} style={{ '--p': pct * 360 + 'deg' }} />
                  <span className="tx-main"><b>{p.label} <em className="tag">enveloppe</em></b><small>{p.amount < 0 ? `${fmt(sp).replace('−', '')} dépensés · ${sp > lim ? 'dépassé de ' + fmt(sp - lim) : 'reste ' + fmt(lim - sp)}` : `${fmt(sp)} reçus sur ${fmt(lim)}`}</small></span>
                  <span className={'tx-amt ' + (p.amount >= 0 ? 'pos' : 'neg')}>{p.amount >= 0 ? '+' : ''}{fmt(p.amount)}</span>
                </button>
              );
            }
            return (
              <button key={p.id} className="tx" onClick={() => setEdit(p)}>
                <span className={'chk' + (m ? ' on' : '')}>{m ? '✓' : ''}</span>
                <span className="tx-main"><b>{p.label}</b><small>{p.category}{m ? ` · passé le ${m.date.slice(8)}/${m.date.slice(5, 7)} (${fmt(m.amount)})` : ' · pas encore passé'}</small></span>
                <span className={'tx-amt ' + (p.amount >= 0 ? 'pos' : 'neg')}>{p.amount >= 0 ? '+' : ''}{fmt(p.amount)}</span>
              </button>
            );
          })}
          <div className="actions">
            <button onClick={exportPlan}>Exporter (CSV)</button>
            <button className="danger" onClick={() => confirm(`Supprimer tout le budget prévu de ${monthLabel(month)} ?`) && setState(s => ({ ...s, plans: s.plans.filter(p => p.month !== month) }))}>Vider ce mois</button>
          </div>
        </section>
      )}

      {edit && <PlanEditor p={edit} state={state} model={model} onSave={savePlan} onDelete={delPlan} onClose={() => setEdit(null)} />}
    </>
  );
}

function PlanEditor({ p, state, model, onSave, onDelete, onClose }) {
  const [kind, setKind] = useState(!p.isNew && p.amount > 0 ? 'in' : 'out');
  const [amount, setAmount] = useState(p.isNew ? '' : String(Math.abs(p.amount)).replace('.', ','));
  const [label, setLabel] = useState(p.label);
  const [category, setCategory] = useState(p.category);
  const [touched, setTouched] = useState(!p.isNew);
  const [month, setMonth] = useState(p.month);
  const n = parseFloat(amount.replace(/\s/g, '').replace(',', '.'));
  const valid = n > 0 && label.trim();
  const onLabel = v => {
    setLabel(v);
    if (!touched) {
      const byName = state.categories.find(c => c.name.toLowerCase() === v.trim().toLowerCase());
      setCategory(byName ? byName.name : categorize(v, kind === 'in' ? 1 : -1, state.rules, state.categories, model));
    }
  };
  return (
    <div className="modal" onClick={onClose}>
      <form className="sheet" onClick={e => e.stopPropagation()} onSubmit={e => { e.preventDefault(); valid && onSave({ id: p.id, month, label: label.trim(), amount: Math.round((kind === 'in' ? n : -n) * 100) / 100, category }); }}>
        <h2>{p.isNew ? 'Nouvelle ligne prévue' : 'Modifier la ligne prévue'}</h2>
        <div className="seg big">
          <button type="button" className={kind === 'in' ? 'on in' : ''} onClick={() => setKind('in')}>+ Entrée</button>
          <button type="button" className={kind === 'out' ? 'on out' : ''} onClick={() => setKind('out')}>− Sortie</button>
        </div>
        <label>Montant prévu (€)<input inputMode="decimal" autoFocus={p.isNew} value={amount} onChange={e => setAmount(e.target.value)} placeholder="0,00" /></label>
        <label>Libellé<input value={label} onChange={e => onLabel(e.target.value)} placeholder="ex. Loyer, Courses, Salaire" /></label>
        <div className="row">
          <label>Mois<input type="month" value={month} onChange={e => e.target.value && setMonth(e.target.value)} /></label>
          <label>Catégorie
            <select value={category} onChange={e => { setCategory(e.target.value); setTouched(true); }}>
              {state.categories.map(c => <option key={c.name}>{c.name}</option>)}
            </select>
          </label>
        </div>
        <div className="actions">
          {!p.isNew && <button type="button" className="danger" onClick={() => onDelete(p.id)}>Supprimer</button>}
          <button type="button" onClick={onClose}>Annuler</button>
          <button type="submit" className="primary" disabled={!valid}>Enregistrer</button>
        </div>
      </form>
    </div>
  );
}
