// Pedidos de canciones para el live: TikFinity → detector (IA o reglas) → YouTube → suena en la pestaña del panel en Chrome.
// Panel de control: http://localhost:8787   Overlay para OBS: http://localhost:8787/overlay.html
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { exec, execFile } from 'node:child_process';
import { WebSocket, WebSocketServer } from 'ws';
import { SalidaWeb } from './lib/salida-web.mjs';
import { Reproductor } from './lib/reproductor.mjs';
import { buscar } from './lib/youtube.mjs';
import { Detector } from './lib/detector.mjs';
import { Cola } from './lib/cola.mjs';
import { Repertorio, cargarRepertorio, norm as normTexto } from './lib/repertorio.mjs';
import { Afinacion } from './lib/afinacion.mjs';
import { Locales } from './lib/locales.mjs';
import { Ritmo } from './lib/ritmo.mjs';
import { Cuerpos } from './lib/cuerpos.mjs';
import { Eventos } from './lib/eventos.mjs';

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const ARCH_CFG = process.env.PEDIDOS_CONFIG || path.join(AQUI, 'config.json');
const ARCH_ESTADO = path.join(AQUI, 'estado-cola.json');

// ---------- configuración ----------
const base = JSON.parse(fs.readFileSync(path.join(AQUI, 'config.ejemplo.json'), 'utf8'));
if (!fs.existsSync(ARCH_CFG)) {
  fs.copyFileSync(path.join(AQUI, 'config.ejemplo.json'), ARCH_CFG);
  console.log('Creé config.json. Pon ahí tu clave de Anthropic (o deja "detector": "reglas") y vuelve a abrir la app.');
}
const cfg = { ...base, ...JSON.parse(fs.readFileSync(ARCH_CFG, 'utf8')) };
cfg.frecuencia = cfg.frecuencia || cfg.reastream?.frecuencia || 48000;
const DUENOS = (cfg.duenos || []).map(s => s.toLowerCase().replace(/^@/, ''));
const SOMBRERO = (cfg.sombrero || []).map(s => s.toLowerCase());

// ---------- piezas ----------
let difT = null, wss = null;   // (se usan antes de crear el servidor)
const avisos = [];
function aviso(t) { const a = { t: Date.now(), texto: t }; avisos.push(a); if (avisos.length > 40) avisos.shift(); console.log('•', t); difundir(); }

// ¿ffmpeg trae rubberband? (mejor calidad para cambiar el tono)
execFile(cfg.ffmpeg, ['-hide_banner', '-filters'], { windowsHide: true }, (e, out) => { cfg.rubberband = cfg.filtroTono !== 'simple' && /\brubberband\b/.test(String(out || '')); });

// Tono guardado por canción (en centavos): se recuerda para la próxima vez que la pidan
const ARCH_TONO = path.join(AQUI, 'ajustes-tono.json');
let tonos = {}; try { tonos = JSON.parse(fs.readFileSync(ARCH_TONO, 'utf8')); } catch (e) {}
const claveTono = it => it.repertorio ? `rep:${it.repertorio.style}:${it.repertorio.band}:${it.repertorio.title}`.toLowerCase() : it.video ? `yt:${it.video.id}` : '';
const tonoDe = it => tonos[claveTono(it)] || tonos[it.video ? `yt:${it.video.id}` : ''] || 0;
function guardarTono(it, cents) {
  for (const k of new Set([claveTono(it), it.video ? `yt:${it.video.id}` : ''])) if (k) { if (cents) tonos[k] = cents; else delete tonos[k]; }
  try { fs.writeFileSync(ARCH_TONO, JSON.stringify(tonos, null, 1)); } catch (e) {}
}

const emisor = new SalidaWeb();   // el audio va por el WebSocket a la pestaña del panel (Chrome lo reproduce)
const rep = new Reproductor(cfg, emisor);
const cola = new Cola(cfg, q => buscar(cfg, q));
cola.locales = new Locales(cfg, t => aviso(t));
cola.locales.alCambiar = () => cola.revisarLocales();
try { cola.cargar(JSON.parse(fs.readFileSync(ARCH_ESTADO, 'utf8'))); } catch (e) {}
const chat = [];   // últimos mensajes para el panel
// Eventos importantes (subidas de nivel de donador y club de fans), con clip del Búfer de repetición de OBS
const eventos = new Eventos(cfg, path.join(AQUI, 'eventos.json'), t => aviso(t), () => difundir());

