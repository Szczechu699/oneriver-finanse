// „Zgłoś problem / pomysł”: zgłoszenia z wnętrza aplikacji (karta ZGLOSZENIA).
// Do zgłoszenia dopisuje się samo: ekran, z którego przyszło, wersja aplikacji, urządzenie i osoba (kto).
// Zdjęcie / zrzut ekranu idzie na Dysk jak każdy załącznik (kolumna „zalacznik”).

import * as sync from './sync.js';
import { $, esc, uuid, dataLok, toast, bezSkoku, okno } from './util.js';
import { dane, wczytajDane, zalaczniki } from './dane.js';
import { WERSJA } from './ustawienia.js';

const TYPY = [['problem', 'Problem / błąd'], ['pomysl', 'Pomysł'], ['pytanie', 'Pytanie']];
const STATUSY = [['nowe', 'Nowe'], ['w toku', 'W toku'], ['zrobione', 'Zrobione'], ['odrzucone', 'Nie robimy']];
const MAKS_MB = 15;
const KLUCZ_EKRANU = 'or-ostatni-ekran';

/** app.js zapamiętuje ostatni ekran przed wejściem w zgłoszenia. */
export function zapamietajEkran(hash, tytul) {
  try { sessionStorage.setItem(KLUCZ_EKRANU, JSON.stringify({ hash, tytul })); } catch { /* bez pamięci */ }
}
function ostatniEkran() {
  try { return JSON.parse(sessionStorage.getItem(KLUCZ_EKRANU) || 'null'); } catch { return null; }
}

let f = null;
let filtr = 'otwarte';

const pusty = () => {
  const e = ostatniEkran();
  return { typ: 'problem', tresc: '', ekran: e ? `${e.tytul}${e.hash ? ' (' + e.hash + ')' : ''}` : '', pliki: [] };
};

function urzadzenie() {
  const ua = navigator.userAgent;
  const sys = /iPhone|iPad/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Mac OS/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : 'inne';
  const przegl = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : /Firefox\//.test(ua) ? 'Firefox' : '';
  const pwa = matchMedia('(display-mode: standalone)').matches ? ', aplikacja' : '';
  return `${sys} ${przegl} ${window.innerWidth}×${window.innerHeight}${pwa}`.replace(/\s+/g, ' ').trim();
}

async function zmniejszZdjecie(plik) {
  if (!plik.type.startsWith('image/') || /gif|svg/.test(plik.type)) return { blob: plik, mime: plik.type || 'application/octet-stream' };
  try {
    const obraz = await createImageBitmap(plik, { imageOrientation: 'from-image' });
    const skala = Math.min(1, 1800 / Math.max(obraz.width, obraz.height));
    const c = document.createElement('canvas');
    c.width = Math.round(obraz.width * skala);
    c.height = Math.round(obraz.height * skala);
    c.getContext('2d').drawImage(obraz, 0, 0, c.width, c.height);
    const blob = await new Promise(ok => c.toBlob(ok, 'image/jpeg', 0.82));
    if (!blob) throw new Error('canvas');
    return { blob, mime: 'image/jpeg' };
  } catch {
    return { blob: plik, mime: plik.type };
  }
}

const etykietaTypu = t => TYPY.find(x => x[0] === t)?.[1] || t;
const otwarte = z => !['zrobione', 'odrzucone'].includes(z.status || 'nowe');

