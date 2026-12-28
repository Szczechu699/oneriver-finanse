// Pożyczki: udzielone, otrzymane i „ktoś zapłacił za mnie”. Rejestr, raty jako pozycje planowane, spłaty.
//
// Raty mają stałe kwoty z harmonogramu. Która rata jest spłacona, wynika z sumy spłat:
// rata jest zapłacona, gdy suma spłat pokrywa ją razem ze wszystkimi wcześniejszymi.
// Dzięki temu cofnięcie spłaty zawsze przywraca właściwy stan rat.

import * as sync from './sync.js';
import { $, esc, zaokr, kwotaTxt, dataLok, dodajDni, dataSlownie, dataKrotko, uuid, liczba, liczbaNaTekst, toast, okno, bezSkoku, odmiana } from './util.js';
import {
  dane, wczytajDane, konta, kolorKonta, RODZAJE_POZYCZEK, stronaPozyczki, harmonogram, stanPozyczki, ikona, kolorKategorii,
  statusDlaKonta, glowne, podrzedne, podmioty,
} from './dane.js';
import { htmlZalacznikow } from './podglad.js';
import { przelewZbiorczy } from './przelew.js';

const PUSTA_TRANSAKCJA = {
  id: '', typ: '', id_pary: '', podzial_id: '', data_operacji: '', konto: '', kwota: 0, waluta: 'PLN', kurs: '', kwota_pln: '',
  kategoria: '', podkategoria: '', zrodlo_przychodu: '', kontrahent: '', podmiot: '', tagi: '', nr_dokumentu: '', opis: '',
  zalacznik: '', budzet: '', cel: '', planowana_id: '', planowany_termin: '', pozyczka_id: '', status: 'oczekuje na wyciąg', zrodlo: 'ręczny',
};

function kursy(waluta, kwota) {
  return waluta === 'PLN' ? { kurs: 1, kwota_pln: kwota } : { kurs: '', kwota_pln: '' };
}

// ── zapis nowej pożyczki ──

/**
 * d: rodzaj, osoba, kwota, waluta, konto, data, zwrot ('jednorazowo' | 'raty' | 'bez-terminu'), termin,
 *    liczba_rat, co_ile, powtarzanie, pierwsza_rata, konto_splat, kategoria, podkategoria, podmiot, opis, tagi, zalacznik
 */
export async function zapiszPozyczke(d, pliki = []) {
  const r = RODZAJE_POZYCZEK[d.rodzaj];
  const id = uuid();
  const zakup = d.rodzaj === 'zakup-za-mnie';
  const raty = d.zwrot === 'raty'
    ? harmonogram(d.kwota, Number(d.liczba_rat), d.pierwsza_rata, d.powtarzanie, Number(d.co_ile))
    : d.zwrot === 'jednorazowo' ? [{ nr: 1, z: 1, data: d.termin, kwota: d.kwota }] : [];

  const t = {
    ...PUSTA_TRANSAKCJA, id: uuid(), typ: r.typ, data_operacji: d.data, konto: zakup ? '' : d.konto,
    kwota: d.kwota, waluta: d.waluta, ...kursy(d.waluta, d.kwota),
    kategoria: zakup ? d.kategoria : '', podkategoria: zakup ? d.podkategoria : '',
    kontrahent: d.osoba, podmiot: d.podmiot, tagi: d.tagi, opis: d.opis, zalacznik: d.zalacznik, pozyczka_id: id,
    status: zakup ? 'bez ruchu na koncie' : statusDlaKonta(d.konto),
  };
  const p = {
    id, rodzaj: d.rodzaj, osoba: d.osoba, kwota: d.kwota, waluta: d.waluta, konto: zakup ? '' : d.konto, data: d.data,
    splata: d.zwrot, liczba_rat: raty.length || '', powtarzanie: d.zwrot === 'raty' ? d.powtarzanie : '',
    co_ile: d.zwrot === 'raty' ? Number(d.co_ile) || 1 : '', pierwsza_rata: raty[0]?.data || '',
    kategoria: zakup ? d.kategoria : '', podkategoria: zakup ? d.podkategoria : '', podmiot: d.podmiot,
    status: 'aktywna', opis: d.opis, transakcja_id: t.id, tagi: d.tagi,
  };
  const plany = raty.map(x => ({
    id: uuid(), nazwa: tytulRaty(p, x), typ: r.splata, rodzaj: 'rata', kwota: x.kwota, waluta: d.waluta,
    konto: d.konto_splat || d.konto || '', konto_docelowe: '', kategoria: '', podkategoria: '', zrodlo_przychodu: '',
    kontrahent: d.osoba, podmiot: d.podmiot, tagi: d.tagi, data_start: x.data, powtarzanie: '', co_ile: '', data_koniec: '',
    nastepna_data: x.data, przypomnienie_dni: 3, status: 'aktywna', opis: d.opis, budzet: '', pozyczka_id: id,
  }));
  await sync.zapiszWiele([
    { karta: 'POZYCZKI', wiersze: [p] },
    { karta: 'TRANSAKCJE', wiersze: [t] },
    { karta: 'PLANOWANE', wiersze: plany },
  ], pliki);
  await wczytajDane();
  return { pozyczka: p, transakcja: t, raty: plany };
}

function tytulRaty(p, x) {
  const kto = p.rodzaj === 'udzielona' ? `Zwrot od ${p.osoba}` : `Spłata dla ${p.osoba}`;
  return x.z > 1 ? `${kto}, rata ${x.nr}/${x.z}` : kto;
}

// ── spłaty ──

