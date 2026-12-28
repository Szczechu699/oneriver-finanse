// Przelew zbiorczy z kodem QR: kilka planowanych płatności do tej samej osoby (np. wynagrodzenie + zwrot za zakupy)
// jednym przelewem. Kod QR w polskim standardzie banków (rekomendacja ZBP, „kod 2D”):
//   NIP|kraj|numer rachunku (26 cyfr)|kwota w groszach (6 cyfr)|nazwa odbiorcy (≤20)|tytuł (≤32)|||
// Po „Zapłacone” każda pozycja dostaje własną transakcję (z kategorią / spłatą pożyczki), wszystkie ze wspólnym
// podzial_id – import wyciągu łączy je z jednym przelewem po sumie części.
// Dane osób: „Osoby do przelewów” (osoby.js, Słownik „odbiorcy”). Sposób „Gotówka” – bez kodu QR i danych banku.
// Każde rozliczenie dostaje numer RZ-0001/2026 i wiersz w karcie ROZLICZENIA_OSOB (rejestr rozliczeń, rejestr.js).
// Sposób „Z pożyczki”: długi wobec osoby (np. Olek zapłacił za mnie) potrącone z pożyczki, którą ja jej dałem (zakładka
// „Pożyczyłem”) – spłaty bez ruchu na koncie po obu stronach, pożyczka „Pożyczyłem” zmniejsza się o sumę.

import qrcode from '../vendor/qrcode/qrcode.js';
import * as sync from './sync.js';
import { $, esc, zaokr, kwotaTxt, dataLok, dataKrotko, uuid, liczba, liczbaNaTekst, odmiana, toast, okno } from './util.js';
import { dane, wczytajDane, konta, nastepnyTermin, statusDlaKonta, kierunekPlanu, stanPozyczki } from './dane.js';
import { dodajSplate, doZaplatyRaty } from './pozyczki.js';
import { cyfryRachunku, ladnyRachunek, poprawnyRachunek, osobyDoPrzelewow, atrybutyOsoby, znajdzOsobe, zapiszOsobe } from './osoby.js';

const MAKS_GROSZE = 999999;               // pole kwoty w kodzie ZBP ma 6 cyfr (do 9 999,99 zł)

const bezOgonkow = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ł/g, 'l').replace(/Ł/g, 'L')
  .replace(/[|\r\n\t]/g, ' ').replace(/\s{2,}/g, ' ').trim();
export { cyfryRachunku, poprawnyRachunek };

export function tekstKodu({ rachunek, grosze, nazwa, tytul, nip = '' }) {
  return [String(nip).replace(/\D/g, ''), 'PL', cyfryRachunku(rachunek), grosze > MAKS_GROSZE ? '' : String(grosze).padStart(6, '0'),
    bezOgonkow(nazwa).slice(0, 20), bezOgonkow(tytul).slice(0, 32), '', '', ''].join('|');
}

/** Pozycja planowana, którą można dołączyć do przelewu zbiorczego. */
export const mozeZbiorczo = p => p.status === 'aktywna' && kierunekPlanu(p) === 'wypływ' && (p.waluta || 'PLN') === 'PLN';

export function kwotaPozycji(p) {
  if (p.rodzaj === 'rata') {
    const poz = dane.pozyczki.find(x => x.id === p.pozyczka_id);
    if (poz) return doZaplatyRaty(poz, p);
  }
  return Number(p.kwota) || 0;
}

// ── numer rozliczenia ──

/** Następny numer w roku: RZ-0001/2026. */
export function numerRozliczenia(data = dataLok()) {
  const rok = data.slice(0, 4);
  const max = (dane.rozliczeniaOsob || []).reduce((m, r) => {
    const x = /^RZ-(\d+)\/(\d{4})$/.exec(String(r.numer || ''));
    return x && x[2] === rok ? Math.max(m, Number(x[1])) : m;
  }, 0);
  return `RZ-${String(max + 1).padStart(4, '0')}/${rok}`;
}

// ── kod QR ──

function rysujQR(tekst, skala = 8) {
  const qr = qrcode(0, 'M');
  qr.addData(tekst);
  qr.make();
  const n = qr.getModuleCount(), margines = 4;
  const c = document.createElement('canvas');
  c.width = c.height = (n + 2 * margines) * skala;
  const g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = '#000';
  for (let r = 0; r < n; r++) for (let k = 0; k < n; k++) if (qr.isDark(r, k)) g.fillRect((k + margines) * skala, (r + margines) * skala, skala, skala);
  return c;
}

