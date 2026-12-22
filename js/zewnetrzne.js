// „Do zatwierdzenia” (#zewnetrzne): wydatki z innych aplikacji (Manager Products) z karty WYDATKI_ZEWNETRZNE.
// Gotówka → „Dodaj jako wydatek” (transakcja bez konta, id = id wiersza). Karta / przelew → „Połącz” z operacją z wyciągu:
// Finanse uzupełniają ją kategorią, opisem, tagami i załącznikiem, zamiast dodawać drugi wydatek.
// Ponowna wysyłka z aplikacji zmienia tylko kartę pośrednią; skrypt (v21) oznacza wtedy wiersz „zmienione”.

import * as sync from './sync.js';
import { $, esc, zaokr, kwotaTxt, dataSlownie, roznicaDni, toast, bezSkoku } from './util.js';
import { dane, wczytajDane } from './dane.js';
import { htmlZalacznikow } from './podglad.js';

const KARTA = 'WYDATKI_ZEWNETRZNE';
const OTWARTE = ['do zatwierdzenia', 'zmienione', ''];
const otwarty = z => OTWARTE.includes(z.status || '');
export const doZatwierdzenia = () => (dane.zewnetrzne || []).filter(otwarty).length;

const pln = (kwota, waluta, kwotaPln) => (waluta === 'PLN' || !waluta ? Number(kwota) : kwotaPln === '' || kwotaPln == null ? null : Number(kwotaPln));

/** Operacje (wydatki na koncie), z którymi można połączyć wydatek z zewnątrz: ±5 dni, kwota ±3% (w tej samej walucie albo w zł). */
export function kandydaci(z, transakcje, zajete) {
  const zPln = pln(z.kwota, z.waluta, z.kwota_pln);
  const blisko = (a, b) => a > 0 && b > 0 && Math.abs(a - b) <= 0.03 * Math.max(a, b);
  return transakcje
    .filter(t => t.typ === 'wydatek' && t.konto && t.status !== 'anulowana' && t.id !== z.id && (!zajete.has(t.id) || t.id === z.transakcja_id))
    .map(t => ({ t, dni: Math.abs(roznicaDni(String(t.data_operacji), String(z.data_operacji))) }))
    .filter(({ t, dni }) => dni <= 5 && (t.waluta === z.waluta ? blisko(Number(t.kwota), Number(z.kwota)) : blisko(pln(t.kwota, t.waluta, t.kwota_pln), zPln)))
    .sort((a, b) => (b.t.konto === z.konto_platnosci) - (a.t.konto === z.konto_platnosci) || a.dni - b.dni);
}

const linie = s => String(s || '').split('\n').map(l => l.trim()).filter(Boolean);
const dolacz = (stary, nowy, sep) => (!nowy || String(stary || '').includes(nowy) ? stary || '' : [stary, nowy].filter(Boolean).join(sep));
const tagi = (a, b) => [...new Set([...String(a || '').split(','), ...String(b || '').split(',')].map(s => s.trim()).filter(Boolean))].join(', ');

function nowaTransakcja(z, stara) {
  return {
    ...(stara || {}), id: z.id, typ: 'wydatek', id_pary: '', podzial_id: '', konto: '', data_operacji: z.data_operacji,
    kwota: Number(z.kwota), waluta: z.waluta || 'PLN', kurs: z.kurs ?? '', kwota_pln: z.kwota_pln ?? '',
    kategoria: z.kategoria || '', podkategoria: z.podkategoria || '', zrodlo_przychodu: '', kontrahent: z.kontrahent || '',
    podmiot: z.podmiot || '', osoba: z.osoba || '', opis: z.opis || '', tagi: z.tagi || '', zalacznik: z.zalacznik || '',
    status: 'bez ruchu na koncie', zrodlo: z.zrodlo || 'Manager Products',
  };
}