/** Ile zostało do zapłaty w danej racie po uwzględnieniu dotychczasowych spłat. */
export function doZaplatyRaty(p, rata) {
  const s = stanPozyczki(p);
  let narastajaco = 0;
  for (const r of s.raty) {
    narastajaco = zaokr(narastajaco + (Number(r.kwota) || 0));
    if (r.id === rata.id) {
      const pokryte = Math.max(0, Math.min(Number(r.kwota) || 0, s.splacono - (narastajaco - (Number(r.kwota) || 0))));
      return zaokr(Math.min((Number(r.kwota) || 0) - pokryte, s.pozostalo));
    }
  }
  return zaokr(Math.min(Number(rata.kwota) || 0, s.pozostalo));
}

/** Uzgadnia statusy rat i samej pożyczki z sumą spłat. Zwraca paczki do zapisu. */
function uzgodnij(p) {
  const s = stanPozyczki(p);
  const plany = [];
  if (p.status === 'aktywna' || p.status === 'spłacona') {
    let narastajaco = 0;
    for (const r of s.raty) {
      narastajaco = zaokr(narastajaco + (Number(r.kwota) || 0));
      const powinna = s.splacono + 0.005 >= narastajaco ? 'zakończona' : 'aktywna';
      if (r.status !== powinna) plany.push({ ...r, status: powinna });
    }
  }
  let status = p.status;
  if (p.status === 'aktywna' && s.pozostalo <= 0) status = 'spłacona';
  if (p.status === 'spłacona' && s.pozostalo > 0) status = 'aktywna';
  return [
    { karta: 'PLANOWANE', wiersze: plany },
    { karta: 'POZYCZKI', wiersze: status !== p.status ? [{ ...p, status }] : [] },
  ];
}

async function zapiszIUzgodnij(pozyczkaId, paczki) {
  await sync.zapiszWiele(paczki);
  await wczytajDane();
  const p = dane.pozyczki.find(x => x.id === pozyczkaId);
  if (!p) return;
  await sync.zapiszWiele(uzgodnij(p));
  await wczytajDane();
}

export async function dodajSplate(p, { kwota, data, konto, rata = null, podzial_id = '', opis = '' }) {
  const r = RODZAJE_POZYCZEK[p.rodzaj];
  const t = {
    ...PUSTA_TRANSAKCJA, id: uuid(), typ: r.splata, data_operacji: data, konto, kwota, waluta: p.waluta || 'PLN',
    ...kursy(p.waluta || 'PLN', kwota), kontrahent: p.osoba, podmiot: p.podmiot || '', pozyczka_id: p.id,
    planowana_id: rata?.id || '', planowany_termin: rata?.nastepna_data || '', status: statusDlaKonta(konto),
    opis: [rata ? rata.nazwa : (p.rodzaj === 'udzielona' ? `Zwrot od ${p.osoba}` : `Spłata dla ${p.osoba}`), opis].filter(Boolean).join(' · '),
    podzial_id,
  };
  await zapiszIUzgodnij(p.id, [{ karta: 'TRANSAKCJE', wiersze: [t] }]);
  return t;
}

/** „Wpłynęło” / „Zapłacone” przy racie – spłata pozostałej części tej raty. */
export async function zaplacRate(rata) {
  const p = dane.pozyczki.find(x => x.id === rata.pozyczka_id);
  if (!p) return null;
  const kwota = doZaplatyRaty(p, rata);
  if (!(kwota > 0)) {
    await zapiszIUzgodnij(p.id, []);
    return null;
  }
  return dodajSplate(p, { kwota, data: dataLok(), konto: rata.konto || p.konto, rata });
}

export async function cofnijSplate(t) {
  await zapiszIUzgodnij(t.pozyczka_id, [{ karta: 'TRANSAKCJE', wiersze: [{ ...t, status: 'anulowana' }] }]);
}

// ── ekran: rejestr pożyczek ──

let zakladka = 'do-odzyskania';
const zazn = new Set();   // „Jestem winien”: zaznaczone do rozliczenia

const transakcjaPozyczki = p => dane.transakcje.find(t => t.id === p.transakcja_id);
const opisPozyczki = p => p.opis || transakcjaPozyczki(p)?.opis || p.kategoria || RODZAJE_POZYCZEK[p.rodzaj]?.krotko || 'Pożyczka';
const mozeRozliczyc = p => p.status === 'aktywna' && stronaPozyczki(p) === 'do-oddania' && (p.waluta || 'PLN') === 'PLN' && stanPozyczki(p).pozostalo > 0;
/** Pozycja do przelewZbiorczy: cała reszta pożyczki jako „rata” (spłata bez wskazanej raty – raty uzgadniają się z sumy spłat). */
const doRozliczenia = p => ({ id: '', rodzaj: 'rata', pozyczka_id: p.id, nazwa: `${opisPozyczki(p)}, ${dataKrotko(p.data)}`, kontrahent: p.osoba,
  kwota: stanPozyczki(p).pozostalo, waluta: 'PLN', konto: '', podmiot: p.podmiot || '' });

const sumaWalut = mapa => Object.entries(mapa).filter(([, v]) => Math.abs(v) >= 0.005).map(([w, v]) => kwotaTxt(v, w)).join(' + ') || kwotaTxt(0);

// Podzakładki osób: osoby z „Osoby do przelewów” i każda, z kim są co najmniej 2 pożyczki; reszta w „Inne”.
let osobaWyb = '';
const normOs = s => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
function osobyPozyczek(lista_) {
  const nazwy = new Map(), ile = new Map();
  dane.slownik.filter(x => x.lista === 'odbiorcy' && x.aktywna !== false && String(x.aktywna).toUpperCase() !== 'FALSE')
    .forEach(x => { nazwy.set(normOs(x.nazwa), x.nazwa); ile.set(normOs(x.nazwa), 2); });
  lista_.forEach(p => { const k = normOs(p.osoba); if (!k) return; if (!nazwy.has(k)) nazwy.set(k, String(p.osoba).trim()); ile.set(k, (ile.get(k) || 0) + 1); });
  const znane = new Set([...ile.entries()].filter(([, n]) => n >= 2).map(([k]) => k));
  return { znane, nazwy };
}

