// Analiza transakcji podyktowanej głosem (reguły, bez AI) – „🎤 Dodaj głosowo” w Finansach.
// Wejście: tekst z dyktowania klawiaturą (działa bez internetu: Gboard z pobranym polskim, dyktowanie iPhone'a, Wispr Flow)
// albo z mikrofonu w aplikacji (Web Speech – potrzebny internet).
// Szablon mówienia: „[wydatek | wpływ | przelew], [kwota] [waluta], [konto], [kategoria], [kontrahent], [INCO | OFI | prywatne], [data], opis …”
// np. „Wydatek 120 złotych, mBank, paliwo, Orlen, INCO, wczoraj, opis tankowanie na kiermasz”.
// Kilka transakcji naraz: każda w nowej linii albo po słowie „następna” / „kolejna”.
// Moduł bez DOM – testowany w Node (dane podaje glos.js).

export const normalizuj = s => String(s ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ł/g, 'l');

/** Klucz „fonetyczny” dla przekręceń z rozpoznawania mowy (Revolut ~ rewolut, Erste ~ erszte). */
export function fonetycznie(s) {
  return normalizuj(s).replace(/[^a-z0-9]/g, '')
    .replace(/ch/g, 'h').replace(/qu/g, 'k').replace(/c/g, 'k').replace(/kk/g, 'k')
    .replace(/[yj]/g, 'i').replace(/v/g, 'w').replace(/x/g, 'ks').replace(/ph/g, 'f').replace(/sz/g, 's').replace(/rz/g, 'z')
    .replace(/(.)\1+/g, '$1');
}

function lev(a, b) {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > 2) return 9;
  const d = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = d[0]; d[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const t = d[j];
      d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = t;
    }
  }
  return d[b.length];
}
const rdzen = s => s.replace(/[aeiouy]+$/, '').replace(/(em|ie|ach|ami|ow|om)$/, '');
/** 0 = nie pasuje; im więcej, tym lepiej (dokładne > odmiana > literówka). a – słowo z mowy (fonetycznie), b – słowo wzorca. */
function podobienstwo(a, b) {
  if (!a || !b) return 0;
  if (a === b) return b.length;
  const m = Math.min(a.length, b.length);
  if (m < 3) return 0;
  const ra = rdzen(a), rb = rdzen(b);
  if (ra.length >= 3 && ra === rb) return b.length - 0.5;                        // odmiana: gotówką ~ gotówka, mbanku ~ mbank
  if (m >= 4 && (a.startsWith(b) || b.startsWith(a)) && Math.abs(a.length - b.length) <= 3) return b.length - 1;
  const l = lev(a, b);
  if ((m >= 4 && l <= 1) || (m >= 7 && l <= 2)) return b.length - 1.5 * l;
  return 0;
}

// ───────── liczebniki ─────────
const JEDNOSTKI = { zero: 0, jeden: 1, jedna: 1, jedno: 1, dwa: 2, dwie: 2, trzy: 3, cztery: 4, piec: 5, szesc: 6, siedem: 7, osiem: 8, dziewiec: 9 };
const NASTKI = { dziesiec: 10, jedenascie: 11, dwanascie: 12, trzynascie: 13, czternascie: 14, pietnascie: 15, szesnascie: 16, siedemnascie: 17,
  osiemnascie: 18, dziewietnascie: 19 };
const DZIESIATKI = { dwadziescia: 20, trzydziesci: 30, czterdziesci: 40, piecdziesiat: 50, szescdziesiat: 60, siedemdziesiat: 70, osiemdziesiat: 80, dziewiecdziesiat: 90 };
const SETKI = { sto: 100, dwiescie: 200, trzysta: 300, czterysta: 400, piecset: 500, szescset: 600, siedemset: 700, osiemset: 800, dziewiecset: 900 };
const TYSIAC = /^(tysiac|tysiace|tysiecy|tys|k)$/;
function liczebnik(w) {
  if (w in JEDNOSTKI) return { v: JEDNOSTKI[w], rz: 1 };
  if (w in NASTKI) return { v: NASTKI[w], rz: 2 };
  if (w in DZIESIATKI) return { v: DZIESIATKI[w], rz: 10 };
  if (w in SETKI) return { v: SETKI[w], rz: 100 };
  return null;
}
// liczebniki porządkowe dni („trzeciego grudnia”)
const PORZADKOWE = { pierwszego: 1, drugiego: 2, trzeciego: 3, czwartego: 4, piatego: 5, szostego: 6, siodmego: 7, osmego: 8, dziewiatego: 9, dziesiatego: 10,
  jedenastego: 11, dwunastego: 12, trzynastego: 13, czternastego: 14, pietnastego: 15, szesnastego: 16, siedemnastego: 17, osiemnastego: 18,
  dziewietnastego: 19, dwudziestego: 20, trzydziestego: 30 };

// ───────── słowa kluczowe ─────────
const ZL = /^(zl|zloty|zlote|zlotych|zlotego|pln|zeta|zet|ziko|zlociszy)$/;
const GROSZE = /^(gr|grosz|grosze|groszy)$/;
const WALUTY = [[/^(euro|eur|euraskow|eurasow|ojro)$/, 'EUR'], [/^(dolar|dolary|dolarow|dolarach|usd|dolce)$/, 'USD'], [/^(funt|funty|funtow|gbp)$/, 'GBP'],
  [/^(peso|pesos|cop)$/, 'COP']];
