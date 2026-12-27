import { Capacitor } from '@capacitor/core';
import { Filesystem, Directory, Encoding } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';

// Retour de la coque native « légère » (APK compilé sans Gradle) après « Enregistrer sous »
let saveResolve = null;
if (typeof window !== 'undefined') window.__nativeSaved = (ok, msg) => { saveResolve?.({ ok, msg }); saveResolve = null; };

// Enregistre un fichier :
//  - coque native légère → fenêtre « Enregistrer sous » d'Android (choix du dossier)
//  - Capacitor → feuille de partage (Drive, mail, Fichiers…)
//  - navigateur → téléchargement
export async function saveFile(name, content, mime = 'text/plain') {
  if (window.MonBudgetNative?.saveFile) {
    const r = await new Promise(res => { saveResolve = res; window.MonBudgetNative.saveFile(name, content, mime); });
    if (!r.ok && r.msg) throw new Error(r.msg);
    return r.ok;
  }
  if (Capacitor.isNativePlatform()) {
    const res = await Filesystem.writeFile({ path: name, data: content, directory: Directory.Cache, encoding: Encoding.UTF8 });
    await Share.share({ title: name, url: res.uri, dialogTitle: 'Enregistrer ou envoyer ' + name });
    return true;
  }
  const blob = new Blob([content], { type: mime + ';charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  return true;
}

export function toCSV(transactions) {
  const esc = v => {
    const s = String(v ?? '');
    return /[;"\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const lines = ['Date;Libellé;Montant;Type;Catégorie;Note'];
  for (const t of [...transactions].sort((a, b) => a.date.localeCompare(b.date))) {
    const [y, m, d] = t.date.split('-');
    lines.push([`${d}/${m}/${y}`, t.label, t.amount.toFixed(2).replace('.', ','), t.amount >= 0 ? 'Entrée' : 'Sortie', t.category, t.note || ''].map(esc).join(';'));
  }
  return '﻿' + lines.join('\r\n'); // BOM pour qu'Excel lise bien les accents
}
