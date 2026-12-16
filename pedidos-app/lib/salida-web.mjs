// Salida de audio: manda el audio (float32 estéreo intercalado) por el WebSocket del panel.
// Solo lo reciben las pestañas que tienen "Sonido aquí" activado; el overlay de OBS nunca recibe audio.
export class SalidaWeb {
  constructor() { this.wss = null; }
  get oyentes() { let n = 0; if (this.wss) for (const c of this.wss.clients) if (c.oye && c.readyState === 1) n++; return n; }
  enviar(muestras) {
    if (!this.wss) return;
    const b = Buffer.from(muestras.buffer, muestras.byteOffset, muestras.byteLength);
    for (const c of this.wss.clients) if (c.oye && c.readyState === 1 && c.bufferedAmount < 1 << 20) c.send(b, { binary: true });
  }
}