const TYP_WYDATEK = /^(wydatek|wydatki|wydalem|wydalam|wydane|zaplacilem|zaplacilam|zaplacone|kupilem|kupilam|koszt|koszty|oplata|oplacilem|platnosc|zakup|zakupy|rachunek|faktura)$/;
const TYP_WPLYW = /^(wplyw|wplywy|wplynelo|wplynal|wplynela|przychod|przychody|dostalem|dostalam|otrzymalem|otrzymalam|wplata|wplacil|wplacila|zarobek|utarg|sprzedaz|sprzedalem|sprzedalam|zwrot)$/;
const WYPLATA = /^(wyplata|wyplacilem|wyplacilam|wyplacone|wyplacic)$/;
const TYP_PRZEKS = /^(przeksiegowanie|przeksiegowalem|przenioslem|przenioslam|przelalem|przelalam|przelew|przelewem|transfer|bankomat|bankomatu|wplatomat|wplatomatu)$/;
const OPIS = /^(opis|opisem|notatka|notatke|uwagi|uwaga|tytulem|tytul)$/;
const OSOBA = /^(osoba|osoba|osobe|osoby)$/;
const KONTRAHENT = /^(kontrahent|kontrahenta|kontrahentem|firma|firmy|sklep|sklepie|odbiorca|nadawca|platnik)$/;
const NA = /^(na|do)$/;
const Z = /^(z|ze|zkonta)$/;
const KONTO_SLOWO = /^(konto|konta|koncie|kontem|rachunek|rachunku|karta|karte|karty|karta_platnicza)$/;
const NASTEPNA = /^(nastepna|nastepny|nastepne|kolejna|kolejny|kolejne|nowa_transakcja)$/;
const DZIS = /^(dzis|dzisiaj|teraz)$/;
const WCZORAJ = /^(wczoraj|wczorajszy|wczorajsza)$/;
const PRZEDWCZORAJ = /^(przedwczoraj)$/;
const DNIA = /^(dnia|data|dniu|dzien)$/;
const MIESIACE = ['styczen|stycznia|styczniu', 'luty|lutego|lutym', 'marzec|marca|marcu', 'kwiecien|kwietnia|kwietniu', 'maj|maja|maju', 'czerwiec|czerwca|czerwcu',
  'lipiec|lipca|lipcu', 'sierpien|sierpnia|sierpniu', 'wrzesien|wrzesnia|wrzesniu', 'pazdziernik|pazdziernika|pazdzierniku', 'listopad|listopada|listopadzie',
  'grudzien|grudnia|grudniu'].map(m => new RegExp(`^(${m})$`));
const DNI_TYG = ['niedziela|niedziele|niedzieli', 'poniedzialek|poniedzialku', 'wtorek|wtorku', 'sroda|srode|srody', 'czwartek|czwartku', 'piatek|piatku', 'sobota|sobote|soboty']
  .map(m => new RegExp(`^(${m})$`));
const PODMIOTY = [[/^(inco|inko|inka|inku|ink|incu|inkiem|inkasa)$/, 'INCO'], [/^(ofi|ofii|offi|ofik|oficjalne|oficjalnie|oficjalny|oficjalna|oficjalnym)$/, 'OFI'],
  [/^(prywatne|prywatnie|prywatny|prywatna|prywatnych|prywatnym|priv|osobiste|osobisty|osobiscie|moje)$/, 'Prywatne']];
const WYPELNIACZE = new Set(['i', 'oraz', 'a', 'to', 'jest', 'byl', 'bylo', 'byla', 'tak', 'no', 'yyy', 'eee', 'hmm', 'ok', 'okej', 'dobra', 'wiec', 'czyli', 'sie', 'mi',
  'mnie', 'za', 'po', 'w', 'we', 'u', 'od', 'dla', 'przez', 'kategoria', 'kategorii', 'kategorie', 'zrodlo', 'zrodla', 'podmiot', 'transakcja', 'transakcji', 'zapisz',
  'dodaj', 'kwota', 'kwote', 'kwoty', 'waluta', 'walucie', 'kurs', 'wynosi', 'wyniosl', 'wyniosla', 'razem', 'suma', 'tylko', 'koniec', 'dziekuje', 'bo', 'ze', 'ten', 'ta', 'te']);

