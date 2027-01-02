// Detector de pedidos de canciones en el chat.
// Modo "ia": junta los mensajes cada pocos segundos y le pregunta a Claude Haiku cuáles son pedidos.
// Modo "reglas" (o si la IA falla / no hay clave): frases como "pon …", "toca …", "!cancion …".
import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';

const COMANDO = /^\s*[!¡]\s*(canci[oó]n|cancion|tema|pedido|musica|música)\s*[:\-]?\s*(.{2,})$/i;
const FRASE = /^\s*(?:porfa\s+|por favor\s+)?(?:pon|ponga|ponme|pone|pon[eé]|toca|toc[aá]|toque|t[oó]came|quiero escuchar|quiero o[ií]r|pasa|p[aá]same|canta|c[aá]ntame|cante)\s+(?:la\s+(?:de|canci[oó]n|que dice)\s+|el tema\s+|algo de\s+|una de\s+)?(.{3,})$/i;
const NO_PEDIDO = /^(hola|buenas|saludos|gracias|jaja|te quiero|bendiciones)\b/i;

export function porComando(texto) {
  const m = texto.match(COMANDO);
  return m ? limpiar(m[2]) : null;
}
export function porReglas(texto) {
  const c = porComando(texto); if (c) return c;
  if (NO_PEDIDO.test(texto)) return null;
  const m = texto.match(FRASE);
  return m ? limpiar(m[1]) : null;
}
function limpiar(s) { return s.replace(/\b(porfa|por favor|plis|pls|please)\b/gi, '').replace(/[🙏❤️♥️😍🥰🎸🎶🎵✨!¡?¿]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 120); }

const Esquema = z.object({
  pedidos: z.array(z.object({
    i: z.number().int().describe('número del mensaje'),
    busqueda: z.string().describe('texto para buscar en YouTube: "artista - canción" si estás seguro; si no, las palabras de la persona'),
    seguro: z.boolean().describe('true si reconoces la canción con certeza'),
  })),
});

function sistema(catalogo) {
  return `Lees el chat de un live de TikTok de Rodrigo, guitarrista boliviano. El público es de Bolivia, mayormente de más de 35 años.
Tu tarea: encontrar los mensajes donde alguien PIDE una canción o un artista para escuchar o que se toque.
Ejemplos de pedidos: "pon lamento bolibiano", "toca algo de los kjarcas plis", "la de sandro que dice rosa rosa", "!cancion ojitos lindos", "quiero escuchar soda stereo".
NO son pedidos: saludos, halagos ("qué lindo tocas"), recuerdos ("esa canción me recuerda a mi papá"), comentarios sobre la canción que ya suena, preguntas generales, aplausos, agradecimientos ("gracias", "muchas gracias profe"), aunque exista una canción con ese nombre: solo es pedido si piden que la toquen o la nombran con su artista.
Para cada pedido arma una búsqueda de YouTube:
- Corrige ortografía y, si reconoces la canción con certeza, escribe "Artista - Título".
- Si pidieron solo un artista, pon el artista y una canción muy conocida suya solo si estás seguro; si no, solo el artista.
- Si NO estás seguro (bandas locales, títulos raros), NO inventes: usa las palabras de la persona corregidas, sin cambiar el sentido.
- Nunca cambies una banda boliviana o local por otra más famosa.${catalogo.length ? `
Bandas y canciones locales que el público suele pedir (úsalas tal cual si coinciden):
${catalogo.map(x => '- ' + x).join('\n')}` : ''}
Si ningún mensaje es un pedido, devuelve una lista vacía.`;
}

// texto corto y claro del error de la API (HTTP + mensaje), sin la clave
export function motivo(e) {
  const st = e?.status ? `HTTP ${e.status}: ` : '';
  const m = e?.error?.error?.message || e?.message || String(e);
  return (st + m).replace(/sk-ant-[\w-]+/g, 'sk-ant-…').slice(0, 300);
}