/** Obrazek do pobrania: kod QR + dane przelewu i lista pozycji pod spodem. */
function obrazek(qr, d) {
  const W = Math.max(qr.width, 720), pad = 28;
  const linie = [
    ['b', d.nazwaPrzelewu], ['', ladnyRachunek(d.rachunek)], ['b', kwotaTxt(d.suma)], ['', 'Tytuł: ' + d.tytul], ['s', d.numer + (d.opis ? ' · ' + d.opis : '')], ['', ''],
    ...d.pozycje.map(x => ['s', `• ${x.nazwa} – ${kwotaTxt(x.kwota)}`]),
  ];
  const H = qr.height + pad + linie.length * 30 + pad;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, W, H);
  g.drawImage(qr, (W - qr.width) / 2, 0);
  let y = qr.height + pad;
  for (const [s, t] of linie) {
    g.font = `${s === 'b' ? '700 26px' : s === 's' ? '20px' : '22px'} system-ui, sans-serif`;
    g.fillStyle = s === 's' ? '#444' : '#111';
    g.fillText(t.length > 70 ? t.slice(0, 68) + '…' : t, pad, y);
    y += 30;
  }
  return c;
}

// ── okno rozliczenia ──

const kontaWyboru = () => konta(false, true).filter(k => !k.wirtualne);   // z prywatnymi: wybór bez pokazywania stanu
const norm = s => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
const kontoGotowki = () => (kontaWyboru().find(k => k.typKonta === 'gotowka' && /^got[oó]wka$/i.test(k.nazwa))
  || kontaWyboru().find(k => k.typKonta === 'gotowka'))?.nazwa || '';

/**
 * pozycje: wiersze PLANOWANE (raty pożyczek, wypłaty, zwroty). Przelew: formularz → kod QR → „Zapłacone”;
 * gotówka: formularz → „Zapisz rozliczenie”. Zwraca true, gdy coś zapisano.
 */