// Regalos del live: UN solo archivo (registros/regalos-live.jsonl) que se escribe directo al disco (nada queda
// en memoria) y se reemplaza cuando empieza otro live (más de 60 min sin regalos). Un combo = una línea al terminar
// (más una al empezar, para ver si TikFinity nunca marca el final).
const ARCH_REGALOS = path.join(AQUI, 'registros', 'regalos-live.jsonl');
const combosAbiertos = new Set();
function registrarRegalo(d, uid, nombre, regalo) {
  if (!cfg.registro) return;
  const clave = uid + '|' + (d.giftId || regalo);
  const enCombo = d.repeatEnd === false && (d.giftType == null || d.giftType === 1);
  if (enCombo) { if (combosAbiertos.has(clave)) return; combosAbiertos.add(clave); if (combosAbiertos.size > 500) combosAbiertos.clear(); }
  else combosAbiertos.delete(clave);
  try {
    fs.mkdirSync(path.dirname(ARCH_REGALOS), { recursive: true });
    let viejo = true; try { viejo = Date.now() - fs.statSync(ARCH_REGALOS).mtimeMs > (cfg.minutosNuevoLive || 60) * 60000; } catch (e) {}
    const linea = JSON.stringify({ t: new Date().toISOString(), usuario: uid, nombre, regalo, giftId: d.giftId, monedas: d.diamondCount, combo: d.repeatCount || 1, giftType: d.giftType, fin: !enCombo }) + '\n';
    if (viejo) fs.writeFileSync(ARCH_REGALOS, linea); else fs.appendFileSync(ARCH_REGALOS, linea);
  } catch (e) {}
}

function registrar(obj) {
  if (!cfg.registro) return;
  try {
    const dir = path.join(AQUI, 'registros'); fs.mkdirSync(dir, { recursive: true });
    const d = new Date(), p = n => String(n).padStart(2, '0');
    fs.appendFileSync(path.join(dir, `pedidos-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}.jsonl`), JSON.stringify({ t: d.toISOString(), ...obj }) + '\n');
  } catch (e) {}
}

// Repertorio de cola-overlay (DISCO → solo a la lista; CUMBIA → YouTube; ver "repertorioModo")
const repertorio = new Repertorio();
async function recargarRepertorio() {
  const est = await cargarRepertorio(cfg, path.join(AQUI, 'repertorio-cache.html'), path.join(AQUI, '..', 'cola-overlay.html'));
  if (est.length) { repertorio.cargar(est); console.log(`Repertorio: ${est.map(s => `${s.label} ${s.list.length} (${(cfg.repertorioModo || {})[s.key] || 'lista'})`).join(', ')}`); }
  else aviso('No pude leer el repertorio de cola-overlay; todo se busca en YouTube');
}
recargarRepertorio();
setInterval(recargarRepertorio, 30 * 60000);

// Correcciones que hiciste (✎ o "es pedido"): la próxima vez que pidan lo mismo se busca directo lo corregido
const ARCH_CORR = path.join(AQUI, 'correcciones.json');
let correcciones = {}; try { correcciones = JSON.parse(fs.readFileSync(ARCH_CORR, 'utf8')); } catch (e) {}
function recordar(claves, nueva) {
  let cambio = false;
  for (const c of claves) { const k = normTexto(c || ''); if (k && k !== normTexto(nueva)) { correcciones[k] = nueva; cambio = true; } }
  if (cambio) try { fs.writeFileSync(ARCH_CORR, JSON.stringify(correcciones, null, 1)); } catch (e) {}
}
const corregido = t => correcciones[normTexto(t || '')] || null;

