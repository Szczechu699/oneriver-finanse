// Rozliczenia: wpływy z banku ↔ paragony z Subiektu (karta ROZLICZENIA).
// Jeden wpływ może rozliczyć kilka paragonów i odwrotnie; kwoty nie muszą się zgadzać (np. wpływ 1240 zł, paragon 240 zł).
// Część wpływu, która nie jest sprzedażą z paragonu, oznacza się „bez paragonu” (też wiersz w ROZLICZENIA).
// Wszystko liczy się w złotych: wpływ w walucie po kursie średnim NBP z ostatniego dnia roboczego przed wpływem
// (kolumna kurs w TRANSAKCJE). W ROZLICZENIA kwota_pln = rozliczona kwota w zł, kwota = to samo w walucie wpływu.
// Paragon zawsze ma datę wcześniejszą albo taką samą jak wpływ. Paragony gotówkowe rozlicza się w kasie, nie tutaj.
// Ekrany: #rozliczenia (wspólna lista), #rozliczenia/auto (dopasowania automatyczne),
//         #rozliczenie/<id transakcji>, #rozliczenie/p:<podmiot|dok_id>.

import { $, $$, esc, zaokr, kwotaTxt, dataLok, roznicaDni, dataKrotko, dataSlownie, uuid, odmiana, toast, okno, bezSkoku, liczba, liczbaNaTekst } from './util.js';
import { dane, wczytajDane, glowne, czyKorekta, kolorKonta, konta, PRYWATNE } from './dane.js';
import { wywolaj } from './api.js';
import { zakladkiRozliczen, paryZamowienParagonow } from './kasa.js';
import * as sync from './sync.js';

const num = v => (isFinite(Number(v)) ? Number(v) : 0);
export const kluczParagonu = d => `${d.podmiot}|${d.dok_id}`;
const aktywne = () => dane.rozliczenia.filter(r => r.status !== 'anulowane');
/** Różnica groszowa (np. paragon 292,02 zł, przelew 292,00 zł) nie zostawia paragonu „otwartego”. */
const GROSZE = 0.1;
export const SPRZEDAZ_BEZ = 'Sprzedaż bez paragonu';
const ROZNICA_KURSOWA = 'Różnica kursowa';
const POWODY = [SPRZEDAZ_BEZ, 'Nie jest sprzedażą (zwrot, pożyczka, darowizna)', 'Zaliczka lub przedpłata', ROZNICA_KURSOWA, 'Inne'];
/** Paragon może być najwyżej tyle dni przed wpływem (później niż wpływ – nigdy). */
const DNI_PRZED = 60;
/** Źródła przychodu, które oznaczają sprzedaż (do wyboru przy „sprzedaży bez paragonu”). */
const zrodlaSprzedazy = () => {
  const l = glowne('wpływ').map(k => k.nazwa);
  const sprzedazowe = l.filter(n => /sklep|stois|kiermasz|sprzeda/i.test(n));
  return sprzedazowe.length ? [...sprzedazowe, ...l.filter(n => !sprzedazowe.includes(n))] : l;
};

/** Sprzedaż bez paragonu (wpływy oznaczone jako sprzedaż) w okresie – do raportu sprzedaży. */
export function sprzedazBezParagonu(od, do_) {
  return aktywne().filter(r => r.obiekt_typ === 'sprzedaz-bez-paragonu').map(r => {
    const t = dane.transakcje.find(x => x.id === r.transakcja_id);
    if (!t || t.status === 'anulowana' || t.data_operacji < od || t.data_operacji > do_) return null;
    return { r, t, kwota: kwotaPlnRozl(r), zrodlo: r.uwagi || '' };
  }).filter(Boolean);
}

// ───────────────────────── waluty ─────────────────────────

const czyPln = t => !t.waluta || t.waluta === 'PLN';
/** Kurs NBP wpływu (z ostatniego dnia roboczego przed wpływem); 0 = jeszcze brak. */
export const kursWplywu = t => (czyPln(t) ? 1 : num(t.kurs));
/** Wartość wpływu w złotych (0, gdy waluta bez kursu). */
export const wplywPln = t => zaokr(num(t.kwota) * kursWplywu(t));
const doWaluty = (t, pln) => (czyPln(t) ? zaokr(pln) : kursWplywu(t) ? zaokr(pln / kursWplywu(t)) : 0);
/** Rozliczenie w złotych (starsze wiersze w zł miały tylko „kwota”). */
const kwotaPlnRozl = r => (r.kwota_pln !== '' && r.kwota_pln != null && isFinite(Number(r.kwota_pln)) ? num(r.kwota_pln) : (!r.waluta || r.waluta === 'PLN' ? num(r.kwota) : 0));
const zl = v => kwotaTxt(v, 'PLN');
/** „100,00 EUR = 441,85 zł” */
const kwotaWplywuTxt = t => (czyPln(t) ? zl(num(t.kwota)) : `${kwotaTxt(num(t.kwota), t.waluta)}${kursWplywu(t) ? ` = ${zl(wplywPln(t))}` : ' (czeka na kurs NBP)'}`);

/** Rozliczona część wpływu, w zł. */
export function rozliczonoTransakcji(id) {
  return zaokr(aktywne().filter(r => r.transakcja_id === id).reduce((s, r) => s + kwotaPlnRozl(r), 0));
}
export function rozliczonoParagonu(klucz) {
  return zaokr(aktywne().filter(r => r.obiekt_typ === 'paragon' && r.obiekt_id === klucz).reduce((s, r) => s + kwotaPlnRozl(r), 0));
}
/** Część bezgotówkowa paragonu (karta, przelew, kredyt). */
export const bezgotowkowo = d => zaokr(num(d.brutto) - num(d.kw_gotowka));
/** Paragon „gotówkowy” w Subiekcie – w sklepie internetowym bywa tak oznaczony mimo zapłaty przelewem. */
export const gotowkowy = d => bezgotowkowo(d) <= 0.004;
const doRozliczenia = d => (gotowkowy(d) ? zaokr(num(d.brutto)) : bezgotowkowo(d));
export const zostaloParagonu = d => zaokr(doRozliczenia(d) - rozliczonoParagonu(kluczParagonu(d)));
/** Znacznik paragonu: podmiot i magazyn (numery PA powtarzają się w różnych magazynach). */
const znacznikParagonu = d => (d.zamowienie ? 'Stoisko – bez paragonu' : [d.podmiot, d.magazyn_symbol].filter(Boolean).join(' · '));
const formaTxt = d => d.forma_platnosci === 'Mieszana' ? `Mieszana (bezgotówkowo ${zl(bezgotowkowo(d))})` : (d.forma_platnosci || '');
/** Chronologicznie: data, potem numer (PA 9 przed PA 10). */
const poDacie = (a, b) => String(a.data).localeCompare(String(b.data)) || String(a.numer || '').localeCompare(String(b.numer || ''), 'pl', { numeric: true });

const kontoGotowkowe = nazwa => konta(true).find(k => k.nazwa === nazwa)?.typKonta === 'gotowka';
/** Każdy wpływ na konto bankowe (poza prywatnymi, korektami i Skarbonką) może rozliczać paragony. */
export const czyWplywDoRozliczenia = t => t.typ === 'wpływ' && t.status !== 'anulowana' && !czyKorekta(t)
  && t.podmiot !== PRYWATNE && t.konto && !kontoGotowkowe(t.konto) && !konta(true).find(k => k.nazwa === t.konto)?.wirtualne;
/** Ile z wpływu zostało do rozliczenia, w zł (wpływ w walucie bez kursu NBP – 0, dopóki kurs się nie pobierze). */
export function zostaloWplywu(t) {
  if (!kursWplywu(t)) return 0;
  const v = zaokr(wplywPln(t) - rozliczonoTransakcji(t.id));
  return !czyPln(t) && Math.abs(v) < GROSZE ? 0 : v;     // grosze z przeliczania walut nie zostawiają wpływu otwartego
}
const czekaNaKurs = t => czyWplywDoRozliczenia(t) && !kursWplywu(t) && !rozliczonoTransakcji(t.id);

/** Pobiera brakujące kursy NBP dla wpływów w walutach (kurs z dnia roboczego przed wpływem) i zapisuje je w transakcjach. */
let pobieranieKursow = false;
async function uzupelnijKursy() {
  const brak = dane.transakcje.filter(czekaNaKurs);
  if (!brak.length || pobieranieKursow || !navigator.onLine) return 0;
  pobieranieKursow = true;
  try {
    const pamiec = new Map(), zmienione = [];
    for (const t of brak) {
      const k = `${t.waluta}|${t.data_operacji}`;
      if (!pamiec.has(k)) pamiec.set(k, await wywolaj('kursNBP', { waluta: t.waluta, data: t.data_operacji }).catch(() => null));
      const kurs = num(pamiec.get(k)?.kurs);
      if (kurs) zmienione.push({ ...t, kurs, kwota_pln: zaokr(num(t.kwota) * kurs) });
    }
    if (zmienione.length) { await sync.zapisz('TRANSAKCJE', zmienione); await wczytajDane(); }
    return zmienione.length;
  } finally { pobieranieKursow = false; }
}

