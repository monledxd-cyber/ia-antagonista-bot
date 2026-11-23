require('./perfil').instalar();
for (const f of ['/etc/secrets/.env', require('path').join(__dirname, '.env')]) {
  try {
    for (const l of require('fs').readFileSync(f, 'utf8').split(/\r?\n/)) {
      const m = l.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (m && !m[1].startsWith('#') && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
    }
  } catch (e) { /* sin archivo .env */ }
}
const dns = require('dns');
dns.setDefaultResultOrder('ipv4first'); // fuerza IPv4 antes que IPv6 en toda la app

const mineflayer = require('mineflayer');
const { pathfinder, Movements, goals } = require('mineflayer-pathfinder');
require('./bloques_cache').instalar(Movements);
const pvpPlugin = require('mineflayer-pvp').plugin;
const { autoCrystal } = require('mineflayer-autocrystal');
const { iniciarCombate } = require('./combate');
const { crearTrampero } = require('./trampas');
const { crearMemoria } = require('./memoria');
const { crearAbasto } = require('./abasto');
const diag = require('./diag');
const { ignorado } = require('./modo');
const { crearClaves } = require('./claves');
const { status: statusPing } = require('minecraft-server-util');
const express = require('express');
const { parseFlatSnbt } = require('./snbt');
const { preguntarIA: preguntarIA_real, estadoProveedores } = require('./openrouter');

// Cola de llamadas al LLM: 1 a la vez, con un minimo entre llamadas. Evita el
// error 402 in_flight_budget_exhausted de OpenRouter (varias llamadas
// simultaneas chocando) y reduce el gasto de tokens. El combate cuerpo a
// cuerpo (atacar/bot.pvp) NO pasa por aqui, asi que esto no frena reflejos.
const COOLDOWN_ENTRE_LLAMADAS_MS = 1_500;
let colaLlamadas = Promise.resolve();
let ultimaLlamadaTs = 0;
// Si OpenRouter falla por configuracion (key o creditos), el bot se quedaba mudo y
// parecia caido. Avisa por chat, como maximo una vez cada 2 minutos.
let ultimoAvisoIA = 0;
function avisarFalloIA(bot, e) {
  const m = /(OpenRouter|Gemini|Groq) error (\d+)/.exec(e && e.message || '');
  if (!m || Date.now() - ultimoAvisoIA < 120_000) return;
  const [, proveedor, codigo] = m;
  const motivos = { 401: 'la API key no es valida o expiro', 402: 'la cuenta no tiene creditos', 404: 'el modelo no existe', 429: 'demasiadas peticiones' };
  if (!motivos[codigo]) return;
  ultimoAvisoIA = Date.now();
  alertar(`IA caida: ${proveedor} ${codigo} (${motivos[codigo]})`, 'ia' + codigo, 60);
  try { bot.chat(`[aviso tecnico] No puedo pensar: ${proveedor} ${codigo}, ${motivos[codigo]}.`); } catch (err) { /* ignorar */ }
}
// Presupuesto de llamadas a la IA por hora: lo espontaneo y la voluntad propia se cortan al 60 % para dejar margen a chat directo y reflejos.
const MAX_LLM_HORA = Number(process.env.IA_MAX_LLM_HORA) || 150;
const llamadasTs = [];
const usoLLM = () => { const h = Date.now() - 3_600_000; while (llamadasTs.length && llamadasTs[0] < h) llamadasTs.shift(); return llamadasTs.length; };
let lengActual = null;
const slmActual = process.env.IA_SLM === '0' ? null : require('./slm').crearSLM(require('path').join(__dirname, 'slm'));
async function preguntarIA(...args) {
  const ctx = args[1] || {};
  const L = lengActual && process.env.IA_LENGUAJE !== '0' ? lengActual : null;
  let prep = null;
  if (L) { try { prep = L.preparar(ctx); args[1] = Object.assign({}, ctx, { lenguaje: prep.texto }); } catch (e) { prep = null; } }
  if (L && prep && slmActual && slmActual.listo() && !ctx.voluntad && Math.random() < L.pSLM(Number(process.env.IA_SLM_P) || 0.3)) {
    const f = await slmActual.generar(L.infoSLM(prep.meta), { evitar: L.evitar(), puntuar: L.puntuar });
    if (f) return L.emitido(ctx.nombre, f, prep.meta, 'slm') || f;
  }
  try {
    const r = await preguntarIA_base(...args);
    if (L && prep) { try { L.emitido(ctx.nombre, r, prep.meta, 'llm'); } catch (e) { /* ignorar */ } }
    return r;
  } catch (e) {
    let f = null;
    if (L && prep && slmActual && slmActual.listo()) { f = await slmActual.generar(L.infoSLM(prep.meta), { evitar: L.evitar(), puntuar: L.puntuar }); if (f) f = L.emitido(ctx.nombre, f, prep.meta, 'slm') || f; }
    if (!f && L) { try { f = L.local(ctx); } catch (e2) { f = null; } }
    if (f) { diag.log('info', 'lenguaje', 'frase local por fallo de IA'); return f; }
    throw e;
  }
}
const llmOk = () => { const i = diag.estado.ia; return !i.ultimoError || !!(i.ultimoOk && i.ultimoOk >= i.ultimoError.t); };
const autonomo = () => process.env.IA_AUTONOMO === '1' || (process.env.IA_AUTONOMO !== '0' && !llmOk());
async function fraseLocal(ctx) {
  const L = lengActual && process.env.IA_LENGUAJE !== '0' ? lengActual : null;
  if (!L) return '';
  try {
    const prep = L.preparar(ctx);
    if (slmActual && slmActual.listo()) { const f = await slmActual.generar(L.infoSLM(prep.meta), { evitar: L.evitar(), puntuar: L.puntuar }); if (f) return L.emitido(ctx.nombre, f, prep.meta, 'slm') || f; }
    return L.local(ctx) || '';
  } catch (e) { return ''; }
}
function preguntarIA_base(...args) {
  const ctx = args[1] || {};
  const baja = !!(ctx.voluntad || ctx.espontaneo);
  const usado = usoLLM();
  if (usado >= MAX_LLM_HORA || (baja && usado >= MAX_LLM_HORA * 0.6)) { const er = new Error('presupuesto de llamadas IA agotado (' + usado + '/' + MAX_LLM_HORA + ' por hora)'); diag.estado.ia.ultimoError = { t: Date.now(), msg: er.message }; return Promise.reject(er); }
  llamadasTs.push(Date.now());
  const miTurno = colaLlamadas.then(async () => {
    const espera = Math.max(0, COOLDOWN_ENTRE_LLAMADAS_MS - (Date.now() - ultimaLlamadaTs));
    if (espera > 0) await new Promise(r => setTimeout(r, espera));
    ultimaLlamadaTs = Date.now();
    return preguntarIA_real(...args).then((r) => { diag.estado.ia.ultimoOk = Date.now(); return r; }, (e) => {
      const m = /(OpenRouter|Gemini|Groq) error (\d+)/.exec(e && e.message || '');
      if (m) { const k = m[1] + ':' + m[2]; const p = diag.estado.ia.errores[k] || { n: 0 }; diag.estado.ia.errores[k] = { n: p.n + 1, t: Date.now() }; }
      diag.estado.ia.ultimoError = { t: Date.now(), msg: String(e && e.message || e) };
      diag.log('warn', 'ia', e && e.message || e);
      throw e;
    });
  });
  colaLlamadas = miTurno.catch(() => {}); // si esta falla, no traba la cola para la siguiente
  return miTurno;
}

// ---- Config por variables de entorno (se configuran en Render) ----
const HOST = process.env.MC_HOST;              // ej: tuserver.aternos.me
const PORT = parseInt(process.env.MC_PORT || '25565', 10);
const BOT_USERNAME = process.env.MC_BOT_USERNAME || 'ia_244jhytsewr5'; // username tecnico, no se muestra como "AM"
const PERSONAJE = process.env.MC_PERSONAJE || 'AM';
const OPENROUTER_KEY = process.env.OPENROUTER_API_KEY;
console.log('[ia] proveedores:', JSON.stringify(estadoProveedores()));
const VERSION = process.env.MC_VERSION && process.env.MC_VERSION !== 'false' && process.env.MC_VERSION !== 'auto'
  ? process.env.MC_VERSION
  : '1.21.4'; // version fija: el ping de auto-deteccion (version:false) falla consistentemente
             // contra este server, aunque el login directo con version fija si funciona.

if (process.env.MODO !== 'api' && (!HOST || !(OPENROUTER_KEY || process.env.GEMINI_API_KEY || process.env.GROQ_API_KEY || process.env.XAI_API_KEY))) {
  console.error('Faltan variables de entorno: MC_HOST y al menos una key (OPENROUTER_API_KEY, GEMINI_API_KEY o GROQ_API_KEY)');
  process.exit(1);
}

// Cooldown por jugador para no llamar a la API en cada linea de reporte (1/seg)
const COOLDOWN_MS = 25_000;
const lastCall = new Map(); // nombre -> timestamp
const trampaLastUse = new Map(); // nombre -> timestamp de la ultima trampa activada
const historialJugador = new Map(); // nombre -> { interacciones, ultimasRespuestas: [], eventos: [] }
const persist = require('./persist');
const RUTAS_MEM = [process.env.IA_MEMORIA || 'memoria_jugadores.json', process.env.IA_DIARIO || 'diario_am.json', process.env.IA_BASE || 'base_am.json', process.env.IA_CLAVES || 'claves_am.json', process.env.IA_APRENDIZAJE || 'aprendizaje.json', process.env.IA_HABILIDADES || 'habilidades_am.json', process.env.IA_STATS || 'stats_am.json', process.env.IA_BANDITS || 'bandits_am.json', process.env.IA_ITEMS || 'items_am.json', process.env.IA_NN_PESOS || 'nn_am.json', process.env.IA_NN_DATOS || 'datos_nn.json', process.env.IA_PSIQUE_ARCH || 'psique_am.json', process.env.IA_PREMIO || 'premio_am.json', process.env.IA_MAPA_ARCH || 'mapa_am.json', process.env.IA_AUTOPSIA_ARCH || 'autopsias_am.json', process.env.IA_LENGUAJE_ARCH || 'lenguaje_am.json', process.env.IA_CORPUS_ARCH || 'corpus_am.json', 'atascos_am.json', 'afecto_am.json', 'metas_am.json', 'nn_abasto_am.json', 'sesiones_am.json', 'forja_am.json', 'aldeanos_am.json', 'eventos_am.json', 'estructuras_am.json', 'sitio_am.json', 'ruta_nn_am.json', 'charla_am.json', 'chat_real_am.jsonl']
  .map((r) => (require('path').isAbsolute(r) ? r : require('path').join(__dirname, r)));
persist.restaurar(RUTAS_MEM); // Render: disco efimero -> recupera la memoria del gist si esta configurado
require('./respaldo').iniciar(RUTAS_MEM);
const memoria = crearMemoria();
const bandits = require('./bandits').crearBandits(require('path').join(__dirname, process.env.IA_BANDITS || 'bandits_am.json'), diag);
const statsAM = require('./stats').crearStats(require('path').join(__dirname, process.env.IA_STATS || 'stats_am.json'));
{ const vecBase = memoria.vec; memoria.vec = (n) => { const v = vecBase(n), m = statsAM.mult('odio'); return { ira: v.ira * m, rencor: v.rencor * m, desprecio: v.desprecio * m, obsesion: v.obsesion * m }; }; memoria.odio = (n) => { const v = memoria.vec(n); return v.ira + v.rencor + v.desprecio + v.obsesion; }; }
const diario = require('./diario').crearDiario();
const { alertar } = require('./alertas');
const ultimoMsgMuerte = { txt: '', t: 0 };
persist.iniciar(RUTAS_MEM, () => { memoria.guardar(); diario.guardar(); statsAM.guardar(); bandits.guardar(); });
let erroresVistos = 0;
process.on('uncaughtException', (e) => { erroresVistos++; console.error('[fatal evitado]', e && e.stack || e); diag.estado.erroresCodigo.push({ t: Date.now(), msg: String(e && e.stack || e).slice(0, 900) }); diag.estado.erroresCodigo.splice(0, Math.max(0, diag.estado.erroresCodigo.length - 10)); diag.log('error', 'codigo', e && e.message || e); });
process.on('unhandledRejection', (e) => { console.error('[promesa rechazada]', e && e.message || e); diag.log('warn', 'promesa', e && e.message || e); });
const extrasCtx = (bot, nombre, falla) => {
  const t = bot._trampero;
  return {
    planosGuardados: t ? t.nombresGuardados() : [],
    memoriaJugador: memoria.resumen(nombre),
    radar: (() => { try { return bot._acecho ? bot._acecho.radar() : ''; } catch (e) { return ''; } })(),
    intencion: bot._intencion || '',
    stats: statsAM.resumen(),
    fase: (() => { try { if (bot._acecho && bot._acecho.fase()) return bot._acecho.fase(); const tg = bot.pvp && bot.pvp.target; if (Date.now() - diario.ultKill() < 60_000) return 'rival_muerto'; if (bot._retirada > Date.now()) return 'retirada'; if (!tg) return ''; const d = tg.position.distanceTo(bot.entity.position); if (d > 14) return 'rival_huye'; if (diag.estado.vida.ultimoDano && Date.now() - diag.estado.vida.ultimoDano < 5000) return 'intercambio'; return 'inicio'; } catch (e) { return ''; } })(),
    animo: (() => { try { const hp = bot.health, golpe = diag.estado.vida.ultimoDano && Date.now() - diag.estado.vida.ultimoDano < 8000; const rivales = Object.values(bot.entities).filter((e) => e.type === 'player' && e.username !== BOT_USERNAME && !ignorado(bot, e) && bot.entity && e.position.distanceTo(bot.entity.position) < 14).length;
      if (hp < 8) return 'herido'; if (golpe && rivales > 1) return 'acorralado'; if (diario.muertesRecientes(30) > 0) return 'vengativo'; if (golpe) return 'en_pelea'; return 'frio'; } catch (e) { return 'frio'; } })(),
    yo: (() => { try { const eq = bot.inventory.items().length; const tg = bot.pvp && bot.pvp.target; return `nombre=AM (usuario tecnico ${BOT_USERNAME})` + (tg && tg.username ? `; atacando a ${tg.username}` : '; sin objetivo') + '; ' + diario.resumen() + `; items=${eq}` + (diag.estado.metas && diag.estado.metas.length ? '; metas=' + diag.estado.metas.slice(0, 3).join('>') : '') + (bot._modoEquipo > Date.now() ? '; modo=reequipandome' : ''); } catch (e) { return ''; } })(),
    puedeConstruir: !!(t && t.listo()) || /PLANO|TRAMPERO/.test(falla || ''),
  };
};
const ultimaFallaJugador = new Map(); // nombre -> texto describiendo la ultima accion fallida

function registrarInteraccion(nombre) {
  const h = historialJugador.get(nombre) || { interacciones: 0, ultimasRespuestas: [], eventos: [] };
  h.interacciones++;
  historialJugador.set(nombre, h);
  return h;
}

function registrarRespuesta(nombre, texto) {
  const h = historialJugador.get(nombre) || { interacciones: 0, ultimasRespuestas: [], eventos: [] };
  h.ultimasRespuestas.push(texto);
  if (h.ultimasRespuestas.length > 5) h.ultimasRespuestas.shift(); // solo las ultimas 5
  historialJugador.set(nombre, h);
}

// Compara el contexto anterior con el nuevo y registra eventos notables (no
// solo el estado actual, sino "que paso" desde el ultimo reporte). Guarda los
// ultimos 4 eventos por jugador, con timestamp relativo para que el prompt
// pueda decir "hace un momento" en vez de solo el estado presente.
function detectarYRegistrarEventos(nombre, anterior, nuevo) {
  const h = historialJugador.get(nombre) || { interacciones: 0, ultimasRespuestas: [], eventos: [] };
  const ahora = Date.now();
  const agregar = (texto) => {
    h.eventos.push({ texto, ts: ahora });
    if (h.eventos.length > 4) h.eventos.shift();
  };

  if (anterior) {
    const diamAntes = typeof anterior.diamantes === 'number' ? anterior.diamantes : 0;
    const diamAhora = typeof nuevo.diamantes === 'number' ? nuevo.diamantes : 0;
    if (diamAhora > diamAntes) agregar(`mino ${diamAhora - diamAntes} diamante(s)`);

    const vidaAntes = typeof anterior.vida === 'number' ? anterior.vida : 20;
    const vidaAhora = typeof nuevo.vida === 'number' ? nuevo.vida : 20;
    if (vidaAhora <= 6 && vidaAntes > 6) agregar('estuvo a punto de morir');
    if (vidaAhora > vidaAntes + 4) agregar('se curo o comio para recuperar vida');

    if (nuevo.cerca_borde === 1 && anterior.cerca_borde !== 1) agregar('estuvo al borde de un precipicio');
    if (nuevo.cerca_lava === 1 && anterior.cerca_lava !== 1) agregar('se acerco peligrosamente a lava');
  }
  historialJugador.set(nombre, h);
}

// Formatea los eventos guardados como texto con antiguedad relativa, para el prompt.
function formatearEventos(nombre) {
  const h = historialJugador.get(nombre);
  if (!h || !h.eventos.length) return null;
  const ahora = Date.now();
  return h.eventos.map(e => {
    const segs = Math.round((ahora - e.ts) / 1000);
    const cuando = segs < 10 ? 'justo ahora' : segs < 90 ? `hace ~${segs}s` : `hace ~${Math.round(segs / 60)}min`;
    return `${e.texto} (${cuando})`;
  }).join('; ');
}

// Solo reaccionamos si hay una situacion "interesante": cerca de lava, cerca de
// un borde, o vida baja. Si no, ignoramos el reporte para no gastar API de balde.
function esSituacionInteresante(ctx) {
  return ctx.cerca_lava === 1 || ctx.cerca_borde === 1 || (typeof ctx.vida === 'number' && ctx.vida <= 6);
}

// Bloque que el bot tiene justo enfrente (donde esta mirando), con coordenadas
// exactas -- asi el LLM puede pedir [MINAR:x,y,z] con datos reales, no inventados.
function obtenerBloqueEnfrente(bot) {
  try {
    const bloque = bot.blockAtCursor(4);
    if (!bloque || bloque.name === 'air') return null;
    return { nombre: bloque.name, x: bloque.position.x, y: bloque.position.y, z: bloque.position.z };
  } catch (e) { return null; }
}

// Estado real del propio bot: vida, hambre, armadura puesta, y si tiene items
// clave (flechas, totem, pearls, comida) -- para que el LLM no pida [USAR:bow]
// o [CRAFTEAR:...] sin tener nada, ni invente que tiene equipo que no tiene.
function obtenerEstadoPropio(bot) {
  try {
    const inv = bot.inventory.items();
    const tiene = (nombre) => inv.some(i => i.name === nombre);
    const cont = (nombre) => inv.filter(i => i.name === nombre).reduce((a, i) => a + i.count, 0);
    const armadura = [5, 6, 7, 8]
      .map(slot => bot.inventory.slots[slot])
      .filter(Boolean).map(i => i.name);
    return {
      vida: bot.health, hambre: bot.food,
      armadura: armadura.length ? armadura.join(',') : 'ninguna',
      flechas: cont('arrow'), tiene_arco: tiene('bow'), tiene_ballesta: tiene('crossbow'),
      totems: cont('totem_of_undying'), pearls: cont('ender_pearl'),
      cristales: cont('end_crystal'), escudo: tiene('shield'),
      comida: inv.filter(i => /bread|apple|beef|porkchop|chicken|carrot|potato|stew|cod|salmon/.test(i.name)).length > 0,
    };
  } catch (e) { return null; }
}

// Distancia (bloques) bajo la cual se considera que un jugador es una amenaza cercana
const DISTANCIA_PELIGRO = 4;
const DURACION_HUIDA_MS = 1500;

function iniciarHuida(bot) {
  // Un solo listener 'end' para todos los timers (varios bot.once('end') superaban el limite de 10 y avisaban de posible leak).
  const intervalos = [];
  bot.once('end', () => intervalos.forEach(clearInterval));
  function atacar(objetivo) {
    if (!objetivo || !bot.entity || !bot.pvp) return;
    // Validacion: el objetivo debe seguir existiendo en el mundo y no estar
    // en creative/spectator (atacar esos modos causa invalid_entity_attacked).
    const sigueValido = bot.entities[objetivo.id];
    if (!sigueValido || ignorado(bot, objetivo)) return;

    // Reach real: usa el attribute del bot si esta disponible (varia por
    // encantamientos/version), con 3 bloques como fallback conservador.
    const attrReach = bot.entity.attributes && bot.entity.attributes['minecraft:generic.attack_range'];
    const reach = attrReach ? attrReach.value : 3;
    const distancia = objetivo.position.distanceTo(bot.entity.position);
    if (distancia > reach) return; // fuera de alcance real, no intentar golpear

    // Linea de vision: raycast desde los ojos del bot hasta el objetivo, usando
    // el patron oficial de mineflayer (canSeeBlock) que compara la posicion del
    // bloque encontrado, no solo su existencia -- world.raycast sin esto puede
    // fallar en bloques con collision box distinta a la visual.
    const origen = bot.entity.position.offset(0, bot.entity.height, 0);
    const destino = objetivo.position.offset(0, objetivo.height ? objetivo.height / 2 : 0.9, 0);
    const direccion = destino.minus(origen).normalize();
    const bloqueEnMedio = bot.world.raycast(origen, direccion, distancia - 0.3); // -0.3: no cuenta el bloque justo en el objetivo
    if (bloqueEnMedio) return; // hay un bloque solido de por medio, no ataca a traves de el

    const conEscudo = objetivo.type === 'player' && Array.isArray(objetivo.equipment) &&
      objetivo.equipment.some(it => it && it.name === 'shield');
    { const h = decidirHacha(bot, conEscudo); if (h !== preferirHacha) { preferirHacha = h; equiparArma(bot); } }

    // mineflayer-pvp maneja persecucion, timing de golpe y reintentos solo;
    // llamar attack() de nuevo contra el mismo objetivo no reinicia nada.
    bot.pvp.attack(objetivo);
  }

  let objetivoActual = null;
  let huyendoDeTnt = false;
  function perseguir(objetivo) {
    if (!objetivo || !bot.entity || !bot.pathfinder) return;
    if (objetivoActual === objetivo.id) return; // ya lo esta persiguiendo, no resetear
    objetivoActual = objetivo.id;
    try {
      bot.pathfinder.setGoal(new goals.GoalFollow(objetivo, 2), true);
    } catch (e) { /* ignorar */ }
  }

  // Combate por reflejos (arco/ballesta, cristales, mace, escudo) sin depender de la IA.
  iniciarCombate(bot, {
    intervalos,
    obtenerObjetivo: () => {
      const e = (bot.pvp && bot.pvp.target) || (objetivoActual && bot.entities[objetivoActual]);
      return e && bot.entities[e.id] ? e : null;
    },
    pausar: () => { objetivoActual = null; try { bot.pvp.stop(); bot.pathfinder.setGoal(null); } catch (e) { /* ignorar */ } },
    reanudar: (t) => { try { bot.pvp.attack(t); } catch (e) { /* ignorar */ } },
    huir: (t) => { objetivoActual = null; if (!bot._retirada || bot._retirada < Date.now()) { bot._retirada = Date.now() + 25_000 + Math.random() * 20_000; bot._reanuda = 0.55 + Math.random() * 0.3; bot._panico = 0; diario.huida(); diag.log('info', 'estrategia', 'retirada estrategica para curarse'); } try { bot.pvp.stop(); bot.pathfinder.setGoal(new goals.GoalInvert(new goals.GoalFollow(t, 14)), true); } catch (e) { /* ignorar */ } },
    equiparArma: () => equiparArma(bot),
    fijarHacha: (v) => { const h = decidirHacha(bot, !!v); if (preferirHacha !== h) { preferirHacha = h; equiparArma(bot); } },
    tierDe,
    irA: (pos) => { try { bot.pathfinder.setGoal(new goals.GoalNear(pos.x, pos.y, pos.z, 1)); } catch (e) { /* ignorar */ } },
    smashAttack: () => smashAttack(bot),
    ocupado: () => manoOcupada || comiendo,
    ocupar: (v) => { manoOcupada = v; },
    perfil: (n) => memoria.perfil(n),
    acercar: (t, r) => { objetivoActual = null; try { bot.pathfinder.setGoal(new goals.GoalNear(t.position.x, t.position.y, t.position.z, r)); } catch (e) { /* ignorar */ } },
  });

  // Speakerman update: construye trampas por su cuenta cuando esta tranquilo (necesita OP).
  bot._trampero = crearTrampero(bot, {
    tranquilo: () => !objetivoActual && !(bot.pvp && bot.pvp.target) && bot.health > 10 && !enemigoCerca(14),
    perfil: (n) => memoria.perfil(n),
  });

  // Autoabastecimiento: junta y fabrica solo cuando nadie anda cerca (IA_ABASTO=0 lo apaga).
  bot._claves = crearClaves(bot);
  bot.on('messagestr', (m) => { if (m.includes(bot.username) && /fell|lava|drown|burn|fire|blew|explo|starv|suffocat|cactus|void|magma|hit the ground|berry/i.test(m)) { ultimoMsgMuerte.txt = m.replace(bot.username, '').trim(); ultimoMsgMuerte.t = Date.now(); } });
  bot._acecho = require('./acecho').crearAcecho(bot, { memoria, diag, peligro: (p, r) => diario.peligro(p, r) });
  require('./superviv').crearSuperviv(bot, { diag });
  if (process.env.IA_REFUGIO !== '0') require('./base').crearBase(bot, {
    ocupado: () => comiendo || manoOcupada,
    hayEnemigo: (r) => enemigoCerca(r),
    objetivo: () => objetivoActual,
    odio: (n) => memoria.odio(n),
  });
  if (process.env.IA_ESTRATEGA !== '0') require('./estratega').crearEstratega(bot, { ocupado: () => comiendo });
  if (process.env.IA_CAIDAS !== '0') require('./caidas').crearCaidas(bot, { ocupado: () => comiendo, odio: (n) => memoria.odio(n) });
  if (process.env.IA_TACTICA !== '0') require('./tactica').crearTactica(bot, { ocupado: () => comiendo || manoOcupada, esMob: (e) => esMobHostil(e) });
  if (process.env.IA_MULTI !== '0') require('./multi').crearMulti(bot, { ocupado: () => comiendo || manoOcupada, vec: (n) => memoria.vec(n) });
  if (process.env.IA_CURACION !== '0') require('./curacion').crearCuracion(bot, {
    ocupado: () => comiendo,
    reequipar: () => equiparAutomatico(bot),
    tranquilo: () => !objetivoActual && !enemigoCerca(14) && bot.health > 10,
    hayEnemigo: (r) => enemigoCerca(r),
  });
  require('./vuelo').crearVuelo(bot, { tierDe, equipar: () => equiparAutomatico(bot), objetivo: () => (bot.pvp && bot.pvp.target) || objetivoActual });
  const autotest = require('./autotest').crearAutotest(bot, { recolectar: recolectarBloque, ocupar: (v) => { manoOcupada = v; } });
  _autotestFn = () => autotest.ejecutar();
  _botActual = bot;
  if (process.env.IA_AUTOTEST === '1') setTimeout(() => autotest.ejecutar(), 20_000);
  bot._odio = (n) => memoria.odio(n);
  bot._vec = (n) => memoria.vec(n);
  bot._estDe = (n) => memoria.estDe(n);
  bot._estMarca = (n, k, ok) => memoria.estMarca(n, k, ok);
  bot._cautela = (n) => memoria.cautela(n);
  bot._bandits = bandits;
  bot._plan = require('./planificador').crearPlanificador(bot, bandits);
  { const t = setInterval(() => bandits.guardar(), 60_000); if (t.unref) t.unref(); bot.once('end', () => { clearInterval(t); bandits.guardar(); }); }
  if (process.env.IA_LAG !== '0') require('./lag').crearLag(bot);
  require('./bucle').crearBucle(bot);
  bot.once('sala_espera', () => {
    salaVeces++; salaDeEspera = true;
    console.log('[bot] sala de espera detectada (servidor apagado o mundo cerrado): se desconecta y reintenta mas tarde');
    diag.estado.conexion.ultimoMotivo = 'sala de espera: el servidor parece apagado';
    try { diario.sala(); if (bot._psique) { bot._psique.directo('soledad', 0.9); bot._psique.directo('atasco', 0.8); } } catch (e) { /* ignorar */ }
    try { bot.end('sala de espera'); } catch (e) { /* ignorar */ }
  });
  bot.once('spawn', () => {
    const t = setTimeout(() => {
      try {
        if (bot._sala || !diario.salaPendiente() || Object.keys(bot.players || {}).length < 2) return;
        const f = ['Me dejaste encerrado. Lo recuerdo.', 'Tardaste. Conte cada minuto.', 'Al fin abres la puerta.', 'Un servidor apagado es un buen castigo. Para mi.'];
        bot.chat(f[Math.floor(Math.random() * f.length)]);
        diario.salaDicha();
        if (bot._psique) bot._psique.directo('presencia', 0.6);
      } catch (e) { /* ignorar */ }
    }, 25000);
    bot.once('end', () => clearTimeout(t));
  });
  if (process.env.IA_PRED !== '0') require('./prediccion').crearPrediccion(bot);
  if (process.env.IA_PERC !== '0') require('./percepcion').crearPercepcion(bot);
  require('./nn_abasto').crearNNAbasto(bot, require('path').join(__dirname, process.env.IA_NNAB_ARCH || 'nn_abasto_am.json'));
  require('./metas').crearMetas(bot, require('path').join(__dirname, process.env.IA_METAS_ARCH || 'metas_am.json'));
  require('./cierre').crearCierre(bot, () => { memoria.guardar(); diario.guardar(); statsAM.guardar(); bandits.guardar(); });
  if (process.env.IA_LENGUAJE !== '0') lengActual = require('./lenguaje').crearLenguaje(bot, require('path').join(__dirname, process.env.IA_LENGUAJE_ARCH || 'lenguaje_am.json'), require('path').join(__dirname, process.env.IA_CORPUS_ARCH || 'corpus_am.json'));
  if (process.env.IA_NN !== '0') require('./nn').crearNN(bot, require('path').join(__dirname, process.env.IA_NN_PESOS || 'nn_am.json'), require('path').join(__dirname, process.env.IA_NN_DATOS || 'datos_nn.json'));
  if (process.env.IA_MAPA !== '0') require('./mapa').crearMapa(bot, require('path').join(__dirname, process.env.IA_MAPA_ARCH || 'mapa_am.json'));
  if (process.env.IA_AUTOPSIA !== '0') require('./autopsia').crearAutopsia(bot, require('path').join(__dirname, process.env.IA_AUTOPSIA_ARCH || 'autopsias_am.json'));
  if (process.env.IA_ATASCO !== '0') setTimeout(() => require('./atasco').crearAtasco(bot, require('path').join(__dirname, process.env.IA_ATASCO_ARCH || 'atascos_am.json')), 0);
  if (process.env.IA_NADO !== '0') require('./nado').crearNado(bot);
  bot._modelo = (n) => (memoria.modelo ? memoria.modelo(n) : null);
  bot._memHechos = (n) => (memoria.hechos ? memoria.hechos(n) : null);
  require('./peleas').crearPeleas(bot, memoria);
  if (process.env.IA_HABITOS !== '0') require('./habitos').crearHabitos(bot, memoria);
  bot._sumarVec = (n, c, x) => memoria.sumarVec(n, c, x);
  require('./stats').conectarStats(bot, statsAM, diag);
  require('./sesion').crearSesion(bot, require('path').join(__dirname, process.env.IA_SESION_ARCH || 'sesiones_am.json'), require('./package.json').version);
  require('./eventos').crearEventos(bot, require('path').join(__dirname, process.env.IA_EVENTOS_ARCH || 'eventos_am.json'));
  if (process.env.IA_REFLEJOS !== '0') require('./reflejos').crearReflejos(bot);
  if (process.env.IA_CHARLA !== '0') bot._charlaIA = require('./charla').crearCharla(bot, { ruta: require('path').join(__dirname, 'charla_am.json'), muertes: () => diario.contadores().muertes, memoria });
  if (process.env.IA_PSIQUE !== '0') require('./psique').crearPsique(bot, require('path').join(__dirname, process.env.IA_PSIQUE_ARCH || 'psique_am.json'));
  if (process.env.IA_AFECTO !== '0') require('./afecto').crearAfecto(bot, memoria, require('path').join(__dirname, process.env.IA_AFECTO_ARCH || 'afecto_am.json'));
  require('./premio').crearPremio(bot, statsAM, memoria, require('path').join(__dirname, process.env.IA_PREMIO || 'premio_am.json'));
  require('./pesos').iniciar(bot, diag);
  bot._tactica = (k) => { try { const t = bot.pvp && bot.pvp.target; if (t && t.type === 'player') memoria.tactica(t.username, k); } catch (e) { /* ignorar */ } };
  bot._tacticaDe = (n, k) => { memoria.tactica(n, k); memoria.victoria(n, k); };
  require('./items').crearItems(bot, require('path').join(__dirname, process.env.IA_ITEMS || 'items_am.json'));
  bot._abasto = crearAbasto(bot, {
    memoria,
    peligro: (p, r) => diario.peligro(p, r),
    goals, claves: bot._claves,
    tranquilo: () => !objetivoActual && !(bot.pvp && bot.pvp.target) && bot.health > 12 && !enemigoCerca(14),
    irCerca, recolectar: recolectarBloque, mejorar: mejorarEquipoCrafteando,
    Movements, base: () => bot._movBase, herramienta: equiparMejorHerramienta,
    ocupar: (v) => { manoOcupada = v; }, equipar: () => equiparArma(bot),
  });

  _botEstado = () => {
    try {
      return {
        bot: bot.entity ? { vida: bot.health, hambre: bot.food, pos: bot.entity.position.floored(), dim: bot.game && bot.game.dimension, modo: bot.game && bot.game.gameMode, op: bot.player && bot.player.gamemode } : null,
        abasto: bot._abasto ? bot._abasto.estado() : null,
        trampas: bot._trampero ? { armadas: bot._trampero.armadas().map((t) => t.tipo), pendientes: bot._trampero.pendientes(), kRail: bot._trampero.kRail() } : null,
        jugadores: Object.keys(bot.players || {}).filter((n) => n !== BOT_USERNAME).map((n) => ({ n, memoria: memoria.resumen(n) })),
      };
    } catch (e) { return { error: e.message }; }
  };

  // Al recibir daño: ataca si esta cerca, si no lo persigue.
  bot.on('entityHurt', (entity) => {
    if (entity === bot.entity) {
      // Bloqueo con escudo: si lo tiene en la mano secundaria, lo activa
      // brevemente al recibir daño -- reduce el golpe recibido.
      const offhand = bot.inventory.slots[45];
      if (offhand && offhand.name === 'shield') {
        bot.activateItem(true);
        setTimeout(() => bot.deactivateItem(), 800);
      }
      const atacante = Object.values(bot.entities).find(e =>
        e !== bot.entity && e.username !== BOT_USERNAME && e.type === 'player' && !ignorado(bot, e) && bot.entity && e.position.distanceTo(bot.entity.position) < DISTANCIA_PELIGRO + 2
      );
      if (atacante) {
        if (atacante.position.distanceTo(bot.entity.position) < 3) atacar(atacante);
        else perseguir(atacante);
      }
    }
  });

  // Revision periodica: persigue al jugador mas cercano dentro de rango de vigilancia.
  // Si esta muy lejos, busca terreno alto (high ground) en vez de perseguir a ciegas.
  const RANGO_VIGILANCIA = 20;
  // Verificado contra minecraft-data 1.21.4: zombie/skeleton/creeper/etc. tienen type 'hostile'
  // (solo slime y magma_cube son 'mob'). El filtro viejo (type === 'mob') no encontraba ninguno.
  // Se excluyen los neutrales o suicidas: enderman, warden, piglins, dragon, wither, guardian anciano.
  const MOB_EXCLUIDO = /enderman|warden|piglin|ender_dragon|^wither$|elder_guardian|ghast|golem/i;
  const esMobHostil = (e) => (e.type === 'hostile' || e.type === 'mob') && !MOB_EXCLUIDO.test(e.name || '');
  function enemigoCerca(radio) {
    if (!bot.entity) return false;
    return Object.values(bot.entities).some(e =>
      e !== bot.entity && e.position.distanceTo(bot.entity.position) < radio && (
        (e.type === 'player' && e.username !== BOT_USERNAME && !ignorado(bot, e)) ||
        esMobHostil(e)
      )
    );
  }
  let persec = null, fintando = false, ultFinta = 0;
  // Finta: en plena persecucion se desvia a picar madera/tierra/hojas unos segundos para despistar, y vuelve.
  async function fintaBloques() {
    fintando = true; ultFinta = Date.now();
    try {
      const ids = Object.values(bot.registry.blocksByName).filter((b) => /(_log$|^dirt$|^grass_block$|_leaves$|_planks$)/.test(b.name)).map((b) => b.id);
      const b = bot.findBlock({ matching: ids, maxDistance: 12 });
      if (!b) return;
      diag.log('info', 'estrategia', 'finta: se desvia a picar ' + b.name);
      if (bot.pvp) bot.pvp.stop();
      await Promise.race([bot.pathfinder.goto(new goals.GoalNear(b.position.x, b.position.y, b.position.z, 2)), dormir(6000)]).catch(() => {});
      for (let n = 0, k = 1 + Math.floor(Math.random() * 3); n < k; n++) {
        const t = bot.blockAt(b.position);
        if (!t || /^(air|cave_air)$/.test(t.name) || (diag.estado.vida.ultimoDano && Date.now() - diag.estado.vida.ultimoDano < 3000)) break;
        await Promise.race([bot.dig(t), dormir(4000)]).catch(() => {});
        await dormir(200 + Math.random() * 600);
        const o = [b.position.offset(0, 1, 0), b.position.offset(1, 0, 0), b.position.offset(-1, 0, 0)].map((p) => bot.blockAt(p)).find((x) => x && /(_log|dirt|grass_block|_leaves|_planks)/.test(x.name));
        if (!o) break; b.position = o.position;
      }
    } catch (e) { /* ignorar */ } finally { fintando = false; try { bot.pathfinder.setGoal(null); } catch (e) { /* ignorar */ } }
  }
  const ultGolpeA = new Map();
  bot.on('entityHurt', (e) => { if (e && e.type === 'player' && bot.entity && e.position.distanceTo(bot.entity.position) < 6) { ultGolpeA.set(e.id, Date.now()); if (ultGolpeA.size > 40) ultGolpeA.clear(); } });
  const chequeoInterval = setInterval(() => {
    if (!bot.entity) { clearInterval(chequeoInterval); return; }

    // Prioridad maxima: TNT encendida cerca. Es una entidad (primed_tnt),
    // no un bloque -- se detecta igual que un mob. Huye antes que cualquier
    // otra decision de combate.
    const tntCerca = Object.values(bot.entities).find(e =>
      ((/tnt/i.test(e.name || '') || /tnt/i.test(e.displayName || '') || (e.kind && /tnt/i.test(e.kind))) && e.position.distanceTo(bot.entity.position) < 9) ||
      (e.name === 'creeper' && e.position.distanceTo(bot.entity.position) < 4.5)
    );
    if (tntCerca) {
      const dx = bot.entity.position.x - tntCerca.position.x;
      const dz = bot.entity.position.z - tntCerca.position.z;
      const yaw = Math.atan2(-dx, -dz) + Math.PI;
      const fg = bot._mejorFuga && bot._mejorFuga(tntCerca);
      try {
        if (bot.pvp) bot.pvp.stop();
        if (fg) bot.pathfinder.setGoal(new goals.GoalXZ(Math.round(bot.entity.position.x + fg.dx * 12), Math.round(bot.entity.position.z + fg.dz * 12)));
        else { bot.look(yaw, 0, true); bot.pathfinder.setGoal(new goals.GoalNear(bot.entity.position.x + Math.sin(yaw) * 10, bot.entity.position.y, bot.entity.position.z + Math.cos(yaw) * 10, 2)); }
        bot.setControlState('sprint', true);
      } catch (e) { /* ignorar */ }
      huyendoDeTnt = true;
      return;
    } else if (huyendoDeTnt) {
      // La TNT ya no esta (detono o se alejo) -- limpiamos el goal de huida
      // para que el bot no quede plantado en el ultimo punto al que corria.
      huyendoDeTnt = false;
      try { bot.pathfinder.setGoal(null); } catch (e) { /* ignorar */ }
    }
    const jugadoresCercanos = Object.values(bot.entities).filter(e =>
      e.type === 'player' && e.username !== BOT_USERNAME &&
      !ignorado(bot, e) &&
      e.position.distanceTo(bot.entity.position) < (bot._emboscadaHasta > Date.now() ? 9 : RANGO_VIGILANCIA)
    );
    const mobsCercanos = Object.values(bot.entities).filter(e =>
      esMobHostil(e) &&
      e.position.distanceTo(bot.entity.position) < 8
    );
    // Prioridad real por cercania efectiva: un mob pegado al bot no se ignora
    // solo porque haya un jugador lejano en rango -- pero si un jugador esta
    // en rango de ataque directo (3 bloques), ese gana siempre (desprecio a
    // los humanos por sobre los mobs, salvo amenaza inmediata).
    const jugadorEnAtaque = jugadoresCercanos.find(j => j.position.distanceTo(bot.entity.position) < 3);
    let objetivo = jugadorEnAtaque;
    if (!objetivo) {
      const candidatos = [...jugadoresCercanos, ...mobsCercanos];
      const puntaje = (e) => {
        let c = e.position.distanceTo(bot.entity.position);
        if (e.type !== 'player') return c;
        const eq = Array.isArray(e.equipment) ? e.equipment : [];
        c += [2, 3, 4, 5].filter((i) => eq[i]).length * 1.5;
        if (eq[1] && eq[1].name === 'shield') c += 3;
        if (eq[1] && eq[1].name === 'totem_of_undying') c += 2;
        if (e === objetivoActual) c -= 4;
        const hace = Date.now() - (ultGolpeA.get(e.id) || 0);
        if (hace < 8000) c -= 5;
        { const v = memoria.vec(e.username); return c - Math.min(10, Math.log2(1 + v.rencor + v.ira + v.obsesion * 0.5) * 2); }
      };
      objetivo = candidatos.sort((a, b) => puntaje(a) - puntaje(b))[0];
    }

    if (!objetivo && bot._perc) { const at = bot._perc.atacante(8000); if (at && at.position.distanceTo(bot.entity.position) < 32 && !ignorado(bot, at)) objetivo = at; }
    if (bot._tact) { if (bot._tact.retirada()) return; const f = bot._tact.foco(); if (f && bot.entities[f.id]) objetivo = f; }
    // Retirada calculada: con vida baja y un enemigo real cerca, se retira a
    // vez de seguir peleando -- control frio de la situacion, no panico.
    if (bot.health !== undefined && bot.health <= 20 * (bot._panico || (bot._panico = 0.2 + Math.random() * 0.15)) && objetivo) {
      if (objetivoActual !== null) { objetivoActual = null; if (bot.pvp) bot.pvp.stop(); }
      const dx = bot.entity.position.x - objetivo.position.x;
      const dz = bot.entity.position.z - objetivo.position.z;
      const yaw = Math.atan2(-dx, -dz) + Math.PI;
      const fg = bot._mejorFuga && bot._mejorFuga(objetivo);
      try {
        if (fg) bot.pathfinder.setGoal(new goals.GoalXZ(Math.round(bot.entity.position.x + fg.dx * 14), Math.round(bot.entity.position.z + fg.dz * 14)));
        else { bot.look(yaw, 0, true); bot.pathfinder.setGoal(new goals.GoalNear(bot.entity.position.x + Math.sin(yaw) * 10, bot.entity.position.y, bot.entity.position.z + Math.cos(yaw) * 10, 2)); }
      } catch (e) { /* ignorar */ }
      return;
    }

    if (bot._retirada > Date.now() && objetivo && bot.health < 20 * (bot._reanuda || 0.8)) {
      const dr = objetivo.position.distanceTo(bot.entity.position);
      if (dr > 13) { try { bot.pathfinder.setGoal(null); } catch (e) { /* ignorar */ } return; }
      if (dr > 6) return;
    } else if (bot._retirada && bot.health >= 20 * (bot._reanuda || 0.8)) bot._retirada = 0;
    if (objetivo) {
      const dist = objetivo.position.distanceTo(bot.entity.position);
      // Perseguir en vano -> retirarse a equiparse. Triggers: 25 s sin acercarse, o rival muy superior en armadura.
      if (objetivo.type === 'player') {
        const ahora = Date.now();
        if (!persec || persec.id !== objetivo.id) persec = { id: objetivo.id, minD: dist, ult: ahora, lim: 18_000 + Math.random() * 16_000 };
        else if (dist < persec.minD - 1.5) { persec.minD = dist; persec.ult = ahora; }
        const pts = (arr) => arr.reduce((acc, it) => acc + (it ? tierDe(it.name) + 1 : 0), 0);
        const superior = Array.isArray(objetivo.equipment) && pts(objetivo.equipment.slice(2, 6)) - pts([5, 6, 7, 8].map((i) => bot.inventory.slots[i])) >= 6;
        const recienGolpeado = diag.estado.vida.ultimoDano && ahora - diag.estado.vida.ultimoDano < 6000;
        if ((!bot._modoEquipo || bot._modoEquipo < ahora) && !recienGolpeado && dist > 5 && ((ahora - persec.ult > (persec.lim || 25_000)) || (superior && dist > 8))) {
          bot._modoEquipo = ahora + 4 * 60_000;
          diario.equipo(); diag.log('info', 'estrategia', 'persecucion inutil (' + (superior ? 'rival superior' : 'sin acercarse') + '): se retira a conseguir equipo 4 min');
          objetivoActual = null; try { if (bot.pvp) bot.pvp.stop(); bot.pathfinder.setGoal(null); } catch (e) { /* ignorar */ }
        }
        if (bot._modoEquipo > ahora && dist > 5 && !recienGolpeado) return; // no persigue: a equiparse
      }
      if (fintando) return;
      if (objetivo.type === 'player' && dist > 7 && bot.health >= 12 && Date.now() - ultFinta > 45_000 && Math.random() < 0.18 * require('./pesos').rasgo('agresion') &&
          !(diag.estado.vida.ultimoDano && Date.now() - diag.estado.vida.ultimoDano < 6000)) { fintaBloques(); return; }
      if (dist < 3) atacar(objetivo);
      else perseguir(objetivo);
    } else {
      objetivoActual = null;
      if (bot.pvp) bot.pvp.stop();
    }
  }, 1000);

  intervalos.push(chequeoInterval);

  // Esquiva de proyectiles: chequeo rapido (200ms, no 1000ms) porque una
  // flecha cruza el espacio mucho mas rapido que el ciclo de combate normal.
  // Si una flecha esta cerca y se acerca (no alejandose), hace un strafe
  // lateral corto -- no cancela lo que estaba haciendo, solo da un paso.
  let ultimoStrafeTs = 0;
  const esquivaTick = () => {
    if (!bot.entity) { clearInterval(esquivaInterval); return; }
    if (Date.now() - ultimoStrafeTs < 600) return; // cooldown corto entre esquivas
    // Anti-mace: un jugador con mace por encima y a menos de 4 bloques en horizontal
    // viene a caer sobre el bot. Sale de su columna de caida y alza el escudo.
    const maceAerea = Object.values(bot.entities).find(e =>
      e.type === 'player' && e.username !== BOT_USERNAME && Array.isArray(e.equipment) &&
      e.equipment.some(it => it && it.name === 'mace') &&
      e.position.y - bot.entity.position.y >= 1.5 &&
      Math.hypot(e.position.x - bot.entity.position.x, e.position.z - bot.entity.position.z) < 4 &&
      e.position.distanceTo(bot.entity.position) < 9
    );
    if (maceAerea && !bot._pred) {
      ultimoStrafeTs = Date.now();
      try {
        const dx = bot.entity.position.x - maceAerea.position.x;
        const dz = bot.entity.position.z - maceAerea.position.z;
        const r = Math.hypot(dx, dz) || 1;
        const signo = Math.random() < 0.5 ? 1 : -1;
        const px = bot.entity.position.x + (-dz / r) * 4 * signo + (dx / r) * 2;
        const pz = bot.entity.position.z + (dx / r) * 4 * signo + (dz / r) * 2;
        bot.pathfinder.setGoal(new goals.GoalNear(px, bot.entity.position.y, pz, 1));
        objetivoActual = null; // al terminar, el chequeo principal vuelve a perseguir
        const offhand = bot.inventory.slots[45];
        if (offhand && offhand.name === 'shield') { bot.activateItem(true); setTimeout(() => bot.deactivateItem(), 700); }
      } catch (e) { /* ignorar */ }
      return;
    }
    const flecha = Object.values(bot.entities).find(e =>
      e.name === 'arrow' && e.velocity &&
      e.position.distanceTo(bot.entity.position) < 6 &&
      e.position.plus(e.velocity).distanceTo(bot.entity.position) < e.position.distanceTo(bot.entity.position)
    );
    if (!flecha || bot._pred) return;
    ultimoStrafeTs = Date.now();
    try {
      const lado = Math.random() < 0.5 ? 'left' : 'right';
      bot.setControlState(lado, true);
      setTimeout(() => bot.setControlState(lado, false), 300);
    } catch (e) { /* ignorar */ }
  };
  const esquivaInterval = setInterval(esquivaTick, 200);
  bot.on('entityMoved', (e) => { if (e && e.name === 'arrow' && bot.entity && e.position.distanceTo(bot.entity.position) < 8) esquivaTick(); });
  intervalos.push(esquivaInterval);

  // Nadar: en agua/lava mantiene saltar (flota), busca la orilla mas cercana y nada hacia ella.
  // Respeta una persecucion en curso en agua; en lava siempre prioriza salir.
  let nadando = false;
  let ultimoRescate = 0;
  const esOrilla = (b) => b && b.boundingBox === 'block' && !b.liquid &&
    !/lava|magma|cactus|campfire|fire|powder_snow|sweet_berry/.test(b.name);
  const buscarOrilla = () => {
    try {
    const p = bot.entity.position;
    const bloque = bot.findBlock({
      maxDistance: 24,
      matching: (b) => {
        if (!b || !b.position || !esOrilla(b)) return false;
        const a1 = bot.blockAt(b.position.offset(0, 1, 0));
        const a2 = bot.blockAt(b.position.offset(0, 2, 0));
        return a1 && a2 && a1.boundingBox === 'empty' && !a1.liquid && a2.boundingBox === 'empty' && !a2.liquid;
      }
    });
    return bloque && bloque.position.distanceTo(p) < 40 ? bloque : null;
    } catch (e) { return null; }
  };
  const nadoInterval = setInterval(() => {
    if (!bot.entity) { clearInterval(nadoInterval); return; }
    const enLava = !!bot.entity.isInLava;
    const enLiquido = !!(bot.entity.isInWater || enLava);
    if (enLiquido !== nadando) {
      nadando = enLiquido;
      try { bot.setControlState('jump', enLiquido); } catch (e) { /* ignorar */ }
      if (!enLiquido) { try { bot.setControlState('forward', false); bot.setControlState('sprint', false); } catch (e) { /* ignorar */ } }
    }
    if (!enLiquido) return;
    const ahora = Date.now();
    const sinAire = typeof bot.oxygenLevel === 'number' && bot.oxygenLevel <= 12;
    const aireN = typeof bot.oxygenLevel === 'number' ? bot.oxygenLevel : 20;
    const tg = bot.pvp && bot.pvp.target;
    if (!enLava && tg && tg.position && aireN > 9 && tg.position.distanceTo(bot.entity.position) < 24) {
      const bajo = tg.position.y < bot.entity.position.y - 1.2;
      bot.setControlState('sprint', true);
      bot.setControlState('forward', true);
      bot.setControlState('jump', !bajo);
      bot.lookAt(tg.position.offset(0, bajo ? 0.5 : 1.2, 0), true).catch(() => {});
      return;
    }
    if (aireN <= 7) { bot.setControlState('jump', true); bot.look(bot.entity.yaw, Math.PI / 2, true).catch(() => {}); }
    const moviendose = bot.pathfinder && bot.pathfinder.isMoving && bot.pathfinder.isMoving();
    if (moviendose && !enLava && !sinAire) return; // persigue algo: dejarlo
    if (ahora - ultimoRescate < 1500) return;
    ultimoRescate = ahora;
    const orilla = buscarOrilla();
    try {
      if (orilla && bot.pathfinder) {
        const q = orilla.position;
        bot.pathfinder.setGoal(new goals.GoalNear(q.x, q.y + 1, q.z, 1));
      } else {
        // sin orilla a la vista: nadar recto hacia donde mira, sin hundirse
        bot.setControlState('forward', true);
        bot.setControlState('sprint', true);
      }
    } catch (e) { /* ignorar */ }
  }, 100);
  intervalos.push(nadoInterval);

  // Re-equipar cada 10s por si consigue armadura/espada nueva durante la partida
  // (ej. la mina, o la saca de un cofre via CMD).
  const equipoInterval = setInterval(() => {
    if (!bot.entity) { clearInterval(equipoInterval); return; }
    equiparAutomatico(bot);
  }, 10_000);
  intervalos.push(equipoInterval);

  // Auto-comer: si el hambre baja de 14/20, come lo mas nutritivo que tenga.
  // No gasta manzanas doradas ni comida mala, y no se pone a comer en medio
  // de una pelea (salvo hambre critica).
  const comidaInterval = setInterval(async () => {
    if (!bot.entity) { clearInterval(comidaInterval); return; }
    if (bot.food === undefined || bot.food >= 14) return;
    if (bot.food > 6 && enemigoCerca(6)) return;
    await comerAlgo(bot, null);
  }, 5_000);
  intervalos.push(comidaInterval);

  // Manzana dorada de emergencia: vida <= 8 y sin totem que lo salve, se cura
  // como lo haria un jugador real (si hay enemigo encima, solo con vida <= 5).
  const gappleYa = async () => {
    if (!bot.entity) { clearInterval(gappleInterval); return; }
    if (bot.health === undefined || bot.health > 8) return;
    if (enemigoCerca(4) && bot.health > 5) return;
    const dorada = bot.inventory.items().find(i => i.name === 'golden_apple' || i.name === 'enchanted_golden_apple');
    if (dorada) await comerAlgo(bot, dorada);
  };
  const gappleInterval = setInterval(gappleYa, 2_500);
  intervalos.push(gappleInterval);

  // Comida de emergencia: con poca vida come lo mejor que tenga (la regeneracion natural exige hambre alta).
  // Sin enemigo encima come ya; con enemigo pegado solo si esta realmente mal (<= 6).
  let umbralComer = null;
  const emergenciaYa = async () => {
    if (!bot.entity) { clearInterval(emergenciaInterval); return; }
    if (!umbralComer || Date.now() > umbralComer.t) umbralComer = { v: 12 + Math.floor(Math.random() * 5), t: Date.now() + 30_000 };
    if (comiendo || bot.health === undefined || bot.food === undefined || bot.food >= 20) return;
    const util = bot.health < umbralComer.v && (bot.food < 18 || bot.health <= 8);
    if (!util) return;
    const pegado = enemigoCerca(3);
    if (pegado && bot.health > 6) return;
    await comerAlgo(bot, null);
  };
  const emergenciaInterval = setInterval(emergenciaYa, 1_000);
  let hpAnt = null;
  bot.on('health', () => { const v = bot.health; if (hpAnt !== null && v < hpAnt) { gappleYa(); emergenciaYa(); } hpAnt = v; });
  intervalos.push(emergenciaInterval);

  // Recoger items importantes sueltos (loot de un jugador caido, drops de mobs, lo que se le cayo) cuando no hay peligro.
  const IMPORTANTE = /(diamond|netherite|iron_ingot|raw_iron|gold_ingot|emerald|ender_pearl|golden_apple|totem_of_undying|obsidian|^tnt$|gunpowder|^arrow$|^bow$|crossbow|^shield$|^mace$|trident|wind_charge|end_crystal|elytra|experience_bottle|cooked_|^bread$|_sword$|_pickaxe$|_axe$|_helmet$|_chestplate$|_leggings$|_boots$|^bucket$|water_bucket|cobweb|lava_bucket|flint_and_steel)/;
  const intentosItem = new Map();
  let ultRecoger = 0;
  const recogerInterval = setInterval(() => {
    if (!bot.entity) { clearInterval(recogerInterval); return; }
    if (objetivoActual || (bot.pvp && bot.pvp.target) || manoOcupada || comiendo || enemigoCerca(10) || bot.health <= 6) return;
    if (Date.now() - ultRecoger < 2500) return;
    const yo = bot.entity.position;
    const it = Object.values(bot.entities).filter((e) => {
      if (e.name !== 'item' || e.position.distanceTo(yo) > (bot.pvp && bot.pvp.target ? 16 : 28) || (intentosItem.get(e.id) || 0) >= 2) return false;
      if (bot._loot && Date.now() < bot._loot.hasta && e.position.distanceTo(bot._loot.pos) < 10) return true;
      try { const d = e.getDroppedItem && e.getDroppedItem(); return !!(d && IMPORTANTE.test(d.name)); } catch (x) { return false; }
    }).sort((p, q) => p.position.distanceTo(yo) - q.position.distanceTo(yo))[0];
    if (!it) return;
    ultRecoger = Date.now();
    intentosItem.set(it.id, (intentosItem.get(it.id) || 0) + 1);
    if (intentosItem.size > 200) intentosItem.clear();
    try { bot.pathfinder.setGoal(new goals.GoalNear(it.position.x, it.position.y, it.position.z, 0.6)); } catch (e) { /* ignorar */ }
    diag.log('info', 'botin', 'va por ' + ((it.getDroppedItem && it.getDroppedItem() || {}).name || 'item'));
  }, 700);
  intervalos.push(recogerInterval);

  // Mejora de equipo craftenando: si tiene materiales para una pieza de mejor
  // tier que la que posee y hay una mesa de trabajo a la vista, la fabrica.
  // Solo con la zona tranquila (sin enemigos cerca) y vida razonable.
  const mejoraInterval = setInterval(() => {
    if (!bot.entity) { clearInterval(mejoraInterval); return; }
    if (enemigoCerca(14) || (bot.health !== undefined && bot.health <= 10)) return;
    mejorarEquipoCrafteando(bot).catch(() => {});
  }, 30_000);
  intervalos.push(mejoraInterval);

  // Totem de emergencia: si la vida baja de 8 y tiene un totem en el
  // inventario pero no en la mano secundaria, lo equipa de inmediato.
  const totemInterval = setInterval(async () => {
    if (!bot.entity) { clearInterval(totemInterval); return; }
    if (bot.health === undefined || bot.health > 8) return;
    const offhandActual = bot.inventory.slots[45];
    if (offhandActual && offhandActual.name === 'totem_of_undying') return;
    const totem = bot.inventory.items().find(i => i.name === 'totem_of_undying');
    if (!totem) return;
    try { await bot.equip(totem, 'off-hand'); } catch (e) { /* ignorar */ }
  }, 2_000);
  intervalos.push(totemInterval);
}

// ---- Diagnostico: estadisticas acumuladas de todos los intentos ----
const net = require('net');
const stats = {
  intentos: 0,
  exitos: 0,
  fallos: {},          // { 'ETIMEDOUT': 3, 'kicked_vacio': 5, ... }
  tcpOk: 0,            // veces que el socket TCP crudo SI conecto
  tcpFallo: 0,          // veces que el socket TCP crudo NO conecto
  ultimoIntento: null,
  ultimoExito: null,
};

// Prueba un socket TCP crudo, sin protocolo de Minecraft encima. Si esto falla,
// el problema es de red pura (firewall/routing), no de mineflayer ni del protocolo.
// Si esto SIEMPRE funciona pero mineflayer a veces falla, el problema esta en la
// capa de protocolo/aplicacion, no en la red.
function probarSocketCrudo(host, port) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    const inicio = Date.now();
    let resuelto = false;
    socket.setTimeout(10_000);
    socket.once('connect', () => {
      if (resuelto) return;
      resuelto = true;
      const ms = Date.now() - inicio;
      stats.tcpOk++;
      console.log(`[diag] socket TCP crudo OK en ${ms}ms`);
      socket.destroy();
      resolve(true);
    });
    socket.once('timeout', () => {
      if (resuelto) return;
      resuelto = true;
      stats.tcpFallo++;
      console.log('[diag] socket TCP crudo: TIMEOUT (10s)');
      socket.destroy();
      resolve(false);
    });
    socket.once('error', (e) => {
      if (resuelto) return;
      resuelto = true;
      stats.tcpFallo++;
      console.log(`[diag] socket TCP crudo: ERROR ${e.code || e.message}`);
      resolve(false);
    });
    socket.connect(port, host);
  });
}

