// „🎤 Dodaj głosowo” (#glos) – wariant A: dyktowanie offline klawiaturą + kolejka.
// Mówisz do pola tekstu mikrofonem z klawiatury (Gboard z pobranym polskim, dyktowanie iPhone'a, Wispr Flow) – działa bez internetu.
// Przycisk 🎤 w aplikacji (rozpoznawanie mowy przeglądarki) potrzebuje internetu.
// Analiza regułami w telefonie (glos-analiza.js) → karty transakcji do sprawdzenia → zapis do kolejki (wysyłka sama po powrocie internetu).
// Frazy z kłopotami, poprawkami, porzucone i zgłoszone trafiają do rejestru GLOS_FRAZY (aplikacja = finanse).

import * as sync from './sync.js';
import { ustawienia } from './api.js';
import { $, esc, kwotaTxt, liczba, liczbaNaTekst, zaokr, uuid, toast, okno, bezSkoku, dataSlownie, dataLok } from './util.js';
import {
  dane, wczytajDane, lista, atrybuty, konta, glowne, podrzedne, podmioty, podmiotKonta, statusDlaKonta, czyWirtualne, czyKontoPrywatne,
  walutaKonta, waluty, PRYWATNE,
} from './dane.js';
import { analizuj, normalizuj } from './glos-analiza.js';
import * as formularz from './formularz.js';

const KLUCZ = 'or-finanse-glos';
const pusty = () => ({ tekst: '', zrodlo: '', pop: {}, odlozone: '' });
let g = (() => { try { return { ...pusty(), ...JSON.parse(localStorage.getItem(KLUCZ) || '{}') }; } catch { return pusty(); } })();
const zachowaj = () => { try { localStorage.setItem(KLUCZ, JSON.stringify(g)); } catch { /* bez znaczenia */ } };

const SR = typeof window !== 'undefined' ? (window.SpeechRecognition || window.webkitSpeechRecognition) : null;
let rozp = null, slucha = false, zapisuje = false;

const TYPY = [['wydatek', 'Wydatek'], ['wpływ', 'Wpływ'], ['przeksięgowanie', 'Przelew między kontami']];

// ───────── kontekst analizy z danych aplikacji ─────────

function osoby() {
  const s = new Set();
  lista('odbiorcy').forEach(x => s.add(x.nazwa));
  dane.pozyczki.forEach(p => p.osoba && s.add(p.osoba));
  dane.transakcje.forEach(t => t.osoba && s.add(t.osoba));
  return [...s].filter(Boolean);
}