// ───────────────────────── podobieństwo nazw ─────────────────────────

const POMIJANE = new Set(['nieznany', 'ceremonia', 'przelew', 'telefon', 'blik', 'srodkow', 'od', 'dla', 'one', 'river', 'oneriver', 'darius', 'darek', 'dariusz', 'slusarczyk', 'zamowienie', 'tel']);
const slowa = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ł/g, 'l')
  .split(/[^a-z]+/).filter(w => w.length > 2 && !POMIJANE.has(w));
function zgodnaNazwa(d, t) {
  const p = slowa(d.kontrahent);
  if (!p.length) return false;
  const w = new Set(slowa(`${t.kontrahent} ${t.opis}`));
  return p.some(x => w.has(x));
}

// ───────────────────────── propozycje ─────────────────────────

// ───────────── zamówienia ze Stoiska bez paragonu (traktowane jak paragon „STOISKO|<numer>”) ─────────────
export const PODMIOT_ZAMOWIEN = 'STOISKO';
// Zamówienie z produktami INCO i OFI (suma_inco, suma_ofi ze Stoiska) rozlicza się w dwóch częściach – klient płaci
// dwoma przelewami (INCO na mBank, OFI na konto firmowe). Część INCO: paragon INCO z Subiektu, a do jego wklejenia
// „paragon” STOISKO|<numer>; część OFI: paragon OFI (gdy poszła do Subiektu jako paragon) albo STOISKO|<numer>/OFI
// (gdy poszła jako RW – uszkodzenie – albo jeszcze jej nie ma w Subiekcie).
export const SUFIKS_OFI = '/OFI';
const mieszane = z => num(z.suma_ofi) > 0 && num(z.suma_inco) > 0;
const paragonCzesci = (z, czesc) => {
  const p = paragonZZamowienia(z);
  const gotInco = Math.min(num(z.kw_gotowka), num(z.suma_inco));     // gotówka na miejscu – najpierw na część INCO
  return czesc === 'OFI'
    ? { ...p, dok_id: String(z.id) + SUFIKS_OFI, numer: `${z.id} (część OFI)`, brutto: num(z.suma_ofi), kw_gotowka: zaokr(num(z.kw_gotowka) - gotInco), czesc: 'OFI' }
    : { ...p, numer: `${z.id} (część INCO)`, brutto: num(z.suma_inco), kw_gotowka: zaokr(gotInco), czesc: 'INCO' };
};
/** Obiekty do rozliczenia zamówienia: paragon(y) z Subiektu albo „paragony” ze Stoiska (całe zamówienie lub jego części). */
export function obiektyZamowienia(z, pary = paryZamowienParagonow()) {
  const d = pary.zamDoPar.get(String(z.id)), o = pary.zamDoOfi?.get(String(z.id));
  if (!(num(z.suma_ofi) > 0)) return [d || paragonZZamowienia(z)];
  if (!mieszane(z)) return [o || d || paragonZZamowienia(z)];                       // same produkty OFI
  if (d && Math.abs(num(d.brutto) - num(z.suma_brutto)) < 0.011) return [d];       // jeden paragon na całość
  return [d || paragonCzesci(z, 'INCO'), o || paragonCzesci(z, 'OFI')];
}
/**
 * Zamówienia ze Stoiska (lub ich części), do których nie ma paragonu z Subiektu – w formie paragonu do rozliczenia.
 */
export function zamowieniaBezParagonu() {
  const pary = paryZamowienParagonow();
  return dane.zamowienia.filter(z => z.status !== 'anulowane' && z.status !== 'nowe' && num(z.suma_brutto) > 0)
    .flatMap(z => obiektyZamowienia(z, pary).filter(o => o.zamowienie));
}
/** Sprzedaż części OFI zamówień ze Stoiska, które poszły do Subiektu jako RW (uszkodzenie) – do raportu sprzedaży. */
export function sprzedazOfiRw(od, do_) {
  return dane.zamowienia.filter(z => z.status !== 'anulowane' && z.status !== 'nowe' && z.epp_ofi === 'RW' && num(z.suma_ofi) > 0)
    .map(z => ({ z, data: String(z.data || '').slice(0, 10), kwota: num(z.suma_ofi) })).filter(x => x.data >= od && x.data <= do_);
}
/** Zamówienie ze Stoiska w formie „paragonu” STOISKO|<numer>. */
const paragonZZamowienia = z => ({
  podmiot: PODMIOT_ZAMOWIEN, dok_id: String(z.id), numer: String(z.id), data: String(z.data || '').slice(0, 10), zamowienie: true,
  kontrahent: dane.klienci.find(k => String(k.id) === String(z.klient_id))?.nazwa || '', magazyn: z.wydarzenie || z.magazyn || '', forma_platnosci: z.forma_platnosci || '',
  brutto: num(z.suma_brutto), kw_gotowka: num(z.kw_gotowka), status_zam: z.status,
});
/** Paragony z Subiektu i zamówienia ze Stoiska bez paragonu. */
export const paragonyIZamowienia = () => [...dane.sprzedaz, ...zamowieniaBezParagonu()];
const znajdzParagon = klucz => paragonyIZamowienia().find(x => kluczParagonu(x) === klucz);

/**
 * Gdy do zamówienia ze Stoiska dojdzie paragon z Subiektu (wklejona sprzedaż), rozliczenia zrobione na zamówieniu
 * przechodzą na paragon. Zwraca liczbę przeniesionych wierszy.
 */
export async function przeniesRozliczeniaZamowien() {
  const pary = paryZamowienParagonow();
  const doZmiany = [];
  aktywne().filter(r => r.obiekt_typ === 'paragon' && String(r.obiekt_id).startsWith(PODMIOT_ZAMOWIEN + '|')).forEach(r => {
    const reszta = String(r.obiekt_id).slice(PODMIOT_ZAMOWIEN.length + 1);
    const ofi = reszta.endsWith(SUFIKS_OFI);
    const id = ofi ? reszta.slice(0, -SUFIKS_OFI.length) : reszta;
    const d = ofi ? pary.zamDoOfi.get(id) : pary.zamDoPar.get(id);
    if (d) doZmiany.push({ ...r, obiekt_id: kluczParagonu(d), uwagi: `${d.numer} (${d.podmiot}) – zamówienie ${id}` });
  });
  if (!doZmiany.length) return 0;
  await sync.zapisz('ROZLICZENIA', doZmiany);
  await wczytajDane();
  return doZmiany.length;
}

// ───────────── automatycznie: numer zamówienia w tytule przelewu ─────────────

// Numery zamówień:
//  • nowe NNNN-MMRR-KOD (np. 0007-1226-D9, 0001-0127-W) – licznik od 0001 co miesiąc, kod urządzenia na końcu;
//  • stare KOD-RRRR-NNNN (np. T4-2026-0012, W-2026-0001).
// W tytule bywają bez myślników, ze spacjami albo bez zer z przodu – liczy się tylko numer istniejącego zamówienia.
const WZOR_NUMERU = /(?<![A-Z0-9])([A-Z][A-Z0-9]{0,3})[\s\-_/.]{0,2}(20\d\d)[\s\-_/.]{0,2}(\d{1,4})(?!\d)/gi;
const WZOR_NOWEGO = /(?<![A-Z0-9,.])(\d{1,4})[\s\-_/.]{1,2}(0[1-9]|1[0-2])(\d{2})(?:[\s\-_/.]{1,2}([A-Z][A-Z0-9]{0,3}))?(?![A-Z0-9])/gi;
const NOWY_ID = /^(\d{1,6})-(\d{2})(\d{2})-([A-Z][A-Z0-9]{0,3})$/i;
const nowyNumer = id => { const m = String(id).match(NOWY_ID); return m ? { n: Number(m[1]), mies: m[2] + m[3], kod: m[4].toUpperCase() } : null; };
const tekstWplywu = t => [t.opis, t.kontrahent, t.surowy_wiersz].filter(Boolean).join(' ');

/** Zamówienia jednoznacznie wskazane w tytule: pełny numer (nowy z kodem urządzenia albo stary). */
export function zamowieniaWTytule(t) {
  const tekst = tekstWplywu(t);
  const wynik = [];
  const dodaj = z => { if (z && z.status !== 'anulowane' && !wynik.includes(z)) wynik.push(z); };
  if (/20\d\d/.test(tekst)) for (const m of tekst.matchAll(WZOR_NUMERU)) {
    const id = `${m[1].toUpperCase()}-${m[2]}-${m[3].padStart(4, '0')}`;
    dodaj(dane.zamowienia.find(x => String(x.id).toUpperCase() === id));
  }
  for (const m of tekst.matchAll(WZOR_NOWEGO)) {
    if (!m[4]) continue;
    const n = Number(m[1]), mies = m[2] + m[3], kod = m[4].toUpperCase();
    dodaj(dane.zamowienia.find(x => { const w = nowyNumer(x.id); return w && w.n === n && w.mies === mies && w.kod === kod; }));
  }
  return wynik;
}

