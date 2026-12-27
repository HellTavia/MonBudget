import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { parseAmount, parseDate, analyzeText, buildTransactions } from './parser.js';

const A = [['1 234,56', 1234.56], ['-12.50', -12.5], ['12,50 €', 12.5], ['1.234,56', 1234.56], ['(12,00)', -12], ['+45', 45], ['1,234.56', 1234.56], ['-1 000,00', -1000], ['45,20-', -45.2], ['abc', NaN], ['', NaN]];
for (const [i, o] of A) Number.isNaN(o) ? assert.ok(Number.isNaN(parseAmount(i)), i) : assert.equal(parseAmount(i), o, i);

const D = [['03/11/2026', '2026-11-03'], ['2026-11-03', '2026-11-03'], ['3.11.26', '2026-11-03'], ['03 nov. 2026', '2026-11-03'], ['12 août 2026', '2026-08-12'], ['20261103', '2026-11-03'], ['11/23/2026', '2026-11-23']];
for (const [i, o] of D) assert.equal(parseDate(i), o, i);

// Export type banque française : lignes d'intro, débit/crédit séparés, point-virgule
const bank = `Numéro de compte;12345678
Solde au 31/10/2026;1 520,30

Date opération;Date valeur;Libellé;Débit;Crédit
01/10/2026;01/10/2026;VIR SALAIRE OCTOBRE;;2 150,00
02/10/2026;03/10/2026;CB CARREFOUR 01/10;-54,20;
05/10/2026;05/10/2026;"PRLV EDF; contrat 123";89,00;
`;
let a = analyzeText(bank);
assert.equal(a.mode, 'table'); assert.equal(a.separator, ';');
assert.deepEqual(a.mapping, { date: 0, label: 2, amount: -1, debit: 3, credit: 4, category: -1, kind: -1, balance: -1, account: -1, accountName: -1, opType: -1, valueDate: 1 });
let { transactions: t } = buildTransactions(a.rows, a.mapping);
assert.deepEqual(t.map(x => x.amount), [2150, -54.2, -89]);
assert.equal(t[2].label, 'PRLV EDF; contrat 123');

// CSV anglais, virgule, une colonne montant signé
const en = `Date,Description,Amount,Category
2026-10-01,Salary,2500.00,Income
2026-10-03,"Rent, October",-800.00,Housing
`;
a = analyzeText(en);
assert.equal(a.separator, ',');
t = buildTransactions(a.rows, a.mapping).transactions;
assert.deepEqual(t.map(x => [x.amount, x.category]), [[2500, 'Income'], [-800, 'Housing']]);

// Sans en-tête
a = analyzeText(`01/10/2026;Boulangerie;-3,20\n02/10/2026;Remboursement;15,00\n`);
t = buildTransactions(a.rows, a.mapping).transactions;
assert.deepEqual(t.map(x => [x.label, x.amount]), [['Boulangerie', -3.2], ['Remboursement', 15]]);

// TXT libre
a = analyzeText(`Mes dépenses\n12/10/2026 Courses Carrefour -45,20\n13/10/2026 Prime de Noël +150 €\nligne bidon\n`);
assert.equal(a.mode, 'free');
assert.deepEqual(a.transactions.map(x => [x.label, x.amount]), [['Courses Carrefour', -45.2], ['Prime de Noël', 150]]);

a = analyzeText(`04/11/2026 Boulangerie -4,30\n05/11/2026 Essence Total -55,00\n06/11/2026 Vente Leboncoin +40,00\n`);
assert.equal(a.mode, 'free');
assert.deepEqual(a.transactions.map(x => x.amount), [-4.3, -55, 40]);

// Fichier budget : sans date, colonne Type avec montants positifs
a = analyzeText(`Type;Libellé;Montant;Catégorie\nEntrée;Salaire;2100;Revenus\nSortie;Loyer;650;Logement\nSortie;Courses;400;\n`);
assert.equal(a.mapping.kind, 0); assert.equal(a.mapping.date, -1);
t = buildTransactions(a.rows, a.mapping, { noDate: true }).transactions;
assert.deepEqual(t.map(x => [x.label, x.amount, x.date]), [['Salaire', 2100, null], ['Loyer', -650, null], ['Courses', -400, null]]);

// Boursorama : libellés sur plusieurs lignes entre guillemets, en-têtes en anglais
const bourso = readFileSync(new URL('../exemples/boursorama.csv', import.meta.url), 'utf8');
a = analyzeText(bourso);
assert.equal(a.rows.length, 4);
t = buildTransactions(a.rows, a.mapping).transactions;
assert.deepEqual(t.map(x => x.amount), [-23.4, -88.09, 2150, -19.99]);
assert.equal(t[1].label, 'CARTE 01/10/26 BOUTIQUE.COM CB*1234');
assert.equal(t[1].category, 'Achats en ligne');

// Boursorama en français, en-tête de montant non reconnu + colonne Solde à droite
const bfr = `Date Opération;Date Valeur;Libellé;Catégorie;Catégorie parente;Opé.;Commentaire;N° de compte;Nom du compte;Solde;Pointée
2026-10-29;2026-10-29;"CARTE 28/10/26 LIDL
CB*1234";"Alimentation";"Vie quotidienne";-42,10;;00012345678;BoursoBank;1200.00;Non
2026-10-28;2026-10-28;"VIR INST RECU";"Virements reçus";"Revenus";250,00;;00012345678;BoursoBank;1242.10;Non
2026-10-27;2026-10-27;"PRLV SEPA FREE";"Téléphone";"Logement";-19,99;;00012345678;BoursoBank;992.10;Non
2026-10-26;2026-10-26;"CARTE 25/10/26 SNCF";"Transports";"Transport";-35,00;;00012345678;BoursoBank;1012.09;Oui
`;
a = analyzeText(bfr);
assert.equal(a.mapping.amount, 5, 'montant = colonne 6, pas le solde');
assert.equal(a.mapping.balance, 9);
assert.equal(a.mapping.account, 7); assert.equal(a.mapping.accountName, 8);
t = buildTransactions(a.rows, a.mapping).transactions;
assert.deepEqual(t.map(x => x.amount), [-42.1, 250, -19.99, -35]);
// même fichier avec un en-tête « Montant » : toujours bon
a = analyzeText(bfr.replace('Opé.', 'Montant'));
assert.equal(a.mapping.amount, 5);
// pas de colonne solde, en-tête inconnu : colonne décimale la plus à gauche, pas le n° de compte
a = analyzeText(bfr.replace(/;Solde;Pointée|;-?[\d.]+;(Non|Oui)$/gm, ''));
assert.equal(a.mapping.amount, 5);