function uzupelniona(t, z) {
  return {
    ...t, kategoria: z.kategoria || t.kategoria, podkategoria: z.kategoria ? z.podkategoria || '' : t.podkategoria,
    podmiot: z.podmiot || t.podmiot, kontrahent: t.kontrahent || z.kontrahent || '', osoba: t.osoba || z.osoba || '',
    opis: dolacz(t.opis, z.opis, ' · '), tagi: tagi(t.tagi, z.tagi),
    zalacznik: [...new Set([...linie(t.zalacznik), ...linie(z.zalacznik)])].join('\n'),
  };
}

async function zapisz(transakcje, z, status, transakcja_id = z.transakcja_id || '') {
  await sync.zapiszWiele([{ karta: 'TRANSAKCJE', wiersze: transakcje }, { karta: KARTA, wiersze: [{ id: z.id, status, transakcja_id }] }]);
  await wczytajDane();
}

const tx = id => dane.transakcje.find(t => t.id === id);
const opisT = t => `${t.konto} · ${dataSlownie(t.data_operacji)} · ${kwotaTxt(Number(t.kwota), t.waluta)}${t.kontrahent ? ' · ' + t.kontrahent : ''}`;

function htmlWiersza(z, zajete) {
  const anul = z.status_mp === 'anulowana';
  const wlasna = z.transakcja_id && z.transakcja_id === z.id ? tx(z.id) : null;
  const polaczona = z.transakcja_id && z.transakcja_id !== z.id ? tx(z.transakcja_id) : null;
  const kand = anul || /got/i.test(z.sposob_platnosci || '') ? [] : kandydaci(z, dane.transakcje, zajete);   // gotówki nie ma na wyciągu
  const zPln = pln(z.kwota, z.waluta, z.kwota_pln);
  const bezgot = /karta|przelew/i.test(z.sposob_platnosci || '');
  return `<li class="karta-glos zewn" data-id="${esc(z.id)}">
    <header><span class="kwota-glos">${esc(kwotaTxt(Number(z.kwota), z.waluta || 'PLN'))}</span>
      ${z.waluta && z.waluta !== 'PLN' ? `<span class="podpowiedz">${zPln === null ? 'bez kursu' : '≈ ' + esc(kwotaTxt(zaokr(zPln)))}</span>` : ''}
      <span class="znacznik">${esc(z.sposob_platnosci || 'sposób płatności nieznany')}</span>
      <span class="data-glos">${esc(dataSlownie(z.data_operacji))}</span></header>
    <p><b>${esc([z.kategoria, z.podkategoria].filter(Boolean).join(' › ') || 'bez kategorii')}</b> · ${esc(z.kontrahent || '—')} · ${esc(z.podmiot || 'bez podmiotu')}${z.osoba ? ' · ' + esc(z.osoba) : ''}</p>
    ${z.opis ? `<p class="podpowiedz">${esc(z.opis)}</p>` : ''}
    <p class="podpowiedz">${esc(z.zrodlo || 'z zewnątrz')}${z.paczka ? ' · paczka ' + esc(z.paczka) : ''}${z.tagi ? ' · ' + esc(z.tagi) : ''}</p>
    ${z.zalacznik ? `<p>${htmlZalacznikow(z.zalacznik)}</p>` : ''}
    ${z.status === 'zmienione' ? `<p class="komunikat">${anul ? `Anulowane w ${esc(z.zrodlo || 'aplikacji')}.` : `Zmienione w ${esc(z.zrodlo || 'aplikacji')} po przyjęciu – przyjmij jeszcze raz.`}
      ${wlasna ? ` W Finansach: ${esc(kwotaTxt(Number(wlasna.kwota), wlasna.waluta))}, ${esc(dataSlownie(wlasna.data_operacji))}.` : ''}
      ${polaczona ? ` Połączone z: ${esc(opisT(polaczona))}.` : ''}</p>` : ''}
    ${anul ? '' : `
    ${bezgot ? '<p class="podpowiedz">Płatność kartą lub przelewem przyjdzie z wyciągu – połącz ją z operacją. „Dodaj jako wydatek” tylko, gdy nie będzie jej na żadnym wyciągu.</p>' : ''}
    ${kand.length ? `<ul class="kandydaci">${kand.slice(0, 5).map(({ t }) => `<li><span>${esc(opisT(t))}</span>
      <button type="button" class="przycisk-maly" data-akcja="zw-polacz" data-v="${esc(t.id)}">Połącz</button></li>`).join('')}</ul>`
      : bezgot ? '<p class="podpowiedz">Nie ma jeszcze pasującej operacji – zaimportuj wyciąg.</p>' : ''}`}
    <div class="przyciski">
      ${anul ? `<button type="button" data-akcja="zw-anuluj">${wlasna ? 'Anuluj wydatek w Finansach' : 'Zamknij'}</button>`
        : `<button type="button" class="${bezgot && kand.length ? 'drugorzedny' : ''}" data-akcja="zw-dodaj">${wlasna ? 'Zaktualizuj wydatek' : 'Dodaj jako wydatek'}</button>`}
      ${anul ? '' : '<button type="button" class="drugorzedny" data-akcja="zw-odrzuc">Odrzuć</button>'}
    </div></li>`;
}

