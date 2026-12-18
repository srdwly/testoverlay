// Cola de pedidos: un pedido activo por persona, Sombrero sube al tope. Una canción puede volver a pedirse
// cuantas veces quieran, pero en la cola aparece una sola vez a la vez (los que la repiten se suman con +1).
import { EventEmitter } from 'node:events';

let sigId = 1;
const norm = s => String(s || '').toLowerCase();

export class Cola extends EventEmitter {
  constructor(cfg, buscar) {
    super();
    this.cfg = cfg; this.buscar = buscar;
    this.items = [];          // pendientes (buscando | lista | error)
    this.actual = null;       // el que suena
    this.historial = [];      // { videoId, titulo, nombre, t }
    this.credito = {};        // uid → hora del Sombrero sin pedido todavía
    this.creditoNombre = {};  // uid → nombre (para mostrarlo en el panel)
  }
  registro(o) { this.emit('registro', o); }

  cargar(e) {
    if (!e) return;
    this.items = (e.items || []).filter(x => x.estado === 'lista' || x.estado === 'manual').map(x => ({ tambien: [], ...x }));
    this.historial = e.historial || [];
    this.credito = e.credito || {};
    this.creditoNombre = e.creditoNombre || {};
    sigId = Math.max(sigId, ...this.items.map(x => x.id + 1), 1);
  }
  guardable() { return { items: this.items, historial: this.historial.slice(-200), credito: this.credito, creditoNombre: this.creditoNombre }; }

  // Sombreros guardados que todavía no se usaron (para el panel)
  pendientes() {
    const lim = (this.cfg.sombreroMinutos || 15) * 60000, ahora = Date.now(), l = [];
    for (const [uid, t] of Object.entries(this.credito)) {
      if (ahora - t >= lim) { this.registro({ tipo: 'sombrero-vencido', usuario: uid, nombre: this.creditoNombre[uid] || uid }); delete this.credito[uid]; delete this.creditoNombre[uid]; continue; }
      l.push({ uid, nombre: this.creditoNombre[uid] || uid, min: Math.ceil((lim - (ahora - t)) / 60000) });
    }
    return l;
  }

  cambio() { this.emit('cambio'); }
  aviso(t) { this.emit('aviso', t); }

  // m = { uid, nombre, texto }
  // ref = canción del repertorio de cola-overlay (o null)
  agregar(m, busqueda, fuente, ref = null) {
    const uid = norm(m.uid) || norm(m.nombre);
    if (ref) {
      busqueda = `${ref.band} - ${ref.title}`;
      const ya = this.buscarDuplicado(x => x.repertorio && x.repertorio.style === ref.style && x.repertorio.num === ref.num && x.repertorio.band === ref.band);
      if (ya) return this.sumarse(ya, m, uid);
    }
    const suyos = uid ? this.items.filter(x => x.uid === uid) : [];
    let it = suyos.find(x => norm(x.busqueda) === norm(busqueda));
    if (it) {                                            // repitió el mismo pedido
      it.t = Date.now();
      if (this.usarCredito(uid)) { it.sombrero = true; this.ponerEnLugar(it); this.cambio(); }
      return it;
    }
    // Un pedido nuevo de la misma persona entra APARTE: nunca reemplaza el anterior (si fue un falso positivo,
    // lo borras tú con ✕). "reemplazarPedido": true en config.json vuelve a lo de antes (uno por persona).
    it = this.cfg.reemplazarPedido === true ? suyos[suyos.length - 1] : null;
    if (it) {
      it.busqueda = busqueda; it.original = m.texto; it.fuente = fuente; it.video = null; it.error = ''; it.t = Date.now(); it.repertorio = ref;
      this.aviso(`${m.nombre} cambió su pedido: ${busqueda}`);
      if (this.usarCredito(uid)) { it.sombrero = true; this.ponerEnLugar(it); }
    } else {
      if (this.items.length >= (this.cfg.colaMaxima || 30)) { this.aviso(`Cola llena, no entró: ${busqueda} (${m.nombre})`); return null; }
      it = { id: sigId++, uid, nombre: m.nombre || m.uid || 'anónimo', original: m.texto, busqueda, fuente, repertorio: ref, tambien: [], sombrero: false, estado: 'buscando', video: null, error: '', t: Date.now() };
      if (this.usarCredito(uid)) it.sombrero = true;
      this.ponerEnLugar(it);
    }
    this.resolver(it);
    this.cambio();
    return it;
  }

  // Sombreros primero (en orden de llegada), después el resto
  ponerEnLugar(it) {
    const i = this.items.indexOf(it); if (i >= 0) this.items.splice(i, 1);
    if (it.sombrero) {
      let p = 0; while (p < this.items.length && this.items[p].sombrero) p++;
      this.items.splice(p, 0, it);
    } else this.items.push(it);
  }

