// Podgląd załącznika transakcji w oknie (zdjęcie, PDF z Dysku Google) – bez wychodzenia z aplikacji.
// Użycie: htmlZalacznikow(t.zalacznik) w liście; kliknięcie [data-zal] obsługuje app.js (podgladZalacznika).

import * as db from './db.js';
import { $, esc, toast, okno } from './util.js';
import { zalaczniki } from './dane.js';

/** Przyciski „📎 nazwa” do podglądu załączników (pusty tekst, gdy brak). */
export function htmlZalacznikow(tekst) {
  return zalaczniki(tekst).map(z => `<button type="button" class="zal-podglad" data-zal="${esc(z.linia)}" title="Podgląd: ${esc(z.nazwa)}">📎 ${esc(z.nazwa.length > 28 ? z.nazwa.slice(0, 26) + '…' : z.nazwa)}</button>`).join('');
}

const OBRAZ = /\.(jpe?g|png|webp|gif|heic)$/i;

export async function podgladZalacznika(linia) {
  const z = zalaczniki(linia)[0];
  if (!z) return;
  let src = z.url, mime = '', lokalny = '';
  if (!src && z.plik_id) {
    const p = (await db.pliki()).find(x => x.plik_id === z.plik_id);
    if (p?.blob) { lokalny = URL.createObjectURL(p.blob); src = lokalny; mime = p.mime || p.blob.type || ''; }
  }
  if (!src) { toast('Ten plik jeszcze się nie wysłał i nie ma go na tym urządzeniu.', 'blad', 5000); return; }
  const drive = /drive\.google\.com\/(?:file\/d\/|open\?id=)([\w-]+)/.exec(src);
  const folder = /drive\.google\.com\/drive\/(?:u\/\d+\/)?folders\/([\w-]+)/.exec(src);
  const obraz = mime.startsWith('image/') || (!drive && OBRAZ.test(src)) || (OBRAZ.test(z.nazwa) && lokalny);
  const tresc = obraz
    ? `<img class="podglad-obraz" src="${esc(src)}" alt="${esc(z.nazwa)}">`
    : `<iframe class="podglad-ramka" src="${esc(drive ? `https://drive.google.com/file/d/${drive[1]}/preview` : folder ? `https://drive.google.com/embeddedfolderview?id=${folder[1]}#grid` : src)}" title="${esc(z.nazwa)}" allow="fullscreen"></iframe>`;
  const o = okno(z.nazwa, `<div class="podglad-pliku">${tresc}</div>
    <p><a href="${esc(src)}" target="_blank" rel="noopener">Otwórz w nowej karcie</a></p>`, [{ etykieta: 'Zamknij', wartosc: false }]);
  $('#okno').classList.add('okno-szerokie');
  await o;
  $('#okno').classList.remove('okno-szerokie');
  if (lokalny) URL.revokeObjectURL(lokalny);
}