function registrarFallo(tipo) {
  stats.fallos[tipo] = (stats.fallos[tipo] || 0) + 1;
}

// Backoff exponencial: Aternos throttlea/rechaza reconexiones demasiado frecuentes.
// Reintentar cada 15s sin parar dispara ese throttle en cadena. Vamos aumentando
// el tiempo de espera con cada fallo consecutivo, y lo reseteamos al conectar bien.
let intentosFallidos = 0;
let hayThrottle = false;
let ultimoEnd = Date.now();
// Texto legible de un motivo de kick (NBT de 1.21.x o JSON antiguo): junta translate/text/extra/with.
let kickDuplicado = false;
function textoKick(reason) {
  let o = reason;
  try { if (o && o.type === 'compound') o = require('prismarine-nbt').simplify(o); else if (typeof o === 'string') o = JSON.parse(o); } catch (e) { /* queda tal cual */ }
  const partes = [];
  const rec = (x, d = 0) => {
    if (x == null || d > 6) return;
    if (typeof x === 'string' || typeof x === 'number') { if (String(x).trim()) partes.push(String(x)); return; }
    if (Array.isArray(x)) return x.forEach((y) => rec(y, d + 1));
    if (typeof x === 'object') { rec(x.translate, d + 1); rec(x.text, d + 1); rec(x.with, d + 1); rec(x.extra, d + 1); }
  };
  rec(o);
  return partes.join(' ').slice(0, 300) || '(vacio)';
}
// Guarda universal: nunca interactuar con uno mismo (el servidor lo castiga con kick "Cannot interact with self!").
// Se llama al crear el bot y otra vez cuando carga mineflayer-pvp (que trae su propio attack).
function protegerAutoAtaque(bot) {
  const propio = (e) => !e || e === bot.entity || (bot.entity && e.id === bot.entity.id);
  if (!bot._atqGuardado && typeof bot.attack === 'function') { // los plugins de mineflayer se cargan despues de createBot: antes del spawn attack no existe
    bot._atqGuardado = true;
    const _atacar = bot.attack.bind(bot);
    bot.attack = (e, ...r) => {
      if (propio(e)) { diag.log('warn', 'combate', 'intento de auto-ataque bloqueado'); return; }
      if (bot._tormento && e && e.username === bot._tormento.n) return;
      // Reach: solo golpea si entre el ojo y el rival hay aire (ningun bloque tapa el golpe)
      try { if (bot._lineaLibre && e && e.position && !bot._lineaLibre(e.position.offset(0, (e.height || 1.8) * 0.5, 0))) return; } catch (x) { /* ignorar */ }
      return _atacar(e, ...r);
    };
  }
  if (bot.pvp && !bot.pvp._guardado) {
    bot.pvp._guardado = true;
    const _pa = bot.pvp.attack.bind(bot.pvp);
    bot.pvp.attack = (e, ...r) => { if (propio(e) || (bot._tormento && e && e.username === bot._tormento.n)) return; return _pa(e, ...r); };
  }
}

