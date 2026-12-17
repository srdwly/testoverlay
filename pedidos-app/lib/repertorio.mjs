// Repertorio de cola-overlay.html (DISCO, CUMBIA, …): se lee del repo y se usa para reconocer pedidos
// aunque vengan mal escritos. Misma lógica de búsqueda que cola-overlay.
import fs from 'node:fs';

export const norm = t => String(t).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
export const STOP = new Set('de la el los las y a en un una mi tu te me se que por favor porfa porfis plis pls please pon ponme ponga toca tocame toque cancion tema del al o con para lo le su quiero'.split(' '));
export const words = t => norm(t).split(' ').filter(Boolean);
const CHAT_STOP = new Set('hola holi buenas buenos noches tardes dias saludos saludo desde para mi bro hermano hermana amigo amiga profe rodri rodrigo master crack genio grande gracias bendiciones besos abrazo abrazos jaja jajaja xd siii si no ya muy bien buena bueno lindo linda hermoso hermosa otra vez mas ese esa esta este temazo tema cancion canciones porfavor xfa xfavor plis pliss please quiero queremos toca tocame tocate pon ponme ponla dale escuchar oir pasa pasame canta cantame'.split(' '));
const COMMON = new Set('amor amiga amigo princesa cerveza cervezas jamas sola solo ven basta celosa regresa tormenta promesa lagrimas soledad suenos traicionera siempre volvere sufrire lloraras cuentame juana maribel isabel roxana julieta leny'.split(' '));

function lev(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 9;
  const d = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = d[0]; d[0] = i;
    for (let j = 1; j <= b.length; j++) { const t = d[j]; d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = t; }
  }
  return d[b.length];
}
function wordScore(q, w) {
  if (q === w) return 1;
  if (/^\d+$/.test(q) || /^\d+$/.test(w)) return 0;
  if (q.length >= 3 && w.startsWith(q)) return 0.8;
  if (q.length >= 4 && w.length >= 4 && lev(q, w) <= (w.length >= 9 ? 2 : 1)) return 0.7;
  return 0;
}

// Saca los bloques { key: 'disco', label: 'DISCO', color: '#…', … songs: `…` } del HTML
export function leerEstilos(html) {
  const ini = html.indexOf('const STYLES'), fin = html.indexOf('];', ini);
  const zona = ini >= 0 ? html.slice(ini, fin) : html;
  const re = /\{\s*key:\s*'([^']+)',\s*label:\s*'([^']*)',\s*color:\s*'([^']*)'[^`]*?songs:\s*`([\s\S]*?)`/g;
  const estilos = []; let m;
  while ((m = re.exec(zona))) {
    const linea = zona.lastIndexOf('\n', m.index);
    if (/^\s*\/\//.test(zona.slice(linea + 1, m.index))) continue;     // bloque comentado
    const st = { key: m[1].toLowerCase(), label: m[2], color: m[3], list: [], bands: [] };
    let band = '';
    m[4].split('\n').map(x => x.trim()).filter(Boolean).forEach(l => {
      if (/^[-–•]/.test(l)) { st.list.push(l.replace(/^[-–•]\s*/, '')); st.bands.push(band); }
      else if (!/:$/.test(l)) band = l;
    });
    estilos.push(st);
  }
  return estilos;
}

export class Repertorio {
  constructor(estilos = []) { this.cargar(estilos); }

  cargar(estilos) {
    this.estilos = estilos; this.songs = []; this.bandWords = new Set(); this.fill = null;
    estilos.forEach(st => st.list.forEach((title, i) => {
      const all = words(title.replace(/\(.*?\)/g, ' ')), tw = all.filter(w => !STOP.has(w));
      const xw = words((title.match(/\((.*?)\)/g) || []).join(' ')).filter(w => !STOP.has(w));
      this.songs.push({ style: st.key, num: i + 1, title, band: st.bands[i] || '', tn: all.join(' '), xw, tw: tw.length ? tw : all, bw: words(st.bands[i] || '').filter(w => !STOP.has(w)) });
      words(st.bands[i] || '').forEach(w => { if (!STOP.has(w) && w.length >= 3) this.bandWords.add(w); });
    }));
  }
  get total() { return this.songs.length; }
  estilo(k) { return this.estilos.find(s => s.key === k); }
  ref(sg) { const st = this.estilo(sg.style); return { style: sg.style, label: st?.label || sg.style, color: st?.color || '#fff', num: sg.num, title: sg.title, band: sg.band }; }

  // "disco 12", "cumbia #5"
  porNumero(texto) {
    if (!this.estilos.length) return null;
    const re = new RegExp('(?:^|[^a-záéíóúñ])(' + this.estilos.map(s => s.key).join('|') + ')\\s*#?\\s*(\\d{1,3})(?!\\d)', 'i');
    const m = re.exec(' ' + texto);
    if (!m) return null;
    const st = this.estilo(m[1].toLowerCase()), num = +m[2];
    if (!st || num < 1 || num > st.list.length) return null;
    if (words((' ' + texto).slice(m.index + m[0].length)).some(w => !STOP.has(w))) return null;
    return this.ref(this.songs.find(s => s.style === st.key && s.num === num));
  }