let ctxDla = null, ctx = null;
function kontekst() {
  if (ctx && ctxDla === dane.slownik && ctx.dzis === dataLok() && ctx.ileT === dane.transakcje.length) return ctx;
  const kat = typ => glowne(typ).map(k => ({ nazwa: k.nazwa, pod: podrzedne(typ, k.nazwa).map(p => p.nazwa) }));
  // reguły ze Słownika (InPost → Wysyłki); rodzic = id kategorii kosztów albo źródła przychodu
  const reguly = lista('reguly_kategorii').map(r => {
    const a = atrybuty(r);
    const kk = dane.slownik.find(x => (x.lista === 'kategorie_kosztow' || x.lista === 'zrodla_przychodu') && x.id === r.rodzic);
    if (!kk) return null;
    const typ = kk.lista === 'zrodla_przychodu' ? 'wpływ' : 'wydatek';
    const glowna = kk.rodzic ? dane.slownik.find(x => x.lista === kk.lista && x.id === kk.rodzic) : kk;
    return { tekst: a.tekst || r.nazwa, typ, kategoria: glowna?.nazwa || kk.nazwa, podkategoria: kk.rodzic ? kk.nazwa : '' };
  }).filter(Boolean);
  // kontrahenci z historii (najczęstsi) i ich kategorie
  const hist = new Map();
  dane.transakcje.forEach(t => {
    if (!t.kontrahent || t.status === 'anulowana' || !(t.typ === 'wydatek' || t.typ === 'wpływ')) return;
    const k = normalizuj(t.kontrahent) + '|' + t.typ;
    const kat = t.typ === 'wpływ' ? t.zrodlo_przychodu : t.kategoria;
    if (!kat) return;
    const m = hist.get(k) || { nazwa: t.kontrahent, ile: 0, kat: new Map(), podmiot: new Map() };
    m.ile++;
    if (t.podmiot) m.podmiot.set(t.podmiot, (m.podmiot.get(t.podmiot) || 0) + 1);
    const kk = kat + '|' + (t.typ === 'wydatek' ? t.podkategoria || '' : '');
    m.kat.set(kk, (m.kat.get(kk) || 0) + 1);
    hist.set(k, m);
  });
  const kontrahenci = [...new Set([...hist.values()].sort((a, b) => b.ile - a.ile).map(m => m.nazwa))].slice(0, 400);
  ctx = {
    konta: konta().map(k => ({ nazwa: k.nazwa, waluta: k.waluta, typKonta: k.typKonta })),
    kategorie: { wydatek: kat('wydatek'), 'wpływ': kat('wpływ') },
    podmioty: podmioty(), osoby: osoby(), kontrahenci, reguly,
    historia: (kontrahent, typ) => {
      const m = hist.get(normalizuj(kontrahent) + '|' + typ);
      if (!m) return null;
      const [kk] = [...m.kat.entries()].sort((a, b) => b[1] - a[1])[0] || [];
      if (!kk) return null;
      const [kategoria, podkategoria] = kk.split('|');
      return { kategoria, podkategoria, podmiot: [...m.podmiot.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || '' };
    },
    dzis: dataLok(), ileT: dane.transakcje.length,
  };
  ctxDla = dane.slownik;
  return ctx;
}

// ───────── analiza + poprawki ręczne ─────────

/** Transakcje z tekstu: wynik analizy z naniesionymi poprawkami (g.pop[tekst transakcji]). */
function transakcje() {
  return analizuj(g.tekst, kontekst()).map(r => {
    const p = g.pop[r.tekst] || {};
    const w = { ...r.w, ...p };
    if (p.typ && p.typ !== r.w.typ && !('kategoria' in p)) { w.kategoria = ''; w.podkategoria = ''; }
    if (!w.podmiot && w.kontrahent && w.typ !== 'przeksięgowanie') w.podmiot = kontekst().historia(w.kontrahent, w.typ)?.podmiot || '';
    if (!w.podmiot && w.konto) w.podmiot = podmiotKonta(w.konto);
    if (w.podmiot && !podmioty().includes(w.podmiot)) w.podmiot = '';
    if (w.konto && czyKontoPrywatne(w.konto) && w.typ !== 'przeksięgowanie') w.podmiot = PRYWATNE;
    if (w.konto && walutaKonta(w.konto)) w.waluta = walutaKonta(w.konto);
    const blokady = [];
    if (!(Number(w.kwota) > 0)) blokady.push('Brak kwoty.');
    if (!w.konto) blokady.push('Wybierz konto.');
    if (w.typ === 'przeksięgowanie') {
      if (!w.konto_docelowe) blokady.push('Wybierz konto docelowe.');
      else if (w.konto === w.konto_docelowe) blokady.push('Konto źródłowe i docelowe są takie same.');
      else if (walutaKonta(w.konto_docelowe) && walutaKonta(w.konto_docelowe) !== w.waluta) blokady.push('Konta w różnych walutach – zapisz w formularzu jako wymianę.');
    } else {
      if (!w.kategoria) blokady.push(w.typ === 'wpływ' ? 'Wybierz źródło przychodu.' : 'Wybierz kategorię.');
      if (!w.podmiot && podmioty().length) blokady.push('Wybierz podmiot (INCO / OFI).');
    }
    if (!w.data) blokady.push('Brak daty.');
    return { ...r, w, blokady, surowe: r };
  });
}

// ───────── widok ─────────

function opcje(lista_, wybrana, pusta = '') {
  return (pusta !== null ? `<option value="">${esc(pusta)}</option>` : '')
    + lista_.map(([v, e]) => `<option value="${esc(v)}" ${v === wybrana ? 'selected' : ''}>${esc(e)}</option>`).join('');
}

function htmlKarty(t, i) {
  const w = t.w;
  const przeks = w.typ === 'przeksięgowanie';
  const kontaL = konta().map(k => [k.nazwa, k.nazwa]);
  const katL = przeks ? [] : glowne(w.typ).flatMap(k => [[k.nazwa + '|', k.nazwa],
    ...podrzedne(w.typ, k.nazwa).map(p => [k.nazwa + '|' + p.nazwa, `\u00a0\u00a0${k.nazwa} › ${p.nazwa}`])]);
  const klasa = { wydatek: 'wydatek', 'wpływ': 'wplyw', 'przeksięgowanie': 'przeks' }[w.typ];
  const zrodloKat = { 'reguła': 'z reguły', historia: 'jak ostatnio u tego kontrahenta', 'słowo': 'z rozpoznanego słowa' }[t.surowe.w.zrodla?.kategoria] || '';
  const pole = (nazwa, etykieta, html, szer = '') => `<label class="pole-glos ${szer}"><span class="etykieta">${etykieta}</span>${html}</label>`;
  return `<article class="karta-glos typ-${klasa}" data-i="${i}">
    <header>
      <span class="kwota-glos">${w.kwota > 0 ? esc(kwotaTxt(w.kwota, w.waluta)) : '— zł'}</span>
      <span class="znacznik">${esc(TYPY.find(x => x[0] === w.typ)?.[1] || w.typ)}</span>
      <span class="data-glos">${esc(dataSlownie(w.data))}</span>
    </header>
    <p class="cytat-glos">„${esc(t.tekst)}”</p>
    <div class="pola-glos">
      ${pole('typ', 'Rodzaj', `<select data-pole="typ">${opcje(TYPY, w.typ, null)}</select>`)}
      ${pole('kwota', 'Kwota', `<input data-pole="kwota" inputmode="decimal" value="${esc(w.kwota ? liczbaNaTekst(w.kwota) : '')}" placeholder="0,00">`)}
      ${!walutaKonta(w.konto) ? pole('waluta', 'Waluta', `<select data-pole="waluta">${opcje(waluty().map(x => [x, x]), w.waluta, null)}</select>`) : ''}
      ${pole('konto', przeks ? 'Z konta' : 'Konto', `<select data-pole="konto">${opcje(kontaL, w.konto, '— wybierz —')}</select>`, 'szerokie')}
      ${przeks ? pole('konto_docelowe', 'Na konto', `<select data-pole="konto_docelowe">${opcje(kontaL, w.konto_docelowe, '— wybierz —')}</select>`, 'szerokie') : `
      ${pole('kategoria', w.typ === 'wpływ' ? 'Źródło przychodu' : 'Kategoria', `<select data-pole="kategoria">${opcje(katL, w.kategoria ? w.kategoria + '|' + (w.podkategoria || '') : '', '— wybierz —')}</select>
        ${zrodloKat && w.kategoria && !('kategoria' in (g.pop[t.tekst] || {})) ? `<span class="podpowiedz">${esc(zrodloKat)}</span>` : ''}`, 'szerokie')}
      ${pole('kontrahent', w.typ === 'wpływ' ? 'Od kogo' : 'Kontrahent', `<input data-pole="kontrahent" value="${esc(w.kontrahent)}" autocomplete="off" list="gl-kontrahenci">`)}
      ${pole('podmiot', 'Podmiot', `<select data-pole="podmiot" ${w.konto && czyKontoPrywatne(w.konto) ? 'disabled' : ''}>${opcje(podmioty().map(x => [x, x]), w.podmiot, '—')}</select>`)}`}
      ${pole('data', 'Data', `<input type="date" data-pole="data" value="${esc(w.data)}">`)}
      ${pole('osoba', 'Osoba', `<input data-pole="osoba" value="${esc(w.osoba)}" autocomplete="off" list="gl-osoby" placeholder="opcjonalnie">`)}
      ${pole('opis', 'Opis', `<input data-pole="opis" value="${esc(w.opis)}" autocomplete="off" placeholder="opcjonalnie">`, 'cale')}
    </div>
    ${t.blokady.length ? `<ul class="blokady-glos">${t.blokady.map(b => `<li>${esc(b)}</li>`).join('')}</ul>` : ''}
    ${t.uwagi.length ? `<ul class="uwagi-glos">${t.uwagi.map(b => `<li>${esc(b)}</li>`).join('')}</ul>` : ''}
    <div class="przyciski">
      <button type="button" data-akcja="gl-zapisz" data-v="${i}" ${t.blokady.length ? 'disabled' : ''}>✓ Zapisz</button>
      <button type="button" class="drugorzedny" data-akcja="gl-formularz" data-v="${i}">Popraw w formularzu</button>
      <button type="button" class="drugorzedny" data-akcja="gl-pomin" data-v="${i}" aria-label="Pomiń tę transakcję">✕</button>
    </div>
  </article>`;
}

function htmlWynikow() {
  if (!g.tekst.trim()) {
    return `<p class="pusto">Powiedz np.: <i>„Wydatek 120 złotych, mBank, paliwo, Orlen, INCO, wczoraj, opis tankowanie na kiermasz”</i>.
      Kilka transakcji – każdą w nowej linii albo po słowie „następna”.</p>`;
  }
  const lista_ = transakcje();
  if (!lista_.length) return '<p class="pusto">Nic nie rozpoznałem – powiedz kwotę i konto.</p>';
  const gotowe = lista_.filter(t => !t.blokady.length).length;
  return lista_.map(htmlKarty).join('')
    + (lista_.length > 1 ? `<div class="przyciski zapisz-wszystkie"><button type="button" data-akcja="gl-zapisz-wszystkie" ${gotowe ? '' : 'disabled'}>
        ✓ Zapisz ${gotowe === lista_.length ? `wszystkie (${gotowe})` : `gotowe (${gotowe} z ${lista_.length})`}</button></div>` : '');
}

function odswiezWyniki() {
  const el = $('#gl-wyniki');
  if (el) el.innerHTML = htmlWynikow();
}

function render() {
  formularz.porzucGlos();      // wrócono z formularza bez zapisu – „Przywróć” odda tekst, formularz zaczyna od nowa
  const kontrahenci = kontekst().kontrahenci.slice(0, 200);
  $('#widok').innerHTML = `
  <section class="ekran glos">
    <a class="wstecz" href="#dodaj">Dodaj ręcznie</a>
    <h1>🎤 Dodaj głosowo</h1>
    <p class="wstep">Dotknij pola i naciśnij <b>mikrofon na klawiaturze</b> – działa bez internetu (Gboard z pobranym polskim, dyktowanie iPhone'a).
      Zapis trafia do kolejki i wyśle się sam, gdy wróci internet.</p>
    <details class="wiecej jak-mowic"><summary>Jak mówić</summary>
      <p><b>[wydatek | wpływ | przelew], [kwota] [waluta], [konto], [kategoria], [kontrahent], [INCO | OFI | prywatne], [data], opis …</b></p>
      <ul>
        <li>„Wydatek 120 złotych, mBank, paliwo, Orlen, INCO, wczoraj, opis tankowanie na kiermasz”</li>
        <li>„Wpływ 350 zł, Revolut, stoiska i kiermasze, od Anny Kowalskiej, 3 grudnia”</li>
        <li>„Przelew 500 zł z mBanku na Revolut”, „Wypłata z bankomatu 200 zł mBank”</li>
        <li>Data: dziś, wczoraj, przedwczoraj, w piątek, 3 grudnia, 3.12. Bez daty = dziś.</li>
        <li>Osoba: „osoba Olek”. Kilka transakcji: nowa linia albo słowo „następna”.</li>
      </ul>
    </details>
    ${g.odlozone ? `<p class="odlozone-glos">Przeniesione do formularza: „${esc(g.odlozone)}”
      <button type="button" class="przycisk-maly drugorzedny" data-akcja="gl-przywroc">Przywróć</button></p>` : ''}
    <label class="pole"><span class="etykieta">Co mówisz</span>
      <textarea id="gl-tekst" data-pole="tekst" rows="4" autocomplete="off" autocapitalize="sentences" spellcheck="false"
        placeholder="Wydatek 120 złotych, mBank, paliwo, Orlen, INCO, wczoraj…">${esc(g.tekst)}</textarea></label>
    <p id="gl-chwilowy" class="podpowiedz" hidden></p>
    <div class="przyciski">
      ${SR ? `<button type="button" class="${slucha ? 'nagrywa' : 'drugorzedny'}" data-akcja="gl-mikrofon" ${navigator.onLine || slucha ? '' : 'disabled'}>
        ${slucha ? '■ Zatrzymaj' : '🎤 Mów (internet)'}</button>` : ''}
      <button type="button" class="drugorzedny" data-akcja="gl-wyczysc" ${g.tekst ? '' : 'disabled'}>Wyczyść</button>
      <button type="button" class="drugorzedny" data-akcja="gl-zglos" ${g.tekst ? '' : 'disabled'}>⚑ Zgłoś frazę</button>
    </div>
    ${SR && !navigator.onLine ? '<p class="podpowiedz">Bez internetu przycisk 🎤 nie działa – dyktuj mikrofonem z klawiatury.</p>' : ''}
    <datalist id="gl-kontrahenci">${kontrahenci.map(k => `<option value="${esc(k)}">`).join('')}</datalist>
    <datalist id="gl-osoby">${osoby().map(k => `<option value="${esc(k)}">`).join('')}</datalist>
    <div id="gl-wyniki">${htmlWynikow()}</div>
  </section>`;
}

// ───────── mikrofon w aplikacji (Web Speech – potrzebny internet) ─────────

function startMowy() {
  if (!SR) return;
  try {
    rozp = new SR();
    rozp.lang = 'pl-PL'; rozp.continuous = true; rozp.interimResults = true; rozp.maxAlternatives = 1;
    rozp.onresult = e => {
      let fin = '', tmp = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const t = e.results[i][0].transcript;
        if (e.results[i].isFinal) fin += t; else tmp += t;
      }
      if (fin.trim()) {
        g.tekst = (g.tekst.trim() ? g.tekst.trim().replace(/[,.]?$/, ', ') : '') + fin.trim();
        zachowaj();
        const ta = $('#gl-tekst'); if (ta) ta.value = g.tekst;
        odswiezWyniki();
      }
      const c = $('#gl-chwilowy'); if (c) { c.textContent = tmp; c.hidden = !tmp; }
    };
    rozp.onerror = e => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') { slucha = false; toast('Brak dostępu do mikrofonu – zezwól w ustawieniach przeglądarki albo dyktuj klawiaturą.', 'blad', 7000); bezSkoku(render); }
      else if (e.error === 'network') { slucha = false; toast('Rozpoznawanie mowy potrzebuje internetu – dyktuj mikrofonem z klawiatury.', 'blad', 6000); bezSkoku(render); }
    };
    rozp.onend = () => { if (slucha) { try { rozp.start(); } catch { slucha = false; bezSkoku(render); } } else bezSkoku(render); };
    rozp.start();
    slucha = true; g.zrodlo = 'mikrofon'; zachowaj();
    navigator.vibrate?.(30);
  } catch (err) { slucha = false; toast('Nie udało się włączyć mikrofonu: ' + (err?.message || err), 'blad', 6000); }
}
function stopMowy() { slucha = false; try { rozp?.stop(); } catch { /* już zatrzymane */ } }

