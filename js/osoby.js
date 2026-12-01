// „Osoby do przelewów” (Edytuj dane): dane do rozliczeń z ludźmi – nazwa w przelewie i numer rachunku.
// Zapis w Słowniku, lista „odbiorcy”: nazwa = jak w aplikacji (kontrahent), atrybuty: iban, nazwa_przelewu, uwagi.
// W rozliczeniu (przelew zbiorczy) wybiera się tylko osobę – reszta uzupełnia się sama.

import * as sync from './sync.js';
import { $, esc, uuid, toast, okno, bezSkoku, kwotaTxt, odmiana } from './util.js';
import { dane, wczytajDane } from './dane.js';

export const cyfryRachunku = s => String(s || '').replace(/^PL/i, '').replace(/\D/g, '');
export const ladnyRachunek = s => cyfryRachunku(s).replace(/^(\d{2})(\d{4})(\d{4})(\d{4})(\d{4})(\d{4})(\d{4})$/, '$1 $2 $3 $4 $5 $6 $7');

/** Poprawny polski numer rachunku (NRB): 26 cyfr i suma kontrolna IBAN. */
export function poprawnyRachunek(s) {
  const c = cyfryRachunku(s);
  if (c.length !== 26) return false;
  const przest = c.slice(2) + '2521' + c.slice(0, 2);     // PL = 25 21
  let r = 0;
  for (const z of przest) r = (r * 10 + Number(z)) % 97;
  return r === 1;
}

const aktywny = x => x.aktywna !== false && String(x.aktywna).toUpperCase() !== 'FALSE';
const bezOgonkow = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ł/g, 'l').replace(/Ł/g, 'L').trim();
const norm = s => bezOgonkow(s).toLowerCase().replace(/\s+/g, ' ');

export const atrybutyOsoby = o => { try { return JSON.parse(o?.atrybuty || '{}'); } catch { return {}; } };
export const osobyDoPrzelewow = (zArchiwum = false) => dane.slownik.filter(x => x.lista === 'odbiorcy' && (zArchiwum || aktywny(x)))
  .sort((a, b) => String(a.nazwa).localeCompare(String(b.nazwa), 'pl'));

export function znajdzOsobe(nazwa) {
  const n = norm(nazwa);
  return n ? osobyDoPrzelewow().find(o => norm(o.nazwa) === n) || null : null;
}

/** Zapis osoby (nowej albo istniejącej – po id). */
export async function zapiszOsobe({ id = '', nazwa, nazwa_przelewu = '', iban = '', uwagi = '', aktywna = true }) {
  const ist = id ? dane.slownik.find(x => x.lista === 'odbiorcy' && x.id === id) : znajdzOsobe(nazwa);
  const atr = { ...atrybutyOsoby(ist), iban: cyfryRachunku(iban), nazwa_przelewu: nazwa_przelewu.trim(), uwagi: uwagi.trim() };
  const w = { ...(ist || { lista: 'odbiorcy', id: 'ODB-' + uuid().slice(0, 8), rodzic: '', kolejnosc: '' }),
    nazwa: nazwa.trim(), aktywna, atrybuty: JSON.stringify(atr) };
  await sync.zapisz('SLOWNIK', [w]);
  return w;
}

// ── ekran ──

let form = null;           // { id, nazwa, nazwa_przelewu, iban, uwagi } – edytowana osoba

const pusty = () => ({ id: '', nazwa: '', nazwa_przelewu: '', iban: '', uwagi: '' });

/** Osoby, z którymi coś się rozlicza (pożyczki, planowane wypłaty), a których jeszcze nie ma na liście. */
function propozycje() {
  const znane = new Set(osobyDoPrzelewow(true).map(o => norm(o.nazwa)));
  const imiona = new Map();
  const dodaj = n => { const k = String(n || '').trim(); if (k && !znane.has(norm(k))) imiona.set(norm(k), k); };
  dane.pozyczki.filter(p => p.status !== 'anulowana').forEach(p => dodaj(p.osoba));
  dane.planowane.filter(p => p.status === 'aktywna' && /wypłat|wynagrodz/i.test(p.kategoria || '')).forEach(p => dodaj(p.kontrahent));
  return [...imiona.values()].sort((a, b) => a.localeCompare(b, 'pl')).slice(0, 12);
}