function pedido(m, busqueda, fuente, ref = null) {
  if (fuente !== 'manual' && fuente !== 'corrección') {
    const c = corregido(m.texto) || corregido(busqueda);
    if (c) { busqueda = c; fuente = 'corrección'; ref = null; }
  }
  // si se parece lo suficiente a una canción del repertorio, es esa
  if (!ref && fuente !== 'corrección') { const r = repertorio.buscar(m.texto, false) || repertorio.buscar(busqueda, false); if (r) ref = r.ref; }
  const nombreCancion = ref ? `${ref.title} (${ref.label} · ${ref.band})` : busqueda;
  m.pedido = nombreCancion;
  registrar({ tipo: 'pedido', usuario: m.uid, nombre: m.nombre, mensaje: m.texto, busqueda, fuente, repertorio: ref ? `${ref.style} ${ref.num}` : '' });
  const it = cola.agregar(m, busqueda, fuente, ref);
  if (it && !(it.tambien || []).includes(m.nombre)) aviso(`🎵 ${m.nombre} pidió: ${nombreCancion}${fuente === 'ia?' ? ' (no muy segura)' : ''}`);
}
const detector = new Detector(cfg, pedido, aviso, d => registrar({ tipo: 'error-ia', ...d }));   // el motivo queda en registros/
if (cfg.detector === 'ia' && !cfg.claveAnthropic) aviso('Sin clave de Anthropic en config.json: detecto pedidos con reglas (pon…, toca…, !cancion …)');

cola.on('aviso', aviso);
cola.on('registro', registrar);
cola.on('correccion', c => recordar([c.original, c.busqueda], c.nueva));
let guardarT = null;
cola.on('cambio', () => {
  difundir();
  clearTimeout(guardarT);
  guardarT = setTimeout(() => { try { fs.writeFileSync(ARCH_ESTADO, JSON.stringify(cola.guardable())); } catch (e) {} }, 500);
});

let esperaHasta = 0;
// Por defecto es MANUAL: cada canción empieza solo cuando aprietas ▶ (así eliges si usas el audio de la app
// o tu propio backing; si la tocaste con el tuyo, ⏭ Saltar la saca de la cola).
// Con "Reproducción automática" activada, después de ▶ pasa sola a la siguiente hasta que se acabe la cola
// o llegue una que tocas tú. Siempre arranca en manual al abrir la app ("autoAlIniciar": true lo cambia).
cfg.reproduccionAuto = cfg.autoAlIniciar === true;
let enMarcha = false;
function tocar(it) {
  if (it.estado !== 'lista' || !cola.items.includes(it)) return false;
  if (rep.sonando) { rep.detener(false); cola.terminoActual(); }
  else if (cola.actual) cola.terminoActual();       // terminaba una que tocabas tú
  if (!cola.sacar(it)) return false;
  rep.pausado = false;
  it.cents = tonoDe(it); rep.tocar(it);
  if (it.cents) aviso(`🎚 Tono guardado: ${it.cents > 0 ? '+' : ''}${it.cents} centavos`);
  return true;
}
// "la pones tú": pasa a Sonando sin audio de la app; ⏭ Terminé la cierra
function tocarYo(it) {
  if (rep.sonando) { rep.detener(false); cola.terminoActual(); }
  else if (cola.actual) cola.terminoActual();
  if (!cola.tocarYo(it)) return false;
  aviso(`🎸 Sonando (la tocas tú): ${it.repertorio ? it.repertorio.title : it.busqueda}`);
  return true;
}
function tocarPrimera() {
  const it = cola.primera() || rellenar();
  if (!it) { aviso('La cola está vacía'); return false; }
  if (it.estado === 'manual') return tocarYo(it);
  if (it.estado !== 'lista') { aviso(`Todavía estoy buscando "${it.busqueda}" en YouTube…`); return false; }
  return tocar(it);
}
// Cola vacía: una al azar de las más pedidas ("relleno": false en config.json lo apaga). No suma a su conteo.
function rellenar() {
  if (cfg.relleno === false) return null;
  const it = cola.relleno();
  if (it) aviso(`🎲 No hay pedidos: pongo una de las más pedidas (${it.video.titulo})`);
  return it;
}
function saltarPrimera() {
  const it = cola.primera(); if (!it) return;
  aviso(`⏭ Saltada (la tocaste tú): ${it.repertorio ? it.repertorio.title : it.video?.titulo || it.busqueda}`);
  cola.tocada(it.id);
}
rep.on('empieza', it => aviso(`▶ Sonando: ${it.video.titulo} (pidió ${it.nombre})`));
rep.on('termina', () => { cola.terminoActual(); if (!cfg.reproduccionAuto) enMarcha = false; esperaHasta = Date.now() + (cfg.pausaEntreCanciones || 0) * 1000; });
// Avisa si yt-dlp está viejo (YouTube cambia seguido y las versiones viejas dejan de funcionar)
execFile(cfg.ytdlp, ['--version'], { windowsHide: true }, (e, out) => {
  const v = String(out || '').trim();
  if (e || !v) return aviso('No encuentro yt-dlp. Instálalo con: winget install yt-dlp.yt-dlp');
  const m = v.match(/^(\d{4})\.(\d{2})\.(\d{2})/);
  const dias = m ? (Date.now() - new Date(+m[1], +m[2] - 1, +m[3])) / 864e5 : 0;
  console.log(`yt-dlp ${v}`);
  if (dias > 21) aviso(`yt-dlp ${v} está desactualizado (${Math.round(dias)} días). Ejecuta actualizar-yt-dlp.bat`);
});
execFile('deno', ['--version'], { windowsHide: true }, e => { if (e) aviso('No encuentro Deno (yt-dlp lo necesita para YouTube). Instálalo con: winget install DenoLand.Deno'); });