export function render(arg) {
  if (arg) return renderSzczegoly(arg);
  const wszystkieOsob = dane.pozyczki.filter(p => p.status !== 'anulowana');
  const { znane, nazwy } = osobyPozyczek(wszystkieOsob);
  const kluczOsoby = p => (znane.has(normOs(p.osoba)) ? normOs(p.osoba) : 'inne');
  if (osobaWyb && osobaWyb !== 'inne' && !znane.has(osobaWyb)) osobaWyb = '';
  const saldoOsoby = k => {
    const m = {};
    wszystkieOsob.filter(p => p.status === 'aktywna' && kluczOsoby(p) === k).forEach(p => {
      const w = p.waluta || 'PLN';
      m[w] = zaokr((m[w] || 0) + (stronaPozyczki(p) === 'do-odzyskania' ? 1 : -1) * stanPozyczki(p).pozostalo);
    });
    return m;
  };
  const zakladkiOsob = [['', 'Wszyscy'], ...[...znane].sort((a, b) => nazwy.get(a).localeCompare(nazwy.get(b), 'pl')).map(k => [k, nazwy.get(k)]),
    ...(wszystkieOsob.some(p => kluczOsoby(p) === 'inne') ? [['inne', 'Inne']] : [])];
  const wszystkie = wszystkieOsob.filter(p => !osobaWyb || kluczOsoby(p) === osobaWyb);
  const stany = new Map(wszystkie.map(p => [p.id, stanPozyczki(p)]));
  const doOdzyskania = {}, doOddania = {};
  wszystkie.filter(p => p.status === 'aktywna').forEach(p => {
    const cel = stronaPozyczki(p) === 'do-odzyskania' ? doOdzyskania : doOddania;
    const w = p.waluta || 'PLN';
    cel[w] = zaokr((cel[w] || 0) + stany.get(p.id).pozostalo);
  });
  const widoczne = wszystkie.filter(p => zakladka === 'zakonczone'
    ? p.status !== 'aktywna'
    : p.status === 'aktywna' && stronaPozyczki(p) === zakladka)
    .sort((a, b) => String(stany.get(a.id).nastepna?.nastepna_data || '9999').localeCompare(String(stany.get(b.id).nastepna?.nastepna_data || '9999'))
      || String(b.data).localeCompare(String(a.data)));

  $('#widok').innerHTML = `
  <section class="ekran pozyczki">
    <div class="naglowek-sekcji">
      <h1>Pożyczki</h1>
      <a class="przycisk" href="#dodaj/pozyczka">Nowa pożyczka</a>
    </div>
    ${zakladkiOsob.length > 2 ? `<div class="chipy osoby-pozyczek" role="tablist" aria-label="Osoba">${zakladkiOsob.map(([k, e]) => {
      const s = k ? saldoOsoby(k) : null;
      const txt = s ? Object.entries(s).filter(([, v]) => Math.abs(v) >= 0.005).map(([w, v]) => (v > 0 ? '+' : '−') + kwotaTxt(Math.abs(v), w)).join(' ') : '';
      return `<button type="button" class="chip" role="tab" data-akcja="osoba-poz" data-v="${esc(k)}" aria-selected="${osobaWyb === k}" aria-pressed="${osobaWyb === k}">${esc(e)}${txt ? ` <small>${esc(txt)}</small>` : ''}</button>`;
    }).join('')}</div>` : ''}
    <div class="podsumowanie dwa">
      <button type="button" class="kafel-sumy pozyczka-plus" data-akcja="zakladka" data-v="do-odzyskania" aria-pressed="${zakladka === 'do-odzyskania'}">
        <span>Do odzyskania</span><b>${esc(sumaWalut(doOdzyskania))}</b></button>
      <button type="button" class="kafel-sumy pozyczka-minus" data-akcja="zakladka" data-v="do-oddania" aria-pressed="${zakladka === 'do-oddania'}">
        <span>Do oddania</span><b>${esc(sumaWalut(doOddania))}</b></button>
    </div>
    <div class="zakladki-ekranu" role="tablist">
      ${[['do-odzyskania', 'Pożyczyłem'], ['do-oddania', 'Jestem winien'], ['zakonczone', 'Zakończone']].map(([z, e]) =>
        `<button type="button" role="tab" data-akcja="zakladka" data-v="${z}" aria-selected="${zakladka === z}">${e}</button>`).join('')}
    </div>
    ${pasekZaznaczonych()}
    ${widoczne.length ? `<div class="karty-pozyczek">${widoczne.map(p => kartaPozyczki(p, stany.get(p.id))).join('')}</div>` : `
      <div class="pusto-duze"><p>${{
        'do-odzyskania': 'Nikt nie jest Ci winien pieniędzy.',
        'do-oddania': 'Nie masz długów do oddania.',
        zakonczone: 'Nie ma jeszcze zakończonych pożyczek.',
      }[zakladka]}</p><a class="przycisk" href="#dodaj/pozyczka">Zapisz pożyczkę</a></div>`}
  </section>`;
}

