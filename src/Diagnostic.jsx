import { useState } from 'react';
import { analyzeText, buildTransactions, decodeBuffer, parseAmount } from './parser.js';
import { fmt, monthLabel } from './store.js';
import { saveFile } from './files.js';

// Empreinte courte et stable d'un libellé (pour repérer les doublons sans révéler le texte)
const hash = s => { let h = 0x811c9dc5; for (const c of String(s)) { h ^= c.codePointAt(0); h = Math.imul(h, 0x01000193) >>> 0; } return h.toString(36).padStart(7, '0').slice(-6); };
const norm = s => String(s || '').toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();
// type d'opération sans détail : CARTE, VIR, PRLV, RETRAIT, CHEQUE…
const kindOf = l => { const m = norm(l).match(/^(CARTE|CB|VIR(EMENT)?|PRLV|PRELEVEMENT|RETRAIT|CHQ|CHEQUE|AVOIR|REMISE|FRAIS|COTIS|AGIOS|INTERETS|RELEVE|FACTURE|DEBIT)/); return m ? m[1].replace('VIREMENT', 'VIR').replace('PRELEVEMENT', 'PRLV').replace('CB', 'CARTE') : 'AUTRE'; };
const mask = n => (n ? '••' + String(n).replace(/\D/g, '').slice(-4) : 'sans n°');
const monthsBetween = (a, b) => { const out = []; let [y, m] = a.split('-').map(Number); const [Y, M] = b.split('-').map(Number); while (y < Y || (y === Y && m <= M)) { out.push(`${y}-${String(m).padStart(2, '0')}`); m++; if (m > 12) { m = 1; y++; } } return out; };

export default function Diagnostic({ notify }) {
  const [report, setReport] = useState(null);
  const [busy, setBusy] = useState(false);

  const onFiles = async e => {
    const files = [...(e.target.files || [])];
    e.target.value = '';
    if (!files.length) return;
    setBusy(true);
    try { setReport(await analyse(files)); } catch (err) { notify('Diagnostic impossible : ' + (err?.message || err)); }
    setBusy(false);
  };

  const exportAnon = async () => {
    const lines = ['fichier;compte;date;date_valeur;montant;type;empreinte_libelle;categorie_banque;solde_colonne'];
    for (const t of report.rows) lines.push([t.file, t.acc, t.date, t.vd, t.amount.toFixed(2), t.kind, t.h, t.bankCat || '', t.bal ?? ''].join(';'));
    const txt = '# Diagnostic Mon Budget — anonymisé : aucun libellé, nom, IBAN ni n° de compte complet\n' + report.summaryText + '\n\n' + lines.join('\n');
    try { await saveFile(`diagnostic-monbudget-${new Date().toISOString().slice(0, 10)}.csv`, '﻿' + txt, 'text/csv'); } catch (err) { notify('Export impossible : ' + (err?.message || err)); }
  };

  return (
    <section className="card">
      <h2>🔍 Diagnostic de mes fichiers</h2>
      <p className="muted">Analyse tes CSV <b>sur le téléphone</b>, sans les importer ni rien envoyer : comptes présents, mois manquants, doublons entre fichiers, solde reconstitué mois par mois. Sélectionne <b>tous</b> tes fichiers d'un coup.</p>
      <label className="file">{busy ? 'Analyse…' : 'Choisir les fichiers CSV'}<input type="file" multiple accept=".csv,.txt,text/csv,text/plain,*/*" onChange={onFiles} /></label>
      {report && <Report r={report} onExport={exportAnon} />}
    </section>
  );
}

