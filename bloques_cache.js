const MAX = Number(process.env.IA_BLOQUES_CACHE_MAX) || 20000;
const TTL = 5000;

const ok = (v) => v % 1 === 0;

function enganchar(m) {
  const bot = m.bot, c = { m: new Map(), ox: 0, oy: 0, oz: 0, t: 0, u: 0, n: 0, hits: 0, miss: 0 };
  m._bc = c;
  c.limpiar = () => { c.m.clear(); c.t = 0; };
  if (bot && typeof bot.on === 'function') {
    bot.on('blockUpdate', (o, n) => {
      const p = n && n.position;
      if (!p || !c.m.size) return;
      const kx = p.x - c.ox + 128, kz = p.z - c.oz + 128, ky = p.y - c.oy + 128;
      if (((kx | kz | ky) >>> 8) === 0) c.m.delete((kx << 16) | (kz << 8) | ky);
    });
    bot.on('chunkColumnLoad', c.limpiar);
    bot.on('chunkColumnUnload', c.limpiar);
    bot.on('respawn', c.limpiar);
    const iv = setInterval(() => { if (c.m.size && Date.now() - c.u > 10000) c.limpiar(); }, 15000);
    if (iv.unref) iv.unref();
    bot.once('end', () => { clearInterval(iv); c.limpiar(); });
  }
  return c;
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
  if (process.env.IA_BLOQUES_CACHE === '0' || Movements.prototype._bloquesCache) return false;
  const P = Movements.prototype, orig = P.getBlock, origClear = P.clearCollisionIndex, origUpd = P.updateCollisionIndex, origEnt = P.getNumEntitiesAt;
  P.getBlock = function (pos, dx, dy, dz) {
    if (!pos) return orig.call(this, pos, dx, dy, dz);
    const x = pos.x + dx, y = pos.y + dy, z = pos.z + dz;
    if (!ok(x) || !ok(y) || !ok(z) || !ok(pos.y)) return orig.call(this, pos, dx, dy, dz);
    const c = this._bc || enganchar(this);
    if ((++c.n & 1023) === 0) { c.u = Date.now(); if (c.t && c.u - c.t > TTL) c.limpiar(); }
    if (c.m.size === 0) { c.ox = x; c.oy = y; c.oz = z; c.t = Date.now(); }
    const kx = x - c.ox + 128, kz = z - c.oz + 128, ky = y - c.oy + 128;
    if (((kx | kz | ky) >>> 8) !== 0) return orig.call(this, pos, dx, dy, dz);
    const k = (kx << 16) | (kz << 8) | ky;
    const h = c.m.get(k);
    if (h !== undefined) { c.hits++; return h; }
    c.miss++;
    const b = orig.call(this, pos, dx, dy, dz);
    if (b && b.position !== undefined && b.name !== undefined) {
      if (c.m.size >= MAX) { c.m.clear(); c.t = Date.now(); }
      c.m.set(k, b);
    }
    return b;
  };
  P.clearCollisionIndex = function () {
    if (this._bc) this._bc.limpiar();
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
  P._bloquesCache = true;
  return true;
}

const resumen = (m) => { const c = m && m._bc; return c ? { n: c.m.size, hits: c.hits, miss: c.miss } : null; };

module.exports = { instalar, resumen };
