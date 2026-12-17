// Reproductor: yt-dlp baja el audio comprimido a la MEMORIA (nunca al disco) → ffmpeg lo decodifica
// (iguala volumen + cambia el tono) → pestaña del panel. El tono se puede cambiar mientras suena.
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import fs from 'node:fs';
import { PassThrough } from 'node:stream';

const ADELANTO_S = 0.08;                 // cuánto se adelanta el envío al reloj (colchón para la pestaña)

export class Reproductor extends EventEmitter {
  constructor(cfg, emisor) {
    super();
    this.cfg = cfg; this.emisor = emisor;
    this.sr = cfg.frecuencia; this.ch = 2;
    this.vol = cfg.volumen; this.pausado = false;
    this.actual = null; this.descarga = null; this.precarga = null;
    this.reloj = setInterval(() => this.tick(), 10);
    // ffmpeg lee el audio desde aquí (http local): así su entrada estándar queda libre para cambiar el tono en vivo
    this.srv = http.createServer((req, res) => this.servir(req, res));
    this.srvListo = new Promise(ok => this.srv.listen(0, '127.0.0.1', ok));
  }

  get sonando() { return !!this.actual; }
  get posicion() { return this.actual ? this.actual.enviados / this.sr : 0; }
  // colchón de audio ya decodificado: chico si se puede cambiar el tono en vivo (para que el cambio se oiga al toque)
  get maxBuf() { return this.cfg.rubberband ? 0.3 : 8; }
  get minBuf() { return this.cfg.rubberband ? 0.15 : 4; }