function pasekZaznaczonych() {
  [...zazn].forEach(id => { const p = dane.pozyczki.find(x => x.id === id); if (!p || !mozeRozliczyc(p)) zazn.delete(id); });
  if (zakladka !== 'do-oddania' || !zazn.size) return '';
  const wybrane = [...zazn].map(id => dane.pozyczki.find(x => x.id === id));
  const suma = zaokr(wybrane.reduce((s, p) => s + stanPozyczki(p).pozostalo, 0));
  return `<div class="pasek-masowy">
    <span>Zaznaczone: <b>${wybrane.length}</b> · razem <b>${esc(kwotaTxt(suma))}</b></span>
    <button type="button" class="przycisk-maly" data-akcja="rozlicz-poz">Rozlicz zaznaczone</button>
    <button type="button" class="przycisk-maly drugorzedny" data-akcja="odznacz-poz">✕ Odznacz</button>
  </div>`;
}

function kartaPozyczki(p, s) {
  const plus = stronaPozyczki(p) === 'do-odzyskania';
  const t = transakcjaPozyczki(p);
  const termin = s.nastepna
    ? `${s.raty.length > 1 ? 'Następna rata' : 'Termin'} ${dataKrotko(s.nastepna.nastepna_data)}`
    : (p.status === 'aktywna' ? 'Bez terminu' : { 'spłacona': 'Spłacona', 'zamknięta': 'Zamknięta bez pełnej spłaty' }[p.status] || p.status);
  // zakup za mnie to zwykły wydatek – otwiera się jak w Transakcjach; pozostałe pożyczki – szczegóły
  const cel = p.rodzaj === 'zakup-za-mnie' && t ? `#edytuj/${encodeURIComponent(t.id)}` : `#pozyczka/${encodeURIComponent(p.id)}`;
  const czesciowo = s.splacono > 0.005;
  return `<article class="karta-pozyczki ${plus ? 'pozyczka-plus' : 'pozyczka-minus'}">
    ${mozeRozliczyc(p) ? `<label class="wybor-planu wybor-pozyczki" title="Zaznacz do rozliczenia"><input type="checkbox" name="zazn-poz" value="${esc(p.id)}" ${zazn.has(p.id) ? 'checked' : ''} aria-label="Zaznacz: ${esc(opisPozyczki(p))}"></label>` : ''}
    <a class="tresc-karty" href="${cel}">
      <span class="opis-karty">${esc(opisPozyczki(p))}</span>
      <span class="kto-karty">${esc(p.osoba)} · ${esc(RODZAJE_POZYCZEK[p.rodzaj]?.krotko || '')} · ${esc(dataKrotko(p.data))}${p.kategoria ? ' · ' + esc(p.kategoria) : ''}</span>
      <span class="kwoty-karty"><b>${esc(kwotaTxt(s.pozostalo, p.waluta))}</b>${czesciowo ? ` zostało z ${esc(kwotaTxt(s.kwota, p.waluta))}` : ''}</span>
      ${czesciowo ? `<span class="pasek"><span style="width:${(s.procent * 100).toFixed(1)}%"></span></span>` : ''}
    </a>
    ${t?.zalacznik ? `<span class="zalaczniki-karty">${htmlZalacznikow(t.zalacznik)}</span>` : ''}
    <span class="dol-karty"><span>${esc(termin)}${s.poTerminie ? ' <span class="znacznik anul">po terminie</span>' : ''}</span>
      <a href="#pozyczka/${encodeURIComponent(p.id)}">Spłaty i raty</a></span>
  </article>`;
}

// ── ekran: szczegóły pożyczki ──

