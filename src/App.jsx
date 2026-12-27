import { useEffect, useMemo, useState } from 'react';
import { analyzeText, buildTransactions, decodeBuffer, txKey } from './parser.js';
import { loadState, saveState, categorize, uid, fmt, monthOf, monthLabel, initialState, budgetMonth, isShifted, isCounted, bankBalanceAt, appBalanceAt, inScope, scopedAccounts, accOf, linkTransfers, isDeferredCard, bookDate, accStart, applyPro, DEFAULT_PRO, reliableFrom } from './store.js';
import { saveFile, toCSV } from './files.js';
import { trainModel, predict } from './ai.js';
import AIScreen from './AIScreen.jsx';
import Importer from './Importer.jsx';
import PlanScreen from './PlanScreen.jsx';
import Diagnostic from './Diagnostic.jsx';
import { proEnvelope, estimatePending, suggestProPart, parseSum } from './helpers.js';
import { reconcile, pendingCardEstimate, deferredPending as defPending, endOfBudgetMonth } from './monthcalc.js';

const today = () => new Date().toISOString().slice(0, 10);
const thisMonth = () => today().slice(0, 7);
const shiftMonth = (m, k) => { const [y, mo] = m.split('-').map(Number); const d = new Date(y, mo - 1 + k, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
const frDate = d => { const [y, m, j] = d.split('-'); return `${j}/${m}/${y}`; };

export default function App() {
  const [state, setRaw] = useState(loadState);
  const [tab, setTab] = useState('home');
  const [month, setMonth] = useState(thisMonth);
  const [editing, setEditing] = useState(null);
  const [catView, setCatView] = useState(null); // catégorie ouverte (liste de ses opérations du mois)
  const [toast, setToast] = useState('');

  // Modèle appris sur les opérations déjà classées (recalculé quand elles changent)
  const model = useMemo(() => (state.ai?.learn ? trainModel(state.transactions) : null), [state.transactions, state.ai?.learn]);

  // Bouton retour Android : ferme la fenêtre ouverte, sinon revient au Bilan, sinon quitte
  useEffect(() => {
    window.__back = () => {
      if (editing) { setEditing(null); return true; }
      if (catView) { setCatView(catView.from || null); return true; }
      if (tab !== 'home') { setTab('home'); return true; }
      return false;
    };
  }, [editing, tab, catView]);

  const setState = fn => setRaw(s => { const n = typeof fn === 'function' ? fn(s) : fn; saveState(n); return n; });
  // relie les virements entre tes comptes restés à moitié classés (un côté « Virements internes », l'autre non)
  useEffect(() => { setState(s => { const r = linkTransfers(s); return r.count ? r.state : s; }); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const notify = msg => { setToast(msg); setTimeout(() => setToast(''), 2600); };

  useEffect(() => {
    const dark = state.theme === 'dark' || (state.theme === 'auto' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  }, [state.theme]);

  // Au premier lancement après un import, se placer sur le mois le plus récent qui a des données
  useEffect(() => {
    if (!state.transactions.some(t => monthOf(t.date) === month) && state.transactions.length) {
      setMonth(state.transactions.reduce((a, t) => (t.date > a ? t.date : a), '0000').slice(0, 7));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const saveTx = (tx, extra) => {
    setState(s => {
      const exists = s.transactions.some(t => t.id === tx.id);
      const transactions = exists ? s.transactions.map(t => (t.id === tx.id ? tx : t)) : [...s.transactions, tx];
      return { ...s, transactions: extra ? [...transactions, extra] : transactions };
    });
    setEditing(null);
    notify('Opération enregistrée');
  };
  const deleteTx = id => { setState(s => {
    const t = s.transactions.find(x => x.id === id);
    // une correction de solde connu va avec un décalage du solde de départ : on l'annule aussi
    const accounts = t?.correction ? s.accounts.map(a => (a.id === accOf(t) ? { ...a, startBalance: Math.round(((a.startBalance || 0) + t.amount) * 100) / 100 } : a)) : s.accounts;
    return { ...s, accounts, transactions: s.transactions.filter(x => x.id !== id) };
  }); setEditing(null); notify('Opération supprimée'); };

  return (
    <div className="app">
      <header className="top">
        <h1>{tab === 'settings' ? 'Réglages' : 'Mon Budget'}</h1>
        {(tab === 'home' || tab === 'list' || tab === 'ai' || tab === 'plan') && (
          <div className="month">
            <button onClick={() => setMonth(m => shiftMonth(m, -1))} aria-label="Mois précédent">‹</button>
            <span>{monthLabel(month)}</span>
            <button onClick={() => setMonth(m => shiftMonth(m, 1))} aria-label="Mois suivant">›</button>
          </div>
        )}
        <button className={'gear' + (tab === 'settings' ? ' on' : '')} onClick={() => setTab(tab === 'settings' ? 'home' : 'settings')} aria-label="Réglages">⚙</button>
      </header>

      <main>
        {state.accounts.length > 1 && ['home', 'list', 'plan', 'ai'].includes(tab) && (
          <div className="accbar">
            {[{ id: 'all', name: 'Tous les comptes' }, ...state.accounts].map(a => (
              <button key={a.id} className={'chip' + ((state.activeAccount || 'all') === a.id ? ' on' : '')} onClick={() => setState(s => ({ ...s, activeAccount: a.id }))}>{a.name}</button>
            ))}
          </div>
        )}
        {tab === 'home' && <Dashboard state={state} month={month} onOpen={setEditing} onCat={c => setCatView(typeof c === 'string' ? { kind: 'cat', name: c } : c)} goImport={() => setTab('import')} />}
        {tab === 'list' && <TxList state={state} month={month} onOpen={setEditing} />}
        {tab === 'plan' && <PlanScreen state={state} setState={setState} model={model} month={month} setMonth={setMonth} notify={notify} onCat={c => setCatView(typeof c === 'string' ? { kind: 'cat', name: c } : c)} />}
        {tab === 'ai' && <AIScreen state={state} setState={setState} model={model} month={month} notify={notify} />}
        {tab === 'import' && <Importer state={state} model={model} setState={setState} notify={notify} done={m => { if (m) setMonth(thisMonth()); window.scrollTo(0, 0); }} header={<MonthlyCheck state={state} setState={setState} goHome={() => { setMonth(thisMonth()); setTab('home'); }} />} />}
        {tab === 'settings' && <Settings state={state} setState={setState} notify={notify} />}
      </main>

      {(tab === 'home' || tab === 'list') && (
        <button className="fab" onClick={() => setEditing({ id: uid(), date: today(), label: '', amount: -0, category: 'Divers', note: '', isNew: true, accountId: state.activeAccount && state.activeAccount !== 'all' ? state.activeAccount : state.accounts[0].id })} aria-label="Ajouter une opération">+</button>
      )}

      <nav className="tabs">
        {[['home', '◉', 'Bilan'], ['list', '☰', 'Opérations'], ['plan', '◎', 'Prévu'], ['import', '⇪', 'Importer'], ['ai', '✦', 'IA']].map(([k, ico, lab]) => (
          <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}><span>{ico}</span>{lab}</button>
        ))}
      </nav>

      {(catView?.kind === 'transfers' || catView?.kind === 'divers') && <TransfersSheet mode={catView.kind} state={state} setState={setState} onClose={() => setCatView(null)} notify={notify} />}
      {catView && catView.kind !== 'transfers' && catView.kind !== 'divers' && <CategorySheet view={catView} setView={setCatView} state={state} setState={setState} month={month} setMonth={setMonth} onOpen={setEditing} onClose={() => setCatView(null)} notify={notify} />}
      {editing && <TxEditor tx={editing} state={state} model={model} onSave={saveTx} onDelete={deleteTx} onClose={() => setEditing(null)} />}
      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}


/* ---------------- Import du mois : les étapes à suivre ---------------- */
function MonthlyCheck({ state, setState, goHome }) {
  const [ver, setVer] = useState(0); // force la mise à jour du champ quand on prend l'estimation
  const today = new Date().toISOString().slice(0, 10);
  const frD = d => `${d.slice(8)}/${d.slice(5, 7)}`;
  const daysAgo = d => Math.round((Date.parse(today) - Date.parse(d)) / 864e5);
  const rows = state.accounts.map(a => {
    const txs = state.transactions.filter(t => accOf(t) === a.id && !t.correction);
    const lastOp = txs.reduce((m, t) => (t.date > m ? t.date : m), '');
    const impIds = new Set(txs.map(t => t.importId).filter(Boolean));
    const lastImp = (state.imports || []).filter(im => impIds.has(im.id)).reduce((m, im) => (im.date > m ? im.date : m), '').slice(0, 10);
    const deferred = txs.some(t => isDeferredCard(t, state));
    const dispo = appBalanceAt(state, today, a.id) - (a.pendingAtExport || 0);
    const est = estimatePending(state, a.id, today);
    // montant saisi avant le dernier import : sans doute plus à jour
    const stale = !!(a.pendingDate && lastImp && a.pendingDate < lastImp);
    return { a, lastOp, lastImp, fresh: lastImp && daysAgo(lastImp) <= 3, deferred, dispo, est, stale };
  });
  if (!state.transactions.length) return null;
  const setPending = (id, v) => setState(s => ({ ...s, accounts: s.accounts.map(x => (x.id === id ? { ...x, pendingAtExport: v, pendingDate: today } : x)) }));
  return (
    <section className="card monthly">
      <h2>Import du mois</h2>
      <p className="muted small">Les 3 étapes à faire, idéalement le même jour pour tous tes comptes.</p>
      <h3><span className="step">1</span> Importe le fichier de chaque compte</h3>
      {rows.map(r => (
        <div key={r.a.id} className="ex-row">
          <span>{r.a.name}<small className="muted"> · dernière opération {r.lastOp ? frD(r.lastOp) : '—'}</small></span>
          {r.fresh ? <b className="pos">✓ importé le {frD(r.lastImp)}</b> : <b className="neg">à importer</b>}
        </div>
      ))}
      <p className="muted small">Choisis le fichier juste en dessous : l'appli reconnaît le compte et ignore les opérations déjà là.</p>
      <h3><span className="step">2</span> Paiements carte en attente</h3>
      <p className="muted small">Le total que ton appli bancaire affiche en attente, <b>au moment de l'export</b> (pas encore dans le fichier). Remplace l'ancien montant, mets 0 s'il n'y a rien.</p>
      {rows.map(r => (
        <label key={r.a.id} className="pending-in">
          <span>{r.a.name}{r.deferred ? ' — achats carte du mois pas encore prélevés' : ' — empreintes carte en attente'}</span>
          <input className="num" inputMode="decimal" key={r.a.id + ':m:' + ver} defaultValue={r.a.pendingAtExport ? String(r.a.pendingAtExport).replace('.', ',') : ''} placeholder="0" onChange={e => setPending(r.a.id, Math.round(Math.abs(parseFloat(e.target.value.replace(/\s/g, '').replace(',', '.')) || 0) * 100) / 100)} />
          <small className={r.stale ? 'neg' : 'muted'}>
            {r.a.pendingDate ? (r.stale ? `⚠ saisi le ${frD(r.a.pendingDate)}, avant ton dernier import : à mettre à jour` : `saisi le ${frD(r.a.pendingDate)}`) : ''}
            {r.est && r.est.value > 0.5 && <> {r.a.pendingDate ? '· ' : ''}estimation <b>{fmt(r.est.value)}</b> <button type="button" className="link" onClick={() => { setPending(r.a.id, r.est.value); setVer(v => v + 1); }}>utiliser</button><br /><span className="muted">{r.est.how}. Le chiffre de ta banque reste le plus juste.</span></>}
          </small>
        </label>
      ))}
      <h3><span className="step">3</span> Vérifie le disponible</h3>
      {rows.map(r => (
        <div key={r.a.id} className="ex-row"><span>{r.a.name} :</span><b className={r.dispo >= 0 ? '' : 'neg'}>{fmt(r.dispo)}</b></div>
      ))}
      <p className="muted small">Chaque chiffre doit être égal au <b>disponible</b> de ton appli bancaire. Sinon : corrige l'étape 2, ou le solde du jour dans ⚙ Réglages → Comptes.</p>
      <button className="primary" onClick={goHome}>C'est bon, voir mon Bilan</button>
    </section>
  );
}

/* ---------------- Bilan ---------------- */
function Dashboard({ state, month, onOpen, onCat, goImport }) {
  const { categories } = state;
  const all = state.transactions.filter(t => inScope(t, state));
  const accs = scopedAccounts(state);
  const startBalance = accs.reduce((a, x) => a + accStart(x), 0);
  const pendingNow = accs.reduce((a, x) => a + (x.pendingAtExport || 0), 0);
  const isCurMonth = month === new Date().toISOString().slice(0, 7);
  const tx = all.filter(t => budgetMonth(t, state) === month && isCounted(t, state));
  const inc = tx.filter(t => t.amount > 0).reduce((a, t) => a + t.amount, 0);
  const out = tx.filter(t => t.amount < 0).reduce((a, t) => a - t.amount, 0);
  const balance = startBalance + all.reduce((a, t) => a + t.amount, 0);
  // soldes réels : à la date de valeur (jour où la banque débite vraiment)
  const endOfMonth = startBalance + all.filter(t => monthOf(bookDate(t)) <= month).reduce((a, t) => a + t.amount, 0);
  // report : le solde de fin du mois précédent est le solde de début de ce mois
  const startOfMonth = startBalance + all.filter(t => monthOf(bookDate(t)) < month).reduce((a, t) => a + t.amount, 0);
  const monthReal = all.filter(t => monthOf(bookDate(t)) === month);
  const realIn = monthReal.filter(t => t.amount > 0).reduce((a, t) => a + t.amount, 0);
  const realOut = monthReal.filter(t => t.amount < 0).reduce((a, t) => a - t.amount, 0);
  // avec plusieurs comptes, les virements entre eux gonflent entrées ET sorties : on les met à part
  const multi = accs.length > 1;
  const isInt = t => multi && !isCounted(t, state);
  const intIn = monthReal.filter(t => t.amount > 0 && isInt(t)).reduce((a, t) => a + t.amount, 0);
  const intOut = monthReal.filter(t => t.amount < 0 && isInt(t)).reduce((a, t) => a - t.amount, 0);
  const inByCat = {};
  monthReal.filter(t => t.amount > 0 && !isInt(t)).forEach(t => (inByCat[t.category] = (inByCat[t.category] || 0) + t.amount));
  const inRows = Object.entries(inByCat).sort((a, b) => b[1] - a[1]);
  const prevLabel = monthLabel(shiftMonth(month, -1)).split(' ')[0];
  // solde juste avant la paie (fin du « mois budget ») : la veille de la 1re paie reçue ce mois-ci et comptée le mois suivant
  const payTx = all.filter(t => monthOf(t.date) === month && t.amount > 0 && budgetMonth(t, state) !== month).sort((a, b) => a.date.localeCompare(b.date))[0];
  const dayBefore = d => { const x = new Date(d + 'T12:00:00'); x.setDate(x.getDate() - 1); return x.toISOString().slice(0, 10); };
  const beforePay = payTx ? accs.reduce((a, x) => a + appBalanceAt(state, dayBefore(payTx.date), x.id), 0) : null;
  // contrôles : variation réelle du compte (vraies dates, tout compris) et solde de la banque
  const realTx = all.filter(t => monthOf(t.date) === month);
  const realDiff = realTx.reduce((a, t) => a + t.amount, 0);
  const lastDay = `${month}-31`;
  // contrôle par compte : solde calculé vs solde de la banque
  const checks = accs.map(a => {
    const b = bankBalanceAt(state, lastDay, a.id);
    return { a, end: appBalanceAt(state, lastDay, a.id), start: appBalanceAt(state, shiftMonth(month, -1) + '-31', a.id), bank: b, gap: b ? Math.round((appBalanceAt(state, b.date, a.id, b.fromExport ? 'value' : 'op') - b.balance) * 100) / 100 : null };
  });
  const withBank = checks.filter(c => c.bank);
  const bank = withBank.length ? withBank[0].bank : null;
  const bankGap = withBank.length ? Math.round(withBank.reduce((x, c) => x + c.gap, 0) * 100) / 100 : null;
  const shiftedIn = tx.filter(t => isShifted(t, state) && t.amount > 0).reduce((a, t) => a + t.amount, 0);
  const shiftedOut = all.filter(t => monthOf(t.date) === month && budgetMonth(t, state) !== month && t.amount > 0).reduce((a, t) => a + t.amount, 0);
  // débit carte différé : prélevé le mois suivant, compté dans ce mois-ci
  const defIn = tx.filter(t => isShifted(t, state) && t.amount < 0).reduce((a, t) => a + t.amount, 0);
  const defOut = all.filter(t => monthOf(t.date) === month && budgetMonth(t, state) !== month && t.amount < 0).reduce((a, t) => a + t.amount, 0);
  const hasShift = [shiftedIn, shiftedOut, defIn, defOut].some(v => Math.abs(v) >= 0.01);
  // débit carte différé de CE mois pas encore prélevé (il arrivera début du mois suivant) → estimation
  const cardEst = pendingCardEstimate(state, all, accs, month, new Date().toISOString().slice(0, 10));
  const pendingCard = cardEst ? cardEst.value : 0;
  // « déjà dépensé mais pas encore débité » : achats carte faits avant le jour D mais passés sur le compte après
  const cardDate = t => { const m = /\bCARTE (\d\d)\/(\d\d)\/(\d\d)\b/i.exec(t.label || ''); return m ? `20${m[3]}-${m[2]}-${m[1]}` : null; };
  const spentNotBooked = D => all.filter(t => t.amount < 0 && bookDate(t) > D && (
    (cardDate(t) && cardDate(t) <= D) ||
    (isDeferredCard(t, state) && budgetMonth(t, state) <= monthOf(D) && monthOf(bookDate(t)) > monthOf(D))
  )).reduce((a, t) => a + t.amount, 0);
  const pendingEnd = spentNotBooked(lastDay) + (pendingCard < 0 ? pendingCard : 0);
  const pendingBefore = payTx ? spentNotBooked(dayBefore(payTx.date)) + (pendingCard < 0 ? pendingCard : 0) : 0;
  const todayStr = new Date().toISOString().slice(0, 10);
  const heroDay = isCurMonth ? todayStr : payTx ? dayBefore(payTx.date) : lastDay;
  // carte à débit différé : les achats du mois sont déjà dépensés mais prélevés début du mois suivant
  // → on les déduit pour avoir le vrai « disponible » (comme l'affiche la banque)
  const deferredPending = (a, D) => defPending(state, a, D);
  const heroAccs = accs.map(a => { const rf = reliableFrom(state, a.id); const dp = isCurMonth ? -(a.pendingAtExport || 0) : deferredPending(a, heroDay); return { a, rf, dp, bad: rf && heroDay < rf, v: appBalanceAt(state, heroDay, a.id) + dp }; });
  const heroDeferred = !isCurMonth && heroAccs.some(h => h.dp < -0.5);
  const heroBad = heroAccs.filter(h => h.bad);
  const heroTotal = heroAccs.reduce((x, h) => x + h.v, 0);
  // comptes dont l'historique est incomplet pour ce mois-ci (opérations manquantes dans les fichiers)
  const monthBad = heroAccs.filter(h => h.rf && `${month}-01` < h.rf);
  const frDate = d => `${d.slice(8)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
  const internal = realTx.filter(t => !isCounted(t, state)).reduce((a, t) => a + t.amount, 0);
  const diversCount = all.filter(t => t.category === 'Divers' && !t.transferId).length;
  const untriaged = all.filter(t => isTransfer(t) && !t.manualCat && !t.transferId && isCounted(t, state)).length;
  const color = n => categories.find(c => c.name === n)?.color || '#94a3b8';

  const byCat = {};
  tx.filter(t => t.amount < 0).forEach(t => (byCat[t.category] = (byCat[t.category] || 0) - t.amount));
  const catRows = Object.entries(byCat).sort((a, b) => b[1] - a[1]);
  const budgets = categories.filter(c => c.budget > 0);

  const months = Array.from({ length: 6 }, (_, i) => shiftMonth(month, i - 5));
  const hist = months.map(m => {
    const t = all.filter(x => budgetMonth(x, state) === m && isCounted(x, state));
    return { m, inc: t.filter(x => x.amount > 0).reduce((a, x) => a + x.amount, 0), out: t.filter(x => x.amount < 0).reduce((a, x) => a - x.amount, 0) };
  });
  const histMax = Math.max(1, ...hist.flatMap(h => [h.inc, h.out]));
  // vrai solde « fin de mois » = la veille de la paie, achats carte différés déduits (comme le gros chiffre du haut)
  const curM = new Date().toISOString().slice(0, 7);
  const soldeAvantPaie = m => endOfBudgetMonth(state, all, accs, m, todayStr);
  const soldes = months.map(m => ({ m, v: soldeAvantPaie(m) }));
  const soldeMax = Math.max(1, ...soldes.map(x => Math.abs(x.v || 0)));
  // reste réel du mois en cours : le budget du mois + le découvert repris de la fin du mois précédent (+ décalages)
  // rapprochement complet : résultat du mois + découvert repris + décalages = disponible réel avant la paie
  const rec = reconcile(state, all, accs, month, todayStr);
  const env = proEnvelope(state);
  const staleAccs = isCurMonth ? accs.filter(a => {
    const ids = new Set(state.transactions.filter(t => accOf(t) === a.id).map(t => t.importId).filter(Boolean));
    const lastImp = (state.imports || []).filter(im => ids.has(im.id)).reduce((m, im) => (im.date > m ? im.date : m), '').slice(0, 10);
    return a.pendingDate && lastImp && a.pendingDate < lastImp;
  }) : [];
  const result = rec ? rec.result : inc - out + pendingCard;
  const recLabels = {
    card: 'Carte : débit différé et paiements en attente',
    prevTail: `Fin ${prevLabel} après la veille de la paie (comptée en ${prevLabel})`,
    thisTail: `Fin ${monthLabel(month).split(' ')[0]} après la veille de la paie (passera après)`,
    early: 'Comptées ce mois-ci mais passées avant',
    nextIn: 'Comptées le mois suivant',
    pro: 'Frais pro (avancés ou remboursés, hors budget)',
    hors: 'Hors budget (virements entre tes comptes, prêts…)',
  };
  const biggest = tx.filter(t => t.amount < 0).sort((a, b) => a.amount - b.amount).slice(0, 5);

  if (!all.length) {
    return (
      <div className="empty card">
        <p className="big">Bienvenue 👋</p>
        <p>Importe un relevé <b>CSV</b> ou <b>TXT</b> de ta banque, ou ajoute tes entrées et sorties à la main avec le bouton <b>+</b>.</p>
        <button className="primary" onClick={goImport}>Importer un fichier</button>
      </div>
    );
  }

  return (
    <>
      <section className="card hero">
        <h2>{isCurMonth ? "Où j'en suis aujourd'hui" : (payTx ? `Fin ${monthLabel(month).split(' ')[0]}, juste avant la paie` : `Fin ${monthLabel(month).split(' ')[0]}`)}</h2>
        <b className={'hero-num ' + (heroBad.length ? 'muted' : heroTotal >= 0 ? 'pos' : 'neg')}>{fmt(heroTotal)}{heroBad.length ? ' ?' : ''}</b>
        {heroBad.length > 0 && <p className="neg small">⚠ À vérifier : le solde calculé de {heroBad.map(h => h.a.name).join(', ')} dépasse ton découvert autorisé à cette date. Soit il manque des opérations dans le fichier, soit le solde d'aujourd'hui saisi (⚙ → Comptes) n'est pas le bon. Un « solde connu à une date » le recale.</p>}
        {heroDeferred && <p className="muted small">Achats carte perso à débit différé déjà faits, prélevés le mois suivant, déduits : {fmt(heroAccs.reduce((x, h) => x + h.dp, 0))}</p>}
        <p className="muted hero-sub">{isCurMonth ? (pendingNow > 0.5 ? 'Disponible réel, empreintes carte en attente déduites' : 'Solde réel de tes comptes') : (payTx ? `Le ${dayBefore(payTx.date).slice(8)}/${dayBefore(payTx.date).slice(5, 7)}, veille de la paie. Paie du ${payTx.date.slice(8)}/${payTx.date.slice(5, 7)} : +${fmt(payTx.amount)}` : 'Solde réel de tes comptes')}</p>
        {multi && heroAccs.map(h => (
          <div key={h.a.id} className="ex-row acc-row" onClick={() => onCat({ kind: 'acc', id: h.a.id })}><span>{h.a.name} :</span><b className={h.bad ? 'muted' : h.v >= 0 ? '' : 'neg'}>{fmt(h.v)}{h.bad ? ' ?' : ''}</b></div>
        ))}
        {staleAccs.length > 0 && <p className="neg small">⚠ Paiements carte en attente de {staleAccs.map(a => a.name).join(', ')} saisis avant ton dernier import : mets-les à jour (Importer → étape 2).</p>}
        {isCurMonth && env.count > 0 && env.owed > 0.5 && <p className="muted small">En plus : ton employeur te doit <b className="pos">{fmt(env.owed)}</b> de frais pro avancés (pas compté ici).</p>}
        {bank && (Math.abs(bankGap) < 0.01 ? <p className="pos small">✓ Conforme aux soldes de ta banque</p> : <p className="neg small">⚠ Écart de {fmt(bankGap)} avec ta banque : voir « Vérifier les chiffres » plus bas</p>)}
      </section>

      <section className="card">
        <h2>Mon budget de {monthLabel(month).split(' ')[0]}</h2>
        <div className="kpis">
          <button className="kpi in click" onClick={() => onCat({ kind: 'in' })}><small>Argent du mois ›</small><b>{fmt(inc)}</b>{Math.abs(shiftedIn) >= 0.01 && <em>dont paie de fin {prevLabel} : {fmt(shiftedIn)}</em>}</button>
          <button className="kpi out click" onClick={() => onCat({ kind: 'out' })}><small>Dépenses ›</small><b>{fmt(-out)}</b></button>
        </div>
        <button className={'kpi wide click ' + (result >= 0 ? 'in' : 'out')} onClick={() => onCat({ kind: 'all' })}>
          <small>{isCurMonth ? 'Budget du mois ›' : 'Résultat du mois ›'}</small><b>{fmt(result)}</b>
          {cardEst && <em>débit carte {/^[aeiouéèêh]/i.test(monthLabel(month)) ? "d'" : 'de '}{monthLabel(month).split(' ')[0]} {cardEst.source === 'encours' ? 'compris (encours saisi)' : 'estimé compris'} ({fmt(cardEst.value)})</em>}
        </button>
        {rec && (
          <details className="kpi wide recon">
            <summary>
              <small>{isCurMonth ? "Il te reste vraiment jusqu'à la paie" : 'Il te restait vraiment, veille de la paie'}</small>
              <b className={heroTotal >= 0 ? 'pos' : 'neg'}>{fmt(heroTotal)}</b>
              <em>{rec.result >= 0 ? '+' : ''}{fmt(rec.result)} du mois · {fmt(rec.start)} repris de fin {prevLabel}{Math.abs(rec.shifts) >= 0.01 ? ` · décalages ${rec.shifts >= 0 ? '+' : ''}${fmt(rec.shifts)}` : ''} · touche pour le détail</em>
            </summary>
            <div className="ex-row"><span>Fin {prevLabel}, veille de la paie</span><b className={rec.start >= 0 ? '' : 'neg'}>{fmt(rec.start)}</b></div>
            <div className="ex-row"><span>+ résultat du mois</span><b className={rec.result >= 0 ? 'pos' : 'neg'}>{rec.result >= 0 ? '+' : ''}{fmt(rec.result)}</b></div>
            {rec.items.map(x => <div key={x.key} className="ex-row sub"><span>{recLabels[x.key]}</span><span className={x.v >= 0 ? 'pos' : 'neg'}>{x.v >= 0 ? '+' : ''}{fmt(x.v)}</span></div>)}
            {Math.abs(rec.gap) >= 0.01 && <div className="ex-row sub"><span>Arrondis</span><span>{fmt(rec.gap)}</span></div>}
            <div className="ex-row total"><span>= {isCurMonth ? "Aujourd'hui" : `Le ${rec.Dm.slice(8)}/${rec.Dm.slice(5, 7)}`}</span><b className={rec.end >= 0 ? 'pos' : 'neg'}>{fmt(rec.end)}</b></div>
            <p className="muted small">Le résultat du mois ne parle que de ce mois-ci. Le solde réel part de ce qui restait (ou manquait) le mois d'avant, et certaines opérations sont comptées dans un mois mais passent sur le compte dans l'autre.</p>
          </details>
        )}
        {monthBad.length > 0 && <p className="neg small">⚠ Il manque des opérations de {monthBad.map(h => h.a.name).join(', ')} avant le {frDate(monthBad[0].rf)} dans tes fichiers (le solde recalculé dépasse ton découvert autorisé) : les chiffres de ce mois sont incomplets.</p>}
        <p className="muted small">La paie de fin de mois compte pour le mois suivant. Les virements entre tes comptes et les frais pro ne sont pas dans le budget.</p>
      </section>

      {env.count > 0 && (
        <details className="card envelope">
          <summary>
            <h2>Enveloppe Frais pro</h2>
            {env.owed > 0.5 ? <p>Ton employeur te doit <b className="pos">{fmt(env.owed)}</b></p>
              : env.owed < -0.5 ? <p>Remboursé <b>{fmt(-env.owed)}</b> de plus que tes avances notées</p>
                : <p className="pos">✓ Tout est remboursé</p>}
            <p className="muted small">Avancé {fmt(env.advanced)} · remboursé {fmt(env.repaid)}{env.base ? ` · dû au départ ${fmt(env.base)}` : ''}{env.from ? ` · depuis le ${frDate(env.from)}` : ''} · touche pour le détail</p>
          </summary>
          {env.owed < -0.5 && <p className="muted small">Il manque sans doute des avances : souvent la part pro d'un <b>débit carte mensuel</b>. Ouvre ce débit → « ✂ Séparer une partie » : l'appli te propose le montant.</p>}
          {env.txs.slice(0, 12).map(t => <TxRow key={t.id} t={t} color={color(t.category)} onOpen={onOpen} accName={multi ? state.accounts.find(a => a.id === accOf(t))?.name : null} />)}
          {env.txs.length > 12 && <p className="muted small">… et {env.txs.length - 12} autres (onglet Opérations, catégorie Frais pro).</p>}
        </details>
      )}

      {diversCount > 0 && (
        <section className="card">
          <h2>{diversCount} opération{diversCount > 1 ? 's' : ''} en « Divers »</h2>
          <p className="muted">Classe-les par commerçant en un geste : l'appli crée une règle et s'en souviendra aux prochains imports.</p>
          <button className="primary" onClick={() => onCat({ kind: 'divers' })}>Trier le « Divers »</button>
        </section>
      )}
      {untriaged > 0 && (
        <section className="card">
          <h2>{untriaged} virement{untriaged > 1 ? 's' : ''} à trier</h2>
          <p className="muted">Un virement depuis ou vers un autre de tes comptes n'est ni un revenu ni une dépense. Trie-les une fois : l'appli s'en souviendra.</p>
          <button className="primary" onClick={() => onCat({ kind: 'transfers' })}>Trier mes virements</button>
        </section>
      )}


      <section className="card">
        <h2>Sorties par catégorie <small className="muted">· touche pour le détail</small></h2>
        {!catRows.length && <p className="muted">Aucune sortie ce mois-ci.</p>}
        {catRows.map(([c, v]) => (
          <div key={c} className="bar-row click" role="button" tabIndex={0} onClick={() => onCat(c)}>
            <span className="dot" style={{ background: color(c) }} />
            <span className="bar-lab">{c}</span>
            <div className="bar"><i style={{ width: (v / catRows[0][1]) * 100 + '%', background: color(c) }} /></div>
            <span className="bar-val">{fmt(-v)}</span>
          </div>
        ))}
      </section>

      {budgets.length > 0 && (
        <section className="card">
          <h2>Budgets mensuels</h2>
          {budgets.map(c => {
            const spent = byCat[c.name] || 0, pct = spent / c.budget;
            return (
              <div key={c.name} className="budget">
                <div className="budget-top"><span>{c.name}</span><span className={pct > 1 ? 'neg' : ''}>{fmt(-spent).replace('−', '')} / {fmt(c.budget)}</span></div>
                <div className="bar"><i style={{ width: Math.min(100, pct * 100) + '%', background: pct > 1 ? 'var(--neg)' : pct > 0.8 ? '#f59e0b' : 'var(--pos)' }} /></div>
              </div>
            );
          })}
        </section>
      )}

      <section className="card">
        <h2>Solde juste avant la paie</h2>
        <div className="hist solde-hist">
          {soldes.map(x => (
            <div key={x.m} className="hist-col" title={x.v == null ? '' : `${monthLabel(x.m)} : ${fmt(x.v)}`}>
              <small className={'sv ' + ((x.v || 0) >= 0 ? 'pos' : 'neg')}>{x.v == null ? '' : Math.round(x.v)}</small>
              <div className="sbar"><i className={(x.v || 0) >= 0 ? 'up' : 'down'} style={{ height: (Math.abs(x.v || 0) / soldeMax) * 50 + '%' }} /></div>
              <small>{new Date(x.m + '-01').toLocaleDateString('fr-FR', { month: 'short' })}</small>
            </div>
          ))}
        </div>
        <p className="legend muted">Tous comptes, la veille de la paie (aujourd'hui pour le mois en cours), achats carte en attente déduits.</p>
      </section>

      <section className="card">
        <h2>Entrées et sorties de chaque mois</h2>
        <p className="muted small">Ce qui arrive et ce qui part dans le mois (paie de fin de mois comptée le mois suivant). Le découvert de départ n'y est pas : une barre verte plus haute ne veut pas dire que tu es en positif. Ton vrai solde, c'est le graphique au-dessus.</p>
        <div className="hist">
          {hist.map(h => (
            <div key={h.m} className="hist-col" title={`${monthLabel(h.m)} — entrées ${fmt(h.inc)}, sorties ${fmt(-h.out)}`}>
              <div className="hist-bars">
                <i className="in" style={{ height: (h.inc / histMax) * 100 + '%' }} />
                <i className="out" style={{ height: (h.out / histMax) * 100 + '%' }} />
              </div>
              <small>{new Date(h.m + '-01').toLocaleDateString('fr-FR', { month: 'short' })}</small>
            </div>
          ))}
        </div>
        <p className="legend"><span className="sw in" /> Entrées <span className="sw out" /> Sorties</p>
      </section>

      {biggest.length > 0 && (
        <section className="card">
          <h2>Plus grosses dépenses</h2>
          {biggest.map(t => <TxRow key={t.id} t={t} color={color(t.category)} onOpen={onOpen} shiftTo={isShifted(t, state) ? budgetMonth(t, state) : null} out={budgetMonth(t, state) !== month} />)}
        </section>
      )}

      <details className="card verify">
        <summary>Vérifier les chiffres (détail des soldes)</summary>
      {pendingCard < 0 && (
        <section className="card pending">
          <h2>⏳ Débit carte {/^[aeiouéèêh]/i.test(monthLabel(month)) ? "d'" : 'de '}{monthLabel(month).split(' ')[0]} pas encore prélevé</h2>
          <p className="muted">Tes achats carte à débit différé de ce mois seront prélevés vers le début de {monthLabel(shiftMonth(month, 1)).split(' ')[0]} : ils ne sont pas encore dans tes fichiers. {cardEst?.source === 'encours' ? <>D'après l'encours carte que tu as saisi : <b className="neg">{fmt(pendingCard)}</b>.</> : <>D'après tes 3 derniers débits, compte environ <b className="neg">{fmt(pendingCard)}</b>.</>}</p>
          <div className="ex-row total"><span>Différence du mois estimée</span><b className={inc - out + pendingCard >= 0 ? 'pos' : 'neg'}>{inc - out + pendingCard >= 0 ? '+' : ''}{fmt(inc - out + pendingCard)}</b></div>
          <p className="muted">Le chiffre exact apparaîtra quand tu importeras le relevé avec ce débit.</p>
        </section>
      )}

      <section className="card report">
        <h2>Solde du compte en {monthLabel(month).split(' ')[0]}</h2>
        <div className="ex-row"><span>Solde au 1er {monthLabel(month).split(' ')[0]} <small className="muted">(report de fin {prevLabel})</small></span><b className={startOfMonth >= 0 ? '' : 'neg'}>{fmt(startOfMonth)}</b></div>
        <div className="ex-row"><span>+ argent reçu{multi ? ' (hors virements entre tes comptes)' : ''}</span><b className="pos">+{fmt(realIn - intIn)}</b></div>
        {inRows.map(([c, v]) => <div key={c} className="ex-row sub"><span>dont {c}</span><span className="pos">+{fmt(v)}</span></div>)}
        <div className="ex-row"><span>− argent dépensé{multi ? ' (hors virements entre tes comptes)' : ''}</span><b className="neg">{fmt(-(realOut - intOut))}</b></div>
        {multi && (intIn > 0.005 || intOut > 0.005) && <div className="ex-row sub"><span>virements entre tes comptes : {fmt(intIn)} arrivés, {fmt(intOut)} partis</span><span className={intIn - intOut >= 0 ? 'pos' : 'neg'}>{intIn - intOut >= 0 ? '+' : ''}{fmt(intIn - intOut)}</span></div>}
        <div className="ex-row total"><span>= Solde au {new Date(+month.slice(0, 4), +month.slice(5, 7), 0).getDate()} {monthLabel(month).split(' ')[0]}{payTx ? <small className="muted"> (paie du {payTx.date.slice(8)}/{payTx.date.slice(5, 7)} comprise)</small> : null}</span><b className={endOfMonth >= 0 ? '' : 'neg'}>{fmt(endOfMonth)}</b></div>
        {isCurMonth && pendingNow > 0.5 && <div className="ex-row"><span>− empreintes carte en attente (pas encore dans le fichier)</span><b className="neg">{fmt(-pendingNow)}</b></div>}
        {isCurMonth && pendingNow > 0.5 && <div className="ex-row total"><span>= <b>Disponible</b> aujourd'hui</span><b className={balance - pendingNow >= 0 ? 'pos' : 'neg'}>{fmt(balance - pendingNow)}</b></div>}
        {!isCurMonth && pendingEnd < -0.5 && <div className="ex-row"><span>− achats carte déjà faits, débités plus tard</span><b className="neg">{fmt(pendingEnd)}</b></div>}
        {!isCurMonth && pendingEnd < -0.5 && <div className="ex-row total"><span>= Ce que tu avais <b>vraiment</b> au {new Date(+month.slice(0, 4), +month.slice(5, 7), 0).getDate()}</span><b className={endOfMonth + pendingEnd >= 0 ? 'pos' : 'neg'}>{fmt(endOfMonth + pendingEnd)}</b></div>}
        {beforePay != null && <div className="ex-row before-pay"><span>Solde <b>juste avant la paie</b> ({dayBefore(payTx.date).slice(8)}/{dayBefore(payTx.date).slice(5, 7)})</span><b className={beforePay >= 0 ? 'pos' : 'neg'}>{fmt(beforePay)}</b></div>}
        {pendingEnd < -0.5 && <p className="muted">Le solde de la banque ne contient pas encore les paiements carte en attente (empreintes Boursorama, débit différé Caisse d'Épargne du mois) : l'argent est déjà dépensé.</p>}
        <p className="muted">Vraies dates, tout compris : c'est ce que montre ta banque. Les cartes Entrées / Sorties du haut, elles, sont la vue <b>budget</b> (paie de fin de mois comptée le mois suivant, virements entre tes comptes exclus).</p>
      </section>

      {accs.length > 1 && (
        <section className="card">
          <h2>Mes comptes fin {monthLabel(month).split(' ')[0]}</h2>
          {checks.map(c => (
            <div key={c.a.id} className="ex-row acc-row" onClick={() => onCat({ kind: 'acc', id: c.a.id })}>
              <span>{c.a.name}{c.bank ? (Math.abs(c.gap) < 0.01 ? <em className="pos"> ✓</em> : <em className="neg"> écart {fmt(c.gap)}</em>) : (!c.a.bankBalance && !state.transactions.some(t => accOf(t) === c.a.id && t.balance != null) ? <em className="neg"> solde à renseigner (⚙ → Comptes)</em> : null)}</span>
              <b className={c.end >= 0 ? '' : 'neg'}><small className="muted">{fmt(c.start)} → </small>{fmt(c.end)}</b>
            </div>
          ))}
          <div className="ex-row total"><span>Total</span><b>{fmt(checks.reduce((x, c) => x + c.end, 0))}</b></div>
        </section>
      )}

      {(hasShift || Math.abs(internal) >= 0.01 || (bank && Math.abs(bankGap) >= 0.01)) && (
        <section className="card explain">
          <h2>D'où vient la différence ?</h2>
          <div className="ex-row"><span>Variation réelle du compte en {monthLabel(month).split(' ')[0]}</span><b className={realDiff >= 0 ? 'pos' : 'neg'}>{realDiff >= 0 ? '+' : ''}{fmt(realDiff)}</b></div>
          {Math.abs(shiftedOut) >= 0.01 && <div className="ex-row"><span>− paie reçue ce mois mais comptée le mois suivant</span><b>{fmt(-shiftedOut)}</b></div>}
          {Math.abs(shiftedIn) >= 0.01 && <div className="ex-row"><span>+ paie du mois précédent comptée ce mois-ci</span><b>{shiftedIn >= 0 ? '+' : ''}{fmt(shiftedIn)}</b></div>}
          {Math.abs(defOut) >= 0.01 && <div className="ex-row"><span>+ débit carte différé prélevé ce mois-ci mais qui correspond aux achats du mois précédent</span><b>+{fmt(-defOut)}</b></div>}
          {Math.abs(defIn) >= 0.01 && <div className="ex-row"><span>− achats carte de ce mois, prélevés le mois suivant (débit différé)</span><b>{fmt(defIn)}</b></div>}
          {Math.abs(internal) >= 0.01 && <div className="ex-row"><span>{internal < 0 ? '+ virements vers tes autres comptes (hors budget)' : '− virements depuis tes autres comptes (hors budget)'}</span><b>{internal < 0 ? '+' : ''}{fmt(-internal)}</b></div>}
          <div className="ex-row total"><span>= Différence du mois (budget)</span><b className={inc - out >= 0 ? 'pos' : 'neg'}>{inc - out >= 0 ? '+' : ''}{fmt(inc - out)}</b></div>
          {bank && Math.abs(bankGap) >= 0.01 && <p className="neg">⚠ Le solde calculé ne colle pas avec celui de ta banque ({fmt(bankGap)} d'écart){bank.fromExport ? ` au ${bank.date.slice(8)}/${bank.date.slice(5, 7)} (solde indiqué dans ton dernier export)` : ''} : il manque sans doute des opérations (une période non importée) ou il y en a en double. Vérifie dans Opérations, ou annule un import dans ⚙ Réglages → Imports.</p>}
          {untriaged > 0 && <button className="primary" onClick={() => onCat({ kind: 'transfers' })}>Trier mes virements ({untriaged})</button>}
          {Math.abs(shiftedIn) < 0.01 && Math.abs(shiftedOut) < 0.01 && null}
        </section>
      )}

      </details>
    </>
  );
}

/* ---------------- Tri des virements ---------------- */
const isTransfer = t => /^\s*(vir(ement)?\b|virt\b|prlv\s+vir)/i.test(t.label);
// « VIR INST MR DUPONT /MOTIF loyer » → « MR DUPONT »
export function transferParty(label) {
  let s = String(label).toUpperCase()
    .replace(/^\s*(VIREMENT|VIRT|VIR)\b\s*/, '')
    .replace(/^(SEPA|INST(ANTANE)?|PERMANENT|PERM|EUROPEEN|EUROPÉEN|RECU|REÇU|EMIS|ÉMIS|FAVEUR|EN FAVEUR DE|\/|DE|VERS|POUR|A|À|PAR|:|-)\s+/g, m => '')
    ;
  for (let k = 0; k < 4; k++) s = s.replace(/^(SEPA|INST(ANTANE)?|PERMANENT|PERM|RECU|REÇU|EMIS|ÉMIS|DE|VERS|POUR|EN FAVEUR DE|\/DE|\/)\s*/, '');
  s = s.replace(/\/(MOTIF|REF|LIB|DATE|IBAN|BIC|EMETTEUR|BEN).*$/, '').replace(/\b(REF|MOTIF)\b.*$/, '').replace(/\d[\d/.-]*/g, ' ').replace(/[^A-ZÀ-Ü' ]+/g, ' ').replace(/\s+/g, ' ').trim();
  return s.split(' ').slice(0, 4).join(' ') || String(label).slice(0, 24);
}

// « CARTE 01/10/26 BOUTIQUE CB*1234 » → « BOUTIQUE »
export function merchantKey(label) {
  if (isTransfer({ label })) return transferParty(label);
  const s = String(label).toUpperCase()
    .replace(/^\s*(CARTE|CB|PRLV( SEPA)?|PRELEVEMENT|PAIEMENT( PAR CARTE)?|RETRAIT( DAB)?|ACHAT)\b\s*/, '')
    .replace(/\b\d{2}\/\d{2}(\/\d{2,4})?\b/g, ' ')
    .replace(/CB\*?\d+|X{2,}\d*|\*/g, ' ')
    .replace(/\d[\d/.-]*/g, ' ').replace(/[^A-ZÀ-Ü'& ]+/g, ' ').replace(/\s+/g, ' ').trim();
  return s.split(' ').slice(0, 3).join(' ') || String(label).slice(0, 24);
}

function TransfersSheet({ state, setState, onClose, notify, mode = 'transfers' }) {
  const divers = mode === 'divers';
  const [showDone, setShowDone] = useState(false);
  const txs = state.transactions.filter(t => inScope(t, state) && (divers ? t.category === 'Divers' && !t.transferId : isTransfer(t)));
  const groups = {};
  for (const t of txs) {
    const k = divers ? merchantKey(t.label) : transferParty(t.label);
    const g = (groups[k] ||= { key: k, tx: [], inc: 0, out: 0, cats: {} });
    g.tx.push(t); if (t.amount > 0) g.inc += t.amount; else g.out -= t.amount;
    g.cats[t.category] = (g.cats[t.category] || 0) + 1;
  }
  const list = Object.values(groups)
    .map(g => ({ ...g, done: !divers && g.tx.every(t => t.manualCat || t.transferId) }))
    .filter(g => showDone || !g.done)
    .sort((a, b) => b.inc + b.out - (a.inc + a.out));
  const sortAs = (g, cat) => {
    const ids = new Set(g.tx.map(t => t.id));
    const kw = g.key.toLowerCase();
    setState(s => {
      const n = {
        ...s,
        transactions: s.transactions.map(t => (ids.has(t.id) ? { ...t, category: cat, manualCat: true } : t)),
        // règle pour les prochains imports (si le nom est assez précis)
        rules: kw.length >= 4 && !s.rules.some(r => r.keyword === kw) ? [{ keyword: kw, category: cat }, ...s.rules] : s.rules,
      };
      // l'autre côté du virement (sur ton autre compte) passe aussi hors budget
      return cat === 'Virements internes' ? linkTransfers(n).state : n;
    });
    notify(`« ${g.key} » → ${cat} (${g.tx.length} opération${g.tx.length > 1 ? 's' : ''}, règle ajoutée)`);
  };
  const internalOk = state.categories.some(c => c.name === 'Virements internes');
  // catégories les plus utilisées, pour des boutons en un geste
  const usage = {};
  state.transactions.forEach(t => { if (t.category !== 'Divers') usage[t.category] = (usage[t.category] || 0) + 1; });
  const quick = state.categories.map(c => c.name).filter(n => n !== 'Divers' && n !== 'Virements internes').sort((a, b) => (usage[b] || 0) - (usage[a] || 0));
  return (
    <div className="modal" onClick={onClose}>
      <div className="sheet tall" onClick={e => e.stopPropagation()}>
        <div className="sheet-head"><h2>{divers ? 'Trier le « Divers »' : 'Trier mes virements'}</h2><button className="icon" onClick={onClose} aria-label="Fermer">✕</button></div>
        {divers
          ? <p className="muted">Opérations sans vraie catégorie, regroupées par commerçant ou personne, sur toute la période. Un choix classe tout le groupe et crée une règle pour les prochains imports.</p>
          : <p className="muted">Regroupés par émetteur / destinataire, sur toute la période importée. <b>Mes comptes</b> = virement entre tes propres comptes (livret, autre banque…) : il ne compte ni en entrée ni en sortie.</p>}
        {!divers && <label className="check"><input type="checkbox" checked={showDone} onChange={e => setShowDone(e.target.checked)} /> Afficher aussi ceux déjà triés</label>}
        {!list.length && <p className="muted center">{divers ? 'Plus rien dans « Divers » 👍' : 'Tous tes virements sont triés 👍'}</p>}
        {list.map(g => (
          <div key={g.key} className={'tr-group' + (g.done ? ' done' : '')}>
            <div className="tr-head">
              <b>{g.key}</b>
              <span className="muted">{g.tx.length} op. · {g.inc > 0 && <span className="pos">+{fmt(g.inc)}</span>}{g.inc > 0 && g.out > 0 && ' / '}{g.out > 0 && <span className="neg">{fmt(-g.out)}</span>}</span>
            </div>
            <small className="muted">Actuellement : {Object.entries(g.cats).map(([c, n]) => `${c} (${n})`).join(', ')}</small>
            <div className="tr-actions">
              {divers && (g.out > 0 ? quick.filter(c => c !== 'Revenus') : ['Revenus', ...quick.filter(c => c !== 'Revenus')]).slice(0, 4).map(c => <button key={c} onClick={() => sortAs(g, c)}>{c}</button>)}
              {!divers && internalOk && <button className="primary" onClick={() => sortAs(g, 'Virements internes')}>Mes comptes</button>}
              {!divers && g.inc > 0 && <button onClick={() => sortAs(g, 'Revenus')}>Revenu</button>}
              <select value="" onChange={e => e.target.value && sortAs(g, e.target.value)}>
                <option value="">Autre catégorie…</option>
                {state.categories.map(c => <option key={c.name} value={c.name}>{c.name}</option>)}
              </select>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/* ---------------- Détail d'une catégorie ---------------- */
// view = { kind: 'cat', name } | { kind: 'in' } | { kind: 'out' } | { kind: 'all' }, avec from = vue précédente
function CategorySheet({ view, setView, state, setState, month, setMonth, onOpen, onClose, notify }) {
  const [sort, setSort] = useState('amount');
  const isCat = view.kind === 'cat';
  const name = isCat ? view.name : view.kind === 'acc' ? (state.accounts.find(a => a.id === view.id)?.name || 'Compte') : { in: 'Entrées', out: 'Sorties', all: 'Toutes les opérations' }[view.kind];
  const cat = isCat ? state.categories.find(c => c.name === name) : null;
  const color = n => state.categories.find(c => c.name === n)?.color || '#94a3b8';
  const headColor = isCat ? color(name) : view.kind === 'in' ? 'var(--pos)' : view.kind === 'out' ? 'var(--neg)' : 'var(--accent)';
  const keep = t => (view.kind === 'acc' ? accOf(t) === view.id : inScope(t, state) && (isCat ? t.category === name : isCounted(t, state) && (view.kind === 'in' ? t.amount > 0 : view.kind === 'out' ? t.amount < 0 : true)));
  const tx = state.transactions.filter(t => keep(t) && budgetMonth(t, state) === month)
    .sort((a, b) => (sort === 'amount' ? Math.abs(b.amount) - Math.abs(a.amount) : b.date.localeCompare(a.date)));
  const out = tx.filter(t => t.amount < 0).reduce((a, t) => a - t.amount, 0);
  const inc = tx.filter(t => t.amount > 0).reduce((a, t) => a + t.amount, 0);
  const plan = (state.plans || []).filter(p => p.month === month && (isCat ? p.category === name && p.amount < 0 : view.kind === 'in' ? p.amount > 0 : view.kind === 'out' ? p.amount < 0 : false)).reduce((a, p) => a + Math.abs(p.amount), 0);
  const limit = plan || cat?.budget || 0;
  const shown = view.kind === 'in' ? inc : out; // total comparé au prévu
  // répartition par catégorie (vues Entrées / Sorties / Toutes)
  const byCat = {};
  if (!isCat) tx.forEach(t => { const k = t.category || 'Divers'; (byCat[k] ||= { n: 0, v: 0 }); byCat[k].n++; byCat[k].v += Math.abs(t.amount) * (view.kind === 'all' || view.kind === 'acc' ? Math.sign(t.amount) : 1); });
  const catRows = Object.entries(byCat).sort((a, b) => Math.abs(b[1].v) - Math.abs(a[1].v));
  const catMax = Math.max(1, ...catRows.map(([, g]) => Math.abs(g.v)));
  // regroupement par commerçant (libellé nettoyé) pour voir où part l'argent
  const clean = l => l.replace(/^(CARTE|CB|PRLV( SEPA)?|VIR( SEPA)?( INST)?)\s+/i, '').replace(/\d{2}\/\d{2}(\/\d{2,4})?/g, '').replace(/CB\*\d+/gi, '').replace(/^RECU\s*/i, '').replace(/^\/?DE\s+/i, '').replace(/\/MOTIF.*$/i, '').replace(/\/REF.*$/i, '').replace(/\s+/g, ' ').trim();
  const groups = {};
  tx.filter(t => (view.kind === 'in' ? t.amount > 0 : t.amount < 0)).forEach(t => { const k = clean(t.label) || t.label; (groups[k] ||= { n: 0, v: 0 }); groups[k].n++; groups[k].v += Math.abs(t.amount); });
  const top = Object.entries(groups).sort((a, b) => b[1].v - a[1].v).slice(0, 5);
  const move = (t, to) => {
    setState(s => ({ ...s, transactions: s.transactions.map(x => (x.id === t.id ? { ...x, category: to, manualCat: true } : x)) }));
    notify(`« ${t.label.slice(0, 30)} » → ${to}`);
  };
  const shift = k => { const [y, m] = month.split('-').map(Number); const d = new Date(y, m - 1 + k, 1); setMonth(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`); };

  return (
    <div className="modal" onClick={onClose}>
      <div className="sheet tall" onClick={e => e.stopPropagation()}>
        <div className="sheet-head">
          <h2>{view.from && <button className="icon back" onClick={() => setView(view.from)} aria-label="Retour">‹</button>}<span className="dot inl" style={{ background: headColor }} />{name}</h2>
          <button className="icon" onClick={onClose} aria-label="Fermer">✕</button>
        </div>
        <div className="month small">
          <button onClick={() => shift(-1)}>‹</button><span>{monthLabel(month)}</span><button onClick={() => shift(1)}>›</button>
        </div>
        <div className="sum">
          <span>{tx.length} opération{tx.length > 1 ? 's' : ''}</span>
          {inc > 0 && <span className="pos">+{fmt(inc)}</span>}
          {(out > 0 || inc === 0) && <span className="neg">{fmt(-out)}</span>}
        </div>
        {limit > 0 && view.kind !== 'all' && view.kind !== 'acc' && (
          <div className="budget">
            <div className="budget-top"><span className="muted">{plan ? 'Prévu' : 'Budget'}</span><span className={view.kind !== 'in' && shown > limit ? 'neg' : ''}>{fmt(shown)} / {fmt(limit)}</span></div>
            <div className="bar"><i style={{ width: Math.min(100, (shown / limit) * 100) + '%', background: view.kind !== 'in' && shown > limit ? 'var(--neg)' : headColor }} /></div>
          </div>
        )}
        {catRows.length > 0 && (
          <>
            <h3>Par catégorie <span className="muted">· touche pour le détail</span></h3>
            {catRows.map(([c, g]) => (
              <div key={c} className="bar-row click" role="button" tabIndex={0} onClick={() => setView({ kind: 'cat', name: c, from: view })}>
                <span className="dot" style={{ background: color(c) }} />
                <span className="bar-lab wide">{c} ({g.n})</span>
                <div className="bar"><i style={{ width: (Math.abs(g.v) / catMax) * 100 + '%', background: color(c) }} /></div>
                <span className={'bar-val ' + (g.v >= 0 && view.kind !== 'out' ? 'pos' : '')}>{view.kind === 'in' || ((view.kind === 'all' || view.kind === 'acc') && g.v > 0) ? '+' + fmt(Math.abs(g.v)) : fmt(-Math.abs(g.v))}</span>
              </div>
            ))}
          </>
        )}
        {top.length > 1 && view.kind !== 'all' && view.kind !== 'acc' && (
          <>
            <h3>{view.kind === 'in' ? "D'où vient l'argent" : "Où part l'argent"}</h3>
            {top.map(([k, g]) => (
              <div key={k} className="bar-row">
                <span className="dot" style={{ background: headColor }} />
                <span className="bar-lab wide">{k}{g.n > 1 ? ` (${g.n})` : ''}</span>
                <div className="bar"><i style={{ width: (g.v / top[0][1].v) * 100 + '%', background: headColor }} /></div>
                <span className="bar-val">{view.kind === 'in' ? '+' + fmt(g.v) : fmt(-g.v)}</span>
              </div>
            ))}
          </>
        )}
        <div className="row between">
          <h3>Opérations</h3>
          <div className="seg mini">
            <button className={sort === 'amount' ? 'on' : ''} onClick={() => setSort('amount')}>Montant</button>
            <button className={sort === 'date' ? 'on' : ''} onClick={() => setSort('date')}>Date</button>
          </div>
        </div>
        {!tx.length && <p className="muted center">Aucune opération ce mois-ci.</p>}
        {tx.map(t => (
          <div key={t.id} className="tx-line">
            <TxRow t={t} color={color(t.category)} onOpen={onOpen} shiftTo={isShifted(t, state) ? budgetMonth(t, state) : null} hors={!isCounted(t, state)} accName={state.accounts.length > 1 && (state.activeAccount || 'all') === 'all' ? state.accounts.find(a => a.id === accOf(t))?.name : null} />
            <select className="move" value={t.category} onChange={e => move(t, e.target.value)} aria-label="Changer de catégorie">
              {state.categories.map(c => <option key={c.name}>{c.name}</option>)}
            </select>
          </div>
        ))}
        <p className="muted">Change la catégorie avec le menu à droite : l'appli s'en sert pour apprendre (onglet IA).</p>
      </div>
    </div>
  );
}

function TxRow({ t, color, onOpen, shiftTo, out, hors, accName }) {
  return (
    <button className={'tx' + (out ? ' shifted-out' : '')} onClick={() => onOpen(t)}>
      <span className="dot" style={{ background: color }} />
      <span className="tx-main"><b>{t.label}</b><small>{frDate(t.date)} · {t.category}{accName ? ' · ' + accName : ''}{shiftTo ? <span className="shift-tag">{out ? '→ compté en ' : '↪ compté en '}{monthLabel(shiftTo)}</span> : null}{hors ? <span className="shift-tag muted">hors budget</span> : null}{t.note ? ' · ' + t.note : ''}</small></span>
      <span className={'tx-amt ' + (t.amount >= 0 ? 'pos' : 'neg')}>{t.amount >= 0 ? '+' : ''}{fmt(t.amount)}</span>
    </button>
  );
}

/* ---------------- Liste ---------------- */
function TxList({ state, month, onOpen }) {
  const [q, setQ] = useState('');
  const [type, setType] = useState('all');
  const [cat, setCat] = useState('');
  const [allMonths, setAllMonths] = useState(false);
  const color = n => state.categories.find(c => c.name === n)?.color || '#94a3b8';
  const nq = q.toLowerCase();

  const list = state.transactions
    .filter(t => inScope(t, state))
    .filter(t => allMonths || budgetMonth(t, state) === month || monthOf(t.date) === month)
    .filter(t => type === 'all' || (type === 'in' ? t.amount > 0 : t.amount < 0))
    .filter(t => !cat || t.category === cat)
    .filter(t => !nq || t.label.toLowerCase().includes(nq) || (t.note || '').toLowerCase().includes(nq))
    .sort((a, b) => b.date.localeCompare(a.date));
  const counts = t => (allMonths || budgetMonth(t, state) === month) && isCounted(t, state);
  const total = list.filter(counts).reduce((a, t) => a + t.amount, 0);

  const groups = [];
  list.forEach(t => { const g = groups[groups.length - 1]; if (g && g.date === t.date) g.items.push(t); else groups.push({ date: t.date, items: [t] }); });

  return (
    <>
      <div className="filters card">
        <input type="search" placeholder="Rechercher un libellé…" value={q} onChange={e => setQ(e.target.value)} />
        <div className="row">
          <div className="seg">
            {[['all', 'Tout'], ['in', 'Entrées'], ['out', 'Sorties']].map(([k, l]) => <button key={k} className={type === k ? 'on' : ''} onClick={() => setType(k)}>{l}</button>)}
          </div>
          <select value={cat} onChange={e => setCat(e.target.value)}>
            <option value="">Toutes catégories</option>
            {state.categories.map(c => <option key={c.name}>{c.name}</option>)}
          </select>
        </div>
        <label className="check"><input type="checkbox" checked={allMonths} onChange={e => setAllMonths(e.target.checked)} /> Tous les mois</label>
        <p className="muted">{list.length} opération{list.length > 1 ? 's' : ''} · total <b className={total >= 0 ? 'pos' : 'neg'}>{fmt(total)}</b></p>
      </div>
      {!list.length && <p className="muted center">Aucune opération.</p>}
      {groups.map(g => (
        <section key={g.date} className="card day">
          <h3>{new Date(g.date).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: allMonths ? 'numeric' : undefined })}</h3>
          {g.items.map(t => <TxRow key={t.id} t={t} color={color(t.category)} onOpen={onOpen} shiftTo={isShifted(t, state) ? budgetMonth(t, state) : null} out={!allMonths && budgetMonth(t, state) !== month} hors={!isCounted(t, state)} accName={state.accounts.length > 1 && (state.activeAccount || 'all') === 'all' ? state.accounts.find(a => a.id === accOf(t))?.name : null} />)}
        </section>
      ))}
    </>
  );
}

/* ---------------- Ajout / modification ---------------- */
function TxEditor({ tx, state, model, onSave, onDelete, onClose }) {
  const [kind, setKind] = useState(!tx.isNew && tx.amount > 0 ? 'in' : 'out');
  const [amount, setAmount] = useState(tx.isNew ? '' : Math.abs(tx.amount).toString().replace('.', ','));
  const [label, setLabel] = useState(tx.label);
  const [date, setDate] = useState(tx.date);
  const [category, setCategory] = useState(tx.category);
  const [note, setNote] = useState(tx.note || '');
  const [catTouched, setCatTouched] = useState(!tx.isNew);
  const [bm, setBm] = useState(tx.budgetMonth || ''); // '' = automatique
  const [accountId, setAccountId] = useState(tx.accountId || state.accounts[0].id);
  const [splitAmt, setSplitAmt] = useState('');
  const [noPending, setNoPending] = useState(!!tx.noPending);
  const proHint = !tx.isNew ? suggestProPart(state, tx) : null;
  const [splitCat, setSplitCat] = useState(state.categories.some(c => c.name === 'Frais pro') ? 'Frais pro' : state.categories[0].name);
  const shiftM = (m, k) => { const [y, mo] = m.split('-').map(Number); const d = new Date(y, mo - 1 + k, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
  const realM = (date || '').slice(0, 7);
  const autoM = date ? budgetMonth({ date, label, category, amount: (kind === 'in' ? 1 : -1) * (parseFloat(String(amount).replace(/\s/g, '').replace(',', '.')) || 0) }, state) : realM;

  useEffect(() => {
    if (!catTouched && label) setCategory(categorize(label, kind === 'in' ? 1 : -1, state.rules, state.categories, model));
  }, [label, kind]); // eslint-disable-line react-hooks/exhaustive-deps
  const guess = label.trim().length > 2 && model ? predict(model, label, kind === 'in' ? 1 : -1) : null;

  const n = parseFloat(String(amount).replace(/\s/g, '').replace(',', '.'));
  const valid = n > 0 && label.trim() && date;
  const submit = e => {
    e.preventDefault();
    if (!valid) return;
    const sp = parseSum(splitAmt) || 0;
    const keep = sp > 0 && sp < n ? n - sp : n;
    const base = { id: tx.id, date, label: label.trim(), amount: Math.round((kind === 'in' ? keep : -keep) * 100) / 100, category, note: note.trim(), manualCat: catTouched || tx.manualCat, importId: tx.importId, accountId, ...(tx.balance != null ? { balance: tx.balance, seq: tx.seq } : {}), ...(tx.transferId ? { transferId: tx.transferId } : {}), ...(bm ? { budgetMonth: bm } : {}), ...(noPending ? { noPending: true } : {}) };
    // une partie de l'opération mise à part (ex. frais pro dans un débit carte mensuel)
    const extra = sp > 0 && sp < n ? { ...base, id: uid(), amount: Math.round((kind === 'in' ? sp : -sp) * 100) / 100, category: splitCat, manualCat: true, label: `${label.trim()} (partie ${splitCat})`, note: '', splitOf: tx.id } : null;
    delete base.balance;
    if (extra) delete extra.balance;
    onSave(tx.balance != null ? { ...base, balance: tx.balance, seq: tx.seq } : base, extra);
  };

  return (
    <div className="modal" onClick={onClose}>
      <form className="sheet" onClick={e => e.stopPropagation()} onSubmit={submit}>
        <h2>{tx.isNew ? 'Nouvelle opération' : 'Modifier'}</h2>
        <div className="seg big">
          <button type="button" className={kind === 'in' ? 'on in' : ''} onClick={() => setKind('in')}>+ Entrée</button>
          <button type="button" className={kind === 'out' ? 'on out' : ''} onClick={() => setKind('out')}>− Sortie</button>
        </div>
        <label>Montant (€)<input inputMode="decimal" autoFocus={tx.isNew} value={amount} onChange={e => setAmount(e.target.value)} placeholder="0,00" /></label>
        <label>Libellé<input value={label} onChange={e => setLabel(e.target.value)} placeholder="ex. Courses Lidl" /></label>
        <div className="row">
          <label>Date<input type="date" value={date} onChange={e => setDate(e.target.value)} /></label>
          <label>Catégorie
            <select value={category} onChange={e => { setCategory(e.target.value); setCatTouched(true); }}>
              {state.categories.map(c => <option key={c.name}>{c.name}</option>)}
            </select>
          </label>
        </div>
        {guess && guess.category !== category && guess.confidence >= 0.4 && (
          <button type="button" className="hint" onClick={() => { setCategory(guess.category); setCatTouched(true); }}>✦ Suggestion : {guess.category} ({Math.round(guess.confidence * 100)} %)</button>
        )}
        {state.accounts.length > 1 && (
          <label>Compte bancaire
            <select value={accountId} onChange={e => setAccountId(e.target.value)}>{state.accounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}</select>
          </label>
        )}
        {date && (
          <label>Compte pour le mois
            <select value={bm} onChange={e => setBm(e.target.value)}>
              <option value="">Automatique ({monthLabel(autoM)}{autoM !== realM ? (autoM < realM ? ', débit carte différé' : ', paie décalée') : ''})</option>
              {[-1, 0, 1].map(k => shiftM(realM, k)).map(m => <option key={m} value={m}>{monthLabel(m)}{m === realM ? ' (mois réel)' : ''}</option>)}
            </select>
          </label>
        )}
        <label>Note (facultatif)<input value={note} onChange={e => setNote(e.target.value)} /></label>
        {!tx.isNew && isDeferredCard(tx, state) && (
          <label className="check"><input type="checkbox" checked={!noPending} onChange={e => setNoPending(!e.target.checked)} /> Déduire ces achats du solde du mois précédent, avant le prélèvement (comme le fait ta banque). Décoche si ta banque ne les déduisait pas encore.</label>
        )}
        {!tx.isNew && (
          <details className="split">
            <summary>✂ Séparer une partie de cette opération</summary>
            <p className="muted small">Ex. un débit carte mensuel qui contient des frais pro : la partie séparée devient une opération à part, dans sa catégorie. Le total et le solde ne changent pas.</p>
            <div className="row">
              <label>Montant à séparer (€)<input inputMode="text" value={splitAmt} onChange={e => setSplitAmt(e.target.value)} placeholder="ex. 12,50 + 34" /></label>
              <label>Catégorie<select value={splitCat} onChange={e => setSplitCat(e.target.value)}>{state.categories.map(c => <option key={c.name}>{c.name}</option>)}</select></label>
            </div>
            {/\+/.test(splitAmt) && isFinite(parseSum(splitAmt)) && <p className="muted small">Total des tickets : <b>{fmt(parseSum(splitAmt))}</b></p>}
            {parseSum(splitAmt) >= n && n > 0 && <p className="neg small">Le montant à séparer doit être plus petit que l'opération ({fmt(n)}).</p>}
            {proHint && (proHint.value > 0
              ? <p className="small">✦ Ton employeur t'a remboursé <b>{fmt(proHint.repaid)}</b> autour de ces achats, et ton enveloppe Frais pro montre <b>{fmt(-proHint.envOwed)}</b> remboursés de plus que tes avances notées : il manque sans doute <b>{fmt(proHint.value)}</b> de frais pro dans ce débit. <button type="button" className="link" onClick={() => { setSplitAmt(String(proHint.value).replace('.', ',')); setSplitCat('Frais pro'); }}>Utiliser</button></p>
              : <p className="muted small">Remboursements de ton employeur autour de ces achats : {fmt(proHint.repaid)}, déjà couverts par tes avances notées.</p>)}
            {proHint && proHint.already > 0.005 && <p className="muted small">Déjà séparé de ce débit : {fmt(proHint.already)}.</p>}
          </details>
        )}
        <div className="actions">
          {!tx.isNew && <button type="button" className="danger" onClick={() => confirm('Supprimer cette opération ?') && onDelete(tx.id)}>Supprimer</button>}
          <button type="button" onClick={onClose}>Annuler</button>
          <button type="submit" className="primary" disabled={!valid}>Enregistrer</button>
        </div>
      </form>
    </div>
  );
}

/* ---------------- Réglages ---------------- */
function Settings({ state, setState, notify }) {
  const [newCat, setNewCat] = useState('');
  const [kw, setKw] = useState('');
  const [kwCat, setKwCat] = useState(state.categories[0]?.name || 'Divers');
  const [showRules, setShowRules] = useState(false);
  const [sec, setSec] = useState('acc');
  const upd = patch => setState(s => ({ ...s, ...patch }));

  const updCat = (name, patch) => setState(s => {
    const categories = s.categories.map(c => (c.name === name ? { ...c, ...patch } : c));
    if (patch.name && patch.name !== name) {
      return { ...s, categories, transactions: s.transactions.map(t => (t.category === name ? { ...t, category: patch.name } : t)), rules: s.rules.map(r => (r.category === name ? { ...r, category: patch.name } : r)) };
    }
    return { ...s, categories };
  });
  const delCat = name => {
    if (name === 'Divers') return notify('« Divers » ne peut pas être supprimée.');
    if (!confirm(`Supprimer « ${name} » ? Ses opérations passeront en Divers.`)) return;
    setState(s => ({ ...s, categories: s.categories.filter(c => c.name !== name), transactions: s.transactions.map(t => (t.category === name ? { ...t, category: 'Divers' } : t)), rules: s.rules.filter(r => r.category !== name) }));
  };
  const addCat = () => {
    const n = newCat.trim();
    if (!n || state.categories.some(c => c.name.toLowerCase() === n.toLowerCase())) return;
    upd({ categories: [...state.categories, { name: n, color: '#' + Math.floor(Math.random() * 0xffffff).toString(16).padStart(6, '0'), budget: 0 }] });
    setNewCat('');
  };
  const reapply = () => {
    let changed = 0;
    const transactions = state.transactions.map(t => { if (t.manualCat || t.transferId) return t; const c = categorize(t.label, t.amount, state.rules, state.categories); if (c !== t.category) changed++; return { ...t, category: c }; });
    // puis frais pro / paie et virements entre tes comptes, comme après un import
    setState(s => { let n = { ...s, transactions }; if (n.pro?.payer || n.pro?.keywords) n = applyPro(n).state; return linkTransfers(n).state; });
    notify(`Règles réappliquées (${changed} modifiée${changed > 1 ? 's' : ''})`);
  };
  const restore = async e => {
    const f = e.target.files?.[0]; e.target.value = '';
    if (!f) return;
    try {
      const data = JSON.parse(decodeBuffer(await f.arrayBuffer()));
      if (!Array.isArray(data.transactions)) throw new Error();
      if (!confirm(`Restaurer cette sauvegarde (${data.transactions.length} opérations) ? Les données actuelles seront remplacées.`)) return;
      setState({ ...initialState(), ...data });
      notify('Sauvegarde restaurée');
    } catch { notify('Fichier de sauvegarde invalide.'); }
  };
  const stamp = new Date().toISOString().slice(0, 10);
  const share = async (name, content, mime) => { try { await saveFile(name, content, mime); } catch (err) { notify('Export impossible : ' + (err?.message || err)); } };

  return (
    <>
      <div className="seg settings-nav">
        {[['acc', 'Comptes'], ['cat', 'Catégories'], ['pay', 'Paie & frais'], ['adv', 'Avancé']].map(([k, l]) => <button key={k} className={sec === k ? 'on' : ''} onClick={() => setSec(k)}>{l}</button>)}
      </div>
      {sec === 'adv' && (
      <section className="card">
        <h2>Général</h2>

        <label>Thème
          <div className="seg">
            {[['auto', 'Auto'], ['light', 'Clair'], ['dark', 'Sombre']].map(([k, l]) => <button key={k} className={state.theme === k ? 'on' : ''} onClick={() => upd({ theme: k })}>{l}</button>)}
          </div>
        </label>
      </section>
      )}

      {sec === 'pay' && (
      <section className="card">
        <h2>Frais pro (avances et remboursements)</h2>
        <p className="muted">Les frais que tu avances et qui te sont remboursés ne sont ni de vraies dépenses ni de vrais revenus : ils vont dans « Frais pro », <b>hors budget</b>. Le solde du compte, lui, ne change pas.</p>
        <label className="row"><span>Mot qui identifie ton employeur dans les virements</span><input key={'pp' + (state.pro?.payer || '')} defaultValue={state.pro?.payer || ''} placeholder="ex. nom de la société" onChange={e => upd({ pro: { ...DEFAULT_PRO, ...state.pro, payer: e.target.value } })} /></label>
        <label className="row"><span>Au-dessus de ce montant, c'est la paie (ou une prime), pas un remboursement</span><input className="num" inputMode="decimal" defaultValue={String((state.pro || DEFAULT_PRO).salaryMin)} onChange={e => upd({ pro: { ...DEFAULT_PRO, ...state.pro, salaryMin: parseFloat(e.target.value.replace(',', '.')) || 1500 } })} /></label>
        <label className="row col"><span>Dépenses toujours pro (mots du libellé, séparés par des virgules)</span><textarea rows="2" defaultValue={(state.pro || DEFAULT_PRO).keywords} onChange={e => upd({ pro: { ...DEFAULT_PRO, ...state.pro, keywords: e.target.value } })} /></label>
        <button className="primary" onClick={() => { const r = applyPro(state); setState(r.state); notify(`${r.count} opération${r.count > 1 ? 's' : ''} classée${r.count > 1 ? 's' : ''} en frais pro`); }}>Classer en frais pro</button>
        <p className="muted">Une dépense pro isolée (un resto, un train…) : ouvre l'opération et choisis la catégorie « Frais pro ». Ton choix manuel est toujours respecté.</p>
        <h3>Enveloppe Frais pro</h3>
        <p className="muted small">Le Bilan affiche ce que ton employeur te doit : avances (sorties Frais pro, quel que soit le compte) moins remboursements. Si ton historique commence avec des frais déjà en cours, donne la date de départ et ce qui t'était dû ce jour-là.</p>
        <div className="row">
          <label>Suivi à partir du<input type="date" defaultValue={state.pro?.envFrom || ''} onChange={e => upd({ pro: { ...DEFAULT_PRO, ...state.pro, envFrom: e.target.value } })} /></label>
          <label>Déjà dû à cette date (€)<input inputMode="decimal" defaultValue={state.pro?.envStart ? String(state.pro.envStart).replace('.', ',') : ''} placeholder="0" onBlur={e => upd({ pro: { ...DEFAULT_PRO, ...state.pro, envStart: parseFloat(e.target.value.replace(/\s/g, '').replace(',', '.')) || 0 } })} /></label>
        </div>
      </section>
      )}

      {sec === 'acc' && (
      <section className="card">
        <h2>Comptes bancaires</h2>
        <p className="muted">Le chiffre à droite est le <b>solde d'aujourd'hui</b> de chaque compte. Corrige-le s'il ne correspond pas à ton appli bancaire (indispensable pour un compte dont le fichier ne donne pas de solde, comme la Caisse d'Épargne) : tous les soldes passés sont recalculés. Les virements entre tes comptes sont reconnus et mis hors budget.</p>
        {state.accounts.map(a => (
          <div key={a.id} className="acc-edit">
            <input className="grow" defaultValue={a.name} onBlur={e => e.target.value.trim() && upd({ accounts: state.accounts.map(x => (x.id === a.id ? { ...x, name: e.target.value.trim() } : x)) })} />
            <input className="num" inputMode="decimal" title="Solde aujourd'hui" key={a.id + ':' + (a.startBalance || 0) + ':' + (a.pendingAtExport || 0)} defaultValue={String(Math.round((appBalanceAt(state, new Date().toISOString().slice(0, 10), a.id) - (a.pendingAtExport || 0)) * 100) / 100).replace('.', ',')} onBlur={e => {
              const v = parseFloat(e.target.value.replace(/\s/g, '').replace(',', '.'));
              if (!isFinite(v)) return;
              const today = new Date().toISOString().slice(0, 10);
              const sum = state.transactions.filter(t => accOf(t) === a.id && t.date <= today).reduce((x, t) => x + t.amount, 0);
              const start = Math.round((v - sum) * 100) / 100;
              if (Math.abs(start - (a.startBalance || 0)) < 0.005) return;
              upd({ accounts: state.accounts.map(x => (x.id === a.id ? { ...x, startBalance: start, bankBalance: { value: v, date: today, manual: true } } : x)) });
              notify(`Solde de « ${a.name} » calé sur ${fmt(v)}`);
            }} />
            <button className="icon" aria-label="Supprimer le compte" onClick={() => {
              if (state.accounts.length < 2) return notify('Il faut au moins un compte.');
              const n = state.transactions.filter(t => accOf(t) === a.id).length;
              if (!confirm(`Supprimer « ${a.name} » et ses ${n} opération(s) ?`)) return;
              setState(s => ({ ...s, accounts: s.accounts.filter(x => x.id !== a.id), transactions: s.transactions.filter(t => accOf(t) !== a.id), activeAccount: s.activeAccount === a.id ? 'all' : s.activeAccount }));
            }}>✕</button>
            <label className="acc-sub pending-in"><span>Empreintes carte en attente, pas encore dans le fichier exporté</span>
              <input className="num" inputMode="decimal" key={a.id + ':p'} defaultValue={a.pendingAtExport ? String(a.pendingAtExport).replace('.', ',') : ''} placeholder="0" onChange={e => {
                const v = Math.round(Math.abs(parseFloat(e.target.value.replace(/\s/g, '').replace(',', '.')) || 0) * 100) / 100;
                setState(s => ({ ...s, accounts: s.accounts.map(x => (x.id === a.id ? { ...x, pendingAtExport: v, pendingDate: new Date().toISOString().slice(0, 10) } : x)) }));
              }} onBlur={() => a.pendingAtExport && notify(`Historique de « ${a.name} » corrigé de +${fmt(a.pendingAtExport)}`)} /></label>
            <label className="acc-sub pending-in"><span>Découvert autorisé (sert à repérer les opérations manquantes)</span>
              <input className="num" inputMode="decimal" key={a.id + ':o'} defaultValue={a.overdraftLimit ? String(a.overdraftLimit) : ''} placeholder="ex. 300" onChange={e => {
                const v = Math.abs(parseFloat(e.target.value.replace(/\s/g, '').replace(',', '.')) || 0);
                setState(s => ({ ...s, accounts: s.accounts.map(x => (x.id === a.id ? { ...x, overdraftLimit: v } : x)) }));
              }} /></label>
            <button className="acc-sub" onClick={() => {
              const ds = prompt(`Solde connu de « ${a.name} » (lu sur un relevé) — date, au format JJ/MM/AAAA :`);
              const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec((ds || '').trim());
              if (!m) return ds && notify('Date non reconnue (JJ/MM/AAAA)');
              const day = `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
              const vs = prompt(`Solde au ${ds} en fin de journée (ex. -320,50) :`);
              const v = parseFloat((vs || '').replace(/\s/g, '').replace(',', '.'));
              if (!isFinite(v)) return;
              const diff = Math.round((v - appBalanceAt(state, day, a.id)) * 100) / 100;
              if (Math.abs(diff) < 0.01) return notify('Déjà juste à cette date ✓');
              const nx = new Date(day + 'T12:00:00'); nx.setDate(nx.getDate() + 1);
              const cd = nx.toISOString().slice(0, 10);
              setState(s => ({
                ...s,
                categories: s.categories.some(c => c.name === 'Écart de relevé') ? s.categories : [...s.categories, { name: 'Écart de relevé', color: '#a8a29e', budget: 0, excluded: true }],
                accounts: s.accounts.map(x => (x.id === a.id ? { ...x, startBalance: Math.round(((x.startBalance || 0) + diff) * 100) / 100 } : x)),
                transactions: [...s.transactions, { id: uid(), date: cd, valueDate: cd, label: `Écart avec le relevé du ${ds} (opérations manquantes dans le fichier)`, amount: -diff, category: 'Écart de relevé', manualCat: true, correction: true, accountId: a.id, note: '' }],
              }));
              notify(`Soldes avant le ${ds} corrigés de ${diff > 0 ? '+' : ''}${fmt(diff)}`);
            }}>+ Solde connu à une date (relevé)</button>
            {reliableFrom(state, a.id) && <small className="neg acc-sub">⚠ Historique incomplet avant le {(d => `${d.slice(8)}/${d.slice(5, 7)}/${d.slice(0, 4)}`)(reliableFrom(state, a.id))} : il manque des opérations dans le fichier exporté.</small>}
            <small className="muted acc-sub">{a.number ? `n° ••${a.number.slice(-4)} · ` : ''}{state.transactions.filter(t => accOf(t) === a.id).length} opérations · {a.bankBalance || state.transactions.some(t => accOf(t) === a.id && t.balance != null) ? 'solde vérifié ✓' : <span className="neg">solde jamais renseigné</span>}</small>
          </div>
        ))}
        <div className="cat-row">
          <button onClick={() => { const name = prompt('Nom du compte (ex. Livret A, Compte joint)'); if (name && name.trim()) upd({ accounts: [...state.accounts, { id: uid(), name: name.trim(), number: '', startBalance: 0 }] }); }}>+ Ajouter un compte</button>
          {state.accounts.length > 1 && <button onClick={() => { const r = linkTransfers(state); setState(r.state); notify(r.count ? `${r.count} virement(s) entre tes comptes détecté(s)` : 'Aucun nouveau virement entre comptes trouvé'); }}>Détecter les virements entre comptes</button>}
        </div>
      </section>
      )}

      {sec === 'pay' && (
      <section className="card">
        <h2>Débit différé de carte</h2>
        <p className="muted">Le prélèvement mensuel d'une carte à débit différé (« DEBIT MENSUEL CARTE », « relevé carte »…) en début de mois correspond aux achats du mois précédent : il est compté dans ce mois-là (Bilan, Prévu, IA). Le solde reste calculé sur les vraies dates.</p>
        <label className="check"><input type="checkbox" checked={state.deferred?.enabled !== false} onChange={e => upd({ deferred: { ...(state.deferred || {}), enabled: e.target.checked } })} /> Compter le débit différé dans le mois des achats</label>
      </section>
      )}

      {sec === 'pay' && (
      <section className="card">
        <h2>Paie de fin de mois</h2>
        <p className="muted">Une paie reçue fin octobre sert à vivre en novembre : elle est alors comptée dans le mois suivant (Bilan, Prévu, IA). Le solde du compte reste calculé sur les vraies dates.</p>
        <label className="check"><input type="checkbox" checked={state.shift.enabled} onChange={e => upd({ shift: { ...state.shift, enabled: e.target.checked } })} /> Compter dans le mois suivant</label>
        {state.shift.enabled && (
          <>
            <div className="row">
              <label>Reçue à partir du
                <select value={state.shift.day} onChange={e => upd({ shift: { ...state.shift, day: +e.target.value } })}>
                  {Array.from({ length: 16 }, (_, i) => i + 15).map(d => <option key={d} value={d}>{d} du mois</option>)}
                </select>
              </label>
              <label>Montant minimum (€)
                <input inputMode="decimal" defaultValue={state.shift.minAmount} onBlur={e => upd({ shift: { ...state.shift, minAmount: parseFloat(e.target.value.replace(',', '.')) || 0 } })} />
              </label>
            </div>
            <p className="muted">Catégories concernées (entrées uniquement) :</p>
            <div className="chips">
              {state.categories.map(c => {
                const on = state.shift.categories.includes(c.name);
                return <button key={c.name} className={'chip' + (on ? ' on' : '')} onClick={() => upd({ shift: { ...state.shift, categories: on ? state.shift.categories.filter(x => x !== c.name) : [...state.shift.categories, c.name] } })}>{c.name}</button>;
              })}
            </div>
            <p className="muted">Les virements d'amis ou entre tes comptes sont exclus s'ils sont sous le minimum ou hors de ces catégories. Pour un cas particulier, ouvre l'opération → « Compte pour le mois ».</p>
          </>
        )}
      </section>
      )}

      {sec === 'cat' && (
      <section className="card">
        <h2>Catégories et budgets</h2>
        <p className="muted">Budget mensuel : 0 = pas de limite. ⊘ = catégorie <b>hors budget</b> (ex. virements entre tes comptes) : comptée dans le solde, mais pas dans les entrées/sorties.</p>
        {state.categories.map(c => (
          <div key={c.name} className="cat-row">
            <input type="color" value={c.color} onChange={e => updCat(c.name, { color: e.target.value })} />
            <input className="grow" defaultValue={c.name} onBlur={e => { const v = e.target.value.trim(); if (v && v !== c.name && !state.categories.some(x => x.name === v)) updCat(c.name, { name: v }); else e.target.value = c.name; }} />
            <input className="num" inputMode="decimal" defaultValue={c.budget || ''} placeholder="0" onBlur={e => updCat(c.name, { budget: parseFloat(e.target.value.replace(',', '.')) || 0 })} />
            <button className={'icon hb' + (c.excluded ? ' on' : '')} title="Hors budget (virements entre mes comptes)" onClick={() => updCat(c.name, { excluded: !c.excluded })}>⊘</button>
            <button className="icon" onClick={() => delCat(c.name)} aria-label="Supprimer">✕</button>
          </div>
        ))}
        <div className="cat-row">
          <input className="grow" placeholder="Nouvelle catégorie" value={newCat} onChange={e => setNewCat(e.target.value)} />
          <button className="primary" onClick={addCat}>Ajouter</button>
        </div>
      </section>
      )}

      {sec === 'cat' && (
      <section className="card">
        <h2>Catégorisation automatique</h2>
        <p className="muted">Si le libellé contient le mot-clé, l'opération va dans la catégorie. La première règle qui correspond gagne.</p>
        <div className="cat-row">
          <input className="grow" placeholder="mot-clé (ex. lidl)" value={kw} onChange={e => setKw(e.target.value)} />
          <select value={kwCat} onChange={e => setKwCat(e.target.value)}>{state.categories.map(c => <option key={c.name}>{c.name}</option>)}</select>
          <button className="primary" onClick={() => { if (kw.trim()) { upd({ rules: [{ keyword: kw.trim().toLowerCase(), category: kwCat }, ...state.rules] }); setKw(''); } }}>+</button>
        </div>
        <button onClick={() => setShowRules(v => !v)}>{showRules ? 'Masquer' : 'Voir'} les {state.rules.length} règles</button>
        {showRules && (
          <div className="rules">
            {state.rules.map((r, i) => (
              <div key={i} className="rule"><code>{r.keyword}</code> → {r.category}<button className="icon" onClick={() => upd({ rules: state.rules.filter((_, j) => j !== i) })}>✕</button></div>
            ))}
          </div>
        )}
        <button onClick={reapply}>Réappliquer les règles aux opérations existantes</button>
        <p className="muted">Les catégories choisies à la main ne sont pas modifiées.</p>
      </section>
      )}

      {sec === 'adv' && <Diagnostic notify={notify} />}

      {sec === 'adv' && (
      <section className="card">
        <h2>Données</h2>
        <p className="muted">{state.transactions.length} opérations enregistrées, uniquement sur ce téléphone.</p>
        <div className="stack">
          <button onClick={() => share(`budget-${stamp}.csv`, toCSV(state.transactions), 'text/csv')}>Exporter en CSV (Excel, LibreOffice)</button>
          <button onClick={() => share(`monbudget-sauvegarde-${stamp}.json`, JSON.stringify(state), 'application/json')}>Faire une sauvegarde complète</button>
          <label className="file">Restaurer une sauvegarde<input type="file" accept=".json,application/json,*/*" onChange={restore} /></label>
        </div>
        {(state.imports || []).length > 0 && (
          <>
            <h3>Imports</h3>
            {[...state.imports].reverse().map(im => (
              <div key={im.id} className="rule">
                <span>{im.name} · {im.count} op. · {new Date(im.date).toLocaleDateString('fr-FR')}</span>
                <button className="icon" title="Annuler cet import" onClick={() => {
                  if (!confirm(`Annuler l'import « ${im.name} » et retirer ses opérations ?`)) return;
                  setState(s => ({ ...s, transactions: s.transactions.filter(t => t.importId !== im.id), imports: s.imports.filter(x => x.id !== im.id) }));
                  notify('Import annulé');
                }}>↶</button>
              </div>
            ))}
          </>
        )}
        <button className="danger" onClick={() => confirm('Tout effacer ? Fais une sauvegarde avant si besoin.') && (setState(initialState()), notify('Données effacées'))}>Tout effacer</button>
      </section>
      )}
      <p className="muted center">Mon Budget 1.22.0 · libre (GPL v3) · aucune donnée envoyée sur Internet</p>
    </>
  );
}
