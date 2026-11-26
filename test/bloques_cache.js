const mc = '1.21.4';
const reg = require('prismarine-registry')(mc);
const Chunk = require('prismarine-chunk')(reg);
const World = require('prismarine-world')(mc);
const { Vec3 } = require('vec3');
const EventEmitter = require('events');
const assert = require('assert');
const { Movements, goals } = require('mineflayer-pathfinder');
const Move = require('mineflayer-pathfinder/lib/move');
const AStar = require('mineflayer-pathfinder/lib/astar');
const B = reg.blocksByName;
const w = new World(() => new Chunk({ minY: -64, worldHeight: 384 })).sync;
const bot = new EventEmitter();
bot.registry = reg; bot.world = w; bot.game = { minY: -64, height: 384 };
bot.entity = { position: new Vec3(0.5, 70, 0.5), onGround: true, effects: {} };
bot._client = new EventEmitter(); bot.version = mc;
bot.supportFeature = () => false;
bot.entities = {}; bot.inventory = { items: () => [] }; bot.pathfinder = { bestHarvestTool: () => null };
require('mineflayer/lib/plugins/blocks.js')(bot, {});
for (const ev of ['blockUpdate', 'chunkColumnLoad', 'chunkColumnUnload']) w.on(ev, (...a) => bot.emit(ev, ...a));
let seed = 5;
const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
const N = 3;
for (let cx = -N; cx <= N; cx++) for (let cz = -N; cz <= N; cz++) w.setColumn(cx, cz, new Chunk({ minY: -64, worldHeight: 384 }));
const alt = (x, z) => 68 + Math.round(3 * Math.sin(x / 7) + 3 * Math.cos(z / 9) + 1.5 * Math.sin((x + z) / 4));
for (let x = -N * 16; x < N * 16; x++) for (let z = -N * 16; z < N * 16; z++) {
  const h = alt(x, z);
  for (let y = 60; y <= h; y++) w.setBlockStateId(new Vec3(x, y, z), (y === h ? B.grass_block : y > h - 3 ? B.dirt : B.stone).defaultState);
  if (h < 66) for (let y = h + 1; y <= 66; y++) w.setBlockStateId(new Vec3(x, y, z), B.water.defaultState);
}
for (let i = 0; i < 40; i++) {
  const x = Math.floor(rnd() * N * 32 - N * 16), z = Math.floor(rnd() * N * 32 - N * 16), h = alt(x, z);
  if (h < 66) continue;
  for (let y = 1; y <= 5; y++) w.setBlockStateId(new Vec3(x, h + y, z), B.oak_log.defaultState);
  for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) for (let dy = 4; dy <= 7; dy++) if (Math.abs(dx) + Math.abs(dz) + (dy > 5 ? 1 : 0) < 4 && !(dx === 0 && dz === 0 && dy < 6)) w.setBlockStateId(new Vec3(x + dx, h + dy, z + dz), B.oak_leaves.defaultState);
}
for (let i = 0; i < 12; i++) { const x = rnd() * 80 - 40, z = rnd() * 80 - 40; bot.entities[i + 10] = { id: i + 10, name: i % 3 ? 'zombie' : 'cow', width: i % 3 ? 0.6 : 0.9, height: i % 3 ? 1.95 : 1.4, position: new Vec3(x, alt(Math.floor(x), Math.floor(z)) + 1, z) }; }
const mov = (canDig) => { const m = new Movements(bot); m.canDig = canDig; m.allow1by1towers = false; m.allowParkour = false; return m; };
const casos = [[0, 0, 40, 25], [-30, -20, 35, 30], [10, 40, -40, -35], [20, 20, 22, 21]];
const rutas = (m) => casos.map(([sx, sz, gx, gz]) => {
  const sy = alt(sx, sz) + 1;
  bot.entity.position = new Vec3(sx + 0.5, sy, sz + 0.5);
  m.clearCollisionIndex(); m.updateCollisionIndex();
  const r = new AStar(new Move(sx, sy, sz, 0, 0), m, new goals.GoalNear(gx, alt(gx, gz) + 1, gz, 1), 20000, 1e9, 24).compute();
  return r.status + ':' + r.visitedNodes + ':' + r.path.map((p) => p.hash).join('|');
});
const sondas = [];
for (let i = 0; i < 400; i++) sondas.push([new Vec3(Math.floor(rnd() * 80 - 40), 60 + Math.floor(rnd() * 20), Math.floor(rnd() * 80 - 40)), Math.floor(rnd() * 3) - 1, Math.floor(rnd() * 5) - 2, Math.floor(rnd() * 3) - 1]);
for (const e of Object.values(bot.entities)) for (let dx = -1; dx <= 1; dx++) for (let dy = 0; dy <= 2; dy++) sondas.push([new Vec3(Math.floor(e.position.x), Math.floor(e.position.y), Math.floor(e.position.z)), dx, dy, 0]);
const M0 = mov(false), D0 = mov(true);
const baseA = rutas(M0), baseD = rutas(D0);
M0.clearCollisionIndex(); M0.updateCollisionIndex(); M0.updateCollisionIndex();
const entBase = sondas.map(([p, a, b, c]) => M0.getNumEntitiesAt(p, a, b, c));
const bloqBase = sondas.map(([p, a, b, c]) => { const k = M0.getBlock(p, a, b, c); return [k.name, k.safe, k.physical, k.liquid, k.height, k.position && k.position.toString()].join(); });
const R = require('../bloques_cache');
assert.strictEqual(R.instalar(Movements), true);
assert.strictEqual(R.instalar(Movements), false);
const M1 = mov(false), D1 = mov(true);
assert.deepStrictEqual(rutas(M1), baseA, 'rutas iguales');
assert.deepStrictEqual(rutas(D1), baseD, 'rutas iguales con dig');
M1.clearCollisionIndex(); M1.updateCollisionIndex(); M1.updateCollisionIndex();
assert.deepStrictEqual(sondas.map(([p, a, b, c]) => M1.getNumEntitiesAt(p, a, b, c)), entBase, 'entidades iguales');
assert.ok(entBase.some((x) => x > 0), 'hay interseccion de entidades');
const bloqNuevo = () => sondas.map(([p, a, b, c]) => { const k = M1.getBlock(p, a, b, c); return [k.name, k.safe, k.physical, k.liquid, k.height, k.position && k.position.toString()].join(); });
assert.deepStrictEqual(bloqNuevo(), bloqBase, 'bloques iguales');
assert.deepStrictEqual(bloqNuevo(), bloqBase, 'bloques iguales con cache caliente');
assert.ok(R.resumen(M1).hits > 0 && R.resumen(M1).n > 0);