rep.on('error', (it, msg) => {
  if (/reload|sign in to confirm|challenge|nsig|signature|403/i.test(msg)) aviso('👉 YouTube cambió algo: ejecuta actualizar-yt-dlp.bat y vuelve a abrir la app'); aviso(`✖ No pude reproducir "${it.video?.titulo || it.busqueda}": ${msg}`); registrar({ tipo: 'error', busqueda: it.busqueda, msg }); });
rep.on('estado', () => difundir());

// Afinación: cada pedido de YouTube se mide mientras espera (uno por vez); el resultado se guarda por video
const afin = new Afinacion(cfg, AQUI, aviso);
afin.onCambio = () => difundir();
setInterval(() => afin.revisar([cola.actual, ...cola.items]), 2000);

// Ritmo para el overlay de brasas (brasas.html): golpes y energía de cada pedido, analizados mientras espera
const ritmo = new Ritmo(cfg, AQUI, aviso);
const cuerpos = new Cuerpos(cfg, detector, path.join(AQUI, 'cuerpos.json'), aviso);   // muñeco de mujer o de hombre en la pista de baile
ritmo.onCambio = () => difundir();
ritmo.enMemoria = id => rep.enMemoria(id);      // reusa la canción precargada en vez de bajarla otra vez
// estado del ritmo de cada versión de la cola (para el panel: 🔥 listo / ⏳ analizando)
function ritmosCola() {
  const r = {};
  for (const it of [cola.actual, ...cola.items].filter(Boolean)) for (const v of [it.video, ...cola.alternativas(it)]) if (v && v.id) r[v.id] = ritmo.estadoDe(v.id);
  return r;
}
setInterval(() => {
  const todos = [cola.actual, ...cola.items].filter(Boolean);
  ritmo.revisar([...todos.map(it => it.video), ...todos.flatMap(it => cola.alternativas(it))]);
}, 2000);
// afinación y ritmo se turnan: nunca analizan dos canciones a la vez
afin.esperar = () => ritmo.ocupado;
ritmo.esperar = () => afin.ocupado;

// Precarga: la primera de la cola se baja a memoria mientras suena la actual (o mientras esperas para darle ▶)
setInterval(() => { if (cfg.precargar !== false) { const p = cola.primera(); rep.precargar(p && p.estado === 'lista' ? p : null); } }, 1000);

setInterval(() => {
  if (cfg.reproduccionAuto && enMarcha && !rep.sonando && !cola.actual && !rep.pausado && Date.now() >= esperaHasta) {
    const it = cola.primera() || rellenar();
    if (!it) { enMarcha = false; difundir(); }                     // se acabó la cola (y no hay más pedidas todavía)
    else if (it.estado === 'manual') tocarYo(it);                  // te toca a ti: queda en Sonando hasta que aprietes ⏭ Terminé
    else if (it.estado === 'lista') tocar(it);                     // (si está buscando, espera)
  }
}, 400);