/**
 * Krótki numer w tytule – klient wpisał samo „0007” (BLIK, Revolut) albo „0007-1226” bez kodu urządzenia.
 * Kandydaci: nieopłacone zamówienia (nie gotówkowe) z tym numerem, złożone najwyżej DNI_KROTKI dni przed wpływem
 * (przy „0007-1226” – tylko z grudnia 2026). Zamówienie jest wybierane tylko wtedy, gdy DOKŁADNIE JEDNO z nich ma
 * do zapłaty tyle, ile wynosi wpływ – inaczej wpływ czeka na ręczne rozliczenie. Dzięki temu „0007” z listopada
 * i „0007” z grudnia się nie mylą: różnią się kwotą, a gdy kwota jest ta sama – nic nie dzieje się samo.
 */
const DNI_KROTKI = 45;
function zamowienieKrotkimNumerem(t, pary, resztaW) {
  const tytul = String(t.opis || '');
  let numery = [], mies = '';
  const pelne = [...tytul.matchAll(WZOR_NOWEGO)];   // „0007-1226” (bez kodu albo z kodem, którego nie ma)
  if (pelne.length === 1) { numery = [Number(pelne[0][1])]; mies = pelne[0][2] + pelne[0][3]; }
  else {
    // samodzielna liczba 1–4 cyfr w tytule (np. „0007”, „zam. 7”, „0007 Anna Nowak”) – dokładnie jedna
    const liczby = [...tytul.matchAll(/(?<![\dA-Z,.\-/])\d{1,4}(?![\dA-Z,.\-/])/gi)].map(m => Number(m[0])).filter(n => n > 0);
    if (new Set(liczby).size !== 1) return null;
    numery = [liczby[0]];
  }
  const kandydaci = dane.zamowienia.filter(z => {
    const w = nowyNumer(z.id);
    if (!w || !numery.includes(w.n) || (mies && w.mies !== mies) || z.status === 'anulowane') return false;
    const dni = roznicaDni(t.data_operacji, String(z.data || '').slice(0, 10));
    return dni >= 0 && dni <= DNI_KROTKI;
  }).map(z => ({ z, obiekty: obiektyZamowienia(z, pary).filter(o => num(o.brutto) > 0 && !gotowkowy(o) && zostaloParagonu(o) > 0.004) }))
    .filter(({ obiekty }) => obiekty.length);
  // kwota równa temu, co zostało do zapłaty – całości albo jednej części (INCO / OFI na dwa konta)
  const zgodne = kandydaci.filter(({ z, obiekty }) => obiekty.some(o => Math.abs(zostaloParagonu(o) - resztaW) < 0.01)
    || (mieszane(z) && Math.abs(obiekty.reduce((a, o) => a + zostaloParagonu(o), 0) - resztaW) < 0.01)
    || (t.waluta === 'EUR' && num(z.suma_eur) > 0 && Math.abs(num(t.kwota) - num(z.suma_eur)) < 0.01 && !obiekty.some(o => rozliczonoParagonu(kluczParagonu(o)))));
  return zgodne.length === 1 ? zgodne[0].z : null;
}

/**
 * Rozlicza wpływy, które mają w tytule numer zamówienia: z paragonem tego zamówienia (gdy jest już w Subiekcie),
 * a gdy nie ma – z samym zamówieniem (po wklejeniu sprzedaży rozliczenie przejdzie na paragon).
 * Id rozliczenia jest stałe (wpływ + zamówienie), więc kilka urządzeń nie zrobi go dwa razy, a cofnięte nie wraca.
 * Zwraca utworzone wiersze.
 */
export async function rozliczPoNumerach() {
  const pary = paryZamowienParagonow();
  const zostP = new Map(), wiersze = [];
  for (const t of otwarteWplywy()) {
    let resztaW = zostaloWplywu(t);
    let zam = zamowieniaWTytule(t), krotki = false;
    if (!zam.length) { const z = zamowienieKrotkimNumerem(t, pary, resztaW); if (z) { zam = [z]; krotki = true; } }
    if (!zam.length) continue;
    for (const z of zam) {
      const id = `nr|${t.id}|${z.id}`;
      if (dane.rozliczenia.some(r => r.id === id)) continue;          // już było (także cofnięte ręcznie)
      // zamówienie INCO + OFI: najpierw ta część, której reszta równa się wpływowi (gotówkowe rozlicza kasa)
      const obiekty = obiektyZamowienia(z, pary).filter(o => num(o.brutto) > 0 && !gotowkowy(o));
      const zost = o => (zostP.has(kluczParagonu(o)) ? zostP.get(kluczParagonu(o)) : zostaloParagonu(o));
      const kolejnosc = [...obiekty.filter(o => Math.abs(zost(o) - resztaW) < 0.01), ...obiekty.filter(o => Math.abs(zost(o) - resztaW) >= 0.01)];
      for (const d of kolejnosc) {
        const idR = obiekty.length > 1 ? `${id}|${d.czesc || d.podmiot}` : id;
        if (dane.rozliczenia.some(r => r.id === idR)) continue;
        const k = kluczParagonu(d);
        const resztaP = zost(d);
        const kwota = zaokr(Math.min(resztaW, resztaP));
        if (kwota <= 0.004) continue;
        wiersze.push({ ...zParagonem(t, d, kwota, 'numer zamówienia'), id: idR,
          uwagi: `${d.numer}${d.zamowienie ? ' (zamówienie)' : ` (${[d.podmiot, d.magazyn_symbol].filter(Boolean).join(' ')}) – zamówienie ${z.id}`} · ${krotki ? 'krótki numer w tytule, zgodna kwota' : 'numer w tytule przelewu'}` });
        resztaW = zaokr(resztaW - kwota);
        zostP.set(k, zaokr(resztaP - kwota));
        if (resztaW <= 0.004) break;
      }
      if (resztaW <= 0.004) break;
    }
  }
  if (!wiersze.length) return [];
  await sync.zapisz('ROZLICZENIA', wiersze);
  await wczytajDane();
  return wiersze;
}

/** Komunikat po automatycznym rozliczeniu (z „Cofnij”). */
export function komunikatPoNumerach(wiersze, poCofnieciu = () => {}) {
  if (!wiersze.length) return;
  const ile = new Set(wiersze.map(r => r.transakcja_id)).size;
  const suma = zaokr(wiersze.reduce((a, r) => a + num(r.kwota_pln), 0));
  toast(`Rozliczono automatycznie ${ile} ${odmiana(ile, 'wpływ', 'wpływy', 'wpływów')} z numerem zamówienia w tytule (${kwotaTxt(suma)}).`, 'ok', 8000, {
    etykieta: 'Cofnij',
    fn: async () => {
      await sync.zapisz('ROZLICZENIA', wiersze.map(r => ({ ...r, status: 'anulowane' })));
      await wczytajDane();
      toast('Cofnięto automatyczne rozliczenie.', 'ok');
      poCofnieciu();
    },
  });
}

// Paragon i zamówienie w całości gotówkowe rozlicza się w kasie, nie z wpływem na konto.
const otwarteParagony = () => paragonyIZamowienia().filter(d => num(d.brutto) > 0 && !gotowkowy(d) && zostaloParagonu(d) > GROSZE);
const otwarteWplywy = () => dane.transakcje.filter(t => czyWplywDoRozliczenia(t) && zostaloWplywu(t) > 0.004);

/** Paragon pasuje do wpływu tylko, gdy jest z tego samego dnia albo wcześniejszy (najwyżej DNI_PRZED dni). */
function ocena(t, d, resztaW, resztaP) {
  const dni = roznicaDni(t.data_operacji, d.data);          // ile dni paragon jest przed wpływem
  if (dni < 0 || dni > DNI_PRZED) return null;
  const nazwa = zgodnaNazwa(d, t);
  const dokladnie = Math.abs(resztaW - resztaP) < GROSZE;
  return { dni, nazwa, dokladnie, pasuje: dokladnie || nazwa };
}

/** Paragony sprzed wpływu: od najnowszego (najbliżej wpływu) do najstarszego. */
function propozycjeParagonow(t) {
  const reszta = zostaloWplywu(t);
  return otwarteParagony().map(d => {
    const zostalo = zostaloParagonu(d);
    const o = ocena(t, d, reszta, zostalo);
    return o && { d, zostalo, ...o };
  }).filter(Boolean).sort((a, b) => poDacie(b.d, a.d));
}

/** Wpływy po paragonie: od najwcześniejszego (najbliżej paragonu). */
function propozycjeWplywow(d) {
  const reszta = zostaloParagonu(d);
  return otwarteWplywy().map(t => {
    const zostalo = zostaloWplywu(t);
    const o = ocena(t, d, zostalo, reszta);
    return o && { t, zostalo, ...o };
  }).filter(Boolean).sort((a, b) => String(a.t.data_operacji).localeCompare(String(b.t.data_operacji)));
}