function render() {
  if (!f) f = pusty();
  const wszystkie = [...(dane.zgloszenia || [])].sort((a, b) => String(b.utworzono || b.data).localeCompare(String(a.utworzono || a.data)));
  const lista = wszystkie.filter(z => filtr === 'wszystkie' || otwarte(z));
  const nOtw = wszystkie.filter(otwarte).length;
  $('#widok').innerHTML = `
  <section class="ekran zgloszenia">
    <h1>Zgłoś problem / pomysł</h1>
    <p class="wstep">Coś nie działa, czegoś brakuje albo masz pomysł? Opisz krótko – zgłoszenie trafi do arkusza (karta ZGLOSZENIA) razem z nazwą ekranu, wersją aplikacji i urządzeniem.</p>
    <form class="karta-ustawien" data-forma="zgloszenie" novalidate>
      <fieldset class="pole"><legend>Rodzaj</legend><div class="chipy">${TYPY.map(([k, e]) =>
        `<button type="button" class="chip" data-akcja="zg-typ" data-v="${k}" aria-pressed="${f.typ === k}">${e}</button>`).join('')}</div></fieldset>
      <label class="pole"><span class="etykieta">${f.typ === 'problem' ? 'Co się dzieje? (co klikasz, co widzisz, czego się spodziewasz)' : f.typ === 'pomysl' ? 'Twój pomysł' : 'Pytanie'}</span>
        <textarea name="zg-tresc" rows="5" maxlength="3000" placeholder="${f.typ === 'problem' ? 'np. W Transakcjach zaznaczam 3 pozycje, klikam Anuluj i nic się nie dzieje.' : ''}">${esc(f.tresc)}</textarea></label>
      <label class="pole"><span class="etykieta">Którego ekranu dotyczy</span><input name="zg-ekran" value="${esc(f.ekran)}" maxlength="120" autocomplete="off" placeholder="np. Planowane"></label>
      <div class="pole"><span class="etykieta">Zrzut ekranu albo zdjęcie (opcjonalnie)</span>
        <label class="przycisk drugorzedny przycisk-pliku">Dodaj obrazek<input type="file" name="zg-plik" accept="image/*" multiple hidden></label>
        ${f.pliki.length ? `<ul class="lista-plikow">${f.pliki.map((p, i) => `<li>${esc(p.nazwa)} <button type="button" class="usun" data-akcja="zg-usun-plik" data-v="${i}" aria-label="Usuń ${esc(p.nazwa)}">×</button></li>`).join('')}</ul>` : ''}</div>
      <p class="komunikat blad" data-zg-blad hidden></p>
      <div class="przyciski"><button type="submit">Wyślij zgłoszenie</button></div>
      <p class="podpowiedz">Wersja ${esc(WERSJA)} · ${esc(urzadzenie())}</p>
    </form>
    <div class="naglowek-sekcji"><h2>Zgłoszenia</h2>
      <div class="chipy">${[['otwarte', `Otwarte (${nOtw})`], ['wszystkie', `Wszystkie (${wszystkie.length})`]].map(([k, e]) =>
        `<button type="button" class="chip" data-akcja="zg-filtr" data-v="${k}" aria-pressed="${filtr === k}">${e}</button>`).join('')}</div></div>
    ${lista.length ? `<ul class="lista-zgloszen">${lista.map(htmlZgloszenia).join('')}</ul>` : `<p class="pusto">${filtr === 'otwarte' ? 'Brak otwartych zgłoszeń.' : 'Nie ma jeszcze zgłoszeń.'}</p>`}
  </section>`;
}

function htmlZgloszenia(z) {
  const st = z.status || 'nowe';
  const zal = zalaczniki(z.zalacznik);
  return `<li class="zgloszenie status-${esc(st.replace(/\s/g, '-'))}"><details>
    <summary><span class="srodek">
      <span class="etykiety"><span class="znacznik">${esc(etykietaTypu(z.typ))}</span><span class="znacznik znacznik-statusu">${esc(STATUSY.find(s => s[0] === st)?.[1] || st)}</span></span>
      <span class="tytul">${esc(String(z.tresc || '').split('\n')[0].slice(0, 140))}</span>
      <span class="opis">${esc(z.data || '')}${z.kto ? ' · ' + esc(z.kto) : ''}${z.ekran ? ' · ' + esc(z.ekran) : ''}</span>
      ${z.miejsce ? `<span class="opis">Miejsce: ${esc(String(z.miejsce).split(' · ')[0])}</span>` : ''}</span></summary>
    <div class="tresc-zgloszenia">
      <p>${esc(z.tresc || '').replace(/\n/g, '<br>')}</p>
      ${zal.length ? `<p>${zal.map(a => `<button type="button" class="zal-podglad" data-zal="${esc(a.linia)}">📎 ${esc(a.nazwa)}</button>`).join(' ')}</p>` : ''}
      <p class="podpowiedz">Wersja ${esc(z.wersja || '?')} · ${esc(z.urzadzenie || '')}</p>
      <div class="rzad">
        <label class="pole"><span class="etykieta">Status</span><select name="zg-status" data-id="${esc(z.id)}">${STATUSY.map(([k, e]) => `<option value="${k}" ${k === st ? 'selected' : ''}>${e}</option>`).join('')}</select></label>
      </div>
      <label class="pole"><span class="etykieta">Odpowiedź / co zrobiono</span><textarea name="zg-odp" data-id="${esc(z.id)}" rows="2">${esc(z.odpowiedz || '')}</textarea></label>
      <div class="przyciski"><button type="button" class="przycisk-maly" data-akcja="zg-zapisz" data-v="${esc(z.id)}">Zapisz</button></div>
    </div></details></li>`;
}

