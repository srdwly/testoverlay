// Búsqueda en YouTube con yt-dlp (sin clave de API). Devuelve el primer video que sirve.
import { execFile } from 'node:child_process';

const MALOS = /\b(1|una|2|dos)\s*(hora|horas|hour|hours)\b|\bmix\b|\bmegamix\b|\benganchad|\bfull album\b|\b[áa]lbum completo\b|\bkaraoke\b|\bplaylist\b|\blo mejor de\b|\bgrandes [ée]xitos\b|\bremix(es)?\b|\btutorial\b|\bc[óo]mo tocar\b|\bcover\b|\breacci[óo]n\b|\breaction\b/i;

export function buscar(cfg, consulta) {
  return new Promise((ok, mal) => {
    const args = ['--flat-playlist', '--no-warnings', '--print', '%(id)s\t%(duration)s\t%(title)s\t%(channel)s', `ytsearch6:${consulta}`];
    execFile(cfg.ytdlp, args, { timeout: 25000, windowsHide: true, maxBuffer: 1 << 20 }, (err, out, errOut) => {
      if (err && !out) return mal(new Error(err.code === 'ENOENT' ? 'no encuentro yt-dlp' : (String(errOut).trim().split('\n').pop() || err.message)));
      const res = String(out).trim().split('\n').filter(Boolean).map(l => {
        const [id, dur, titulo, canal] = l.split('\t');
        return { id, duracion: Math.round(+dur) || 0, titulo: titulo || '', canal: canal || '' };
      }).filter(v => v.id && v.id.length === 11);
      const pideMalo = MALOS.test(consulta);   // si la persona pidió "mix" o "en vivo", se le respeta
      const max = (cfg.minutosMaximos ?? 20) * 60;   // ("duracionMaxima" viejo de config.json ya no se usa)
      const bueno = res.find(v => v.duracion >= 60 && v.duracion <= max && (pideMalo || !MALOS.test(v.titulo)))
        || res.find(v => v.duracion > 0 && v.duracion <= max);
      if (!bueno) return mal(new Error(res.length ? `ninguno dura menos de ${Math.round(max / 60)} min` : 'sin resultados'));
      ok(bueno);
    });
  });
}