// ---------- acciones (panel y comandos del chat) ----------
function accion(a) {
  switch (a.a) {
    case 'saltar': if (rep.sonando) rep.saltar(); else if (cola.actual) { cola.terminoActual(); esperaHasta = Date.now() + (cfg.pausaEntreCanciones || 0) * 1000; } else saltarPrimera(); break;     // sin nada sonando: la primera la tocaste tú
    case 'pausa': if (rep.sonando) rep.pausar(true); else enMarcha = false; break;
    case 'sigue': if (cola.actual && !rep.sonando) break; if (rep.sonando) { if (rep.pausado) rep.pausar(false); } else { esperaHasta = 0; enMarcha = tocarPrimera() && cfg.reproduccionAuto; } break;
    case 'tonoDe': {   // guarda el tono de una canción de la cola (p. ej. "→ 440") antes de que suene
      const it = cola.items.find(x => x.id === +a.id); if (!it) break;
      guardarTono(it, Math.max(-1200, Math.min(1200, Math.round(+a.v || 0)))); difundir(); break;
    }
    case 'saltarSeg': if (rep.sonando) rep.mover(Math.max(-60, Math.min(60, +a.s || 0))); break;
    case 'tocarYa': { const it = cola.items.find(x => x.id === +a.id); if (it && (it.estado === 'manual' ? tocarYo(it) : tocar(it))) enMarcha = !!cfg.reproduccionAuto; break; }
    case 'version': cola.version(+a.id, String(a.v || '')); break;
    case 'yo': { const it = cola.items.find(x => x.id === +a.id); if (it && tocarYo(it)) enMarcha = !!cfg.reproduccionAuto; break; }
    case 'buscarYT': cola.buscarEnYT(+a.id); break;
    case 'vol': rep.vol = Math.max(0, Math.min(1.5, +a.v || 0)); break;
    case 'quitar': cola.quitar(+a.id); break;
    case 'quitarPos': cola.quitarPos(+a.n); break;
    case 'subir': cola.subir(+a.id); break;
    case 'mover': cola.mover(+a.id, +a.pos); break;
    case 'editar': cola.editar(+a.id, String(a.q || '')); break;
    case 'agregar': if (a.q && String(a.q).trim()) pedido({ uid: 'panel-' + Date.now(), nombre: a.nombre || 'Rodrigo', texto: String(a.q) }, String(a.q).trim().slice(0, 120), 'manual'); break;   // "disco 12" también sirve
    case 'agregarDeChat': { const m = chat.find(x => x.k === a.k); if (m) { registrar({ tipo: 'faltó', usuario: m.uid, mensaje: m.texto, busqueda: a.q || m.texto }); m.pedido = a.q || m.texto; if (a.q) recordar([m.texto], String(a.q).slice(0, 120)); cola.agregar(m, String(a.q || m.texto).slice(0, 120), 'manual'); } break; }
    case 'falso': { const it = cola.items.find(x => x.id === +a.id); if (it) registrar({ tipo: 'falso', usuario: it.uid, mensaje: it.original, busqueda: it.busqueda, fuente: it.fuente }); cola.quitar(+a.id); break; }
    case 'auto': cfg.reproduccionAuto = !!a.v; enMarcha = cfg.reproduccionAuto && rep.sonando; break;
    case 'sonando': cfg.mostrarSonando = !!a.v; break;
    case 'tono': { const it = cola.actual; if (!it || it.manual) break; const c = Math.max(-1200, Math.min(1200, Math.round(+a.v || 0))); guardarTono(it, c); rep.cambiarTono(c); break; }
    case 'detector': cfg.detector = a.v === 'ia' ? 'ia' : 'reglas'; break;
    case 'vaciar': cola.vaciar(); break;
    case 'tocada': cola.tocada(+a.id); break;
    case 'buscarLocales': cola.locales.escanear(true); break;   // botón "Buscar ahora" (pistas propias)
    case 'rellenoTop': cola.rellenoTop = Math.max(5, Math.min(500, Math.round(+a.v || 40))); cola.cambio(); break;
    case 'eventoQuitar': eventos.quitar(String(a.id || '')); break;
    case 'probarClip': eventos.probarClip(); break;
    case 'obsClave': {   // contraseña del WebSocket de OBS escrita en el panel: se guarda en config.json
      cfg.obsClave = String(a.v || '');
      try { const c = JSON.parse(fs.readFileSync(ARCH_CFG, 'utf8')); c.obsClave = cfg.obsClave; fs.writeFileSync(ARCH_CFG, JSON.stringify(c, null, 2)); } catch (e) {}
      eventos.conectarObs(); break;
    }
  }
  difundir();
}