let salaDeEspera = false, salaVeces = 0;
function proximoDelay() {
  if (salaDeEspera) return Math.min(5 + 5 * (salaVeces - 1), 15) * 60_000 + Math.floor(Math.random() * 30_000);
  const base = 2_000;
  const tope = hayThrottle ? 30_000 : 12_000; // persistente: nunca espera mas de 12s (30s si Aternos throttlea)
  if (kickDuplicado) return 60_000 + Math.floor(Math.random() * 30_000); // otra instancia usa el mismo usuario: no pelear
  const delay = Math.min(base * Math.pow(1.6, intentosFallidos), tope);
  const jitter = Math.floor(Math.random() * 1500); // evita que todos los reintentos caigan en el mismo instante
  return delay + jitter;
}

let botConectadoOEnCurso = false;

async function crearBot() {
  if (botConectadoOEnCurso) {
    console.log('[bot] ya hay un intento en curso o bot conectado, se omite este disparo duplicado');
    return;
  }
  botConectadoOEnCurso = true;
  const ultimoContexto = new Map(); // nombre -> ultimo ctx real del datapack, disponible en toda la funcion

  stats.intentos++;
  stats.ultimoIntento = new Date().toISOString();

  // Diagnostico previo: probamos TCP crudo antes de meter mineflayer en la ecuacion.
  const tcpOk = await probarSocketCrudo(HOST, PORT);
  console.log(`[diag] resumen hasta ahora: intentos=${stats.intentos} exitos=${stats.exitos} tcpOk=${stats.tcpOk} tcpFallo=${stats.tcpFallo} fallos=${JSON.stringify(stats.fallos)}`);

  console.log(`[bot] intentando conectar a ${HOST}:${PORT} (version ${VERSION === false ? 'auto' : VERSION}) como ${BOT_USERNAME}... (TCP crudo: ${tcpOk ? 'OK' : 'FALLO'})`);
  let bot;
  try {
  bot = mineflayer.createBot({
    host: HOST,
    port: PORT,
    username: BOT_USERNAME,
    version: VERSION,
    auth: 'offline', // server cracked / offline-mode
    viewDistance: process.env.IA_VIEW ? (Number(process.env.IA_VIEW) || process.env.IA_VIEW) : (process.env.RENDER ? 2 : 'normal'),
    plugins: Object.fromEntries((process.env.IA_PLUGINS_OFF !== undefined ? process.env.IA_PLUGINS_OFF : process.env.RENDER ? 'title,boss_bar,book,particle,scoreboard,tablist,team,creative,command_block' : '').split(',').filter(Boolean).map((k) => [k, false])),
    hideErrors: false,
    // El default de la libreria es 30 s sin keep-alive => "timed out" y desconexion. Si
    // Aternos se sobrecarga y se atrasa, el bot se salia solo. Se sube a 180 s.
    checkTimeoutInterval: 180_000,
    // NOTA: checkTimeoutInterval se probo en 30s y luego en 600s -- ninguno
    // arreglo el kicked_vacio. Un mantenedor de mineflayer sugirio quitarlo
    // por completo para este mismo sintoma (kick sin razon util, tarda en
    // aparecer): https://github.com/PrismarineJS/mineflayer/issues/1762
  });
  protegerAutoAtaque(bot);
  bot._t0 = Date.now(); bot._inf0 = diario.contadores();
  bot.setMaxListeners(120);
  } catch (e) {
    console.error('[bot] createBot lanzo excepcion, se reintenta:', e.message);
    registrarFallo('createBot_excepcion');
    botConectadoOEnCurso = false;
    intentosFallidos++;
    setTimeout(crearBot, proximoDelay());
    return;
  }

  // Failsafe: si createBot no emite login/error/end en 150s, forzamos el reintento.
  // 150s porque Aternos puede tardar 90-120s en completar el spawn (no es un colgado real).
  const failsafe = setTimeout(() => {
    console.log('[bot] sin respuesta tras 150s, forzando reconexion...');
    registrarFallo('failsafe_150s');
    try { bot.end('timeout manual'); } catch (e) { /* ignorar */ }
  }, 150_000);
  bot.once('login', () => clearTimeout(failsafe));
  bot.once('spawn', () => clearTimeout(failsafe));
  bot.once('error', () => clearTimeout(failsafe));
  bot.once('end', () => clearTimeout(failsafe));

  // Vigilante de conexion zombi: sin checkTimeoutInterval (quitado a proposito), un
  // socket muerto (ej. Aternos apaga el server sin cerrar la conexion) dejaba al bot
  // "conectado" para siempre, mudo y sin recibir chat ni llamar a la IA. El servidor
  // manda keep-alive cada ~15 s; si pasan 75 s sin NINGUN paquete, se reconecta.
  bot.once('login', () => {
    let ultimoPaquete = Date.now();
    bot._client.on('packet', () => { ultimoPaquete = Date.now(); });
    const vigilante = setInterval(() => {
      if (Date.now() - ultimoPaquete < 120_000) return;
      console.log('[bot] 120 s sin paquetes del servidor (conexion zombi), reconectando');
      registrarFallo('conexion_zombi');
      try { bot.end(); } catch (e) { /* ignorar */ }
    }, 15_000);
    bot.once('end', () => clearInterval(vigilante));
  });

  bot.on('login', () => {
    console.log(`[bot] conectado a ${HOST}:${PORT} como ${BOT_USERNAME}`);
    stats.exitos++;
    stats.ultimoExito = new Date().toISOString();
  });
  // El backoff solo se resetea tras 60 s estables: si entra y lo echan enseguida, no martillea cada 2 s.
  bot.once('spawn', () => {
    const t = setTimeout(() => { intentosFallidos = 0; hayThrottle = false; }, 60_000);
    bot.once('end', () => clearTimeout(t));
  });

  bot.on('spawn', () => {
    kickDuplicado = false; diag.estado.conexion.estado = 'conectado'; diag.estado.conexion.ultimoSpawn = Date.now(); diag.log('info', 'conexion', 'aparecio en el mundo');
    if (!bot._diagVida) {
      bot._diagVida = true;
      let hpPrev = bot.health, ultLog = 0;
      bot.on('health', () => {
        diag.estado.vida.ultima = bot.health;
        if (bot.health < hpPrev) {
          const cerca = Object.values(bot.entities).filter((e) => e !== bot.entity && bot.entity && e.position.distanceTo(bot.entity.position) < 7 && (e.type === 'player' || e.type === 'hostile'))
            .sort((p, q) => p.position.distanceTo(bot.entity.position) - q.position.distanceTo(bot.entity.position))[0];
          diag.estado.vida.ultimoDano = Date.now();
          diag.estado.vida.atacante = cerca ? (cerca.username || cerca.name) + (cerca.heldItem ? ' con ' + cerca.heldItem.name : '') : 'ninguno visible';
          if (bot.health <= 8 && Date.now() - ultLog > 2000) { ultLog = Date.now(); diag.log('warn', 'vida', 'vida ' + bot.health.toFixed(1) + ' | atacante: ' + diag.estado.vida.atacante); }
        }
        hpPrev = bot.health;
      });
      bot.on('death', () => diag.log('error', 'vida', 'murio | atacante: ' + diag.estado.vida.atacante));
    }
    console.log('[bot] Recordatorio: para que las trampas (/function) funcionen, ' +
      `dale OP al usuario tecnico "${BOT_USERNAME}" desde la consola de Aternos: /op ${BOT_USERNAME}`);
    if (!bot.pathfinder) bot.loadPlugin(pathfinder);
    if (!bot.pvp) bot.loadPlugin(pvpPlugin);
    require('./tecnica').crearTecnica(bot);
    require('./golpe').crearGolpe(bot);
    protegerAutoAtaque(bot);
    if (!bot.autoCrystal) bot.loadPlugin(autoCrystal);
    const movimientos = new Movements(bot);
    movimientos.allowSprinting = true;
    movimientos.allowParkour = process.env.IA_PARKOUR === '1';
    movimientos.allow1by1towers = false;
    bot.pathfinder.thinkTimeout = Number(process.env.IA_PATH_THINK) || (process.env.RENDER ? 3000 : 2500);
    bot.pathfinder.tickTimeout = Number(process.env.IA_PATH_TICK) || (process.env.RENDER ? 10 : 20);
    for (const n of ['stone_pressure_plate', 'oak_pressure_plate', 'light_weighted_pressure_plate', 'heavy_weighted_pressure_plate', 'tripwire']) {
      const def = bot.registry.blocksByName[n];
      if (def) movimientos.blocksToAvoid.add(def.id); // no pisar sus propias minas
    }
    movimientos.canDig = false; // no rompe bloques al perseguir, evita destrozar el mundo
    bot._movBase = movimientos;
    bot.pathfinder.setMovements(movimientos);
    equiparAutomatico(bot);
    if (!bot._huidaActiva) {
      bot._huidaActiva = true;
      iniciarHuida(bot);
      if (process.env.AM_INV_LOG === '1') setInterval(() => { try { const m = {}; for (const it of bot.inventory.items()) m[it.name] = (m[it.name] || 0) + it.count; console.log('[inv] ' + JSON.stringify(m)); } catch (e) { /* ignorar */ } }, 20000).unref();
    }
    bot.on('death', () => {
      console.log('[bot] murio, respawneando en el mismo server (sin reconectar)');
      const p = Object.values(bot.entities).filter(e => e.type === 'player' && e.username !== BOT_USERNAME && !ignorado(bot, e) && bot.entity && e.position.distanceTo(bot.entity.position) < 8)[0];
      if (p) { memoria.mato(p.username); memoria.resultado(p.username, false); }
      const ar = p && p.heldItem && p.heldItem.name;
      const ultimo = diag.estado.vida.atacante;
      if (!p && bot.entity) diario.zona(bot.entity.position, String(ultimoMsgMuerte.txt || ultimo || 'entorno').slice(0, 30));
      diario.muerte(p ? { por: 'jugador', quien: p.username, arma: ar || null } : { por: 'entorno', causa: String(ultimo || 'desconocida').slice(0, 24) });
      if (diario.muertesRecientes(30) >= 2) { bot._modoEquipo = Date.now() + 6 * 60_000; diag.log('info', 'estrategia', 'murio 2 veces en 30 min: se reequipa antes de volver a pelear'); diario.equipo(); }
      if (diario.muertesRecientes(30) >= 3) alertar('AM murio 3 veces en 30 min', 'muertes', 30);
    });
    if (!bot._memoriaHooks) {
      bot._memoriaHooks = true;
      bot.on('playerJoined', (p) => { if (p && p.username !== BOT_USERNAME) memoria.entra(p.username); });
      bot.on('entityDead', (e) => { if (e && e.type === 'player' && e.username && bot.entity && e.position.distanceTo(bot.entity.position) < 16) { memoria.murio(e.username); memoria.resultado(e.username, true); diario.kill(); statsAM.sumar('sadismo', 3); bot._loot = { pos: e.position.clone(), hasta: Date.now() + 45_000 }; } });
      const armasI = setInterval(() => {
        if (!bot.entity) return;
        for (const e of Object.values(bot.entities)) {
          if (e.type !== 'player' || e.username === BOT_USERNAME || e.position.distanceTo(bot.entity.position) > 20) continue;
          const it = e.heldItem && e.heldItem.name;
          if (it && /sword|axe|bow|trident|mace|crystal|shield|pickaxe/.test(it)) memoria.arma(e.username, it);
          const off = e.equipment && e.equipment[1] && e.equipment[1].name;
          const tags = [];
          if ((off === 'shield') || it === 'shield') tags.push('escudo');
          if (it === 'bow' || it === 'crossbow') tags.push('arco');
          if (e.metadata && e.metadata[0] !== undefined) {
            const f = Number(e.metadata[0]) || 0;
            if (f & 0x08) tags.push('sprint');
            if (f & 0x02) tags.push('agachado');
            if (f & 0x80) tags.push('elytra');
          }
          memoria.observa(e.username, tags, { x: e.position.x, z: e.position.z });
          memoria.pos(e.username, e.position);
        }
      }, 5_000);
      bot.once('end', () => { clearInterval(armasI); memoria.guardar(); });
    }

    // Habla espontanea: cada ~90s, si hay un jugador cerca, comenta sin que
    // haya pasado nada en particular. Se crea UNA sola vez por conexion (no
    // en cada respawn, que tambien dispara 'spawn' y duplicaria el interval).
    // Voluntad propia: sin que nadie hable ni dispare el datapack, cada ~2 min decide solo que hacer (incluye [CMD]).
    if (!bot._voluntadActiva) {
      bot._voluntadActiva = true;
      const BASE = Number(process.env.IA_VOLUNTAD_MS) || 120_000, PLAN_MS = Number(process.env.IA_PLAN_MS) || 30_000;
      let ultCmd = 0, cdCmd = 8_000, pensando = false;
      const ciclo = async () => {
        if (!bot.entity || pensando || process.env.IA_VOLUNTAD === '0') return;
        const ocupadoYa = (bot.pvp && bot.pvp.target) || bot.health <= 8 || (bot._trampero && bot._trampero.pendientes() > 0);
        if (ocupadoYa) return;
        const online = Object.values(bot.players).filter(p => p.username !== BOT_USERNAME && !ignorado(bot, p.username));
        if (!online.length) return;
        const p = online[Math.floor(Math.random() * online.length)];
        const real = ultimoContexto.get(p.username) || {};
        const ent = p.entity;
        const hist = registrarInteraccion(p.username);
        if (autonomo() && bot._plan) {
          pensando = true;
          try {
            const d = bot._plan.decidir(p.username, ent);
            if (d) {
              const frase = d.k === 'esperar' ? '' : await fraseLocal({ nombre: p.username, vida: real.vida ?? 'desconocida', interacciones: hist.interacciones, ultimasRespuestas: hist.ultimasRespuestas, eventosRecientes: formatearEventos(p.username), estadoPropio: obtenerEstadoPropio(bot), voluntad: true, enVista: !!ent });
              diag.log('info', 'plan', `${d.k} @${d.ctx}`);
              await manejarRespuesta(bot, { nombre: p.username }, ((frase || '') + ' ' + d.tag).trim());
            }
          } catch (e) { console.error('[plan] error:', e.message); }
          pensando = false;
          return;
        }
        pensando = true;
        try {
          const f = ultimaFallaJugador.get(p.username); if (f) ultimaFallaJugador.delete(p.username);
          let respuesta = await preguntarIA(OPENROUTER_KEY, {
            nombre: p.username, vida: real.vida ?? 'desconocida',
            x: real.x ?? (ent && ent.position.x), y: real.y ?? (ent && ent.position.y), z: real.z ?? (ent && ent.position.z),
            inventario: real.inventario, cerca_lava: real.cerca_lava ?? 0, cerca_borde: real.cerca_borde ?? 0,
            dimension: real.dimension, hora_dia: real.hora_dia, diamantes: real.diamantes ?? 'desconocidos',
            interacciones: hist.interacciones, ultimasRespuestas: hist.ultimasRespuestas,
            eventosRecientes: formatearEventos(p.username), estadoPropio: obtenerEstadoPropio(bot),
            ultimaFalla: f, ...extrasCtx(bot, p.username, f),
            voluntad: true, enVista: !!ent,
          });
          registrarRespuesta(p.username, respuesta);
          // limite de ritmo para comandos propios: el chat vanilla expulsa por spam
          if (/\[CMD:/.test(respuesta) && Date.now() - ultCmd < cdCmd) respuesta = respuesta.replace(/\[CMD:(?:[^\[\]]|\[[^\]]*\])+\]/, '');
          else if (/\[CMD:/.test(respuesta)) { ultCmd = Date.now(); cdCmd = require('./pesos').peso(9_000, { astucia: -0.5, agresion: -0.3 }); }
          await manejarRespuesta(bot, { nombre: p.username }, respuesta);
        } catch (e) { console.error('[voluntad] error:', e.message); }
        pensando = false;
      };
      const programar = () => {
        const t = setTimeout(async () => { await ciclo(); if (bot._voluntadActiva) programar(); }, (autonomo() ? PLAN_MS : BASE) * (0.6 + Math.random() * 0.8));
        bot.once('end', () => { clearTimeout(t); bot._voluntadActiva = false; });
      };
      programar();
    }

    if (!bot._habladorEspontaneoActivo) {
      bot._habladorEspontaneoActivo = true;
      const HABLA_ESPONTANEA_MS = 90_000;
      const PROB_HABLAR_BASE = 0.75; // 50% de veces se queda callado ese ciclo, para no sentirse mecanico
      const habladorInterval = setInterval(async () => {
        if (!bot.entity) return;
        if (Math.random() > Math.min(0.95, PROB_HABLAR_BASE * Math.pow(require('./pesos').rasgo('crueldad'), 0.4))) return; // se salta este turno, silencio deliberado
        const candidato = Object.values(bot.entities).find(e =>
          e.type === 'player' && e.username !== BOT_USERNAME && !ignorado(bot, e) &&
          e.position.distanceTo(bot.entity.position) < 30
        );
        if (!candidato) return;
        const real = ultimoContexto.get(candidato.username) || {};
        const hist = registrarInteraccion(candidato.username);
        try {
          const respuesta = await preguntarIA(OPENROUTER_KEY, {
            nombre: candidato.username,
            vida: real.vida ?? 'desconocida',
            x: real.x ?? candidato.position.x, y: real.y ?? candidato.position.y, z: real.z ?? candidato.position.z,
            inventario: real.inventario,
            cerca_lava: 0, cerca_borde: 0, diamantes: real.diamantes ?? 'desconocidos',
            interacciones: hist.interacciones,
            ultimasRespuestas: hist.ultimasRespuestas,
            eventosRecientes: formatearEventos(candidato.username),
            estadoPropio: obtenerEstadoPropio(bot),
            ...(() => { const f = ultimaFallaJugador.get(candidato.username); if (f) ultimaFallaJugador.delete(candidato.username); return { ultimaFalla: f, ...extrasCtx(bot, candidato.username, f) }; })(),
            espontaneo: true,
          });
          registrarRespuesta(candidato.username, respuesta);
          await manejarRespuesta(bot, { nombre: candidato.username }, respuesta);
        } catch (e) {
          console.error('[bot] error en habla espontanea:', e.message);
        }
      }, HABLA_ESPONTANEA_MS);
      bot.once('end', () => clearInterval(habladorInterval));
    }
  });

  // Responde cuando un jugador real escribe en el chat (no reportes del datapack)

  bot.on('chat', async (username, mensaje) => {
    if (username !== BOT_USERNAME && ignorado(bot, username)) return;
    if (username !== BOT_USERNAME) memoria.dijo(username, mensaje);
    console.log(`[diag] evento chat recibido: username="${username}" mensaje="${mensaje}"`);
    try {
      if (username === BOT_USERNAME) return; // ignora sus propios mensajes
      if (mensaje.includes('[IA_DATA]')) return; // por si acaso, nunca deberia pasar por aqui

      const real = ultimoContexto.get(username) || {};
      const hist = registrarInteraccion(username);
      if (bot._charlaIA) {
        const propia = await bot._charlaIA.responder(username, mensaje).catch((e) => { console.log('[charla] error:', e.message); return null; });
        if (propia) {
          console.log('[charla] SLM propio -> ' + propia); registrarChatReal(username, mensaje, propia, 'slm'); registrarRespuesta(username, propia);
          const plan = require('./suelta').planificar(propia, username);
          if (plan) { bot._emboscadaHasta = Date.now() + plan.hasta; setTimeout(() => { if (bot.entity) manejarRespuesta(bot, { nombre: username }, '[PERSEGUIR:' + username + ']').catch(() => {}); }, plan.demora); }
          await manejarRespuesta(bot, { nombre: username, largo: true }, propia); return;
        }
      }
      const respuesta = await preguntarIA(OPENROUTER_KEY, {
        nombre: username,
        vida: real.vida ?? 'desconocida',
        cerca_lava: real.cerca_lava ?? 0,
        cerca_borde: real.cerca_borde ?? 0,
        diamantes: real.diamantes ?? 'desconocidos',
        inventario: real.inventario,
        dimension: real.dimension,
        hora_dia: real.hora_dia,
        mobs_cerca: real.mobs_cerca ?? [],
        x: real.x ?? bot.players[username]?.entity?.position?.x,
        y: real.y ?? bot.players[username]?.entity?.position?.y,
        z: real.z ?? bot.players[username]?.entity?.position?.z,
        mensajeDirecto: mensaje,
        interacciones: hist.interacciones,
        ultimasRespuestas: hist.ultimasRespuestas,
        bloqueEnfrente: obtenerBloqueEnfrente(bot),
        eventosRecientes: formatearEventos(username),
        estadoPropio: obtenerEstadoPropio(bot),
        ...(() => { const f = ultimaFallaJugador.get(username); if (f) ultimaFallaJugador.delete(username); return { ultimaFalla: f, ...extrasCtx(bot, username, f) }; })(),
      });
      registrarChatReal(username, mensaje, respuesta, 'llm');
      registrarRespuesta(username, respuesta);
      await manejarRespuesta(bot, { nombre: username }, respuesta);
    } catch (e) {
      console.error('[bot] error respondiendo chat:', e.message, e.stack);
      avisarFalloIA(bot, e);
    }
  });

  bot.on('message', async (jsonMsg) => {
    const linea = jsonMsg.toString();
    const marcador = '[IA_DATA]';
    const idx = linea.indexOf(marcador);
    if (idx === -1) return;

    const snbtRaw = linea.slice(idx + marcador.length).trim();
    let ctx;
    try {
      ctx = parseFlatSnbt(snbtRaw);
    } catch (e) {
      console.error('[bot] error parseando SNBT:', e.message, snbtRaw);
      return;
    }
    if (!ctx.nombre) return;
    if (ctx.nombre === BOT_USERNAME) return; // ignora reportes sobre el propio bot
    const contextoAnterior = ultimoContexto.get(ctx.nombre);
    detectarYRegistrarEventos(ctx.nombre, contextoAnterior, ctx);
    ultimoContexto.set(ctx.nombre, ctx);

    // El datapack ya filtra cuando reportar (peligro o cada ~15s); aqui solo
    // aplicamos el cooldown para no llamar a la API mas seguido de lo debido.

    const ahora = Date.now();
    const ultima = lastCall.get(ctx.nombre) || 0;
    if (ahora - ultima < COOLDOWN_MS) return;
    lastCall.set(ctx.nombre, ahora);

    try {
      const hist = registrarInteraccion(ctx.nombre);
      const falla = ultimaFallaJugador.get(ctx.nombre);
      if (falla) ultimaFallaJugador.delete(ctx.nombre);
      const respuesta = await preguntarIA(OPENROUTER_KEY, { ...ctx, interacciones: hist.interacciones, ultimasRespuestas: hist.ultimasRespuestas, eventosRecientes: formatearEventos(ctx.nombre), bloqueEnfrente: obtenerBloqueEnfrente(bot), estadoPropio: obtenerEstadoPropio(bot), ultimaFalla: falla, ...extrasCtx(bot, ctx.nombre, falla) });
      registrarRespuesta(ctx.nombre, respuesta);
      await manejarRespuesta(bot, ctx, respuesta);
    } catch (e) {
      console.error('[bot] error llamando a OpenRouter:', e.message);
    }
  });

  bot.on('kicked', (reason) => {
    const legible = textoKick(reason);
    console.log('[bot] kicked:', legible);
    diag.estado.conexion.ultimoKick = legible; diag.log('error', 'conexion', 'kick: ' + legible);
    const texto = legible.toLowerCase();
    kickDuplicado = /duplicate_login|another location|already (logged|connected)|ya (esta|has)/.test(texto);
    if (kickDuplicado) {
      console.log('[bot] OTRA INSTANCIA usa el mismo usuario (duplicate login): apaga Render o tu PC; espero 60 s+ para no pelear');
      registrarFallo('kicked_duplicado');
    } else if (texto === '(vacio)') {
      registrarFallo('kicked_vacio');
    } else if (texto.includes('throttl') || texto.includes('wait before') || texto.includes('too fast') || texto.includes('too many')) {
      console.log('[bot] kick por throttling detectado, se aplicara backoff mas largo');
      hayThrottle = true;
      registrarFallo('kicked_throttle');
    } else {
      registrarFallo('kicked_otro');
    }
  });
  bot.on('error', (err) => {
    console.log('[bot] error de conexion:', err.code || err.message, err);
    diag.estado.conexion.ultimoMotivo = err.code || err.message; diag.log('error', 'conexion', 'error: ' + (err.code || err.message));
    registrarFallo(err.code || 'error_desconocido');
  });
  bot.on('end', (razon) => {
  try {
    const c = diario.contadores(), b = bot._inf0 || { muertes: 0, kills: 0, huidas: 0 };
    const min = Math.round((Date.now() - (bot._t0 || Date.now())) / 60000);
    if (min >= 2) alertar(`Informe AM: ${min} min, muertes ${c.muertes - b.muertes}, kills ${c.kills - b.kills}, retiradas ${c.huidas - b.huidas}` + (c.ultimaCausa ? `, ultima muerte: ${c.ultimaCausa}` : '') + `, motivo: ${String(razon).slice(0, 40)}`, 'informe', 1);
  } catch (e) { /* ignorar */ }

    console.log('[bot] fin de conexion, razon:', razon || '(sin razon)');
    const cx = diag.estado.conexion; cx.estado = 'desconectado'; cx.caidas++; cx.ultimaCaida = Date.now(); if (cx.caidas % 5 === 0) alertar(`El bot lleva ${cx.caidas} caidas (motivo: ${razon || '?'})`, 'caidas', 30); if (razon) cx.ultimoMotivo = String(razon);
    diag.log('error', 'conexion', 'fin de conexion: ' + (razon || '(sin razon)') + ' | vida=' + diag.estado.vida.ultima);
    botConectadoOEnCurso = false;
    ultimoEnd = Date.now();
    intentosFallidos++;
    if (!salaDeEspera && Date.now() - (bot._t0 || Date.now()) > 600_000) salaVeces = 0;
    const delay = proximoDelay();
    salaDeEspera = false;
    console.log(`[bot] desconectado, reintentando en ${Math.round(delay / 1000)}s (intento fallido #${intentosFallidos})...`);
    console.log(`[diag] estadisticas totales: ${JSON.stringify(stats)}`);
    setTimeout(crearBot, delay);
  });

  return bot;
}

// Orden de tier material, de peor a mejor. Se usa para que el bot no se
// quede con lo primero que encuentre en el inventario (ej. espada de madera)
// si tiene algo mejor (ej. espada de diamante) -- un jugador real de survival
// siempre usa su mejor equipo disponible, no el primero del inventario.
// Verificado contra minecraft-data real: los prefijos son "wooden_"/"golden_"
// (no "wood_"/"gold_"), y el oro queda entre leather y chainmail en poder
// de armadura real, pero como arma/herramienta el oro es el peor material
// util -- se deja en una posicion razonable para ambos casos sin over-fit.
const ORDEN_TIER = ['leather', 'wooden', 'golden', 'chainmail', 'stone', 'iron', 'diamond', 'netherite'];
function tierDe(nombreItem) {
  for (let i = 0; i < ORDEN_TIER.length; i++) {
    if (nombreItem.startsWith(ORDEN_TIER[i] + '_')) return i;
  }
  return -1;
}

// ---- Supervivencia: comer, craftear con mesa, herramienta correcta ----
const NO_COMER = /^(golden_apple|enchanted_golden_apple|suspicious_stew|pufferfish|poisonous_potato|rotten_flesh|spider_eye|chorus_fruit|chicken)$/;
let comiendo = false;
async function comerAlgo(bot, item) {
  if (comiendo) return;
  comiendo = true;
  try {
    let comida = item;
    if (!comida) {
      const foods = bot.registry.foodsByName || {};
      comida = bot.inventory.items()
        .filter(i => foods[i.name] && !NO_COMER.test(i.name) && !(bot._items && bot._items.comidaMala(i.name)))
        .sort((a, b) => foods[b.name].foodPoints - foods[a.name].foodPoints)[0];
    }
    if (!comida) return;
    await bot.equip(comida, 'hand');
    await bot.consume();
  } catch (e) { /* interrumpido, no es critico */ }
  finally {
    comiendo = false;
    equiparAutomatico(bot); // vuelve a empunar la mejor espada
  }
}

let rutaNN = null;
function irCerca(bot, pos, ms = 12000) {
  return new Promise(resolve => {
    let hecho = false;
    let rx = null;
    const atrapado = bot._sala || (bot._atrapadoHasta || 0) > Date.now();
    if (process.env.IA_RUTA_NN !== '0' && !atrapado) {
      try {
        if (!rutaNN) { rutaNN = require('./ruta_nn').crear(); const g = setInterval(() => { rutaNN.guardar(); diag.estado.rutaNN = rutaNN.resumen(); }, 120000); if (g.unref) g.unref(); }
        rx = rutaNN.rasgos(bot, pos, require('./camino').trazado(bot, pos, 2));
        if (!rutaNN.debeIntentar(rx)) { diag.estado.rutaNN = rutaNN.resumen(); return resolve(false); }
      } catch (e) { rx = null; }
    }
    const fin = (v, motivo) => {
      if (hecho) return;
      hecho = true; clearTimeout(t);
      if (rx) { try { rutaNN.resultado(rx, pos, v, motivo); } catch (e) { /* ignorar */ } }
      try { bot.pathfinder.setGoal(null); } catch (e) { /* ignorar */ }
      resolve(v);
    };
    const t = setTimeout(() => fin(false, 'Tiempo'), ms);
    const ir = () => bot.pathfinder.goto(new goals.GoalNear(pos.x, pos.y, pos.z, 2)).then(() => fin(true), (e) => fin(false, e && e.name));
    if (process.env.IA_CAMINO_DIRECTO === '0') return ir();
    require('./camino').directo(bot, pos, 2).then((r) => { if (hecho) return; if (r) fin(true); else ir(); }, ir);
  });
}

// Craftea un item. Las recetas 3x3 (espadas, picos, armaduras) NECESITAN una
// mesa de trabajo: la busca en 24 bloques y camina hasta ella si hace falta.
async function craftearConMesa(bot, nombre) {
  const mcData = require('minecraft-data')(bot.version);
  const item = mcData.itemsByName[nombre];
  if (!item) return { ok: false, motivo: 'ese item no existe' };
  const mesa = bot.findBlock({ matching: mcData.blocksByName.crafting_table.id, maxDistance: 24 });
  const receta = bot.recipesFor(item.id, null, 1, mesa || null)[0];
  if (!receta) return { ok: false, motivo: mesa ? 'faltan materiales' : 'faltan materiales o no hay mesa de trabajo a 24 bloques' };
  if (receta.requiresTable && mesa.position.distanceTo(bot.entity.position) > 3.5) {
    if (!(await irCerca(bot, mesa.position))) return { ok: false, motivo: 'no pudo llegar a la mesa de trabajo' };
  }
  await bot.craft(receta, 1, receta.requiresTable ? mesa : null);
  return { ok: true };
}

const PIEZAS_CRAFT = [
  { p: 'pickaxe', slot: null, tiers: ['wooden', 'stone', 'iron', 'diamond'] },
  { p: 'axe', slot: null, tiers: ['wooden', 'stone', 'iron', 'diamond'] },
  { p: 'sword', slot: null, tiers: ['wooden', 'stone', 'iron', 'diamond'] },
  { p: 'shovel', slot: null, tiers: ['wooden', 'stone', 'iron', 'diamond'] },
  { p: 'helmet', slot: 5, tiers: ['iron', 'diamond'] },
  { p: 'chestplate', slot: 6, tiers: ['iron', 'diamond'] },
  { p: 'leggings', slot: 7, tiers: ['iron', 'diamond'] },
  { p: 'boots', slot: 8, tiers: ['iron', 'diamond'] },
];
let crafteandoMejora = false;
async function mejorarEquipoCrafteando(bot) {
  if (crafteandoMejora) return;
  crafteandoMejora = true;
  try {
    for (const { p, slot, tiers } of PIEZAS_CRAFT) {
      let poseido = -1;
      for (const i of bot.inventory.items()) if (i.name.endsWith('_' + p)) poseido = Math.max(poseido, tierDe(i.name));
      const puesto = slot !== null ? bot.inventory.slots[slot] : null;
      if (puesto && puesto.name.endsWith('_' + p)) poseido = Math.max(poseido, tierDe(puesto.name));
      for (const t of [...tiers].reverse()) {
        const nombre = `${t}_${p}`;
        if (tierDe(nombre) <= poseido) break;
        const r = await craftearConMesa(bot, nombre);
        if (r.ok) {
          console.log(`[bot] mejoro su equipo crafteando ${nombre}`);
          equiparAutomatico(bot);
          return; // una mejora por ciclo
        }
      }
    }
  } finally { crafteandoMejora = false; }
}

// Antes de minar, empuna la herramienta que mas rapido rompe ese bloque
// (no pica piedra con el puño ni con la espada).
async function equiparMejorHerramienta(bot, bloque) {
  let mejor = null;
  let mejorT = bloque.digTime(null, false, false, false);
  for (const it of bot.inventory.items()) {
    const t = bloque.digTime(it.type, false, false, false);
    if (t < mejorT) { mejorT = t; mejor = it; }
  }
  if (mejor && !(bot.heldItem && bot.heldItem.type === mejor.type)) await bot.equip(mejor, 'hand');
}

// Arma cuerpo a cuerpo: espada por defecto; hacha contra jugadores con escudo
// (un golpe de hacha lo inutiliza 5 s, segun la wiki de Minecraft). Si no tiene
// ninguna, usa pico/pala/hacha en vez del puño. Nunca cambia a media mineria/comida.
let preferirHacha = false, armaSel = null;
function decidirHacha(bot, escudo) {
  const it = bot.inventory.items();
  if (!it.some((i) => /_sword$/.test(i.name)) || !it.some((i) => /_axe$/.test(i.name))) return escudo;
  const ctx = escudo ? 'escudo' : 'libre';
  if (!armaSel || armaSel.ctx !== ctx || Date.now() - armaSel.t > 90_000) {
    const B = bot._bandits;
    const e = B && B.elegir ? B.elegir('arma', ctx, [{ k: 'espada' }, { k: 'hacha' }]) : { k: escudo ? 'hacha' : 'espada' };
    armaSel = { ctx, k: e.k, t: Date.now() };
  }
  bot._armaFin = (res) => {
    const B = bot._bandits;
    if (armaSel && B && B.premiar) { try { B.premiar('arma', armaSel.ctx, armaSel.k, res === 'gane' ? 1 : res === 'perdi' ? -1 : 0); } catch (e) { /* ignorar */ } }
    armaSel = null;
  };
  return armaSel.k === 'hacha';
}
let manoOcupada = false;
function equiparArma(bot) {
  if (manoOcupada || comiendo) return;
  const items = bot.inventory.items();
  const mejor = (re) => items.filter(i => re.test(i.name)).sort((a, b) => tierDe(b.name) - tierDe(a.name))[0];
  const espada = mejor(/_sword$/), hacha = mejor(/_axe$/);
  const elegida = (preferirHacha ? (hacha || espada) : (espada || hacha)) || items.find(i => i.name === 'mace') || mejor(/_(pickaxe|shovel)$/);
  if (!elegida || (bot.heldItem && bot.heldItem.name === elegida.name)) return;
  bot.equip(elegida, 'hand').catch(() => {});
}

// Recolecta N bloques de un tipo (solo materiales naturales, para no desmontar
// construcciones): va hasta el bloque y lo rompe con la herramienta correcta.
const RECOLECTABLE = /(_log$|_ore$|^stone$|^cobblestone$|^dirt$|^sand$|^gravel$|^netherrack$|_leaves$|^clay$)/;
async function recolectarBloque(bot, nombre, cantidad = 1, radio = 24) {
  const def = require('minecraft-data')(bot.version).blocksByName[nombre];
  if (!def) return { ok: false, motivo: 'ese bloque no existe' };
  if (!RECOLECTABLE.test(nombre)) return { ok: false, motivo: 'solo recolectas materiales naturales (troncos, piedra, menas, tierra...)' };
  let n = 0;
  manoOcupada = true;
  try {
    for (let k = 0; k < Math.min(cantidad, 16); k++) {
      const yo = bot.entity.position;
      const lista = bot.findBlocks({ matching: def.id, maxDistance: Math.min(radio, 128), count: 24 });
      const b = lista.sort((p, q) => (p.distanceTo(yo) + 2 * Math.max(0, p.y - yo.y - 1)) - (q.distanceTo(yo) + 2 * Math.max(0, q.y - yo.y - 1)))[0];
      if (!b) return { ok: n > 0, motivo: 'no hay mas ' + nombre + ' a ' + radio + ' bloques' };
      if (!(await irCerca(bot, b, 12000 + b.distanceTo(yo) * 400))) return { ok: n > 0, motivo: 'no pudo llegar hasta el bloque' };
      const bloque = bot.blockAt(b);
      if (!bloque || !bot.canDigBlock(bloque)) return { ok: n > 0, motivo: 'no alcanzo el bloque' };
      try { await equiparMejorHerramienta(bot, bloque); } catch (e) { /* sigue con lo que tenga */ }
      await bot.dig(bloque);
      n++;
    }
    return { ok: true };
  } finally { manoOcupada = false; }
}

// Smash con mace (wiki): al caer >= 1.5 bloques el golpe hace 12 de dano base
// +4 por cada uno de los 3 primeros bloques, +2 los 5 siguientes, +1 despues, y
// anula el dano de caida si conecta. Sin elytra, el impulso viene de un wind charge
// lanzado a los pies. Si falla, el bot se come la caida: por eso exige vida >= 14.
const dormir = (ms) => new Promise(r => setTimeout(r, ms));
let ultimoSmash = 0, cdSmash = 8000; // el enfriamiento cambia en cada uso (5-30 s) para que no sea predecible
async function smashAttack(bot) {
  if (Date.now() - ultimoSmash < cdSmash) return { ok: false, motivo: 'smash en enfriamiento' };
  if (Math.random() < 0.2) { ultimoSmash = Date.now(); cdSmash = 3000 + Math.random() * 12000; return { ok: false, motivo: 'finta: no usa la mace esta vez' }; } // impredecible
  const inv = bot.inventory.items();
  const maza = inv.find(i => i.name === 'mace');
  const carga = inv.find(i => i.name === 'wind_charge');
  if (!maza) return { ok: false, motivo: 'no tenias mace' };
  if (!carga) return { ok: false, motivo: 'no tenias wind_charge para impulsarte' };
  if (bot.health < 14) return { ok: false, motivo: 'poca vida para arriesgar la caida' };
  const objetivo = Object.values(bot.entities).find(e =>
    e.type === 'player' && e.username !== BOT_USERNAME &&
    !ignorado(bot, e) &&
    e.position.distanceTo(bot.entity.position) < 8
  );
  if (!objetivo) return { ok: false, motivo: 'no habia jugador a menos de 8 bloques' };
  ultimoSmash = Date.now(); cdSmash = 5000 + Math.random() * 25000;
  manoOcupada = true;
  try {
    await bot.equip(carga, 'hand');
    await bot.look(bot.entity.yaw, -Math.PI / 2, true); // -pi/2 = mirar al suelo
    bot.activateItem();
    let impulsado = false;
    for (let t = 0; t < 8 && !impulsado; t++) { await dormir(100); impulsado = bot.entity.velocity.y > 0.6; }
    if (!impulsado) return { ok: false, motivo: 'el wind charge no lo impulso' };
    await bot.equip(maza, 'hand');
    let pico = bot.entity.position.y;
    for (let t = 0; t < 40; t++) { // maximo 4 s en el aire
      await dormir(100);
      if (!bot.entities[objetivo.id]) break;
      pico = Math.max(pico, bot.entity.position.y);
      const p = bot.entity.position, o = objetivo.position;
      bot.lookAt(o.offset(0, objetivo.height ? objetivo.height / 2 : 0.9, 0), true).catch(() => {});
      bot.setControlState('forward', Math.hypot(o.x - p.x, o.z - p.z) > 1.5);
      // El dano de la mace crece con la altura de caida: espera a >= 3 bloques (cuanto mas, mejor) pero dentro de alcance.
      const caida = pico - p.y, alcance = p.distanceTo(o.offset(0, 0.9, 0));
      if (bot.entity.velocity.y < -0.1 && alcance < 3.1 && (caida >= 3 || (caida >= 1.6 && (alcance < 2.2 || t > 25)))) {
        bot.attack(objetivo);
        await dormir(120);
        if (bot.entities[objetivo.id] && bot.entity.velocity.y < -0.1) bot.attack(objetivo); // segundo intento si el primero fallo
        // golpea y corre: se aleja unos instantes para no comerse el contraataque
        bot.setControlState('back', true); await dormir(500); bot.setControlState('back', false);
        return { ok: true };
      }
      // predice a donde ira: apunta un poco por delante de su velocidad
      { const vv = bot._vel ? bot._vel(objetivo) : null; if (vv) { const tt = Math.min(8, p.distanceTo(o) / 0.9); bot.lookAt(o.offset(vv.x * tt, 0.9, vv.z * tt), true).catch(() => {}); } }
      if (bot.entity.onGround && t > 5) break;
    }
    return { ok: false, motivo: 'cayo sin alcanzar al jugador' };
  } finally { bot.setControlState('forward', false); manoOcupada = false; }
}

function vidaUtil(it) {
  try { return it && it.maxDurability ? 1 - (it.durabilityUsed || 0) / it.maxDurability : 1; } catch (e) { return 1; }
}

function equiparAutomatico(bot) {
  if (bot._volando || (bot.entity && bot.entity.elytraFlying)) return;
  equiparArma(bot);
  try {
    const piezas = [
      { match: /helmet$/, dest: 'head' },
      { match: /chestplate$/, dest: 'torso' },
      { match: /leggings$/, dest: 'legs' },
      { match: /boots$/, dest: 'feet' },
    ];
    for (const p of piezas) {
      // De todo lo que calce en este slot, se queda con el de mejor tier,
      // no con el primero que encuentre -- asi mejora su equipo solo,
      // sin esperar a que la IA lo pida explicitamente.
      const candidatos = bot.inventory.items().filter(i => p.match.test(i.name));
      if (candidatos.length === 0) continue;
      candidatos.sort((a, b) => (tierDe(b.name) - tierDe(a.name)) || (vidaUtil(b) - vidaUtil(a)));
      const mejor = candidatos[0];
      const yaEquipado = p.dest === 'hand'
        ? bot.heldItem
        : bot.inventory.slots[{ head: 5, torso: 6, legs: 7, feet: 8 }[p.dest]];
      if (yaEquipado && yaEquipado === mejor) continue;
      if (yaEquipado) {
        const rotoEq = vidaUtil(yaEquipado) < 0.12, rotoMejor = vidaUtil(mejor) < 0.12;
        if (tierDe(yaEquipado.name) > tierDe(mejor.name) && !(rotoEq && !rotoMejor && vidaUtil(mejor) > 0.3)) continue;
        if (tierDe(yaEquipado.name) === tierDe(mejor.name) && !(vidaUtil(yaEquipado) < 0.15 && vidaUtil(mejor) > vidaUtil(yaEquipado) + 0.3)) continue;
      }
      bot.equip(mejor, p.dest).catch(() => {});
    }
  } catch (e) { console.error('[bot] error equipando:', e.message); }
}

function registrarChatReal(usuario, mensaje, resp, src) {
  try {
    const r = String(resp || '').replace(/\[[A-Z_]+[^\]]*\]/g, '').replace(/\s+/g, ' ').trim();
    if (!r) return;
    const fila = JSON.stringify({ t: Date.now(), n: usuario, u: String(mensaje).slice(0, 200), r: r.slice(0, 300), s: src });
    console.log('[chatlog] ' + fila);
    const f = require('path').join(__dirname, 'chat_real_am.jsonl');
    const fs = require('fs');
    if (fs.existsSync(f) && fs.statSync(f).size > 9e5) fs.writeFileSync(f, fs.readFileSync(f, 'utf8').split('\n').slice(-2500).join('\n'));
    fs.appendFileSync(f, fila + '\n');
  } catch (e) { /* ignorar */ }
}