// ───────── rejestr fraz (GLOS_FRAZY) ─────────

const POLA = ['typ', 'kwota', 'waluta', 'konto', 'konto_docelowe', 'kategoria', 'podkategoria', 'kontrahent', 'podmiot', 'data', 'osoba', 'opis'];
function poprawkiTransakcji(t) {
  const p = g.pop[t.tekst] || {};
  return Object.keys(p).filter(k => POLA.includes(k) && String(p[k] ?? '') !== String(t.surowe.w[k] ?? ''))
    .map(k => ({ co: k, uslyszano: t.surowe.w[k] ?? '', wybrano: p[k] }));
}

/** wynikTyp: zapisane | do formularza | porzucone | zgłoszone. Gładkie zapisy bez poprawek nie trafiają do rejestru. */
function zapiszFraze(wynikTyp, lista_, { numer = '', uwagi = '' } = {}) {
  if (!lista_.length) return;
  const problemy = lista_.flatMap(t => [...t.surowe.blokady, ...t.surowe.uwagi]);
  const pop = lista_.flatMap(poprawkiTransakcji);
  if (!problemy.length && !pop.length && wynikTyp === 'zapisane') return;
  const t = new Date(); const d = n => String(n).padStart(2, '0');
  const u = ustawienia();
  sync.zapisz('GLOS_FRAZY', [{
    id: uuid(), czas: `${t.getFullYear()}-${d(t.getMonth() + 1)}-${d(t.getDate())} ${d(t.getHours())}:${d(t.getMinutes())}`,
    aplikacja: 'finanse', urzadzenie: u.kto || '', zrodlo: g.zrodlo || 'klawiatura', tekst: lista_.map(x => x.tekst).join('\n'),
    problemy: [...new Set(problemy)].join(' | '), poprawki: pop.length ? JSON.stringify(pop) : '', wynik: wynikTyp, numer, uwagi, status: 'nowe',
  }]).catch(() => {});
}

