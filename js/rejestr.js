// Rozliczenia → „Pożyczki i wynagrodzenia”: rejestr rozliczeń z ludźmi.
// Rozliczenia zbiorcze (karta ROZLICZENIA_OSOB, numery RZ-0001/2026 – przelew z kodem QR albo gotówka) oraz
// pojedyncze spłaty pożyczek i wypłaty (kategoria „Wypłaty i wynagrodzenia”) wpisane poza rozliczeniem zbiorczym.

import * as sync from './sync.js';
import { $, esc, zaokr, kwotaTxt, dataSlownie, dataKrotko, odmiana, toast, okno, bezSkoku } from './util.js';
import { dane, wczytajDane } from './dane.js';
import { zakladkiRozliczen } from './kasa.js';
import { cofnijSplate } from './pozyczki.js';

const KAT_WYPLAT = /wypłat|wynagrodz/i;
const norm = s => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
const pozycjeWpisu = r => { try { const p = JSON.parse(r.pozycje || '[]'); return Array.isArray(p) ? p : []; } catch { return []; } };

let stan = { osoba: '', rodzaj: 'wszystko', rok: '' };

const aktywneWpisy = () => (dane.rozliczeniaOsob || []).filter(r => r.status !== 'anulowane');

/** Rodzaj wpisu: pożyczki, wynagrodzenia albo jedno i drugie. */
function rodzajeWpisu(r) {
  const p = pozycjeWpisu(r);
  const t = new Map(dane.transakcje.map(x => [x.id, x]));
  const r_ = new Set();
  p.forEach(x => {
    const tr = t.get(x.transakcja_id);
    if (x.rodzaj === 'rata' || tr?.pozyczka_id) r_.add('pozyczki');
    else if (KAT_WYPLAT.test(tr?.kategoria || '')) r_.add('wynagrodzenia');
    else r_.add('inne');
  });
  return r_;
}

/** Spłaty pożyczek i wypłaty, które nie należą do żadnego rozliczenia zbiorczego. */
function pojedyncze() {
  const wZbiorczych = new Set();
  const podzialy = new Set();
  aktywneWpisy().forEach(r => {
    pozycjeWpisu(r).forEach(x => x.transakcja_id && wZbiorczych.add(x.transakcja_id));
    if (r.podzial_id) podzialy.add(r.podzial_id);
  });
  return dane.transakcje.filter(t => t.status !== 'anulowana' && !wZbiorczych.has(t.id) && !(t.podzial_id && podzialy.has(t.podzial_id))
    && (/^spłata/.test(t.typ) || (t.typ === 'wydatek' && KAT_WYPLAT.test(t.kategoria || ''))))
    .map(t => ({
      t, osoba: t.kontrahent || '', data: t.data_operacji, kwota: Number(t.kwota_pln || t.kwota) || 0, waluta: t.kwota_pln ? 'PLN' : (t.waluta || 'PLN'),
      rodzaj: /^spłata/.test(t.typ) ? 'pozyczki' : 'wynagrodzenia',
    }));
}

