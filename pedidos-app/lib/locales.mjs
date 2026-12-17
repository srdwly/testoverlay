// Pistas propias en una carpeta (por defecto D:\Discos mp3, solo la raíz): para los pedidos de DISCO
// se usa primero la versión "sin guitarra", después la "corto"; si no hay ninguna, se busca en YouTube.
// Se reconoce por el nombre del archivo: "Ronisch - Ibeliz sin guitarra.mp3", "Juana corto.mp3", "Enlace Leny corto.mp3"…
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { words, STOP } from './repertorio.mjs';

const AUDIO = /\.(mp3|wav|m4a|flac|ogg|aac)$/i;
const TIPOS = [{ re: /\bsin\s+guitarra\b/i, tipo: 'sin guitarra', prio: 1 }, { re: /\bcorto\b/i, tipo: 'corto', prio: 2 }];

export class Locales {
  constructor(cfg, aviso) {
    this.cfg = cfg; this.aviso = aviso; this.archivos = []; this.dur = {};
    this.carpeta = cfg.carpetaLocal || '';
    this.estilos = (cfg.estilosLocales || []).map(s => String(s).toLowerCase());
    this.escanear();
    setInterval(() => this.escanear(), 5 * 60000);
  }
  activo(style) { return !!this.carpeta && this.estilos.includes(style) && this.archivos.length > 0; }

  escanear(aMano) {
    if (!this.carpeta) { if (aMano) this.aviso('💿 No hay carpeta de pistas ("carpetaLocal" en config.json)'); return; }
    let nombres = [];
    try { nombres = fs.readdirSync(this.carpeta, { withFileTypes: true }).filter(d => d.isFile() && AUDIO.test(d.name)).map(d => d.name); }
    catch (e) { if (aMano || !this.avisado) { this.avisado = true; this.aviso(`💿 No pude leer la carpeta de pistas "${this.carpeta}" (cámbiala en "carpetaLocal" de config.json)`); } return; }
    const antes = this.archivos.length;
    this.archivos = nombres.map(n => {
      const base = n.replace(AUDIO, '');
      const t = TIPOS.find(x => x.re.test(base));
      if (!t) return null;
      const copia = new RegExp(t.re.source + '\\s+\\d+$', 'i').test(base);   // "Julieta sin guitarra 1" = copia
      const resto = (copia ? base.replace(/\s+\d+$/, '') : base).replace(t.re, ' ');
      return { nombre: n, ruta: path.join(this.carpeta, n), tipo: t.tipo, prio: t.prio, copia, w: words(resto).filter(x => !STOP.has(x)) };
    }).filter(Boolean);
    for (const a of this.archivos) this.duracion(a);
    if (aMano || (!antes && this.archivos.length)) this.aviso(`💿 Pistas propias: ${this.archivos.length} (sin guitarra / corto) en ${this.carpeta}`);
    if (this.alCambiar) this.alCambiar();
  }

  duracion(a) {
    if (this.dur[a.ruta] != null) return;
    this.dur[a.ruta] = 0;
    execFile(this.cfg.ffmpeg, ['-hide_banner', '-i', a.ruta], { windowsHide: true }, (e, out, err) => {
      const m = String(err).match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
      if (m) this.dur[a.ruta] = Math.round(+m[1] * 3600 + +m[2] * 60 + +m[3]);
    });
  }

  // Versiones propias de una canción del repertorio, de mejor a peor
  versiones(ref) {
    if (!ref || !this.activo(ref.style)) return [];
    const tw = words(ref.title.replace(/\(.*?\)/g, ' ')).filter(x => !STOP.has(x));
    const bw = new Set(ref.band.split(' / ').flatMap(b => words(b)));
    if (!tw.length) return [];
    return this.archivos.filter(a => {
      if (!tw.every(w => a.w.includes(w))) return false;                 // tiene todas las palabras del título
      return a.w.every(w => tw.includes(w) || bw.has(w));                // y lo demás es la banda (o nada)
    }).sort((x, y) => x.prio - y.prio || x.copia - y.copia || x.nombre.length - y.nombre.length)
      .filter((a, i, l) => !a.copia || !l.some(o => o !== a && !o.copia && o.tipo === a.tipo))   // "… 1" = copia repetida
      .map(a => ({ id: 'local:' + a.nombre, titulo: a.nombre.replace(AUDIO, ''), duracion: this.dur[a.ruta] || 0, ruta: a.ruta, tipo: a.tipo }));
  }
}