function renderSzczegoly(id) {
  const p = dane.pozyczki.find(x => x.id === id);
  if (!p) {
    $('#widok').innerHTML = `<section class="ekran-wiadomosc"><h1>Nie ma takiej pożyczki</h1><a class="przycisk" href="#pozyczki">Pożyczki</a></section>`;
    return;
  }
  const s = stanPozyczki(p);
  const plus = stronaPozyczki(p) === 'do-odzyskania';
  const r = RODZAJE_POZYCZEK[p.rodzaj];
  const dzis = dataLok();
  const slowoZaplaty = plus ? 'Wpłynęło' : 'Zapłacone';
  const pierwotna = dane.transakcje.find(t => t.id === p.transakcja_id);
  $('#widok').innerHTML = `
  <section class="ekran szczegoly-pozyczki ${plus ? 'pozyczka-plus' : 'pozyczka-minus'}">
    <a class="wstecz" href="#pozyczki">Pożyczki</a>
    <header class="naglowek-pozyczki">
      <h1>${esc(p.osoba)}</h1>
      <p>${esc(r?.etykieta || '')}, ${esc(dataSlownie(p.data).toLowerCase())}${p.konto ? `, konto ${esc(p.konto)}` : ''}${p.kategoria ? `, ${esc(p.kategoria)}${p.podkategoria ? ' › ' + esc(p.podkategoria) : ''}` : ''}${p.podmiot && p.podmiot !== 'wspólne' ? `, ${esc(p.podmiot)}` : ''}</p>
      ${p.opis ? `<p class="opis-pozyczki">${esc(p.opis)}</p>` : ''}
      <div class="pasek duzy"><span style="width:${(s.procent * 100).toFixed(1)}%"></span></div>
      <dl class="info poziomo">
        <div><dt>${plus ? 'Pożyczyłem' : 'Pożyczka'}</dt><dd>${esc(kwotaTxt(s.kwota, p.waluta))}</dd></div>
        <div><dt>${plus ? 'Wróciło' : 'Oddałem'}</dt><dd>${esc(kwotaTxt(s.splacono, p.waluta))}</dd></div>
        <div><dt>Zostało</dt><dd><b>${esc(kwotaTxt(s.pozostalo, p.waluta))}</b></dd></div>
      </dl>
      ${p.status !== 'aktywna' ? `<p class="status-pozyczki">${esc({ 'spłacona': 'Pożyczka spłacona.', 'zamknięta': 'Zamknięta bez pełnej spłaty.', anulowana: 'Pożyczka anulowana.' }[p.status] || p.status)}</p>` : ''}
      <div class="przyciski">
        ${p.status === 'aktywna' ? `<button type="button" data-akcja="dodaj-splate">${plus ? 'Zapisz zwrot' : 'Zapisz spłatę'}</button>` : ''}
        ${p.status !== 'anulowana' ? '<button type="button" class="drugorzedny" data-akcja="edytuj">Edytuj</button>' : ''}
        ${p.status === 'aktywna' ? `<button type="button" class="drugorzedny" data-akcja="zamknij">Zamknij bez spłaty</button>` : ''}
        ${p.status === 'zamknięta' ? `<button type="button" class="drugorzedny" data-akcja="przywroc">Przywróć pożyczkę</button>` : ''}
        ${!s.splaty.length && p.status !== 'anulowana' ? `<button type="button" class="drugorzedny" data-akcja="anuluj">Anuluj wpis pożyczki</button>` : ''}
      </div>
    </header>

    ${s.raty.length ? `<section class="dzien">
      <h2>${s.raty.length > 1 ? 'Raty' : 'Termin zwrotu'}</h2>
      <ul>${s.raty.map(rata => {
        const zaplacona = rata.status === 'zakończona';
        const zostaje = zaplacona ? 0 : doZaplatyRaty(p, rata);
        const czesciowo = !zaplacona && zostaje < Number(rata.kwota) - 0.005;
        const po = !zaplacona && rata.nastepna_data < dzis;
        return `<li class="wiersz-raty ${zaplacona ? 'rozliczona' : ''}">
          <span class="srodek"><span class="tytul">${esc(dataSlownie(rata.nastepna_data))}</span>
            <span class="opis">${esc(rata.nazwa)}${czesciowo ? `, zostało ${esc(kwotaTxt(zostaje, p.waluta))}` : ''}${!zaplacona && rata.konto ? ` · ${plus ? 'na konto' : 'z konta'} ${esc(rata.konto)}` : ''}</span>
            ${po ? '<span class="znaczniki"><span class="znacznik anul">po terminie</span></span>' : ''}</span>
          <span class="kwota-wiersza">${esc(kwotaTxt(Number(rata.kwota), p.waluta))}</span>
          ${zaplacona ? `<span class="znacznik rozliczono">${slowoZaplaty}</span>`
            : p.status === 'aktywna' ? `<span class="akcje-raty"><button type="button" class="przycisk-maly drugorzedny" data-akcja="zmien-rate" data-v="${esc(rata.id)}">Zmień</button>
              <button type="button" class="przycisk-maly" data-akcja="zaplac-rate" data-v="${esc(rata.id)}">${slowoZaplaty}</button></span>` : ''}
        </li>`;
      }).join('')}</ul>
    </section>` : ''}

    <section class="dzien">
      <h2>${plus ? 'Zwroty' : 'Spłaty'}</h2>
      ${s.splaty.length ? `<ul>${s.splaty.map(t => `<li class="wiersz-raty">
          <span class="srodek"><span class="tytul">${esc(dataSlownie(t.data_operacji))}</span>
            <span class="opis">${t.konto ? `<span class="etykieta-konta" style="--k:${esc(kolorKonta(t.konto))}">${esc(t.konto)}</span>` : ''} ${esc(t.status || '')}</span></span>
          <span class="kwota-wiersza ${plus ? 'plus' : 'minus'}">${plus ? '+' : '−'}${esc(kwotaTxt(Number(t.kwota), t.waluta))}</span>
          <button type="button" class="przycisk-maly drugorzedny" data-akcja="cofnij-splate" data-v="${esc(t.id)}">Cofnij</button>
        </li>`).join('')}</ul>` : `<p class="pusto">Jeszcze nic ${plus ? 'nie wróciło' : 'nie spłacono'}.</p>`}
    </section>
    ${pierwotna ? `<p class="uwagi-podsumowania">Wpis pożyczki: ${esc(dataSlownie(pierwotna.data_operacji))}, ${esc(pierwotna.status)}.</p>` : ''}
  </section>`;
}

async function oknoSplaty(p) {
  const s = stanPozyczki(p);
  const plus = stronaPozyczki(p) === 'do-odzyskania';
  const domyslna = s.nastepna ? doZaplatyRaty(p, s.nastepna) : s.pozostalo;
  const kontoDomyslne = s.nastepna?.konto || p.konto || konta()[0]?.nazwa || '';
  const ok = await okno(plus ? `Zwrot od: ${p.osoba}` : `Spłata dla: ${p.osoba}`, `
    <label class="pole"><span class="etykieta">Kwota (${esc(p.waluta || 'PLN')}), zostało ${esc(kwotaTxt(s.pozostalo, p.waluta))}</span>
      <input name="s-kwota" inputmode="decimal" value="${esc(liczbaNaTekst(domyslna))}" autocomplete="off"></label>
    <label class="pole"><span class="etykieta">Data</span><input name="s-data" type="date" value="${dataLok()}"></label>
    <label class="pole"><span class="etykieta">${plus ? 'Wpłynęło na konto' : 'Zapłacono z konta'}</span>
      <select name="s-konto">${konta().map(k => `<option ${k.nazwa === kontoDomyslne ? 'selected' : ''}>${esc(k.nazwa)}</option>`).join('')}</select></label>`,
  [{ etykieta: 'Wróć', wartosc: false, klasa: 'drugorzedny' }, { etykieta: 'Zapisz', wartosc: true, autofocus: true }]);
  if (!ok) return;
  const kwota = zaokr(liczba($('#okno [name="s-kwota"]').value));
  const data = $('#okno [name="s-data"]').value || dataLok();
  const konto = $('#okno [name="s-konto"]').value;
  if (!(kwota > 0)) { toast('Wpisz kwotę większą od zera.', 'blad'); return; }
  if (kwota > s.pozostalo + 0.005) {
    const tak = await okno('Kwota większa niż dług', `<p>Zostało ${esc(kwotaTxt(s.pozostalo, p.waluta))}, a wpisano ${esc(kwotaTxt(kwota, p.waluta))}. Zapisać mimo to?</p>`,
      [{ etykieta: 'Popraw', wartosc: false, klasa: 'drugorzedny', autofocus: true }, { etykieta: 'Zapisz', wartosc: true }]);
    if (!tak) return;
  }
  await dodajSplate(p, { kwota, data, konto });
  toast(`Zapisano ${plus ? 'zwrot' : 'spłatę'} ${kwotaTxt(kwota, p.waluta)}.`, 'ok');
}

