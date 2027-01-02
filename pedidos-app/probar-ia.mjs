// Prueba la conexión con Claude Haiku usando la clave y el modelo de config.json, con una consulta igual a la del detector.
// No toca la app que está abierta ni su cola. Cuesta menos de una milésima de centavo.
// Uso: doble clic en probar-ia.bat (o: node probar-ia.mjs)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Anthropic from '@anthropic-ai/sdk';
import { Detector, motivo } from './lib/detector.mjs';

const AQUI = path.dirname(fileURLToPath(import.meta.url));
let cfg;
try { cfg = JSON.parse(fs.readFileSync(path.join(AQUI, 'config.json'), 'utf8')); }
catch (e) { console.log('✖ No pude leer config.json:', e.message); process.exit(1); }

const k = String(cfg.claveAnthropic || '');
console.log('Detector en config.json:', cfg.detector, '| modelo:', cfg.modeloIA || 'claude-haiku-5-5');
console.log('Clave:', k ? `presente (${k.length} caracteres, empieza con ${k.slice(0, 11)}…)` : 'FALTA');
if (!k) process.exit(1);
if (k !== k.trim()) console.log('⚠ La clave tiene espacios al principio o al final');

const det = new Detector({ ...cfg, detector: 'ia' }, () => {}, () => {});
det.cerrar();
try {
  const r = await det.preguntarIA([{ nombre: 'Prueba', texto: 'toca lamento boliviano porfa' }]);
  console.log('✔ Haiku respondió bien. Pedidos encontrados en la prueba:', JSON.stringify(r));
  console.log('  Si la app sigue sin usar la IA, ciérrala y ábrela de nuevo.');
} catch (e) {
  console.log('✖ Haiku NO respondió:', motivo(e));
  const st = e?.status, m = String(e?.message || '');
  if (st === 401) console.log('  → La clave no es válida o fue desactivada. Crea una nueva en console.anthropic.com → API keys y pégala en config.json.');
  else if (st === 403) console.log('  → La clave no tiene permiso para este modelo o esta organización.');
  else if (st === 404) console.log('  → El modelo no existe para esta cuenta. Revisa "modeloIA" en config.json.');
  else if (st === 429) console.log('  → Límite de uso alcanzado. Revisa los límites de tu organización en console.anthropic.com.');
  else if (/credit|balance|billing/i.test(m)) console.log('  → Sin saldo en la cuenta de la API (console.anthropic.com → Billing). Los créditos de claude.ai no sirven para la API.');
  else if (e instanceof Anthropic.APIConnectionError) console.log('  → No hay conexión con api.anthropic.com (internet, firewall o antivirus).');
}
