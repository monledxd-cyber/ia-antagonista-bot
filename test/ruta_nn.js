const assert = require('assert');
const fs = require('fs');
const arch = '/tmp/claude-0/ruta_nn_test.json';
fs.rmSync(arch, { force: true });
const R = require('../ruta_nn');
const a = R.crear(arch);
const facil = [0.1, 0.05, 0, 1, 0, 0, 1], dificil = [0.9, 0.9, 1, 0, 1, 0, 1];
let s = 3;
const rnd = () => (s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296;
for (let i = 0; i < R.MIN_MUESTRAS - 1; i++) { a.aprender(rnd() < 0.5 ? facil : dificil, 0); assert.ok(a.debeIntentar(dificil), 'aun no sabe: intenta siempre'); }
for (let i = 0; i < 1500; i++) {
  const ok = rnd() < 0.5;
  const x = ok ? facil.map((v) => v + (rnd() - 0.5) * 0.1) : dificil.map((v) => Math.min(1, Math.max(0, v + (rnd() - 0.5) * 0.1)));
  x[6] = 1; a.aprender(x, ok ? 1 : 0);
}
assert.ok(a.predecir(facil) > 0.85, 'facil ' + a.predecir(facil));
assert.ok(a.predecir(dificil) < R.UMBRAL, 'dificil ' + a.predecir(dificil));
let intentos = 0; for (let i = 0; i < 400; i++) if (a.debeIntentar(dificil)) intentos++;
assert.ok(intentos > 15 && intentos < 80, 'explora ~10%: ' + intentos);
let f = 0; for (let i = 0; i < 100; i++) if (a.debeIntentar(facil)) f++;
assert.strictEqual(f, 100, 'lo facil siempre se intenta');
a.guardar();
const b = R.crear(arch);
assert.ok(Math.abs(b.predecir(facil) - a.predecir(facil)) < 1e-9 && b.resumen().muestras === a.resumen().muestras, 'persiste');
const bot = { entity: { position: { x: 0, y: 60, z: 0 } }, _atraso: 0 };
const x1 = b.rasgos(bot, { x: 40, y: 70, z: 0 }, false);
assert.deepStrictEqual(x1.slice(0, 4), [1, 1, 1, 0]);
console.log('OK: ruta_nn');
process.exit(0);