function zbierz() {
  const form = $('form[data-forma="zgloszenie"]');
  if (!form) return;
  f.tresc = form.elements['zg-tresc'].value;
  f.ekran = form.elements['zg-ekran'].value;
}

async function submit(form) {
  if (form.dataset.forma !== 'zgloszenie') return;
  zbierz();
  const tresc = f.tresc.trim();
  const p = $('[data-zg-blad]');
  if (tresc.length < 5) { p.textContent = 'Opisz zgłoszenie (choć kilka słów).'; p.hidden = false; return; }
  const id = 'ZG-' + uuid().slice(0, 8);
  const data = dataLok();
  const pliki = f.pliki.map((x, i) => ({ plik_id: x.plik_id, nazwa: x.nazwa, mime: x.mime, blob: x.blob, data, dowod: null, numer: i }));
  await sync.zapisz('ZGLOSZENIA', [{
    id, data, typ: f.typ, tresc: tresc.slice(0, 3000), ekran: f.ekran.trim(), wersja: WERSJA, urzadzenie: urzadzenie(), status: 'nowe', odpowiedz: '',
    zalacznik: f.pliki.map(x => `${x.nazwa} | oczekuje:${x.plik_id}`).join('\n'),
  }], pliki);
  await wczytajDane();
  toast('Dziękujemy – zgłoszenie zapisane.', 'ok', 5000);
  f = pusty();
  f.ekran = '';
  bezSkoku(render);
}

async function klik(e) {
  const b = e.target.closest('[data-akcja]');
  if (!b) return;
  const { akcja, v } = b.dataset;
  if (akcja === 'zg-typ') { zbierz(); f.typ = v; bezSkoku(render); }
  else if (akcja === 'zg-filtr') { zbierz(); filtr = v; bezSkoku(render); }
  else if (akcja === 'zg-usun-plik') { zbierz(); f.pliki.splice(Number(v), 1); bezSkoku(render); }
  else if (akcja === 'zg-zapisz') {
    const z = (dane.zgloszenia || []).find(x => x.id === v);
    if (!z) return;
    const status = $(`select[name="zg-status"][data-id="${CSS.escape(v)}"]`)?.value || z.status;
    const odpowiedz = $(`textarea[name="zg-odp"][data-id="${CSS.escape(v)}"]`)?.value ?? z.odpowiedz;
    await sync.zapisz('ZGLOSZENIA', [{ ...z, status, odpowiedz }]);
    await wczytajDane();
    toast('Zapisano.', 'ok');
    bezSkoku(render);
  }
}

async function zmiana(e) {
  if (e.target.name !== 'zg-plik') return;
  zbierz();
  for (const plik of [...e.target.files]) {
    const { blob, mime } = await zmniejszZdjecie(plik);
    if (blob.size > MAKS_MB * 1024 * 1024) { toast(`Plik „${plik.name}” jest za duży (maks. ${MAKS_MB} MB).`, 'blad', 5000); continue; }
    let nazwa = /^image\.\w+$/i.test(plik.name) ? `zrzut-${Date.now()}.jpg` : plik.name;
    if (mime === 'image/jpeg' && !/\.jpe?g$/i.test(nazwa)) nazwa = nazwa.replace(/\.[^.]+$/, '') + '.jpg';
    f.pliki.push({ nazwa: ('Zgłoszenie ' + nazwa).replace(/\|/g, '-'), plik_id: uuid(), blob, mime });
  }
  bezSkoku(render);
}

export const ekran = { render, klik, submit, zmiana };
export const liczbaOtwartych = () => (dane.zgloszenia || []).filter(otwarte).length;

// ───────────── tryb zgłaszania z dowolnego ekranu: wskaż miejsce → zrzut z zaznaczeniem → opis ─────────────
// Przycisk „Zgłoś” w pasku aplikacji (każdy moduł). Po kliknięciu dotykasz elementu, którego dotyczy uwaga;
// aplikacja robi zrzut tego fragmentu ekranu z czerwoną ramką, a Ty wpisujesz opis. Zrzut idzie na Dysk jak załącznik.

let tryb = null;   // { pasek, ramka, nad }

function zaladujZrzuty() {
  if (window.htmlToImage) return Promise.resolve(window.htmlToImage);
  return new Promise((ok, blad) => {
    const s = document.createElement('script');
    s.src = 'vendor/html-to-image/html-to-image.js';
    s.onload = () => ok(window.htmlToImage);
    s.onerror = blad;
    document.head.appendChild(s);
  });
}