// ── edycja pożyczki i rat ──

const wartoscPola = n => $(`#okno [name="${n}"]`)?.value ?? '';

/**
 * Edycja: osoba, data, kwota, konto, kategoria (zakup za mnie), podmiot, opis, termin zwrotu i konto spłaty.
 * Zmienia też pierwotną transakcję i raty. Kwota i konto pierwotnej transakcji są zablokowane, gdy jest już
 * potwierdzona wyciągiem; kwota – także przy kilku ratach (harmonogram).
 */
async function oknoEdycji(p) {
  const s = stanPozyczki(p);
  const zakup = p.rodzaj === 'zakup-za-mnie';
  const plus = stronaPozyczki(p) === 'do-odzyskania';
  const t = dane.transakcje.find(x => x.id === p.transakcja_id);
  const potwierdzona = t && t.status === 'potwierdzona';
  const aktywne = s.raty.filter(r => r.status === 'aktywna');
  const kilkaRat = s.raty.length > 1;
  const termin = !kilkaRat ? (s.raty[0]?.nastepna_data || '') : '';
  const kontoSplat = aktywne[0]?.konto || s.raty[0]?.konto || '';
  const kat = glowne('wydatek');
  const pod = n => podrzedne('wydatek', n);
  const opcjeKont = (wyb, puste) => `${puste ? `<option value="">${puste}</option>` : ''}${konta().map(k => `<option ${k.nazwa === wyb ? 'selected' : ''}>${esc(k.nazwa)}</option>`).join('')}`;
  const blokadaKwoty = potwierdzona || kilkaRat;
  const html = `
    <label class="pole"><span class="etykieta">${esc(RODZAJE_POZYCZEK[p.rodzaj]?.osoba || 'Osoba')}</span><input name="e-osoba" value="${esc(p.osoba)}" autocomplete="off"></label>
    <div class="rzad">
      <label class="pole"><span class="etykieta">Data</span><input name="e-data" type="date" value="${esc(p.data)}"></label>
      <label class="pole"><span class="etykieta">Kwota (${esc(p.waluta || 'PLN')})</span><input name="e-kwota" inputmode="decimal" value="${esc(liczbaNaTekst(p.kwota))}" ${blokadaKwoty ? 'disabled' : ''} autocomplete="off">
        ${blokadaKwoty ? `<span class="podpowiedz">${potwierdzona ? 'Transakcja jest potwierdzona wyciągiem.' : 'Kwoty rat zmieniasz przy każdej racie.'}</span>` : ''}</label>
    </div>
    ${zakup ? `<div class="rzad">
      <label class="pole"><span class="etykieta">Kategoria</span><select name="e-kategoria">${kat.map(k => `<option ${k.nazwa === p.kategoria ? 'selected' : ''}>${esc(k.nazwa)}</option>`).join('')}</select></label>
      <label class="pole"><span class="etykieta">Podkategoria</span><select name="e-podkategoria"><option value="">—</option>${pod(p.kategoria).map(k => `<option ${k.nazwa === p.podkategoria ? 'selected' : ''}>${esc(k.nazwa)}</option>`).join('')}</select></label>
    </div>` : `<label class="pole"><span class="etykieta">${plus ? 'Wypłacono z konta' : 'Wpłynęło na konto'}</span>
      <select name="e-konto" ${potwierdzona ? 'disabled' : ''}>${opcjeKont(p.konto)}</select></label>`}
    ${!kilkaRat ? `<label class="pole"><span class="etykieta">Termin ${plus ? 'zwrotu' : 'spłaty'}</span><input name="e-termin" type="date" value="${esc(termin)}">
      <span class="podpowiedz">Puste = bez terminu.</span></label>` : ''}
    ${s.raty.length || !kilkaRat ? `<label class="pole"><span class="etykieta">${plus ? 'Zwrot wpłynie na konto' : 'Spłacę z konta'}</span>
      <select name="e-konto-splat">${opcjeKont(kontoSplat, '— wybiorę przy spłacie —')}</select>
      ${kilkaRat ? '<span class="podpowiedz">Dla wszystkich niezapłaconych rat.</span>' : ''}</label>` : ''}
    <label class="pole"><span class="etykieta">Podmiot</span><select name="e-podmiot">${podmioty().map(x => `<option ${x === p.podmiot ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select></label>
    <label class="pole"><span class="etykieta">Opis</span><input name="e-opis" value="${esc(p.opis || '')}" autocomplete="off"></label>`;
  const pokaz = okno('Edycja pożyczki', html, [{ etykieta: 'Anuluj', wartosc: false, klasa: 'drugorzedny' }, { etykieta: 'Zapisz', wartosc: true }]);
  // podkategorie zależne od kategorii
  $('#okno [name="e-kategoria"]')?.addEventListener('change', e => {
    $('#okno [name="e-podkategoria"]').innerHTML = `<option value="">—</option>${pod(e.target.value).map(k => `<option>${esc(k.nazwa)}</option>`).join('')}`;
  });
  if (!await pokaz) return false;

  const osoba = wartoscPola('e-osoba').trim();
  const data = wartoscPola('e-data') || p.data;
  const kwota = blokadaKwoty ? Number(p.kwota) : zaokr(liczba(wartoscPola('e-kwota')));
  if (!osoba) { toast('Wpisz osobę.', 'blad'); return false; }
  if (!(kwota > 0)) { toast('Wpisz kwotę większą od zera.', 'blad'); return false; }
  if (kwota < s.splacono - 0.005) { toast(`Spłacono już ${kwotaTxt(s.splacono, p.waluta)} – kwota nie może być mniejsza.`, 'blad'); return false; }
  const konto = zakup ? '' : (potwierdzona ? p.konto : wartoscPola('e-konto'));
  const kategoria = zakup ? wartoscPola('e-kategoria') : '';
  const podkategoria = zakup ? wartoscPola('e-podkategoria') : '';
  const podmiot = wartoscPola('e-podmiot');
  const opis = wartoscPola('e-opis').trim();
  const kontoSplatNowe = wartoscPola('e-konto-splat');
  const terminNowy = kilkaRat ? null : wartoscPola('e-termin');

  const nowaP = { ...p, osoba, data, kwota, konto, kategoria, podkategoria, podmiot, opis };
  const paczkiT = [];
  if (t) {
    const nt = { ...t, data_operacji: data, kontrahent: osoba, podmiot, opis, kategoria: zakup ? kategoria : t.kategoria, podkategoria: zakup ? podkategoria : t.podkategoria };
    if (!potwierdzona) Object.assign(nt, { kwota, konto, ...kursy(t.waluta || p.waluta || 'PLN', kwota), status: zakup ? t.status : statusDlaKonta(konto) });
    paczkiT.push(nt);
  }
  const plany = [];
  const r = RODZAJE_POZYCZEK[p.rodzaj];
  // raty: osoba, podmiot, konto spłaty (niezapłacone); termin i kwota przy jednej racie
  for (const rata of s.raty) {
    const n = { ...rata, kontrahent: osoba, podmiot, nazwa: tytulRaty({ ...nowaP }, { z: s.raty.length, nr: s.raty.indexOf(rata) + 1 }) };
    if (rata.status === 'aktywna') n.konto = kontoSplatNowe;
    if (!kilkaRat) {
      if (terminNowy) Object.assign(n, { data_start: terminNowy, nastepna_data: terminNowy, kwota });
      else if (rata.status === 'aktywna') n.status = 'anulowana';   // termin usunięty – bez terminu
    }
    plany.push(n);
  }
  if (!kilkaRat && terminNowy && !s.raty.length) {          // dotąd bez terminu – nowa rata
    plany.push({
      id: uuid(), nazwa: tytulRaty(nowaP, { z: 1, nr: 1 }), typ: r.splata, rodzaj: 'rata', kwota, waluta: p.waluta || 'PLN',
      konto: kontoSplatNowe, konto_docelowe: '', kategoria: '', podkategoria: '', zrodlo_przychodu: '', kontrahent: osoba, podmiot,
      tagi: p.tagi || '', data_start: terminNowy, powtarzanie: '', co_ile: '', data_koniec: '', nastepna_data: terminNowy,
      przypomnienie_dni: 3, status: 'aktywna', opis, budzet: '', pozyczka_id: p.id,
    });
  }
  if (!kilkaRat) Object.assign(nowaP, { splata: terminNowy ? 'jednorazowo' : 'bez-terminu', liczba_rat: terminNowy ? 1 : '', pierwsza_rata: terminNowy || '' });
  await zapiszIUzgodnij(p.id, [{ karta: 'POZYCZKI', wiersze: [nowaP] }, { karta: 'TRANSAKCJE', wiersze: paczkiT }, { karta: 'PLANOWANE', wiersze: plany }]);
  toast('Zapisano zmiany pożyczki.', 'ok');
  return true;
}

/** Zmiana jednej niezapłaconej raty: termin, kwota, konto spłaty. */
async function oknoRaty(p, rata) {
  const plus = stronaPozyczki(p) === 'do-odzyskania';
  const ok = await okno('Zmień ratę', `
    <div class="rzad">
      <label class="pole"><span class="etykieta">Termin</span><input name="r-data" type="date" value="${esc(rata.nastepna_data)}"></label>
      <label class="pole"><span class="etykieta">Kwota (${esc(p.waluta || 'PLN')})</span><input name="r-kwota" inputmode="decimal" value="${esc(liczbaNaTekst(rata.kwota))}" autocomplete="off"></label>
    </div>
    <label class="pole"><span class="etykieta">${plus ? 'Zwrot wpłynie na konto' : 'Spłacę z konta'}</span>
      <select name="r-konto"><option value="">— wybiorę przy spłacie —</option>${konta().map(k => `<option ${k.nazwa === rata.konto ? 'selected' : ''}>${esc(k.nazwa)}</option>`).join('')}</select></label>
    <p class="podpowiedz">Zmiana kwoty raty nie zmienia kwoty pożyczki – suma rat może się wtedy od niej różnić.</p>`,
  [{ etykieta: 'Anuluj', wartosc: false, klasa: 'drugorzedny' }, { etykieta: 'Zapisz', wartosc: true }]);
  if (!ok) return false;
  const data = wartoscPola('r-data') || rata.nastepna_data;
  const kwota = zaokr(liczba(wartoscPola('r-kwota')));
  if (!(kwota > 0)) { toast('Wpisz kwotę większą od zera.', 'blad'); return false; }
  await zapiszIUzgodnij(p.id, [{ karta: 'PLANOWANE', wiersze: [{ ...rata, data_start: data, nastepna_data: data, kwota, konto: wartoscPola('r-konto') }] }]);
  toast('Zapisano ratę.', 'ok');
  return true;
}

export async function klik(e) {
  const b = e.target.closest('[data-akcja]');
  if (!b) return;
  const { akcja, v } = b.dataset;
  if (akcja === 'zakladka') { zakladka = v; bezSkoku(() => render()); return; }
  if (akcja === 'osoba-poz') { osobaWyb = v; bezSkoku(() => render()); return; }
  if (akcja === 'odznacz-poz') { zazn.clear(); bezSkoku(() => render()); return; }
  if (akcja === 'rozlicz-poz') {
    const poz = [...zazn].map(id => dane.pozyczki.find(x => x.id === id)).filter(Boolean).map(doRozliczenia);
    if (await przelewZbiorczy(poz)) zazn.clear();
    bezSkoku(() => render());
    return;
  }
  const id = decodeURIComponent(location.hash.split('/')[1] || '');
  const p = dane.pozyczki.find(x => x.id === id);
  if (!p) return;
  if (akcja === 'dodaj-splate') await oknoSplaty(p);
  else if (akcja === 'edytuj') { if (!await oknoEdycji(p)) return; }
  else if (akcja === 'zmien-rate') {
    const rata = dane.planowane.find(x => x.id === v);
    if (!rata || !await oknoRaty(p, rata)) return;
  }
  else if (akcja === 'zaplac-rate') {
    b.disabled = true;
    const rata = dane.planowane.find(x => x.id === v);
    const t = rata && await zaplacRate(rata);
    if (t) toast(`Zapisano ${kwotaTxt(Number(t.kwota), t.waluta)}.`, 'ok');
  } else if (akcja === 'cofnij-splate') {
    const t = dane.transakcje.find(x => x.id === v);
    if (!t) return;
    const tak = await okno('Cofnąć tę spłatę?', `<p>Transakcja ${esc(kwotaTxt(Number(t.kwota), t.waluta))} z ${esc(dataSlownie(t.data_operacji).toLowerCase())} zostanie anulowana, a raty wrócą do rozliczenia.</p>`,
      [{ etykieta: 'Nie', wartosc: false, klasa: 'drugorzedny', autofocus: true }, { etykieta: 'Cofnij spłatę', wartosc: true, klasa: 'niebezpieczny' }]);
    if (!tak) return;
    await cofnijSplate(t);
    toast('Spłata cofnięta.', 'ok');
  } else if (akcja === 'zamknij') {
    const tak = await okno('Zamknąć pożyczkę bez pełnej spłaty?', '<p>Pozostałe raty znikną z planowanych. Pożyczkę można później przywrócić.</p>',
      [{ etykieta: 'Nie', wartosc: false, klasa: 'drugorzedny', autofocus: true }, { etykieta: 'Zamknij', wartosc: true }]);
    if (!tak) return;
    const raty = dane.planowane.filter(x => x.pozyczka_id === p.id && x.status === 'aktywna').map(x => ({ ...x, status: 'wstrzymana' }));
    await sync.zapiszWiele([{ karta: 'POZYCZKI', wiersze: [{ ...p, status: 'zamknięta' }] }, { karta: 'PLANOWANE', wiersze: raty }]);
    await wczytajDane();
  } else if (akcja === 'przywroc') {
    const raty = dane.planowane.filter(x => x.pozyczka_id === p.id && x.status === 'wstrzymana').map(x => ({ ...x, status: 'aktywna' }));
    await zapiszIUzgodnij(p.id, [{ karta: 'POZYCZKI', wiersze: [{ ...p, status: 'aktywna' }] }, { karta: 'PLANOWANE', wiersze: raty }]);
  } else if (akcja === 'anuluj') {
    const tak = await okno('Anulować wpis pożyczki?', '<p>Pożyczka, jej transakcja i raty dostaną status „anulowana”. Użyj tego, gdy wpis był pomyłką.</p>',
      [{ etykieta: 'Nie', wartosc: false, klasa: 'drugorzedny', autofocus: true }, { etykieta: 'Anuluj wpis', wartosc: true, klasa: 'niebezpieczny' }]);
    if (!tak) return;
    await sync.zapiszWiele([
      { karta: 'POZYCZKI', wiersze: [{ ...p, status: 'anulowana' }] },
      { karta: 'TRANSAKCJE', wiersze: dane.transakcje.filter(t => t.pozyczka_id === p.id).map(t => ({ ...t, status: 'anulowana' })) },
      { karta: 'PLANOWANE', wiersze: dane.planowane.filter(x => x.pozyczka_id === p.id).map(x => ({ ...x, status: 'anulowana' })) },
    ]);
    await wczytajDane();
    toast('Pożyczka anulowana.', 'ok');
    location.hash = '#pozyczki';
    return;
  } else return;
  bezSkoku(() => render(p.id));
}

function zmiana(e) {
  if (e.target.name !== 'zazn-poz') return;
  if (e.target.checked) zazn.add(e.target.value); else zazn.delete(e.target.value);
  bezSkoku(() => render());
}

export const ekran = { render, klik, zmiana };