/** Pary o tej samej kwocie: „pewne”, gdy zgadza się też nazwisko; „prawdopodobne”, gdy kwota jest jedyna w okolicy. */
function paryAutomatyczne() {
  const W = otwarteWplywy(), P = otwarteParagony();
  const kandydaci = [];
  for (const t of W) {
    const zw = zostaloWplywu(t);
    for (const d of P) {
      const zp = zostaloParagonu(d);
      if (Math.abs(zw - zp) >= GROSZE) continue;
      const dni = roznicaDni(t.data_operacji, d.data);
      if (dni < 0 || dni > 30) continue;            // paragon nie może być późniejszy niż wpływ
      const nazwa = zgodnaNazwa(d, t);
      kandydaci.push({ t, d, kwota: Math.min(zw, zp), dni, nazwa, wynik: (nazwa ? 0 : 40) + dni });
    }
  }
  kandydaci.sort((a, b) => a.wynik - b.wynik);
  const ileDlaW = new Map(), ileDlaP = new Map();
  kandydaci.forEach(k => { ileDlaW.set(k.t.id, (ileDlaW.get(k.t.id) || 0) + 1); ileDlaP.set(kluczParagonu(k.d), (ileDlaP.get(kluczParagonu(k.d)) || 0) + 1); });
  const uzyteW = new Set(), uzyteP = new Set(), wynik = [];
  for (const k of kandydaci) {
    const kp = kluczParagonu(k.d);
    if (uzyteW.has(k.t.id) || uzyteP.has(kp)) continue;
    const pewne = k.nazwa;
    const jedyne = ileDlaW.get(k.t.id) === 1 && ileDlaP.get(kp) === 1;
    if (!pewne && !jedyne) continue;
    uzyteW.add(k.t.id); uzyteP.add(kp);
    wynik.push({ ...k, pewne });
  }
  return wynik;
}

// ───────────────────────── paragony przy imporcie wyciągu ─────────────────────────

/** Źródło przychodu dla wpływu za paragon / zamówienie (tylko, gdy taka kategoria jest w Słowniku). */
export function kategoriaParagonu(d, parDoZam = null) {
  const lista_ = glowne('wpływ').map(k => k.nazwa);
  const jest = n => lista_.find(x => x.toLowerCase() === n.toLowerCase()) || '';
  const z = d.zamowienie ? dane.zamowienia.find(x => String(x.id) === String(d.dok_id).replace(SUFIKS_OFI, '')) : (parDoZam || paryZamowienParagonow().parDoZam).get(kluczParagonu(d));
  if (z && (z.wydarzenie || z.wydarzenie_id)) return jest('Stoiska i kiermasze');
  if (!d.zamowienie && !z && (d.podmiot === 'OFI' || String(d.magazyn_symbol || '').toUpperCase() === 'ONE')) return jest('Sklep internetowy');
  return jest('Zamówienia stacjonarne i wysyłka');
}

/** Krótki opis paragonu do listy wyboru. */
export const opisParagonuKrotko = (d, zostalo) => `${d.numer}${d.zamowienie ? ' (Stoisko)' : ''} · ${dataKrotko(String(d.data).slice(0, 10))} · ${zl(zostalo)}${d.kontrahent ? ' · ' + d.kontrahent : ''}`;

/**
 * Przygotowuje dobór paragonów dla wpływów z importu (liczone raz na cały plik).
 * Zwraca funkcję (wpływ w formie transakcji) → paragony: najpierw numer zamówienia w tytule, potem zgodna kwota i nazwisko,
 * zgodna kwota, nazwisko; dalej pozostałe sprzed wpływu (najnowsze pierwsze).
 */
export function paragonyDlaImportu() {
  const pary = paryZamowienParagonow();
  const { parDoZam } = pary;
  const lista_ = otwarteParagony().map(d => ({ d, klucz: kluczParagonu(d), zostalo: zostaloParagonu(d) }));
  const kat = new Map();
  const kategoria = x => { if (!kat.has(x.klucz)) kat.set(x.klucz, kategoriaParagonu(x.d, parDoZam)); return kat.get(x.klucz); };
  return t => {
    const kw = wplywPln(t);
    if (!(kw > 0)) return [];
    const nr = new Set(zamowieniaWTytule(t).flatMap(z => obiektyZamowienia(z, pary).map(kluczParagonu)));
    const waga = x => (x.nr ? 0 : x.dokladnie && x.nazwa ? 1 : x.dokladnie ? 2 : x.nazwa ? 3 : 9);
    return lista_.map(x => {
      const o = ocena(t, x.d, kw, x.zostalo);
      if (!o && !nr.has(x.klucz)) return null;
      const w = { ...x, ...(o || { dni: 0, nazwa: false, dokladnie: Math.abs(kw - x.zostalo) < GROSZE }), nr: nr.has(x.klucz) };
      w.waga = waga(w);
      w.kategoria = kategoria(x);
      const z = x.d.zamowienie ? dane.zamowienia.find(q => String(q.id) === String(x.d.dok_id).replace(SUFIKS_OFI, '')) : parDoZam.get(x.klucz);
      w.zWydarzenia = Boolean(z && (z.wydarzenie || z.wydarzenie_id));
      return w;
    }).filter(Boolean).sort((a, b) => a.waga - b.waga || poDacie(b.d, a.d));
  };
}

/** Wiersz ROZLICZENIA dla wpływu zapisanego z importu z wybranym paragonem. */
export function rozliczenieZImportu(t, klucz, kwotaPln, juzUzyte = 0) {
  const d = znajdzParagon(klucz);
  if (!d) return null;
  const kwota = zaokr(Math.min(kwotaPln, zostaloParagonu(d) - juzUzyte));
  return kwota > 0.004 ? zParagonem(t, d, kwota, 'import wyciągu') : null;
}

// ───────────────────────── zapis ─────────────────────────

/** kwotaPln – rozliczana kwota w zł; w „kwota” zapisuje się jej równowartość w walucie wpływu. */
function wierszRozliczenia(t, kwotaPln, obiekt) {
  return {
    id: uuid(), transakcja_id: t.id, kwota: doWaluty(t, kwotaPln), waluta: t.waluta || 'PLN',
    kwota_pln: zaokr(kwotaPln), data: dataLok(), status: 'aktywne', ...obiekt,
  };
}
const zParagonem = (t, d, kwota, sposob = 'ręcznie') => wierszRozliczenia(t, kwota, {
  obiekt_typ: 'paragon', obiekt_id: kluczParagonu(d), sposob, uwagi: `${d.numer} (${[d.podmiot, d.magazyn_symbol].filter(Boolean).join(' ')})`,
});

async function rozlicz(t, d, kwota) {
  kwota = zaokr(kwota);
  const maks = Math.min(zostaloWplywu(t), zostaloParagonu(d));
  if (!(kwota > 0)) return toast('Wpisz kwotę większą od zera.', 'blad');
  if (kwota > maks + 0.009) return toast(`Najwyżej ${zl(maks)} – tyle zostało do rozliczenia.`, 'blad');
  const r = zParagonem(t, d, kwota);
  await sync.zapisz('ROZLICZENIA', [r]);
  await wczytajDane();
  toast(`Rozliczono ${zl(kwota)} z ${d.zamowienie ? 'zamówieniem' : 'paragonem'} ${d.numer}.`, 'ok', 5000,
    { etykieta: 'Cofnij', fn: async () => { await cofnij(r.id); bezSkoku(rysujBiezacy); } });
}

async function cofnij(idRozl) {
  const r = dane.rozliczenia.find(x => x.id === idRozl);
  if (!r) return;
  await sync.zapisz('ROZLICZENIA', [{ ...r, status: 'anulowane' }]);
  await wczytajDane();
}

/**
 * Reszta wpływu bez paragonu. „Sprzedaż bez paragonu” liczy się w raporcie sprzedaży, a wpływ dostaje
 * wybrane źródło przychodu (gdy część była już rozliczona paragonami – reszta wydziela się jako osobna część).
 */
function wierszeBezParagonu(t, powod, zrodlo) {
  const reszta = zostaloWplywu(t);
  if (!(reszta > 0)) return null;
  const sprzedaz = powod === SPRZEDAZ_BEZ;
  const obiekt = { obiekt_typ: sprzedaz ? 'sprzedaz-bez-paragonu' : 'bez-paragonu', obiekt_id: '', sposob: 'ręcznie', uwagi: sprzedaz ? (zrodlo || SPRZEDAZ_BEZ) : powod };
  if (!sprzedaz || !zrodlo) return { transakcje: [], rozliczenia: [wierszRozliczenia(t, reszta, obiekt)] };
  const rozl = rozliczonoTransakcji(t.id);
  if (!(rozl > 0)) {
    const tt = t.zrodlo_przychodu === zrodlo ? [] : [{ ...t, zrodlo_przychodu: zrodlo }];
    return { transakcje: tt, rozliczenia: [wierszRozliczenia(t, reszta, obiekt)] };
  }
  const { glowna, czesc } = podzielWplyw(t, reszta, { zrodlo_przychodu: zrodlo });
  return { transakcje: [glowna, czesc], rozliczenia: [wierszRozliczenia(czesc, reszta, obiekt)] };
}