// ───────── zapis transakcji ─────────

function kurs(waluta, kwota) { return waluta === 'PLN' ? { kurs: 1, kwota_pln: kwota } : { kurs: '', kwota_pln: '' }; }

function wierszeZ(w) {
  const kwota = zaokr(Number(w.kwota));
  const wal = w.waluta || 'PLN';
  const wspolne = { data_operacji: w.data, tagi: '', osoba: String(w.osoba || '').trim(), nr_dokumentu: '', opis: String(w.opis || '').trim(), zalacznik: '', dowod: '' };
  if (w.typ === 'przeksięgowanie') {
    const para = uuid();
    const wirt = czyWirtualne(w.konto) || czyWirtualne(w.konto_docelowe);
    const noga = (typ, konto) => ({
      ...wspolne, id: uuid(), typ, id_pary: para, podzial_id: '', konto, kwota, waluta: wal, ...kurs(wal, kwota),
      kategoria: '', podkategoria: '', zrodlo_przychodu: '', kontrahent: '', podmiot: '', budzet: '', cel: '',
      status: wirt ? 'bez ruchu na koncie' : statusDlaKonta(konto), zrodlo: 'głos',
    });
    return [noga('przeksięgowanie-wypływ', w.konto), noga('przeksięgowanie-wpływ', w.konto_docelowe)];
  }
  return [{
    ...wspolne, id: uuid(), typ: w.typ, id_pary: '', podzial_id: '', konto: w.konto, kwota, waluta: wal, ...kurs(wal, kwota),
    kategoria: w.typ === 'wydatek' ? w.kategoria : '', podkategoria: w.typ === 'wydatek' ? w.podkategoria || '' : '',
    zrodlo_przychodu: w.typ === 'wpływ' ? w.kategoria : '',
    kontrahent: String(w.kontrahent || '').trim(), podmiot: w.podmiot || '', budzet: '', cel: '', pozycja_budzetu: '',
    status: statusDlaKonta(w.konto), zrodlo: 'głos',
  }];
}