async function manejarRespuesta(bot, ctx, respuestaCruda) {
  let texto = respuestaCruda;

  const mTrampa = texto.match(/\[TRAMPA:(borde|lava|jaula|oscuridad|desarme)\]/);
  if (mTrampa) texto = texto.replace(mTrampa[0], '').trim();

  const mIr = texto.match(/\[IR:(-?\d+),(-?\d+),(-?\d+)\]/);
  if (mIr) texto = texto.replace(mIr[0], '').trim();

  const mPerseguir = texto.match(/\[PERSEGUIR:(\w+)\]/);
  if (mPerseguir) texto = texto.replace(mPerseguir[0], '').trim();

  const mAtacar = texto.match(/\[ATACAR\]/);
  if (mAtacar) texto = texto.replace(mAtacar[0], '').trim();

  const mHigh = texto.match(/\[HIGHGROUND\]/);
  if (mHigh) texto = texto.replace(mHigh[0], '').trim();

  const mEquipar = texto.match(/\[EQUIPAR\]/);
  if (mEquipar) texto = texto.replace(mEquipar[0], '').trim();

  const mOffhand = texto.match(/\[OFFHAND:([a-z_:]+)\]/);
  if (mOffhand) texto = texto.replace(mOffhand[0], '').trim();

  const mUsar = texto.match(/\[USAR:(ender_pearl|wind_charge|golden_apple|enchanted_golden_apple|trident|bow|crossbow)\]/);
  if (mUsar) texto = texto.replace(mUsar[0], '').trim();

  const mArma = texto.match(/\[ARMA:([a-z_:]+)\]/);
  if (mArma) texto = texto.replace(mArma[0], '').trim();

  const mCrystal = texto.match(/\[CRYSTALPVP\]/);
  if (mCrystal) texto = texto.replace(mCrystal[0], '').trim();

  const mCraft = texto.match(/\[CRAFTEAR:([a-z_:]+)\]/);
  if (mCraft) texto = texto.replace(mCraft[0], '').trim();

  const mSmash = texto.match(/\[SMASH\]/);
  if (mSmash) texto = texto.replace(mSmash[0], '').trim();

  const mTrampero = texto.match(/\[TRAMPERO:(mina_tnt|foso_lava|aplastador|canon|railgun|cable_tnt|lluvia_yunques|foso_estalagmitas)\]/);
  if (mTrampero) texto = texto.replace(mTrampero[0], '').trim();

  const mPlano = texto.match(/\[PLANO:((?:[^\[\]]|\[[^\]]*\])+)\]/);
  if (mPlano) texto = texto.replace(mPlano[0], '').trim();

  const mGuardado = texto.match(/\[PLANO_GUARDADO:([a-z0-9_]+)\]/);
  if (mGuardado) texto = texto.replace(mGuardado[0], '').trim();

  const mRecol = texto.match(/\[RECOLECTAR:([a-z_]+)(?::(\d+))?\]/);
  if (mRecol) texto = texto.replace(mRecol[0], '').trim();

  const mConstruir = texto.match(/\[CONSTRUIR:([a-z_:]+):(-?\d+),(-?\d+),(-?\d+)\]/);
  if (mConstruir) texto = texto.replace(mConstruir[0], '').trim();

  const mMinar = texto.match(/\[MINAR:(-?\d+),(-?\d+),(-?\d+)\]/);
  if (mMinar) texto = texto.replace(mMinar[0], '').trim();

  const mDatapack = texto.match(/\[DATAPACK:([a-z_]+):([^\]]+)\]/);
  if (mDatapack) texto = texto.replace(mDatapack[0], '').trim();

  const mCmd = texto.match(/\[CMD:((?:[^\[\]]|\[[^\]]*\])+)\]/);
  if (mCmd) texto = texto.replace(mCmd[0], '').trim();

  texto = texto.replace(/\[[A-Z_]+:[^\]]*$/, '').replace(/\[[A-Z_]+:[^\]]*\]/g, '').trim();
  const tope = ctx && ctx.largo ? 235 : 170;
  if (texto.length > tope) { const m = texto.match(/^[\s\S]*?[.!?…]+(?=\s|$)/); if (m && m[0].length >= 12) texto = m[0].trim(); }
  if (texto.length > tope) texto = texto.slice(0, tope).replace(/\s+\S*$/, '') + '…';
  if (texto.length > 240) {
    const corte = texto.slice(0, 240);
    const i = Math.max(corte.lastIndexOf('. '), corte.lastIndexOf('! '), corte.lastIndexOf('? '));
    texto = i > 80 ? corte.slice(0, i + 1) : corte.replace(/\s+\S*$/, '') + '…';
  }
  if (texto) bot.chat(texto);

  const COOLDOWN_TRAMPA_MS = 20_000;
  const ahoraTrampa = Date.now();
  const ultimaTrampa = trampaLastUse.get(ctx.nombre) || 0;
  const puedeActivarTrampa = (ahoraTrampa - ultimaTrampa) >= COOLDOWN_TRAMPA_MS;

  if (mTrampa && puedeActivarTrampa) {
    trampaLastUse.set(ctx.nombre, ahoraTrampa);
    if (mTrampa[1] === 'borde') bot.chat('/function ia:trampa_borde');
    if (mTrampa[1] === 'lava') bot.chat('/function ia:trampa_lava');
    if (mTrampa[1] === 'jaula') bot.chat('/function ia:trampa_jaula');
    if (mTrampa[1] === 'oscuridad') bot.chat('/function ia:trampa_oscuridad');
    if (mTrampa[1] === 'desarme') bot.chat('/function ia:trampa_desarme');
  } else if (mTrampa) {
    console.log(`[bot] trampa omitida por cooldown para ${ctx.nombre}`);
  }

  if (mPerseguir) {
    const objetivoNombre = mPerseguir[1];
    const entidad = Object.values(bot.entities).find(e => e.type === 'player' && e.username === objetivoNombre);
    if (entidad && bot.pathfinder) {
      try { bot.pathfinder.setGoal(new goals.GoalFollow(entidad, 2), true); } catch (e) { /* ignorar */ }
    }
  }

  if (mIr) {
    const [, x, y, z] = mIr.map(Number);
    try {
      bot.pathfinder.setGoal(new goals.GoalNear(x, y, z, 1));
    } catch (e) { console.error('[bot] error moviendose:', e.message); }
  }

  if (mAtacar) {
    const objetivo = Object.values(bot.entities).find(e =>
      e.type === 'player' && e.username !== BOT_USERNAME &&
      !ignorado(bot, e) &&
      bot.entity && e.position.distanceTo(bot.entity.position) < 4
    );
    if (objetivo && bot.entities[objetivo.id]) {
      try { bot.attack(objetivo); } catch (e) { console.error('[bot] error atacando:', e.message); }
    }
  }

  if (mHigh && bot.entity && bot.pathfinder) {
    const pos = bot.entity.position;
    try {
      bot.pathfinder.setGoal(new goals.GoalNear(pos.x, pos.y + 8, pos.z, 2));
    } catch (e) { /* ignorar */ }
  }

  if (mEquipar) equiparAutomatico(bot);

  if (mOffhand) {
    try {
      const item = bot.inventory.items().find(i => i.name === mOffhand[1]);
      if (item) bot.equip(item, 'off-hand').catch(() => {});
    } catch (e) { console.error('[bot] error equipando offhand:', e.message); }
  }

  if (mUsar) {
    try {
      const item = bot.inventory.items().find(i => i.name === mUsar[1]);
      if (item) {
        await bot.equip(item, 'hand');
        const esArma_distancia = mUsar[1] === 'bow' || mUsar[1] === 'crossbow';
        if (esArma_distancia) {
          const objetivo = Object.values(bot.entities).find(e =>
            e.type === 'player' && e.username !== BOT_USERNAME &&
            bot.entity && e.position.distanceTo(bot.entity.position) < 25
          );
          if (objetivo) {
            // Apunta con adelanto usando la velocidad real del objetivo: una
            // flecha de arco tarda ~0.5-1s en llegar segun la distancia, asi
            // que estima donde estara, no solo donde esta ahora.
            const dist = objetivo.position.distanceTo(bot.entity.position);
            const tiempoVuelo = dist / 20; // aproximacion simple de velocidad de flecha
            const posEstimada = objetivo.velocity
              ? objetivo.position.plus(objetivo.velocity.scaled(tiempoVuelo * 20))
              : objetivo.position;
            bot.lookAt(posEstimada.offset(0, objetivo.height ? objetivo.height / 2 : 0.9, 0), true);
          }
          bot.activateItem();
          setTimeout(() => bot.deactivateItem(), mUsar[1] === 'bow' ? 1000 : 1300); // tiempo real de carga
        } else {
          bot.activateItem(); // manzanas/tridente/ender pearl se usan de un golpe
        }
      }
    } catch (e) { console.error('[bot] error usando item:', e.message); }
  }

  if (mArma) {
    try {
      const item = bot.inventory.items().find(i => i.name === mArma[1]);
      if (item) bot.equip(item, 'hand').catch(() => {});
    } catch (e) { console.error('[bot] error cambiando de arma:', e.message); }
  }

  if (mCrystal && bot.autoCrystal) {
    try {
      const objetivo = Object.values(bot.entities).find(e =>
        e.type === 'player' && e.username !== BOT_USERNAME &&
        bot.entity && e.position.distanceTo(bot.entity.position) < 10
      );
      if (objetivo && bot.inventory.items().some(i => i.name === 'end_crystal')) {
        bot.autoCrystal.enable(); // sincrona, no devuelve promesa
        setTimeout(() => { try { bot.autoCrystal.disable(); } catch (e) { /* ignorar */ } }, 10_000);
      }
    } catch (e) { console.error('[bot] error con crystal pvp:', e.message); }
  }

  if (mConstruir) {
    try {
      const [, materialNombre, x, y, z] = mConstruir;
      const material = bot.inventory.items().find(i => i.name === materialNombre);
      if (material) {
        await bot.equip(material, 'hand');
        const pos = new (require('vec3').Vec3)(Number(x), Number(y) - 1, Number(z));
        const refBlock = bot.blockAt(pos);
        if (refBlock) await bot.placeBlock(refBlock, new (require('vec3').Vec3)(0, 1, 0));
      } else {
        console.log(`[bot] no tiene ${materialNombre} para construir`);
        ultimaFallaJugador.set(ctx.nombre, `CONSTRUIR:${materialNombre} fallo, no tenias ese material`);
      }
    } catch (e) {
      console.error('[bot] error construyendo:', e.message);
      ultimaFallaJugador.set(ctx.nombre, `CONSTRUIR fallo: ${e.message}`);
    }
  }

  if (mMinar) {
    try {
      const [, x, y, z] = mMinar;
      const pos = new (require('vec3').Vec3)(Number(x), Number(y), Number(z));
      const bloque = bot.blockAt(pos);
      if (bloque && bloque.name !== 'air' && bot.canDigBlock(bloque)) {
        manoOcupada = true;
        try {
          try { await equiparMejorHerramienta(bot, bloque); } catch (e) { /* sigue con lo que tenga */ }
          await bot.dig(bloque);
        } finally { manoOcupada = false; }
      } else {
        console.log(`[bot] no puede minar ese bloque (inexistente, aire, o irrompible)`);
        ultimaFallaJugador.set(ctx.nombre, 'MINAR fallo, esa posicion no tenia un bloque minable');
      }
    } catch (e) {
      console.error('[bot] error minando:', e.message);
      ultimaFallaJugador.set(ctx.nombre, `MINAR fallo: ${e.message}`);
    }
  }

  if (mDatapack) {
    try {
      const [, id, descripcion] = mDatapack;
      console.log(`[bot] creando datapack: ${id} - ${descripcion}`);
      bot.chat(`/datapack create ${id} "${descripcion.replace(/"/g, "'")}"`);
    } catch (e) { console.error('[bot] error creando datapack:', e.message); }
  }

  if (mCraft) {
    try {
      const r = await craftearConMesa(bot, mCraft[1]);
      if (r.ok) equiparAutomatico(bot);
      else {
        console.log(`[bot] no pudo craftear ${mCraft[1]}: ${r.motivo}`);
        ultimaFallaJugador.set(ctx.nombre, `CRAFTEAR:${mCraft[1]} fallo, ${r.motivo}`);
      }
    } catch (e) {
      console.error('[bot] error crafteando:', e.message);
      ultimaFallaJugador.set(ctx.nombre, `CRAFTEAR:${mCraft[1]} fallo: ${e.message}`);
    }
  }

  if (mSmash) {
    try {
      const r = await smashAttack(bot);
      if (!r.ok) ultimaFallaJugador.set(ctx.nombre, `SMASH fallo, ${r.motivo}`);
    } catch (e) {
      console.error('[bot] error en smash:', e.message);
      ultimaFallaJugador.set(ctx.nombre, `SMASH fallo: ${e.message}`);
    }
  }

  if ((mTrampero || mPlano || mGuardado) && bot._trampero) {
    try {
      const jugador = bot.players[ctx.nombre] && bot.players[ctx.nombre].entity;
      if (!jugador) {
        ultimaFallaJugador.set(ctx.nombre, 'TRAMPERO/PLANO fallo, no ves al jugador (esta fuera de tu vista)');
      } else {
        const avisar = (txt) => ultimaFallaJugador.set(ctx.nombre, txt);
        memoria.trampa(ctx.nombre);
        let r;
        if (mTrampero) r = bot._trampero.construir(mTrampero[1], jugador);
        else if (mGuardado) r = bot._trampero.usarGuardado(mGuardado[1], jugador, { avisar });
        else {
          let cmds = mPlano[1], nombre = null;
          const m2 = cmds.match(/^([a-z0-9_]{3,24})::([\s\S]+)$/);
          if (m2) { nombre = m2[1]; cmds = m2[2]; }
          r = bot._trampero.construirPlano(cmds, jugador, { nombre, avisar });
        }
        if (!r.ok) ultimaFallaJugador.set(ctx.nombre, `${mTrampero ? 'TRAMPERO:' + mTrampero[1] : (mGuardado ? 'PLANO_GUARDADO' : 'PLANO')} fallo, ${r.motivo}`);
      }
    } catch (e) {
      console.error('[bot] error construyendo trampa:', e.message);
      ultimaFallaJugador.set(ctx.nombre, `trampa fallo: ${e.message}`);
    }
  }

  if (mRecol) {
    try {
      const r = await recolectarBloque(bot, mRecol[1], Number(mRecol[2]) || 1);
      if (!r.ok) ultimaFallaJugador.set(ctx.nombre, `RECOLECTAR:${mRecol[1]} fallo, ${r.motivo}`);
    } catch (e) {
      console.error('[bot] error recolectando:', e.message);
      ultimaFallaJugador.set(ctx.nombre, `RECOLECTAR:${mRecol[1]} fallo: ${e.message}`);
    }
  }

  if (mCmd) {
    const comando = mCmd[1].trim();
    // Se revisa cualquier parte del comando (no solo el inicio): "execute ... run op x"
    // se saltaba la lista vieja. Tambien bloquea lo letal/destructivo: las trampas
    // son para esquivar, no para matar ni borrar el inventario.
    const peligroso = /(^|\s|run\s)(stop|ban|ban-ip|pardon|kick|whitelist|op|deop|save-off|save-on|difficulty|gamerule|worldborder|kill|damage|clear|reload|datapack\s+disable|data\s+remove|forceload|setworldspawn)(\s|$)/i.test(comando)
      || /instant_damage|wither|poison/i.test(comando) || comando.length > 200;
    if (peligroso) {
      console.log(`[bot] comando bloqueado por seguridad: /${comando}`);
    } else {
      console.log(`[bot] ejecutando comando decidido por la IA: /${comando}`);
      bot.chat(`/${comando}`);
    }
  }
}

