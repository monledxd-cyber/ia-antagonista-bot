const raiz = require('path').join(__dirname, '..');
process.chdir(raiz);
const R = (m) => require(raiz + '/node_modules/' + m);
const mc = '1.21.4';
const reg = R('prismarine-registry')(mc);
const Chunk = R('prismarine-chunk')(reg);
const World = R('prismarine-world')(mc);
const { Vec3 } = R('vec3');
const EventEmitter = require('events');
const w = new World(() => new Chunk({ minY: -64, worldHeight: 384 })).sync;
const bot = new EventEmitter();
bot.registry = reg; bot.world = w; bot.game = { minY: -64, height: 384 };
bot.entity = { position: new Vec3(0.5, 70, 0.5), onGround: true };
bot._client = new EventEmitter(); bot.version = mc;
bot.supportFeature = () => false;
bot.entities = {}; bot.inventory = { items: () => [] };
R('mineflayer/lib/plugins/blocks.js')(bot, {});
const B = reg.blocksByName;
let seed = Number(process.env.SEED) || 11;
const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
const N = 6;
for (let cx = -N; cx <= N; cx++) for (let cz = -N; cz <= N; cz++) w.setColumn(cx, cz, new Chunk({ minY: -64, worldHeight: 384 }));
const alt = (x, z) => 68 + Math.round(3 * Math.sin(x / 7) + 3 * Math.cos(z / 9) + 1.5 * Math.sin((x + z) / 4));
for (let x = -N * 16; x < N * 16; x++) for (let z = -N * 16; z < N * 16; z++) {
  const h = alt(x, z);
  for (let y = 55; y <= h; y++) w.setBlockStateId(new Vec3(x, y, z), (y === h ? B.grass_block : y > h - 3 ? B.dirt : B.stone).defaultState);
  if (h < 66) for (let y = h + 1; y <= 66; y++) w.setBlockStateId(new Vec3(x, y, z), B.water.defaultState);
}
for (let i = 0; i < 160; i++) {
  const x = Math.floor(rnd() * N * 32 - N * 16), z = Math.floor(rnd() * N * 32 - N * 16), h = alt(x, z);
  if (h < 66) continue;
  for (let y = 1; y <= 5; y++) w.setBlockStateId(new Vec3(x, h + y, z), B.oak_log.defaultState);
  for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) for (let dy = 4; dy <= 7; dy++) if (Math.abs(dx) + Math.abs(dz) + (dy > 5 ? 1 : 0) < 4 && !(dx === 0 && dz === 0 && dy < 6)) w.setBlockStateId(new Vec3(x + dx, h + dy, z + dz), B.oak_leaves.defaultState);
}
const { Movements, goals } = R('mineflayer-pathfinder');
const Move = R('mineflayer-pathfinder/lib/move');
const AStar = R('mineflayer-pathfinder/lib/astar');
if (process.env.ENTS) for (let i = 0; i < Number(process.env.ENTS); i++) { const x = rnd() * 120 - 60, z = rnd() * 120 - 60; bot.entities[i + 10] = { id: i + 10, name: i % 3 ? 'zombie' : 'cow', width: i % 3 ? 0.6 : 0.9, height: i % 3 ? 1.95 : 1.4, position: new Vec3(x, alt(Math.floor(x), Math.floor(z)) + 1, z) }; }
const mov = new Movements(bot);
if (process.env.EVITAR) mov.entitiesToAvoid.add('zombie');
mov.canDig = false; mov.allow1by1towers = false; mov.allowParkour = false; mov.allowSprinting = true;
if (process.env.PARCHE) { require(process.env.PARCHE).instalar(Movements); }
const casos = [[0, 0, 40, 25], [-30, -20, 35, 30], [10, 50, -40, -35], [-60, 10, 60, -10], [20, 20, 22, 21]];
function ruta(a) {
  const [sx, sz, gx, gz] = a;
  const sy = alt(sx, sz) + 1;
  bot.entity.position = new Vec3(sx + 0.5, sy, sz + 0.5);
  const start = new Move(sx, sy, sz, mov.countScaffoldingItems(), 0);
  const goal = new goals.GoalNear(gx, alt(gx, gz) + 1, gz, 1);
  mov.clearCollisionIndex(); mov.updateCollisionIndex();
  const t0 = process.cpuUsage();
  const as = new AStar(start, mov, goal, 60000, 1e9, -1);
  const r = as.compute();
  const t1 = process.cpuUsage(t0);
  return { st: r.status, nodos: r.visitedNodes, largo: r.path.length, ms: (t1.user + t1.system) / 1000, hash: r.path.map((p) => p.hash).join('|') };
}
const insp = require('inspector'); const ses = new insp.Session(); ses.connect();
for (let i = 0; i < 2; i++) for (const c of casos) ruta(c);
if (process.env.PROFILE_OUT) { ses.post('Profiler.enable'); ses.post('Profiler.start'); }
const res = casos.map(ruta);
let tot = 0;
for (const r of res) { tot += r.ms; console.log(r.st, 'nodos', r.nodos, 'largo', r.largo, 'ms', r.ms.toFixed(0), 'us/nodo', (r.ms * 1000 / Math.max(1, r.nodos)).toFixed(1)); }
console.log('TOTAL ms', tot.toFixed(0), JSON.stringify(process.env.PARCHE ? require(process.env.PARCHE).resumen(mov) : null));
if (process.env.PROFILE_OUT) ses.post('Profiler.stop', (e, r) => { require('fs').writeFileSync(process.env.PROFILE_OUT, JSON.stringify(r.profile)); });
const crypto = require('crypto');
console.log('HASH', crypto.createHash('md5').update(res.map((r) => r.st + r.hash).join('#')).digest('hex'));