/** Usuwa z tekstu transakcje o podanych indeksach (zostaje reszta, każda w osobnej linii). */
function usunZTekstu(lista_, indeksy) {
  const zostaw = lista_.filter((_, i) => !indeksy.includes(i));
  indeksy.forEach(i => delete g.pop[lista_[i].tekst]);
  g.tekst = zostaw.map(t => t.tekst).join('\n');
  if (!g.tekst) { g.pop = {}; g.zrodlo = ''; }
  zachowaj();
}

async function zapisz(indeksy) {
  if (zapisuje) return;
  const lista_ = transakcje();
  const doZapisu = indeksy.filter(i => lista_[i] && !lista_[i].blokady.length);
  if (!doZapisu.length) { toast(lista_[indeksy[0]]?.blokady[0] || 'Nie ma czego zapisać.', 'blad', 6000); return; }
  zapisuje = true; stopMowy();
  try {
    const wiersze = doZapisu.flatMap(i => wierszeZ(lista_[i].w));
    await sync.zapisz('TRANSAKCJE', wiersze);
    zapiszFraze('zapisane', doZapisu.map(i => lista_[i]));
    const suma = doZapisu.map(i => lista_[i].w);
    usunZTekstu(lista_, doZapisu);
    await wczytajDane();
    const offline = !navigator.onLine;
    toast((suma.length === 1 ? `Zapisano ${suma[0].typ === 'przeksięgowanie' ? 'przelew' : suma[0].typ} ${kwotaTxt(suma[0].kwota, suma[0].waluta)}.`
      : `Zapisano ${suma.length} transakcje.`) + (offline ? ' Wyślę po powrocie internetu.' : ''), 'ok', 5000);
  } finally {
    zapisuje = false;
    bezSkoku(render);
  }
}