function comando(texto) {
  const t = texto.trim().toLowerCase();
  let m;
  if (/^!(saltar|siguiente|skip|next)\b/.test(t)) accion({ a: 'saltar' });
  else if (/^!(pausa|pausar|stop)\b/.test(t)) accion({ a: 'pausa' });
  else if (/^!(sigue|seguir|play|continuar)\b/.test(t)) accion({ a: 'sigue' });
  else if ((m = t.match(/^!vol(?:umen)?\s+(\d{1,3})/))) accion({ a: 'vol', v: +m[1] / 100 });
  else if ((m = t.match(/^!quitar\s+(\d{1,2})/))) accion({ a: 'quitarPos', n: +m[1] });
  else if (/^!borrarcola\b/.test(t)) accion({ a: 'vaciar' });
  else if ((m = t.match(/^!musica\s+(on|off|si|sí|no)\b/))) accion({ a: 'auto', v: !/off|no/.test(m[1]) });
  else return false;
  return true;
}

// ---------- TikFinity ----------
let tf = null, tfConectado = false, tfUltimo = 0, tfTimer = null;
const vistos = new Set();
let chatK = 1;
function conectarTikFinity() {
  clearTimeout(tfTimer);
  if (tf) { const o = tf; tf = null; o.removeAllListeners(); try { o.terminate(); } catch (e) {} }
  const ws = tf = new WebSocket(cfg.tikfinity);
  ws.on('open', () => { tfConectado = true; tfUltimo = Date.now(); aviso('Conectado a TikFinity'); });
  ws.on('message', raw => {
    if (tf !== ws) return;
    tfUltimo = Date.now();
    const s = raw.toString();
    if (s.includes('"event":"like"')) return;
    let msg; try { msg = JSON.parse(s); } catch (e) { return; }
    const d = msg.data || {};
    if (d.msgId) { const k = msg.event + '|' + d.msgId + '|' + (d.repeatEnd ?? ''); if (vistos.has(k)) return; vistos.add(k); if (vistos.size > 5000) vistos.clear(); }
    const uid = (d.uniqueId || '').toLowerCase();
    const nombre = d.nickname || d.uniqueId || 'anónimo';
    try { eventos.recibir(msg.event, d); } catch (e) { console.error('eventos:', e.message); }
    if (msg.event === 'chat') {
      const texto = String(d.comment || '').trim();
      if (!texto) return;
      const esMod = DUENOS.includes(uid) || d.isModerator === true || d.userIdentity?.isModeratorOfAnchor === true;
      if (texto.startsWith('!') && esMod && comando(texto)) return;
      const m = { k: chatK++, uid, nombre, texto, t: Date.now() };
      chat.push(m); if (chat.length > 60) chat.shift();
      if (cfg.detectar !== false) {
        const r = repertorio.buscar(texto);                 // canción del repertorio: al toque, sin preguntar a la IA
        const c = corregido(texto);                         // ya lo corregiste antes: se busca lo corregido
        if (c) pedido(m, c, 'corrección');
        else if (r) pedido(m, `${r.ref.band} - ${r.ref.title}`, 'repertorio', r.ref);
        else detector.mensaje(m);
      }
      difundir();
    } else if (msg.event === 'gift') {
      const nombreRegalo = String(d.originalName || d.giftName || d.name || '').toLowerCase();
      registrarRegalo(d, uid, nombre, nombreRegalo);
      if (!SOMBRERO.includes(nombreRegalo)) {
        // parecido pero con otro nombre (para corregir la lista "sombrero" de config.json)
        if (/hat|mustache|sombrero|bigote/.test(nombreRegalo)) registrar({ tipo: 'regalo-parecido', usuario: uid, regalo: nombreRegalo, giftId: d.giftId });
        return;
      }
      // esperar el fin del combo; un regalo que no hace combo (giftType distinto de 1) cuenta al toque aunque no traiga repeatEnd
      if (d.repeatEnd === false && (d.giftType == null || d.giftType === 1)) return;
      registrar({ tipo: 'sombrero', usuario: uid, nombre, regalo: nombreRegalo, combo: d.repeatCount || 1 });
      cola.sombrero(uid, nombre, d.repeatCount || 1);    // un combo de 3 Sombreros = 3 temas con prioridad
    }
  });
  ws.on('close', () => { if (tf !== ws) return; if (tfConectado) aviso('Se perdió la conexión con TikFinity, reintento…'); tfConectado = false; difundir(); tfTimer = setTimeout(conectarTikFinity, 5000); });
  ws.on('error', () => {});
}
setInterval(() => { if (tf && tfConectado && Date.now() - tfUltimo > 90000) conectarTikFinity(); }, 5000);
conectarTikFinity();

