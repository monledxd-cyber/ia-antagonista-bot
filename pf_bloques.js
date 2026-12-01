const { Vec3 } = require('vec3');
const crypto = require('crypto');

const HUELLAS = {
  getBlock: '45439d4d66918e0c040c7213e568d1c9',
  getNumEntitiesAt: 'ab6f2647013388d02479480db47e2494',
};
const VACIO = 0x7fffffff;
const PROPIOS = new Set(['t', 'position', 'type', 'name', 'shapes', 'boundingBox', 'stateId', 'climbable', 'safe', 'physical', 'replaceable', 'liquid', 'height', 'canFall', 'openable']);

const md5 = (f) => crypto.createHash('md5').update(String(f)).digest('hex');
const ok = (v) => v % 1 === 0;

class Bq {
  constructor(m, t, x, y, z) {
    const type = t.type, bb = t.boundingBox, shapes = t.shapes;
    this.t = t;
    this.position = new Vec3(x, y, z);
    this.type = type;
    this.name = t.name;
    this.shapes = shapes;
    this.boundingBox = bb;
    this.stateId = t.stateId;
    const climbable = m.climbables.has(type);
    this.climbable = climbable;
    this.safe = (bb === 'empty' || climbable || m.carpets.has(type)) && !m.blocksToAvoid.has(type);
    const physical = bb === 'block' && !m.fences.has(type);
    this.physical = physical;
    this.replaceable = m.replaceables.has(type) && !physical;
    this.liquid = m.liquids.has(type);
    let h = y;
    for (let k = 0; k < shapes.length; k++) { const v = y + shapes[k][4]; if (v > h) h = v; }
    this.height = h;
    this.canFall = m.gravityBlocks.has(type);
    this.openable = m.openable.has(type);
  }
}

function exponer(t) {
  const P = Bq.prototype;
  for (const k of Object.keys(t)) {
    if (PROPIOS.has(k) || k in P) continue;
    Object.defineProperty(P, k, {
      configurable: true,
      get() { return this.t[k]; },
      set(v) { Object.defineProperty(this, k, { value: v, writable: true, configurable: true, enumerable: true }); },
    });
  }
  const proto = Object.getPrototypeOf(t);
  if (!proto || proto === Object.prototype) return;
  for (const k of Object.getOwnPropertyNames(proto)) {
    if (k === 'constructor' || k in P) continue;
    const d = Object.getOwnPropertyDescriptor(proto, k);
    if (typeof d.value === 'function') Object.defineProperty(P, k, { configurable: true, writable: true, value(...a) { return this.t[k](...a); } });
    else if (d.get) Object.defineProperty(P, k, { configurable: true, get() { return this.t[k]; } });
  }
}

const grupos = new WeakMap();

function grupo(bot) {
  let g = grupos.get(bot);
  if (g) return g;
  g = { world: null, cx: new Int32Array(64).fill(VACIO), cz: new Int32Array(64), col: new Array(64).fill(null), plant: new Map(), s: { x: 0, y: 0, z: 0 }, llamadas: 0, lentas: 0 };
  g.limpiar = () => { g.cx.fill(VACIO); g.col.fill(null); g.world = bot.world; };
  grupos.set(bot, g);
  if (typeof bot.on === 'function') {
    bot.on('chunkColumnLoad', g.limpiar);
    bot.on('chunkColumnUnload', g.limpiar);
    bot.on('respawn', g.limpiar);
    if (typeof bot.once === 'function') bot.once('end', () => { g.limpiar(); grupos.delete(bot); });
  }
  g.limpiar();
  return g;
}

function plantilla(g, bot, sid, x, y, z) {
  const b = bot.blockAt(new Vec3(x, y, z), false);
  if (!b || b.stateId !== sid) return null;
  exponer(b);
  g.plant.set(sid, b);
  return b;
}

function plantillaEn(bot, g, x, y, z) {
  const w = bot.world;
  if (g.world !== w) g.limpiar();
  const cx = x >> 4, cz = z >> 4, i = ((cx * 31) ^ cz) & 63;
  let col;
  if (g.cx[i] === cx && g.cz[i] === cz) col = g.col[i];
  else { col = w.getColumn(cx, cz) || null; g.cx[i] = cx; g.cz[i] = cz; g.col[i] = col; }
  if (col === null) return null;
  if (typeof col.getBlockStateId !== 'function') return undefined;
  const s = g.s;
  s.x = x & 15; s.y = y; s.z = z & 15;
  const sid = col.getBlockStateId(s);
  const t = g.plant.get(sid);
  if (t !== undefined) return t;
  return plantilla(g, bot, sid, x, y, z) || undefined;
}