// ───────── zdarzenia ─────────

function ustawPole(i, pole, wartosc) {
  const lista_ = transakcje();
  const t = lista_[i];
  if (!t) return;
  const p = { ...(g.pop[t.tekst] || {}) };
  if (pole === 'kategoria') { const [k, pod] = String(wartosc).split('|'); p.kategoria = k || ''; p.podkategoria = pod || ''; }
  else if (pole === 'kwota') p.kwota = zaokr(liczba(wartosc)) || 0;
  else if (pole === 'konto') { p.konto = wartosc; if (!('podmiot' in p)) p.podmiot = ''; }
  else p[pole] = wartosc;
  g.pop[t.tekst] = p;
  zachowaj();
  bezSkoku(odswiezWyniki);
}

async function klik(e) {
  const b = e.target.closest('[data-akcja]');
  if (!b) return;
  const { akcja, v } = b.dataset;
  const i = Number(v);
  if (akcja === 'gl-mikrofon') {
    if (slucha) stopMowy(); else startMowy();
    bezSkoku(render);
  } else if (akcja === 'gl-wyczysc') {
    const lista_ = transakcje();
    const tak = await okno('Wyczyścić?', '<p>Tekst i rozpoznane transakcje znikną. Niczego nie zapisano.</p>',
      [{ etykieta: 'Nie', wartosc: false, klasa: 'drugorzedny', autofocus: true }, { etykieta: 'Wyczyść', wartosc: true, klasa: 'niebezpieczny' }]);
    if (!tak) return;
    stopMowy();
    zapiszFraze('porzucone', lista_);
    g = { ...pusty(), odlozone: g.odlozone }; zachowaj();
    bezSkoku(render);
  } else if (akcja === 'gl-zglos') {
    const lista_ = transakcje();
    const tak = await okno('Zgłoś frazę', `<p>Fraza trafi do rejestru – Claude dopisze reguły, żeby następnym razem rozpoznało się dobrze.</p>
      <label class="pole"><span class="etykieta">Co poszło źle? (opcjonalnie)</span><textarea name="gl-uwagi" rows="3" placeholder="np. „Orlen” powinien być kontrahentem, nie opisem"></textarea></label>`,
      [{ etykieta: 'Anuluj', wartosc: false, klasa: 'drugorzedny' }, { etykieta: 'Zgłoś', wartosc: true, autofocus: true }]);
    if (!tak) return;
    zapiszFraze('zgłoszone', lista_.length ? lista_ : [{ tekst: g.tekst, surowe: { w: {}, blokady: [], uwagi: [] } }],
      { uwagi: String($('#okno textarea[name="gl-uwagi"]')?.value || '').trim() });
    toast('Dziękuję – fraza zapisana w rejestrze.', 'ok');
  } else if (akcja === 'gl-zapisz') {
    await zapisz([i]);
  } else if (akcja === 'gl-zapisz-wszystkie') {
    await zapisz(transakcje().map((_, k) => k));
  } else if (akcja === 'gl-pomin') {
    const lista_ = transakcje();
    if (!lista_[i]) return;
    zapiszFraze('porzucone', [lista_[i]]);
    usunZTekstu(lista_, [i]);
    bezSkoku(render);
  } else if (akcja === 'gl-formularz') {
    const lista_ = transakcje();
    const t = lista_[i];
    if (!t) return;
    stopMowy();
    zapiszFraze('do formularza', [t]);
    g.odlozone = t.tekst;
    usunZTekstu(lista_, [i]);
    formularz.zGlosu(t.w);
    location.hash = '#dodaj';
  } else if (akcja === 'gl-przywroc') {
    g.tekst = [g.tekst.trim(), g.odlozone].filter(Boolean).join('\n');
    g.odlozone = ''; zachowaj();
    bezSkoku(render);
  }
}