/** Opis wskazanego miejsca: tekst elementu, rodzaj i najbliższy nagłówek. */
function opisMiejsca(el) {
  const tekst = s => String(s || '').replace(/\s+/g, ' ').trim();
  const etykieta = tekst(el.getAttribute('aria-label') || el.getAttribute('title') || el.value && el.tagName !== 'SELECT' && el.value || el.innerText || el.alt || '').slice(0, 90);
  const rodzaj = { BUTTON: 'przycisk', A: 'link', SELECT: 'lista', INPUT: 'pole', TEXTAREA: 'pole', IMG: 'obraz', TD: 'komórka', TH: 'nagłówek tabeli', LI: 'wiersz' }[el.tagName] || '';
  let naglowek = '';
  for (let n = el; n && n !== document.body && !naglowek; n = n.parentElement) {
    const h = n.querySelector?.(':scope > h1, :scope > h2, :scope > h3, :scope > summary, :scope > .naglowek-sekcji h1');
    if (h && h !== el) naglowek = tekst(h.innerText).slice(0, 60);
  }
  const sciezka = [];
  for (let n = el; n && n.id !== 'widok' && n !== document.body && sciezka.length < 4; n = n.parentElement) {
    sciezka.unshift(n.tagName.toLowerCase() + (n.classList.length ? '.' + [...n.classList].slice(0, 2).join('.') : ''));
  }
  return `${etykieta ? `„${etykieta}”` : el.tagName.toLowerCase()}${rodzaj ? ` (${rodzaj})` : ''}${naglowek ? ` w „${naglowek}”` : ''} · ${sciezka.join(' > ')}`.slice(0, 400);
}

/** Fragment ekranu wokół elementu: najwyższy przodek, który mieści się mniej więcej na ekranie. */
function kontener(el) {
  let k = el;
  for (let n = el.parentElement; n && n.id !== 'widok' && n !== document.body; n = n.parentElement) {
    const r = n.getBoundingClientRect();
    if (r.height > window.innerHeight * 1.1 || r.width < 1) break;
    k = n;
  }
  const r = k.getBoundingClientRect();
  return r.height < 60 && k.parentElement && k.parentElement.id !== 'widok' ? k.parentElement : k;
}

async function zrzutMiejsca(el) {
  try {
    const h2i = await zaladujZrzuty();
    const k = kontener(el);
    const tlo = getComputedStyle(document.body).backgroundColor || '#fff';
    const skala = Math.min(2, window.devicePixelRatio || 1);
    const canvas = await h2i.toCanvas(k, { pixelRatio: skala, backgroundColor: tlo, skipFonts: true, cacheBust: false });
    const rk = k.getBoundingClientRect(), re = el.getBoundingClientRect();
    const s = canvas.width / rk.width;
    const ctx = canvas.getContext('2d');
    ctx.strokeStyle = '#E0322B';
    ctx.lineWidth = 3 * s;
    ctx.strokeRect((re.left - rk.left - 4) * s, (re.top - rk.top - 4) * s, (re.width + 8) * s, (re.height + 8) * s);
    return await new Promise(ok => canvas.toBlob(ok, 'image/jpeg', 0.85));
  } catch (e) {
    console.warn('Zrzut ekranu się nie udał', e);
    return null;
  }
}

function zakonczTryb() {
  if (!tryb) return;
  document.removeEventListener('click', tryb.klik, true);
  document.removeEventListener('pointermove', tryb.ruch, true);
  document.removeEventListener('keydown', tryb.klawisz, true);
  tryb.pasek.remove();
  tryb.ramka.remove();
  document.body.classList.remove('tryb-zgloszenia');
  tryb = null;
}

/** Włącza tryb wskazywania miejsca. */
export function trybZgloszenia() {
  if (tryb) { zakonczTryb(); return; }
  const pasek = document.createElement('div');
  pasek.className = 'pasek-zgloszenia';
  pasek.innerHTML = `<span>Dotknij miejsca, którego dotyczy uwaga</span>
    <button type="button" data-zg="bez">Bez wskazywania</button><button type="button" data-zg="anuluj">Anuluj</button>`;
  const ramka = document.createElement('div');
  ramka.className = 'ramka-zgloszenia';
  document.body.append(pasek, ramka);
  document.body.classList.add('tryb-zgloszenia');
  const pokaz = el => {
    const r = el.getBoundingClientRect();
    Object.assign(ramka.style, { display: 'block', left: `${r.left - 3}px`, top: `${r.top - 3}px`, width: `${r.width + 6}px`, height: `${r.height + 6}px` });
  };
  tryb = {
    pasek, ramka,
    ruch: e => { const el = e.target; if (el && !pasek.contains(el) && el !== ramka && el.closest?.('#widok, .bok')) pokaz(el); },
    klawisz: e => { if (e.key === 'Escape') zakonczTryb(); },
    klik: async e => {
      const zg = e.target.closest?.('[data-zg]');
      if (zg && pasek.contains(zg)) {
        e.preventDefault(); e.stopPropagation();
        zakonczTryb();
        if (zg.dataset.zg === 'bez') oknoZgloszenia(null);
        return;
      }
      const el = e.target;
      if (el.closest?.('#zglos')) { e.preventDefault(); e.stopPropagation(); zakonczTryb(); return; }
      if (!el.closest?.('#widok, .bok')) return;
      e.preventDefault(); e.stopPropagation();
      pokaz(el);
      zakonczTryb();
      oknoZgloszenia(el);
    },
  };
  document.addEventListener('click', tryb.klik, true);
  document.addEventListener('pointermove', tryb.ruch, true);
  document.addEventListener('keydown', tryb.klawisz, true);
}

