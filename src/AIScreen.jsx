import { useMemo, useState } from 'react';
import { predict, ollamaModels, ollamaClassify, ollamaAnalyze, monthSummary, resolveEngine, PHONE_URL } from './ai.js';
import { fmt, monthLabel, budgetMonth } from './store.js';

export default function AIScreen({ state, setState, model, month, notify }) {
  const ai = state.ai;
  const setAI = patch => setState(s => ({ ...s, ai: { ...s.ai, ...patch } }));
  const [models, setModels] = useState([]);
  const [status, setStatus] = useState('');
  const [phoneModels, setPhoneModels] = useState([]);
  const [phoneStatus, setPhoneStatus] = useState('');
  const ready = (ai.where !== 'phone' && ai.model) || (ai.where !== 'pc' && ai.phoneEnabled);
  const [busy, setBusy] = useState('');
  const [review, setReview] = useState(null); // { source, items: [{t, category, reason, conf, on}] }
  const [scope, setScope] = useState('divers');
  const [analysis, setAnalysis] = useState('');
  const [question, setQuestion] = useState('');

  const targets = useMemo(() => state.transactions.filter(t =>
    scope === 'divers' ? t.category === 'Divers' && !t.manualCat
      : scope === 'month' ? budgetMonth(t, state) === month && !t.manualCat
        : !t.manualCat), [state.transactions, scope, month]);
  const catNames = state.categories.map(c => c.name);
  const nCats = model ? Object.keys(model.cats).length : 0;

  const test = async () => {
    setStatus('Connexion…');
    try {
      const list = await ollamaModels(ai.url);
      setModels(list);
      if (!list.length) setStatus('Connecté, mais aucun modèle installé. Sur le PC : ollama pull qwen2.5:7b');
      else { setStatus(`Connecté ✔ ${list.length} modèle(s) disponible(s)`); if (!ai.model || !list.includes(ai.model)) setAI({ model: pickModel(list) }); }
    } catch (e) { setStatus('Échec : ' + (e.message || e) + ' — vérifie l\'adresse, que le PC est allumé et que Ollama écoute sur le réseau (voir aide).'); }
  };

  const testPhone = async () => {
    setPhoneStatus('Connexion à IA Locale…');
    try {
      const list = await ollamaModels(ai.phoneUrl || PHONE_URL, 4000);
      setPhoneModels(list);
      if (!list.length) setPhoneStatus('IA Locale répond, mais aucun modèle n\'est téléchargé sur le téléphone.');
      else { setPhoneStatus(`IA Locale ✔ ${list.length} modèle(s) sur le téléphone`); if (ai.phoneModel && !list.includes(ai.phoneModel)) setAI({ phoneModel: '' }); }
    } catch { setPhoneStatus("IA Locale ne répond pas. Dans IA Locale → Réglages → « Partager avec les autres applis », coche « Activer le serveur local »."); }
  };
  // exécute une tâche IA sur le moteur choisi (PC, ou téléphone si le PC ne répond pas)
  const withEngine = async (label, fn) => {
    setBusy('Recherche de l\'IA (PC puis téléphone)…');
    try {
      const engine = await resolveEngine(ai);
      setBusy(`${label} · ${engine.label}${engine.kind === 'phone' ? ' (plus lent sur le téléphone)' : ''}`);
      return await fn(engine);
    } catch (e) { notify(e.message || String(e)); }
    finally { setBusy(''); }
  };

  const localSuggest = () => {
    const items = targets.map(t => ({ t, p: predict(model, t.label, t.amount) }))
      .filter(x => x.p && x.p.category !== x.t.category && x.p.confidence >= 0.4)
      .map(x => ({ t: x.t, category: x.p.category, conf: x.p.confidence, reason: '', on: x.p.confidence >= 0.6 }));
    if (!items.length) return notify('Aucune suggestion : classe quelques opérations à la main pour que l\'appli apprenne.');
    setReview({ source: 'Apprentissage local', items });
  };

  const ollamaSuggest = async () => {
    if (!ready) return notify("Configure d'abord le PC ou IA Locale ci-dessous.");
    if (!targets.length) return notify('Aucune opération à classer.');
    await withEngine('Classement', async engine => {
      const res = await ollamaClassify(engine, targets, state.categories, (n, tot) => setBusy(`Classement ${n}/${tot} · ${engine.label}`));
      const byId = Object.fromEntries(targets.map(t => [t.id, t]));
      const items = res.filter(r => byId[r.id] && r.category !== byId[r.id].category).map(r => ({ t: byId[r.id], category: r.category, reason: r.reason, on: true }));
      if (!items.length) notify("L'IA garde les catégories actuelles.");
      else setReview({ source: engine.label, items });
    });
  };

  const analyze = async q => {
    if (!ready) return notify("Configure d'abord le PC ou IA Locale ci-dessous.");
    setAnalysis('');
    await withEngine('Analyse en cours', async engine => setAnalysis(await ollamaAnalyze(engine, monthSummary(state, month), q)));
  };

  const apply = () => {
    const ch = Object.fromEntries(review.items.filter(i => i.on).map(i => [i.t.id, i.category]));
    const n = Object.keys(ch).length;
    setState(s => ({ ...s, transactions: s.transactions.map(t => (ch[t.id] ? { ...t, category: ch[t.id], manualCat: true } : t)) }));
    setReview(null);
    notify(`${n} opération${n > 1 ? 's' : ''} reclassée${n > 1 ? 's' : ''}`);
  };

  if (review) {
    const on = review.items.filter(i => i.on).length;
    return (
      <section className="card">
        <h2>Suggestions — {review.source}</h2>
        <p className="muted">Coche celles à appliquer, ou change la catégorie proposée. Les choix validés servent ensuite à l'apprentissage.</p>
        <div className="row">
          <button onClick={() => setReview(r => ({ ...r, items: r.items.map(i => ({ ...i, on: true })) }))}>Tout cocher</button>
          <button onClick={() => setReview(r => ({ ...r, items: r.items.map(i => ({ ...i, on: false })) }))}>Tout décocher</button>
        </div>
        <div className="preview">
          {review.items.map((it, k) => (
            <div key={it.t.id} className={'sg' + (it.on ? '' : ' off')}>
              <input type="checkbox" checked={it.on} onChange={e => setReview(r => ({ ...r, items: r.items.map((x, j) => (j === k ? { ...x, on: e.target.checked } : x)) }))} />
              <span className="sg-main"><b>{it.t.label}</b><small>{fmt(it.t.amount)} · {it.t.category} →{it.conf ? ` ${Math.round(it.conf * 100)} %` : ''}{it.reason ? ' · ' + it.reason : ''}</small></span>
              <select value={it.category} onChange={e => setReview(r => ({ ...r, items: r.items.map((x, j) => (j === k ? { ...x, category: e.target.value, on: true } : x)) }))}>
                {catNames.map(c => <option key={c}>{c}</option>)}
              </select>
            </div>
          ))}
        </div>
        <div className="actions">
          <button onClick={() => setReview(null)}>Annuler</button>
          <button className="primary" disabled={!on} onClick={apply}>Appliquer ({on})</button>
        </div>
      </section>
    );
  }

  return (
    <>
      {busy && <div className="busy card"><span className="spin" />{busy}</div>}

      <section className="card">
        <h2>Quelles opérations classer ?</h2>
        <div className="seg">
          {[['divers', 'Divers'], ['month', 'Ce mois'], ['all', 'Toutes']].map(([k, l]) => <button key={k} className={scope === k ? 'on' : ''} onClick={() => setScope(k)}>{l}</button>)}
        </div>
        <p className="muted">{targets.length} opération{targets.length > 1 ? 's' : ''} concernée{targets.length > 1 ? 's' : ''} (celles classées à la main ne sont jamais touchées).</p>
      </section>

      <section className="card">
        <h2>🧠 Apprentissage local</h2>
        <p className="muted">Fonctionne hors ligne, directement sur le téléphone. L'appli apprend de tes opérations déjà classées : plus tu corriges, plus elle devine juste.</p>
        <p><b>{model?.docs ? `Appris sur ${Math.round(state.transactions.filter(t => t.category && (t.category !== 'Divers' || t.manualCat)).length)} opérations, ${nCats} catégories, ${model.vocabSize} mots.` : 'Rien appris pour l\'instant.'}</b></p>
        <label className="check"><input type="checkbox" checked={ai.learn} onChange={e => setAI({ learn: e.target.checked })} /> Utiliser l'apprentissage à l'import et à la saisie</label>
        <button className="primary" disabled={!model?.docs || !targets.length} onClick={localSuggest}>Proposer des catégories</button>
      </section>

      <section className="card">
        <h2>💻 IA sur ton PC (Ollama)</h2>
        <p className="muted">Un vrai modèle de langage qui tourne sur ton PC (même moteur que l'appli IA Locale). Les données restent sur ton réseau.</p>
        <label>Adresse d'Ollama<input value={ai.url} onChange={e => setAI({ url: e.target.value.trim() })} placeholder="http://192.168.1.10:11434" autoCapitalize="off" autoCorrect="off" /></label>
        <button onClick={test}>Tester la connexion</button>
        {status && <p className="muted">{status}</p>}
        {(models.length > 0 || ai.model) && (
          <label>Modèle
            <select value={ai.model} onChange={e => setAI({ model: e.target.value })}>
              {!models.includes(ai.model) && ai.model && <option>{ai.model}</option>}
              {models.map(m => <option key={m}>{m}</option>)}
            </select>
          </label>
        )}
      </section>

      <section className="card">
        <h2>📱 IA Locale sur ce téléphone</h2>
        <p className="muted">Quand le PC n'est pas joignable, Mon Budget peut utiliser le modèle Qwen déjà téléchargé par l'appli <b>IA Locale</b>, sans rien retélécharger. Dans IA Locale : Réglages → « Partager avec les autres applis » → <b>Activer le serveur local</b>.</p>
        <label className="check"><input type="checkbox" checked={!!ai.phoneEnabled} onChange={e => setAI({ phoneEnabled: e.target.checked })} /> Utiliser IA Locale quand le PC ne répond pas</label>
        <button onClick={testPhone}>Tester IA Locale</button>
        {phoneStatus && <p className="muted">{phoneStatus}</p>}
        {phoneModels.length > 0 && (
          <label>Modèle du téléphone
            <select value={ai.phoneModel || ''} onChange={e => setAI({ phoneModel: e.target.value })}>
              <option value="">Celui choisi dans IA Locale (Chat)</option>
              {phoneModels.map(m => <option key={m} value={m}>{m.replace(/\.gguf$/i, '')}</option>)}
            </select>
          </label>
        )}
        <label>Où faire tourner l'IA
          <div className="seg">
            {[['auto', 'Auto'], ['pc', 'PC'], ['phone', 'Téléphone']].map(([k, l]) => <button key={k} className={(ai.where || 'auto') === k ? 'on' : ''} onClick={() => setAI({ where: k })}>{l}</button>)}
          </div>
        </label>
        <p className="muted">Auto : le PC s'il répond (rapide), sinon le téléphone (plus lent : compte 1 à 2 minutes par paquet de 12 opérations, garde l'écran allumé).</p>
      </section>

      <section className="card">
        <button className="primary" disabled={!ready || !!busy || !targets.length} onClick={ollamaSuggest}>Classer avec l'IA ({targets.length})</button>
      </section>

      <section className="card">
        <h2>📊 Analyse de {monthLabel(month)}</h2>
        <p className="muted">L'IA reçoit un résumé chiffré du mois (totaux par catégorie, plus gros postes, comparaison avec le mois d'avant), pas tout ton historique.</p>
        <button className="primary" disabled={!ready || !!busy} onClick={() => analyze('')}>Analyser mes dépenses</button>
        <div className="cat-row">
          <input className="grow" value={question} onChange={e => setQuestion(e.target.value)} placeholder="ou pose une question : « où puis-je économiser 100 € ? »" />
          <button disabled={!ready || !!busy || !question.trim()} onClick={() => analyze(question)}>Demander</button>
        </div>
        {analysis && <div className="analysis">{analysis}</div>}
      </section>

      <details className="card help">
        <summary>Aide : rendre Ollama joignable depuis le téléphone</summary>
        <ol>
          <li>Sur le PC, installe un modèle : <code>ollama pull qwen2.5:7b</code> (bon en français, tient dans 12 Go de VRAM). Plus léger : <code>qwen2.5:3b</code> ou <code>llama3.2:3b</code>.</li>
          <li>Fais écouter Ollama sur le réseau : variable d'environnement Windows <code>OLLAMA_HOST=0.0.0.0</code>, puis redémarre Ollama.</li>
          <li>Autorise le port <code>11434</code> dans le pare-feu Windows (réseau privé).</li>
          <li>Ici, mets l'adresse IP locale du PC : <code>http://192.168.x.x:11434</code>. Hors de chez toi, ça marche aussi à travers ton VPN maison.</li>
          <li>Sans PC : active le serveur local dans l'appli IA Locale du téléphone (voir la carte « IA Locale sur ce téléphone »).</li>
          <li>Version navigateur seulement : ajoute <code>OLLAMA_ORIGINS=*</code> (inutile dans l'APK).</li>
        </ol>
      </details>
    </>
  );
}

function pickModel(list) {
  const pref = ['qwen2.5:7b', 'qwen2.5', 'qwen3', 'mistral', 'llama3.1', 'gemma', 'llama3.2'];
  for (const p of pref) { const m = list.find(x => x.startsWith(p) && !/coder|embed/.test(x)); if (m) return m; }
  return list.find(x => !/embed/.test(x)) || list[0];
}