async function analyse(files) {
  const rows = [];
  const perFile = [];
  const fileEnd = {};
  for (let fi = 0; fi < files.length; fi++) {
    const f = files[fi];
    const text = decodeBuffer(await f.arrayBuffer());
    const a = analyzeText(text);
    if (a.error || a.mode !== 'table') { perFile.push({ n: fi + 1, name: f.name, error: a.error || 'format texte libre' }); continue; }
    // on garde la colonne Solde brute pour l'analyse
    const raw = buildTransactions(a.rows, { ...a.mapping, balance: -1 }).transactions;
    const balIdx = a.mapping.balance;
    const bals = balIdx >= 0 ? a.rows.map(r => r[balIdx]) : [];
    const built = buildTransactions(a.rows, a.mapping);
    // solde réel de fin de mois lu dans le fichier (solde ligne par ligne ou de fin de journée)
    if (built.balanceKind === 'running') for (const t of built.transactions) {
      if (t.balance == null) continue;
      const acc = mask(t.accountNum), m = t.date.slice(0, 7);
      const e = ((fileEnd[acc] ||= {})[m] ||= { date: '0000', seq: -1, bal: 0 });
      if (t.date > e.date || (t.date === e.date && t.seq > e.seq)) Object.assign(e, { date: t.date, seq: t.seq, bal: t.balance });
    }
    const accs = {};
    raw.forEach((t, i) => {
      const acc = mask(t.accountNum);
      const row = { file: fi + 1, acc, date: t.date, vd: t.valueDate || t.date, amount: t.amount, kind: kindOf(t.label), h: hash(norm(t.label)), bankCat: t.category, bal: bals.length ? bals[i] : undefined, label: t.label };
      rows.push(row);
      const x = (accs[acc] ||= { n: 0, inc: 0, out: 0, min: '9999', max: '0000', bals: {} });
      x.n++; if (t.amount > 0) x.inc += t.amount; else x.out -= t.amount;
      if (t.date < x.min) x.min = t.date; if (t.date > x.max) x.max = t.date;
      if (row.bal != null && row.bal !== '') x.bals[row.bal] = (x.bals[row.bal] || 0) + 1;
    });
    perFile.push({ n: fi + 1, name: f.name, rows: raw.length, skipped: built.skipped, header: a.header, mapping: a.mapping, balanceKind: built.balanceKind, accs });
  }

  // ---- par compte ----
  const accounts = {};
  for (const r of rows) (accounts[r.acc] ||= []).push(r);
  const accReports = Object.entries(accounts).map(([acc, list]) => {
    const min = list.reduce((m, t) => (t.date < m ? t.date : m), '9999'), max = list.reduce((m, t) => (t.date > m ? t.date : m), '0000');
    const months = monthsBetween(min.slice(0, 7), max.slice(0, 7));
    const byMonth = Object.fromEntries(months.map(m => [m, { n: 0, net: 0, inc: 0, out: 0 }]));
    // doublons exacts : une même opération présente dans plusieurs fichiers (chevauchement) → gardée une fois ;
    // dans un même fichier, deux lignes identiques sont de vrais achats en double → gardées
    const firstFile = {}, perFileCount = {};
    for (const t of list) { const k = `${t.date}|${t.amount.toFixed(2)}|${t.h}`; perFileCount[k + '|' + t.file] = (perFileCount[k + '|' + t.file] || 0) + 1; }
    const dedup = list.filter(t => { const k = `${t.date}|${t.amount.toFixed(2)}|${t.h}`; if (firstFile[k] === undefined) firstFile[k] = t.file; return firstFile[k] === t.file; });
    const dupExactCross = list.length - dedup.length;
    const dupExactSame = Object.values(perFileCount).reduce((a, n) => a + (n > 1 ? n - 1 : 0), 0) - 0;
    const looseSeen = {}; let dupProbable = 0;
    for (const t of dedup) {
      const lk = `${t.date}|${t.amount.toFixed(2)}`;
      if (looseSeen[lk] && looseSeen[lk].some(o => o.file !== t.file && o.h !== t.h)) dupProbable++;
      (looseSeen[lk] ||= []).push(t);
    }
    for (const t of dedup) { const b = byMonth[t.date.slice(0, 7)]; b.n++; b.net += t.amount; if (t.amount > 0) b.inc += t.amount; else b.out -= t.amount; }
    const empty = months.filter(m => byMonth[m].n === 0);
    // mois « pauvres » : bien en dessous de l'habitude de CE compte (un livret n'a qu'1 ou 2 opérations par mois)
    const counts = months.map(m => byMonth[m].n).filter(n => n > 0).sort((x, y) => x - y);
    const median = counts.length ? counts[Math.floor(counts.length / 2)] : 0;
    const thin = median >= 8 ? months.filter(m => byMonth[m].n > 0 && byMonth[m].n < median * 0.3) : [];
    // solde « export » le plus fréquent → reconstitution des soldes de fin de mois en remontant
    const balFreq = {}; list.forEach(t => { if (t.bal != null && t.bal !== '') balFreq[t.bal] = (balFreq[t.bal] || 0) + 1; });
    const balVals = Object.entries(balFreq).sort((a, b) => b[1] - a[1]);
    const toNum = v => parseAmount(v);
    let endBalances = null;
    const realEnd = fileEnd[acc] ? Object.fromEntries(Object.entries(fileEnd[acc]).map(([m, e]) => [m, e.bal])) : null;
    if (realEnd) endBalances = realEnd;
    else if (balVals.length) {
      const exportBal = toNum(balVals[0][0]);
      endBalances = {}; let running = exportBal;
      for (let i = months.length - 1; i >= 0; i--) { endBalances[months[i]] = running; running -= byMonth[months[i]].net; }
    }
    // délai entre achat (date d'opération) et débit réel (date de valeur) pour les paiements carte
    const dd = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
    const delays = dedup.filter(t => t.kind === 'CARTE' && t.amount < 0).map(t => dd(t.date, t.vd)).sort((x, y) => x - y);
    const q = p => (delays.length ? delays[Math.min(delays.length - 1, Math.floor(p * delays.length))] : 0);
    const cardDelay = delays.length ? { n: delays.length, median: q(0.5), p90: q(0.9), max: delays[delays.length - 1], late: delays.filter(x => x > 7).length } : null;
    // solde de fin de mois à la date de valeur, en partant du solde le plus récent connu
    let valueEnd = null;
    if (endBalances) {
      const lastM = months[months.length - 1];
      const anchor = endBalances[lastM];
      if (anchor != null) {
        const lastDay = m => { const [y, mo] = m.split('-').map(Number); return `${m}-${String(new Date(y, mo, 0).getDate()).padStart(2, '0')}`; };
        const maxOp = dedup.reduce((m, t) => (t.date > m ? t.date : m), '0000');
        valueEnd = {};
        for (const m of months) {
          const ld = lastDay(m) < maxOp ? lastDay(m) : maxOp;
          // solde valeur(ld) = solde final − ops débitées après ld + ops achetées après maxOp… (toutes les ops sont ≤ maxOp en date d'opération)
          valueEnd[m] = anchor - dedup.filter(t => t.vd > ld).reduce((x, t) => x + t.amount, 0);
        }
      }
    }
    const deferred = list.filter(t => /RELEVE|FACTURE|DIFFERE/.test(norm(t.label)) && /CARTE|CB/.test(norm(t.label))).length;
    const big = [...dedup].sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount)).slice(0, 8);
    return { acc, n: list.length, min, max, months, byMonth, empty, thin, dupExactCross, dupExactSame, dupProbable, balVals, endBalances, realEnd: !!realEnd, cardDelay, valueEnd, deferred, big, files: [...new Set(list.map(t => t.file))] };
  });

  // résumé texte (anonyme) pour l'export
  const S = [];
  S.push(`Fichiers : ${perFile.length}`);
  for (const f of perFile) S.push(`  F${f.n} : ${f.error ? 'ERREUR ' + f.error : `${f.rows} lignes (${f.skipped} ignorées), colonnes : ${(f.header || []).join(' | ')} — solde : ${f.balanceKind || 'aucun'} — comptes : ${Object.entries(f.accs).map(([a, x]) => `${a} ${x.min}→${x.max} (${x.n})`).join(', ')}`}`);
  for (const a of accReports) {
    S.push(`Compte ${a.acc} : ${a.n} lignes, ${a.min} → ${a.max}, fichiers ${a.files.map(x => 'F' + x).join(',')}`);
    S.push(`  doublons exacts entre fichiers ${a.dupExactCross}, dans un même fichier ${a.dupExactSame}, probables ${a.dupProbable} ; mois vides : ${a.empty.join(', ') || 'aucun'} ; mois très pauvres : ${a.thin.join(', ') || 'aucun'} ; lignes « relevé carte » : ${a.deferred}`);
    S.push(`  valeurs colonne Solde : ${a.balVals.slice(0, 5).map(([v, n]) => `${v} ×${n}`).join(', ') || 'aucune'}`);
    if (a.cardDelay) S.push(`  cartes : ${a.cardDelay.n} paiements, délai achat→date de valeur médiane ${a.cardDelay.median} j, 90 % ≤ ${a.cardDelay.p90} j, max ${a.cardDelay.max} j, > 7 j : ${a.cardDelay.late}`);
    for (const m of a.months) S.push(`  ${m} : ${a.byMonth[m].n} op., +${a.byMonth[m].inc.toFixed(2)} / -${a.byMonth[m].out.toFixed(2)} = ${a.byMonth[m].net.toFixed(2)}${a.endBalances && a.endBalances[m] != null ? ` ; solde fin ${a.realEnd ? "colonne" : "reconstitué"} ${a.endBalances[m].toFixed(2)}` : ''}${a.valueEnd ? ` ; à la date de valeur ${a.valueEnd[m].toFixed(2)}` : ''}`);
  }
  return { perFile, accReports, rows, summaryText: S.join('\n') };
}