// ---------- panel + overlay ----------
const TIPOS = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p.startsWith('/ritmo/')) {                       // datos de golpes/energía de un video (los pide brasas.html)
    const r = ritmo.de(p.slice(7));
    res.writeHead(r ? 200 : 404, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    return res.end(r ? JSON.stringify(r) : '{}');
  }
  if (p === '/eventos.csv') {                          // lista de subidas de nivel para Excel
    res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="eventos-${new Date().toISOString().slice(0, 10)}.csv"` });
    return res.end(eventos.csv());
  }
  if (p.startsWith('/evento/')) {                      // un evento con su chat (lo pide eventos-visor.html)
    const e = eventos.de(p.slice(8));
    res.writeHead(e ? 200 : 404, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify(e || {}));
  }
  if (p.startsWith('/video/')) return servirVideo(req, res, eventos.video(p.slice(7), new URL(req.url, 'http://x').searchParams.get('c')));
  if (p === '/') p = '/panel.html';
  const f = path.join(AQUI, 'public', path.normalize(p).replace(/^([/\\])+/, ''));
  if (!f.startsWith(path.join(AQUI, 'public'))) { res.writeHead(403); return res.end(); }
  fs.readFile(f, (err, data) => {
    if (err) { res.writeHead(404); return res.end('no existe'); }
    res.writeHead(200, { 'Content-Type': TIPOS[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(data);
  });
});
// clip o grabación de OBS (solo rutas que OBS le dio a la app), con Range para poder adelantar
function servirVideo(req, res, ruta) {
  let st; try { st = ruta && fs.statSync(ruta); } catch (e) {}
  if (!st || !st.isFile()) { res.writeHead(404); return res.end('no encuentro el archivo'); }
  const tipo = { '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.mkv': 'video/x-matroska', '.webm': 'video/webm', '.flv': 'video/x-flv' }[path.extname(ruta).toLowerCase()] || 'application/octet-stream';
  const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
  if (m) {
    const ini = m[1] ? +m[1] : Math.max(0, st.size - +m[2]), fin = m[1] && m[2] ? Math.min(+m[2], st.size - 1) : st.size - 1;
    if (ini >= st.size || ini > fin) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end(); }
    res.writeHead(206, { 'Content-Type': tipo, 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${ini}-${fin}/${st.size}`, 'Content-Length': fin - ini + 1 });
    return fs.createReadStream(ruta, { start: ini, end: fin }).pipe(res);
  }
  res.writeHead(200, { 'Content-Type': tipo, 'Accept-Ranges': 'bytes', 'Content-Length': st.size });
  fs.createReadStream(ruta).pipe(res);
}
wss = new WebSocketServer({ server });
wss.on('error', () => {});   // el error de puerto ocupado ya lo avisa el servidor
emisor.wss = wss;
wss.on('connection', (ws, req) => {
  const origen = req.headers.origin || '';
  // las luces de la pista de baile (baile-3d-trajes.html) se conectan con ?luces=1, desde esta PC o desde el sitio de los overlays:
  // reciben qué suena, por dónde va y sus golpes, y preguntan o guardan qué muñeco usa cada persona. No ven el chat ni la cola ni pueden manejar la app
  if (new URL(req.url, 'http://x').searchParams.get('luces') === '1') {
    if (origen && !ORIGEN_LUCES.test(origen)) { ws.close(); return; }
    ws.luces = true;
    ws.on('message', raw => {
      let a; try { a = JSON.parse(raw); } catch (e) { return; }
      const uid = a && typeof a.uid === 'string' && /^[\w.]{1,40}$/.test(a.uid) ? a.uid.toLowerCase() : '';
      if (uid && a.a === 'cuerpo') return cuerpos.pedir({ uid, nombre: String(a.nombre || '').slice(0, 60), pic: String(a.pic || '').slice(0, 1500), seguro: a.seguro === true }, c => { if (ws.readyState === 1) ws.send(JSON.stringify({ cuerpoDe: uid, m: c?.m ?? null, elige: c?.elige || null })); });
      if (uid && a.a === 'elige') return cuerpos.elegir(uid, a.elige);
      const v = cola.actual && cola.actual.video;
      if (a && a.a === 'ritmo' && v && a.id === v.id) ws.send(JSON.stringify({ ritmoDe: v.id, ritmo: ritmo.de(v.id) || null }));   // solo la canción que suena
    });
    ws.send(JSON.stringify(estadoLuces()));
    return;
  }
  // el panel y los demás overlays: solo páginas abiertas en esta PC
  if (origen && !/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origen)) { ws.close(); return; }
  ws.on('message', raw => {
    let a; try { a = JSON.parse(raw); } catch (e) { return; }
    if (a.a === 'oir') { ws.oye = !!a.v; return difundir(); }   // esta pestaña reproduce el sonido
    try { accion(a); } catch (e) {}
  });
  ws.on('close', () => difundir());
  ws.send(JSON.stringify(estado()));
});

