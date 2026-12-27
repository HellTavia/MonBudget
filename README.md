# Mon Budget

Appli Android libre (GPL v3) pour suivre son budget à partir des relevés de sa banque (CSV, TXT ou PDF), sur un ou plusieurs comptes. Tout reste sur le téléphone : pas de compte, pas de serveur, rien n'est envoyé sur Internet.

## Pourquoi cette appli

Le solde affiché par la banque ne répond pas à la vraie question : **combien
reste-t-il jusqu'à la paie ?** Il ignore les paiements carte pas encore débités, le
découvert repris du mois d'avant, la carte à débit différé, les virements entre ses
propres comptes et les frais avancés pour l'employeur. Les applis qui font ce calcul
demandent en général les identifiants bancaires ou envoient les données en ligne.

Mon Budget part des fichiers que toute banque permet d'exporter, fait ce calcul **sur
le téléphone**, et montre le détail pour qu'on puisse le vérifier.

## Comment ça marche

```
Fichiers de la banque (CSV, TXT, PDF)
   → lecture et détection du format      src/parser.js, src/pdfimport.js
   → suppression des doublons
   → classement par règles et mots-clés
   → rattachement au bon mois            src/store.js (paie, débit différé, virements)
   → Bilan : « il te reste vraiment… »
```

1. Tu exportes le fichier de chaque compte et tu le donnes à l'appli.
2. Elle reconnaît le format, écarte ce qui a déjà été importé et classe les opérations.
3. Elle rattache la paie et le débit de carte différé au mois qu'ils concernent, et
   met de côté les virements entre tes comptes.
4. Elle compare son résultat au solde donné par la banque et signale un écart.

Tout est stocké dans le téléphone. L'IA est facultative et reste sur ton réseau local.

## Ce que fait l'appli