export class Detector {
  constructor(cfg, alPedido, alAviso, alError) {
    this.cfg = cfg; this.alPedido = alPedido; this.alAviso = alAviso || (() => {}); this.alError = alError || (() => {});
    this.ultimoError = null;   // { texto, t }: para avisar y registrar el motivo sin repetirlo en cada lote
    this.lote = []; this.ocupado = false; this.iaFallas = 0;
    this.cliente = cfg.claveAnthropic ? new Anthropic({ apiKey: cfg.claveAnthropic, maxRetries: 1, timeout: 20000 }) : null;
    this.usoTokens = { entrada: 0, salida: 0, llamadas: 0 };
    // Se consulta a la IA cuando el primer mensaje del lote lleva loteSegundos esperando, o antes si ya hay loteMaximo mensajes.
    this.timer = setInterval(() => {
      if (!this.lote.length) return;
      if (this.lote.length >= (cfg.loteMaximo || 8) || Date.now() - this.lote[0].t >= (cfg.loteSegundos || 10) * 1000) this.procesar();
    }, 500);
  }

  get modo() { return this.cfg.detector === 'ia' && this.cliente ? 'ia' : 'reglas'; }

  // m = { uid, nombre, texto }
  mensaje(m) {
    const texto = m.texto.trim();
    if (texto.length < 3) return;
    const c = porComando(texto);
    if (c) return this.alPedido(m, c, 'comando');
    if (this.modo === 'reglas') { const q = porReglas(texto); if (q) this.alPedido(m, q, 'reglas'); return; }
    if (!/\p{L}{3}/u.test(texto)) return;            // solo emojis o números: ni se manda
    this.lote.push({ ...m, texto: texto.slice(0, 200), t: Date.now() });
    if (this.lote.length > 60) this.lote.splice(0, this.lote.length - 60);
  }

  async procesar() {
    if (this.ocupado || !this.lote.length) return;
    const lote = this.lote; this.lote = [];
    this.ocupado = true;
    try {
      const res = await this.preguntarIA(lote);
      for (const p of res) {
        const m = lote[p.i];
        if (m && p.busqueda && p.busqueda.trim()) this.alPedido(m, p.busqueda.trim().slice(0, 120), p.seguro ? 'ia' : 'ia?');
      }
      if (this.iaFallas) this.alAviso('La IA volvió a responder');
      this.iaFallas = 0; this.ultimoError = null;
    } catch (e) {
      this.iaFallas++;
      const texto = motivo(e), ahora = Date.now();
      // el mismo motivo se avisa y se registra una vez cada 10 min (antes salía en cada lote y no quedaba guardado)
      if (!this.ultimoError || this.ultimoError.texto !== texto || ahora - this.ultimoError.t > 10 * 60000) {
        this.ultimoError = { texto, t: ahora };
        this.alAviso('La IA no respondió (' + texto + '); uso las reglas para estos mensajes');
        this.alError({ estado: e?.status || null, motivo: texto, fallasSeguidas: this.iaFallas });
      }
      for (const m of lote) { const q = porReglas(m.texto); if (q) this.alPedido(m, q, 'reglas'); }
    } finally { this.ocupado = false; }
  }

  async preguntarIA(lote) {
    const lista = lote.map((m, i) => `${i}| ${m.nombre}: ${m.texto}`).join('\n');
    const r = await this.cliente.messages.parse({
      model: this.cfg.modeloIA || 'claude-haiku-5-5',
      max_tokens: 1500,
      thinking: { type: 'disabled' },
      output_config: { effort: 'low', format: zodOutputFormat(Esquema) },
      system: sistema(this.cfg.catalogoLocal || []),
      messages: [{ role: 'user', content: `Mensajes del chat (número| nombre: texto):\n${lista}` }],
    });
    this.usoTokens.entrada += r.usage?.input_tokens || 0;
    this.usoTokens.salida += r.usage?.output_tokens || 0;
    this.usoTokens.llamadas++;
    if (r.stop_reason === 'refusal') throw new Error('la IA rechazó el lote');
    if (!r.parsed_output) throw new Error('respuesta sin formato');
    return r.parsed_output.pedidos;
  }

  // costo aproximado en USD (Haiku 5.5: 0,10 / 0,50 por millón de tokens)
  get costo() { return this.usoTokens.entrada / 1e6 * 0.10 + this.usoTokens.salida / 1e6 * 0.50; }

  cerrar() { clearInterval(this.timer); }
}