/** Wydziela z wpływu część o wartości resztaPln (w zł) jako osobną transakcję z tym samym podzial_id. */
function podzielWplyw(t, resztaPln, pola) {
  const podzialId = t.podzial_id || uuid();
  const kurs = kursWplywu(t);
  const resztaWal = czyPln(t) ? zaokr(resztaPln) : zaokr(num(t.kwota) - doWaluty(t, wplywPln(t) - resztaPln));
  const pierwsza = zaokr(num(t.kwota) - resztaWal);
  return {
    glowna: { ...t, kwota: pierwsza, kwota_pln: zaokr(pierwsza * kurs), podzial_id: podzialId },
    czesc: { ...t, id: uuid(), kwota: resztaWal, kwota_pln: zaokr(resztaPln), podzial_id: podzialId, odcisk: '', ...pola },
  };
}

async function bezParagonu(lista_, powod, zrodlo) {
  const transakcje = [], rozliczenia = [];
  let suma = 0;
  lista_.forEach(t => {
    const w = wierszeBezParagonu(t, powod, zrodlo);
    if (!w) return;
    transakcje.push(...w.transakcje); rozliczenia.push(...w.rozliczenia);
    suma += w.rozliczenia.reduce((s, r) => s + num(r.kwota_pln), 0);
  });
  if (!rozliczenia.length) return;
  await sync.zapiszWiele([{ karta: 'TRANSAKCJE', wiersze: transakcje }, { karta: 'ROZLICZENIA', wiersze: rozliczenia }]);
  await wczytajDane();
  toast(`${rozliczenia.length} ${odmiana(rozliczenia.length, 'wpływ', 'wpływy', 'wpływów')} (${kwotaTxt(zaokr(suma))}) oznaczone: ${powod === SPRZEDAZ_BEZ ? `sprzedaż bez paragonu${zrodlo ? ` – ${zrodlo}` : ''}` : powod}.`, 'ok', 6000);
}

/** Pozostałą część wpływu wydziela jako osobną część z innym źródłem przychodu – jak podział transakcji. */
async function wydzielReszte(t, wybor) {
  const rozl = rozliczonoTransakcji(t.id);
  const reszta = zostaloWplywu(t);
  if (!(rozl > 0) || !(reszta > 0)) return;
  const nazwa = wybor;
  const { glowna, czesc } = podzielWplyw(t, reszta, { typ: 'wpływ', zrodlo_przychodu: nazwa, kategoria: '', podkategoria: '' });
  await sync.zapiszWiele([
    { karta: 'TRANSAKCJE', wiersze: [glowna, czesc] },
    { karta: 'ROZLICZENIA', wiersze: [wierszRozliczenia(czesc, reszta, { obiekt_typ: 'bez-paragonu', obiekt_id: '', sposob: 'wydzielone', uwagi: `Wydzielone: ${nazwa}` })] },
  ]);
  await wczytajDane();
  toast(`Wydzielono ${zl(reszta)} jako „${nazwa}”.`, 'ok');
}

// ───────────────────────── widoki ─────────────────────────

const stan = { filtr: 'wszystko', szukaj: '', biezacy: null, auto: null, zazn: new Set(), powod: SPRZEDAZ_BEZ, zrodlo: '' };

function htmlPowodu(nazwaPrzycisku, akcja, v = '') {
  const zrodla = zrodlaSprzedazy();
  if (!stan.zrodlo || !zrodla.includes(stan.zrodlo)) stan.zrodlo = zrodla[0] || '';
  return `<select name="powod" aria-label="Powód">${POWODY.map(p => `<option ${p === stan.powod ? 'selected' : ''}>${esc(p)}</option>`).join('')}</select>
    ${stan.powod === SPRZEDAZ_BEZ ? `<select name="zrodlo-sprzedazy" aria-label="Źródło przychodu">${zrodla.map(z => `<option ${z === stan.zrodlo ? 'selected' : ''}>${esc(z)}</option>`).join('')}</select>` : ''}
    <button type="button" class="przycisk-maly" data-akcja="${akcja}" data-v="${esc(v)}">${esc(nazwaPrzycisku)}</button>`;
}

function wierszWplywu(t) {
  const rozl = rozliczonoTransakcji(t.id);
  return `<li class="z-wyborem"><label class="wybor-rozl"><input type="checkbox" data-akcja="zazn" data-v="${esc(t.id)}" ${stan.zazn.has(t.id) ? 'checked' : ''} aria-label="Zaznacz"></label><a class="wiersz-rozl" href="#rozliczenie/${encodeURIComponent(t.id)}">
    <span class="data-rozl">${esc(dataKrotko(t.data_operacji))}</span>
    <span class="opis-rozl"><b><span class="rodzaj-rozl wplyw">wpływ</span> ${esc(t.kontrahent || 'Wpływ')}</b>
      <span><span class="etykieta-konta" style="--k:${esc(kolorKonta(t.konto))}">${esc(t.konto)}</span> ${esc(t.opis && t.opis !== t.kontrahent ? t.opis : '')}</span></span>
    <span class="kwoty-rozl"><b>${esc(kwotaTxt(num(t.kwota), t.waluta))}</b>
      <span>${czyPln(t) ? '' : `${esc(zl(wplywPln(t)))} · `}${rozl ? `rozliczono ${esc(zl(rozl))} · ` : ''}zostało ${esc(zl(zostaloWplywu(t)))}</span></span>
  </a></li>`;
}

function wierszParagonu(d) {
  const rozl = rozliczonoParagonu(kluczParagonu(d));
  return `<li><a class="wiersz-rozl" href="#rozliczenie/p:${encodeURIComponent(kluczParagonu(d))}">
    <span class="data-rozl">${esc(dataKrotko(d.data))}</span>
    <span class="opis-rozl"><b><span class="rodzaj-rozl paragon">${d.zamowienie ? 'zamówienie' : 'paragon'}</span> ${esc(d.numer)} <span class="znacznik">${esc(znacznikParagonu(d))}</span></b>
      <span>${esc([d.kontrahent, d.zamowienie ? d.magazyn : '', formaTxt(d)].filter(Boolean).join(' · '))}</span></span>
    <span class="kwoty-rozl"><b>${esc(kwotaTxt(num(d.brutto)))}</b>
      <span>${rozl ? `rozliczono ${esc(kwotaTxt(rozl))} · ` : ''}zostało ${esc(kwotaTxt(zostaloParagonu(d)))}</span></span>
  </a></li>`;
}

const pasujeSzukaj = (...pola) => !stan.szukaj || pola.join(' ').toLowerCase().includes(stan.szukaj.toLowerCase());

