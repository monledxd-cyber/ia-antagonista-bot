const fs = require('fs');
const NI = 7, NH = 8;
const ARCH = process.env.IA_RUTA_NN_ARCH || 'ruta_nn_am.json';
const MIN_MUESTRAS = 40, UMBRAL = 0.07, EXPLORAR = 0.1, TASA_MIN = 0.25, MOTIVOS = new Set(['NoPath', 'Timeout', 'Tiempo']);

function nueva() {
  const r = () => (Math.random() - 0.5) * 0.6;
  return { W1: Array.from({ length: NH }, () => Array.from({ length: NI }, r)), b1: new Array(NH).fill(0), W2: Array.from({ length: NH }, r), b2: 0, n: 0 };
}

function crear(archivo = ARCH) {
  let m = nueva(), sucio = false;
  try { const d = JSON.parse(fs.readFileSync(archivo, 'utf8')); if (d.W1 && d.W1.length === NH && d.W1[0].length === NI) m = d; } catch (e) { /* primera vez */ }
  const fallos = [];
  const st = { saltadas: 0, intentos: 0 };

  function adelante(x) {
    const h = m.W1.map((w, i) => Math.tanh(w.reduce((a, v, j) => a + v * x[j], m.b1[i])));
    const z = h.reduce((a, v, i) => a + v * m.W2[i], m.b2);
    return { h, p: 1 / (1 + Math.exp(-z)) };
  }
  const predecir = (x) => adelante(x).p;

  function aprender(x, y, lr = 0.08) {
    const { h, p } = adelante(x);
    const dz = p - y;
    for (let i = 0; i < NH; i++) {
      const dh = dz * m.W2[i] * (1 - h[i] * h[i]);
      m.W2[i] -= lr * dz * h[i];
      for (let j = 0; j < NI; j++) m.W1[i][j] -= lr * dh * x[j];
      m.b1[i] -= lr * dh;
    }
    m.b2 -= lr * dz;
    m.n++; sucio = true;
  }

  function rasgos(bot, pos, trazado) {
    const yo = bot.entity.position, ahora = Date.now();
    while (fallos.length && ahora - fallos[0].t > 600000) fallos.shift();
    const cerca = fallos.filter((f) => Math.hypot(f.x - pos.x, f.z - pos.z) < 6 && Math.abs(f.y - pos.y) < 4).length;
    const dy = pos.y - yo.y;
    return [Math.min(1, Math.hypot(pos.x - yo.x, pos.z - yo.z) / 32), Math.min(1, Math.abs(dy) / 8), dy > 0 ? 1 : 0, trazado ? 1 : 0, Math.min(1, cerca / 4), bot._atraso > 100 ? 1 : 0, 1];
  }

  function debeIntentar(x) {
    if (m.n < MIN_MUESTRAS || (m.tasa === undefined ? 0.5 : m.tasa) < TASA_MIN) return true;
    if (predecir(x) >= UMBRAL) return true;
    if (Math.random() < EXPLORAR) return true;
    st.saltadas++;
    return false;
  }

  function resultado(x, pos, ok, motivo) {
    if (!ok && !MOTIVOS.has(motivo)) return;
    st.intentos++;
    aprender(x, ok ? 1 : 0);
    m.tasa = 0.97 * (m.tasa === undefined ? 0.5 : m.tasa) + 0.03 * (ok ? 1 : 0);
    if (!ok) fallos.push({ x: pos.x, y: pos.y, z: pos.z, t: Date.now() });
  }

  function guardar() { if (!sucio) return; try { fs.writeFileSync(archivo, JSON.stringify(m)); sucio = false; } catch (e) { /* ignorar */ } }
  const resumen = () => ({ muestras: m.n, intentos: st.intentos, saltadas: st.saltadas, tasa: +(m.tasa === undefined ? 0.5 : m.tasa).toFixed(2) });
  return { predecir, aprender, rasgos, debeIntentar, resultado, guardar, resumen, modelo: () => m };
}
module.exports = { crear, NI, NH, MIN_MUESTRAS, UMBRAL };
