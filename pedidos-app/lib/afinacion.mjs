// Mide la afinación (cuánto se aparta de La = 440) de los pedidos de YouTube mientras esperan en la cola.
// Uno por vez y con prioridad baja, para no competir con OBS. Usa Python + librosa (afinacion.py).
// yt-dlp baja el audio a la memoria → ffmpeg lo pasa a mono 22050 Hz (solo los primeros N segundos) → afinacion.py
import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export class Afinacion {
  constructor(cfg, aqui, aviso) {
    this.cfg = cfg; this.aqui = aqui; this.aviso = aviso;
    this.arch = path.join(aqui, 'afinaciones.json');
    try { this.cache = JSON.parse(fs.readFileSync(this.arch, 'utf8')); } catch (e) { this.cache = {}; }
    this.ocupado = false; this.listo = false;
    const venv = path.join(aqui, 'notas-ritmo-demo', '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
    this.python = cfg.python || (fs.existsSync(venv) ? venv : (process.platform === 'win32' ? 'python' : 'python3'));
    if (cfg.afinacion === false) return;
    execFile(this.python, ['-c', 'import librosa'], { windowsHide: true, timeout: 60000 }, e => {
      if (e) aviso('🎼 Afinación apagada: falta librosa. Instálala con: python -m pip install librosa (o pon "python" en config.json)');
      else this.listo = true;
    });
  }

  de(id) { return this.cache[id] || null; }

  // Toma el próximo pedido sin medir (la que suena primero, después la cola en orden)
  revisar(items) {
    if (!this.listo || this.ocupado || this.esperar?.()) return;   // nunca a la vez que el ritmo
    for (const it of items) {
      if (!it || !it.video?.id) continue;
      const c = this.cache[it.video.id];
      if (c) { if (it.afin !== c) it.afin = c; continue; }
      if (it.afinFallo) continue;
      return this.medir(it);
    }
  }

  medir(it) {
    this.ocupado = true;
    it.afin = { estado: 'midiendo' };
    const id = it.video.id, seg = this.cfg.afinacionSegundos || 120;
    const local = it.video.ruta;                     // pista propia: ffmpeg la lee directo del disco
    const yt = local ? spawn(process.execPath, ['-e', ''], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }) : spawn(this.cfg.ytdlp, ['-f', 'bestaudio/best', '-o', '-', '--quiet', '--no-warnings', '--no-part', '--no-playlist', 'https://www.youtube.com/watch?v=' + id],
      { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    const ff = spawn(this.cfg.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-threads', '1', '-i', local || 'pipe:0', '-t', String(seg), '-f', 'f32le', '-ac', '1', '-ar', '22050', 'pipe:1'],
      { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    const py = spawn(this.python, [path.join(this.aqui, 'afinacion.py')], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env: { ...process.env, RITMO_HILOS: String(this.cfg.ritmoHilos || 1) } });
    for (const p of [yt, ff, py]) { try { os.setPriority(p.pid, os.constants.priority.PRIORITY_LOW); } catch (e) {} p.on('error', () => {}); }
    for (const s of [ff.stdin, py.stdin]) s.on('error', () => {});
    if (local) ff.stdin.end(); else yt.stdout.pipe(ff.stdin);
    ff.stdout.pipe(py.stdin);
    ff.on('close', () => { try { yt.kill(); } catch (e) {} });
    let out = '';
    py.stdout.on('data', d => { out += d; });
    const reloj = setTimeout(() => { for (const p of [yt, ff, py]) try { p.kill(); } catch (e) {} }, 240000);
    py.on('close', () => {
      clearTimeout(reloj);
      this.ocupado = false;
      let r = null; try { r = JSON.parse(out.trim().split('\n').pop()); } catch (e) {}
      if (r && r.cents != null) {
        r.t = Date.now();
        this.cache[id] = r; it.afin = r;
        try { fs.writeFileSync(this.arch, JSON.stringify(this.cache)); } catch (e) {}
      } else { it.afinFallo = true; it.afin = { estado: (r && r.estado) || 'no se pudo medir' }; }
      this.onCambio && this.onCambio();
    });
  }
}
