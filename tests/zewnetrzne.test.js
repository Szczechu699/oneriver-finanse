// Dopasowanie wydatku z Manager Products do operacji z wyciągu (js/zewnetrzne.js → kandydaci). Uruchom: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { kandydaci } from '../js/zewnetrzne.js';

const op = (id, o) => ({ id, typ: 'wydatek', konto: 'Revolut PLN', status: 'potwierdzona', waluta: 'PLN', ...o });
const T = [
  op('pln-ok', { kwota: 480, data_operacji: '2026-12-04' }),
  op('za-daleko', { kwota: 482.54, data_operacji: '2026-12-15' }),
  op('inna-kwota', { kwota: 300, data_operacji: '2026-12-03' }),
  op('usd-ok', { konto: 'Revolut USD', waluta: 'USD', kwota: 120.5, kwota_pln: 486, data_operacji: '2026-12-03' }),
  op('anulowana', { kwota: 482.54, data_operacji: '2026-12-03', status: 'anulowana' }),
  op('zajeta', { kwota: 482.54, data_operacji: '2026-12-03' }),
];
const z = { id: 'mp-1', kwota: 450, waluta: 'PEN', kwota_pln: 482.54, data_operacji: '2026-12-03', konto_platnosci: 'Revolut USD' };

test('±5 dni i ±3% w zł; najpierw konto płatności, zajęte i anulowane pominięte', () => {
  assert.deepEqual(kandydaci(z, T, new Set(['zajeta'])).map(k => k.t.id), ['usd-ok', 'pln-ok']);
});

test('ta sama waluta – porównanie kwot bez kursu; własne połączenie zostaje na liście', () => {
  const pen = op('pen', { waluta: 'PEN', kwota: 451, data_operacji: '2026-12-02' });
  assert.deepEqual(kandydaci({ ...z, kwota_pln: '', transakcja_id: 'pen' }, [pen], new Set(['pen'])).map(k => k.t.id), ['pen']);
});
