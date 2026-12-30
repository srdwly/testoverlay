// Eventos importantes del live: subidas de nivel de DONADOR (nivel de regalos de TikTok) y del CLUB DE FANS.
// TikTok no avisa "subió de nivel": se compara el nivel que trae cada evento de TikFinity con el último que
// vimos de esa persona (guardado en eventos.json, entre lives). La primera vez que se ve a alguien solo se aprende.
// Si OBS tiene el Búfer de repetición activo, guarda un clip unos segundos después del regalo que la provocó;
// si OBS graba el live completo, anota en qué minuto de la grabación quedó.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { WebSocket } from 'ws';

const num = v => { const n = parseInt(v, 10); return n > 0 && n < 1000 ? n : 0; };
const digits = t => { const m = String(t || '').match(/(?:^|\D)(\d{1,3})(?:\D|$)/); return m ? num(m[1]) : 0; };
const insignias = d => { const s = d.user || {}; return d.userBadges || s.userBadges || s.badges || []; };

export function nivelClub(d) {
  const src = d.user || {};
  let lv = num(d.teamMemberLevel ?? src.teamMemberLevel) || num(d.fansClubLevel ?? d.fanClubLevel ?? d.fansLevel);
  for (const o of [d, src, d.userDetails || {}]) {
    if (lv) break;
    const fc = o.fansClub || o.fanClub || o.fansClubMember;
    if (fc) lv = num(fc.data?.level ?? fc.level) || num(Object.values(fc.preferData || {})[0]?.level);
  }
  if (!lv) for (const b of insignias(d)) {
    if (!b) continue;
    const txt = JSON.stringify(b).toLowerCase();
    if (!(b.badgeSceneType === 10 || b.sceneType === 10 || /fans?_?club|fansclub|fan_level|fans_level|team_?member|fans_badge|\/fans?_/.test(txt))) continue;
    lv = num(b.level) || digits(b.text || b.label || b.content || b.str || b.name || b.displayText) || digits((b.url || '').split('/').pop());
    if (lv) break;
  }
  return lv;
}
export function nivelDonador(d) {
  const src = d.user || {};
  let lv = num(d.gifterLevel ?? src.gifterLevel ?? d.payGrade?.level ?? src.payGrade?.level);
  if (!lv) for (const b of insignias(d)) {
    if (!b) continue;
    const txt = JSON.stringify(b).toLowerCase();
    if (!(b.badgeSceneType === 8 || b.sceneType === 8 || /grade_badge|gifter|pay_?grade|user_level/.test(txt))) continue;
    lv = num(b.level) || digits(b.text || b.label || b.content || b.str || b.displayText) || digits((b.url || '').split('/').pop());
    if (lv) break;
  }
  return lv;
}

export class Eventos {
  constructor(cfg, archivo, aviso, alCambiar) {
    this.cfg = cfg; this.archivo = archivo; this.aviso = aviso; this.alCambiar = alCambiar || (() => {});
    this.S = { U: {}, E: [], live: { inicio: 0, ult: 0 } };
    try { const s = JSON.parse(fs.readFileSync(archivo, 'utf8')); if (s && s.U && Array.isArray(s.E)) this.S = Object.assign(this.S, s); } catch (e) {}
    this.reciente = [];            // chat y regalos de los últimos 15 min (solo en memoria; se copian al evento)
    this.diag = { eventos: {}, lecturasDonador: 0, lecturasClub: 0 };
    this.obs = { conectado: false, bufer: null, grabando: false, error: '' };
    this.cola = []; this.guardando = false; this.esperando = null;
    this.antes = (cfg.eventosChatAntes || 90) * 1000;
    this.despues = (cfg.eventosClipDespues ?? 20) * 1000;
    // Clip apagado por defecto: el live sale por TikTok Live Studio y OBS no graba el chat.
    // "eventosClip": true en config.json vuelve a guardar clips del Búfer de repetición de OBS.
    this.clipActivo = cfg.eventos !== false && cfg.eventosClip === true && cfg.obs !== '';
    if (this.clipActivo) this.conectarObs();
    setInterval(() => this.estadoObs(), 30000);
  }

  guardar() {
    clearTimeout(this.gT);
    this.gT = setTimeout(() => { try { fs.writeFileSync(this.archivo, JSON.stringify(this.S)); } catch (e) {} }, 2000);
  }
  cambio() { this.guardar(); this.alCambiar(); }