function renderLista() {
  const wplywy = otwarteWplywy().filter(t => pasujeSzukaj(t.kontrahent, t.opis, t.kwota, t.konto, t.data_operacji));
  const paragonyWszystkie = otwarteParagony();
  // rozliczone ponad wartość (np. paragon zmniejszony w Subiekcie po rozliczeniu) – do poprawy
  const nadplacone = paragonyIZamowienia().filter(d => rozliczonoParagonu(kluczParagonu(d)) > 0 && zostaloParagonu(d) < -GROSZE);
  const paragony = paragonyWszystkie.filter(d => pasujeSzukaj(d.numer, d.kontrahent, d.brutto, d.magazyn, d.magazyn_symbol, d.data));
  const bezKursu = dane.transakcje.filter(czekaNaKurs);
  const sumaW = zaokr(otwarteWplywy().reduce((s, t) => s + zostaloWplywu(t), 0));
  const bezgot = otwarteParagony();
  const sumaP = zaokr(bezgot.reduce((s, d) => s + zostaloParagonu(d), 0));
  const auto = paryAutomatyczne();
  const elementy = [
    ...(stan.filtr === 'paragony' ? [] : wplywy.map(t => ({ data: t.data_operacji, numer: 'zzz', html: wierszWplywu(t) }))),
    ...(stan.filtr === 'wplywy' ? [] : paragony.map(d => ({ data: d.data, numer: d.numer, html: wierszParagonu(d) }))),
  ].sort((a, b) => poDacie(b, a));   // od najnowszych; tego samego dnia wpływy nad paragonami
  const rozliczone = aktywne().sort((a, b) => String(b.utworzono || b.data).localeCompare(String(a.utworzono || a.data))).slice(0, 150);
  const filtry = [['wszystko', 'Wszystko'], ['wplywy', `Wpływy (${wplywy.length})`], ['paragony', `Paragony (${paragony.length})`], ['rozliczone', 'Rozliczone']];

  $('#widok').innerHTML = `
  <section class="ekran rozliczenia-ekran">
    <div class="naglowek-sekcji"><h1>Rozliczenia</h1></div>
    ${zakladkiRozliczen('bezgotowkowe')}
    <div class="kafle-wskaznikow dwa">
      <div class="wskaznik"><span class="etykieta-wsk">Wpływy bez paragonu</span><b>${esc(kwotaTxt(sumaW))}</b><span class="zmiana">${otwarteWplywy().length} ${odmiana(otwarteWplywy().length, 'wpływ', 'wpływy', 'wpływów')} (bez prywatnych)</span></div>
      <div class="wskaznik"><span class="etykieta-wsk">Paragony bezgotówkowe bez wpływu</span><b>${esc(kwotaTxt(sumaP))}</b><span class="zmiana">${bezgot.length} ${odmiana(bezgot.length, 'paragon', 'paragony', 'paragonów')}</span></div>
    </div>
    ${auto.length ? `<div class="pasek-rozliczenia"><span>Znalazłem <b>${auto.length}</b> ${odmiana(auto.length, 'parę', 'pary', 'par')} wpływ–paragon o tej samej kwocie (${auto.filter(a => a.pewne).length} ze zgodnym nazwiskiem).</span>
      <a class="przycisk-maly" href="#rozliczenia/auto">Przejrzyj i rozlicz</a></div>` : ''}
    <div class="pasek-filtrow">
      <div class="chipy male">${filtry.map(([v, e]) => `<button type="button" class="chip" data-akcja="filtr" data-v="${v}" aria-pressed="${stan.filtr === v}">${esc(e)}</button>`).join('')}</div>
      <input type="search" name="szukaj-rozl" placeholder="Szukaj: nazwisko, numer, kwota, data (np. 2026-09)" value="${esc(stan.szukaj)}" class="szukaj-rozl">
    </div>
    ${nadplacone.length && stan.filtr !== 'rozliczone' ? `<div class="pasek-edycji"><span>Rozliczono więcej niż wartość paragonu (${nadplacone.length}) – pewnie paragon zmieniono w Subiekcie: ${nadplacone.map(d => `<a href="#rozliczenie/p:${encodeURIComponent(kluczParagonu(d))}">${esc(d.numer)} (${esc(d.podmiot)}) ${esc(kwotaTxt(-zostaloParagonu(d)))} za dużo</a>`).join(', ')}. Cofnij tam rozliczenie i rozlicz jeszcze raz.</span></div>` : ''}
    ${stan.zazn.size && stan.filtr !== 'rozliczone' ? `<div class="pasek-masowy">
      <span><b>${stan.zazn.size}</b> ${odmiana(stan.zazn.size, 'wpływ', 'wpływy', 'wpływów')} · ${esc(kwotaTxt(zaokr([...stan.zazn].reduce((s, id) => s + zostaloWplywu(dane.transakcje.find(t => t.id === id) || { kwota: 0, id }), 0))))}</span>
      ${htmlPowodu('Oznacz zaznaczone', 'masowo-bez')}
      <button type="button" class="przycisk-maly drugorzedny" data-akcja="odznacz">Odznacz</button>
    </div>` : ''}
    ${stan.filtr !== 'rozliczone' ? `
      ${bezKursu.length ? `<p class="podpowiedz">${bezKursu.length} ${odmiana(bezKursu.length, 'wpływ w walucie czeka', 'wpływy w walucie czekają', 'wpływów w walucie czeka')} na kurs NBP – pobierze się, gdy będzie internet.</p>` : ''}
      ${stan.filtr !== 'paragony' && wplywy.length ? `<label class="przelacznik male-przel"><input type="checkbox" data-akcja="zazn-wszystkie" ${wplywy.length && wplywy.every(t => stan.zazn.has(t.id)) ? 'checked' : ''}> zaznacz wszystkie widoczne wpływy (np. sprzed wprowadzenia paragonów – wpisz okres w wyszukiwarce)</label>` : ''}
      <p class="podpowiedz">Paragony gotówkowe rozliczasz w zakładce „Paragony gotówkowe – kasa”. Wpływy w walutach liczone w zł po kursie NBP z dnia roboczego przed wpływem.</p>
      <ul class="lista-rozl">${elementy.map(e => e.html).join('') || '<li class="pusto">Nic do rozliczenia.</li>'}</ul>` : `
      <ul class="lista-rozl">${rozliczone.map(r => {
        const t = dane.transakcje.find(x => x.id === r.transakcja_id);
        return `<li class="wiersz-rozl">
          <span class="data-rozl">${esc(dataKrotko(String(r.data).slice(0, 10)))}</span>
          <span class="opis-rozl"><b>${r.obiekt_typ === 'paragon' ? esc(r.uwagi || r.obiekt_id) : r.obiekt_typ === 'sprzedaz-bez-paragonu' ? `sprzedaż bez paragonu: ${esc(r.uwagi || '')}` : `bez paragonu: ${esc(r.uwagi || '')}`}</b>
            <span>${t ? `<a href="#rozliczenie/${encodeURIComponent(t.id)}">${esc(t.kontrahent || 'wpływ')} · ${esc(dataKrotko(t.data_operacji))}</a>` : 'wpływ niedostępny'}${r.sposob === 'automatycznie' ? ' · automatycznie' : r.sposob === 'numer zamówienia' ? ' · automatycznie (numer zamówienia w tytule)' : ''}</span></span>
          <span class="kwoty-rozl"><b>${esc(zl(kwotaPlnRozl(r)))}</b>${r.waluta && r.waluta !== 'PLN' ? `<span>${esc(kwotaTxt(num(r.kwota), r.waluta))}</span>` : ''}<button type="button" class="przycisk-maly drugorzedny" data-akcja="cofnij-rozl" data-v="${esc(r.id)}">Cofnij</button></span>
        </li>`;
      }).join('') || '<li class="pusto">Nic jeszcze nie rozliczono.</li>'}</ul>`}
  </section>`;
}

function renderAuto() {
  if (!stan.auto) {
    stan.auto = paryAutomatyczne();
    stan.autoZazn = new Set(stan.auto.map((a, i) => (a.pewne ? i : null)).filter(i => i !== null));
  }
  const pary = stan.auto;
  $('#widok').innerHTML = `
  <section class="ekran rozliczenia-ekran">
    <a class="wstecz" href="#rozliczenia">Rozliczenia</a>
    <div class="naglowek-sekcji"><h1>Dopasowania automatyczne</h1></div>
    <p class="uwagi-podsumowania">Ta sama kwota w zł, paragon z tego samego dnia albo do 30 dni przed wpływem. Zaznaczone są pary ze zgodnym nazwiskiem; „prawdopodobne” (tylko kwota) sprawdź i zaznacz sam.</p>
    <ul class="lista-rozl">${pary.map((a, i) => `<li class="wiersz-rozl auto ${a.pewne ? 'pewne' : ''}">
      <label class="wybor"><input type="checkbox" data-akcja="auto-zazn" data-v="${i}" ${stan.autoZazn.has(i) ? 'checked' : ''}></label>
      <span class="opis-rozl"><b>${esc(a.t.kontrahent || 'wpływ')} <span class="strzalka">↔</span> ${esc(a.d.numer)} <span class="znacznik">${esc(znacznikParagonu(a.d))}</span> ${esc(a.d.kontrahent || '')}</b>
        <span>paragon ${esc(dataKrotko(a.d.data))}, ${esc(formaTxt(a.d))} · wpływ ${esc(dataKrotko(a.t.data_operacji))} (${esc(a.t.konto)}${czyPln(a.t) ? '' : `, ${esc(kwotaTxt(num(a.t.kwota), a.t.waluta))}`}) · ${a.pewne ? '<span class="znacznik potw">zgodne nazwisko</span>' : '<span class="znacznik czeka">tylko kwota</span>'}</span></span>
      <span class="kwoty-rozl"><b>${esc(zl(a.kwota))}</b></span>
    </li>`).join('') || '<li class="pusto">Brak par o tej samej kwocie.</li>'}</ul>
    ${pary.length ? `<div class="pasek-zapisu-importu"><span>Zaznaczone: <b>${stan.autoZazn.size}</b> z ${pary.length}</span>
      <button type="button" data-akcja="auto-rozlicz" ${stan.autoZazn.size ? '' : 'disabled'}>Rozlicz zaznaczone</button></div>` : ''}
  </section>`;
}

function htmlPowiazanych(rozl, opis) {
  if (!rozl.length) return '';
  return `<ul class="lista-rozl powiazane">${rozl.map(r => `<li class="wiersz-rozl">
    <span class="opis-rozl"><b>${opis(r)}</b><span>rozliczono ${esc(dataKrotko(String(r.data).slice(0, 10)))}</span></span>
    <span class="kwoty-rozl"><b>${esc(zl(kwotaPlnRozl(r)))}</b><button type="button" class="przycisk-maly drugorzedny" data-akcja="cofnij-rozl" data-v="${esc(r.id)}">Cofnij</button></span>
  </li>`).join('')}</ul>`;
}