export async function przelewZbiorczy(pozycje) {
  const lista_ = pozycje.map(p => ({ p, nazwa: p.nazwa || p.kategoria || p.kontrahent, kwota: zaokr(kwotaPozycji(p)) })).filter(x => x.kwota > 0);
  if (!lista_.length) { toast('Zaznaczone pozycje nie mają kwoty do zapłaty.', 'blad'); return false; }
  const suma = zaokr(lista_.reduce((s, x) => s + x.kwota, 0));
  const nazwyOsob = [...new Set(lista_.map(x => String(x.p.kontrahent || '').trim()).filter(Boolean))];
  const osoba0 = znajdzOsobe(nazwyOsob[0] || '');
  const dzien = dataLok();
  const numer = numerRozliczenia(dzien);
  const tytulDomyslny = `Rozliczenie ${numer}`;
  const kontoBanku = lista_.find(x => x.p.konto && kontaWyboru().some(k => k.nazwa === x.p.konto && k.typKonta !== 'gotowka'))?.p.konto
    || kontaWyboru().find(k => k.nazwa === 'mBank PLN')?.nazwa || kontaWyboru().find(k => k.typKonta !== 'gotowka')?.nazwa || '';
  const osoby = osobyDoPrzelewow();
  const wybranaNazwa = osoba0?.nazwa || nazwyOsob[0] || '';
  const a0 = atrybutyOsoby(osoba0);
  const sposob0 = osoba0 && !a0.iban ? 'gotowka' : 'przelew';
  // potrącenie: same spłaty pożyczek jednej osoby i jej aktywna pożyczka ode mnie (PLN)
  const tylkoPozyczki = lista_.every(x => x.p.rodzaj === 'rata' && dane.pozyczki.some(z => z.id === x.p.pozyczka_id));
  const doPotracenia = tylkoPozyczki && nazwyOsob.length === 1 ? dane.pozyczki
    .filter(z => z.rodzaj === 'udzielona' && z.status === 'aktywna' && (z.waluta || 'PLN') === 'PLN' && norm(z.osoba) === norm(nazwyOsob[0]))
    .map(z => ({ z, zostalo: stanPozyczki(z).pozostalo })).filter(x => x.zostalo > 0) : [];

  const okienko = okno(`Rozliczenie ${kwotaTxt(suma)}`, `
    <ul class="lista-zbiorcza">${lista_.map(x => `<li><span>${esc(x.nazwa)}${x.p.kontrahent ? ` <small>${esc(x.p.kontrahent)}</small>` : ''}</span><b>${esc(kwotaTxt(x.kwota))}</b></li>`).join('')}
      <li class="suma"><span>Razem</span><b>${esc(kwotaTxt(suma))}</b></li></ul>
    ${nazwyOsob.length > 1 ? `<p class="komunikat blad">Pozycje mają różne osoby (${esc(nazwyOsob.join(', '))}) – sprawdź, czy to na pewno jedno rozliczenie.</p>` : ''}
    <fieldset class="pole"><legend>Sposób</legend><div class="chipy">
      <button type="button" class="chip" data-sposob="przelew" aria-pressed="${sposob0 === 'przelew'}">Przelew (kod QR)</button>
      <button type="button" class="chip" data-sposob="gotowka" aria-pressed="${sposob0 === 'gotowka'}">Gotówka</button>
      ${doPotracenia.length ? '<button type="button" class="chip" data-sposob="potracenie" aria-pressed="false">Z pożyczki (Pożyczyłem)</button>' : ''}</div></fieldset>
    <label class="pole" data-tylko-potracenie hidden><span class="etykieta">Potrącić z pożyczki dla: ${esc(nazwyOsob[0] || '')}</span>
      <select name="z-pozyczka">${doPotracenia.map(x => `<option value="${esc(x.z.id)}">${esc(dataKrotko(x.z.data))}${x.z.opis ? ' – ' + esc(x.z.opis) : ''} · zostało ${esc(kwotaTxt(x.zostalo))}</option>`).join('')}</select>
      <span class="podpowiedz">Bez przelewu: długi zostaną spłacone, a ta pożyczka zmniejszy się o ${esc(kwotaTxt(suma))}.</span></label>
    <label class="pole"><span class="etykieta">Osoba</span>
      <select name="z-osoba-wybor">
        ${osoby.map(o => `<option value="${esc(o.nazwa)}" ${o.nazwa === wybranaNazwa ? 'selected' : ''}>${esc(o.nazwa)}</option>`).join('')}
        <option value="" ${osoba0 ? '' : 'selected'}>Inna osoba – wpiszę dane</option>
      </select>
      ${osoby.length ? '' : '<span class="podpowiedz">Dane osób wpisz raz w Edytuj dane → Osoby do przelewów.</span>'}</label>
    <label class="pole" data-inna ${osoba0 ? 'hidden' : ''}><span class="etykieta">Imię i nazwisko (jak w aplikacji)</span><input name="z-osoba" value="${esc(osoba0 ? '' : wybranaNazwa)}" autocomplete="off"></label>
    <div data-tylko-przelew ${sposob0 === 'gotowka' ? 'hidden' : ''}>
      <div class="dane-osoby" data-dane-osoby></div>
      <div data-dane-reczne>
        <label class="pole"><span class="etykieta">Nazwa odbiorcy w przelewie</span><input name="z-nazwa" value="${esc(a0.nazwa_przelewu || wybranaNazwa)}" maxlength="60" autocomplete="off"></label>
        <label class="pole"><span class="etykieta">Numer rachunku odbiorcy</span><input name="z-rachunek" inputmode="numeric" value="${esc(ladnyRachunek(a0.iban || ''))}" placeholder="26 cyfr" autocomplete="off">
          <span class="podpowiedz">Zapamięta się w „Osoby do przelewów”.</span></label>
      </div>
      <label class="pole"><span class="etykieta">Tytuł przelewu (do 32 znaków)</span><input name="z-tytul" value="${esc(tytulDomyslny)}" maxlength="32" autocomplete="off"></label>
      ${Math.round(suma * 100) > MAKS_GROSZE ? '<p class="komunikat blad">Kod QR banków mieści kwoty do 9 999,99 zł – kwotę wpiszesz w aplikacji banku ręcznie.</p>' : ''}
    </div>
    <label class="pole"><span class="etykieta">Za co (opcjonalnie)</span><input name="z-opis" value="" maxlength="120" autocomplete="off" placeholder="np. wypłata za listopad + zwrot za paliwo">
      <span class="podpowiedz">Numer rozliczenia: <b>${esc(numer)}</b> – dopisze się do każdej transakcji i trafi do rejestru rozliczeń.</span></label>
    <div class="rzad">
      <label class="pole" data-konto><span class="etykieta">Z konta</span><select name="z-konto">${kontaWyboru().map(k => `<option data-typ="${esc(k.typKonta)}" ${k.nazwa === (sposob0 === 'gotowka' ? kontoGotowki() : kontoBanku) ? 'selected' : ''}>${esc(k.nazwa)}</option>`).join('')}</select></label>
      <label class="pole"><span class="etykieta">Data</span><input name="z-data" type="date" value="${dzien}"></label>
    </div>
    <p class="komunikat blad" data-z-blad hidden></p>`,
  [{ etykieta: 'Anuluj', wartosc: false, klasa: 'drugorzedny' }, { etykieta: sposob0 === 'gotowka' ? 'Zapisz rozliczenie' : 'Pokaż kod QR', wartosc: true }]);

  const dlg = $('#okno');
  const pole = n => dlg.querySelector(`[name="${n}"]`);
  let sposob = sposob0;
  const przyciskOk = dlg.querySelector('.okno-przyciski button[value="1"]');
  const pokazDaneOsoby = () => {
    const nazwa = pole('z-osoba-wybor').value;
    const o = nazwa ? znajdzOsobe(nazwa) : null;
    const a = atrybutyOsoby(o);
    dlg.querySelector('[data-inna]').hidden = Boolean(o);
    const pelne = Boolean(o && a.iban);
    dlg.querySelector('[data-dane-reczne]').hidden = pelne;
    dlg.querySelector('[data-dane-osoby]').innerHTML = pelne
      ? `<b>${esc(a.nazwa_przelewu || o.nazwa)}</b><span class="nr-rachunku">${esc(ladnyRachunek(a.iban))}</span>` : '';
    if (o) { pole('z-nazwa').value = a.nazwa_przelewu || o.nazwa; pole('z-rachunek').value = ladnyRachunek(a.iban || ''); }
  };
  const ustawSposob = s => {
    sposob = s;
    dlg.querySelectorAll('[data-sposob]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.sposob === s)));
    dlg.querySelector('[data-tylko-przelew]').hidden = s !== 'przelew';
    dlg.querySelector('[data-tylko-potracenie]').hidden = s !== 'potracenie';
    dlg.querySelector('[data-konto]').hidden = s === 'potracenie';
    przyciskOk.textContent = s === 'przelew' ? 'Pokaż kod QR' : 'Zapisz rozliczenie';
    const k = s === 'gotowka' ? kontoGotowki() : s === 'przelew' ? kontoBanku : '';
    if (k) pole('z-konto').value = k;
  };
  pokazDaneOsoby();
  dlg.querySelectorAll('[data-sposob]').forEach(b => b.addEventListener('click', () => ustawSposob(b.dataset.sposob)));
  pole('z-osoba-wybor').addEventListener('change', pokazDaneOsoby);
  pole('z-konto').addEventListener('change', () => {
    const got = pole('z-konto').selectedOptions[0]?.dataset.typ === 'gotowka';
    if (got !== (sposob === 'gotowka')) {
      sposob = got ? 'gotowka' : 'przelew';
      dlg.querySelectorAll('[data-sposob]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.sposob === sposob)));
      dlg.querySelector('[data-tylko-przelew]').hidden = got;
      przyciskOk.textContent = got ? 'Zapisz rozliczenie' : 'Pokaż kod QR';
    }
  });

  const zbierz = () => {
    const wybor = pole('z-osoba-wybor').value;
    const osoba = (wybor || pole('z-osoba').value).trim();
    return {
      numer, sposob, osoba, nazwaPrzelewu: pole('z-nazwa').value.trim() || osoba, rachunek: pole('z-rachunek').value,
      tytul: pole('z-tytul').value.trim() || tytulDomyslny, opis: pole('z-opis').value.trim(),
      konto: sposob === 'potracenie' ? '' : pole('z-konto').value, data: pole('z-data').value || dzien, suma, pozycje: lista_,
      pozyczkaZ: sposob === 'potracenie' ? pole('z-pozyczka').value : '',
    };
  };
  const sprawdz = d => {
    if (!d.osoba) return 'Wybierz albo wpisz osobę.';
    if (d.sposob === 'potracenie') {
      const x = doPotracenia.find(y => y.z.id === d.pozyczkaZ);
      if (!x) return 'Wybierz pożyczkę do potrącenia.';
      return d.suma > x.zostalo + 0.005 ? `Z tej pożyczki zostało ${kwotaTxt(x.zostalo)} – zaznacz mniej pozycji albo rozlicz przelewem lub gotówką.` : '';
    }
    if (!d.konto) return 'Wybierz konto.';
    if (d.sposob === 'przelew') {
      if (!poprawnyRachunek(d.rachunek)) return 'Numer rachunku jest niepoprawny (26 cyfr, suma kontrolna się nie zgadza).';
      if (!d.nazwaPrzelewu) return 'Wpisz nazwę odbiorcy w przelewie.';
    }
    return '';
  };
  let d = null;
  dlg.querySelector('form').addEventListener('submit', e => {
    if (e.submitter?.value !== '1') return;
    d = zbierz();
    const b = sprawdz(d);
    if (b) {
      e.preventDefault();
      const p = dlg.querySelector('[data-z-blad]');
      p.textContent = b; p.hidden = false;
      p.scrollIntoView({ block: 'nearest' });
    }
  });
  const ok = await okienko;
  if (!ok || !d) return false;

  // dane osoby zapamiętujemy (nowa osoba albo uzupełniony rachunek)
  const ist = znajdzOsobe(d.osoba);
  const ia = atrybutyOsoby(ist);
  if (d.sposob === 'przelew' && (!ist || cyfryRachunku(ia.iban) !== cyfryRachunku(d.rachunek) || (ia.nazwa_przelewu || '') !== d.nazwaPrzelewu)) {
    zapiszOsobe({ id: ist?.id || '', nazwa: d.osoba, nazwa_przelewu: d.nazwaPrzelewu, iban: d.rachunek, uwagi: ia.uwagi || '' }).catch(() => {});
  } else if (!ist) {
    zapiszOsobe({ nazwa: d.osoba, nazwa_przelewu: d.osoba }).catch(() => {});
  }

  if (d.sposob !== 'przelew') {
    await zapiszRozliczenie(d);
    toast(`Zapisano rozliczenie ${d.sposob === 'gotowka' ? 'gotówkowe' : 'z pożyczki'} ${d.numer}: ${kwotaTxt(suma)}.`, 'ok', 6000);
    return true;
  }

  const tekst = tekstKodu({ rachunek: d.rachunek, grosze: Math.round(suma * 100), nazwa: d.nazwaPrzelewu, tytul: d.tytul });
  const qr = rysujQR(tekst);
  const img = obrazek(qr, d);
  const url = img.toDataURL('image/png');
  const plik = `Przelew ${bezOgonkow(d.nazwaPrzelewu)} ${liczbaNaTekst(suma)} zl ${d.data}.png`;
  const dane2 = `${d.nazwaPrzelewu}\n${ladnyRachunek(d.rachunek)}\n${liczbaNaTekst(suma)} zł\n${d.tytul}`;

  const pokaz = okno('Kod QR do przelewu', `
    <div class="kod-qr"><img src="${url}" alt="Kod QR przelewu ${esc(kwotaTxt(suma))} dla ${esc(d.nazwaPrzelewu)}"></div>
    <p class="podpowiedz">W aplikacji banku wybierz skanowanie kodu QR (mBank: „Zeskanuj i zapłać”, Erste: skanuj albo dodaj zdjęcie) i nakieruj aparat na kod na ekranie komputera albo wczytaj pobrany obrazek. Sprawdź dane przed zatwierdzeniem.</p>
    <div class="przyciski">
      <a class="przycisk drugorzedny" href="${url}" download="${esc(plik)}">Pobierz obrazek</a>
      ${navigator.canShare ? '<button type="button" class="drugorzedny" data-qr="udostepnij">Udostępnij / zapisz w zdjęciach</button>' : ''}
      <button type="button" class="drugorzedny" data-qr="kopiuj">Kopiuj dane przelewu</button>
    </div>
    <p class="podpowiedz">Po wysłaniu przelewu kliknij „Zapłacone” – każda pozycja dostanie swoją transakcję (z kategorią), rozliczenie ${esc(d.numer)} trafi do rejestru, a import wyciągu połączy je z tym jednym przelewem.</p>`,
  [{ etykieta: 'Zamknij', wartosc: false, klasa: 'drugorzedny' }, { etykieta: 'Zapłacone', wartosc: true }]);
  const dlg2 = $('#okno');
  dlg2.classList.add('okno-szerokie');
  dlg2.querySelector('[data-qr="kopiuj"]')?.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(dane2); toast('Skopiowano dane przelewu.', 'ok'); } catch { toast(dane2, '', 8000); }
  });
  dlg2.querySelector('[data-qr="udostepnij"]')?.addEventListener('click', async () => {
    try {
      const blob = await (await fetch(url)).blob();
      const f = new File([blob], plik, { type: 'image/png' });
      if (navigator.canShare({ files: [f] })) await navigator.share({ files: [f], title: d.tytul });
      else await navigator.share({ title: d.tytul, text: dane2 });
    } catch { /* anulowane */ }
  });
  const zaplacone = await pokaz;
  dlg2.classList.remove('okno-szerokie');
  if (!zaplacone) return false;
  await zapiszRozliczenie(d);
  toast(`Zapisano rozliczenie ${d.numer}: ${kwotaTxt(suma)} (${lista_.length} ${odmiana(lista_.length, 'pozycja', 'pozycje', 'pozycji')}).`, 'ok', 6000);
  return true;
}

