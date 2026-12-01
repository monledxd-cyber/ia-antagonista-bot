const os = require('os'), path = require('path');
const mc = require('flying-squid');
const { Vec3 } = require('vec3');
const reg = require('prismarine-registry')('1.21.4');
const PUERTO = Number(process.env.PUERTO || 25570);
const server = mc.createMCServer({
  motd: 'prueba local', port: PUERTO, 'max-players': 5, 'online-mode': false, logging: false, gameMode: 0, difficulty: 0,
  worldFolder: process.env.MUNDO || path.join(os.tmpdir(), 'am-dev-mundo'), generation: { name: 'grass_field', options: {} }, kickTimeout: 60000, plugins: {}, modpe: false,
  'view-distance': 4, 'player-list-text': { header: 'x', footer: 'x' }, 'everybody-op': true, 'max-entities': 50, version: '1.21.4',
});
server.on('listening', async () => {
  while (!server.overworld) await new Promise((r) => setTimeout(r, 200));
  const w = server.overworld;
  const log = reg.blocksByName.oak_log.defaultState, hoja = reg.blocksByName.oak_leaves.defaultState;
  const arboles = [[8, 6], [-9, 10], [14, -7], [-13, -12], [20, 15], [-22, 5], [5, -20], [26, -9], [-6, 28], [30, 22], [-30, -20], [12, 34]];
  for (const [x, z] of arboles) {
    for (let y = 51; y <= 54; y++) await w.setBlockStateId(new Vec3(x, y, z), log);
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) for (let y = 54; y <= 56; y++) if (!(dx === 0 && dz === 0 && y <= 54)) await w.setBlockStateId(new Vec3(x + dx, y, z + dz), hoja);
  }
  console.log('servidor listo en', PUERTO, 'arboles', arboles.length);
});
server.on('error', (e) => console.log('error', e));