  // ---------- eventos de TikFinity ----------
  recibir(ev, d) {
    if (this.cfg.eventos === false) return;
    this.diag.eventos[ev] = (this.diag.eventos[ev] || 0) + 1;
    if (ev === 'roomUser') { for (const v of (d.topViewers || [])) if (v && v.user) this.procesar('topViewer', v.user, true); return; }
    const t = Date.now();
    if (ev === 'chat') {
      const texto = String(d.comment || '').trim();
      if (texto) this.sumarReciente({ t, tipo: 'chat', nombre: d.nickname || d.uniqueId || 'anónimo', texto });
    }
    if (d.uniqueId || d.userId || d.user) this.procesar(ev, d, false);
  }
  sumarReciente(m) {
    this.reciente.push(m);
    const lim = Date.now() - 15 * 60000; while (this.reciente.length && this.reciente[0].t < lim) this.reciente.shift();
    // el chat que llega DESPUÉS del momento también entra al evento (hasta 60 s después)
    for (const e of this.S.E) if (e.enLive && m.t <= e.ancla + 60000 && e.t > Date.now() - 120000 && !e.chat.some(x => x.t === m.t && x.texto === m.texto)) { e.chat.push({ ...m }); this.guardar(); }
  }
  procesar(ev, d, desdeLista) {
    const t = Date.now(), src = d.user || {};
    const handle = String(d.uniqueId || src.uniqueId || src.displayId || '').replace(/^@/, '').toLowerCase();
    const id = String(d.userId || src.userId || src.id || '');
    const key = id ? 'id:' + id : handle ? '@' + handle : '';
    if (!key) return;
    if (!desdeLista) { const L = this.S.live; if (!L.inicio || t - L.ult > 10 * 60000) this.S.live = { inicio: t, ult: t, id: 'L' + t }; else L.ult = t; }
    const u = this.S.U[key] || (this.S.U[key] = { n: '', h: '', g: 0, c: 0 });
    const nombre = d.nickname || src.nickname || handle;
    if (nombre) u.n = nombre; if (handle) u.h = handle;
    const vistoAntes = u.vt || 0; u.vt = t;

    if (ev === 'gift' && !desdeLista) {
      const fin = !(d.repeatEnd === false && (d.giftType == null || d.giftType === 1));
      const mon = (d.diamondCount || 0) * (d.repeatCount || 1), regalo = d.giftName || d.originalName || 'regalo';
      if (fin) {
        this.sumarReciente({ t, tipo: 'regalo', nombre: u.n || handle, texto: `${regalo} x${d.repeatCount || 1}`, mon });
        u.ur = { t, live: this.S.live.id, regalo, x: d.repeatCount || 1, mon };
      }
    }
    const g = nivelDonador(d), c = nivelClub(d);
    if (g) this.diag.lecturasDonador++;
    if (c) this.diag.lecturasClub++;
    if (g) this.revisar(u, 'donador', 'g', g, t, vistoAntes);
    if (c) this.revisar(u, 'club', 'c', c, t, vistoAntes);
    this.guardar();
  }
  revisar(u, tipo, campo, nuevo, t, vistoAntes) {
    const viejo = u[campo] || 0;
    if (nuevo <= viejo) return;                   // igual o menor: nada (se queda el más alto visto)
    u[campo] = nuevo;
    if (!viejo) return;                           // primera vez que se le ve: solo se aprende
    // ¿Subió en mi live? Donador: mandó un regalo en este live. Club: ya lo vimos en este live con el nivel viejo.
    let enLive, ancla = t, regalo = null;
    if (tipo === 'donador') {
      const r = u.ur; enLive = !!(r && r.live === this.S.live.id);
      if (enLive) { ancla = r.t; regalo = `${r.regalo} x${r.x} (${r.mon} monedas)`; }
    } else enLive = !!(vistoAntes && vistoAntes >= this.S.live.inicio);
    const e = { id: 'e' + t + Math.random().toString(36).slice(2, 6), tipo, quien: u.n || u.h, handle: u.h, de: viejo, a: nuevo, t, ancla, regalo, enLive,
      liveInicio: this.S.live.inicio, minLive: ancla - this.S.live.inicio, vistoAntes, chat: this.reciente.filter(m => m.t >= ancla - this.antes).map(m => ({ ...m })), clip: { estado: 'no' } };
    this.S.E.push(e);
    if (this.S.E.length > 2000) this.S.E.splice(0, this.S.E.length - 2000);
    const que = tipo === 'donador' ? '⭐ subió su nivel de DONADOR' : '♥ subió su nivel del club';
    if (enLive) {
      this.aviso(`${que}: ${e.quien} Nv. ${viejo} → ${nuevo}`);
      if (this.clipActivo) { this.marcarGrabacion(e); if (tipo === 'donador' || this.cfg.eventosClipClub !== false) this.pedirClip(e); }
    }
    this.cambio();
  }

