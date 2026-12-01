const raiz = require('path').join(__dirname, '..');
process.chdir(raiz);
const fs = require('fs');
const mineflayer = require(raiz + '/node_modules/mineflayer');
const bot = mineflayer.createBot({ host: '127.0.0.1', port: Number(process.env.PUERTO || 25570), username: 'bench2', version: '1.21.4', auth: 'offline' });
const ses = new (require('inspector').Session)();
bot.once('spawn', async () => {
  await new Promise((r) => setTimeout(r, 6000));
  if (process.env.RAPIDO) require(raiz + '/bloques_rapido.js').instalar(bot);
  const viejo = process.env.VIEJO;
  const mod = viejo ? require(require('path').resolve(viejo)) : require(raiz + '/sitio.js');
  const ruta = '/tmp/am-sitio-' + process.pid + '.json';
  const s = mod.crearSitio(bot, ruta);
  s.mejor(bot.entity.position, 40);
  if (process.env.PROFILE_OUT) { ses.connect(); ses.post('Profiler.enable'); ses.post('Profiler.start'); }
  const n = Number(process.env.REP || 3), t0 = process.cpuUsage();
  let r;
  for (let i = 0; i < n; i++) r = s.mejor(bot.entity.position, 40);
  const u = process.cpuUsage(t0);
  console.log(viejo ? 'viejo' : 'nuevo', 'ms por llamada', ((u.user + u.system) / 1000 / n).toFixed(0), JSON.stringify(r && { p: r.pos.toString(), v: r.valor }), 'pos', bot.entity.position.toString());
  const fin = () => { try { fs.unlinkSync(ruta); } catch (e) { /* ok */ } process.exit(0); };
  if (process.env.PROFILE_OUT) ses.post('Profiler.stop', (e, p) => { fs.writeFileSync(process.env.PROFILE_OUT, JSON.stringify(p.profile)); fin(); });
  else fin();
});
bot.on('error', (e) => { console.log('error', e.message); process.exit(1); });
