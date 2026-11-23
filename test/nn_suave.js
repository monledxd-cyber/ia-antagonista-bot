process.env.IA_NN_SUAVE = '1';
process.env.IA_NN_PAUSA = '15';
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const EventEmitter = require('events');
const { crearNN, NI, rnn } = require('../nn');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nns-'));
const rutaM = path.join(dir, 'm.json'), rutaD = path.join(dir, 'd.json');
const ser = (m) => { const o = {}; for (const k of Object.keys(m)) o[k] = Array.from(m[k]); return o; };
const x = Array.from({ length: NI }, () => Math.random());
const eps = Array.from({ length: 6 }, () => Array.from({ length: 8 }, (_, i) => ({ s: x.slice(), a: i % 6, r: Math.random() - 0.3, fin: i === 7 })));
fs.writeFileSync(rutaD, JSON.stringify(eps));
fs.writeFileSync(rutaM, JSON.stringify({ m: ser(rnn().m), st: { pre: 1, sim: 1, pv: 2 } }));
const bot = new EventEmitter();
bot.inventory = { items: () => [], slots: [] }; bot.entities = {}; bot.health = 20;

(async () => {
  const nn = crearNN(bot, rutaM, rutaD);
  assert.strictEqual(nn.estado().sim, 1);
  let max = 0, ult = Date.now();
  const iv = setInterval(() => { const n = Date.now(); max = Math.max(max, n - ult); ult = n; }, 5);
  const antes = fs.statSync(rutaM).mtimeMs;
  const t0 = Date.now();
  const r = nn.fin('gane');
  assert.ok(r && typeof r.then === 'function', 'fin devuelve promesa en modo suave');
  const r2 = nn.entrenarCola(10);
  assert.strictEqual(r2, nn.entrenarCola(10), 'no se solapan entrenamientos');
  await r;
  clearInterval(iv);
  assert.strictEqual(nn.estado().ent, 170, 'suma los pasos pedidos mientras entrena');
  assert.ok(Date.now() - t0 > 100, 'se reparte en el tiempo');
  assert.ok(max < 80, 'el bucle no se bloquea: ' + max + ' ms');
  assert.ok(fs.statSync(rutaM).mtimeMs > antes, 'guardo');
  const d = JSON.parse(fs.readFileSync(rutaM, 'utf8'));
  assert.ok(Array.isArray(d.m.w1) && d.mt.length === d.ms.length + 1 && d.st.ent === 170);
  bot.emit('end');
  console.log('nn_suave ok trozo max ' + max + ' ms en ' + (Date.now() - t0) + ' ms');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