  // ---------- descarga a memoria ----------
  bajar(item) {
    const d = { id: item.video.id, trozos: [], fin: false, error: '', oyentes: new Set() };
    if (item.video.ruta) {                               // pista propia de la carpeta: se lee del disco a la memoria
      const st = fs.createReadStream(item.video.ruta);
      d.yt = { kill: () => st.destroy() };
      st.on('data', c => { d.trozos.push(c); for (const r of d.oyentes) r.write(c); });
      st.on('error', e => { d.error = 'no pude leer ' + item.video.ruta + ' (' + e.message + ')'; });
      st.on('close', () => { d.fin = true; for (const r of d.oyentes) r.end(); d.oyentes.clear(); });
      return d;
    }
    const url = 'https://www.youtube.com/watch?v=' + item.video.id;
    d.yt = spawn(this.cfg.ytdlp, ['-f', 'bestaudio/best', '-o', '-', '--quiet', '--no-warnings', '--no-part', '--no-playlist', url],
      { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    d.yt.stdout.on('data', c => { d.trozos.push(c); for (const r of d.oyentes) r.write(c); });
    d.yt.stderr.on('data', t => { d.error = (d.error + t).slice(-2000); });
    d.yt.on('error', e => { d.error = 'no encuentro yt-dlp (' + e.message + ')'; });
    d.yt.on('close', () => { d.fin = true; for (const r of d.oyentes) r.end(); d.oyentes.clear(); });
    return d;
  }
  // Baja a memoria la próxima canción mientras suena la actual, para que el cambio sea casi inmediato.
  // Solo guarda UNA: si la próxima cambia (reordenaste la cola), descarta la anterior.
  precargar(item) {
    const id = item?.video?.id || null;
    if (this.precarga && this.precarga.id === id) return;
    this.soltar(this.precarga); this.precarga = null;
    if (!id || this.descarga?.id === id) return;
    this.precarga = this.bajar(item);
  }
  soltar(d) {
    if (!d) return;
    try { d.yt.kill(); } catch (e) {}
    for (const r of d.oyentes) try { r.soltada ? r.destroy(new Error('soltada')) : r.end(); } catch (e) {}
    d.trozos = [];                         // se libera la memoria
  }
  // El audio comprimido de un video que ya está en la memoria (sonando o precargado), para analizarlo
  // sin bajarlo otra vez. Si la precarga se descarta a medias, el flujo termina con error 'soltada'.
  enMemoria(id) {
    const d = [this.descarga, this.precarga].find(x => x && x.id === id && !x.error && (x.trozos.length || !x.fin));
    if (!d) return null;
    const s = new PassThrough();
    s.soltada = true;
    for (const c of d.trozos) s.write(c);
    if (d.fin) s.end();
    else { d.oyentes.add(s); s.on('close', () => d.oyentes.delete(s)); }
    return s;
  }
  get precargada() { const p = this.precarga; return p ? { id: p.id, lista: p.fin && !p.error, kb: Math.round(p.trozos.reduce((a, c) => a + c.length, 0) / 1024) } : null; }

  servir(req, res) {
    const d = this.descarga;
    if (!d || req.url !== '/' + encodeURIComponent(d.id)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
    for (const c of d.trozos) res.write(c);
    if (d.fin) return res.end();
    d.oyentes.add(res);
    res.on('close', () => d.oyentes.delete(res));
  }

  // ---------- tono ----------
  razon(cents) { return Math.pow(2, (cents || 0) / 1200); }
  filtros(item) {
    const f = [];
    if (this.cfg.normalizar) f.push('loudnorm=I=-16:TP=-1.5:LRA=11');
    const r = this.razon(item.cents);
    if (this.cfg.rubberband) f.push(`rubberband=pitch=${r.toFixed(6)}:pitchq=quality`);   // va al final: el cambio en vivo se oye sin demora
    else if (item.cents) f.push(`aresample=${this.sr}`, `asetrate=${Math.round(this.sr * r)}`, `aresample=${this.sr}`, `atempo=${(1 / r).toFixed(6)}`);
    return f;
  }

  cambiarTono(cents) {
    const a = this.actual;
    if (!a) return;
    a.item.cents = cents;
    clearTimeout(this.tonoT);
    this.tonoT = setTimeout(() => {
      if (this.actual !== a) return;
      if (this.cfg.rubberband) {
        // comando en vivo a ffmpeg: tecla "c" y luego "<filtro> <tiempo> <comando> <valor>"
        try { a.ff.stdin.write('c'); setTimeout(() => { try { a.ff.stdin.write(`rubberband -1 pitch ${this.razon(cents).toFixed(6)}\n`); } catch (e) {} }, 30); } catch (e) {}
      } else this.decodificar(a.item, this.posicion);       // sin rubberband: se reinicia desde el mismo punto (corte breve)
    }, 80);
  }

  // ---------- reproducción ----------
  async tocar(item) {
    this.detener(false);
    await this.srvListo;
    if (this.precarga && this.precarga.id === item.video.id && !(this.precarga.fin && !this.precarga.trozos.length)) {
      this.descarga = this.precarga; this.precarga = null;            // ya estaba bajada (o bajando): arranca al toque
    } else this.descarga = this.bajar(item);
    this.decodificar(item, 0);
    this.emit('empieza', item);
  }

  decodificar(item, desde) {
    const previo = this.actual;
    if (previo) this.matar(previo, false);
    const url = `http://127.0.0.1:${this.srv.address().port}/${encodeURIComponent(item.video.id)}`;
    const f = this.filtros(item);
    const ff = spawn(this.cfg.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-stdin',
      ...(desde > 0 ? ['-ss', desde.toFixed(2)] : []), '-i', url,    // -ss antes de -i: salta sin pasar lo anterior por los filtros (rápido)
      ...(f.length ? ['-af', f.join(',')] : []),
      '-f', 'f32le', '-ac', '2', '-ar', String(this.sr), 'pipe:1'], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    ff.stdin.on('error', () => {});
    let errTxt = '';
    ff.stderr.on('data', d => { errTxt = (errTxt + d).slice(-2000); });

    const a = this.actual = { item, ff, cola: [], enCola: 0, resto: null, fin: false, enviados: Math.round(desde * this.sr), inicio: 0, base: 0, fade: null, gain: 0 };
    ff.stdout.on('data', chunk => {
      if (this.actual !== a) return;
      if (a.resto) { chunk = Buffer.concat([a.resto, chunk]); a.resto = null; }
      const util = chunk.length - (chunk.length % 8);
      if (util < chunk.length) a.resto = chunk.subarray(util);
      if (!util) return;
      const fl = new Float32Array(util / 4);
      Buffer.from(fl.buffer).set(chunk.subarray(0, util));
      a.cola.push(fl); a.enCola += fl.length / 2;
      if (a.enCola > this.maxBuf * this.sr) ff.stdout.pause();
    });
    ff.on('close', () => {
      if (this.actual !== a) return;
      a.fin = true;
      if (!a.enCola && a.enviados <= Math.round(desde * this.sr)) {
        const err = (this.descarga?.error || errTxt).trim().split('\n').pop() || 'no se pudo reproducir';
        this.emit('error', item, err); this.terminar(a);
      }
    });
    ff.on('error', e => { if (this.actual === a) { this.emit('error', item, 'no encuentro ffmpeg (' + e.message + ')'); this.terminar(a); } });
    a.fade = { desde: 0, hasta: 1, dur: (desde > 0 ? 0.15 : 0.4) * this.sr, n: 0 };
    if (desde > 0) this.emit('estado');
  }

  tick() {
    const a = this.actual;
    if (!a || this.pausado) return;
    const ahora = performance.now() / 1000;
    if (!a.inicio || !a.enCola) { a.inicio = ahora; a.base = a.enviados; }
    if (!a.enCola) { if (a.fin) this.terminar(a); else if (a.ff.stdout.isPaused()) a.ff.stdout.resume(); return; }
    const debe = Math.floor((ahora - a.inicio + ADELANTO_S) * this.sr) + a.base;
    let falta = debe - a.enviados;
    if (falta <= 0) return;
    falta = Math.min(falta, Math.floor(0.25 * this.sr));
    const salida = new Float32Array(falta * 2);
    let o = 0;
    while (o < salida.length && a.cola.length) {
      const c = a.cola[0];
      const n = Math.min(c.length, salida.length - o);
      salida.set(c.subarray(0, n), o); o += n;
      if (n === c.length) a.cola.shift(); else a.cola[0] = c.subarray(n);
    }
    const frames = o / 2;
    a.enCola -= frames;
    for (let i = 0; i < frames; i++) {
      let g;
      if (a.fade) {
        const fd = a.fade;
        g = fd.desde + (fd.hasta - fd.desde) * Math.min(1, fd.n / fd.dur); fd.n++;
        if (fd.n >= fd.dur) { a.gain = fd.hasta; const cb = fd.alTerminar; a.fade = null; if (cb) { cb(); return; } }
      } else g = a.gain;
      const v = g * this.vol;
      salida[i * 2] *= v; salida[i * 2 + 1] *= v;
    }
    this.emisor.enviar(frames === falta ? salida : salida.subarray(0, frames * 2));
    a.enviados += frames;
    if (a.enCola < this.minBuf * this.sr && a.ff.stdout.isPaused()) a.ff.stdout.resume();
  }

  // Retroceder / adelantar: se vuelve a decodificar desde el punto nuevo (el audio ya está en memoria)
  mover(seg) {
    const a = this.actual; if (!a || a.fade?.alTerminar) return;
    const dur = a.item.video?.duracion || 0;
    let t = Math.max(0, this.posicion + seg);
    if (dur && t > dur - 2) t = Math.max(0, dur - 2);
    this.decodificar(a.item, t);
    if (this.pausado) this.actual.inicio = 0;
  }

  pausar(si) { this.pausado = si; if (!si && this.actual) this.actual.inicio = 0; this.emit('estado'); }

  saltar() {
    const a = this.actual;
    if (!a) return;
    if (this.pausado || a.fade?.alTerminar) return this.terminar(a);
    a.fade = { desde: a.gain || 1, hasta: 0, dur: 0.5 * this.sr, n: 0, alTerminar: () => this.terminar(a) };
  }

  terminar(a) {
    if (this.actual !== a) return;
    this.matar(a, true); this.actual = null;
    this.emit('termina', a.item);
  }

  detener(avisar = true) { const a = this.actual; if (!a) return; this.matar(a, true); this.actual = null; if (avisar) this.emit('termina', a.item); }

  matar(a, tambienDescarga) {
    try { a.ff.kill(); } catch (e) {}
    a.cola = []; a.enCola = 0;
    if (tambienDescarga && this.descarga) {
      const d = this.descarga; this.descarga = null;
      this.soltar(d);
    }
  }

  cerrar() { clearInterval(this.reloj); this.detener(false); this.soltar(this.precarga); try { this.srv.close(); } catch (e) {} }
}