/** Transakcje do każdej pozycji ze wspólnym podzial_id; raty pożyczek jako spłaty; wpis w rejestrze ROZLICZENIA_OSOB. */
async function zapiszRozliczenie(d) {
  const podzial = uuid();
  const dopisek = [d.numer, d.opis].filter(Boolean).join(': ').slice(0, 300);
  const transakcje = [], plany = [], wpisy = [];
  for (const { p, kwota, nazwa } of d.pozycje.filter(x => x.p.rodzaj !== 'rata')) {
    const t = {
      id: uuid(), typ: 'wydatek', id_pary: '', podzial_id: podzial, data_operacji: d.data, konto: d.konto, kwota, waluta: 'PLN', kurs: 1, kwota_pln: kwota,
      kategoria: p.kategoria || '', podkategoria: p.podkategoria || '', zrodlo_przychodu: '', kontrahent: p.kontrahent || d.osoba || p.nazwa || '',
      podmiot: p.podmiot || '', tagi: p.tagi || '', nr_dokumentu: d.numer, opis: [p.opis || p.nazwa, dopisek].filter(Boolean).join(' · '), zalacznik: '',
      budzet: p.budzet || '', cel: '', pozyczka_id: '', planowana_id: p.id, planowany_termin: p.nastepna_data,
      status: statusDlaKonta(d.konto), zrodlo: 'ręczny',
    };
    transakcje.push(t);
    wpisy.push({ planowana_id: p.id, nazwa, kwota, transakcja_id: t.id, termin: p.nastepna_data, rodzaj: p.rodzaj || '' });
    const nastepny = nastepnyTermin(p);
    plany.push(nastepny ? { ...p, nastepna_data: nastepny } : { ...p, status: 'zakończona' });
  }
  if (transakcje.length) {
    await sync.zapiszWiele([{ karta: 'TRANSAKCJE', wiersze: transakcje }, { karta: 'PLANOWANE', wiersze: plany }]);
    await wczytajDane();
  }
  for (const { p, kwota, nazwa } of d.pozycje.filter(x => x.p.rodzaj === 'rata')) {
    const poz = dane.pozyczki.find(x => x.id === p.pozyczka_id);
    if (!poz) continue;
    const t = await dodajSplate(poz, { kwota, data: d.data, konto: d.konto, rata: p, podzial_id: podzial, opis: dopisek });
    wpisy.push({ planowana_id: p.id, nazwa, kwota, transakcja_id: t.id, pozyczka_id: poz.id, rodzaj: 'rata' });
  }
  const zPozyczki = d.sposob === 'potracenie' && dane.pozyczki.find(x => x.id === d.pozyczkaZ);
  if (zPozyczki) {
    const t = await dodajSplate(zPozyczki, { kwota: d.suma, data: d.data, konto: '', podzial_id: podzial, opis: dopisek });
    wpisy.push({ planowana_id: '', nazwa: `Potrącone z pożyczki z ${dataKrotko(zPozyczki.data)}`, kwota: -d.suma, transakcja_id: t.id, pozyczka_id: zPozyczki.id, rodzaj: 'rata' });
  }
  await sync.zapisz('ROZLICZENIA_OSOB', [{
    id: uuid(), numer: d.numer, data: d.data, osoba: d.osoba, sposob: { gotowka: 'gotówka', potracenie: 'z pożyczki' }[d.sposob] || 'przelew', konto: d.konto,
    kwota: d.suma, tytul: d.sposob === 'przelew' ? d.tytul : '', opis: d.opis, pozycje: JSON.stringify(wpisy), podzial_id: podzial, status: 'aktywne',
  }]);
  await wczytajDane();
}