### Bilan
- **Où j'en suis** : le disponible réel de tous tes comptes, paiements carte en attente déduits. Pour un mois passé, c'est le solde **la veille de la paie**, ta vraie fin de mois.
- **Mon budget du mois** : argent du mois, dépenses, et « Il te reste vraiment jusqu'à la paie ». Ce dernier chiffre compte le découvert repris du mois précédent.
- Graphique du **solde avant la paie** sur 6 mois, sorties par catégorie, entrées et sorties de chaque mois, plus grosses dépenses.
- **Vérifier les chiffres** (en bas de l'écran) : report du mois précédent, détail des décalages (paie, carte à débit différé, virements entre comptes) et contrôle par rapport au solde donné par la banque.

### Import
- **Assistant « Import du mois »**, en 3 étapes :
  1. importer le fichier de chaque compte ;
  2. saisir les paiements carte en attente ;
  3. vérifier le disponible.
- CSV et TXT détectés automatiquement :
  - séparateur et encodage (UTF-8 ou Windows-1252) ;
  - montants « 1 234,56 », colonnes Débit/Crédit, dates de valeur, libellés sur plusieurs lignes ;
  - lignes d'en-tête ignorées.
- Formats reconnus :
  - exports Boursorama, ancien (anglais) et nouveau (français, avec les deux colonnes « Solde ») ;
  - exports Caisse d'Épargne / Banque Populaire ;
  - relevés PDF « texte » et **relevés scannés** (reconnaissance de texte sur le téléphone, hors ligne).
- **Doublons** gérés par comptage : on peut réimporter des périodes qui se chevauchent sans rien compter deux fois. Chaque import peut être annulé.
- Le compte est choisi automatiquement grâce au n° de compte du fichier, ou au format du fichier si le n° est absent.

### Plusieurs comptes
- Vue « Tous les comptes » ou un seul compte.
- **Virements entre tes comptes** détectés (−X d'un côté, +X de l'autre à 4 jours près) et mis **hors budget**, des deux côtés.
- Solde de chaque compte :
  - recalé sur la colonne Solde du fichier quand elle existe ;
  - sinon sur le solde du jour que tu saisis.
- **Empreintes / paiements carte en attente** : montant à saisir à chaque export. Ces paiements sont déjà déduits du solde « disponible » de la banque, mais pas encore dans le fichier.
- **Découvert autorisé** : si le solde recalculé passe en dessous, l'appli signale qu'il manque des opérations dans le fichier.
- **Solde connu à une date** (lu sur un relevé) : recale tous les soldes d'avant cette date.

### Paie, carte à débit différé, frais pro
- **Paie de fin de mois** comptée pour le mois suivant. Elle est reconnue au nom de l'employeur, au-dessus d'un seuil réglable.
- **Carte à débit différé** détectée toute seule (« débit mensuel carte » du début de mois) :
  - le débit est compté dans le mois des achats ;
  - il est déduit du disponible du mois précédent ;
  - une case permet de désactiver la déduction pour un débit précis.

  Si la carte repasse en débit immédiat, il n'y a rien à changer.
- **Frais pro** (avances et remboursements de l'employeur) : catégorie **hors budget**, avec classement automatique (nom de l'employeur sous le seuil de paie, mots-clés VTC / hôtel…).
- **Enveloppe Frais pro** : ce que ton employeur te doit (avances − remboursements, tous comptes).
- **Séparer une partie d'une opération** : par exemple, la part frais pro d'un débit carte mensuel. On peut saisir plusieurs tickets (« 12,50 + 34 ») et l'appli propose le montant d'après les remboursements reçus.

### Catégories
- Règles par mot-clé, catégories de la banque reprises, apprentissage local sur tes opérations déjà classées.
- **Trier le « Divers »** et **Trier mes virements** : regroupement par commerçant ou par personne. Un geste classe tout le groupe et crée une règle pour les prochains imports.
- Catégories **hors budget** (virements internes, frais pro, prêts…) : elles ne comptent ni en entrées ni en sorties.
- Budgets mensuels par catégorie.

### Prévu
Budget prévisionnel par mois (import d'un fichier ou saisie), comparé au réel.

### IA locale (facultative)
- Apprentissage hors ligne sur le téléphone.
- Ollama sur un PC du réseau local, ou le modèle déjà téléchargé par l'appli « IA Locale » sur le téléphone (serveur local 127.0.0.1:11434).
- Seuls des résumés chiffrés sont envoyés, et uniquement sur ton réseau local.

### Données
- Export CSV, sauvegarde et restauration complètes en JSON, tout effacer.
- **Diagnostic anonymisé** des fichiers. On peut le partager pour obtenir de l'aide : il ne contient aucun libellé, aucun nom, aucun IBAN ni aucun n° de compte complet.

## Utilisation conseillée, chaque mois
1. Exporte le CSV de chaque compte **le même jour**, et note les paiements carte en attente affichés par ta banque à ce moment-là.
2. Onglet **Importer** → assistant « Import du mois » : importe les fichiers, puis **remplace** les montants en attente (0 s'il n'y en a plus).
3. Vérifie que le disponible affiché est égal à celui de tes applis bancaires.
4. Trie les nouveaux « Divers » et virements si l'appli te le propose.

## Format conseillé pour un fichier fait main
```
Date;Libellé;Montant;Catégorie
01/11/2026;Salaire;2100,00;Revenus
02/11/2026;Loyer;-650,00;Logement
```
Montant positif = entrée, montant négatif = sortie. La colonne Catégorie est facultative.

Fichier de budget prévu (sans date) :
```
Type;Libellé;Montant;Catégorie
Entrée;Salaire;2100,00;Revenus
Sortie;Loyer;650,00;Logement
```

## Construire l'APK

### Windows (Capacitor + Android Studio)
Double-clique sur **`construire-apk.bat`** : `MonBudget.apk` apparaît à la racine. Il faut Node.js et Android Studio.

Pour le faire à la main :
```
npm install && npm run build && npx cap sync android
```
puis ouvre le dossier `android` dans Android Studio.

### Linux, sans Gradle ni Android Studio
```
sudo apt install openjdk-17-jdk aapt apksigner zipalign dalvik-exchange android-sdk-platform-23 nodejs npm
npm install
```
Tu obtiens `MonBudget-<version>.apk`, signé avec ta clé. Choisis un mot de passe dans `KS_PASS` ; au premier lancement, le script crée `monbudget.keystore`. Sauvegarde ce fichier hors du dépôt : il faut la même clé pour installer une mise à jour par-dessus.
```
KS_PASS='ton-mot-de-passe' ./build-apk.sh
KEYSTORE=/chemin/cle.jks KS_PASS='ton-mot-de-passe' ./build-apk.sh   # clé existante
```

### Tester
- Dans le navigateur : `npm run dev`
- Tests du lecteur de fichiers : `npm test`

## Structure
- `src/parser.js` : lecture CSV / TXT (formats de banques, colonnes, montants, dates, soldes).
- `src/pdfimport.js` : lecture des relevés PDF.
- `src/files.js` : enregistrement des fichiers exportés (sauvegarde, CSV).
- `src/store.js` : données, catégories, paie, débit différé, frais pro, virements entre comptes, soldes.
- `src/App.jsx` : écrans (Bilan, Opérations, Réglages, tris).
- `src/Importer.jsx` : import et aperçu.
- `src/PlanScreen.jsx` : onglet Prévu.
- `src/AIScreen.jsx`, `src/ai.js` : IA locale.
- `src/Diagnostic.jsx` : diagnostic anonymisé.
- `native/` : petite coquille Android (WebView), utilisée par `build-apk.sh`.
- `android/` : projet Capacitor, utilisé par `construire-apk.bat`.
- `exemples/` : fichiers d'exemple **fictifs**, pour tester.

## Licence
GPL v3, texte complet dans [LICENSE](LICENSE).