  // ---------- OBS (WebSocket v5) ----------
  conectarObs() {
    clearTimeout(this.obsT);
    if (this.ows) { const o = this.ows; this.ows = null; o.removeAllListeners(); try { o.terminate(); } catch (e) {} }
    this.obs.conectado = false;
    this.pend = new Map(); this.req = 0;
    const ws = this.ows = new WebSocket(this.cfg.obs || 'ws://localhost:4455');
    const sha = s => crypto.createHash('sha256').update(s).digest('base64');
    ws.on('message', raw => {
      let m; try { m = JSON.parse(raw); } catch (e) { return; }
      if (m.op === 0) {
        const d = { rpcVersion: 1, eventSubscriptions: 64 }, au = m.d.authentication;   // 64 = eventos de salidas (búfer, grabación)
        if (au) {
          if (!this.cfg.obsClave) { this.obs.error = 'OBS pide contraseña: ponla en "obsClave" de config.json'; this.alCambiar(); return ws.close(); }
          d.authentication = sha(sha(this.cfg.obsClave + au.salt) + au.challenge);
        }
        ws.send(JSON.stringify({ op: 1, d }));
      } else if (m.op === 2) { this.obs.conectado = true; this.obs.error = ''; this.estadoObs(); }
      else if (m.op === 5) {
        const ty = m.d.eventType, ed = m.d.eventData || {};
        if (ty === 'ReplayBufferStateChanged' || ty === 'RecordStateChanged') this.estadoObs();
        if (ty === 'ReplayBufferSaved' && ed.savedReplayPath) this.clipGuardado(ed.savedReplayPath);
        if (ty === 'RecordStateChanged' && ed.outputState === 'OBS_WEBSOCKET_OUTPUT_STOPPED' && ed.outputPath) {
          for (const e of this.S.E) if (e.rec && !e.rec.ruta) e.rec.ruta = ed.outputPath;   // archivo de la grabación completa
          this.cambio();
        }
      } else if (m.op === 7 && this.pend.has(m.d.requestId)) {
        const p = this.pend.get(m.d.requestId); this.pend.delete(m.d.requestId); clearTimeout(p.to);
        m.d.requestStatus?.result ? p.res(m.d.responseData || {}) : p.rej(new Error(m.d.requestStatus?.comment || 'error ' + m.d.requestStatus?.code));
      }
    });
    ws.on('close', code => {
      if (this.ows !== ws) return;
      const antes = this.obs.conectado; this.obs.conectado = false;
      if (code === 4009) this.obs.error = 'Contraseña de OBS incorrecta ("obsClave" en config.json)';
      if (antes) this.aviso('Se perdió la conexión con OBS (eventos), reintento…');
      this.alCambiar();
      this.obsT = setTimeout(() => this.conectarObs(), 5000);
    });
    ws.on('error', () => {});
  }
  llamar(requestType, requestData = {}, timeout = 6000) {
    return new Promise((res, rej) => {
      if (!this.obs.conectado) return rej(new Error('OBS no conectado'));
      const requestId = 'e' + (++this.req);
      const to = setTimeout(() => { this.pend.delete(requestId); rej(new Error('OBS no respondió')); }, timeout);
      this.pend.set(requestId, { res, rej, to });
      this.ows.send(JSON.stringify({ op: 6, d: { requestType, requestId, requestData } }));
    });
  }
  async estadoObs() {
    if (!this.obs.conectado) return;
    try { this.obs.bufer = !!(await this.llamar('GetReplayBufferStatus')).outputActive; } catch (e) { this.obs.bufer = null; }   // null = no está activado en Ajustes
    try { this.obs.grabando = !!(await this.llamar('GetRecordStatus')).outputActive; } catch (e) { this.obs.grabando = false; }
    this.alCambiar();
  }
  async marcarGrabacion(e) {
    try {
      const r = await this.llamar('GetRecordStatus');
      if (r.outputActive) { e.rec = { ms: Math.max(0, (r.outputDuration || 0) - (Date.now() - e.ancla)) }; this.cambio(); }
    } catch (err) {}
  }
  async pedirClip(e) {
    if (!this.obs.conectado) { e.clip = { estado: 'mal', por: 'OBS no conectado' }; return this.cambio(); }
    if (!this.obs.bufer) await this.estadoObs();
    if (!this.obs.bufer) {
      try { await this.llamar('StartReplayBuffer'); this.aviso('Encendí el Búfer de repetición de OBS'); } catch (err) {}
      e.clip = { estado: 'mal', por: this.obs.bufer === null ? 'el Búfer de repetición no está activado en OBS' : 'el búfer estaba apagado: no alcanzó a grabar ese momento' };
      setTimeout(() => this.estadoObs(), 2000);
      return this.cambio();
    }
    const espera = Math.max(0, e.ancla + this.despues - Date.now());
    e.clip = { estado: 'esp' }; this.cambio();
    setTimeout(() => { this.cola.push(e.id); clearTimeout(this.juntarT); this.juntarT = setTimeout(() => this.guardarSiguiente(), 800); }, espera);   // los que caen juntos van en un solo clip
  }
  async guardarSiguiente() {
    if (this.guardando || !this.cola.length) return;
    this.guardando = true;
    const ids = this.cola.splice(0), t = Date.now();    // varios a la vez → un solo clip
    this.esperando = { ids, t };
    try { await this.llamar('SaveReplayBuffer'); }
    catch (err) { for (const id of ids) { const e = this.S.E.find(x => x.id === id); if (e) e.clip = { estado: 'mal', por: err.message }; } this.esperando = null; }
    setTimeout(async () => {   // por si OBS no manda el aviso ReplayBufferSaved
      if (this.esperando && this.esperando.t === t) { try { const r = await this.llamar('GetLastReplayBufferReplay'); if (r.savedReplayPath) this.clipGuardado(r.savedReplayPath); } catch (err) {} }
      this.guardando = false; this.cambio(); this.guardarSiguiente();
    }, 4000);
    this.cambio();
  }
  clipGuardado(ruta) {
    if (!this.esperando) return;
    for (const id of this.esperando.ids) { const e = this.S.E.find(x => x.id === id); if (e) e.clip = { estado: 'ok', ruta, archivo: ruta.split(/[\\/]/).pop(), fin: this.esperando.t }; }
    if (this.esperando.prueba) this.aviso('✓ Clip de prueba guardado: ' + ruta);
    this.esperando = null; this.cambio();
  }
  async probarClip() {
    if (!this.obs.conectado) return this.aviso('OBS no está conectado' + (this.obs.error ? ': ' + this.obs.error : ''));
    await this.estadoObs();
    if (!this.obs.bufer) {
      try { await this.llamar('StartReplayBuffer'); this.aviso('Encendí el Búfer de repetición: vuelve a probar en un minuto'); }
      catch (e) { this.aviso('Activa el Búfer de repetición en OBS: Ajustes → Salida → Búfer de repetición'); }
      return setTimeout(() => this.estadoObs(), 2000);
    }
    this.esperando = { ids: [], t: Date.now(), prueba: true };
    try { await this.llamar('SaveReplayBuffer'); } catch (e) { this.esperando = null; return this.aviso('OBS no guardó el clip: ' + e.message); }
    setTimeout(async () => { if (this.esperando?.prueba) { try { const r = await this.llamar('GetLastReplayBufferReplay'); this.clipGuardado(r.savedReplayPath || ''); } catch (e) {} } }, 4000);
  }

