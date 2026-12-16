// Emisor ReaStream: manda audio a REAPER por UDP con el mismo formato que el plugin ReaStream.
// Formato de cada paquete (little endian):
//   "MRSR" | tamaño total (uint32) | identificador (32 bytes) | canales (uint8)
//   | frecuencia (uint32) | bytes de audio (uint16) | muestras float32 NO intercaladas
// Cada paquete lleva como máximo 1200 bytes de audio (150 cuadros estéreo).
import dgram from 'node:dgram';

const MAX_BYTES = 1200;
const HEADER = 4 + 4 + 32 + 1 + 4 + 2;

export class ReaStreamSender {
  constructor({ host = '127.0.0.1', port = 58710, identificador = 'pedidos', frecuencia = 48000, canales = 2 } = {}) {
    if (identificador.length >= 32) throw new Error('El identificador de ReaStream debe tener menos de 32 letras');
    this.host = host; this.port = port; this.sr = frecuencia; this.ch = canales;
    this.framesPorPaquete = Math.floor(MAX_BYTES / 4 / canales);
    this.ident = Buffer.alloc(32); this.ident.write(identificador, 'latin1');
    this.sock = dgram.createSocket('udp4');
    this.sock.on('error', e => console.warn('[ReaStream] error UDP:', e.message));
    this.enviados = 0;
  }

  // inter: Float32Array intercalado (L R L R ...), cualquier largo
  enviar(inter) {
    const ch = this.ch, total = inter.length / ch;
    for (let f0 = 0; f0 < total; f0 += this.framesPorPaquete) {
      const n = Math.min(this.framesPorPaquete, total - f0);
      const bytes = n * ch * 4;
      const p = Buffer.allocUnsafe(HEADER + bytes);
      p.write('MRSR', 0, 'latin1');
      p.writeUInt32LE(HEADER + bytes, 4);
      this.ident.copy(p, 8);
      p.writeUInt8(ch, 40);
      p.writeUInt32LE(this.sr, 41);
      p.writeUInt16LE(bytes, 45);
      let o = HEADER;
      for (let c = 0; c < ch; c++)
        for (let f = 0; f < n; f++, o += 4) p.writeFloatLE(inter[(f0 + f) * ch + c], o);
      this.sock.send(p, this.port, this.host);
      this.enviados++;
    }
  }

  cerrar() { try { this.sock.close(); } catch (e) {} }
}
