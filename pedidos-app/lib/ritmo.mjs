// Ritmo para el overlay de brasas: cada pedido de YouTube se analiza mientras espera en la cola (uno por vez,
// con prioridad baja). Como la afinación: yt-dlp baja el audio a la MEMORIA → ffmpeg lo decodifica → ritmo.py
// (Demucs + librosa). En el disco solo queda ritmos.json: unos 20 KB de golpes y energía por canción, sin audio.
import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const VERSION = 3;                  // ritmos guardados con otra versión se vuelven a analizar (v2: toms, v3: fills del juego)
const MAX_GUARDADAS = 300;          // ritmos.json no crece sin fin: se olvidan las que hace más tiempo no suenan (~6 MB como mucho)

export class Ritmo {
  constructor(cfg, aqui, aviso) {
    this.cfg = cfg; this.aqui = aqui; this.aviso = aviso;
    this.arch = path.join(aqui, 'ritmos.json');
    try { this.cache = JSON.parse(fs.readFileSync(this.arch, 'utf8')); } catch (e) { this.cache = {}; }
    this.ocupado = false; this.listo = false;
    const venv = path.join(aqui, 'notas-ritmo-demo', '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
    this.python = cfg.python || (fs.existsSync(venv) ? venv : (process.platform === 'win32' ? 'python' : 'python3'));
    if (cfg.ritmo === false) return;
    execFile(this.python, ['-c', 'import librosa'], { windowsHide: true, timeout: 60000 }, e => {
      if (e) aviso('🔥 Brasas sin ritmo: falta librosa. Instálala con: python -m pip install librosa (o pon "python" en config.json)');
      else this.listo = true;
    });
  }

  // al pedirla el overlay (está sonando) se marca como usada: las que se repiten no se olvidan
  de(id) { const r = this.cache[id]; if (r) r.usada = Date.now(); return r || null; }
  estadoDe(id) { const r = this.cache[id]; if (this.midiendo === id) return 'analizando'; return r ? (r.bombo ? 'listo' : r.estado) : null; }

  // Toma el primer pedido sin analizar: la que suena primero, después la cola en orden
  revisar(items) {
    if (!this.listo || this.ocupado || this.esperar?.()) return;   // nunca a la vez que la afinación
    for (const it of items) {
      if (!it || !it.video?.id || it.ritmoFallo) continue;
      const c = this.cache[it.video.id];
      if (c && (c.v || 1) >= VERSION) continue;
      return this.analizar(it);
    }
  }

  analizar(it) {
    this.ocupado = true; this.midiendo = it.video.id;
    const id = it.video.id, seg = (this.cfg.ritmoMinutos || 12) * 60;
    // si la canción ya está en la memoria (es la que suena o la próxima precargada) se usa esa: no se baja dos veces
    const mem = this.enMemoria && this.enMemoria(id);
    const yt = mem ? null : spawn(this.cfg.ytdlp, ['-f', 'bestaudio/best', '-o', '-', '--quiet', '--no-warnings', '--no-part', '--no-playlist', 'https://www.youtube.com/watch?v=' + id],
      { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    let cancelado = false;
    const ff = spawn(this.cfg.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-threads', '1', '-i', 'pipe:0', '-t', String(seg), '-f', 'f32le', '-ac', '2', '-ar', '44100', 'pipe:1'],
      { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    const py = spawn(this.python, [path.join(this.aqui, 'ritmo.py')], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env: { ...process.env, RITMO_HILOS: String(this.cfg.ritmoHilos || 1), RITMO_PAUSA: String(this.cfg.ritmoPausa ?? 1) } });
    const procesos = [yt, ff, py].filter(Boolean);
    for (const p of procesos) { try { os.setPriority(p.pid, os.constants.priority.PRIORITY_LOW); } catch (e) {} p.on('error', () => {}); }   // prioridad mínima: OBS siempre primero
    for (const s of [ff.stdin, py.stdin]) s.on('error', () => {});
    if (mem) {
      // la precarga se descartó a medias (reordenaste la cola): se corta y se vuelve a intentar después
      mem.on('error', () => { cancelado = true; for (const p of procesos) try { p.kill(); } catch (e) {} });
      mem.pipe(ff.stdin);
    } else yt.stdout.pipe(ff.stdin);
    ff.stdout.pipe(py.stdin);
    ff.on('close', () => { if (yt) try { yt.kill(); } catch (e) {} if (mem) mem.destroy(); });
    let out = '', err = '';
    py.stdout.on('data', d => { out += d; });
    py.stderr.on('data', d => { err = (err + d).slice(-1000); });
    const reloj = setTimeout(() => { for (const p of procesos) try { p.kill(); } catch (e) {} }, 300000);
    py.on('close', () => {
      clearTimeout(reloj);
      this.ocupado = false; this.midiendo = null;
      if (cancelado) return this.onCambio && this.onCambio();
      let r = null; try { r = JSON.parse(out.trim().split('\n').pop()); } catch (e) {}
      if (r && r.bombo) {
        r.t = Date.now();
        this.cache[id] = r;
        const ids = Object.keys(this.cache);
        if (ids.length > MAX_GUARDADAS) ids.sort((a, b) => (this.cache[a].usada || this.cache[a].t || 0) - (this.cache[b].usada || this.cache[b].t || 0)).slice(0, ids.length - MAX_GUARDADAS).forEach(k => delete this.cache[k]);
        try { fs.writeFileSync(this.arch, JSON.stringify(this.cache)); } catch (e) {}
        console.log(`🔥 ritmo listo: ${it.video.titulo || id} (${r.separador}, ${r.seg_total} s${mem ? ', de la precarga' : ''})`);
      } else {
        it.ritmoFallo = true;
        console.log(`🔥 no pude analizar el ritmo de ${it.video.titulo || id}: ${(r && (r.error || r.estado)) || err.trim().split('\n').pop() || 'sin respuesta'}`);
      }
      this.onCambio && this.onCambio();
    });
  }
}