function Report({ r, onExport }) {
  return (
    <div className="diag">
      <h3>Fichiers</h3>
      {r.perFile.map(f => (
        <div key={f.n} className="ex-row"><span>F{f.n} · {f.error ? <span className="neg">{f.error}</span> : `${f.rows} lignes · ${Object.keys(f.accs).length} compte${Object.keys(f.accs).length > 1 ? 's' : ''} (${Object.keys(f.accs).join(', ')})`}</span>
          <b className="muted">{f.accs && Object.values(f.accs).map(x => `${x.min.slice(5).split('-').reverse().join('/')}/${x.min.slice(2, 4)}→${x.max.slice(5).split('-').reverse().join('/')}/${x.max.slice(2, 4)}`).join(' ')}</b></div>
      ))}
      {r.accReports.length > 1 && <p className="warn">⚠ Tes fichiers contiennent {r.accReports.length} comptes ({r.accReports.map(a => a.acc).join(', ')}). L'import les range chacun dans son propre compte ; s'ils ont été mélangés dans un seul compte avant la version 1.6, annule ces imports (⚙ → Imports) et réimporte.</p>}
      {r.accReports.map(a => {
        const alerts = [];
        if (a.empty.length) alerts.push(`Mois sans aucune opération : ${a.empty.map(monthLabel).join(', ')} → il manque sans doute un export.`);
        if (a.thin.length) alerts.push(`Mois avec très peu d'opérations : ${a.thin.map(monthLabel).join(', ')} → export peut-être incomplet.`);
        if (a.dupExactCross) alerts.push(`${a.dupExactCross} opérations présentes dans plusieurs fichiers (chevauchement) : l'appli les ignore, c'est normal.`);
        if (a.dupExactSame) alerts.push(`${a.dupExactSame} opérations identiques dans un même fichier (même jour, montant et libellé) : souvent de vrais achats en double, ils sont gardés.`);
        if (a.dupProbable) alerts.push(`${a.dupProbable} doublons probables entre fichiers (même jour et montant, libellé différent).`);
        if (a.cardDelay && a.cardDelay.median >= 3) alerts.push(`Les paiements carte sont débités en moyenne ${a.cardDelay.median} jours après l'achat (date de valeur ; 90 % en moins de ${a.cardDelay.p90} j, max ${a.cardDelay.max} j). Le solde réel du compte est donc plus haut que la colonne Solde en cours de mois.`);
        if (a.deferred) alerts.push(`${a.deferred} lignes de type « relevé / facture carte » : si ta carte est à débit différé, le total mensuel et le détail des achats seraient comptés deux fois.`);
        if (a.balVals.length > 1 && !a.realEnd) alerts.push(`La colonne Solde a ${a.balVals.length} valeurs différentes : exports faits à des jours différents, ou solde d'un autre compte.`);
        const vals = a.months.map(m => a.byMonth[m].net);
        const maxAbs = Math.max(1, ...vals.map(Math.abs));
        return (
          <div key={a.acc} className="diag-acc">
            <h3>Compte {a.acc} · {a.n} opérations</h3>
            {alerts.length ? alerts.map((x, i) => <p key={i} className="warn">⚠ {x}</p>) : <p className="pos">✓ Pas d'anomalie évidente dans les fichiers.</p>}
            {a.cardDelay && <p className="muted">Cartes : {a.cardDelay.n} paiements, débités en moyenne <b>{a.cardDelay.median} j</b> après l'achat ({a.cardDelay.late} à plus de 7 jours).</p>}
            <p className="muted">Mouvement net de chaque mois (vraies dates, doublons exacts retirés){a.endBalances ? (a.realEnd ? ', solde fin de mois de la colonne Solde' : ', solde fin de mois reconstitué') : ''}{a.valueEnd ? ' puis à la date de valeur (vrai débit)' : ''}. Compare avec tes souvenirs : le mois où ça décroche est celui qui pose problème.</p>
            {a.months.map(m => {
              const b = a.byMonth[m];
              return (
                <div key={m} className="diag-row">
                  <span>{monthLabel(m).replace(/ 20(\d\d)$/, ' $1')}</span>
                  <div className="bar"><i style={{ width: (Math.abs(b.net) / maxAbs) * 100 + '%', background: b.net >= 0 ? 'var(--pos)' : 'var(--neg)' }} /></div>
                  <b className={b.net >= 0 ? 'pos' : 'neg'}>{b.net >= 0 ? '+' : ''}{fmt(b.net)}</b>
                  {a.endBalances && a.endBalances[m] != null && <em>{fmt(a.endBalances[m])}</em>}
                  {a.valueEnd && <em title="à la date de valeur">{fmt(a.valueEnd[m])}</em>}
                </div>
              );
            })}
            <p className="muted">Plus gros mouvements : {a.big.map(t => `${t.date.slice(8)}/${t.date.slice(5, 7)}/${t.date.slice(2, 4)} ${t.kind} ${fmt(t.amount)}`).join(' · ')}</p>
          </div>
        );
      })}
      <button className="primary" onClick={onExport}>Exporter le diagnostic anonymisé</button>
      <p className="muted">Le fichier ne contient ni libellé, ni nom, ni IBAN, ni n° de compte complet : seulement dates, montants, type (CARTE, VIR, PRLV…), une empreinte du libellé et la catégorie Boursorama. Tu peux l'ouvrir pour vérifier avant de me l'envoyer.</p>
    </div>
  );
}