function renderWplyw(id) {
  const t = dane.transakcje.find(x => x.id === id);
  if (!t) { $('#widok').innerHTML = '<section class="ekran"><p class="pusto">Nie ma takiej transakcji na tym urządzeniu.</p><a href="#rozliczenia">Rozliczenia</a></section>'; return; }
  const rozl = aktywne().filter(r => r.transakcja_id === t.id);
  const zostalo = zostaloWplywu(t);
  const wszystkie = propozycjeParagonow(t).filter(x => pasujeSzukaj(x.d.numer, x.d.kontrahent, x.d.brutto, x.d.magazyn, x.d.magazyn_symbol, x.d.data));
  const pasujace = stan.szukaj ? [] : wszystkie.filter(x => x.pasuje);
  const ilePokazac = stan.ileParagonow || 40;
  const wierszPropozycji = ({ d, zostalo: zp, dokladnie, nazwa }) => `<li class="wiersz-rozl propozycja">
        <span class="data-rozl">${esc(dataKrotko(d.data))}</span>
        <span class="opis-rozl"><b>${esc(d.numer)} <span class="znacznik">${esc(znacznikParagonu(d))}</span> ${esc(d.kontrahent || '')}
          ${dokladnie ? '<span class="znacznik potw">ta sama kwota</span>' : ''}${nazwa ? '<span class="znacznik potw">zgodne nazwisko</span>' : ''}</b>
          <span>${esc(formaTxt(d))} · do rozliczenia ${esc(zl(zp))}</span></span>
        <span class="akcja-rozl"><input name="kwota-rozl" inputmode="decimal" value="${esc(liczbaNaTekst(Math.min(zp, zostalo)))}" aria-label="Kwota w zł">
          <button type="button" class="przycisk-maly" data-akcja="rozlicz" data-p="${esc(kluczParagonu(d))}" data-t="${esc(t.id)}">Rozlicz</button></span>
      </li>`;
  $('#widok').innerHTML = `
  <section class="ekran rozliczenia-ekran">
    <a class="wstecz" href="#rozliczenia">Rozliczenia</a>
    <div class="naglowek-sekcji"><h1>Rozlicz wpływ</h1><a class="przycisk-maly drugorzedny akcja-naglowka" href="#edytuj/${encodeURIComponent(t.id)}">Otwórz transakcję</a></div>
    <div class="karta-ustawien">
      <dl class="info">
        <div><dt>Od</dt><dd><b>${esc(t.kontrahent || '—')}</b></dd></div>
        ${t.opis ? `<div><dt>Tytuł</dt><dd>${esc(t.opis)}</dd></div>` : ''}
        <div><dt>Data, konto</dt><dd>${esc(dataSlownie(t.data_operacji))} · ${esc(t.konto)}</dd></div>
        <div><dt>Kwota wpływu</dt><dd><b>${esc(kwotaWplywuTxt(t))}</b>${czyPln(t) || !kursWplywu(t) ? '' : `<small> kurs średni NBP ${esc(String(kursWplywu(t)).replace('.', ','))} z dnia roboczego przed wpływem</small>`}</dd></div>
        <div><dt>Rozliczono</dt><dd>${esc(zl(rozliczonoTransakcji(t.id)))}</dd></div>
        <div><dt>Zostało</dt><dd><b class="${zostalo > 0 ? 'do-rozl' : 'plus'}">${esc(zl(zostalo))}</b></dd></div>
      </dl>
      ${htmlPowiazanych(rozl, r => {
        if (r.obiekt_typ === 'sprzedaz-bez-paragonu') return `sprzedaż bez paragonu: ${esc(r.uwagi || '')}`;
        if (r.obiekt_typ !== 'paragon') return `bez paragonu: ${esc(r.uwagi || '')}`;
        const d = znajdzParagon(r.obiekt_id);
        return d ? `<a href="#rozliczenie/p:${encodeURIComponent(r.obiekt_id)}">${esc(d.numer)}</a> <span class="znacznik">${esc(znacznikParagonu(d))}</span> ${esc(d.kontrahent || '')} ${esc(dataKrotko(d.data))}` : esc(r.uwagi || r.obiekt_id);
      })}
      ${!czyPln(t) && !kursWplywu(t) ? '<p class="komunikat blad">Brak kursu NBP dla tego wpływu – pobierze się automatycznie, gdy będzie internet (otwórz ponownie Rozliczenia).</p>' : ''}
      ${zostalo > 0.004 ? `<div class="reszta-rozl">
        <span>${rozl.length ? 'Pozostałe' : 'Cały wpływ'} <b>${esc(zl(zostalo))}</b> bez paragonu:</span>
        ${htmlPowodu('Zapisz', 'bez-paragonu', t.id)}
        ${rozl.some(r => r.obiekt_typ === 'paragon') ? `<span class="podpowiedz">albo wydziel jako osobną część:</span>
          <select name="reszta-kat"><option value="">— źródło przychodu —</option>${glowne('wpływ').map(k => `<option>${esc(k.nazwa)}</option>`).join('')}</select>
          <button type="button" class="przycisk-maly drugorzedny" data-akcja="wydziel" data-v="${esc(t.id)}">Wydziel</button>` : ''}
      </div>` : ''}
    </div>
    ${zostalo > 0.004 ? `
    ${pasujace.length ? `<div class="naglowek-listy-importu"><b>Pasujące (ta sama kwota albo nazwisko)</b></div>
    <ul class="lista-rozl">${pasujace.map(wierszPropozycji).join('')}</ul>` : ''}
    <div class="naglowek-listy-importu"><b>Paragony bezgotówkowe sprzed wpływu</b> <span class="podpowiedz">od ${esc(dataKrotko(t.data_operacji))} wstecz (do ${DNI_PRZED} dni)</span>
      <input type="search" name="szukaj-rozl" placeholder="numer, kontrahent, kwota, magazyn" value="${esc(stan.szukaj)}" class="szukaj-rozl"></div>
    <ul class="lista-rozl">${wszystkie.slice(0, ilePokazac).map(wierszPropozycji).join('') || `<li class="pusto">Brak otwartych paragonów bezgotówkowych z ${DNI_PRZED} dni przed wpływem. Sprawdź, czy sprzedaż z tego okresu jest wklejona.</li>`}</ul>
    ${wszystkie.length > ilePokazac ? `<div class="przyciski"><button type="button" class="drugorzedny" data-akcja="wiecej-propozycji">Pokaż starsze (${wszystkie.length - ilePokazac})</button></div>` : ''}` : '<p class="komunikat ok">Wpływ jest w całości rozliczony.</p>'}
  </section>`;
}

function renderParagon(klucz) {
  const d = znajdzParagon(klucz);
  if (!d) { $('#widok').innerHTML = '<section class="ekran"><p class="pusto">Nie ma takiego paragonu na tym urządzeniu.</p><a href="#rozliczenia">Rozliczenia</a></section>'; return; }
  const rozl = aktywne().filter(r => r.obiekt_typ === 'paragon' && r.obiekt_id === klucz);
  const zostalo = zostaloParagonu(d);
  const poz = dane.sprzedazPoz.filter(p => p.podmiot === d.podmiot && String(p.dok_id) === String(d.dok_id));
  const propozycje = propozycjeWplywow(d).filter(x => pasujeSzukaj(x.t.kontrahent, x.t.opis, x.t.kwota)).slice(0, 30);
  $('#widok').innerHTML = `
  <section class="ekran rozliczenia-ekran">
    <a class="wstecz" href="#rozliczenia">Rozliczenia</a>
    <div class="naglowek-sekcji"><h1>${d.zamowienie ? 'Zamówienie' : 'Paragon'} ${esc(d.numer)}</h1><span class="znacznik">${esc(znacznikParagonu(d))}</span></div>
    ${d.zamowienie ? '<p class="podpowiedz">Zamówienie ze Stoiska nie ma jeszcze paragonu w Subiekcie. Rozliczenie przejdzie samo na paragon, gdy wkleisz sprzedaż z Subiektu (rozpoznanie po numerze paragonu w zamówieniu albo po dacie, kwocie i kliencie „ST…”).</p>' : ''}
    <div class="karta-ustawien">
      <dl class="info">
        <div><dt>Data, magazyn</dt><dd>${esc(dataSlownie(d.data))} · ${esc(d.magazyn || '')}</dd></div>
        ${d.kontrahent ? `<div><dt>Kontrahent</dt><dd>${esc(d.kontrahent)}</dd></div>` : ''}
        <div><dt>Wartość brutto</dt><dd><b>${esc(kwotaTxt(num(d.brutto)))}</b> (${esc(formaTxt(d))})</dd></div>
        <div><dt>Zostało do rozliczenia</dt><dd><b class="${zostalo > 0 ? 'do-rozl' : 'plus'}">${esc(kwotaTxt(zostalo))}</b></dd></div>
      </dl>
      ${gotowkowy(d) ? '<p class="podpowiedz">Paragon gotówkowy – rozliczasz go w zakładce „Paragony gotówkowe – kasa”.</p>' : ''}
      ${poz.length ? `<details><summary>Pozycje (${poz.length})</summary><table class="tabela"><tbody>${poz.map(p => `<tr><td>${esc(p.symbol)}</td><td>${esc(p.nazwa)}</td><td class="liczba">${esc(kwotaTxt(num(p.brutto)))}</td></tr>`).join('')}</tbody></table></details>` : ''}
      ${htmlPowiazanych(rozl, r => {
        const t = dane.transakcje.find(x => x.id === r.transakcja_id);
        return t ? `<a href="#rozliczenie/${encodeURIComponent(t.id)}">${esc(t.kontrahent || 'wpływ')}</a> ${esc(kwotaWplywuTxt(t))} · ${esc(dataKrotko(t.data_operacji))}` : 'wpływ niedostępny';
      })}
    </div>
    ${zostalo > GROSZE && !gotowkowy(d) ? `
    <div class="naglowek-listy-importu"><b>Wpływy do wyboru</b> <span class="podpowiedz">od ${esc(dataKrotko(d.data))} (dzień paragonu) do ${DNI_PRZED} dni później</span>
      <input type="search" name="szukaj-rozl" placeholder="nazwisko, kwota" value="${esc(stan.szukaj)}" class="szukaj-rozl"></div>
    <ul class="lista-rozl">${propozycje.map(({ t, zostalo: zt, dokladnie, nazwa }) => `<li class="wiersz-rozl propozycja">
        <span class="data-rozl">${esc(dataKrotko(t.data_operacji))}</span>
        <span class="opis-rozl"><b>${esc(t.kontrahent || 'Wpływ')} ${dokladnie ? '<span class="znacznik potw">ta sama kwota</span>' : ''}${nazwa ? '<span class="znacznik potw">zgodne nazwisko</span>' : ''}</b>
          <span>${esc(t.konto)} · ${esc(t.opis || '')} · zostało ${esc(zl(zt))} z ${esc(kwotaWplywuTxt(t))}</span></span>
        <span class="akcja-rozl"><input name="kwota-rozl" inputmode="decimal" value="${esc(liczbaNaTekst(Math.min(zt, zostalo)))}" aria-label="Kwota">
          <button type="button" class="przycisk-maly" data-akcja="rozlicz" data-p="${esc(klucz)}" data-t="${esc(t.id)}">Rozlicz</button></span>
      </li>`).join('') || `<li class="pusto">Brak wpływów od dnia paragonu do ${DNI_PRZED} dni później.</li>`}</ul>` : gotowkowy(d) ? '' : '<p class="komunikat ok">Paragon jest rozliczony.</p>'}
  </section>`;
}