function render(arg) {
  if (arg !== undefined && arg !== null) stan.osoba = arg;
  const wpisy = aktywneWpisy().map(r => ({ r, rodzaje: rodzajeWpisu(r) }));
  const poj = pojedyncze();
  const osoby = [...new Set([...wpisy.map(w => w.r.osoba), ...poj.map(p => p.osoba)].map(s => String(s || '').trim()).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, 'pl'));
  const lata = [...new Set([...wpisy.map(w => String(w.r.data).slice(0, 4)), ...poj.map(p => String(p.data).slice(0, 4))].filter(Boolean))].sort().reverse();
  const pasuje = (osoba, data, rodzaje) => (!stan.osoba || norm(osoba) === norm(stan.osoba))
    && (!stan.rok || String(data).startsWith(stan.rok))
    && (stan.rodzaj === 'wszystko' || rodzaje.has(stan.rodzaj));
  const wybraneW = wpisy.filter(w => pasuje(w.r.osoba, w.r.data, w.rodzaje));
  const wybraneP = poj.filter(p => pasuje(p.osoba, p.data, new Set([p.rodzaj])));
  const wiersze = [
    ...wybraneW.map(w => ({ typ: 'rz', data: String(w.r.data), w })),
    ...wybraneP.map(p => ({ typ: 'poj', data: String(p.data), p })),
  ].sort((a, b) => b.data.localeCompare(a.data));
  const suma = zaokr(wybraneW.reduce((s, w) => s + (Number(w.r.kwota) || 0), 0) + wybraneP.filter(p => p.waluta === 'PLN').reduce((s, p) => s + p.kwota, 0));
  const gotowka = zaokr(wybraneW.filter(w => w.r.sposob === 'gotówka').reduce((s, w) => s + (Number(w.r.kwota) || 0), 0));

  $('#widok').innerHTML = `
  <section class="ekran rejestr">
    <h1>Rozliczenia</h1>
    ${zakladkiRozliczen('rejestr')}
    <p class="wstep">Rozliczenia z ludźmi: spłaty pożyczek i wypłaty. Rozliczenie zbiorcze (kilka pozycji naraz, przelewem z kodem QR albo gotówką) robisz w <a href="#planowane">Planowanych</a> albo w <a href="#pozyczki">Pożyczkach</a> („Jestem winien”) – zaznacz pozycje i kliknij „Rozlicz zaznaczone”.</p>
    <div class="filtry-rejestru">
      <label class="pole"><span class="etykieta">Osoba</span><select name="rj-osoba"><option value="">Wszystkie osoby</option>
        ${osoby.map(o => `<option ${norm(o) === norm(stan.osoba) ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select></label>
      <label class="pole"><span class="etykieta">Rok</span><select name="rj-rok"><option value="">Wszystkie lata</option>
        ${lata.map(r => `<option ${r === stan.rok ? 'selected' : ''}>${esc(r)}</option>`).join('')}</select></label>
    </div>
    <div class="chipy">${[['wszystko', 'Wszystko'], ['pozyczki', 'Pożyczki'], ['wynagrodzenia', 'Wynagrodzenia']].map(([k, e]) =>
      `<button type="button" class="chip" data-akcja="rj-rodzaj" data-v="${k}" aria-pressed="${stan.rodzaj === k}">${e}</button>`).join('')}</div>
    <dl class="podsumowanie podsumowanie-rejestru">
      <div><dt>Rozliczono razem</dt><dd>${esc(kwotaTxt(suma))}</dd></div>
      <div><dt>W tym gotówką</dt><dd>${esc(kwotaTxt(gotowka))}</dd></div>
      <div><dt>Wpisów</dt><dd>${wiersze.length}</dd></div>
    </dl>
    ${wiersze.length ? `<ul class="lista-rejestru">${wiersze.map(x => x.typ === 'rz' ? htmlWpisu(x.w) : htmlPojedynczej(x.p)).join('')}</ul>`
      : '<p class="pusto">Brak rozliczeń dla wybranych filtrów.</p>'}
  </section>`;
}

function htmlWpisu({ r, rodzaje }) {
  const poz = pozycjeWpisu(r);
  const etyk = [...rodzaje].map(x => ({ pozyczki: 'pożyczka', wynagrodzenia: 'wynagrodzenie', inne: 'inne' }[x])).join(' + ');
  return `<li class="wpis-rejestru">
    <details>
      <summary>
        <span class="srodek"><span class="tytul">${esc(r.osoba || '(bez osoby)')}</span>
          <span class="opis"><b>${esc(r.numer)}</b> · ${esc(dataSlownie ? dataSlownie(r.data) : r.data)} · ${esc(r.sposob || 'przelew')}${r.konto ? ' · ' + esc(r.konto) : ''}</span>
          <span class="etykiety"><span class="znacznik">${esc(etyk)}</span><span class="znacznik">${poz.length} ${odmiana(poz.length, 'pozycja', 'pozycje', 'pozycji')}</span></span>
          ${r.opis ? `<span class="opis">${esc(r.opis)}</span>` : ''}</span>
        <b class="kwota-wiersza">${esc(kwotaTxt(Number(r.kwota) || 0))}</b>
      </summary>
      <ul class="lista-zbiorcza">${poz.map(p => `<li><span>${esc(p.nazwa || '')}</span><b>${esc(kwotaTxt(Number(p.kwota) || 0))}</b></li>`).join('')}</ul>
      ${r.tytul ? `<p class="podpowiedz">Tytuł przelewu: ${esc(r.tytul)}</p>` : ''}
      <div class="przyciski"><button type="button" class="przycisk-maly drugorzedny" data-akcja="rj-cofnij" data-v="${esc(r.id)}">Cofnij rozliczenie</button></div>
    </details>
  </li>`;
}

function htmlPojedynczej(p) {
  const href = p.t.pozyczka_id ? `#pozyczka/${encodeURIComponent(p.t.pozyczka_id)}` : `#edytuj/${encodeURIComponent(p.t.id)}`;
  return `<li class="wpis-rejestru pojedynczy"><a href="${href}">
    <span class="srodek"><span class="tytul">${esc(p.osoba || '(bez osoby)')}</span>
      <span class="opis">${esc(dataKrotko ? dataKrotko(p.data) : p.data)} · ${esc(p.t.konto || 'bez konta')} · ${p.rodzaj === 'pozyczki' ? 'spłata pożyczki' : esc(p.t.podkategoria || 'wypłata')}</span>
      ${p.t.opis ? `<span class="opis">${esc(p.t.opis)}</span>` : ''}</span>
    <b class="kwota-wiersza">${esc(kwotaTxt(p.kwota, p.waluta))}</b></a></li>`;
}

/** Cofnięcie rozliczenia: transakcje anulowane, pozycje planowane i raty wracają, wpis ze statusem „anulowane”. */
async function cofnij(id) {
  const r = aktywneWpisy().find(x => x.id === id);
  if (!r) return;
  const poz = pozycjeWpisu(r);
  const tak = await okno(`Cofnąć ${r.numer}?`, `<p>${esc(r.osoba)} · ${esc(kwotaTxt(Number(r.kwota) || 0))}. Transakcje zostaną anulowane, a pozycje (${poz.length}) wrócą do planowanych do zapłaty.</p>`,
    [{ etykieta: 'Nie', wartosc: false, klasa: 'drugorzedny', autofocus: true }, { etykieta: 'Cofnij rozliczenie', wartosc: true, klasa: 'niebezpieczny' }]);
  if (!tak) return;
  const tr = new Map(dane.transakcje.map(t => [t.id, t]));
  const transakcje = [], plany = [], splaty = [];
  for (const p of poz) {
    const t = tr.get(p.transakcja_id);
    if (t?.pozyczka_id) { if (t.status !== 'anulowana') splaty.push(t); continue; }
    if (t && t.status !== 'anulowana') transakcje.push({ ...t, status: 'anulowana' });
    const plan = dane.planowane.find(x => x.id === p.planowana_id);
    if (plan) plany.push({ ...plan, status: 'aktywna', nastepna_data: p.termin || t?.planowany_termin || plan.nastepna_data });
  }
  await sync.zapiszWiele([
    { karta: 'TRANSAKCJE', wiersze: transakcje },
    { karta: 'PLANOWANE', wiersze: plany },
    { karta: 'ROZLICZENIA_OSOB', wiersze: [{ ...r, status: 'anulowane' }] },
  ].filter(p => p.wiersze.length));
  for (const t of splaty) await cofnijSplate(t);
  await wczytajDane();
  toast(`Cofnięto ${r.numer}.`, 'ok');
  bezSkoku(() => render());
}

async function klik(e) {
  const b = e.target.closest('[data-akcja]');
  if (!b) return;
  const { akcja, v } = b.dataset;
  if (akcja === 'rj-rodzaj') { stan.rodzaj = v; bezSkoku(() => render()); }
  else if (akcja === 'rj-cofnij') await cofnij(v);
}

function zmiana(e) {
  if (e.target.name === 'rj-osoba') { stan.osoba = e.target.value; bezSkoku(() => render()); }
  else if (e.target.name === 'rj-rok') { stan.rok = e.target.value; bezSkoku(() => render()); }
}

export const ekran = { render, klik, zmiana };
