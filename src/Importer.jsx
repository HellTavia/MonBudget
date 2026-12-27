import { useMemo, useState } from 'react';
import { analyzeText, buildTransactions, decodeBuffer, txKey } from './parser.js';
import { readPdfStatement } from './pdfimport.js';
import { resolveCategory, uid, fmt, monthLabel, bankBalanceAt, accOf, linkTransfers, applyPro } from './store.js';

const frDate = d => { const [y, m, j] = d.split('-'); return `${j}/${m}/${y}`; };
const planKey = p => `${p.month}|${p.amount.toFixed(2)}|${p.label.toLowerCase().trim()}`;

// target = 'real' (opérations du relevé) ou 'plan' (budget prévu d'un mois)
export default function Importer({ state, model, setState, notify, done, target = 'real', initialMonth, onCancel, header = null }) {
  const isPlan = target === 'plan';
  const [analysis, setAnalysis] = useState(null);
  const [mapping, setMapping] = useState(null);
  const [invert, setInvert] = useState(false);
  const [fileName, setFileName] = useState('');
  const [pasted, setPasted] = useState('');
  const [skipDup, setSkipDup] = useState(true);
  const [calibrate, setCalibrate] = useState(true);
  const [curBal, setCurBal] = useState(''); // solde actuel saisi à la main (fichier sans colonne solde)
  const [acct, setAcct] = useState(null);      // null = choix auto ; 'auto' = selon le n° du fichier ; id ; 'new'
  const [newName, setNewName] = useState('');
  const [flips, setFlips] = useState({});    // lignes dont on a inversé le signe à la main
  const [excluded, setExcluded] = useState({}); // lignes décochées
  const [month, setMonth] = useState(initialMonth);
  const [loading, setLoading] = useState('');

  const reset = a => { setAnalysis(a); setMapping(a?.mapping || null); setInvert(false); setFlips({}); setExcluded({}); setAcct(null); setNewName(''); };
  const load = (text, name) => {
    let a;
    try { a = analyzeText(text); } catch (err) { console.error(err); a = { error: 'Lecture impossible : ' + (err?.message || err) }; }
    setFileName(name);
    if (a.error) { reset(null); notify(a.error); return; }
    reset(a);
  };
  const onFile = async e => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    const buf = await f.arrayBuffer();
    const head = new Uint8Array(buf.slice(0, 5));
    const isPdf = /\.pdf$/i.test(f.name) || String.fromCharCode(...head) === '%PDF-';
    if (isPdf) {
      setLoading('Lecture du PDF…');
      try {
        const a = await readPdfStatement(buf, msg => typeof msg === 'string' && setLoading(msg));
        setFileName(f.name);
        if (a.error) { reset(null); notify(a.error); } else reset(a);
      } catch (err) { notify('PDF illisible : ' + (err?.message || err)); }
      setLoading('');
      return;
    }
    try { load(decodeBuffer(buf), f.name); } catch (err) { notify('Fichier illisible : ' + (err?.message || err)); }
  };

  const result = useMemo(() => {
    if (!analysis) return null;
    try { return compute(); } catch (err) { console.error(err); return { all: [], skipped: 0, dups: 0, guessed: 0, error: String(err?.message || err) }; }
    function compute() {
    let txs, skipped = 0;
    if (analysis.mode === 'free') txs = analysis.transactions.map(t => ({ ...t }));
    let balanceKind, exportBalances;
    if (analysis.mode !== 'free') ({ transactions: txs, skipped, balanceKind, exportBalances } = buildTransactions(analysis.rows, mapping, { invert: false, noDate: isPlan }));
    txs = txs.map((t, i) => ({ ...t, idx: i, amount: (invert ? -1 : 1) * (flips[i] ? -1 : 1) * t.amount }));
    // compte de destination : selon le n° de compte du fichier, ou celui choisi
    const fileNums = [...new Set(txs.map(t => t.accountNum).filter(Boolean))];
    // fichier sans n° de compte : même format qu'un compte déjà importé → ce compte ; sinon c'est sans doute une autre banque → nouveau compte
    const fmtSig = (analysis.header || []).join('|');
    const sameFormat = state.accounts.find(a => a.format && a.format === fmtSig);
    const hasData = state.transactions.length > 0;
    const defAcc = state.activeAccount && state.activeAccount !== 'all' ? state.activeAccount
      : sameFormat ? sameFormat.id
        : (!isPlan && hasData && txs.every(t => !t.accountNum) && state.accounts.some(a => a.format && a.format !== fmtSig)) ? 'new'
          : state.accounts[0].id;
    const eff = acct ?? (fileNums.length ? 'auto' : defAcc);
    const digits = n => String(n || '').replace(/\D/g, '');
    const byNum = num => state.accounts.find(a => a.number && (digits(a.number) === digits(num) || (digits(num).length >= 6 && digits(a.number).endsWith(digits(num).slice(-6)))));
    // n° inconnu → on réutilise d'abord un compte sans n° (ex. « Compte principal »), sinon nouveau compte
    // on ne réutilise un compte sans n° que s'il est vide (sinon il appartient à une autre banque, ex. Caisse d'Épargne)
    const numMap = {}; const unnumbered = state.accounts.filter(a => !a.number && (!state.transactions.some(t => accOf(t) === a.id) || a.format === fmtSig));
    for (const num of fileNums) {
      const hit = byNum(num);
      if (hit) numMap[num] = hit.id;
      else { const free = unnumbered.shift(); numMap[num] = free ? 'adopt:' + free.id + ':' + num : 'new:' + num; }
    }
    const accFor = t => (eff === 'auto' ? (t.accountNum ? numMap[t.accountNum] : defAcc) : eff);
    // On compte les occurrences : deux achats identiques le même jour dans un fichier sont de VRAIS achats.
    // Une ligne n'est un doublon que si l'appli contient déjà autant (ou plus) d'opérations identiques.
    const count = list => { const m = new Map(); for (const k of list) m.set(k, (m.get(k) || 0) + 1); return m; };
    const have = isPlan ? count((state.plans || []).map(planKey)) : count(state.transactions.map(t => accOf(t) + '|' + txKey(t)));
    // doublon probable : même compte, même jour et même montant (ex. CSV puis PDF du même relevé, libellés différents)
    const haveLoose = isPlan ? new Map() : count(state.transactions.map(t => `${accOf(t)}|${t.date}|${t.amount.toFixed(2)}`));
    const seen = new Map(), seenLoose = new Map();
    const all = txs.map(t => {
      const acc = isPlan ? '' : accFor(t);
      const k = isPlan ? planKey({ ...t, month }) : acc + '|' + txKey(t);
      const lk = `${acc}|${t.date}|${t.amount.toFixed(2)}`;
      const nth = (seen.get(k) || 0) + 1; seen.set(k, nth);
      const nthL = (seenLoose.get(lk) || 0) + 1; seenLoose.set(lk, nthL);
      const exact = nth <= (have.get(k) || 0);
      const probable = !exact && !isPlan && nthL <= (haveLoose.get(lk) || 0);
      const dup = exact || probable;
      return { ...t, acc, dup, probable, category: resolveCategory(t, state, model) };
    });
    // solde du compte à l'export (Boursorama) : rattaché au compte de destination
    const exportByAcc = {};
    for (const [num, eb] of Object.entries(exportBalances || {})) {
      const acc = isPlan ? '' : (eff === 'auto' ? (num ? numMap[num] : defAcc) : eff);
      if (acc) exportByAcc[acc] = eb;
    }
    return { all, skipped, dups: all.filter(t => t.dup).length, guessed: all.filter(t => t.guessed).length, fileNums, eff, balanceKind, exportByAcc, fmtSig };
    }
  }, [analysis, mapping, invert, flips, state, model, isPlan, month, acct]);

  // excluded[idx] : true = décochée à la main, false = cochée à la main (ex. faux doublon probable)
  const isKept = t => (excluded[t.idx] === false ? true : excluded[t.idx] ? false : !(skipDup && t.dup));
  const kept = result ? result.all.filter(isKept) : [];

  const confirmImport = () => {
    if (!kept.length) { notify('Rien à importer.'); return; }
    if (isPlan) {
      const add = kept.map(t => ({ id: uid(), month, label: t.label, amount: t.amount, category: t.category }));
      setState(s => ({ ...s, plans: [...(s.plans || []), ...add] }));
      notify(`${add.length} ligne${add.length > 1 ? 's' : ''} ajoutée${add.length > 1 ? 's' : ''} au budget de ${monthLabel(month)}`);
      reset(null); done(month); return;
    }
    const importId = uid();
    // création des nouveaux comptes (n° trouvé dans le fichier, ou « Nouveau compte »)
    const created = {};
    const newAccounts = [];
    const adopted = {};
    for (const t of kept) {
      if (t.acc.startsWith('adopt:') && !created[t.acc]) {
        const [, id, num] = t.acc.split(':');
        created[t.acc] = id; adopted[id] = { num, name: t.accountName };
        continue;
      }
      if (!t.acc.startsWith('new') || created[t.acc]) continue;
      const num = t.acc.startsWith('new:') ? t.acc.slice(4) : '';
      const a = { id: uid(), name: num ? `${t.accountName || 'Compte'} ••${num.slice(-4)}` : newName.trim() || 'Nouveau compte', number: num, startBalance: 0, format: result.fmtSig };
      created[t.acc] = a.id; newAccounts.push(a);
    }
    const toAdd = kept.map(({ dup, probable, idx, guessed, acc, accountNum, accountName, ...t }) => ({ ...t, accountId: created[acc] || acc, id: uid(), importId, note: '' }));
    let linked = 0;
    {
      const s = state;
      const usedAcc = new Set(toAdd.map(t => t.accountId));
      const accounts = s.accounts.map(a => {
        let x = adopted[a.id] ? { ...a, number: adopted[a.id].num, name: a.name === 'Compte principal' && adopted[a.id].name ? `${adopted[a.id].name} ••${adopted[a.id].num.slice(-4)}` : a.name } : a;
        if (usedAcc.has(x.id) && !x.format && result.fmtSig) x = { ...x, format: result.fmtSig }; // retient le format du fichier de ce compte
        return x;
      });
      let n = { ...s, accounts: [...accounts, ...newAccounts], transactions: [...s.transactions, ...toAdd], imports: [...(s.imports || []), { id: importId, name: fileName, date: new Date().toISOString(), count: toAdd.length }] };
      // solde du compte au jour de l'export (Boursorama) : départ = solde − toutes les opérations du compte
      if (calibrate && result.exportByAcc) {
        const today = new Date().toISOString().slice(0, 10);
        for (const [rawAcc, eb] of Object.entries(result.exportByAcc)) {
          const accId = created[rawAcc] || rawAcc;
          const date = eb.date > today ? eb.date : today;
          const sumTo = n.transactions.filter(t => accOf(t) === accId && t.date <= date).reduce((a, t) => a + t.amount, 0);
          n.accounts = n.accounts.map(a => (a.id === accId ? { ...a, bankBalance: { value: eb.value, date }, startBalance: Math.round((eb.value - sumTo) * 100) / 100 } : a));
        }
      }
      // cale le solde de départ de chaque compte sur celui de la banque (colonne Solde ligne par ligne)
      if (calibrate) {
        for (const accId of new Set(toAdd.filter(t => t.balance != null).map(t => t.accountId))) {
          const last = toAdd.filter(t => t.balance != null && t.accountId === accId).sort((a, b) => a.date.localeCompare(b.date) || a.seq - b.seq).pop();
          const ref = bankBalanceAt(n, last.date, accId) || last;
          // bankBalanceAt ajoute déjà les empreintes en attente : on les retire, accStart les rajoute
          const pend = ref === last ? 0 : (n.accounts.find(a => a.id === accId)?.pendingAtExport || 0);
          const sumTo = n.transactions.filter(t => accOf(t) === accId && t.date <= ref.date).reduce((a, t) => a + t.amount, 0);
          n.accounts = n.accounts.map(a => (a.id === accId ? { ...a, startBalance: Math.round((ref.balance - pend - sumTo) * 100) / 100 } : a));
        }
      }
      // fichier sans solde : solde actuel saisi → départ = solde − toutes les opérations du compte
      const typed = parseFloat(String(curBal).replace(/\s/g, '').replace(',', '.'));
      if (curBal.trim() && isFinite(typed)) {
        const ids = [...new Set(toAdd.map(t => t.accountId))];
        if (ids.length === 1) {
          const today = new Date().toISOString().slice(0, 10);
          const sumTo = n.transactions.filter(t => accOf(t) === ids[0] && t.date <= today).reduce((a, t) => a + t.amount, 0);
          n.accounts = n.accounts.map(a => (a.id === ids[0] ? { ...a, bankBalance: { value: typed, date: today, manual: true }, startBalance: Math.round((typed - sumTo) * 100) / 100 } : a));
        }
      }
      const r = linkTransfers(n); n = r.state; linked = r.count;
      if (n.pro?.payer || n.pro?.keywords) n = applyPro(n).state;
      setState(n);
    }
    notify(`${toAdd.length} opération${toAdd.length > 1 ? 's' : ''} importée${toAdd.length > 1 ? 's' : ''}${newAccounts.length ? ` · ${newAccounts.length} compte${newAccounts.length > 1 ? 's' : ''} créé${newAccounts.length > 1 ? 's' : ''}` : ''}${linked ? ` · ${linked} virement${linked > 1 ? 's' : ''} entre tes comptes détecté${linked > 1 ? 's' : ''}` : ''}`);
    reset(null);
    done(toAdd.reduce((a, t) => (t.date > a ? t.date : a), '0000').slice(0, 7));
  };

  const monthPicker = isPlan && (
    <label>Mois du budget<input type="month" value={month} onChange={e => e.target.value && setMonth(e.target.value)} /></label>
  );

  if (!analysis) {
    return (
      <>
        {loading && <div className="busy card"><span className="spin" />{loading}</div>}
        {header}
        <section className="card">
          <h2>{isPlan ? 'Importer un budget prévu' : 'Importer un relevé'}</h2>
          {monthPicker}
          <p className="muted">{isPlan
            ? <>Fichier <b>.csv</b> ou <b>.txt</b> avec tes entrées et sorties prévues (pas besoin de dates : elles vont toutes dans le mois choisi). Une colonne <b>Type</b> « Entrée / Sortie » est reconnue, sinon montant négatif = sortie.</>
            : <>Relevé <b>PDF</b> de ta banque, ou fichier <b>.csv</b> / <b>.txt</b> exporté ou fait à la main. Séparateurs, encodage, montants « 1 234,56 » et colonnes Débit/Crédit sont détectés automatiquement.</>}</p>
          <label className="file primary">Choisir un fichier<input type="file" accept={isPlan ? '.csv,.txt,.tsv,text/plain,text/csv,*/*' : '.pdf,.csv,.txt,.tsv,application/pdf,text/plain,text/csv,text/comma-separated-values,application/vnd.ms-excel,*/*'} onChange={onFile} /></label>
          {isPlan && onCancel && <button onClick={onCancel}>Retour</button>}
        </section>
        <section className="card">
          <h2>…ou coller du texte</h2>
          <textarea rows={6} value={pasted} onChange={e => setPasted(e.target.value)} placeholder={isPlan ? 'Type;Libellé;Montant;Catégorie\nEntrée;Salaire;2100\nSortie;Loyer;650;Logement\nSortie;Courses;400' : '03/11/2026;Salaire;2100,00\n04/11/2026;Courses Lidl;-62,40\n\nou en texte libre :\n05/11/2026 Essence Total -55,00'} />
          <button className="primary" disabled={!pasted.trim()} onClick={() => load(pasted, 'Texte collé')}>Analyser</button>
        </section>
        <section className="card">
          <h3>Format conseillé pour un fichier fait main</h3>
          <pre>{isPlan ? 'Type;Libellé;Montant;Catégorie\nEntrée;Salaire;2100,00;Revenus\nSortie;Loyer;650,00;Logement\nSortie;Courses;400,00;Courses' : 'Date;Libellé;Montant;Catégorie\n01/11/2026;Salaire;2100,00;Revenus\n02/11/2026;Loyer;-650,00;Logement'}</pre>
          <p className="muted">La colonne Catégorie est facultative : sans elle, la catégorie est devinée depuis le libellé (règles et apprentissage).{!isPlan && ' Pour les PDF : seuls les relevés « texte » envoyés par la banque sont lisibles, pas les scans ou photos.'}</p>
        </section>
      </>
    );
  }

  const cols = analysis.mode === 'table' ? Math.max(...analysis.rows.slice(0, 20).map(r => r.length), analysis.header?.length || 0) : 0;
  const colName = j => (analysis.header?.[j] ? `${analysis.header[j]}` : `Colonne ${j + 1}`) + (analysis.rows[0]?.[j] ? ` (ex. ${analysis.rows[0][j].slice(0, 18)})` : '');
  const soldeCols = analysis.mode === 'table' ? (analysis.header || []).map((h, j) => [h, j]).filter(([h]) => /solde|balance/i.test(h || '')).map(([, j]) => j) : [];
  // la colonne « montant » est-elle en fait un solde ? (toutes les opérations d'un jour ont la même valeur)
  const looksLikeBalance = (() => {
    if (analysis.mode !== 'table' || !result.all.length) return false;
    const days = {};
    for (const t of result.all) (days[t.date] ||= []).push(t.amount);
    const multi = Object.values(days).filter(v => v.length >= 2);
    if (multi.length < 3) return false;
    return multi.filter(v => v.every(x => x === v[0])).length / multi.length > 0.5;
  })();
  // en choisissant une colonne « Solde » comme montant, l'autre devient le solde (et inversement)
  const swapFix = (m, role, v) => {
    const other = soldeCols.find(j => j !== v);
    if (role === 'amount' && v >= 0 && v === m.balance) return { balance: other ?? -1 };
    if (role === 'balance' && v >= 0 && v === m.amount) return { amount: other ?? -1 };
    return {};
  };
  const sel = role => (
    <select value={mapping[role] ?? -1} onChange={e => setMapping(m => ({ ...m, [role]: +e.target.value, ...swapFix(m, role, +e.target.value), ...(role === 'amount' && +e.target.value >= 0 ? { debit: -1, credit: -1 } : {}), ...((role === 'debit' || role === 'credit') && +e.target.value >= 0 ? { amount: -1 } : {}) }))}>
      <option value={-1}>— aucune —</option>
      {Array.from({ length: cols }, (_, j) => <option key={j} value={j}>{colName(j)}</option>)}
    </select>
  );
  const nIn = kept.filter(t => t.amount > 0), nOut = kept.filter(t => t.amount < 0);

  return (
    <>
      <section className="card">
        <h2>Aperçu : {fileName}</h2>
        {monthPicker}
        {analysis.mode === 'table' ? (
          <>
            <p className="muted">Vérifie quelle colonne correspond à quoi (détecté automatiquement).</p>
            {soldeCols.length > 1 && <p className="muted">ℹ Ton fichier a {soldeCols.length} colonnes « Solde » : le <b>montant</b> est celle qui contient des valeurs comme −10,00 ou 2 458,84 (une par opération) ; l'autre est le solde du compte, à mettre dans « Solde (facultatif) ».</p>}
            {looksLikeBalance && <p className="neg"><b>Attention :</b> la colonne choisie comme Montant ressemble à un solde (même valeur pour toutes les opérations d'un même jour, totaux énormes). Choisis l'autre colonne.</p>}
            {mapping.amount >= 0 && mapping.amount === mapping.balance && <p className="neg"><b>Attention :</b> Montant et Solde pointent sur la même colonne.</p>}
            <div className="map">
              <label>Date{isPlan ? ' (facultatif, ignorée)' : ''}{sel('date')}</label>
              <label>Libellé{sel('label')}</label>
              <label>Montant{sel('amount')}</label>
              <div className="row">
                <label>…ou Débit{sel('debit')}</label>
                <label>Crédit{sel('credit')}</label>
              </div>
              <div className="row">
                <label>Type Entrée/Sortie{sel('kind')}</label>
                <label>Catégorie{sel('category')}</label>
              </div>
              <div className="row">
                <label>Solde (facultatif){sel('balance')}</label>
                <span />
              </div>
            </div>
          </>
        ) : analysis.source === 'pdf' ? (
          <p className="muted">{analysis.scanned ? <><b>Relevé scanné lu par reconnaissance de texte</b> (sur ton téléphone) : vérifie bien les montants et les dates avant d'importer. </> : null}Relevé PDF lu{analysis.hasColumns ? ' (colonnes Débit / Crédit repérées)' : ''}. {result.guessed > 0 && <b>Sens deviné pour {result.guessed} ligne{result.guessed > 1 ? 's' : ''} : vérifie-les.</b>} Touche un montant pour inverser entrée ↔ sortie.</p>
        ) : <p className="muted">Texte libre détecté (lignes « date libellé montant »). Touche un montant pour inverser son signe.</p>}
        {!isPlan && (
          <>
            <label>Compte
              <select value={result.eff} onChange={e => setAcct(e.target.value)}>
                {result.fileNums.length > 0 && <option value="auto">Selon le fichier (n° {result.fileNums.map(n => '••' + n.slice(-4)).join(', ')})</option>}
                {state.accounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
                <option value="new">➕ Nouveau compte…</option>
              </select>
            </label>
            {result.eff === 'new' && acct == null && <p className="warn">Ce fichier vient d'une autre banque (pas de n° de compte, format différent) : il sera rangé dans un <b>nouveau compte</b>, pour ne pas mélanger les soldes. Change ci-dessus si besoin.</p>}
            {result.eff === 'new' && <label>Nom du nouveau compte<input value={newName} onChange={e => setNewName(e.target.value)} placeholder="ex. Livret A, Compte joint, Crédit Agricole" /></label>}
            {result.eff === 'auto' && result.all.some(t => t.acc.startsWith('new:')) && <p className="muted">Nouveau compte détecté : il sera créé automatiquement.</p>}
            {result.eff === 'auto' && result.all.some(t => t.acc.startsWith('adopt:')) && <p className="muted">Le n° de compte du fichier sera associé à « {state.accounts.find(a => result.all.find(t => t.acc.startsWith('adopt:'))?.acc.split(':')[1] === a.id)?.name} ».</p>}
          </>
        )}
        {!isPlan && !(result.balanceKind === 'running' || result.balanceKind === 'export') && (
          <label>Solde actuel de ce compte, aujourd'hui (facultatif, conseillé)
            <input inputMode="decimal" value={curBal} onChange={e => setCurBal(e.target.value)} placeholder="ex. -480,50 — regarde ton appli bancaire" />
            <small className="muted">Ce fichier ne contient pas de solde : sans ça, l'appli fait comme si ce compte partait de 0 €.</small>
          </label>
        )}
        <label className="check"><input type="checkbox" checked={invert} onChange={e => setInvert(e.target.checked)} /> Inverser tous les signes (si tes dépenses apparaissent en positif)</label>
        <label className="check"><input type="checkbox" checked={skipDup} onChange={e => setSkipDup(e.target.checked)} /> Ignorer les doublons déjà présents ({result.dups}{result.all.some(t => t.probable) ? `, dont ${result.all.filter(t => t.probable).length} probable${result.all.filter(t => t.probable).length > 1 ? 's' : ''}` : ''})</label>
        {!isPlan && (result.balanceKind === 'running' || result.balanceKind === 'export') && (
          <label className="check"><input type="checkbox" checked={calibrate} onChange={e => setCalibrate(e.target.checked)} /> {result.balanceKind === 'export'
            ? <>Caler sur le solde actuel du compte indiqué dans le fichier ({Object.values(result.exportByAcc || {}).map(eb => fmt(eb.value)).join(', ')}) — importe bien <b>toutes</b> tes opérations jusqu'à aujourd'hui</>
            : <>Caler le solde de l'appli sur celui de la banque (colonne Solde)</>}</label>
        )}
      </section>

      <section className="card">
        <div className="sum">
          <span><b>{kept.length}</b> à importer</span>
          <span className="pos">+{fmt(nIn.reduce((a, t) => a + t.amount, 0))}</span>
          <span className="neg">{fmt(nOut.reduce((a, t) => a + t.amount, 0))}</span>
        </div>
        {!result.error && result.all.length > 0 && !kept.length && result.dups === result.all.length && <p className="pos">✓ Tout est déjà dans l'appli ({result.dups} opérations reconnues comme déjà importées). Rien à ajouter.</p>}
        {result.error && <p className="neg">Erreur de lecture : {result.error}. Essaie de changer les colonnes ci-dessus.</p>}
        {!result.error && !result.all.length && <p className="muted">Aucune ligne lisible avec ces colonnes : vérifie Date, Libellé et Montant ci-dessus.</p>}
        {result.skipped > 0 && <p className="muted">{result.skipped} ligne{result.skipped > 1 ? 's' : ''} ignorée{result.skipped > 1 ? 's' : ''} ({isPlan ? 'montant' : 'date ou montant'} illisible, ou montant nul).</p>}
        <div className="preview">
          {result.all.slice(0, 200).map(t => (
            <div key={t.idx} className={'pv sel' + (!isKept(t) ? ' dup' : '') + (t.guessed ? ' guess' : '')}>
              <input type="checkbox" checked={isKept(t)} disabled={skipDup && t.dup && !t.probable} onChange={e => setExcluded(x => ({ ...x, [t.idx]: !e.target.checked }))} />
              <small title={t.date ? frDate(t.date) : ''}>{isPlan || !t.date ? '' : frDate(t.date).slice(0, 5)}</small>
              <span>{t.label}<em>{t.category}{t.probable ? ' · doublon probable (même jour, même montant)' : t.dup ? ' · doublon' : ''}{t.guessed ? ' · sens deviné' : ''}</em></span>
              <button className={'amt ' + (t.amount >= 0 ? 'pos' : 'neg')} onClick={() => setFlips(f => ({ ...f, [t.idx]: !f[t.idx] }))} title="Inverser entrée / sortie">{t.amount >= 0 ? '+' : ''}{fmt(t.amount)}</button>
            </div>
          ))}
          {result.all.length > 200 && <p className="muted center">… et {result.all.length - 200} autres</p>}
        </div>
        <div className="actions">
          <button onClick={() => { reset(null); }}>Annuler</button>
          <button className="primary" disabled={!kept.length} onClick={confirmImport}>{isPlan ? `Ajouter au budget de ${monthLabel(month)}` : 'Importer'}</button>
        </div>
      </section>
    </>
  );
}