function wejscie(e) {
  if (e.target.id !== 'gl-tekst') return;
  g.tekst = e.target.value;
  if (!slucha) g.zrodlo = g.zrodlo === 'mikrofon' && g.tekst ? 'mikrofon' : 'klawiatura';
  // poprawki do transakcji, których już nie ma w tekście, są nieaktualne
  const teksty = new Set(analizuj(g.tekst, kontekst()).map(t => t.tekst));
  Object.keys(g.pop).forEach(k => { if (!teksty.has(k)) delete g.pop[k]; });
  zachowaj();
  odswiezWyniki();
  $$przyciski();
}
function $$przyciski() {
  const pusto = !g.tekst;
  document.querySelectorAll('[data-akcja="gl-wyczysc"], [data-akcja="gl-zglos"]').forEach(b => { b.disabled = pusto; });
}

function zmiana(e) {
  const el = e.target.closest('[data-pole]');
  const karta = e.target.closest('.karta-glos');
  if (!el || !karta || el.dataset.pole === 'tekst') return;
  ustawPole(Number(karta.dataset.i), el.dataset.pole, el.value);
}

// zapis z formularza po „Popraw w formularzu” – transakcja zapisana, nie ma czego przywracać
if (typeof window !== 'undefined') window.addEventListener('or-glos-zapisane', () => { g.odlozone = ''; zachowaj(); });

export const ekran = {
  render: () => { render(); },
  klik, wejscie, zmiana,
};
