import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { extractPdfLines, parseStatementLines } from './pdfimport.js';
const pdfjs = createRequire(import.meta.url)('pdfjs-dist/legacy/build/pdf.js');

const read = async f => parseStatementLines(await extractPdfLines(new Uint8Array(readFileSync(new URL('../exemples/' + f, import.meta.url))), pdfjs));

let r = await read('releve-banque.pdf');
assert.ok(r.hasColumns);
assert.deepEqual(r.transactions.map(t => t.amount), [2150, -54.2, -650, -89, -61.35, -13.49, -38.72, -12.9, 120, -14.8, -1042.99, -2.5]);
assert.equal(r.transactions[0].label, 'VIR SEPA RECU /DE EMPLOYEUR SAS /MOTIF SALAIRE OCTOBRE');
assert.equal(r.transactions[0].date, '2026-10-01');
assert.equal(r.transactions[4].label, 'CB TOTAL ENERGIES 05/10'); // la date de valeur n'entre pas dans le libellé

r = await read('releve-montant-signe.pdf');
assert.deepEqual(r.transactions.map(t => [t.date, t.amount]), [['2026-12-28', -4.3], ['2026-12-30', 25], ['2027-01-02', -55]]);
console.log('Tests PDF OK ✔');
