// Autoabastecimiento: cuando esta tranquilo (nadie cerca) junta madera, piedra, carbon y hierro, cocina en horno,
// caza comida, y fabrica herramientas, armadura, escudo, cubo, flechas y TNT. Un paso por ciclo; se aborta si aparece alguien.
const { Vec3 } = require('vec3');
const diag = require('./diag');
const { ignorado } = require('./modo');

function crearAbasto(bot, o) {
  const { goals } = o;
  const IC = bot._items;
  const ext = (re, f) => ({ test: (n) => re.test(n) || (!!IC && f(n)), source: re.source });
  const ON = process.env.IA_ABASTO !== '0';
  const tratos = new Map();
  const fallosCtx = {};
  const firmaInv = () => items().reduce((a, i) => a + i.count, 0);
  const marcarFallo = (n, ms) => { fallos[n] = Date.now() + ms; fallosCtx[n] = { p: bot.entity.position.clone(), inv: firmaInv() }; };
  let activo = false, ultima = 0, fallos = {}, sinHallazgo = 0, ultimoOk = false;
  const hab = require('./habilidades').crearHabilidades(bot, require('path').join(__dirname, process.env.IA_HABILIDADES || 'habilidades_am.json'));
  bot._hab = hab;
  const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
  const items = () => bot.inventory.items();
  const cuenta = (re) => items().filter((i) => re.test(i.name)).reduce((a, i) => a + i.count, 0);
  const tiene = (re) => cuenta(re) > 0;
  const HOSTIL = /^(zombie|husk|drowned|skeleton|stray|bogged|spider|cave_spider|creeper|witch|pillager|vindicator|evoker|ravager|phantom|slime|magma_cube|blaze|ghast|hoglin|zoglin|wither_skeleton|zombie_villager|zombified_piglin_hostil)$/;
  const hostiles = (r) => Object.values(bot.entities).filter((e) => e !== bot.entity && e.position && HOSTIL.test(e.name || '') && e.position.distanceTo(bot.entity.position) < r).length;
  const libre = () => o.tranquilo() && !bot._abortarPaso && !jugadorCerca(bot._modoEquipo > Date.now() ? 14 : 24) && !(hostiles(14) >= 1 || hostiles(24) >= 2);
  function jugadorCerca(r) {
    return Object.values(bot.entities).some((e) => e.type === 'player' && e.username !== bot.username && !ignorado(bot, e) && e.position.distanceTo(bot.entity.position) < r);
  }
  const idsRe = new Map(), cacheB = new Map();
  const bloqueN = (re, d = 24) => {
    d = Math.min(d, 32);
    const k = re.source + '|' + d, c = cacheB.get(k), ahora = Date.now();
    if (c && (ahora - c.t < (c.r ? 4000 : 12000) || bot._atraso > 100) && (!c.r || bot.blockAt(c.r.position) === c.r)) return c.r;
    let ids = idsRe.get(re.source);
    if (!ids) { ids = Object.values(bot.registry.blocksByName).filter((b) => re.test(b.name)).map((b) => b.id); idsRe.set(re.source, ids); }
    if (c && ahora < (bot._pausaBusq || 0)) return c.r;
    const r = ids.length ? bot.findBlock({ maxDistance: d, matching: ids }) : null;
    cacheB.set(k, { t: ahora, r });
    return r;
  };

  async function colocar(nombre) {
    const it = items().find((i) => i.name === nombre);
    if (!it) return null;
    const p = bot.entity.position.floored();
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [2, 0], [-2, 0], [0, 2], [0, -2]]) {
      const pos = p.offset(dx, 0, dz), suelo = bot.blockAt(pos.offset(0, -1, 0)), aire = bot.blockAt(pos);
      if (suelo && aire && suelo.boundingBox === 'block' && aire.name === 'air') {
        try {
          await bot.equip(it, 'hand');
          await bot.placeBlock(suelo, new Vec3(0, 1, 0));
          return bot.blockAt(pos);
        } catch (e) { /* prueba otra celda */ }
      }
    }
    return null;
  }

  // Fabrica con las recetas de minecraft-data; la mesa solo se exige si la receta la pide.
  async function craftear(nombre, n = 1) {
    const def = bot.registry.itemsByName[nombre];
    if (!def) return false;
    let mesa = bloqueN(/^crafting_table$/, 16);
    let rec = bot.recipesFor(def.id, null, n, mesa || null)[0];
    if (!rec) return false;
    if (rec.requiresTable) {
      if (!mesa) return false;
      if (mesa.position.distanceTo(bot.entity.position) > 3.5 && !(await o.irCerca(bot, mesa.position))) return false;
    }
    try { await bot.craft(rec, n, rec.requiresTable ? mesa : null); return true; } catch (e) { if (process.env.AM_INV_LOG === '1') console.log('[abasto] craft ' + nombre + ': ' + e.message); return false; }
  }
  async function aTablones() {
    const tr = items().find((i) => /_log$/.test(i.name));
    if (!tr) return false;
    return craftear(tr.name.replace('_log', '_planks'), 1);
  }

  async function mesa() {
    if (bloqueN(/^crafting_table$/, 16)) return true;
    if (!tiene(/_planks$/) && !(await aTablones())) return false;
    if (cuenta(/_planks$/) < 4 && !(await aTablones())) return false;
    if (!tiene(/^crafting_table$/) && !(await craftear('crafting_table'))) return false;
    return !!(await colocar('crafting_table'));
  }

  // Cocina/funde: horno colocado cerca, combustible y entrada; espera y recoge.
  let hornoPend = null;
  async function recogerHorno() {
    if (!hornoPend) return 'nada';
    const h = bot.blockAt(hornoPend);
    if (!h || !/furnace/.test(h.name)) { hornoPend = null; return 'nada'; }
    if (h.position.distanceTo(bot.entity.position) > 3.5 && !(await o.irCerca(bot, h.position))) return false;
    const f = await bot.openFurnace(h);
    try {
      for (let i = 0; i < 4 && f.outputItem(); i++) { await f.takeOutput().catch(() => {}); await dormir(150); }
      if (!f.inputItem() && !f.outputItem()) hornoPend = null;
    } finally { try { f.close(); } catch (e) { /* ignorar */ } }
    return true;
  }
  async function cocinar(entrada) {
    const n = cuenta(new RegExp('^' + entrada + '$'));
    if (!n) return false;
    let horno = bloqueN(/^furnace$/, 16);
    if (!horno) {
      if (!tiene(/^furnace$/)) { if (cuenta(/^cobblestone$/) < 8 || !(await craftear('furnace'))) return false; }
      horno = await colocar('furnace');
      if (!horno) return false;
    }
    if (horno.position.distanceTo(bot.entity.position) > 3.5 && !(await o.irCerca(bot, horno.position))) return false;
    const fuel = items().find((i) => i.name === 'coal' || i.name === 'charcoal') || items().find((i) => /_planks$/.test(i.name)) || items().find((i) => /_log$/.test(i.name));
    const fuelX = fuel || (IC && items().find((i) => IC.es(i.name, 'combustible')));
    if (!fuelX) return false;
    const f = await bot.openFurnace(horno);
    try {
      const cant = Math.min(n, 16);
      await f.putFuel(fuelX.type, null, Math.min(fuelX.count, /coal|charcoal/.test(fuelX.name) ? 2 : 8));
      try { if (IC && f.fuelItem && f.fuelItem()) IC.aprender(fuelX.name, 'fuel'); } catch (e) { /* ignorar */ }
      await f.putInput(bot.registry.itemsByName[entrada].id, null, cant);
      hornoPend = horno.position.clone();
      const limite = Date.now() + cant * 10_500 + 3000;
      while (Date.now() < limite && libre()) {
        await dormir(1000);
        if (f.outputItem()) { try { await f.takeOutput(); } catch (e) { /* sigue */ } }
        const ent = f.inputItem();
        if (!ent && !f.outputItem()) break;
      }
      if (f.outputItem()) await f.takeOutput().catch(() => {});
      if (!f.inputItem() && !f.outputItem()) hornoPend = null;
    } finally { try { f.close(); } catch (e) { /* ignorar */ } }
    return true;
  }

  async function cazar(re) {
    const presa = Object.values(bot.entities).filter((e) => re.test(e.name || '') && e.position.distanceTo(bot.entity.position) < 32)
      .sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position))[0];
    if (!presa) return false;
    const arma = items().find((i) => /_sword$/.test(i.name)) || items().find((i) => /_axe$/.test(i.name));
    if (arma) await bot.equip(arma, 'hand').catch(() => {});
    const fin = Date.now() + 25_000;
    while (Date.now() < fin && bot.entities[presa.id] && libre()) {
      const d = presa.position.distanceTo(bot.entity.position);
      if (d > 2.8) { try { bot.pathfinder.setGoal(new goals.GoalNear(presa.position.x, presa.position.y, presa.position.z, 2)); } catch (e) { /* ignorar */ } }
      else { try { bot.pathfinder.setGoal(null); await bot.lookAt(presa.position.offset(0, presa.height / 2, 0), true); bot.attack(presa); } catch (e) { /* ignorar */ } }
      await dormir(450);
    }
    // recoge lo que soltaron
    await dormir(500);
    const drop = Object.values(bot.entities).find((e) => e.name === 'item' && e.position.distanceTo(bot.entity.position) < 8);
    if (drop) { try { bot.pathfinder.setGoal(new goals.GoalNear(drop.position.x, drop.position.y, drop.position.z, 0.5)); await dormir(1500); } catch (e) { /* ignorar */ } }
    return true;
  }

  async function llenarCubo() {
    const cubo = items().find((i) => i.name === 'bucket');
    const agua = bloqueN(/^water$/, 24);
    if (!cubo || !agua) return false;
    if (!(await o.irCerca(bot, agua.position))) return false;
    await bot.equip(cubo, 'hand');
    await bot.lookAt(agua.position.offset(0.5, 0.5, 0.5), true);
    bot.activateItem();
    await dormir(500);
    return !!items().find((i) => i.name === 'water_bucket');
  }

  let ultRumbo = null;
  async function explorar(min = 25, max = 80) {
    const p = bot.entity.position, d = min + Math.random() * (max - min);
    const a = ultRumbo !== null && Math.random() < 0.35 ? ultRumbo + (Math.random() - 0.5) * 0.8 : Math.random() * Math.PI * 2;
    ultRumbo = a;
    try { bot.pathfinder.setGoal(new goals.GoalNear(p.x + Math.cos(a) * d, p.y, p.z + Math.sin(a) * d, 3)); } catch (e) { /* ignorar */ }
    for (let t = 0, tope = 4 + d * 0.35; t < tope; t += 0.7) {
      await dormir(500 + Math.random() * 400);
      if (!libre() || !bot.pathfinder.isMoving()) break;
    }
    try { bot.pathfinder.setGoal(null); } catch (e) { /* ignorar */ }
  }
  const alcance = {};
  let proxBusqueda = 0;
  const hallado = {};
  function buscarVar(nombre, re, min = 24) {
    const r = Math.min(bot._atraso > 100 ? 40 : 64, Math.round(min * (1 + Math.random() * 1.2) + (alcance[nombre] || 0) * 12));
    let ids = idsRe.get(re.source);
    if (!ids) { ids = Object.values(bot.registry.blocksByName).filter((b) => re.test(b.name)).map((b) => b.id); idsRe.set(re.source, ids); }
    if (!ids.length) return null;
    const t0 = Date.now();
    const c = hallado[nombre];
    if (c) {
      try {
        const bl = bot.blockAt(c);
        if (bl && ids.includes(bl.id) && bot.entity.position.distanceTo(c) <= r) return bl;
      } catch (e) { /* ignorar */ }
      delete hallado[nombre];
    }
    const pausa = t0 < proxBusqueda || t0 < (bot._pausaBusq || 0);
    const tope = pausa ? 24 : process.env.RENDER ? 48 : 64;
    let b = null;
    for (const rr of [16, 32, 48, 64]) {
      b = bot.findBlock({ maxDistance: Math.min(rr, r, tope), matching: ids });
      if (b || rr >= r || rr >= tope || Date.now() - t0 > 2500) break;
    }
    const gasto = Date.now() - t0;
    if (gasto > 100) proxBusqueda = Date.now() + gasto * 4;
    if (b) hallado[nombre] = b.position.clone();
    return b;
  }

  // ===== Mineria real, obsidiana, base con cofre, recuperacion tras morir y prioridades =====
  const fs = require('fs');
  const path = require('path');
  const ARCH_BASE = process.env.IA_BASE || path.join(__dirname, 'base_am.json');
  let base = null, muerte = null, mina = null, sinMenasDesde = 0;
  try { base = JSON.parse(fs.readFileSync(ARCH_BASE, 'utf8')); } catch (e) { base = null; }
  bot._cofreBase = () => base;
  const ponerRefugio = () => { try { if (base && bot._fijarBase) bot._fijarBase(new Vec3(base.x, base.y, base.z)); } catch (e) { /* ignorar */ } };
  ponerRefugio();
  const guardarBase = () => { try { fs.writeFileSync(ARCH_BASE, JSON.stringify(base)); } catch (e) { /* disco de solo lectura */ } };
  bot.on('death', () => { if (bot.entity) muerte = { p: bot.entity.position.clone(), t: Date.now() }; mina = null; });
  const COMIDA = { test: (n) => (/^(cooked_beef|cooked_porkchop|cooked_mutton|cooked_chicken|cooked_cod|cooked_salmon|cooked_rabbit|bread|apple|golden_apple|carrot|baked_potato)$/.test(n) || (!!IC && IC.comidaBuena(n))) && !(IC && IC.comidaMala(n)) };
  const CRUDO = ext(/^(beef|porkchop|mutton|chicken|cod|salmon|rabbit|potato)$/, (n) => IC.crudo(n));
  const noche = () => bot.time && bot.time.timeOfDay >= 13000 && bot.time.timeOfDay < 23000;
  const enSuperficie = () => bot.entity.position.y > 50;
  const armaduraCompleta = () => [5, 6, 7, 8].every((s) => bot.inventory.slots[s]);
  const distA = (p) => Math.hypot(p.x - bot.entity.position.x, p.y - bot.entity.position.y, p.z - bot.entity.position.z);

  // Camina excavando: un Movements aparte con canDig. El pathfinder ya evita romper bloques pegados a liquidos.
  async function cavar(x, y, z, ms = 25000) {
    const M = new o.Movements(bot);
    M.canDig = true; M.allow1by1towers = false; M.allowParkour = false; M.scafoldingBlocks = [];
    for (const n of ['chest', 'furnace', 'crafting_table', 'torch', 'wall_torch']) { const d = bot.registry.blocksByName[n]; if (d) M.blocksCantBreak.add(d.id); }
    for (const n of ['lava', 'magma_block', 'fire', 'cactus', 'sweet_berry_bush']) { const d = bot.registry.blocksByName[n]; if (d) M.blocksToAvoid.add(d.id); }
    let ult = bot.entity.position.clone(), quieto = Date.now();
    try {
      bot.pathfinder.setMovements(M);
      bot.pathfinder.setGoal(new goals.GoalNear(x, y, z, 1));
      const fin = Date.now() + ms;
      while (Date.now() < fin && libre() && bot.health > 10) {
        await dormir(250);
        if (distA({ x, y, z }) <= 2.2) return true;
        if (bot.entity.position.distanceTo(ult) > 0.6) { ult = bot.entity.position.clone(); quieto = Date.now(); }
        else if (Date.now() - quieto > 5000) return false;
      }
      return distA({ x, y, z }) <= 2.5;
    } finally {
      try { bot.pathfinder.setGoal(null); bot.pathfinder.setMovements(bot._movBase || o.base()); } catch (e) { /* ignorar */ }
    }
  }
  const vista = (bl) => {
    try {
      const ojo = bot.entity.position.offset(0, bot.entity.height * 0.9, 0), c = bl.position.offset(0.5, 0.5, 0.5), dir = c.minus(ojo), len = dir.norm();
      const r = bot.world.raycast(ojo, dir.normalize(), Math.min(6, len + 0.5));
      return r && r.position ? (r.position.equals(bl.position) ? null : r) : null;
    } catch (e) { return null; }
  };
  async function romper(b) {
    let bl = bot.blockAt(b.position);
    if (!bl || !bot.canDigBlock(bl)) return false;
    for (let i = 0; i < 4; i++) {
      const tapa = vista(bl);
      if (!tapa) break;
      const t = bot.blockAt(tapa.position);
      if (!t || t.boundingBox !== 'block' || !bot.canDigBlock(t) || /^(chest|furnace|crafting_table|bedrock|obsidian)$/.test(t.name) || peligrosa(t.position)) return false;
      try { await o.herramienta(bot, t); await bot.dig(t); } catch (e) { return false; }
    }
    bl = bot.blockAt(b.position);
    if (!bl || !bot.canDigBlock(bl)) return false;
    try { await o.herramienta(bot, bl); await bot.dig(bl); return true; } catch (e) { return false; }
  }
  const pico = () => items().some((i) => /_pickaxe$/.test(i.name) && /stone|iron|diamond|netherite/.test(i.name));
  const picoHierro = () => items().some((i) => /^(iron|diamond|netherite)_pickaxe$/.test(i.name));
  const regexMenas = () => {
    const q = [];
    if (cuenta(/^(raw_iron|iron_ingot)$/) < 26) q.push('iron');
    if (cuenta(/^coal$/) < 6) q.push('coal');
    if (picoHierro() && cuenta(/^diamond$/) < 6 && !tiene(/^diamond_pickaxe$/)) q.push('diamond');
    else if (picoHierro() && cuenta(/^diamond$/) < 3) q.push('diamond');
    return q.length ? new RegExp('^(deepslate_)?(' + q.join('|') + ')_ore$') : null;
  };
  const antorchas = async () => {
    if (!tiene(/^crafting_table$/) && !bloqueN(/^crafting_table$/, 16) && cuenta(/_planks$/) >= 4) await craftear('crafting_table');
  };

  // Sesion de mina: baja en diagonal excavando, abre ramas a esa profundidad, recoge menas y regresa a la superficie.
  let forzarMina = null;
  async function paso_mina() {
    const re = (mina && mina.re) || (forzarMina && forzarMina.re) || regexMenas();
    if (!re) return 'nada';
    if (!mina) {
      if (!pico() || bot.health < 16 || cuenta(COMIDA) < 3 || !libre()) return 'nada';
      const necesitaDiamante = /diamond/.test(re.source);
      const d = [[1, 0], [-1, 0], [0, 1], [0, -1]][Math.floor(Math.random() * 4)];
      mina = { fase: 'bajar', d, sup: bot.entity.position.clone(), y: forzarMina ? forzarMina.y : (necesitaDiamante ? -50 : 14), re: forzarMina ? forzarMina.re : null, legs: 0, t0: Date.now() };
      console.log('[abasto] inicia mina hacia y=' + mina.y);
    }
    const p = bot.entity.position;
    if (Date.now() - mina.t0 > 6 * 60_000 || bot.health < 12 || (cuenta(COMIDA) < 1 && bot.food < 8)) mina.fase = 'subir';
    await antorchas();
    if (mina.fase === 'bajar') {
      if (p.y <= mina.y + 2) { mina.fase = 'rama'; return true; }
      const ok = await cavar(p.x + mina.d[0] * 14, Math.max(mina.y, p.y - 10), p.z + mina.d[1] * 14, 30000);
      if (!ok) { mina.d = [[1, 0], [-1, 0], [0, 1], [0, -1]][Math.floor(Math.random() * 4)]; if (++mina.legs > 8) mina.fase = 'subir'; }
      return true;
    }
    if (mina.fase === 'rama') {
      const ore = bot.findBlock({ maxDistance: 24, matching: (b) => b && re.test(b.name) });
      if (ore) {
        if (await cavar(ore.position.x, ore.position.y, ore.position.z, 20000)) { await romper(ore); sinMenasDesde = Date.now(); }
        return true;
      }
      if (mina.legs++ >= 7) { mina.fase = 'subir'; return true; }
      if (mina.legs % 3 === 0) mina.d = [mina.d[1], mina.d[0]]; // gira para no abrir un solo tunel
      await cavar(p.x + mina.d[0] * 10, p.y, p.z + mina.d[1] * 10, 25000);
      return true;
    }
    // subir
    const ok = await cavar(mina.sup.x, mina.sup.y, mina.sup.z, 40000);
    if (ok || distA(mina.sup) < 4) { console.log('[abasto] fin de mina'); mina = null; }
    else if (Date.now() - mina.t0 > 12 * 60_000) mina = null;
    return true;
  }

  // Obsidiana: agua sobre una fuente de lava, y se pica con pico de diamante.
  async function paso_obsidiana() {
    if (cuenta(/^obsidian$/) >= (nether.quiere() ? 12 : 6) || !tiene(/^diamond_pickaxe$/) || !tiene(/^water_bucket$/)) return 'nada';
    const lava = bot.findBlock({ maxDistance: 22, matching: (b) => b && b.name === 'lava' && b.metadata === 0 });
    if (!lava) return 'nada';
    if (!(await o.irCerca(bot, lava.position, 15000))) return false;
    const cubo = items().find((i) => i.name === 'water_bucket');
    await bot.equip(cubo, 'hand');
    await bot.lookAt(lava.position.offset(0.5, 0.9, 0.5), true);
    bot.activateItem();
    await dormir(900);
    const ob = bot.blockAt(lava.position);
    if (ob && ob.name === 'obsidian') return romper(ob);
    return false;
  }

  // Base: cofre (y mesa y horno al lado) en el primer sitio comodo; guarda el sobrante.
  async function paso_base() {
    if (base) return 'nada';
    if (cuenta(/_planks$/) < 8 + 4 && cuenta(/_log$/) < 4) return 'nada';
    if (!tiene(/^chest$/)) { if (cuenta(/_planks$/) < 8) await aTablones(); if (!(await craftear('chest'))) return false; }
    const rb = bot._base && bot._base();
    if (rb && distA(rb) > 8) { try { await o.irCerca(bot, rb); } catch (e) { /* seguir */ } }
    const c = await colocar('chest');
    if (!c) return false;
    base = { x: c.position.x, y: c.position.y, z: c.position.z };
    guardarBase();
    ponerRefugio();
    if (!bloqueN(/^crafting_table$/, 6)) await mesa();
    console.log('[abasto] base creada en', base.x, base.y, base.z);
    return true;
  }
  const CONSERVAR = /(_sword|_axe|_pickaxe|_shovel|_helmet|_chestplate|_leggings|_boots)$|^(shield|bow|crossbow|arrow|totem_of_undying|ender_pearl|water_bucket|bucket|mace|trident|wind_charge|end_crystal|obsidian|tnt|torch|crafting_table|furnace|chest|golden_apple|enchanted_golden_apple|gunpowder|diamond|iron_ingot|raw_iron|coal|stick|flint|feather)$|^cooked_|^(bread|apple|carrot|baked_potato)$/;
  async function paso_guardar() {
    if (!base) return 'nada';
    const usados = items().length;
    const sobra = items().filter((i) => !(CONSERVAR.test(i.name) || (IC && IC.conserva(i.name))) || (i.name === 'cobblestone' && i.count > 32));
    if (usados < 28 && sobra.length < 8) return 'nada';
    const cofre = bot.blockAt(new Vec3(base.x, base.y, base.z));
    if (!cofre || cofre.name !== 'chest') { base = null; guardarBase(); return false; }
    if (distA(base) > 4 && !(await o.irCerca(bot, cofre.position))) return false;
    const c = await bot.openContainer(cofre);
    try {
      for (const it of sobra) {
        const cant = it.name === 'cobblestone' ? it.count - 32 : it.count;
        if (cant > 0) { try { await c.deposit(it.type, null, cant); } catch (e) { break; } }
      }
    } finally { try { c.close(); } catch (e) { /* ignorar */ } }
    return true;
  }
  async function paso_recuperar() {
    if (!muerte) return 'nada';
    if (Date.now() - muerte.t > 5 * 60_000) { muerte = null; return 'nada'; }
    if (distA(muerte.p) > 3 && !(await cavar(muerte.p.x, muerte.p.y, muerte.p.z, 40000))) { if (Date.now() - muerte.t > 150_000) muerte = null; return false; }
    for (let k = 0; k < 8 && libre(); k++) {
      const drop = Object.values(bot.entities).find((e) => e.name === 'item' && e.position.distanceTo(bot.entity.position) < 14);
      if (!drop) break;
      try { bot.pathfinder.setGoal(new goals.GoalNear(drop.position.x, drop.position.y, drop.position.z, 0.6)); } catch (e) { /* ignorar */ }
      await dormir(1600);
    }
    muerte = null;
    return true;
  }
  const irBase = async () => { if (base && distA(base) > 18 && !noche()) await o.irCerca(bot, new Vec3(base.x, base.y, base.z), 20000); };


  // ===== Caza de mobs hostiles por drops y busqueda de items (sueltos y, si IA_SAQUEAR=1, cofres ajenos) =====
  const VALIOSO = ext(/(diamond|iron_ingot|raw_iron|gold_ingot|coal|emerald|ender_pearl|golden_apple|totem_of_undying|obsidian|^tnt$|gunpowder|^string$|^arrow$|^bow$|crossbow|feather|bread|cooked_|^apple$|carrot|baked_potato|bucket|^shield$|_sword$|_pickaxe$|_axe$|_helmet$|_chestplate$|_leggings$|_boots$|^flint$|^stick$|^torch$|wind_charge|^mace$|trident|end_crystal|experience_bottle)/, (n) => IC.valioso(n));
  const libreCaza = () => !jugadorCerca(36) && bot.health > 10 && bot.entity;
  const nombreDrop = (e) => { try { const d = e.getDroppedItem && e.getDroppedItem(); return d ? d.name : ''; } catch (x) { return ''; } };
  async function recoger(re, radio = 12) {
    let n = 0;
    for (let k = 0; k < 10 && libreCaza(); k++) {
      const drop = Object.values(bot.entities).filter((e) => e.name === 'item' && e.position.distanceTo(bot.entity.position) < radio && re.test(nombreDrop(e)))
        .sort((p, q) => p.position.distanceTo(bot.entity.position) - q.position.distanceTo(bot.entity.position))[0];
      if (!drop) break;
      try { bot.pathfinder.setGoal(new goals.GoalNear(drop.position.x, drop.position.y, drop.position.z, 0.5)); } catch (e) { break; }
      for (let t = 0; t < 8 && bot.entities[drop.id]; t++) await dormir(250);
      n++;
    }
    try { bot.pathfinder.setGoal(null); } catch (e) { /* ignorar */ }
    return n;
  }
  // Caza un mob: se acerca, golpea y, si "huida" (creeper), retrocede tras cada golpe para que no explote encima.
  async function cazarMob(re, huida) {
    const buscar = () => Object.values(bot.entities).filter((e) => re.test(e.name || '') && e.position.distanceTo(bot.entity.position) < 30)
      .sort((p, q) => p.position.distanceTo(bot.entity.position) - q.position.distanceTo(bot.entity.position))[0];
    const presa = buscar();
    if (!presa || bot.health < 14 || !items().some((i) => /_(sword|axe)$/.test(i.name))) return false;
    const arma = items().filter((i) => /_sword$/.test(i.name)).pop() || items().find((i) => /_axe$/.test(i.name));
    if (arma) await bot.equip(arma, 'hand').catch(() => {});
    const fin = Date.now() + 30_000; let ult = 0;
    while (Date.now() < fin && bot.entities[presa.id] && libreCaza()) {
      const d = presa.position.distanceTo(bot.entity.position);
      if (d > 3) { try { bot.pathfinder.setGoal(new goals.GoalNear(presa.position.x, presa.position.y, presa.position.z, 2)); } catch (e) { break; } }
      else {
        try { bot.pathfinder.setGoal(null); await bot.lookAt(presa.position.offset(0, presa.height / 2, 0), true); } catch (e) { /* ignorar */ }
        if (Date.now() - ult > 650) {
          ult = Date.now(); bot.attack(presa);
          if (huida) { bot.setControlState('back', true); bot.setControlState('sprint', true); await dormir(700); bot.setControlState('back', false); bot.setControlState('sprint', false); }
        }
      }
      await dormir(220);
    }
    await dormir(400);
    await recoger(VALIOSO, 12);
    return true;
  }
  const saqueados = new Set();
  async function saquear() {
    if (process.env.IA_SAQUEAR !== '1') return 'nada';
    const cofre = bot.findBlock({ maxDistance: 24, matching: (b) => b && /^(chest|barrel)$/.test(b.name) && !saqueados.has(b.position.toString()) && !(base && b.position.x === base.x && b.position.y === base.y && b.position.z === base.z) });
    if (!cofre) return 'nada';
    saqueados.add(cofre.position.toString());
    if (!(await o.irCerca(bot, cofre.position))) return false;
    const c = await bot.openContainer(cofre);
    try {
      for (const it of c.containerItems().filter((i) => VALIOSO.test(i.name)).slice(0, 8)) { try { await c.withdraw(it.type, null, it.count); } catch (e) { break; } }
    } finally { try { c.close(); } catch (e) { /* ignorar */ } }
    console.log('[abasto] cofre saqueado en', cofre.position.toString());
    return true;
  }

  // Cada necesidad devuelve: true si avanzo, false si no pudo (se enfria), 'nada' si no aplica.

  const invMapa = () => { const m = new Map(); for (const i of items()) m.set(i.type, (m.get(i.type) || 0) + i.count); return m; };
  function planear(id, n, inv, prof, pila) {
    if (prof > 4 || pila.has(id)) return null;
    let recs;
    try { recs = bot.recipesAll(id, null, true); } catch (e) { return null; }
    if (!recs || !recs.length) return null;
    const puntaje = (r) => r.delta.filter((d) => d.count < 0).reduce((a, d) => a + Math.min(inv.get(d.id) || 0, -d.count), 0);
    let mejor = null;
    for (const rec of recs.sort((a, b) => puntaje(b) - puntaje(a)).slice(0, 14)) {
      const res = rec.result ? rec.result.count : 1;
      const veces = Math.ceil(n / res);
      let copia = new Map(inv), pasos = [], ok = true;
      for (const d of rec.delta.filter((x) => x.count < 0)) {
        const need = -d.count * veces, have = copia.get(d.id) || 0;
        copia.set(d.id, Math.max(0, have - need));
        if (have >= need) continue;
        const sub = planear(d.id, need - have, copia, prof + 1, new Set([...pila, id]));
        if (!sub) { ok = false; break; }
        pasos = pasos.concat(sub.pasos); copia = sub.inv;
        copia.set(d.id, Math.max(0, (copia.get(d.id) || 0) - (need - have)));
      }
      if (!ok) continue;
      copia.set(id, (copia.get(id) || 0) + res * veces);
      const total = pasos.concat([{ id, veces, mesa: !!rec.requiresTable }]);
      if (!mejor || total.length < mejor.pasos.length) mejor = { pasos: total, inv: copia };
    }
    return mejor;
  }
  async function fabricar(nombre, n = 1) {
    const def = bot.registry.itemsByName[nombre];
    if (!def) return false;
    const plan = planear(def.id, n, invMapa(), 0, new Set());
    if (!plan) return false;
    if (plan.pasos.some((p) => p.mesa) && !(await mesa())) return false;
    for (const p of plan.pasos) {
      const nom = bot.registry.items[p.id].name;
      if (!(await craftear(nom, p.veces))) return false;
    }
    return true;
  }
  bot._planear = planear;
  const DESEOS = [
    { item: 'bow', cuando: () => !tiene(/^(bow|crossbow)$/) },
    { item: 'crossbow', cuando: () => tiene(/^bow$/) && !tiene(/^crossbow$/) },
    { item: 'golden_apple', cuando: () => cuenta(/^golden_apple$/) < 2 },
    { item: 'golden_helmet', cuando: () => cuenta(/^gold_ingot$/) >= 9 && !tiene(/^golden_helmet$/) && !(bot.inventory.slots[5] && bot.inventory.slots[5].name === 'golden_helmet') && !!(bot._metas && bot._metas.hechas().nether) },
    { item: 'paper', n: 3, cuando: () => (tiene(/^elytra$/) || (bot.inventory.slots[6] && bot.inventory.slots[6].name === 'elytra')) && cuenta(/^sugar_cane$/) >= 3 && cuenta(/^paper$/) < 4 },
    { item: 'firework_rocket', n: 3, cuando: () => (tiene(/^elytra$/) || (bot.inventory.slots[6] && bot.inventory.slots[6].name === 'elytra')) && cuenta(/^paper$/) >= 1 && cuenta(/^gunpowder$/) >= 1 && cuenta(/^firework_rocket$/) < 24 },
    { item: 'flint_and_steel', cuando: () => !tiene(/^flint_and_steel$/) },
    { item: 'fishing_rod', cuando: () => !tiene(/^fishing_rod$/) },
    { item: 'piston', n: 4, cuando: () => cuenta(/^piston$/) < 4 },
    { item: 'tripwire_hook', n: 2, cuando: () => cuenta(/^tripwire_hook$/) < 2 },
    { item: 'lever', n: 2, cuando: () => cuenta(/^lever$/) < 2 },
    { item: 'enchanting_table', cuando: () => !tiene(/^enchanting_table$/) && !bloqueN(/^enchanting_table$/, 48) && cuenta(/^obsidian$/) >= 4 && cuenta(/^diamond$/) >= 2 },
    { item: 'brewing_stand', cuando: () => tiene(/^blaze_rod$/) && !tiene(/^brewing_stand$/) && !bloqueN(/^brewing_stand$/, 48) },
    { item: 'blaze_powder', cuando: () => tiene(/^blaze_rod$/) && (tiene(/^brewing_stand$/) || bloqueN(/^brewing_stand$/, 48)) && cuenta(/^blaze_powder$/) < 3 },
    { item: 'ender_eye', n: 4, cuando: () => process.env.IA_END === '1' && cuenta(/^ender_pearl$/) >= 1 && cuenta(/^blaze_powder$/) >= 1 && cuenta(/^ender_eye$/) < 12 },
    { item: 'sugar', cuando: () => tiene(/^sugar_cane$/) && cuenta(/^sugar$/) < 2 },
    { item: 'anvil', cuando: () => !tiene(/^anvil$/) && !bloqueN(/anvil$/, 24) && items().some((i) => i.durabilityUsed > 0), despues: () => colocar('anvil') },
  ];
  const enc = require('./encantador').crearEncantador({ bot, diag, o, items, cuenta, tiene, bloqueN, colocar, craftear, libre, dormir, cazar });
  const ex = require('./extras').crearExtras({ bot, goals, diag, o, items, cuenta, tiene, bloqueN, colocar, craftear, cocinar, libre, dormir, memoria: o.memoria, VALIOSO, buscarVar, get base() { return base; } });
  const fj = require('./forja').crearForja({ bot, diag, o, items, cuenta, tiene, bloqueN, colocar, craftear, cocinar, libre, dormir, ruta: require('path').join(__dirname, process.env.IA_FORJA_ARCH || 'forja_am.json') });
  const al = require('./aldeanos').crearAldeanos({ bot, diag, o, items, cuenta, tiene, colocar, craftear, fabricar, libre, dormir, ruta: require('path').join(__dirname, process.env.IA_ALDEA_ARCH || 'aldeanos_am.json') });
  const est = require('./estructuras').crearEstructuras({ bot, diag, o, items, cuenta, tiene, libre, dormir, VALIOSO, ruta: require('path').join(__dirname, process.env.IA_ESTRUCT_ARCH || 'estructuras_am.json'), get base() { return base; } });
  const nether = require('./nether').crearNether({ bot, goals, diag, items, cuenta, tiene, libre, dormir });
  bot._nether = nether;
  const finEnd = require('./end').crearEnd({ bot, goals, diag, items, cuenta, tiene, libre, dormir, craftear });
  let ultDeseo = {};

  const necesidades = [
    ['recuperar', paso_recuperar],
    ['base', paso_base],
    ['guardar', paso_guardar],
    ['botin', async () => {
      const hay = Object.values(bot.entities).some((e) => e.name === 'item' && e.position.distanceTo(bot.entity.position) < 24 && VALIOSO.test(nombreDrop(e)));
      if (hay) return (await recoger(VALIOSO, 24)) > 0;
      return saquear();
    }],
    ['claves', async () => {
      if (!o.claves) return 'nada';
      const pos = bot.entity.position;
      let re = null;
      const m = pico() ? regexMenas() : null;
      if (m) re = m;
      else if (tiene(/^bucket$/) && !tiene(/^water_bucket$/)) re = /^water$/;
      else if (tiene(/^diamond_pickaxe$/) && tiene(/^water_bucket$/) && cuenta(/^obsidian$/) < 6) re = /^lava$/;
      if (!re) return 'nada';
      const c = o.claves.cercano(re, pos, 150, o.peligro);
      if (!c) return 'nada';
      const b = bot.blockAt(new Vec3(c.x, c.y, c.z));
      if (b && !re.test(b.name)) { o.claves.olvidar(c); return 'nada'; }
      if (Math.hypot(c.x - pos.x, c.z - pos.z) < 6 && Math.abs(c.y - pos.y) < 4) { o.claves.olvidar(c); return 'nada'; }
      return cavar(c.x, c.y, c.z, 40000);
    }],
    ['cuerda', async () => {
      if (tiene(/^(bow|crossbow)$/)) return 'nada';
      if (cuenta(/^string$/) >= 3 && cuenta(/^stick$/) >= 3) return craftear('bow');
      if (cuenta(/^string$/) >= 3 && cuenta(/_planks$/) >= 2) return craftear('stick', 1);
      return cazarMob(/^spider$/, false);
    }],
    ['polvora', async () => (cuenta(/^gunpowder$/) >= 10 ? 'nada' : cazarMob(/^creeper$/, true))],
    ['esqueletos', async () => (tiene(/^(bow|crossbow)$/) && cuenta(/^arrow$/) < 16 ? cazarMob(/^skeleton$/, false) : 'nada')],
    ['mina', paso_mina],
    ['obsidiana', paso_obsidiana],
    ['madera', async () => {
      const tengo = cuenta(/_log$|_planks$/);
      if (tengo >= (base ? 14 : 24) || (tengo >= 6 && noche() && enSuperficie())) return 'nada';
      const b = buscarVar('madera', /_log$/, 24);
      if (!b) { alcance.madera = Math.min(8, (alcance.madera || 0) + 1); if (tengo >= 6) return 'nada'; await explorar(30, 100); return true; }
      alcance.madera = 0;
      const rr = await o.recolectar(bot, b.name, 5, Math.ceil(distA(b.position)) + 10);
      if (rr.ok) return true;
      const ids = Object.values(bot.registry.blocksByName).filter((x) => /_log$/.test(x.name)).map((x) => x.id);
      const yo = bot.entity.position;
      const cand = bot.findBlocks({ matching: ids, maxDistance: 48, count: 24 }).sort((p, q) => p.distanceTo(yo) - q.distanceTo(yo)).slice(0, 3);
      for (const c of cand) {
        if (!libre()) break;
        if (!(await cavar(c.x, c.y, c.z, 30000))) { if (bot._mapa) bot._mapa.marcarFallo(c); continue; }
        let n = 0;
        for (const l of bot.findBlocks({ matching: ids, maxDistance: 5, count: 12 }).sort((p, q) => p.y - q.y)) { const blk = bot.blockAt(l); if (blk && (await romper(blk))) n++; }
        await recoger(/_log$/, 8);
        if (n > 0) return true;
      }
      return false;
    }],
    ['mesa', async () => (bloqueN(/^crafting_table$/, 24) || cuenta(/_log$|_planks$/) < 6) ? 'nada' : mesa()],
    ['palos', async () => (cuenta(/^stick$/) >= 4 || cuenta(/_planks$/) < 2) ? 'nada' : craftear('stick', 1)],
    ['piedra', async () => {
      if (cuenta(/^cobblestone$/) >= 24) return 'nada';
      const b = buscarVar('piedra', /^stone$/, 24);
      if (!b) return 'nada';
      return (await o.recolectar(bot, 'stone', 8, Math.ceil(distA(b.position)) + 10)).ok;
    }],
    ['equipo', async () => {
      if (!bloqueN(/^crafting_table$/, 24)) { if (tiene(/^crafting_table$/)) await colocar('crafting_table'); else return 'nada'; }
      await irBase(); await o.mejorar(bot); return true;
    }],
    ['carbon', () => menear('coal')],
    ['hierro', () => menear('iron')],
    ['cobre', () => menear('copper')],
    ['oro', () => menear('gold')],
    ['redstone', () => menear('redstone')],
    ['lapis', () => menear('lapis')],
    ['diamante', () => menear('diamond')],
    ['horno', recogerHorno],
    ['fundir', async () => { const r = items().find((x) => /^(raw_iron|raw_gold|raw_copper)$/.test(x.name)); return r ? cocinar(r.name) : 'nada'; }],
    ['carne', async () => { const c = items().find((i) => CRUDO.test(i.name)); if (c) return cocinar(c.name); if (cuenta(/^wheat$/) >= 3 && (tiene(/^crafting_table$/) || bloqueN(/^crafting_table$/, 16))) return craftear('bread', 1); return 'nada'; }],
    ['comida', async () => (cuenta(COMIDA) >= 6 || (noche() && enSuperficie())) ? 'nada' : cazar(/^(cow|pig|sheep|chicken|rabbit)$/)],
    ['escudo', async () => (tiene(/^shield$/) || !tiene(/^iron_ingot$/) || cuenta(/_planks$/) < 6) ? 'nada' : craftear('shield')],
    ['cubo', async () => {
      if (tiene(/^(bucket|water_bucket)$/) || cuenta(/^iron_ingot$/) < 3) return 'nada';
      return craftear('bucket');
    }],
    ['agua', async () => (tiene(/^bucket$/) && !tiene(/^water_bucket$/) && bloqueN(/^water$/, 24)) ? llenarCubo() : 'nada'],
    ['cubo2', async () => (tiene(/^water_bucket$/) && !tiene(/^(bucket|lava_bucket)$/) && cuenta(/^iron_ingot$/) >= 3 ? craftear('bucket') : 'nada')],
    ['lava', async () => {
      const cubo = items().find((i) => i.name === 'bucket');
      if (!cubo || !tiene(/^water_bucket$/) || tiene(/^lava_bucket$/) || bot.health < 16) return 'nada';
      const b = buscarVar('lava', /^lava$/, 24);
      if (!b) return 'nada';
      const src = bot.findBlock({ maxDistance: Math.ceil(distA(b.position)) + 6, matching: (x) => x && x.name === 'lava' && x.metadata === 0 });
      if (!src) return 'nada';
      if (distA(src.position) > 4 && !(await o.irCerca(bot, src.position, 20000))) return false;
      await bot.equip(cubo, 'hand');
      await bot.lookAt(src.position.offset(0.5, 1, 0.5), true);
      bot.activateItem(); await dormir(400);
      return tiene(/^lava_bucket$/) ? true : false;
    }],
    ['tnt', async () => {
      if (cuenta(/^tnt$/) >= 12) return 'nada';
      const arena = cuenta(/^(red_)?sand$/);
      if (cuenta(/^gunpowder$/) >= 5 && arena >= 4) return craftear('tnt');
      if (cuenta(/^gunpowder$/) >= 5) {
        const b = buscarVar('arena', /^(red_)?sand$/, 24);
        if (!b) return 'nada';
        alcance.arena = 0;
        if (distA(b.position) > 6) await o.irCerca(bot, b.position);
        return (await o.recolectar(bot, b.name, 4, Math.ceil(distA(b.position)) + 10)).ok;
      }
      return 'nada';
    }],
    ['placa', async () => {
      if (cuenta(/^tnt$/) < 2 || tiene(/_pressure_plate$/)) return 'nada';
      const pl = items().find((i) => /_planks$/.test(i.name));
      if (!pl || pl.count < 2) return 'nada';
      return craftear(pl.name.replace('_planks', '_pressure_plate'), 1);
    }],
    ['rearmar', async () => {
      const t = bot._trampero;
      if (!t || !t.minasPendientes() || cuenta(/^tnt$/) < 2 || !tiene(/_pressure_plate$/)) return 'nada';
      const r = t.rearmar();
      if (r.ok) await dormir(15000);
      return !!r.ok;
    }],
    ['cofre', async () => (cuenta(/^tnt$/) >= 2 && !tiene(/^(chest|barrel)$/) && cuenta(/_planks$/) >= 8 && bloqueN(/^crafting_table$/, 16) ? craftear('chest') : 'nada')],
    ['cama', async () => {
      if (tiene(/_bed$/) || bloqueN(/_bed$/, 48)) return 'nada';
      const lana = items().find((i) => /_wool$/.test(i.name) && i.count >= 3);
      if (lana && cuenta(/_planks$/) >= 3) return craftear(lana.name.replace('_wool', '_bed'), 1);
      if (cuenta(/_planks$/) >= 3 && !noche() && cuenta(/_wool$/) < 3) return cazar(/^sheep$/);
      return 'nada';
    }],
    ['dormir', async () => {
      if (!noche() || bot.isSleeping) return 'nada';
      let cama = bloqueN(/_bed$/, 48);
      if (!cama) {
        const it = items().find((i) => /_bed$/.test(i.name));
        if (!it) return 'nada';
        if (!(await colocar(it.name))) return false;
        cama = bloqueN(/_bed$/, 8);
      }
      if (!cama) return false;
      if (cama.position.distanceTo(bot.entity.position) > 3 && !(await o.irCerca(bot, cama.position))) return false;
      try { await bot.sleep(cama); } catch (e) { return false; }
      const fin = Date.now() + 300_000;
      while (bot.isSleeping && Date.now() < fin) await dormir(2000);
      return true;
    }],
    ['basura', async () => {
      const mantener = { cobblestone: 64, dirt: 32, gravel: 16, andesite: 0, diorite: 0, granite: 0, tuff: 0, netherrack: 0, cobbled_deepslate: 0, rotten_flesh: 0, poisonous_potato: 0, spider_eye: 8, pufferfish: 0 };
      const lleno = items().length >= 32;
      for (const it of items()) {
        if (!(it.name in mantener)) continue;
        const sobra = it.count - mantener[it.name];
        if (sobra > 0 && (lleno || mantener[it.name] === 0 && /rotten|poison|spider|puffer/.test(it.name) || sobra > 64)) { try { await bot.toss(it.type, null, sobra); return true; } catch (e) { return false; } }
      }
      return 'nada';
    }],
    ['cosecha', async () => {
      const b = bot.findBlock({ maxDistance: 28, matching: (x) => x && /^(wheat|carrots|potatoes)$/.test(x.name) && x.metadata === 7 });
      if (!b) return 'nada';
      if (b.position.distanceTo(bot.entity.position) > 3.5 && !(await o.irCerca(bot, b.position))) return false;
      const semilla = { wheat: 'wheat_seeds', carrots: 'carrot', potatoes: 'potato' }[b.name];
      try { await bot.dig(b); } catch (e) { return false; }
      const it = items().find((i) => i.name === semilla);
      const suelo = bot.blockAt(b.position.offset(0, -1, 0));
      if (it && suelo && suelo.name === 'farmland') { try { await bot.equip(it, 'hand'); await bot.placeBlock(suelo, new Vec3(0, 1, 0)); } catch (e) { /* sin replantar */ } }
      return true;
    }],
    ['pan', async () => (cuenta(/^wheat$/) >= 3 && cuenta(/^bread$/) < 8) ? craftear('bread', 1) : 'nada'],
    ['comerciar', async () => {
      const yo = bot.entity.position;
      const al = Object.values(bot.entities).filter((e) => (e.name === 'villager' || e.name === 'wandering_trader') && e.position.distanceTo(yo) < 40 && (tratos.get(e.id) || 0) < Date.now())
        .sort((p, q) => p.position.distanceTo(yo) - q.position.distanceTo(yo))[0];
      if (!al) return 'nada';
      tratos.set(al.id, Date.now() + 300_000);
      if (al.position.distanceTo(yo) > 3.2 && !(await o.irCerca(bot, al.position))) return false;
      let v;
      try { v = await bot.openVillager(al); } catch (e) { return false; }
      try {
        if (!v.trades || !v.trades.length) await Promise.race([new Promise((r) => v.once('ready', r)), dormir(5000)]);
        let hecho = false;
        const tiene2 = (n) => cuenta(new RegExp('^' + n + '$'));
        const quiere = (n) => {
          if (/^(diamond_(helmet|chestplate|leggings|boots|sword|axe|pickaxe)|iron_(helmet|chestplate|leggings|boots|sword|pickaxe)|shield|bow|crossbow)$/.test(n)) return tiene2(n) ? 0 : 1;
          if (n === 'enchanted_book') return 0;
          const tope = { arrow: 64, bread: 16, cooked_beef: 16, golden_apple: 3, ender_pearl: 4, experience_bottle: 8 }[n];
          return tope ? Math.max(0, tope - tiene2(n)) : 0;
        };
        const vende = { wheat: 20, carrot: 16, potato: 16, coal: 12, paper: 0, string: 6, bone: 16, gold_ingot: 8, rotten_flesh: 0, stick: 16, flint: 8, feather: 8 };
        for (let i = 0; i < v.trades.length; i++) {
          const t = v.trades[i];
          if (t.disabled || !t.firstInput || !t.output) continue;
          const usos = (t.maxTradeuses || 1) - (t.tooluses || 0);
          const a1 = t.firstInput, a2 = t.hasSecondItem ? t.secondaryInput : null;
          let veces = Math.min(usos, Math.floor(tiene2(a1.name) / a1.count));
          if (a2) veces = Math.min(veces, Math.floor(tiene2(a2.name) / a2.count));
          if (veces < 1) continue;
          if (t.output.name === 'emerald') {
            if (!(a1.name in vende) || a2) continue;
            veces = Math.min(veces, Math.floor((tiene2(a1.name) - vende[a1.name]) / a1.count));
          } else {
            if (a1.name !== 'emerald' && !(a2 && a2.name === 'emerald') && !/^(emerald|diamond|iron_ingot)$/.test(a1.name)) continue;
            veces = Math.min(veces, t.output.name === 'enchanted_book' ? (bot._enc && bot._enc.quiereLibro(t.output) ? 1 : 0) : Math.floor(quiere(t.output.name) / t.output.count));
          }
          if (veces < 1) continue;
          try { await bot.trade(v, i, veces); hecho = true; diag.log('info', 'comercio', 'trato ' + t.output.name + ' x' + veces); } catch (e) { diag.log('warn', 'comercio', 'trato fallo: ' + e.message); }
          await dormir(300);
        }
        return hecho ? true : 'nada';
      } finally { try { v.close(); } catch (e) { /* ignorar */ } }
    }],
    ['cana', async () => {
      if (tiene(/^fishing_rod$/) || cuenta(/^stick$/) < 3 || cuenta(/^string$/) < 2) return 'nada';
      return craftear('fishing_rod', 1);
    }],
    ['pescar', async () => {
      if (!tiene(/^fishing_rod$/) || cuenta(COMIDA) >= 10 || (noche() && enSuperficie())) return 'nada';
      const agua = bloqueN(/^water$/, 28);
      if (!agua) return 'nada';
      if (agua.position.distanceTo(bot.entity.position) > 4 && !(await o.irCerca(bot, agua.position))) return false;
      const antes = cuenta(/^(cod|salmon|tropical_fish|pufferfish)$/);
      const fin = Date.now() + 150_000;
      try {
        await bot.equip(items().find((i) => i.name === 'fishing_rod'), 'hand');
        while (Date.now() < fin && libre() && cuenta(/^(cod|salmon)$/) - antes < 3) {
          await bot.lookAt(agua.position.offset(0.5, 0.9, 0.5), true);
          try { await Promise.race([bot.fish(), new Promise((_, rej) => setTimeout(() => rej(new Error('sin picar')), 40_000))]); }
          catch (e) { try { bot.activateItem(); } catch (x) { /* ignorar */ } await dormir(500); }
        }
      } catch (e) { return false; }
      return cuenta(/^(cod|salmon|tropical_fish|pufferfish)$/) > antes;
    }],
    ['yunque', async () => {
      if ((bot.experience && bot.experience.level || 0) < 3) return 'nada';
      const yq = bloqueN(/^(chipped_|damaged_)?anvil$/, 24);
      if (!yq) return 'nada';
      const ratio = (i) => (i.maxDurability ? 1 - (i.durabilityUsed || 0) / i.maxDurability : 1);
      const dañados = items().filter((i) => i.maxDurability && ratio(i) < 0.6 && ratio(i) > 0);
      let par = null;
      for (const a1 of dañados) { const b1 = dañados.find((x) => x !== a1 && x.name === a1.name && x.slot !== a1.slot); if (b1) { par = [a1, b1]; break; } }
      if (!par) return 'nada';
      if (yq.position.distanceTo(bot.entity.position) > 3 && !(await o.irCerca(bot, yq.position))) return false;
      let w;
      try { w = await bot.openAnvil(yq); await w.combine(par[0], par[1]); return true; } catch (e) { return false; } finally { try { if (w) w.close(); } catch (e) { /* ignorar */ } }
    }],
    ['azada', async () => (tiene(/_hoe$/) || cuenta(/_planks$/) < 2 || cuenta(/^stick$/) < 2 || !bloqueN(/^crafting_table$/, 24)) ? 'nada' : craftear('wooden_hoe', 1)],
    ['semillas', async () => {
      if (cuenta(/^(wheat_seeds|wheat)$/) >= 6 || !tiene(/_hoe$/) || (noche() && enSuperficie())) return 'nada';
      const g = bloqueN(/^(short_grass|tall_grass|grass)$/, 24);
      if (!g) return 'nada';
      return (await o.recolectar(bot, g.name, 10)).ok;
    }],
    ['granja', async () => {
      if (!tiene(/_hoe$/) || cuenta(/^wheat_seeds$/) < 3) return 'nada';
      const agua = bloqueN(/^water$/, 28);
      if (!agua) return 'nada';
      if (agua.position.distanceTo(bot.entity.position) > 4 && !(await o.irCerca(bot, agua.position))) return false;
      const azada = items().find((i) => /_hoe$/.test(i.name));
      let hechos = 0;
      for (let dx = -3; dx <= 3 && hechos < 6; dx++) for (let dz = -3; dz <= 3 && hechos < 6; dz++) {
        const p = agua.position.offset(dx, 0, dz), b = bot.blockAt(p), arriba = bot.blockAt(p.offset(0, 1, 0));
        if (!b || !arriba || !/^(grass_block|dirt)$/.test(b.name) || arriba.name !== 'air') continue;
        try {
          await bot.equip(azada, 'hand'); await bot.activateBlock(b, new Vec3(0, 1, 0));
          const sem = items().find((i) => i.name === 'wheat_seeds'); if (!sem) return hechos > 0;
          await bot.equip(sem, 'hand'); await bot.placeBlock(bot.blockAt(p), new Vec3(0, 1, 0)); hechos++;
        } catch (e) { /* siguiente bloque */ }
      }
      return hechos > 0;
    }],
    ['rastrear', async () => {
      if (process.env.IA_RASTREO === '0' || !o.memoria || bot._modoEquipo > Date.now() || bot.health < 18 || bot.food < 14) return 'nada';
      if (bot.game && bot.game.dimension && !/overworld/.test(bot.game.dimension)) return 'nada';
      if (!tiene(/_(sword|axe)$/) || !bot.inventory.slots[6]) return 'nada';
      const cand = Object.keys(bot.players || {}).filter((n) => n !== bot.username && !ignorado(bot, n)).map((n) => {
        const u = o.memoria.ultimo(n), z = o.memoria.zonaHabitual(n);
        const p = u && Date.now() - u.t < 40 * 60_000 ? u : z;
        return p ? { n, p, r: o.memoria.rencor(n) } : null;
      }).filter(Boolean).sort((a, b) => b.r - a.r);
      const c = cand[0];
      if (!c) return 'nada';
      const y = c.p.y === undefined ? bot.entity.position.y : c.p.y;
      diag.log('info', 'rastreo', 'va hacia la ultima posicion de ' + c.n);
      try { bot.pathfinder.setGoal(new goals.GoalNear(c.p.x, y, c.p.z, 24)); } catch (e) { return false; }
      for (let k = 0; k < 40 && libre(); k++) { await dormir(1000); if (!bot.pathfinder.isMoving()) break; }
      return true;
    }],
    ['avanzado', async () => {
      for (const d of DESEOS) {
        if ((ultDeseo[d.item] || 0) > Date.now() || !d.cuando()) continue;
        ultDeseo[d.item] = Date.now() + 5 * 60_000;
        if (await fabricar(d.item, d.n || 1)) { if (d.despues) await d.despues(); diag.log('info', 'abasto', 'fabrico ' + d.item); return true; }
      }
      return 'nada';
    }],
    ['pedernal', async () => {
      if (tiene(/^(flint|flint_and_steel)$/) || (noche() && enSuperficie())) return 'nada';
      const g = buscarVar('pedernal', /^gravel$/, 24);
      if (!g) return 'nada';
      alcance.pedernal = 0;
      return (await o.recolectar(bot, 'gravel', 14)).ok;
    }],
    ['perlas', async () => {
      if (cuenta(/^ender_pearl$/) >= 4 || !armaduraCompleta() || bot.health < 18) return 'nada';
      if (!Object.values(bot.entities).some((e) => e.name === 'enderman' && e.position.distanceTo(bot.entity.position) < 30)) return 'nada';
      return cazarMob(/^enderman$/, false);
    }],
    ['xp', async () => {
      if (((bot.experience && bot.experience.level) || 0) >= 8 || !noche() || !enSuperficie() || bot.health < 16) return 'nada';
      if (!Object.values(bot.entities).some((e) => /^(zombie|skeleton|spider|witch)$/.test(e.name || '') && e.position.distanceTo(bot.entity.position) < 30)) return 'nada';
      return cazarMob(/^(zombie|skeleton|spider|witch)$/, true);
    }],
    ['esquejes', async () => {
      if (cuenta(/_sapling$/) >= 3 || !enSuperficie() || cuenta(/_log$|_planks$/) < 8) return 'nada';
      const b = bloqueN(/_leaves$/, 24);
      if (!b) return 'nada';
      return (await o.recolectar(bot, b.name, 14)).ok;
    }],
    ['replantar', async () => {
      const s = items().find((i) => /_sapling$/.test(i.name));
      if (!s || !enSuperficie() || cuenta(/_log$|_planks$/) < 8) return 'nada';
      const p = bot.entity.position.floored();
      for (let r = 1; r <= 6; r++) {
        for (const [dx, dz] of [[r, 0], [-r, 0], [0, r], [0, -r], [r, r], [-r, -r]]) {
          const suelo = bot.blockAt(p.offset(dx, -1, dz)), aire = bot.blockAt(p.offset(dx, 0, dz)), alto = bot.blockAt(p.offset(dx, 1, dz));
          if (suelo && aire && alto && /^(grass_block|dirt|podzol)$/.test(suelo.name) && aire.name === 'air' && alto.name === 'air') {
            try { await o.irCerca(bot, aire.position); await bot.equip(s, 'hand'); await bot.placeBlock(bot.blockAt(p.offset(dx, -1, dz)), new Vec3(0, 1, 0)); return true; } catch (e) { /* otra celda */ }
          }
        }
      }
      return 'nada';
    }],
    ['carbonvegetal', async () => {
      if (cuenta(/^(coal|charcoal)$/) >= 3 || cuenta(/_log$/) < 6) return 'nada';
      const l = items().find((i) => /_log$/.test(i.name));
      return cocinar(l.name);
    }],
    ['nether', nether.expedicion],
    ['end', finEnd.expedicion],
    ['encantar', enc.encantar],
    ['estanterias', enc.estanterias],
    ['azucar', enc.azucar],
    ['cuero', enc.cuero],
    ['libros', enc.libros],
    ['unir', enc.unir],
    ['pociones', ex.pociones],
    ['estructuras', est.estructuras],
    ['aldeanos', al.aldea],
    ['forja', fj.forja],
    ['granjawart', fj.wart],
    ['asalto', ex.asalto],
    ['sondeo', async () => {
      const falt = [];
      if (cuenta(/^gunpowder$/) >= 5 && cuenta(/^(red_)?sand$/) < 4) falt.push(['arena', /^(red_)?sand$/]);
      if (cuenta(/^cobblestone$/) < 24) falt.push(['piedra', /^stone$/]);
      if (cuenta(/^coal$/) < 6) falt.push(['carbon', /^(deepslate_)?coal_ore$/]);
      if (cuenta(/^(raw_iron|iron_ingot)$/) < 26) falt.push(['hierro', /^(deepslate_)?iron_ore$/]);
      if (!falt.length) return 'nada';
      const [n, re] = falt[Math.floor(Math.random() * falt.length)];
      const b = buscarVar(n, re, 32);
      if (b) { alcance[n] = 0; return o.irCerca(bot, b.position, 20000); }
      alcance[n] = Math.min(6, (alcance[n] || 0) + 1);
      await explorar(30, 90);
      return true;
    }],
    ['flechas', async () => {
      if (!tiene(/^(bow|crossbow)$/) || cuenta(/^arrow$/) >= 24) return 'nada';
      if (cuenta(/^flint$/) >= 1 && cuenta(/^feather$/) >= 1 && cuenta(/^stick$/) >= 1) return craftear('arrow', 1);
      if (cuenta(/^flint$/) < 3 && bloqueN(/^gravel$/, 24)) return (await o.recolectar(bot, 'gravel', 4)).ok;
      if (cuenta(/^feather$/) < 3) return cazar(/^chicken$/);
      if (cuenta(/^arrow$/) < 8) return cazarMob(/^skeleton$/, false);
      return 'nada';
    }],
  ];

  // Prioridades segun el momento: urgencias primero (comida, armadura, flechas si hay jugadores), y de noche nada en superficie.
  const PICO = { madera: (IC && IC.herramientasPara('stone')) || /_pickaxe$/, piedra: (IC && IC.herramientasPara('iron_ore')) || /^(stone|iron|diamond|netherite)_pickaxe$/, hierro: (IC && IC.herramientasPara('diamond_ore')) || /^(iron|diamond|netherite)_pickaxe$/, diamante: (IC && IC.herramientasPara('obsidian')) || /^(diamond|netherite)_pickaxe$/ };
  const mesaCerca = () => bloqueN(/^crafting_table$/, 24) || tiene(/^crafting_table$/);
  const hornoPosible = () => cuenta(/^cobblestone$/) >= 8 || tiene(/^furnace$/) || bloqueN(/^furnace$/, 24);
  const herramientaPara = (re) => {
    if (items().some((i) => re.test(i.name))) return null;
    if (cuenta(/_log$|_planks$/) < 6 && !mesaCerca()) return 'madera';
    if (!mesaCerca()) return 'mesa';
    if (re !== PICO.madera && cuenta(/^(cobblestone|cobbled_deepslate)$/) < 3 && !items().some((i) => PICO.piedra.test(i.name))) return 'piedra';
    if (re === PICO.hierro || re === PICO.diamante) {
      if (!items().some((i) => PICO.hierro.test(i.name))) { if (cuenta(/^iron_ingot$/) < 3) return tiene(/^raw_iron$/) ? 'fundir' : 'hierro'; }
    }
    if (re === PICO.diamante && cuenta(/^diamond$/) < 3) return 'mina';
    return 'equipo';
  };
  const necesitaArma = () => (tiene(/_(sword|axe)$/) ? null : 'equipo');

  const MENAS = {
    iron: { re: /^(deepslate_)?iron_ore$/, y: 16, tier: 'piedra', tengo: () => cuenta(/^(raw_iron|iron_ingot)$/), meta: 26 },
    coal: { re: /^(deepslate_)?coal_ore$/, y: 45, tier: 'madera', tengo: () => cuenta(/^(coal|charcoal)$/), meta: 16 },
    copper: { re: /^(deepslate_)?copper_ore$/, y: 48, tier: 'piedra', tengo: () => cuenta(/^(raw_copper|copper_ingot)$/), meta: 12 },
    gold: { re: /^(deepslate_)?gold_ore$/, y: -16, tier: 'hierro', tengo: () => cuenta(/^(raw_gold|gold_ingot)$/), meta: 9 },
    redstone: { re: /^(deepslate_)?redstone_ore$/, y: -58, tier: 'hierro', tengo: () => cuenta(/^redstone$/), meta: 16 },
    lapis: { re: /^(deepslate_)?lapis_ore$/, y: 0, tier: 'piedra', tengo: () => cuenta(/^lapis_lazuli$/), meta: 8 },
    diamond: { re: /^(deepslate_)?diamond_ore$/, y: -58, tier: 'hierro', tengo: () => cuenta(/^diamond$/), meta: 6 },
  };
  const peligrosa = (p) => {
    for (const [dx, dy, dz] of [[0, 0, 0], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1], [0, 2, 0]]) {
      const b = bot.blockAt(p.offset(dx, dy, dz));
      if (b && /lava|magma/.test(b.name)) return true;
    }
    return false;
  };
  async function menear(tipo) {
    const M = MENAS[tipo];
    if (!M || M.tengo() >= M.meta) return 'nada';
    if (!items().some((i) => PICO[M.tier].test(i.name))) return 'nada';
    const clave = 'm_' + tipo;
    const R = Math.min(bot._atraso > 100 ? 48 : 72, 32 + (alcance[clave] || 0) * 16 + Math.round(Math.random() * 16));
    const ids = Object.values(bot.registry.blocksByName).filter((b) => M.re.test(b.name)).map((b) => b.id);
    const yo = bot.entity.position;
    const lista = bot.findBlocks({ matching: ids, maxDistance: R, count: 48 }).filter((p) => !peligrosa(p)).sort((p, q) => (p.distanceTo(yo) + 1.5 * Math.abs(p.y - yo.y)) - (q.distanceTo(yo) + 1.5 * Math.abs(q.y - yo.y)));
    if (!lista.length && bot._mapa) { const k = bot._mapa.menaCercana(tipo); if (k) { lista.push(new Vec3(k.x, k.y, k.z)); diag.log('info', 'abasto', 'mena conocida del mapa ' + tipo); } }
    if (!lista.length) {
      alcance[clave] = Math.min(4, (alcance[clave] || 0) + 1);
      if (Math.abs(yo.y - M.y) > 12 && cuenta(COMIDA) >= 3 && bot.health >= 16) {
        forzarMina = { re: M.re, y: M.y };
        try { const r = await paso_mina(); return r === undefined ? true : r; } finally { forzarMina = null; }
      }
      await explorar(30, 70);
      return true;
    }
    alcance[clave] = 0;
    const b = lista[0];
    if (!(await cavar(b.x, b.y, b.z, 40000))) { if (bot._premio) bot._premio.evento('mineral_perdido', { k: tipo }); if (bot._mapa) bot._mapa.marcarFallo(b); return false; }
    let n = 0, cur = b;
    while (n < 14 && libre()) {
      const blk = bot.blockAt(cur);
      if (blk && M.re.test(blk.name) && (await romper(blk))) n++;
      else if (bot._premio && !(blk && M.re.test(blk.name))) bot._premio.evento('mineral_perdido', { k: tipo });
      const sig = bot.findBlocks({ matching: ids, maxDistance: 6, count: 8 }).filter((p) => !peligrosa(p))[0];
      if (!sig) break;
      if (!(await cavar(sig.x, sig.y, sig.z, 15000))) break;
      cur = sig;
    }
    await recoger(/^(raw_iron|raw_gold|raw_copper|coal|redstone|lapis_lazuli|diamond)$/, 10);
    if (n > 0 && bot._premio) bot._premio.evento('mineral', { k: tipo, v: 0.4 * n });
    return n > 0;
  }
  const REQ = {
    madera: () => (cuenta(/_log$|_planks$/) >= 8 && !tiene(/_axe$/) && (mesaCerca() || cuenta(/_planks$/) >= 8) ? 'equipo' : null),
    mesa: () => (cuenta(/_log$|_planks$/) < 6 ? 'madera' : null),
    palos: () => (cuenta(/_planks$/) < 2 ? 'madera' : null),
    equipo: () => (mesaCerca() ? null : 'mesa'),
    piedra: () => herramientaPara(PICO.madera),
    carbon: () => herramientaPara(PICO.madera),
    hierro: () => herramientaPara(PICO.piedra),
    cobre: () => herramientaPara(PICO.piedra),
    lapis: () => herramientaPara(PICO.piedra),
    oro: () => herramientaPara(PICO.hierro),
    redstone: () => herramientaPara(PICO.hierro),
    diamante: () => herramientaPara(PICO.hierro),
    mina: () => herramientaPara(PICO.piedra),
    obsidiana: () => (!tiene(/^diamond_pickaxe$/) ? herramientaPara(PICO.diamante) : !tiene(/^water_bucket$/) ? (tiene(/^bucket$/) ? 'agua' : 'cubo') : null),
    fundir: () => (tiene(/^(raw_iron|raw_gold|raw_copper)$/) && !hornoPosible() ? 'piedra' : null),
    carne: () => (tiene(CRUDO) && !hornoPosible() ? 'piedra' : null),
    cubo: () => (cuenta(/^iron_ingot$/) < 3 ? (tiene(/^raw_iron$/) ? 'fundir' : 'hierro') : null),
    agua: () => (tiene(/^bucket$/) ? null : 'cubo'),
    polvora: necesitaArma, esqueletos: necesitaArma, cuerda: necesitaArma, perlas: necesitaArma, xp: necesitaArma,
  };
  function ordenar(det) {
    const frente = [];
    if (tiene(CRUDO) && hornoPosible()) frente.push('carne');
    if (muerte) frente.push('recuperar');
    if (cuenta(/_log$|_planks$/) < 6) frente.push('madera');
    if (cuenta(COMIDA) < 3) frente.push('comida', 'carne', 'cosecha', 'pan', 'azada', 'semillas', 'granja');
    if (noche() && (tiene(/_bed$/) || bloqueN(/_bed$/, 48))) frente.push('dormir');
    else if (noche() && bot.health >= 16 && tiene(/_(sword|axe)$/)) frente.push('polvora', 'cuerda', 'esqueletos');
    if (items().length >= 32) frente.push('basura');
    if (bot.experience && bot.experience.level >= 3 && bot.inventory.items().some((i) => i.durabilityUsed > 0)) frente.push('yunque');
    if (!armaduraCompleta() && cuenta(/^iron_ingot$/) >= 4) frente.push('equipo');
    const hayJugadores = Object.keys(bot.players || {}).length > 1;
    if (hayJugadores && tiene(/^(bow|crossbow)$/) && cuenta(/^arrow$/) < 8) frente.push('flechas');
    if (bot._modoEquipo > Date.now()) frente.push('equipo', 'comerciar', 'botin', 'hierro', 'mina', 'claves', 'carbon', 'piedra', 'madera', 'comida');
    const atas = necesidades.map((x) => x[0]).filter((n) => hab.atascado(n) && (fallos[n] || 0) <= Date.now());
    if (atas.length) frente.unshift('sondeo');
    const rank = (n) => { const i = frente.indexOf(n); return i < 0 ? 100 : i; };
    const env = {};
    for (const kv of (process.env.IA_PESOS || '').split(',')) { const [k, v] = kv.split('='); if (k && +v > 0) env[k.trim()] = +v; }
    const urg = { horno: hornoPend ? 4 : 0.1, esquejes: 0.3, replantar: 0.4, madera: cuenta(/_log$|_planks$/) < 6 ? 2.5 : 1, comida: (tiene(CRUDO) && hornoPosible()) ? 0.2 : cuenta(COMIDA) < 3 ? 3 : cuenta(COMIDA) < 6 ? 1.3 : 0.7, basura: items().length >= 32 ? 3 : 0.5, nether: nether.listo() ? (bot._lag && bot._lag.malo() ? 0.6 : 3) : 0.4, cobre: 0.6, oro: 0.8, redstone: 0.7, lapis: (tiene(/^enchanting_table$/) || bloqueN(/^enchanting_table$/, 48)) ? 2 : 0.4, diamante: cuenta(/^diamond$/) < 3 ? 2.5 : 1, hierro: cuenta(/^(raw_iron|iron_ingot)$/) < 6 ? 2 : 1, carbon: cuenta(/^(coal|charcoal)$/) < 3 ? 2 : 1, end: finEnd.quiere() ? (bot._lag && bot._lag.malo() ? 0.6 : 4) : 0.2, encantar: ((bot.experience && bot.experience.level) || 0) >= 5 ? 0.8 : 0.3, estanterias: 0.25, azucar: 0.2, cuero: 0.2, libros: 0.3, unir: 0.3, asalto: (bot._sadismo ? bot._sadismo() : 1) * (bot._lag && bot._lag.malo() ? 0.4 : 1), xp: ((bot.experience && bot.experience.level) || 0) < 5 ? 1.8 : 1 , forja: cuenta(/^(ancient_debris|netherite_scrap|netherite_ingot)$/) > 0 || tiene(/^netherite_upgrade_smithing_template$/) ? 2.5 : 0.1, granjawart: fj.granja() ? 0.8 : (tiene(/^soul_sand$/) && tiene(/^nether_wart$/) ? 1.4 : 0.1) , aldeanos: (al.hay() && !al.mending() && cuenta(/^emerald$/) >= 20) ? 1.6 : 0.15 , estructuras: est.candidatos() ? 1.2 : 0.1 };
    if (bot._nnAb) bot._nnAb.preparar(necesidades.map((x) => x[0]));
    const pesos = necesidades.map((x, i) => {
      const n = x[0], r = rank(n);
      const base = env[n] || Math.max(6, 60 - i * 0.9);
      const boost = r < 100 ? 60 - r * 1.5 : 0;
      const exito = 0.6 + 0.8 * (hab.tasa ? hab.tasa(n) : 0.5);
      const atasco = hab.atascado(n) ? 0.6 : 1;
      return { x, n, w: (base * (urg[n] || 1) + boost) * exito * atasco * (bot._nnAb ? bot._nnAb.mult(n) : 1) * (bot._metas ? bot._metas.mult(n) : 1) * (det ? 1 : require('./pesos').peso(1, { paciencia: n === 'asalto' || n === 'encantar' || n === 'pociones' ? 0.5 : 0 })) };
    }).sort((p, q) => q.w - p.w);
    // jerarquia logica: un paso con prerequisito sin cumplir cede su peso al prerequisito (recursivo)
    const porNombre = new Map(pesos.map((p) => [p.n, p]));
    for (const p of [...pesos]) {
      let n = p.n; const cadena = [];
      while (REQ[n] && cadena.length < 6) {
        let need = null;
        try { need = REQ[n](); } catch (e) { need = null; }
        if (!need || need === n || cadena.includes(need) || !porNombre.has(need)) break;
        cadena.push(n); n = need;
      }
      if (cadena.length) { const t = porNombre.get(n); t.w = Math.max(t.w, p.w * 1.3 + 10); for (const c of cadena) porNombre.get(c).w *= 0.02; }
    }
    pesos.sort((p, q) => q.w - p.w);
    if (!det) diag.estado.pesos = pesos.slice(0, 6).map((p) => p.n + ':' + Math.round(p.w)).join(' ');
    return pesos.map((p) => p.x);
  }


  const recursos = new Set();
  bot._recursos = recursos;
  bot._ordenar = ordenar;
  const MANT = { cobblestone: 64, dirt: 32, gravel: 16, andesite: 0, diorite: 0, granite: 0, tuff: 0, netherrack: 0, cobbled_deepslate: 0, rotten_flesh: 0, poisonous_potato: 0, spider_eye: 0, pufferfish: 0 };
  const paralelas = [
    { n: 'crafteo', res: ['inv'], cuando: () => true, fn: async () => {
      const tr = items().find((i) => /_log$/.test(i.name));
      const tabl = cuenta(/_planks$/);
      if (tr && tabl < 8) return craftear(tr.name.replace('_log', '_planks'), 1);
      if (tabl >= 2 && cuenta(/^stick$/) < 8) return craftear('stick', 1);
      const pl = items().find((i) => /_planks$/.test(i.name));
      if (pl && pl.count >= 2 && cuenta(/^tnt$/) >= 2 && !tiene(/_pressure_plate$/)) return craftear(pl.name.replace('_planks', '_pressure_plate'), 1);
      return false;
    } },
    { n: 'basura', res: ['inv'], cuando: () => items().length >= 30, fn: async () => {
      for (const it of items()) {
        if (!(it.name in MANT)) continue;
        const sobra = it.count - MANT[it.name];
        if (sobra > 0 && (MANT[it.name] === 0 || sobra > 64)) { await bot.toss(it.type, null, sobra); return true; }
      }
      return false;
    } },
  ];
  const segundoPlano = setInterval(() => {
    if (!ON || !bot.entity || bot.currentWindow) return;
    for (const t of paralelas) {
      if (t.res.some((r) => recursos.has(r)) || !t.cuando()) continue;
      t.res.forEach((r) => recursos.add(r));
      Promise.resolve().then(t.fn).then((ok) => { if (ok) diag.estado.tareas = [t.n, Date.now()]; }).catch(() => {}).finally(() => t.res.forEach((r) => recursos.delete(r)));
    }
  }, 2000);
  bot.once('end', () => clearInterval(segundoPlano));

  let pasoActual = null;
  const nombresVistos = new Set();
  const CRIT = new Set(['comida', 'carne', 'dormir', 'recuperar']);
  const vigia = setInterval(() => {
    if (!activo || !pasoActual || bot._abortarPaso || CRIT.has(pasoActual)) return;
    let top = null;
    try { top = ordenar(true)[0]; } catch (e) { return; }
    const n = top && top[0];
    if (n && CRIT.has(n) && n !== pasoActual && (fallos[n] || 0) <= Date.now()) { bot._abortarPaso = true; diag.log('info', 'abasto', 'preempta ' + pasoActual + ' por ' + n); }
  }, 2000);
  bot.once('end', () => clearInterval(vigia));

  const tick = async () => {
    if (!ON || bot._pausaAbasto || activo || !bot.entity || Date.now() - ultima < (ultimoOk ? 0 : 700)) return;
    diag.estado.abastoMotivo = !o.tranquilo() ? 'no tranquilo (combate, objetivo o enemigo a <14)' : jugadorCerca(bot._modoEquipo > Date.now() ? 14 : 24) ? 'jugador cerca' : bot.health <= 12 ? 'vida baja' : ''; // tras un exito sigue enseguida: siempre persigue la siguiente mejora
    bot._abortarPaso = false;
    for (const n of Object.keys(fallosCtx)) { const c = fallosCtx[n]; if ((fallos[n] || 0) > Date.now() && (bot.entity.position.distanceTo(c.p) > 30 || Math.abs(firmaInv() - c.inv) >= 3)) { fallos[n] = 0; delete fallosCtx[n]; } }
    if (!libre() || bot.health <= 12 || bot._atrapadoHasta > Date.now()) return;
    activo = true; o.ocupar(true); ultimoOk = false;
    try {
      const orden = ordenar();
      for (const x of orden) nombresVistos.add(x[0]);
      diag.estado.metas = orden.filter((x) => (fallos[x[0]] || 0) <= Date.now()).slice(0, 4).map((x) => x[0]); // varias metas a la vista
      let hizo = false;
      for (const [nombre, paso] of orden) {
        if (!libre()) break;
        if ((fallos[nombre] || 0) > Date.now()) continue;
        let r, motivo = 'no pudo completarlo (falta algo o no hay objetivo cerca)';
        const antes = hab.snap(), t0 = Date.now();
        pasoActual = nombre;
        const nnM = bot._nnAb ? bot._nnAb.inicio(nombre) : null;
        try { r = await paso(); } catch (e) { r = false; motivo = 'error: ' + e.message; diag.log('error', 'abasto', nombre + ': ' + e.message); }
        pasoActual = null;
        if (r === 'nada') continue;
        hizo = true;
        if (!r && (bot._abortarPaso || !libre())) { bot._abortarPaso = false; break; }
        const veredicto = hab.registrar(nombre, r, antes, Date.now() - t0);
        diag.estado.habilidades = hab.resumen();
        diag.estado.auditoria = require('./auditoria').auditar(hab.datos(), nombresVistos);
        if (veredicto === 'dudoso') { diag.log('warn', 'abasto', nombre + ' sin cambio verificable'); if (hab.atascado(nombre)) { r = false; motivo = 'sin cambio verificable 3 veces seguidas'; } }
        if (bot._nnAb) bot._nnAb.fin(nnM, !!r);
        if (!r) { if (bot._premio) bot._premio.evento('paso_fallo', { k: nombre }); marcarFallo(nombre, hab.espera(nombre)); const p = diag.estado.fallosPaso[nombre] || { n: 0 }; diag.estado.fallosPaso[nombre] = { n: p.n + 1, t: Date.now(), motivo }; diag.log('warn', 'abasto', nombre + ' fallo: ' + motivo); console.log('[abasto] fallo:', nombre, '-', motivo); }
        else { ultimoOk = true; if (bot._premio) bot._premio.evento('paso_ok', { k: nombre }); delete diag.estado.fallosPaso[nombre]; diag.log('info', 'abasto', 'paso ' + nombre); console.log('[abasto] paso:', nombre); }
        break; // un paso por ciclo
      }
      if (!hizo && libre()) { if (bot._premio) bot._premio.evento('sin_nada'); diag.log('info', 'abasto', 'sin nada util: explora'); await explorar(25, 70); ultimoOk = true; }
    } finally {
      activo = false; o.ocupar(false); ultima = Date.now();
      try { if (!bot.pvp || !bot.pvp.target) bot.pathfinder.setGoal(null); } catch (e) { /* ignorar */ }
      try { o.equipar(); } catch (e) { /* ignorar */ }
      if (ultimoOk && bot.entity) setTimeout(tick, 10);
    }
  };
  const intervalo = setInterval(tick, 500);
  bot.once('end', () => clearInterval(intervalo));
  return { activo: () => activo, paso: () => pasoActual, forzarFallo: (n) => marcarFallo(n, hab.espera(n)), estado: () => ({ activo, ultima, base, mina: mina && mina.fase, enfriando: Object.keys(fallos).filter((k) => fallos[k] > Date.now()) }) };
}
module.exports = { crearAbasto };