// Solde Boursorama = solde du compte à l'export, identique sur chaque ligne
a = analyzeText(`Date Opération;Libellé;Montant;N° de compte;Solde\n2026-10-29;A;-10,00;0004;-50.00\n2026-10-28;B;-20,00;0004;-50.00\n2026-10-27;C;5,00;0004;-50.00\n`);
let bt = buildTransactions(a.rows, a.mapping);
assert.equal(bt.balanceKind, 'export');
assert.deepEqual(bt.exportBalances['0004'], { value: -50.00, date: '2026-10-29' });
assert.ok(bt.transactions.every(t => t.balance === undefined));
// vrai solde courant : conservé
a = analyzeText(`Date;Libellé;Montant;Solde\n2026-10-01;A;-10,00;90,00\n2026-10-02;B;-20,00;70,00\n2026-10-03;C;5,00;75,00\n`);
bt = buildTransactions(a.rows, a.mapping);
assert.equal(bt.balanceKind, 'running'); assert.equal(bt.transactions[2].balance, 75);

// Boursorama (export français) : DEUX colonnes « Solde » — la 1re est le montant, la 2e le solde de fin de journée
const bfr2 = `Date Opération;Date Valeur;Libellé;Libellé Suggéré;Catégorie;Catégorie Parente;Solde;Commentaire;Numéro Compte;Libellé Compte;Solde;Pointage
2026-11-03;2026-11-03;"VIR INST MR X";"";"Virements émis";"Virements";-10,00;;00012345678;BoursoBank;1188.20;Non
2026-11-03;2026-11-03;"PRLV SEPA FREE";"";"Vie Quotidienne - Autres";"x";-4,80;;00012345678;BoursoBank;1188.20;Non
2026-11-02;2026-11-02;"VIR INST MR X";"";"Virements émis";"Virements";-650,00;;00012345678;BoursoBank;1203.00;Non
2026-11-02;2026-11-02;"CARTE 31/10/26 LIDL";"";"Alimentation";"x";-60,00;;00012345678;BoursoBank;1203.00;Non
2026-10-29;2026-10-29;"VIR SEPA EMPLOYEUR";"";"Virements reçus";"Virements";2 100,00;;00012345678;BoursoBank;1913.00;Non
2026-10-29;2026-10-29;"VIR INST MR X";"";"Virements émis";"Virements";-87,00;;00012345678;BoursoBank;1913.00;Non
2026-10-28;2026-10-28;"CARTE 27/10/26 TOTAL";"";"Carburant";"x";-3,99;;00012345678;BoursoBank;-100.00;Non
2026-10-27;2026-10-27;"CARTE 26/10/26 LIDL";"";"Alimentation";"x";-20,00;;00012345678;BoursoBank;-96.01;Non
`;
a = analyzeText(bfr2);
assert.equal(a.mapping.amount, 6, 'le 1er « Solde » est le montant');
assert.equal(a.mapping.balance, 10, 'le 2e « Solde » est le solde du jour');
assert.equal(a.mapping.account, 8);
bt = buildTransactions(a.rows, a.mapping);
assert.deepEqual(bt.transactions.map(x => x.amount), [-10, -4.8, -650, -60, 2100, -87, -3.99, -20]);
assert.equal(bt.balanceKind, 'running');
assert.equal(bt.transactions[0].balance, 1188.2);
assert.equal(bt.transactions[0].accountNum, '00012345678');

// Caisse d'Épargne / Banque Populaire : Débit/Crédit, type d'opération, pas de n° ni de solde
const ce = `Date de comptabilisation;Libelle simplifie;Libelle operation;Reference;Informations complementaires;Type operation;Categorie;Sous categorie;Debit;Credit;Date operation;Date de valeur;Pointage operation
29/10/2026;M JEAN X;VIR SEPA M JEAN X;REF1;;Virement;A categoriser - rentree d'argent;A categoriser;;+87,00;29/10/2026;29/10/2026;0
05/10/2026;DEBIT MENSUEL CARTE;DEBIT MENSUEL CARTE 4970XXXX;REF2;;Carte;Transaction exclue;Transaction exclue;-600,00;;05/10/2026;05/10/2026;0
15/10/2026;COTISATION;COTIS CARTE;REF3;;Prelevement;Banque et assurances;Frais;-9,40;;15/10/2026;15/10/2026;0
`;
a = analyzeText(ce);
assert.equal(a.mapping.date, 10); assert.equal(a.mapping.debit, 8); assert.equal(a.mapping.credit, 9); assert.equal(a.mapping.opType, 5);
bt = buildTransactions(a.rows, a.mapping);
assert.deepEqual(bt.transactions.map(x => [x.label, x.amount]), [['VIR M JEAN X', 87], ['DEBIT MENSUEL CARTE', -600], ['PRLV COTISATION', -9.4]]);

console.log('Tous les tests du parseur passent ✔');