function sumaRozliczen(nazwa) {
  const n = norm(nazwa);
  const r = (dane.rozliczeniaOsob || []).filter(x => x.status !== 'anulowane' && norm(x.osoba) === n);
  return { liczba: r.length, kwota: r.reduce((s, x) => s + (Number(x.kwota) || 0), 0) };
}

function render(arg) {
  if (!form || arg === 'nowa') form = pusty();
  const lista = osobyDoPrzelewow();
  const archiwum = osobyDoPrzelewow(true).filter(o => !aktywny(o));
  const prop = propozycje();
  const wiersz = o => {
    const a = atrybutyOsoby(o);
    const r = sumaRozliczen(o.nazwa);
    return `<li class="wiersz-osoby">
      <span class="srodek"><span class="tytul">${esc(o.nazwa)}</span>
        <span class="opis">${a.nazwa_przelewu && a.nazwa_przelewu !== o.nazwa ? esc(a.nazwa_przelewu) + ' · ' : ''}${a.iban ? `<span class="nr-rachunku">${esc(ladnyRachunek(a.iban))}</span>` : '<i>bez numeru rachunku – tylko gotówka</i>'}</span>
        ${a.uwagi ? `<span class="opis">${esc(a.uwagi)}</span>` : ''}
        ${r.liczba ? `<a class="znacznik" href="#rejestr/${encodeURIComponent(o.nazwa)}">${r.liczba} ${odmiana(r.liczba, 'rozliczenie', 'rozliczenia', 'rozliczeń')} · ${esc(kwotaTxt(r.kwota))}</a>` : ''}</span>
      <button type="button" class="przycisk-maly drugorzedny" data-akcja="os-edytuj" data-v="${esc(o.id)}">${aktywny(o) ? 'Edytuj' : 'Przywróć'}</button></li>`;
  };
  $('#widok').innerHTML = `
  <section class="ekran osoby">
    <a class="wstecz" href="#dane">Edytuj dane</a>
    <h1>Osoby do przelewów</h1>
    <p class="wstep">Wpisz raz dane osoby (np. pracownika). W rozliczeniu pożyczek i wypłat wybierzesz tylko osobę – nazwa w przelewie i numer rachunku uzupełnią się same.</p>
    <form class="karta-ustawien" data-forma="osoba" novalidate>
      <h2>${form.id ? 'Edytuj osobę' : 'Nowa osoba'}</h2>
      <div class="rzad">
        <label class="pole"><span class="etykieta">Imię i nazwisko (jak w aplikacji)</span>
          <input name="os-nazwa" value="${esc(form.nazwa)}" autocomplete="off" placeholder="np. Olek Szczech" list="os-propozycje">
          <datalist id="os-propozycje">${prop.map(p => `<option value="${esc(p)}">`).join('')}</datalist></label>
        <label class="pole"><span class="etykieta">Nazwa odbiorcy w przelewie</span>
          <input name="os-przelew" value="${esc(form.nazwa_przelewu)}" autocomplete="off" maxlength="60" placeholder="jak w banku, np. Aleksander Szczech"></label>
      </div>
      <label class="pole"><span class="etykieta">Numer rachunku</span>
        <input name="os-iban" inputmode="numeric" value="${esc(ladnyRachunek(form.iban) || form.iban)}" autocomplete="off" placeholder="26 cyfr (puste = rozliczenia tylko gotówką)"></label>
      <label class="pole"><span class="etykieta">Uwagi (opcjonalnie)</span>
        <input name="os-uwagi" value="${esc(form.uwagi)}" autocomplete="off" placeholder="np. konfekcja, umowa zlecenie"></label>
      <p class="komunikat blad" data-os-blad hidden></p>
      <div class="przyciski"><button type="submit">${form.id ? 'Zapisz zmiany' : 'Dodaj osobę'}</button>
        ${form.id ? `<button type="button" class="drugorzedny" data-akcja="os-nowa">Anuluj edycję</button>
        <button type="button" class="drugorzedny" data-akcja="os-archiwum">${form.aktywna === false ? 'Przywróć' : 'Przenieś do archiwum'}</button>` : ''}</div>
    </form>
    ${lista.length ? `<section class="dzien"><h2>Zapisane (${lista.length})</h2><ul>${lista.map(wiersz).join('')}</ul></section>`
      : '<p class="pusto">Nie ma jeszcze żadnej osoby.</p>'}
    ${prop.length ? `<section class="dzien"><h2>Z pożyczek i wypłat – jeszcze bez danych</h2><ul>${prop.map(p => `
      <li class="wiersz-osoby"><span class="srodek"><span class="tytul">${esc(p)}</span></span>
        <button type="button" class="przycisk-maly" data-akcja="os-z-propozycji" data-v="${esc(p)}">Uzupełnij dane</button></li>`).join('')}</ul></section>` : ''}
    ${archiwum.length ? `<details class="wiecej"><summary>Archiwum (${archiwum.length})</summary><section class="dzien"><ul>${archiwum.map(wiersz).join('')}</ul></section></details>` : ''}
  </section>`;
}