  // ---------- para el panel ----------
  quitar(id) { this.S.E = this.S.E.filter(e => e.id !== id); this.cambio(); }
  de(id) { return this.S.E.find(e => e.id === id) || null; }
  resumen() {
    return {
      obs: this.obs, clipActivo: this.clipActivo, personas: Object.keys(this.S.U).length, liveInicio: this.S.live.inicio,
      lista: this.S.E.slice(-60).reverse().map(({ chat, ...e }) => e),
      diag: this.diag,
    };
  }
  csv() {
    const p2 = n => String(n).padStart(2, '0');
    const tc = ms => { const s = Math.max(0, Math.floor(ms / 1000)); return p2(Math.floor(s / 3600)) + ':' + p2(Math.floor(s / 60) % 60) + ':' + p2(s % 60); };
    const f = t => new Date(t).toLocaleString('es-BO');
    const cel = v => '"' + String(v ?? '').replace(/"/g, '""') + '"';
    const filas = [['Fecha y hora', 'Tipo', 'Nombre', 'Usuario', 'Nivel antes', 'Nivel nuevo', 'En mi live', 'Minuto del live', 'Minuto en grabación OBS', 'Regalo', 'Clip']];
    for (const e of this.S.E) filas.push([f(e.ancla), e.tipo === 'donador' ? 'Donador' : 'Club de fans', e.quien, '@' + e.handle, e.de, e.a, e.enLive ? 'sí' : 'no',
      e.enLive ? tc(e.minLive) : '', e.rec ? tc(e.rec.ms) : '', e.regalo || '', e.clip?.ruta || e.rec?.ruta || '']);
    return '\ufeff' + filas.map(x => x.map(cel).join(';')).join('\r\n');
  }
  // archivo de video que se puede servir al visor: solo rutas que OBS nos dio
  video(id, cual) {
    const e = this.de(id); if (!e) return null;
    return cual === 'grab' ? e.rec?.ruta || null : e.clip?.ruta || null;
  }
}