// Słowa potoczne → nazwa kategorii (używane tylko, gdy taka kategoria jest w Słowniku).
const SYNONIMY = {
  wydatek: [
    [/^(paliwo|paliwa|tankowanie|tankowalem|benzyna|benzyny|diesel|ropa|orlen|orlenie|shell|circle|lotos|stacja|stacji|parking|parkingu|myjnia|mechanik|warsztat|opony|samochod|auto|autem)$/, ['Samochód']],
    [/^(jedzenie|jedzenia|obiad|obiadu|lunch|kolacja|sniadanie|restauracja|restauracji|kawiarnia|kawa|spozywcze|biedronka|lidl|zabka|carrefour|catering)$/, ['Wyżywienie']],
    [/^(kurier|kuriera|paczka|paczki|paczke|przesylka|przesylki|wysylka|wysylki|paczkomat|inpost|apaczka|dpd|dhl|poczta|pocztowe)$/, ['Wysyłki']],
    [/^(pociag|pociagu|pkp|intercity|bilet|bilety|lot|samolot|samolotu|uber|bolt|taksowka|taxi|autobus|hotel|nocleg|noclegu|airbnb|booking)$/, ['Podróże']],
    [/^(zus|podatek|podatku|podatki|vat|pit|cit|urzad|skarbowy)$/, ['ZUS i podatki']],
    [/^(abonament|abonamentu|subskrypcja|subskrypcji|program|programu|aplikacja|licencja|spotify|apple|google|netflix|canva|adobe|chatgpt|claude|hosting|domena)$/, ['Programy i abonamenty']],
    [/^(wynagrodzenie|wynagrodzenia|pensja|pensji|wyplata|wyplaty|konfekcja|konfekcje|honorarium)$/, ['Wypłaty i wynagrodzenia']],
    [/^(towar|towaru|towary|surowiec|surowce|material|materialy|hurtownia)$/, ['Towar i zakupy']],
    [/^(etykiety|etykieta|etykiet|opakowania|opakowanie|opakowan|druk|drukarnia|kartony|karton|sloiczki|woreczki)$/, ['Opakowania, druk, etykiety']],
    [/^(czynsz|czynszu|najem|wynajem|media|prad|pradu|gaz|woda|internet|telefon|telefonu)$/, ['Czynsz i media']],
    [/^(ksiegowa|ksiegowosc|ksiegowej|prawnik|notariusz|usluga|uslugi|serwis|sprzatanie)$/, ['Usługi']],
    [/^(festiwal|festiwalu|wydarzenie|wydarzenia|event|kiermasz|kiermaszu|targi)$/, ['Wydarzenia festiwale']],
  ],
  'wpływ': [
    [/^(sklep|sklepu|internetowy|internetowego|woocommerce|strona|strony|online)$/, ['Sklep internetowy']],
    [/^(stoisko|stoiska|kiermasz|kiermaszu|targi|targow|festiwal|festiwalu|gastro|bilet|bilety)$/, ['Stoiska i kiermasze']],
    [/^(ceremonia|ceremonii|ceremonie|warsztat|warsztaty|warsztatow|krag|kregu)$/, ['Ceremonie i warsztaty']],
    [/^(wyprawa|wyprawy|wyprawe|zaliczka|zaliczki|expedycja|ekspedycja)$/, ['Wyprawy']],
    [/^(zamowienie|zamowienia|wysylka|stacjonarne|stacjonarnie|magazyn)$/, ['Zamówienia stacjonarne i wysyłka']],
    [/^(zagranica|zagraniczna|zagraniczne|londyn|anglia|niemcy|holandia)$/, ['Sprzedaż za granicą']],
  ],
};

const wielka = s => String(s || '').trim().replace(/^(\p{L})/u, m => m.toUpperCase());