function render() {
  const wszystkie = dane.zewnetrzne || [];
  const zajete = new Set(wszystkie.map(z => z.transakcja_id).filter(Boolean));
  const lista = wszystkie.filter(otwarty).sort((a, b) => String(a.data_operacji).localeCompare(String(b.data_operacji)));
  $('#widok').innerHTML = `
  <section class="ekran glos">
    <h1>Do zatwierdzenia</h1>
    <p class="wstep">Wydatki z innych aplikacji (np. Manager Products). Gotówkę dodaj jako wydatek, płatność kartą albo przelewem połącz z operacją z wyciągu – wtedy nic się nie zdubluje.</p>
    ${lista.length ? `<ul class="lista-zewn">${lista.map(z => htmlWiersza(z, zajete)).join('')}</ul>` : '<p class="pusto">Nic nie czeka na zatwierdzenie.</p>'}
    <p class="podpowiedz">Przyjęte i odrzucone: ${wszystkie.length - lista.length} (karta ${KARTA} w arkuszu).</p>
  </section>`;
}

async function klik(e) {
  const b = e.target.closest('[data-akcja^="zw-"]');
  if (!b) return;
  const z = (dane.zewnetrzne || []).find(x => x.id === b.closest('[data-id]')?.dataset.id);
  if (!z) return;
  const wlasna = tx(z.id);
  b.disabled = true;
  try {
    if (b.dataset.akcja === 'zw-dodaj') {
      await zapisz([nowaTransakcja(z, wlasna)], z, 'przyjęte', z.id);
      toast('Dodano wydatek.', 'ok');
    } else if (b.dataset.akcja === 'zw-polacz') {
      const t = tx(b.dataset.v);
      if (!t) return;
      // wcześniej dodany jako osobny wydatek → anulujemy go, żeby koszt nie liczył się dwa razy
      const wiersze = [uzupelniona(t, z), ...(wlasna && wlasna.status !== 'anulowana' ? [{ ...wlasna, status: 'anulowana' }] : [])];
      await zapisz(wiersze, z, 'przyjęte', t.id);
      toast('Połączono z operacją z wyciągu.', 'ok');
    } else if (b.dataset.akcja === 'zw-odrzuc' || b.dataset.akcja === 'zw-anuluj') {
      await zapisz(wlasna && wlasna.status !== 'anulowana' ? [{ ...wlasna, status: 'anulowana' }] : [], z, 'odrzucone');
      toast(wlasna ? 'Odrzucono – wydatek w Finansach anulowany.' : 'Odrzucono.', 'ok');
    }
  } finally {
    bezSkoku(render);
  }
}

export const ekran = { render, klik };