  // Tras revisar la carpeta de pistas: los pedidos en espera cuyas versiones propias cambiaron se vuelven a resolver
  revisarLocales() {
    if (!this.locales) return;
    for (const it of [...this.items]) {
      if (!it.repertorio || it.estado === 'buscando') continue;
      const nuevas = this.locales.versiones(it.repertorio).map(v => v.id).join('|');
      const antes = (it.versiones || []).map(v => v.id).join('|');
      if (nuevas === antes) continue;
      if (!nuevas && !(it.video && it.video.ruta)) { it.versiones = []; this.cambio(); continue; }   // no usaba pista propia: se queda como estaba
      this.resolver(it);
    }
  }

  modoDe(ref) { return ref ? ((this.cfg.repertorioModo || {})[ref.style] || 'lista') : 'youtube'; }

  async resolver(it) {
    it.error = '';
    // Pista propia (D:\Discos mp3: "sin guitarra" y después "corto") para los estilos de "estilosLocales"
    const vers = (this.locales && this.locales.versiones(it.repertorio)) || [];
    it.versiones = vers.map(v => ({ id: v.id, tipo: v.tipo, titulo: v.titulo, ruta: v.ruta, duracion: v.duracion }));
    if (vers.length && !it.forzarYT) {
      it.video = vers.find(v => v.id === it.elegida) || vers[0];
      const otro = this.items.find(x => x !== it && x.video?.id === it.video.id);
      if (otro) { this.items.splice(this.items.indexOf(it), 1); this.sumarse(otro, { nombre: it.nombre }, it.uid, it.sombrero); return; }
      it.estado = 'lista'; this.cambio();
      return this.buscarAlterna(it);    // también la de YouTube, para tener su ritmo listo si la eliges
    }
    const sinPista = it.repertorio && this.locales && this.locales.activo(it.repertorio.style);   // sin pista propia → YouTube
    if (this.modoDe(it.repertorio) === 'lista' && !it.forzarYT && !sinPista) { it.estado = 'manual'; it.video = null; return this.cambio(); }   // la tocas tú aparte
    if (it.forzarYT && it.altYT) {     // ya la habíamos buscado en segundo plano
      it.estado = 'lista'; it.video = it.altYT; return this.cambio();
    }
    it.estado = 'buscando';
    const pedida = it.busqueda;
    try {
      const v = await this.buscar(it.repertorio ? `${it.repertorio.band.split(' / ')[0]} ${it.repertorio.title}` : pedida);
      if (it.busqueda !== pedida || !this.items.includes(it)) return;     // cambió o lo borraron mientras buscaba
      const otro = this.items.find(x => x !== it && x.video?.id === v.id);   // ya está en la cola: no se duplica
      if (otro) { this.items.splice(this.items.indexOf(it), 1); this.sumarse(otro, { nombre: it.nombre }, it.uid, it.sombrero); return; }
      it.estado = 'lista'; it.video = v;
    } catch (e) {
      if (it.busqueda !== pedida) return;
      it.estado = 'error'; it.error = e.message || String(e); this.borrarLuego(it);
    }
    this.cambio();
  }

  // Pedido que suena con tu pista: busca también su versión de YouTube (sin cambiar lo elegido)
  async buscarAlterna(it) {
    if (it.altYT || it.buscandoAlt || !it.repertorio) return;
    it.buscandoAlt = true;
    try { it.altYT = await this.buscar(`${it.repertorio.band.split(' / ')[0]} ${it.repertorio.title}`); } catch (e) {}
    it.buscandoAlt = false;
  }

  // Todas las versiones de un pedido que se pueden elegir: la elegida, tus pistas y la de YouTube
  alternativas(it) {
    const l = [];
    for (const v of it.versiones || []) l.push(v);
    if (it.altYT) l.push(it.altYT);
    return l.filter(v => v && v.id && v.id !== it.video?.id);
  }

  buscarDuplicado(f) { return this.items.find(f) || null; }

  // Otra persona pidió la misma canción: se suma a ese pedido (+1) en vez de repetirla
  sumarse(it, m, uid, conSombrero = false) {
    if (it.uid !== uid && !it.tambien.includes(m.nombre)) { it.tambien.push(m.nombre); (it.tambienU ||= []).push(uid); }
    if ((conSombrero || this.usarCredito(uid)) && !it.sombrero) { it.sombrero = true; this.ponerEnLugar(it); }
    this.aviso(`➕ ${m.nombre} también pidió: ${it.repertorio ? it.repertorio.title : (it.video?.titulo || it.busqueda)}`);
    this.cambio();
    return it;
  }

  // Canción del repertorio que tocaste tú: sale de la cola
  tocada(id) {
    const it = this.items.find(x => x.id === id); if (!it) return;
    this.historial.push({ videoId: '', titulo: it.busqueda, nombre: it.nombre, t: Date.now() });
    this.quitar(id);
  }

  borrarLuego(it) { setTimeout(() => { if (it.estado === 'error') this.quitar(it.id); }, 60000); }

  usarCredito(uid) {
    const c = this.credito[uid];
    if (!c) return false;
    const nombre = this.creditoNombre[uid] || uid;
    delete this.credito[uid]; delete this.creditoNombre[uid];
    const ok = Date.now() - c < (this.cfg.sombreroMinutos || 15) * 60000;
    this.registro({ tipo: ok ? 'sombrero-usado' : 'sombrero-vencido', usuario: uid, nombre, minutos: Math.round((Date.now() - c) / 6000) / 10 });
    return ok;
  }