let przenoszenie = false;
function render(arg) {
  if (!arg && !przenoszenie) {
    przenoszenie = true;
    przeniesRozliczeniaZamowien().then(n => { if (n && location.hash.replace(/^#/, '') === 'rozliczenia') { toast(`${n} ${odmiana(n, 'rozliczenie zamówienia przeszło', 'rozliczenia zamówień przeszły', 'rozliczeń zamówień przeszło')} na paragony z Subiektu.`, 'ok'); bezSkoku(rysujBiezacy); } })
      .then(() => rozliczPoNumerach())
      .then(w => { if (w?.length) { komunikatPoNumerach(w, () => bezSkoku(rysujBiezacy)); bezSkoku(rysujBiezacy); } })
      .catch(() => {}).finally(() => { przenoszenie = false; });
  }
  if (!arg && dane.transakcje.some(czekaNaKurs)) {
    uzupelnijKursy().then(n => { if (n) { toast(`Pobrano kurs NBP dla ${n} ${odmiana(n, 'wpływu', 'wpływów', 'wpływów')} w walucie.`, 'ok'); bezSkoku(rysujBiezacy); } }).catch(() => {});
  }
  if ((arg || null) !== stan.biezacy && (arg || stan.biezacy)) { stan.szukaj = ''; stan.ileParagonow = 40; }   // wyszukiwanie dotyczy jednego ekranu
  stan.biezacy = arg || null;
  if (arg !== 'auto') stan.auto = null;
  if (!arg) renderLista();
  else if (arg === 'auto') renderAuto();
  else if (arg.startsWith('p:')) renderParagon(arg.slice(2));
  else renderWplyw(arg);
}

function rysujBiezacy() { render(stan.biezacy); }

async function klik(e) {
  const b = e.target.closest('[data-akcja]');
  if (!b) return;
  const { akcja, v } = b.dataset;
  if (akcja === 'filtr') { stan.filtr = v; bezSkoku(rysujBiezacy); return; }
  if (akcja === 'wiecej-propozycji') { stan.ileParagonow = (stan.ileParagonow || 40) + 60; bezSkoku(rysujBiezacy); return; }
  if (akcja === 'auto-zazn') { if (b.checked) stan.autoZazn.add(Number(v)); else stan.autoZazn.delete(Number(v)); bezSkoku(renderAuto); return; }
  if (akcja === 'auto-rozlicz') {
    b.disabled = true;
    const wiersze = [...stan.autoZazn].map(i => stan.auto[i]).map(a => zParagonem(a.t, a.d, a.kwota, 'automatycznie'));
    await sync.zapisz('ROZLICZENIA', wiersze);
    await wczytajDane();
    toast(`Rozliczono ${wiersze.length} ${odmiana(wiersze.length, 'parę', 'pary', 'par')}.`, 'ok');
    stan.auto = null;
    location.hash = '#rozliczenia';
    return;
  }
  if (akcja === 'cofnij-rozl') {
    const tak = await okno('Cofnąć rozliczenie?', '<p>Kwota wróci do rozliczenia.</p>',
      [{ etykieta: 'Nie', wartosc: false, klasa: 'drugorzedny', autofocus: true }, { etykieta: 'Cofnij', wartosc: true }]);
    if (!tak) return;
    await cofnij(v);
    bezSkoku(rysujBiezacy);
    return;
  }
  if (akcja === 'rozlicz') {
    const t = dane.transakcje.find(x => x.id === b.dataset.t);
    const d = znajdzParagon(b.dataset.p);
    if (!t || !d) return;
    const pole = b.closest('.wiersz-rozl').querySelector('input[name="kwota-rozl"]');
    b.disabled = true;
    await rozlicz(t, d, liczba(pole.value));
    bezSkoku(rysujBiezacy);
    return;
  }
  if (akcja === 'bez-paragonu') {
    await bezParagonu([dane.transakcje.find(x => x.id === v)].filter(Boolean), stan.powod, stan.zrodlo);
    bezSkoku(rysujBiezacy);
    return;
  }
  if (akcja === 'zazn') { if (b.checked) stan.zazn.add(v); else stan.zazn.delete(v); bezSkoku(rysujBiezacy); return; }
  if (akcja === 'zazn-wszystkie') {
    const widoczne = otwarteWplywy().filter(t => pasujeSzukaj(t.kontrahent, t.opis, t.kwota, t.konto, t.data_operacji));
    if (b.checked) widoczne.forEach(t => stan.zazn.add(t.id)); else widoczne.forEach(t => stan.zazn.delete(t.id));
    bezSkoku(rysujBiezacy); return;
  }
  if (akcja === 'odznacz') { stan.zazn.clear(); bezSkoku(rysujBiezacy); return; }
  if (akcja === 'masowo-bez') {
    const lista_ = [...stan.zazn].map(id => dane.transakcje.find(t => t.id === id)).filter(Boolean);
    const tak = await okno('Oznaczyć zaznaczone wpływy?', `<p>${lista_.length} ${odmiana(lista_.length, 'wpływ', 'wpływy', 'wpływów')} zostanie oznaczonych: <b>${esc(stan.powod === SPRZEDAZ_BEZ ? `sprzedaż bez paragonu – ${stan.zrodlo}` : stan.powod)}</b>. Każde oznaczenie można potem cofnąć.</p>`,
      [{ etykieta: 'Nie', wartosc: false, klasa: 'drugorzedny' }, { etykieta: 'Oznacz', wartosc: true, autofocus: true }]);
    if (!tak) return;
    b.disabled = true;
    await bezParagonu(lista_, stan.powod, stan.zrodlo);
    stan.zazn.clear();
    bezSkoku(rysujBiezacy);
    return;
  }
  if (akcja === 'wydziel') {
    const wybor = $('select[name="reszta-kat"]').value;
    if (!wybor) return toast('Wybierz źródło przychodu dla reszty.', 'blad');
    await wydzielReszte(dane.transakcje.find(x => x.id === v), wybor);
    bezSkoku(rysujBiezacy);
  }
}

function zmiana(e) {
  if (e.target.name === 'powod') { stan.powod = e.target.value; bezSkoku(rysujBiezacy); }
  else if (e.target.name === 'zrodlo-sprzedazy') stan.zrodlo = e.target.value;
}

let zegar = null;
function wejscie(e) {
  if (e.target.name !== 'szukaj-rozl') return;
  stan.szukaj = e.target.value;
  clearTimeout(zegar);
  zegar = setTimeout(() => {
    const poz = e.target.selectionStart;
    bezSkoku(rysujBiezacy);
    const el = $('input[name="szukaj-rozl"]');
    if (el) { el.focus(); el.setSelectionRange(poz, poz); }
  }, 250);
}

export const ekran = { render, klik, zmiana, wejscie };