async function oknoZgloszenia(el) {
  const miejsce = el ? opisMiejsca(el) : '';
  const ekranTxt = `${document.title.replace(/ – One River.*$/, '')}${location.hash ? ' (' + location.hash + ')' : ''}`;
  el?.classList.add('wskazane-zgloszenie');
  const zrzut = el ? await zrzutMiejsca(el) : null;
  el?.classList.remove('wskazane-zgloszenie');
  const url = zrzut ? URL.createObjectURL(zrzut) : '';
  const ekranNazwa = ostatniEkran()?.tytul || '';
  let wynik = null;
  const o = okno('Zgłoś problem / pomysł', `
    ${url ? `<div class="podglad-pliku zrzut-zgloszenia"><img class="podglad-obraz" src="${url}" alt="Zrzut wskazanego miejsca"></div>` : ''}
    ${miejsce ? `<p class="podpowiedz">Miejsce: ${esc(miejsce.split(' · ')[0])}</p>` : ''}
    <label class="pole"><span class="etykieta">Co się dzieje albo co zmienić?</span><textarea name="zg-tresc-o" rows="4" maxlength="3000" placeholder="np. Ta kwota powinna…"></textarea></label>
    <fieldset class="pole"><legend>Rodzaj</legend><div class="chipy rodzaj-zgloszenia">${TYPY.map(([k, e], i) =>
      `<label class="chip"><input type="radio" name="zg-typ-o" value="${k}" ${i === 0 ? 'checked' : ''}> ${e}</label>`).join('')}</div></fieldset>
    <p class="komunikat blad" data-zg-blad-o hidden></p>`,
  [{ etykieta: 'Anuluj', wartosc: false, klasa: 'drugorzedny' }, { etykieta: 'Wyślij zgłoszenie', wartosc: true }]);
  const dlg = $('#okno');
  dlg.querySelector('textarea')?.focus();
  dlg.querySelector('form').addEventListener('submit', ev => {
    if (ev.submitter?.value !== '1') return;
    const tresc = dlg.querySelector('[name=zg-tresc-o]').value.trim();
    if (tresc.length < 3) { ev.preventDefault(); const p = dlg.querySelector('[data-zg-blad-o]'); p.textContent = 'Opisz krótko, o co chodzi.'; p.hidden = false; return; }
    wynik = { tresc, typ: dlg.querySelector('[name=zg-typ-o]:checked')?.value || 'problem' };
  });
  const ok = await o;
  if (url) URL.revokeObjectURL(url);
  if (!ok || !wynik) return;
  const id = 'ZG-' + uuid().slice(0, 8);
  const data = dataLok();
  const plik = zrzut ? { plik_id: uuid(), nazwa: `Zgłoszenie ${id} – zrzut.jpg`, mime: 'image/jpeg', blob: zrzut, data, dowod: null, numer: 0 } : null;
  await sync.zapisz('ZGLOSZENIA', [{
    id, data, typ: wynik.typ, tresc: wynik.tresc, ekran: ekranNazwa ? `${ekranNazwa} (${location.hash || '#'})` : ekranTxt, miejsce,
    wersja: WERSJA, urzadzenie: urzadzenie(), status: 'nowe', odpowiedz: '', zalacznik: plik ? `${plik.nazwa} | oczekuje:${plik.plik_id}` : '',
  }], plik ? [plik] : []);
  await wczytajDane();
  toast('Dziękuję – zgłoszenie zapisane.', 'ok', 5000, { etykieta: 'Zobacz', fn: () => { location.hash = '#zgloszenia'; } });
}
