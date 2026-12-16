// Reproductor: yt-dlp baja el audio en streaming → ffmpeg lo decodifica en memoria → ReaStream.
// No se escribe nada en el disco.
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';

const MAX_BUF_S = 12, MIN_BUF_S = 6;     // cuánto audio decodificado se guarda en memoria
const ADELANTO_S = 0.08;                 // cuánto se adelanta el envío al reloj (colchón)

export class Reproductor extends EventEmitter {
  constructor(cfg, emisor) {
    super();
    this.cfg = cfg; this.emisor = emisor;
    this.sr = cfg.reastream.frecuencia; this.ch = 2;
    this.vol = cfg.volumen; this.pausado = false;
    this.actual = null;
    this.reloj = setInterval(() => this.tick(), 5);
  }

  get sonando() { return !!this.actual; }
  get posicion() { return this.actual ? this.actual.enviados / this.sr : 0; }

  tocar(item) {
    this.detener(false);
    const url = 'https://www.youtube.com/watch?v=' + item.video.id;
    const yt = spawn(this.cfg.ytdlp, ['-f', 'bestaudio/best', '-o', '-', '--quiet', '--no-warnings', '--no-part', '--no-playlist', url],
      { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    const filtros = this.cfg.normalizar ? ['-af', 'loudnorm=I=-16:TP=-1.5:LRA=11'] : [];
    const ff = spawn(this.cfg.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', ...filtros,
      '-f', 'f32le', '-ac', '2', '-ar', String(this.sr), 'pipe:1'], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    yt.stdout.pipe(ff.stdin);
    ff.stdin.on('error', () => {});
    yt.stdout.on('error', () => {});
    let errTxt = '';
    yt.stderr.on('data', d => { errTxt += d; if (errTxt.length > 4000) errTxt = errTxt.slice(-4000); });
    ff.stderr.on('data', d => { errTxt += d; if (errTxt.length > 4000) errTxt = errTxt.slice(-4000); });

    const a = this.actual = { item, yt, ff, cola: [], enCola: 0, resto: null, fin: false, enviados: 0, inicio: 0, base: 0, fade: null, gain: 0 };
    ff.stdout.on('data', chunk => {
      if (this.actual !== a) return;
      if (a.resto) { chunk = Buffer.concat([a.resto, chunk]); a.resto = null; }
      const util = chunk.length - (chunk.length % 8);
      if (util < chunk.length) a.resto = chunk.subarray(util);
      if (!util) return;
      const f = new Float32Array(util / 4);
      Buffer.from(f.buffer).set(chunk.subarray(0, util));
      a.cola.push(f); a.enCola += f.length / 2;
      if (a.enCola > MAX_BUF_S * this.sr) ff.stdout.pause();
    });
    ff.on('close', code => {
      if (this.actual !== a) return;
      a.fin = true;
      if (code && !a.enviados && !a.enCola) { this.emit('error', item, (errTxt.trim().split('\n').pop() || 'no se pudo reproducir')); this.terminar(a); }
    });
    yt.on('error', e => { if (this.actual === a) { this.emit('error', item, 'no encuentro yt-dlp (' + e.message + ')'); this.terminar(a); } });
    ff.on('error', e => { if (this.actual === a) { this.emit('error', item, 'no encuentro ffmpeg (' + e.message + ')'); this.terminar(a); } });
    // fade in cortito para que no entre de golpe
    a.fade = { desde: 0, hasta: 1, dur: 0.4 * this.sr, n: 0 };
    this.emit('empieza', item);
  }

  tick() {
    const a = this.actual;
    if (!a || this.pausado) return;
    const ahora = performance.now() / 1000;
    if (!a.inicio || !a.enCola) { a.inicio = ahora; a.base = a.enviados; }   // arranque o se vació el colchón: reinicia el reloj
    if (!a.enCola) { if (a.fin) this.terminar(a); return; }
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
    // volumen + fundidos
    for (let i = 0; i < frames; i++) {
      let g = 1;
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
    if (a.enCola < MIN_BUF_S * this.sr && a.ff.stdout.isPaused()) a.ff.stdout.resume();
  }

  pausar(si) { this.pausado = si; if (!si && this.actual) this.actual.inicio = 0; this.emit('estado'); }

  // saltar con fundido de salida corto
  saltar() {
    const a = this.actual;
    if (!a) return;
    if (this.pausado || a.fade?.alTerminar) return this.terminar(a);
    a.fade = { desde: a.gain || 1, hasta: 0, dur: 0.5 * this.sr, n: 0, alTerminar: () => this.terminar(a) };
  }

  terminar(a) {
    if (this.actual !== a) return;
    this.matar(a); this.actual = null;
    this.emit('termina', a.item);
  }

  detener(avisar = true) { const a = this.actual; if (!a) return; this.matar(a); this.actual = null; if (avisar) this.emit('termina', a.item); }

  matar(a) {
    try { a.yt.stdout.unpipe(); } catch (e) {}
    try { a.yt.kill(); } catch (e) {}
    try { a.ff.kill(); } catch (e) {}
    a.cola = []; a.enCola = 0;
  }

  cerrar() { clearInterval(this.reloj); this.detener(false); }
}