/** Tekst jednej transakcji → słowa z pozycją (oryginał do opisu i kontrahenta), segmenty po przecinkach. */
function zetony(tekst) {
  const oryg = String(tekst || '')
    .replace(/(\d)\s*(zł|zl|pln|eur|€|usd|\$|gbp|£)/gi, '$1 $2')
    .replace(/€/g, ' euro ').replace(/\$/g, ' dolar ').replace(/£/g, ' funt ')
    .replace(/\bm\s*bank/gi, 'mBank').replace(/\bem\s*bank/gi, 'mBank');
  const wynik = [];
  let seg = 0;
  const re = /(\d{4}-\d{1,2}-\d{1,2}|\d+(?:[.,]\d{1,2})?(?:[.,]\d{4})?)|([\p{L}\d_%#'-]+)|([,;:!?\n]|\.(?=\s|$))/gu;
  let m;
  while ((m = re.exec(oryg))) {
    if (m[3]) { seg++; wynik.push({ t: 'sep' }); continue; }
    if (m[1]) {
      const raw = m[1];
      // data „2026-12-03”, „3.12”, „3.12.2026” zostaje tekstem do rozpoznania daty; „120,50” – liczba (kwoty mówi się z przecinkiem)
      const iso = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
      if (iso) { wynik.push({ t: 'slowo', w: raw, o: raw, seg, data: `${+iso[3]}.${+iso[2]}.${iso[1]}` }); continue; }
      const dm = raw.match(/^(\d{1,2})\.(\d{1,2})(?:\.(\d{4}))?$/);
      if (dm && +dm[1] >= 1 && +dm[1] <= 31 && +dm[2] >= 1 && +dm[2] <= 12) { wynik.push({ t: 'slowo', w: raw, o: raw, seg, data: raw }); continue; }
      wynik.push({ t: 'liczba', v: Number(raw.replace(',', '.')), o: raw, seg });
      continue;
    }
    const o = m[2];
    const w = normalizuj(o).replace(/[^a-z0-9_%#-]/g, '');
    if (!w) continue;
    wynik.push({ t: 'slowo', w, s: fonetycznie(w), o, seg });
  }
  // liczebniki słowne → liczby („sto dwadzieścia”, „dwa tysiące pięćset”)
  const out = [];
  for (let i = 0; i < wynik.length; i++) {
    const z = wynik[i];
    const l = z.t === 'slowo' ? liczebnik(z.w) : null;
    if (!l) { out.push(z); continue; }
    let v = l.v, rz = l.rz, o = z.o, tys = 0;
    while (i + 1 < wynik.length && wynik[i + 1].t === 'slowo') {
      const nx = wynik[i + 1];
      if (TYSIAC.test(nx.w)) { tys += (v || 1) * 1000; v = 0; rz = 1000; o += ' ' + nx.o; i++; continue; }
      const n = liczebnik(nx.w);
      if (!n || (n.rz >= rz && rz !== 1000) || rz === 2 || (n.rz === 2 && rz < 100 && rz !== 1000)) break;
      v += n.v; rz = n.rz; o += ' ' + nx.o; i++;
    }
    out.push({ t: 'liczba', v: tys + v, o, seg: z.seg, slownie: true });
  }
  // „tysiąc” bez liczby przed
  return out.map(z => (z.t === 'slowo' && /^tysiac$/.test(z.w) ? { t: 'liczba', v: 1000, o: z.o, seg: z.seg, slownie: true } : z));
}

/** Dzieli dyktowanie na transakcje: nowa linia albo „następna” / „kolejna”. */
export function podzielNaTransakcje(tekst) {
  return String(tekst || '').split(/\n+|(?:^|[\s,.;])(?:następn[aey]|kolejn[aey]|nowa transakcja)(?:\s+transakcj[aię])?(?=[\s,.:;]|$)/i)
    .map(s => s.replace(/^[\s,.;:]+|[\s,.;:]+$/g, '').replace(/^(?:następn[aey]|kolejn[aey]|nowa)(?:\s+transakcj[aię])?[\s,.;:]*/i, '')).filter(s => /\p{L}|\d/u.test(s));
}

/** Najlepsze dopasowanie listy wzorców (nazwy kont, kategorii, osób) do słów od pozycji i (1–3 słowa, także sklejone „em bank”). */
function dopasujNazwe(z, i, wzorce, uzyte) {
  let naj = null;
  for (const wz of wzorce) {
    const slowa = wz.slowa;
    if (!slowa.length) continue;
    // sklejone 1–3 słowa z mowy porównane ze sklejoną nazwą albo pierwszym słowem nazwy
    for (let n = 1; n <= 3; n++) {
      const kaw = z.slice(i, i + n);
      if (kaw.length < n || kaw.some((x, k) => x.t !== 'slowo' || uzyte.has(i + k))) break;
      const sklej = kaw.map(x => x.s).join('');
      let wynik = 0, ileSlow = 0;
      const calosc = slowa.join('');
      const p = podobienstwo(sklej, calosc);
      if (p > 0) { wynik = p + 2; ileSlow = slowa.length; }
      else if (n === 1) {
        // pojedyncze słowo pasuje do jednego ze znaczących słów nazwy (np. „czynsz” → „Czynsz i media”)
        for (const s of slowa) { const q = podobienstwo(sklej, s); if (q > wynik && s.length >= 4) { wynik = q; ileSlow = 1; } }
      }
      if (wynik > 0 && (!naj || wynik + ileSlow * 0.1 > naj.wynik)) naj = { wz, wynik: wynik + ileSlow * 0.1, od: i, n };
    }
  }
  return naj;
}

const slowaWzorca = (nazwa, pomin = []) => normalizuj(nazwa).split(/[^a-z0-9]+/).filter(s => s && !pomin.includes(s) && !['i', 'z', 'w', 'do', 'na', 'oraz'].includes(s)).map(fonetycznie);

function dzienTygodnia(dzis, cel) {
  const d = new Date(dzis + 'T12:00:00');
  let roz = (d.getDay() - cel + 7) % 7;
  d.setDate(d.getDate() - roz);
  return d.toISOString().slice(0, 10);
}
const dodajDni = (dzis, n) => { const d = new Date(dzis + 'T12:00:00'); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
function zlozDate(dzis, dzien, miesiac, rok) {
  let r = rok || Number(dzis.slice(0, 4));
  const iso = (y) => `${y}-${String(miesiac).padStart(2, '0')}-${String(dzien).padStart(2, '0')}`;
  if (!rok && iso(r) > dzis) r -= 1;                         // „15 grudnia” w styczniu = zeszły rok
  const wynik = iso(r);
  return /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(wynik) ? wynik : '';
}

/**
 * Analiza jednej transakcji.
 * ctx: { konta: [{ nazwa, waluta, typKonta }], kategorie: { wydatek: [{ nazwa, pod: [nazwy] }], 'wpływ': [...] }, podmioty: [], osoby: [],
 *        kontrahenci: [], reguly: [{ tekst, kategoria, podkategoria, typ }], historia: (kontrahent, typ) => { kategoria, podkategoria } | null, dzis }
 */
export function analizujJedna(tekst, ctx) {
  const dzis = ctx.dzis;
  const z = zetony(tekst);
  const uzyte = new Set();
  const uzyj = (...ix) => ix.forEach(i => uzyte.add(i));
  const w = { typ: '', kwota: null, waluta: '', konto: '', konto_docelowe: '', kategoria: '', podkategoria: '', kontrahent: '', podmiot: '', data: '', opis: '', osoba: '',
    zrodla: {} };
  const blokady = [], uwagi = [];
  const slowo = i => (z[i]?.t === 'slowo' ? z[i].w : '');

  // 1) „opis …” – reszta wypowiedzi to opis (oryginalne słowa)
  const iOpis = z.findIndex(x => x.t === 'slowo' && OPIS.test(x.w));
  let opisJawny = '';
  if (iOpis >= 0) {
    opisJawny = z.slice(iOpis + 1).filter(x => x.t !== 'sep').map(x => x.o).join(' ').trim();
    for (let i = iOpis; i < z.length; i++) uzyte.add(i);
  }

  // 2) typ
  for (let i = 0; i < z.length; i++) {
    if (uzyte.has(i) || z[i].t !== 'slowo') continue;
    const s = z[i].w;
    if (TYP_PRZEKS.test(s) && /^(przelew|przelewem)$/.test(s)) continue;           // „przelew” rozstrzygamy niżej (zapłata przelewem albo przeksięgowanie)
    if (TYP_WPLYW.test(s)) { w.typ ||= 'wpływ'; uzyj(i); }
    else if (TYP_WYDATEK.test(s)) { w.typ ||= 'wydatek'; uzyj(i); }
    else if (TYP_PRZEKS.test(s)) { w.typ ||= 'przeksięgowanie'; uzyj(i); if (/bankomat/.test(s)) w.zrodla.bankomat = true; }
  }

  if (w.zrodla.bankomat) z.forEach((x, i) => { if (!uzyte.has(i) && x.t === 'slowo' && WYPLATA.test(x.w)) uzyj(i); });

  // 3) osoba („osoba Olek”)
  for (let i = 0; i < z.length; i++) {
    if (uzyte.has(i) || z[i].t !== 'slowo' || !OSOBA.test(z[i].w)) continue;
    const nx = z[i + 1];
    if (nx?.t === 'slowo') {
      const traf = dopasujNazwe(z, i + 1, (ctx.osoby || []).map(n => ({ nazwa: n, slowa: slowaWzorca(n) })), uzyte);
      w.osoba = traf ? traf.wz.nazwa : wielka(nx.o);
      uzyj(i, i + 1); if (traf) for (let k = 0; k < traf.n; k++) uzyj(traf.od + k);
    }
  }

  // 4) data
  for (let i = 0; i < z.length; i++) {
    if (uzyte.has(i)) continue;
    const x = z[i];
    if (x.t === 'slowo' && x.data) {
      const [d, m, r] = x.data.split('.').map(Number);
      const iso = zlozDate(dzis, d, m, r); if (iso) { w.data = iso; uzyj(i); if (DNIA.test(slowo(i - 1))) uzyj(i - 1); }
      continue;
    }
    if (x.t !== 'slowo') {
      // „3 grudnia”, „3 12” po słowie „dnia”
      const mies = MIESIACE.findIndex(re => re.test(slowo(i + 1)));
      if (x.t === 'liczba' && mies >= 0 && x.v >= 1 && x.v <= 31 && Number.isInteger(x.v)) {
        const rok = z[i + 2]?.t === 'liczba' && z[i + 2].v > 2000 ? z[i + 2].v : 0;
        const iso = zlozDate(dzis, x.v, mies + 1, rok);
        if (iso) { w.data = iso; uzyj(i, i + 1); if (rok) uzyj(i + 2); if (DNIA.test(slowo(i - 1))) uzyj(i - 1); }
      } else if (x.t === 'liczba' && DNIA.test(slowo(i - 1)) && z[i + 1]?.t === 'liczba' && x.v <= 31 && z[i + 1].v <= 12) {
        const iso = zlozDate(dzis, x.v, z[i + 1].v, 0); if (iso) { w.data = iso; uzyj(i - 1, i, i + 1); }
      }
      continue;
    }
    const s = x.w;
    if (DZIS.test(s)) { w.data = dzis; uzyj(i); }
    else if (WCZORAJ.test(s)) { w.data = dodajDni(dzis, -1); uzyj(i); }
    else if (PRZEDWCZORAJ.test(s)) { w.data = dodajDni(dzis, -2); uzyj(i); }
    else if (s in PORZADKOWE) {
      const mies = MIESIACE.findIndex(re => re.test(slowo(i + 1)));
      if (mies >= 0) { const iso = zlozDate(dzis, PORZADKOWE[s] + (/^(pierwszego|drugiego|trzeciego|czwartego|piatego|szostego|siodmego|osmego|dziewiatego)$/.test(slowo(i + 1)) ? 0 : 0), mies + 1, 0); if (iso) { w.data = iso; uzyj(i, i + 1); } }
      else if ((s === 'dwudziestego' || s === 'trzydziestego') && slowo(i + 1) in PORZADKOWE) {
        const mies2 = MIESIACE.findIndex(re => re.test(slowo(i + 2)));
        if (mies2 >= 0) { const iso = zlozDate(dzis, PORZADKOWE[s] + PORZADKOWE[slowo(i + 1)], mies2 + 1, 0); if (iso) { w.data = iso; uzyj(i, i + 1, i + 2); } }
      }
    } else {
      const dt = DNI_TYG.findIndex(re => re.test(s));
      if (dt >= 0) { w.data = dzienTygodnia(dzis, dt); uzyj(i); if (/^(w|we|zeszly|zeszla|ostatni|ostatnia|w_zeszly)$/.test(slowo(i - 1))) uzyj(i - 1); }
    }
  }

  // 5) kwota i waluta: pierwsza liczba (nie data); „120 zł 50 gr”, „sto dwadzieścia złotych pięćdziesiąt groszy”
  for (let i = 0; i < z.length; i++) {
    if (uzyte.has(i) || z[i].t !== 'liczba') continue;
    let v = z[i].v; uzyj(i);
    let j = i + 1;
    if (z[j]?.t === 'slowo' && ZL.test(z[j].w)) { w.waluta = 'PLN'; uzyj(j); j++; }
    else if (z[j]?.t === 'slowo') { const wal = WALUTY.find(([re]) => re.test(z[j].w)); if (wal) { w.waluta = wal[1]; uzyj(j); j++; } }
    if (z[j]?.t === 'liczba' && z[j].v < 100 && Number.isInteger(z[j].v) && z[j + 1]?.t === 'slowo' && GROSZE.test(z[j + 1].w)) { v += z[j].v / 100; uzyj(j, j + 1); }
    else if (z[j]?.t === 'liczba' && z[j].v < 100 && Number.isInteger(v) && z[j].slownie && w.waluta) { v += z[j].v / 100; uzyj(j); }   // „sto złotych pięćdziesiąt”
    w.kwota = Math.round(v * 100) / 100;
    break;
  }
  // waluta osobno („w euro”, „dolarów”)
  if (!w.waluta) for (let i = 0; i < z.length; i++) {
    if (uzyte.has(i) || z[i].t !== 'slowo') continue;
    if (ZL.test(z[i].w)) { w.waluta = 'PLN'; uzyj(i); break; }
    const wal = WALUTY.find(([re]) => re.test(z[i].w)); if (wal) { w.waluta = wal[1]; uzyj(i); break; }
  }

  // 6) podmiot
  for (let i = 0; i < z.length; i++) {
    if (uzyte.has(i) || z[i].t !== 'slowo') continue;
    const p = PODMIOTY.find(([re]) => re.test(z[i].w));
    if (p && (!ctx.podmioty?.length || ctx.podmioty.includes(p[1]))) { w.podmiot = p[1]; uzyj(i); }
  }

  // 7) konta (w kolejności wypowiedzi); „z X na Y” albo dwa konta → przeksięgowanie
  const wzorceKont = (ctx.konta || []).map(k => ({ nazwa: k.nazwa, waluta: k.waluta, typKonta: k.typKonta,
    slowa: slowaWzorca(k.nazwa, ['pln', 'eur', 'usd', 'gbp', 'cop', 'sp', 'o', 'oo', 'konto', 'kasa'].filter(s => !(normalizuj(k.nazwa).startsWith('kasa') && s === 'kasa'))) }));
  const konta = [];
  for (let i = 0; i < z.length; i++) {
    if (uzyte.has(i) || z[i].t !== 'slowo') continue;
    const traf = dopasujNazwe(z, i, wzorceKont, uzyte);
    if (!traf || traf.wynik < 3.5) continue;
    // ta sama nazwa w kilku walutach („mBank PLN”, „mBank EUR”) – wybór po walucie
    const rdzenNazwy = traf.wz.slowa.join('');
    const rodzina = wzorceKont.filter(k => k.slowa.join('') === rdzenNazwy);
    const k = rodzina.find(x => x.waluta === (w.waluta || 'PLN')) || rodzina.find(x => !x.waluta) || traf.wz;
    const naCel = NA.test(slowo(i - 1)) || (KONTO_SLOWO.test(slowo(i - 1)) && NA.test(slowo(i - 2)));
    konta.push({ nazwa: k.nazwa, na: naCel });
    for (let q = 0; q < traf.n; q++) uzyj(i + q);
    if (NA.test(slowo(i - 1)) || Z.test(slowo(i - 1))) uzyj(i - 1);
    if (KONTO_SLOWO.test(slowo(i - 1))) { uzyj(i - 1); if (NA.test(slowo(i - 2)) || Z.test(slowo(i - 2))) uzyj(i - 2); }
    i += traf.n - 1;
  }
  // „gotówką” / „gotówka” jako forma płatności = konto gotówkowe (gdy go nie podano wprost)
  const unik = [...new Map(konta.map(k => [k.nazwa, k])).values()];
  if (w.zrodla.bankomat && unik.length === 1 && !unik[0].na) {
    const got = (ctx.konta || []).find(k => k.typKonta === 'gotowka' && /got[oó]wka/i.test(k.nazwa)) || (ctx.konta || []).find(k => k.typKonta === 'gotowka');
    if (got) unik.push({ nazwa: got.nazwa, na: true });
  }
  if (unik.length >= 2 && (w.typ === 'przeksięgowanie' || w.typ === '' || unik.some(k => k.na))) {
    const cel = unik.find(k => k.na) || unik[1];
    const zrod = unik.find(k => k !== cel);
    w.typ = 'przeksięgowanie'; w.konto = zrod.nazwa; w.konto_docelowe = cel.nazwa;
  } else if (unik.length) {
    w.konto = unik[0].nazwa;
    if (unik.length > 1) uwagi.push(`Kilka kont w wypowiedzi – wybrałem „${unik[0].nazwa}”.`);
  }
  // „przelew” bez dwóch kont = forma płatności, nie przeksięgowanie
  for (let i = 0; i < z.length; i++) if (!uzyte.has(i) && z[i].t === 'slowo' && /^(przelew|przelewem)$/.test(z[i].w)) { uzyj(i); if (unik.length >= 2) w.typ = 'przeksięgowanie'; }
  if (w.typ === 'przeksięgowanie' && !w.konto_docelowe) w.typ = '';     // „przelałem” bez drugiego konta – zwykła płatność
  if (!w.typ) w.typ = 'wydatek';

  // 8) kontrahent wskazany słowem („kontrahent Orlen”, „sklep Castorama”)
  for (let i = 0; i < z.length; i++) {
    if (uzyte.has(i) || z[i].t !== 'slowo' || !KONTRAHENT.test(z[i].w)) continue;
    const reszta = [];
    for (let j = i + 1; j < z.length && z[j].t === 'slowo' && !uzyte.has(j) && reszta.length < 4; j++) reszta.push(j);
    if (reszta.length) { w.kontrahent = reszta.map(j => z[j].o).join(' '); uzyj(i, ...reszta); }
  }

  // „od Jana Nowaka” (wpływ) – kontrahent to słowa po „od” pisane wielką literą
  if (!w.kontrahent) for (let i = 0; i < z.length; i++) {
    if (uzyte.has(i) || z[i].t !== 'slowo' || !/^(od|ode)$/.test(z[i].w)) continue;
    const ix = [];
    for (let j = i + 1; j < z.length && ix.length < 3 && !uzyte.has(j) && z[j].t === 'slowo' && /^\p{Lu}/u.test(z[j].o); j++) ix.push(j);
    if (ix.length) { w.kontrahent = ix.map(j => z[j].o).join(' '); uzyj(i, ...ix); break; }
  }

  // 9) kategoria: nazwy z listy (także podkategorie), potem słowa potoczne
  if (w.typ !== 'przeksięgowanie') {
    const kat = ctx.kategorie?.[w.typ] || [];
    const wz = [];
    kat.forEach(k => {
      wz.push({ nazwa: k.nazwa, kategoria: k.nazwa, podkategoria: '', slowa: slowaWzorca(k.nazwa) });
      (k.pod || []).forEach(p => wz.push({ nazwa: p, kategoria: k.nazwa, podkategoria: p, slowa: slowaWzorca(p) }));
    });
    let naj = null;
    for (let i = 0; i < z.length; i++) {
      if (uzyte.has(i) || z[i].t !== 'slowo' || WYPELNIACZE.has(z[i].w)) continue;
      const t = dopasujNazwe(z, i, wz, uzyte);
      if (t && t.wynik >= 3.5 && (!naj || t.wynik > naj.wynik)) naj = t;
    }
    if (naj) {
      w.kategoria = naj.wz.kategoria; w.podkategoria = naj.wz.podkategoria; for (let q = 0; q < naj.n; q++) uzyj(naj.od + q); w.zrodla.kategoria = 'nazwa';
      // „wynagrodzenie, konfekcja” – podkategoria tej samej kategorii w dalszej części
      if (!w.podkategoria) {
        const pody = wz.filter(x => x.kategoria === w.kategoria && x.podkategoria);
        for (let i = 0; i < z.length && !w.podkategoria; i++) {
          if (uzyte.has(i) || z[i].t !== 'slowo') continue;
          const t = dopasujNazwe(z, i, pody, uzyte);
          if (t && t.wynik >= 3.5) { w.podkategoria = t.wz.podkategoria; for (let q = 0; q < t.n; q++) uzyj(t.od + q); }
        }
      }
    }
    else {
      const istnieje = n => kat.find(k => normalizuj(k.nazwa) === normalizuj(n));
      for (let i = 0; i < z.length && !w.kategoria; i++) {
        if (uzyte.has(i) || z[i].t !== 'slowo') continue;
        for (const [re, nazwy] of SYNONIMY[w.typ] || []) {
          if (!re.test(z[i].w)) continue;
          const k = nazwy.map(istnieje).find(Boolean);
          if (k) {
            w.kategoria = k.nazwa; w.zrodla.kategoria = 'słowo';
            const pod = (k.pod || []).find(p => podobienstwo(fonetycznie(z[i].w), fonetycznie(p)) > 0);
            if (pod) w.podkategoria = pod;
            // słowo zostaje też do kontrahenta / opisu (np. „Orlen”, „InPost”), chyba że to tylko nazwa rodzaju
            w.zrodla.slowoKat = z[i].o;
            if (/^(paliwo|paliwa|tankowanie|jedzenie|obiad|paczka|paczki|przesylka|wysylka|bilet|bilety|podatek|abonament|wynagrodzenie|pensja|wyplata|towar|czynsz|prad|druk|etykiety|opakowania|zakupy|kartony|karton|kartonow)$/.test(z[i].w)) uzyj(i);
            break;
          }
        }
      }
    }
  }

  // 10) reszta: pierwszy wolny fragment między przecinkami = kontrahent, pozostałe słowa → opis
  const wolne = i => !uzyte.has(i) && z[i].t !== 'sep';
  const wypelniacz = i => z[i].t === 'slowo' && (WYPELNIACZE.has(z[i].w) || /^(z|ze|na|do|karta|karte|karty|gotowka|gotowke)$/.test(z[i].w));
  const segmenty = new Map();
  z.forEach((x, i) => { if (wolne(i)) { if (!segmenty.has(x.seg)) segmenty.set(x.seg, []); segmenty.get(x.seg).push(i); } });
  // ciągłe kawałki w segmencie; wypełniacze („za”, „i”, „na”) obcięte z brzegów
  for (const [k, ix] of segmenty) {
    while (ix.length && wypelniacz(ix[0])) ix.shift();
    while (ix.length && wypelniacz(ix[ix.length - 1])) ix.pop();
    if (!ix.length) segmenty.delete(k);
  }
  const fragmenty = [...segmenty.values()].map(ix => ix.map(i => z[i].o).join(' ').trim()).filter(Boolean);
  if (!w.kontrahent && fragmenty.length) {
    // znany kontrahent z historii ma pierwszeństwo
    const znany = (ctx.kontrahenci || []).map(n => ({ nazwa: n, slowa: slowaWzorca(n) }));
    let traf = null;
    z.forEach((x, i) => { if (!traf && wolne(i) && x.t === 'slowo') { const t = dopasujNazwe(z, i, znany, uzyte); if (t && t.wynik >= 4) traf = t; } });
    if (traf) { w.kontrahent = traf.wz.nazwa; for (let q = 0; q < traf.n; q++) uzyj(traf.od + q); }
    else if (fragmenty[0].split(/\s+/).length <= 4) { w.kontrahent = wielka(fragmenty.shift()); }
  }
  const resztaOpisu = [...segmenty.values()].map(ix => ix.filter(i => !uzyte.has(i)).map(i => z[i].o).join(' ').trim()).filter(Boolean)
    .filter(f => normalizuj(f) !== normalizuj(w.kontrahent));
  w.opis = [opisJawny, ...resztaOpisu].filter(Boolean).join('; ');
  if (!w.opis && w.zrodla.slowoKat && normalizuj(w.zrodla.slowoKat) !== normalizuj(w.kontrahent)) w.opis = wielka(w.zrodla.slowoKat);

  // 11) kategoria z reguł i z historii kontrahenta
  if (!w.kategoria && w.typ !== 'przeksięgowanie') {
    const tekstN = normalizuj(`${w.kontrahent} ${w.opis}`);
    const r = (ctx.reguly || []).find(x => (!x.typ || x.typ === w.typ) && x.tekst && tekstN.includes(normalizuj(x.tekst)));
    if (r) { w.kategoria = r.kategoria; w.podkategoria = r.podkategoria || ''; w.zrodla.kategoria = 'reguła'; }
    else if (w.kontrahent && ctx.historia) {
      const h = ctx.historia(w.kontrahent, w.typ);
      if (h?.kategoria) { w.kategoria = h.kategoria; w.podkategoria = h.podkategoria || ''; w.zrodla.kategoria = 'historia'; }
    }
  }

  // 12) uzupełnienia i kontrola
  if (!w.waluta && w.konto) w.waluta = (ctx.konta || []).find(k => k.nazwa === w.konto)?.waluta || 'PLN';
  if (!w.waluta) w.waluta = 'PLN';
  if (!w.data) { w.data = dzis; w.zrodla.data = 'domyślnie'; }
  if (!(w.kwota > 0)) blokady.push('Brak kwoty – powiedz np. „120 złotych”.');
  if (!w.konto) blokady.push('Nie rozpoznałem konta – powiedz np. „mBank”, „Revolut”, „gotówka”.');
  if (w.typ === 'przeksięgowanie') {
    if (!w.konto_docelowe) blokady.push('Przelew między kontami: brak konta docelowego („z mBanku na Revolut”).');
    if (w.konto && w.konto === w.konto_docelowe) blokady.push('Konto źródłowe i docelowe są takie same.');
  } else if (!w.kategoria) blokady.push(w.typ === 'wpływ' ? 'Brak źródła przychodu – wybierz z listy.' : 'Brak kategorii – wybierz z listy.');
  if (w.data > dzis) uwagi.push('Data jest w przyszłości – sprawdź.');
  return { tekst, w, blokady, uwagi };
}

export function analizuj(tekst, ctx) {
  return podzielNaTransakcje(tekst).map(t => analizujJedna(t, ctx));
}