const ORIGEN_LUCES = /^(https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?|https:\/\/srdwly\.github\.io)$/;
function estadoLuces() {
  const { actual: a, pausado } = estado();
  return { actual: a ? { video: a.video ? { id: a.video.id } : null, manual: !!a.manual, pos: a.pos, ritmo: a.ritmo } : null, pausado };
}
function estado() {
  const a = cola.actual;
  return {
    actual: a ? { ...a, pos: a.manual ? (Date.now() - a.desde) / 1000 : rep.posicion, cents: a.cents || 0, ritmo: a.video ? ritmo.estadoDe(a.video.id) : null } : null,
    tonos: Object.fromEntries(cola.items.map(x => [x.id, tonoDe(x)]).filter(x => x[1])),
    items: cola.items, ritmos: ritmosCola(), pausado: rep.pausado, enMarcha, vol: rep.vol, auto: !!cfg.reproduccionAuto, mostrarSonando: cfg.mostrarSonando !== false,
    detector: detector.modo, hayClave: !!cfg.claveAnthropic, tikfinity: tfConectado,
    avisos: avisos.slice(-15), chat: chat.slice(-30),
    ia: { ...detector.usoTokens, costo: detector.costo },
    creditos: Object.keys(cola.credito).length, sombrerosPendientes: cola.pendientes(),
    oyentes: emisor.oyentes, frecuencia: cfg.frecuencia,
    relleno: { top: cola.topRelleno(), hay: cola.disponiblesRelleno() },
    eventos: eventos.resumen(),
  };
}
function difundir() {
  if (difT || !wss) return;
  difT = setTimeout(() => {
    difT = null;
    const s = JSON.stringify(estado());
    let luces = null;
    for (const c of wss.clients) if (c.readyState === 1) c.send(c.luces ? (luces ||= JSON.stringify(estadoLuces())) : s);
  }, 80);
}
setInterval(difundir, 1000);

server.on('error', e => {
  if (e.code === 'EADDRINUSE') console.error(`\n✖ El puerto ${cfg.puertoPanel} ya lo usa otro programa. Cambia "puertoPanel" en config.json (por ejemplo 8790) y vuelve a abrir la app.\n`);
  else console.error('✖ No pude abrir el panel:', e.message);
  process.exit(1);
});
server.listen(cfg.puertoPanel, '127.0.0.1', () => {
  const url = `http://localhost:${cfg.puertoPanel}/`;
  console.log(`\nPanel: ${url}\nOverlay para OBS: ${url}overlay.html\nBrasas para OBS: ${url}brasas.html\nEl sonido sale por la pestaña del panel (déjala abierta en Chrome)\nDetector: ${detector.modo}\n`);
  if (cfg.abrirPanel && process.platform === 'win32') exec(`start "" "${url}"`);
});

function salir() { rep.cerrar(); cuerpos.guardar(); try { fs.writeFileSync(path.join(AQUI, 'eventos.json'), JSON.stringify(eventos.S)); } catch (e) {} try { fs.writeFileSync(ARCH_ESTADO, JSON.stringify(cola.guardable())); } catch (e) {} process.exit(0); }
process.on('SIGINT', salir); process.on('SIGTERM', salir);