  // Devuelve { ref } si el texto nombra con bastante seguridad una canción del repertorio; si no, null.
  // estricto=false (para lo que la IA ya marcó como pedido): acepta títulos cortos/comunes.
  buscar(texto, estricto = true) {
    if (!this.songs.length || !texto) return null;
    const n = this.porNumero(texto); if (n) return { ref: n };
    let W = words(texto);
    let soloEstilo = null;
    if (W.length >= 2 && this.estilo(W[0])) { soloEstilo = W[0]; W = W.slice(1); estricto = false; }
    if (!this.fill) { const enTitulos = new Set(this.songs.flatMap(sg => sg.tw.concat(sg.bw))); this.fill = new Set([...CHAT_STOP].filter(w => !enTitulos.has(w))); }
    const Q = W.filter(w => !STOP.has(w) && !this.fill.has(w));
    if (!Q.length) return null;
    const core = Q.join(' '), qj = ' ' + W.join(' ') + ' ', found = [];
    for (const sg of this.songs) {
      const used = new Set();
      let tHit = 0, bHit = 0, allTitle = true;
      const pick = w => { let m = 0, mi = -1;
        Q.forEach((q, i) => { const sc = wordScore(q, w); if (sc > m || (sc === m && sc > 0 && used.has(mi) && !used.has(i))) { m = sc; mi = i; } });
        if (mi >= 0) used.add(mi); return m; };
      for (const w of sg.tw) { const m = pick(w); tHit += m; if (!m) allTitle = false; }
      for (const w of sg.bw) bHit += pick(w);
      for (const w of sg.xw) pick(w);
      if (Q.some((q, i) => !used.has(i) && this.bandWords.has(q))) continue;   // nombró otra banda
      const cov = tHit / sg.tw.length, bcov = sg.bw.length ? bHit / sg.bw.length : 0;
      const named = bcov >= 0.5;
      if (!((allTitle && cov >= 0.85) || (cov >= 0.5 && named))) continue;
      const exact = core === sg.tw.join(' ');
      const weak = sg.tw.length === 1 || sg.tw.every(w => COMMON.has(w) || CHAT_STOP.has(w) || w.length <= 3);
      // Directo del chat (estricto): un título de una palabra o de palabras comunes ("Gracias", "Por tu amor")
      // no cuenta solo, aunque sea exacto: así "gracias" no se vuelve pedido. Pasa a la IA, que decide si es pedido.
      if (estricto && weak && !named && !soloEstilo) continue;
      const extra = Q.length - used.size;
      // Título corto/común + palabras de más sin nombrar a la banda ("alcoholika sueños", "soda stereo soledad"):
      // seguramente es OTRA canción con el mismo nombre → no se asocia al repertorio, se busca en YouTube.
      if (weak && !named && extra > 0) continue;
      if (!estricto && extra > Math.max(2, Math.ceil(Q.length / 2))) continue;
      let score = cov * 2 + bcov * 1.2 - extra * 0.03 + (soloEstilo && sg.style === soloEstilo ? 0.3 : 0);
      if (qj.includes(' ' + sg.tn + ' ')) score += 0.4 + 0.2 * sg.tn.split(' ').length;
      if (exact) score += 0.5;
      found.push({ sg, score });
    }
    if (!found.length) return null;
    found.sort((a, b) => b.score - a.score);
    const top = found.filter(f => f.score >= found[0].score - 0.15);
    if (top.length === 1) return { ref: this.ref(top[0].sg) };
    if (top.every(f => f.sg.tn === top[0].sg.tn)) {                     // mismo título, varias bandas
      const r = this.ref(top[0].sg);
      r.band = [...new Set(top.map(f => f.sg.band))].join(' / ');
      return { ref: r, ambiguo: true };
    }
    return null;                                                         // no está segura
  }
}

// Carga desde internet (GitHub Pages) o, si no hay, desde la copia local / el archivo del repo
export async function cargarRepertorio(cfg, cache, local) {
  let html = '';
  if (cfg.colaOverlay) {
    try {
      const r = await fetch(cfg.colaOverlay + (cfg.colaOverlay.includes('?') ? '&' : '?') + 't=' + Date.now(), { signal: AbortSignal.timeout(10000) });
      if (r.ok) { html = await r.text(); try { fs.writeFileSync(cache, html); } catch (e) {} }
    } catch (e) {}
  }
  for (const f of [cache, local]) if (!html) try { html = fs.readFileSync(f, 'utf8'); } catch (e) {}
  return leerEstilos(html);
}
