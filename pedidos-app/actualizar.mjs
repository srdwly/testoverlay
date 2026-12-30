// Actualiza la app desde GitHub (srdwly/testoverlay, carpeta pedidos-app) sin tocar tus archivos:
// config.json, estado-cola.json, ajustes-tono.json, registros/ y node_modules/ se quedan como están.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const REPO = 'srdwly/testoverlay', RAMA = process.env.PEDIDOS_RAMA || 'main', CARPETA = 'pedidos-app/';
const PROPIOS = /^(config\.json|estado-cola\.json|ajustes-tono\.json|cuerpos\.json|eventos\.json|repertorio-cache\.html|registros\/|node_modules\/)/;

// La lista de archivos está en archivos.txt (así no depende de la API de GitHub)
const base = `https://raw.githubusercontent.com/${REPO}/${RAMA}/${CARPETA}`;
const lista = await fetch(base + 'archivos.txt?t=' + Date.now()).catch(e => ({ ok: false, statusText: e.message }));
if (!lista.ok) { console.error('No pude leer GitHub:', lista.status || '', lista.statusText); process.exit(1); }
const archivos = ['archivos.txt', ...(await lista.text()).split(/\r?\n/).map(x => x.trim()).filter(x => x && !x.startsWith('#'))].filter(p => !PROPIOS.test(p));

let cambiados = 0, paqueteCambio = false;
for (const rel of archivos) {
  const r = await fetch(base + rel.split('/').map(encodeURIComponent).join('/') + '?t=' + Date.now());
  if (!r.ok) { console.error('  ✖', rel, r.status); continue; }
  const nuevo = Buffer.from(await r.arrayBuffer());
  const destino = path.join(AQUI, ...rel.split('/'));
  let viejo = null; try { viejo = fs.readFileSync(destino); } catch (e) {}
  if (viejo && viejo.equals(nuevo)) continue;
  fs.mkdirSync(path.dirname(destino), { recursive: true });
  fs.writeFileSync(destino, nuevo);
  console.log('  ✔', rel); cambiados++;
  if (rel === 'package.json' || rel === 'package-lock.json') paqueteCambio = true;
}
if (paqueteCambio) { console.log('Instalando dependencias nuevas…'); execSync('npm install --omit=dev', { cwd: AQUI, stdio: 'inherit' }); }
console.log(cambiados ? `\nListo: ${cambiados} archivo(s) actualizados. Vuelve a abrir la app.` : '\nYa tenías la última versión.');