function lector(bot) {
  const g = grupo(bot);
  return (x, y, z) => {
    x = Math.floor(x); y = Math.floor(y); z = Math.floor(z);
    const w = bot.world;
    if (!w || typeof w.getColumn !== 'function') return bot.blockAt(new Vec3(x, y, z), false);
    const t = plantillaEn(bot, g, x, y, z);
    if (t === undefined) return bot.blockAt(new Vec3(x, y, z), false);
    return t;
  };
}

function indice(m) {
  const src = m.entityIntersections, ks = Object.keys(src), e = m.bot && m.bot.entity && m.bot.entity.position;
  const ei = { src, size: ks.length, m: new Map(), ox: e ? Math.floor(e.x) : 0, oy: e ? Math.floor(e.y) : 0, oz: e ? Math.floor(e.z) : 0, fuera: false };
  for (const k of ks) {
    const p = k.split(','), kx = Number(p[0]) - ei.ox + 128, ky = Number(p[1]) - ei.oy + 128, kz = Number(p[2]) - ei.oz + 128;
    if (((kx | kz | ky) >>> 8) !== 0 || !(kx === kx)) { ei.fuera = true; break; }
    ei.m.set((kx << 16) | (kz << 8) | ky, src[k]);
  }
  m._ei = ei;
  return ei;
}

function instalar(Movements) {
  const P = Movements.prototype;
  if (process.env.IA_PF_BLOQUES === '0' || P._pfBloques) return false;
  if (md5(P.getBlock) !== HUELLAS.getBlock || md5(P.getNumEntitiesAt) !== HUELLAS.getNumEntitiesAt) return false;
  const orig = P.getBlock, origClear = P.clearCollisionIndex, origUpd = P.updateCollisionIndex, origEnt = P.getNumEntitiesAt;
  P.getBlock = function (pos, dx, dy, dz) {
    if (!pos) return orig.call(this, pos, dx, dy, dz);
    const x = pos.x + dx, y = pos.y + dy, z = pos.z + dz;
    const bot = this.bot;
    if (!ok(x) || !ok(y) || !ok(z) || !bot || !bot.world) return orig.call(this, pos, dx, dy, dz);
    let g = this._pf;
    if (g === undefined) g = this._pf = grupo(bot);
    const t = plantillaEn(bot, g, x, y, z);
    if (t === null) return { replaceable: false, canFall: false, safe: false, physical: false, liquid: false, climbable: false, height: dy, openable: false };
    if (t === undefined) { g.lentas++; return orig.call(this, pos, dx, dy, dz); }
    g.llamadas++;
    return new Bq(this, t, x, y, z);
  };
  P.clearCollisionIndex = function () {
    this._ei = null;
    return origClear.apply(this, arguments);
  };
  P.updateCollisionIndex = function () {
    this._ei = null;
    return origUpd.apply(this, arguments);
  };
  P.getNumEntitiesAt = function (pos, dx, dy, dz) {
    if (this.allowEntityDetection === false) return 0;
    if (!pos) return 0;
    let ei = this._ei;
    if (!ei || ei.src !== this.entityIntersections) ei = indice(this);
    if (ei.fuera) return origEnt.call(this, pos, dx, dy, dz);
    if (ei.size === 0) return 0;
    const x = pos.x + dx, y = pos.y + dy, z = pos.z + dz;
    if (!ok(x) || !ok(y) || !ok(z)) return origEnt.call(this, pos, dx, dy, dz);
    const kx = x - ei.ox + 128, kz = z - ei.oz + 128, ky = y - ei.oy + 128;
    if (((kx | kz | ky) >>> 8) !== 0) return 0;
    return ei.m.get((kx << 16) | (kz << 8) | ky) ?? 0;
  };
  P._pfBloques = true;
  return true;
}

const resumen = (m) => { const g = m && m._pf; return g ? { plantillas: g.plant.size, llamadas: g.llamadas, lentas: g.lentas } : null; };

module.exports = { instalar, resumen, lector, HUELLAS, md5 };