function zbierz() {
  const f = $('form[data-forma="osoba"]');
  if (!f) return;
  form.nazwa = f.elements['os-nazwa'].value;
  form.nazwa_przelewu = f.elements['os-przelew'].value;
  form.iban = f.elements['os-iban'].value;
  form.uwagi = f.elements['os-uwagi'].value;
}

function blad(tekst) {
  const p = $('[data-os-blad]');
  p.textContent = tekst;
  p.hidden = !tekst;
  if (tekst) p.scrollIntoView({ block: 'center', behavior: 'smooth' });
}

async function submit() {
  zbierz();
  const nazwa = form.nazwa.trim();
  if (!nazwa) return blad('Wpisz imię i nazwisko.');
  const inny = znajdzOsobe(nazwa);
  if (inny && inny.id !== form.id) return blad('Ta osoba już jest na liście – kliknij przy niej „Edytuj”.');
  if (cyfryRachunku(form.iban) && !poprawnyRachunek(form.iban)) return blad('Numer rachunku jest niepoprawny (26 cyfr, suma kontrolna się nie zgadza).');
  await zapiszOsobe({ ...form, nazwa, nazwa_przelewu: form.nazwa_przelewu || nazwa });
  await wczytajDane();
  toast(form.id ? 'Zapisano zmiany.' : `Dodano: ${nazwa}.`, 'ok');
  form = pusty();
  bezSkoku(() => render());
}

async function klik(e) {
  const b = e.target.closest('[data-akcja]');
  if (!b) return;
  const { akcja, v } = b.dataset;
  if (akcja === 'os-edytuj') {
    const o = dane.slownik.find(x => x.lista === 'odbiorcy' && x.id === v);
    if (!o) return;
    if (!aktywny(o)) {
      await sync.zapisz('SLOWNIK', [{ ...o, aktywna: true }]);
      await wczytajDane();
      toast(`Przywrócono: ${o.nazwa}.`, 'ok');
      bezSkoku(() => render());
      return;
    }
    const a = atrybutyOsoby(o);
    form = { id: o.id, nazwa: o.nazwa, nazwa_przelewu: a.nazwa_przelewu || '', iban: a.iban || '', uwagi: a.uwagi || '' };
    render();
    $('form[data-forma="osoba"]')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  } else if (akcja === 'os-nowa') {
    form = pusty();
    bezSkoku(() => render());
  } else if (akcja === 'os-z-propozycji') {
    form = { ...pusty(), nazwa: v, nazwa_przelewu: v };
    render();
    $('input[name="os-iban"]')?.focus();
  } else if (akcja === 'os-archiwum') {
    const o = dane.slownik.find(x => x.lista === 'odbiorcy' && x.id === form.id);
    if (!o) return;
    const tak = await okno('Przenieść do archiwum?', `<p>${esc(o.nazwa)} zniknie z listy wyboru w rozliczeniach. Dane zostaną – można przywrócić.</p>`,
      [{ etykieta: 'Nie', wartosc: false, klasa: 'drugorzedny', autofocus: true }, { etykieta: 'Do archiwum', wartosc: true }]);
    if (!tak) return;
    await sync.zapisz('SLOWNIK', [{ ...o, aktywna: false }]);
    await wczytajDane();
    form = pusty();
    bezSkoku(() => render());
  }
}

export const ekran = { render, klik, submit };