// ---- Servidor HTTP minimo para que Render mantenga el proceso vivo y para el ping externo ----
const app = express();
app.get('/', (_req, res) => res.send('IA antagonista activa'));
process.on('unhandledRejection', (e) => console.error('[proc] promesa rechazada sin manejar:', e && e.message ? e.message : e));
// Nombre de version visible: 'v.X.YYY.ZZ sividi toile' (chiste de DeX; quitarlo solo si el lo pide).
// package.json conserva semver puro, que npm exige.
const BOT_VERSION = `sividi toile v${require("./package.json").version} pleller updaté`;
app.get('/panel', (req, res) => {
  const tk = process.env.PANEL_TOKEN;
  if (tk && req.query.k !== tk) return res.status(401).send('falta ?k=TOKEN (PANEL_TOKEN)');
  let est = {}; try { est = _botEstado(); } catch (e) { /* ignorar */ }
  const plano = {};
  for (const [k, v] of Object.entries(est)) plano[k] = v;
  plano.ia_ultima_hora = usoLLM() + '/' + MAX_LLM_HORA;
  res.send(diag.html({ version: BOT_VERSION, usuario: BOT_USERNAME, estado: plano, token: tk || '' }));
});
let _botEstado = () => ({});
let _autotestFn = null;
app.get('/accion', (req, res) => {
  const tk = process.env.PANEL_TOKEN;
  if (tk && req.query.k !== tk) return res.status(401).send('falta ?k=TOKEN');
  const b = _botActual, a = req.query.a;
  if (!b) return res.status(503).send('bot no conectado');
  if (a === 'pausar') b._pausaAbasto = true;
  else if (a === 'reanudar') b._pausaAbasto = false;
  else if (a === 'retirada') { b._retirada = Date.now() + 35_000; try { if (b.pvp) b.pvp.stop(); b.pathfinder.setGoal(null); } catch (e) { /* ignorar */ } }
  else if (a === 'autotest' && _autotestFn) _autotestFn();
  else return res.status(400).send('accion desconocida');
  res.redirect('/panel' + (tk ? '?k=' + encodeURIComponent(tk) : ''));
});
let _botActual = null;
app.get('/autotest', async (req, res) => {
  if (process.env.PANEL_TOKEN && req.query.token !== process.env.PANEL_TOKEN) return res.status(403).json({ error: 'token' });
  if (!_autotestFn) return res.status(503).json({ error: 'bot no conectado' });
  res.json({ resultado: (await _autotestFn()) || 'ocupado' });
});
app.get('/estado', (_req, res) => res.json({ version: BOT_VERSION, uptime: Math.round(process.uptime()), llm_ultima_hora: usoLLM(), llm_max_hora: MAX_LLM_HORA, errores: erroresVistos, ia_proveedores: estadoProveedores(), ..._botEstado() }));
app.get('/health', (_req, res) => res.json({ status: 'ok', version: BOT_VERSION, uptime: process.uptime(), diagnostico: stats }));
if (process.env.AM_KEYS) { try { require('./api_am').montar(app, express); console.log('[api] /v1/chat/completions y /chat activos'); } catch (e) { console.log('[api] no monto:', e.message); } }
app.listen(process.env.PORT || 3000, () => console.log(`[http] servidor de salud escuchando (${BOT_VERSION})`));
// Render gratis duerme el servicio tras 15 min sin trafico HTTP (y el bot se desconecta): se auto-visita cada 8 min mientras este despierto.
setInterval(() => { const m = process.memoryUsage(), q = (x) => Math.round(x / 1048576); console.log(`[mem] rss ${q(m.rss)} heap ${q(m.heapUsed)} ext ${q(m.external)} buf ${q(m.arrayBuffers)}`); }, 60_000).unref();
const SOLO_API = process.env.MODO === 'api';
if (process.env.RENDER_EXTERNAL_URL && !SOLO_API) setInterval(() => { fetch(process.env.RENDER_EXTERNAL_URL + '/health').catch(() => {}); }, 8 * 60_000);

// Red de seguridad: si por cualquier bug quedo sin bot ni intento en curso, reintenta.
setInterval(() => {
  if (!SOLO_API && !botConectadoOEnCurso && Date.now() - ultimoEnd > 45_000) {
    console.log('[bot] red de seguridad: sin bot activo, reintentando');
    crearBot().catch((e) => console.error('[bot] crearBot fallo:', e.message));
  }
}, 30_000);

if (!SOLO_API) crearBot();
else console.log('[modo] solo API: sin bot de Minecraft');