  // Lo normal es mandar el Sombrero y DESPUÉS escribir el pedido.
  // - Si pidió hace poco (sombreroPedidoPrevioSeg, 90 s), ese pedido sube al tope.
  // - Si no, el Sombrero queda guardado para el pedido que escriba después.
  //   Si en sombreroEsperaSeg (120 s) no escribe nada nuevo, sube el pedido que ya tenía en la cola.
  ultimoDe(uid) {   // el pedido más reciente de esa persona (propio, o al que se sumó)
    const l = this.items.filter(x => x.uid === uid); if (l.length) return l.reduce((a, b) => (b.t > a.t ? b : a));
    return this.items.find(x => x.tambienU?.includes(uid)) || null;
  }
  sombrero(uid, nombre) {
    uid = norm(uid);
    const it = this.ultimoDe(uid);
    if (it && it.sombrero) return;
    if (it && Date.now() - it.t <= (this.cfg.sombreroPedidoPrevioSeg ?? 90) * 1000) {
      it.sombrero = true; this.ponerEnLugar(it);
      this.registro({ tipo: 'sombrero-usado', usuario: uid, nombre, previo: true });
      this.aviso(`🎩 ${nombre} mandó Sombrero: su pedido sube al tope`);
      return this.cambio();
    }
    const t = this.credito[uid] = Date.now();
    this.creditoNombre[uid] = nombre;
    this.aviso(`🎩 ${nombre} mandó Sombrero: su próximo pedido entra al tope`);
    setTimeout(() => {
      if (this.credito[uid] !== t) return;                 // ya lo usó
      const viejo = this.ultimoDe(uid);
      if (viejo && !viejo.sombrero) { delete this.credito[uid]; delete this.creditoNombre[uid]; this.registro({ tipo: 'sombrero-usado', usuario: uid, nombre, sinEscribir: true }); viejo.sombrero = true; this.ponerEnLugar(viejo); this.aviso(`🎩 ${nombre} no escribió otro pedido: sube el que ya tenía`); this.cambio(); }
    }, (this.cfg.sombreroEsperaSeg ?? 120) * 1000);
    this.cambio();
  }

  quitar(id) { const i = this.items.findIndex(x => x.id === id); if (i >= 0) { this.items.splice(i, 1); this.cambio(); } }
  quitarPos(n) { const it = this.items[n - 1]; if (it) this.quitar(it.id); }
  // Orden a mano (arrastrar o ▲▼ en el panel): pos = lugar nuevo, contando desde 0
  mover(id, pos) {
    const i = this.items.findIndex(x => x.id === id); if (i < 0) return;
    const [it] = this.items.splice(i, 1);
    this.items.splice(Math.max(0, Math.min(this.items.length, pos | 0)), 0, it);
    this.cambio();
  }
  subir(id) { const i = this.items.findIndex(x => x.id === id); if (i > 0) { const [it] = this.items.splice(i, 1); this.items.unshift(it); this.cambio(); } }
  editar(id, busqueda) { const it = this.items.find(x => x.id === id); if (it && busqueda.trim()) { it.busqueda = busqueda.trim(); it.video = null; this.resolver(it); this.cambio(); } }
  vaciar() { this.items = []; this.cambio(); }

  // saca el siguiente listo para sonar
  // La que toca ahora: la primera de la cola (las que fallaron no cuentan)
  primera() { return this.items.find(x => x.estado !== 'error') || null; }

  // saca de la cola la canción que va a sonar
  sacar(it) {
    const i = this.items.indexOf(it);
    if (i < 0 || it.estado !== 'lista') return null;
    this.items.splice(i, 1);
    this.actual = it;
    this.historial.push({ videoId: it.video.id, titulo: it.video.titulo, nombre: it.nombre, t: Date.now() });
    this.cambio();
    return it;
  }
  // Una de "la pones tú" pasa a Sonando: la tocas con tu backing, la app no pone audio
  tocarYo(it) {
    const i = this.items.indexOf(it); if (i < 0) return null;
    this.items.splice(i, 1);
    it.manual = true; it.desde = Date.now();
    this.actual = it;
    this.historial.push({ videoId: '', titulo: it.busqueda, nombre: it.nombre, t: Date.now() });
    this.cambio();
    return it;
  }
  // Una de "la pones tú" que prefieres con el audio de la app: se busca en YouTube
  // Elegir otra versión: 'yt' = YouTube, o el id de una pista propia
  version(id, v) {
    const it = this.items.find(x => x.id === id); if (!it) return;
    if (v === 'yt') it.forzarYT = true; else { it.forzarYT = false; it.elegida = v; }
    it.video = null; this.resolver(it); this.cambio();
  }
  buscarEnYT(id) { const it = this.items.find(x => x.id === id); if (!it) return; it.forzarYT = true; this.resolver(it); this.cambio(); }
  terminoActual() { this.actual = null; this.cambio(); }
}
