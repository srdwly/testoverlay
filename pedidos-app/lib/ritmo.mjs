// Ritmo para el overlay de brasas: cada pedido de YouTube se analiza mientras espera en la cola (uno por vez,
// con prioridad baja). Como la afinación: yt-dlp baja el audio a la MEMORIA → ffmpeg lo decodifica → ritmo.py
// (Demucs + librosa). En el disco solo queda ritmos.json: unos 20 KB de golpes y energía por canción, sin audio.
import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const VERSION = 3;                  // ritmos guardados con otra versión se vuelven a analizar (v2: toms, v3: fills del juego)
// Cada canción se guarda en su propio archivo en la carpeta ritmos/ (unos 20 KB, sin audio), sin límite:
// nunca se borra una canción, aunque no suene hace tiempo. 1000 canciones ≈ 20 MB.

export class Ritmo {
  constructor(cfg, aqui, aviso) {
    this.cfg = cfg; this.aqui = aqui; this.aviso = aviso;
    this.dir = path.join(aqui, 'ritmos');
    try { fs.mkdirSync(this.dir, { recursive: true }); } catch (e) {}
    this.cache = {};                  // las que ya se leyeron del disco
    this.faltan = new Set();          // las que no están (para no buscarlas en el disco a cada rato)
    this.migrar(path.join(aqui, 'ritmos.json'));
    this.ocupado = false; this.listo = false;
    const venv = path.join(aqui, 'notas-ritmo-demo', '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
    this.python = cfg.python || (fs.existsSync(venv) ? venv : (process.platform === 'win32' ? 'python' : 'python3'));
    if (cfg.ritmo === false) return;
    execFile(this.python, ['-c', 'import librosa'], { windowsHide: true, timeout: 60000 }, e => {
      if (e) aviso('🔥 Brasas sin ritmo: falta librosa. Instálala con: python -m pip install librosa (o pon "python" en config.json)');
      else this.listo = true;
    });
  }

  archivo(id) { return path.join(this.dir, encodeURIComponent(id).replace(/\*/g, '%2A') + '.json'); }
  // lee del disco la primera vez que se necesita (y después queda en memoria)
  leer(id) {
    if (id in this.cache) return this.cache[id];
    if (this.faltan.has(id)) return null;
    let r = null; try { r = JSON.parse(fs.readFileSync(this.archivo(id), 'utf8')); } catch (e) {}
    if (r) this.cache[id] = r; else this.faltan.add(id);
    return r;
  }
  guardar(id, r) {
    this.cache[id] = r; this.faltan.delete(id);
    try { fs.writeFileSync(this.archivo(id), JSON.stringify(r)); } catch (e) { console.log('🔥 no pude guardar el ritmo:', e.message); }
  }
  // el ritmos.json de antes (un solo archivo, máx. 300): se pasa a la carpeta y queda como ritmos-anterior.json
  migrar(viejo) {
    if (!fs.existsSync(viejo)) return;
    try {
      const todo = JSON.parse(fs.readFileSync(viejo, 'utf8')); let n = 0;
      for (const [id, r] of Object.entries(todo)) if (r && !fs.existsSync(this.archivo(id))) { fs.writeFileSync(this.archivo(id), JSON.stringify(r)); n++; }
      fs.renameSync(viejo, path.join(path.dirname(viejo), 'ritmos-anterior.json'));
      console.log(`🔥 ${n} ritmos pasados de ritmos.json a la carpeta ritmos/`);
    } catch (e) { console.log('🔥 no pude pasar ritmos.json a la carpeta ritmos/:', e.message); }
  }

  de(id) { return this.leer(id); }
  estadoDe(id) { const r = this.leer(id); if (this.midiendo === id) return 'analizando'; return r ? (r.bombo ? 'listo' : r.estado) : null; }

  // Toma la primera versión sin analizar: la que suena, después la cola en orden; cuando todas las elegidas
  // están listas, las otras versiones de cada pedido (tu "corto"/"sin guitarra" o la de YouTube), por si cambias
  revisar(videos) {
    if (!this.listo || this.ocupado || this.esperar?.()) return;   // nunca a la vez que la afinación
    this.fallos ||= new Map();
    for (const v of videos) {
      if (!v || !v.id || Date.now() - (this.fallos.get(v.id) || 0) < 600000) continue;   // si falló, reintenta en 10 min
      const c = this.leer(v.id);
      if (c && (c.v || 1) >= VERSION) continue;
      return this.analizar(v);
    }
  }

  analizar(video) {
    const it = { video };
    this.ocupado = true; this.midiendo = video.id;
    const id = video.id, seg = (this.cfg.ritmoMinutos || 12) * 60;
    const local = video.ruta;          // pista propia: ffmpeg la lee directo del disco
    // si la canción ya está en la memoria (es la que suena o la próxima precargada) se usa esa: no se baja dos veces
    const mem = this.enMemoria && this.enMemoria(id);
    const yt = (mem || local) ? null : spawn(this.cfg.ytdlp, ['-f', 'bestaudio/best', '-o', '-', '--quiet', '--no-warnings', '--no-part', '--no-playlist', 'https://www.youtube.com/watch?v=' + id],
      { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    let cancelado = false;
    const ff = spawn(this.cfg.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-threads', '1', '-i', local && !mem ? local : 'pipe:0', '-t', String(seg), '-f', 'f32le', '-ac', '2', '-ar', '44100', 'pipe:1'],
      { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    const py = spawn(this.python, [path.join(this.aqui, 'ritmo.py')], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env: { ...process.env, RITMO_HILOS: String(this.cfg.ritmoHilos || 1), RITMO_PAUSA: String(this.cfg.ritmoPausa ?? 1) } });
    const procesos = [yt, ff, py].filter(Boolean);
    for (const p of procesos) { try { os.setPriority(p.pid, os.constants.priority.PRIORITY_LOW); } catch (e) {} p.on('error', () => {}); }   // prioridad mínima: OBS siempre primero
    for (const s of [ff.stdin, py.stdin]) s.on('error', () => {});
    if (local && !mem) ff.stdin.end();
    if (mem) {
      // la precarga se descartó a medias (reordenaste la cola): se corta y se vuelve a intentar después
      mem.on('error', () => { cancelado = true; for (const p of procesos) try { p.kill(); } catch (e) {} });
      mem.pipe(ff.stdin);
    } else if (yt) yt.stdout.pipe(ff.stdin);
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
        this.guardar(id, r);
        console.log(`🔥 ritmo listo: ${it.video.titulo || id} (${r.separador}, ${r.seg_total} s${mem ? ', de la precarga' : ''})`);
      } else {
        this.fallos.set(id, Date.now());
        console.log(`🔥 no pude analizar el ritmo de ${it.video.titulo || id}: ${(r && (r.error || r.estado)) || err.trim().split('\n').pop() || 'sin respuesta'}`);
      }
      this.onCambio && this.onCambio();
    });
  }
}