const p = new Vec3(5, alt(5, 5) + 1, 5);
const antes = M1.getBlock(p, 0, 0, 0);
assert.strictEqual(antes.name, 'air');
w.setBlockStateId(p, B.stone.defaultState);
assert.strictEqual(M1.getBlock(p, 0, 0, 0).name, 'stone', 'blockUpdate invalida');
assert.strictEqual(M1.getBlock(p, 0, 0, 0).physical, true);
w.setBlockStateId(p, B.air.defaultState);
assert.strictEqual(M1.getBlock(p, 0, 0, 0).name, 'air');

const q = new Vec3(6, alt(6, 6) + 1, 6);
M1.getBlock(q, 0, 0, 0);
bot.emit('chunkColumnLoad', new Vec3(0, 0, 0));
assert.strictEqual(R.resumen(M1).n, 0, 'chunk limpia');

assert.strictEqual(M1.getBlock(null, 0, 0, 0).physical, false);
assert.strictEqual(M1.getBlock(new Vec3(1000, 70, 1000), 0, 0, 0).physical, false, 'chunk no cargado');
assert.strictEqual(M1.getBlock(new Vec3(1000, 70, 1000), 0, 0, 0).height, 0);
const fr = M1.getBlock(new Vec3(5.5, alt(5, 5), 5.5), 0, 0, 0);
assert.ok(fr && typeof fr.height === 'number');
M1.allowEntityDetection = false;
assert.strictEqual(M1.getNumEntitiesAt(p, 0, 0, 0), 0);
const nl = bot.listenerCount('blockUpdate');
for (let i = 0; i < 30; i++) { const m = mov(true); m.getBlock(p, 0, 0, 0); m.getBlock(q, 0, 0, 0); }
assert.strictEqual(bot.listenerCount('blockUpdate'), nl, 'no acumula listeners por Movements');
assert.strictEqual(bot.listenerCount('chunkColumnLoad') <= 2, true);
const otro = mov(false);
otro.getBlock(p, 0, 0, 0);
w.setBlockStateId(p, B.stone.defaultState);
assert.strictEqual(otro.getBlock(p, 0, 0, 0).name, 'stone', 'cada instancia se invalida');
w.setBlockStateId(p, B.air.defaultState);
console.log('bloques_cache ok ' + JSON.stringify(R.resumen(M1)));
