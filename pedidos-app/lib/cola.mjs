// Cola de pedidos: un pedido activo por persona, Sombrero sube al tope, sin repetir canciones recientes.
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
  }

  cargar(e) {
    if (!e) return;
    this.items = (e.items || []).filter(x => x.estado === 'lista').map(x => ({ ...x }));
    this.historial = e.historial || [];
    this.credito = e.credito || {};
    sigId = Math.max(sigId, ...this.items.map(x => x.id + 1), 1);
  }
  guardable() { return { items: this.items, historial: this.historial.slice(-200), credito: this.credito }; }

  cambio() { this.emit('cambio'); }
  aviso(t) { this.emit('aviso', t); }

  // m = { uid, nombre, texto }
  agregar(m, busqueda, fuente) {
    const uid = norm(m.uid) || norm(m.nombre);
    let it = this.items.find(x => x.uid === uid && uid);
    if (it && (this.cfg.unPedidoPorPersona !== false)) {
      if (norm(it.busqueda) === norm(busqueda)) return it;
      it.busqueda = busqueda; it.original = m.texto; it.fuente = fuente; it.video = null; it.error = '';
      this.aviso(`${m.nombre} cambió su pedido: ${busqueda}`);
    } else {
      if (this.items.length >= (this.cfg.colaMaxima || 30)) { this.aviso(`Cola llena, no entró: ${busqueda} (${m.nombre})`); return null; }
      it = { id: sigId++, uid, nombre: m.nombre || m.uid || 'anónimo', original: m.texto, busqueda, fuente, sombrero: false, estado: 'buscando', video: null, error: '', t: Date.now() };
      const c = this.credito[uid];
      if (c && Date.now() - c < (this.cfg.sombreroMinutos || 15) * 60000) { it.sombrero = true; delete this.credito[uid]; }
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

  async resolver(it) {
    it.estado = 'buscando'; it.error = '';
    const pedida = it.busqueda;
    try {
      const v = await this.buscar(pedida);
      if (it.busqueda !== pedida || !this.items.includes(it)) return;     // cambió o lo borraron mientras buscaba
      const min = this.cfg.noRepetirMinutos ?? 60;
      const rep = this.historial.find(h => h.videoId === v.id && Date.now() - h.t < min * 60000)
        || (this.actual && this.actual.video?.id === v.id)
        || this.items.find(x => x !== it && x.video?.id === v.id);
      if (rep) { it.estado = 'error'; it.video = v; it.error = 'ya sonó o ya está en la cola'; this.borrarLuego(it); }
      else { it.estado = 'lista'; it.video = v; }
    } catch (e) {
      if (it.busqueda !== pedida) return;
      it.estado = 'error'; it.error = e.message || String(e); this.borrarLuego(it);
    }
    this.cambio();
  }

  borrarLuego(it) { setTimeout(() => { if (it.estado === 'error') this.quitar(it.id); }, 60000); }

  sombrero(uid, nombre) {
    uid = norm(uid);
    const it = this.items.find(x => x.uid === uid);
    if (it) {
      if (!it.sombrero) { it.sombrero = true; this.ponerEnLugar(it); this.aviso(`🎩 ${nombre} mandó Sombrero: su pedido sube al tope`); this.cambio(); }
    } else {
      this.credito[uid] = Date.now();
      this.aviso(`🎩 ${nombre} mandó Sombrero: su próximo pedido entra al tope`);
      this.cambio();
    }
  }

  quitar(id) { const i = this.items.findIndex(x => x.id === id); if (i >= 0) { this.items.splice(i, 1); this.cambio(); } }
  quitarPos(n) { const it = this.items[n - 1]; if (it) this.quitar(it.id); }
  subir(id) { const i = this.items.findIndex(x => x.id === id); if (i > 0) { const [it] = this.items.splice(i, 1); this.items.unshift(it); this.cambio(); } }
  editar(id, busqueda) { const it = this.items.find(x => x.id === id); if (it && busqueda.trim()) { it.busqueda = busqueda.trim(); it.video = null; this.resolver(it); this.cambio(); } }
  vaciar() { this.items = []; this.cambio(); }

  // saca el siguiente listo para sonar
  siguiente() {
    const i = this.items.findIndex(x => x.estado === 'lista');
    if (i < 0) return null;
    const [it] = this.items.splice(i, 1);
    this.actual = it;
    this.historial.push({ videoId: it.video.id, titulo: it.video.titulo, nombre: it.nombre, t: Date.now() });
    this.cambio();
    return it;
  }
  terminoActual() { this.actual = null; this.cambio(); }
}
