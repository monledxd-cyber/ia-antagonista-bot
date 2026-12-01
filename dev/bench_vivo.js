const raiz = require('path').join(__dirname, '..');
process.chdir(raiz);
const R = (m) => require(raiz + '/node_modules/' + m);
const mineflayer = R('mineflayer');
const { pathfinder, Movements, goals } = R('mineflayer-pathfinder');
const ORIG = { getBlock: Movements.prototype.getBlock, getNumEntitiesAt: Movements.prototype.getNumEntitiesAt, clearCollisionIndex: Movements.prototype.clearCollisionIndex, updateCollisionIndex: Movements.prototype.updateCollisionIndex };
if (process.env.PARCHE) require(process.env.PARCHE).instalar(Movements);
const PARCH = { getBlock: Movements.prototype.getBlock, getNumEntitiesAt: Movements.prototype.getNumEntitiesAt, clearCollisionIndex: Movements.prototype.clearCollisionIndex, updateCollisionIndex: Movements.prototype.updateCollisionIndex };
const usar = (o) => Object.assign(Movements.prototype, o);
const bot = mineflayer.createBot({ host: '127.0.0.1', port: Number(process.env.PUERTO || 25570), username: 'bench', version: '1.21.4', auth: 'offline' });
bot.loadPlugin(pathfinder);
const ses = new (require('inspector').Session)();
bot.once('spawn', async () => {
  await new Promise((r) => setTimeout(r, 5000));
  const mov = new Movements(bot);
  mov.canDig = false; mov.allow1by1towers = false; mov.allowParkour = false; mov.allowSprinting = true;
  bot.pathfinder.setMovements(mov);
  const blancos = [[8, 6], [-9, 10], [14, -7], [-13, -12], [20, 15], [-22, 5], [5, -20], [26, -9]];
  const ir = (x, z) => bot.pathfinder.getPathTo(mov, new goals.GoalNear(x, 52, z, 1), Number(process.env.THINK || 3000));
  for (let i = 0; i < 3; i++) for (const [x, z] of blancos) ir(x, z);
  if (process.env.PROFILE_OUT) { ses.connect(); ses.post('Profiler.enable'); ses.post('Profiler.start'); }
  if (process.env.COMPARAR) {
    const { Vec3 } = R('vec3');
    const arb = [[8, 6], [-9, 10], [14, -7], [-13, -12], [20, 15], [-22, 5], [5, -20], [26, -9], [-6, 28], [30, 22], [-30, -20], [12, 34]];
    const ignorar = new Set(['light', 'skyLight', 'biome', 'entity', 'position', 't']);
    let dif = 0, n = 0;
    const tipos = new Set();
    for (const [tx, tz] of arb) for (let dx = -3; dx <= 3; dx++) for (let dz = -3; dz <= 3; dz++) for (let y = 48; y <= 58; y++) {
      const p = new Vec3(tx + dx, y, tz + dz);
      usar(ORIG); const a = mov.getBlock(p, 0, 0, 0);
      usar(PARCH); const b = mov.getBlock(p, 0, 0, 0);
      n++; tipos.add(a.name);
      for (const k of Object.keys(a)) {
        if (ignorar.has(k)) continue;
        if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) { dif++; if (dif < 8) console.log('DIF', k, p.toString(), JSON.stringify(a[k]), JSON.stringify(b[k])); }
      }
      if (a.position.x !== b.position.x || a.position.y !== b.position.y || a.position.z !== b.position.z) { dif++; console.log('DIF position'); }
      if (a.name && a.digTime && b.digTime && a.digTime(null, false, false, false, [], {}) !== b.digTime(null, false, false, false, [], {})) { dif++; console.log('DIF digTime', a.name); }
    }
    console.log('BLOQUES comparados', n, 'diferencias', dif, 'tipos', [...tipos].join(','));
    let pd = 0, pn = 0;
    for (const [x, z] of blancos.concat([[40, 40], [-40, 30], [0, 60], [60, -30]])) for (const meta of [new goals.GoalNear(x, 51, z, 2), new goals.GoalBlock(x + 3, 51, z + 3), new goals.GoalNear(x, 52, z, 1)]) {
      const res = [];
      for (const U of [ORIG, PARCH]) {
        usar(U);
        const g = bot.pathfinder.getPathFromTo(mov, bot.entity.position, meta, { timeout: 600000, tickTimeout: 1e9 });
        const r = g.next().value.result;
        res.push(r.status + ':' + r.visitedNodes + ':' + r.generatedNodes + ':' + r.cost.toFixed(4) + ':' + r.path.map((q) => q.hash).join('|'));
      }
      pn++;
      if (res[0] !== res[1]) { pd++; console.log('DIF camino', x, z, res[0].slice(0, 60), res[1].slice(0, 60)); }
    }
    console.log('CAMINOS comparados', pn, 'diferencias', pd);
    process.exit(0);
  }
  if (process.env.COMPLETO) {
    const tick = Number(process.env.TICK || 10);
    let tc = 0, tw = 0, tn = 0, gcms = 0;
    const hashes = [];
    new (require('perf_hooks').PerformanceObserver)((l) => { for (const e of l.getEntries()) gcms += e.duration; }).observe({ entryTypes: ['gc'] });
    for (let rep = 0; rep < Number(process.env.REP || 1); rep++) for (const [x, z] of blancos) {
      const c = process.cpuUsage(), w0 = Date.now();
      const meta = process.env.META === 'cerca' ? new goals.GoalNear(x, 51, z, 2) : process.env.META === 'suelo' ? new goals.GoalBlock(x + 3, 51, z + 3) : new goals.GoalNear(x, 52, z, 1);
      const g = bot.pathfinder.getPathFromTo(mov, bot.entity.position, meta, { timeout: 3000, tickTimeout: tick });
      let r, cortes = 0;
      do { r = g.next().value.result; cortes++; } while (r.status === 'partial' && cortes < 400);
      const u = process.cpuUsage(c), ms = (u.user + u.system) / 1000;
      tc += ms; tw += Date.now() - w0; tn += r.visitedNodes;
      if (rep === 0) hashes.push(r.status + ':' + r.visitedNodes + ':' + r.path.map((p) => p.hash).join('|'));
      if (rep === 0) console.log(x, z, r.status, 'cortes', cortes, 'nodos', r.visitedNodes, 'largo', r.path.length, 'cpu', ms.toFixed(0), 'wall', Date.now() - w0, 'us/nodo', (ms * 1000 / Math.max(1, r.visitedNodes)).toFixed(0));
    }
    const fin = () => {
      console.log('HASH', require('crypto').createHash('md5').update(hashes.join('#')).digest('hex'), 'inicio', bot.entity.position.toString());
      console.log('TOTAL cpu', tc.toFixed(0), 'wall', tw, 'nodos', tn, 'us/nodo', (tc * 1000 / Math.max(1, tn)).toFixed(0), 'gc', gcms.toFixed(0), process.env.PARCHE ? JSON.stringify(require(process.env.PARCHE).resumen(mov)) : '');
      process.exit(0);
    };
    if (process.env.PROFILE_OUT) ses.post('Profiler.stop', (e, r) => { require('fs').writeFileSync(process.env.PROFILE_OUT, JSON.stringify(r.profile)); setTimeout(fin, 50); });
    else setTimeout(fin, 50);
    return;
  }
  let tot = 0, nod = 0;
  for (let i = 0; i < Number(process.env.REP || 0); i++) for (const [x, z] of blancos) ir(x, z);
  for (const [x, z] of blancos) {
    const c = process.cpuUsage(), r = ir(x, z), u = process.cpuUsage(c), ms = (u.user + u.system) / 1000;
    tot += ms; nod += r.visitedNodes;
    console.log(x, z, r.status, 'nodos', r.visitedNodes, 'largo', r.path.length, 'ms', ms.toFixed(1), 'us/nodo', (ms * 1000 / Math.max(1, r.visitedNodes)).toFixed(0));
  }
  console.log('TOTAL ms', tot.toFixed(0), 'nodos', nod, 'us/nodo', (tot * 1000 / Math.max(1, nod)).toFixed(0), 'pos', bot.entity.position.toString());
  if (process.env.PROFILE_OUT) ses.post('Profiler.stop', (e, r) => { require('fs').writeFileSync(process.env.PROFILE_OUT, JSON.stringify(r.profile)); process.exit(0); });
  else process.exit(0);
});
bot.on('error', (e) => { console.log('error', e.message); process.exit(1); });
bot.on('kicked', (r) => { console.log('kicked', JSON.stringify(r)); process.exit(1); });
