1. Llenar corpus: `node slm/generar_lote.js 500` (usa tus keys de .env; 6 s entre llamadas; repetir hasta >=5000) + dejar jugar al bot (corpus_am.json) + opcional texto propio en `slm/datos/*.txt` (una frase por linea).
2. `python slm/preparar.py` (SLM_MIN_R=0.3 para filtrar solo frases efectivas del juego).
3. `pip install torch onnx onnxscript` y `python slm/entrenar.py` (GPU recomendada; Colab sirve; SLM_EPOCAS, SLM_D, SLM_L).
4. Copiar `slm/modelo.onnx` y `slm/vocab.json` junto al bot, `npm i onnxruntime-node`. El bot lo carga solo.
Vars: IA_SLM=0 apaga, IA_SLM_P (prob. base, default 0.3; se ajusta sola segun el resultado de sus frases vs LLM).
Si npm i onnxruntime-node falla en el postinstall: npm i onnxruntime-node --ignore-scripts
Preentrenamiento: poner texto en espanol (libros, .txt) en `slm/preentrenar/`. entrenar.py primero aprende el idioma con eso (SLM_PRE_PASOS, default 4000) y despues ajusta con tus frases. Sin esa carpeta entrena como antes.
BPE (mejor que letra por letra): `py slm\entrenar_bpe.py` en vez de `entrenar.py`. Aprende un tokenizador BPE propio de tu corpus y libros (SLM_MERGES, default 1500), con prefijos como tokens especiales y ctx 128 tokens. Mismas variables que entrenar.py. slm.js carga ambos formatos solo.

Chat por texto (entrada->salida): `npm run chat`. Modelo propio en slm/chat (entrenar_chat.py).
1. `python slm/bajar_texto.py` (texto espanol de GitHub + lexico.json), `python slm/dialogo.py` (genera slm/chat_dataset.jsonl desde slm/dialogo_base.json).
2. `cd slm && SLM_D=256 SLM_L=6 SLM_PRE_PASOS=4000 SLM_EPOCAS=15 python entrenar_chat.py` (GPU/Colab). Escribe slm/chat/modelo.onnx y vocab.json.
Mejorar comprension: agregar plantillas en dialogo_base.json (categorias "u" entradas, "r" respuestas "estilo|texto", huecos {X} {E} {N} que se copian) y reentrenar. AM_DEBUG=1 muestra estilo y rasgos; AM_BIBLIOTECA=1 usa solo recuperacion.

## 3.000.93 conceptos
slm/conceptos/*.txt (337 conceptos: quimica, fisica, biologia, mate, cosmos, computo, juego) + remates.txt. Formato: "@ termino | alias", "- hecho", "+ e|respuesta completa". conceptos.py genera pares de la intencion definicion (slot X, X2 para diferencias, "y X?" con turno previo). SLM_CONCEPTOS=30 filas por concepto. Test held-out: modo conc en chat_test.jsonl. Requiere reentrenar en Colab y reinstalar clf.*.

## 3.000.94 elementos
slm/elementos.py: los 118 elementos desde una tabla (simbolo, numero atomico, masa, familia, estado) generan miles de preguntas distintas (nombre, simbolo, numero, protones, familia) con respuestas en palabras, sin digitos. Es generador de datos, no consulta en runtime: el saber queda en los pesos. SLM_ELEMENTOS=30 filas por elemento.

## 3.000.95 depuracion
index.js: respuestas del SLM hasta 235 chars (antes 170 cortaba la definicion a la primera frase). slm_chat.js: generacion hasta 100 tokens (antes 70 truncaba). Dataset: respuestas definicion <=235 chars, plural solo en vocal. competencias.js: no calcula si la expresion es una parte pequena del mensaje sin pista de calculo, ignora numeros pegados a letras, rechaza resultados >=1e15, usa el mensaje completo (no solo la ultima clausula).

## 3.000.96 velocidad
slm_chat.js: muestreo top-k por insercion con mascara (0.94 ms -> 0.02 ms por paso), copia de cache KV con slice (0.3 -> 0.08 ms), mascara de tokens prohibidos cacheada, aborto temprano de la generacion si aparece una palabra no permitida (antes generaba todo y luego rechazaba, hasta 6 veces). leer(): si el clasificador tiene conf>=0.9 (IA_RAPIDO_CONF) y la intencion no tiene slots (chat/slots.json, lo escribe dialogo.py) se salta la decodificacion del SLM. IA_RAPIDO=0 lo desactiva. Paso ONNX medido en CPU de 2 nucleos: 1.8 ms con cache (kv q8), asi que el sobrecosto JS era ~45% del paso.

## 3.000.97
competencias.js se evalua antes de leer con el SLM (charla.js y api_am.js): "3+2" responde al instante, sin cargar ni decodificar el modelo.

## 3.000.98 reaccion y deltas
index.js: la esquiva de flechas ahora tambien corre en cada entityMoved de una flecha a menos de 8 bloques (antes solo sondeo cada 200 ms; una flecha recorre ~12 bloques en ese tiempo). Gapple y comida de emergencia se disparan al instante cuando baja la vida (evento health), ademas del sondeo. persist.js: el gist solo recibe los archivos que cambiaron (huella md5 por archivo, antes enviaba todos si cambiaba uno; al arrancar registra la huella de lo restaurado). nn.js: datos_nn.json solo se reescribe si hay episodios nuevos (y cada 10 guardados por seguridad); los pesos se guardan con 8 cifras significativas en vez de 17.

## 3.000.99 competencias por el SLM
Las competencias ya no esquivan al SLM. Intenciones nuevas calculo, ecuacion, ph_calc, masa_molar (slot X = la expresion, formula o ecuacion tal como la escribio el usuario). El SLM lee la peticion; competencias.calcular(intencion, texto, X) calcula el valor exacto (con X y, si falla, con el mensaje entero); el valor entra como hecho <F> (resultado, balanceada, ph, masa) y el SLM lo dice con la voz de AM. slm_chat rechaza la salida si no contiene el valor exacto; si tras 6 intentos no hay respuesta valida se usa la plantilla fija (CP.formatear). Mientras el modelo desplegado no conozca esas intenciones (chat.conoce), se mantiene el atajo por plantilla de 3.000.97. slm/comp_gen.py genera los datos (puerto exacto a Python de la calculadora, el balanceo, pH y masa molar); test/comp_ref.json (170 casos) verifica en JS la paridad con Python. Limites de entrenamiento y generacion: lectura hasta 48 tokens (antes 30), hechos hasta 40 (antes 24), lectura generada hasta 56 pasos (antes 40). SLM_COMP=400 filas por intencion. Requiere reentrenar en Colab.

### sividi toile v3.000.100
- Hechos del mundo: intents `mi_equipo`, `peligro_cerca`, `clima` (slm/mundo_ds.py, SLM_MUNDO=500), claves armadura/mobs/clima desde charla.hechos().
- `rendicion` con respuestas "te dejo ir"; suelta.js agenda la emboscada tras esas palabras.
- escenas.js: escena bravata (cita lo que dijiste contra tu situación).
- Requiere una segunda corrida de Colab.

### sividi toile v3.000.101
- Modelo reentrenado (Colab, base 3.000.99: conceptos, elementos, competencias). Sin mundo_ds ni "te dejo ir": falta segunda corrida.
- clf_ref.json regenerado.

### sividi toile v3.000.102
- 84 conceptos nuevos (juego2, quimica2, mate2, general), 11 plantillas de pregunta, 22 remates.

### sividi toile v3.000.103
- Conceptos: 337 -> 576 (cuerpo, biologia2, fisica2, historia, geografia, tecnologia, lengua, minecraft3, general); duplicados eliminados.

### sividi toile v3.000.104
- Conceptos 665: lore de AM (los cinco, Ted, Ellen, Nimdok, la historia) y extra (psicologia, economia, mitos, medicina, geometria).

### sividi toile v3.000.105
- Conceptos 821: animales, comida, salud, espacio, arte, IA y ficcion, emociones, mapas, Minecraft avanzado. slm/dedup.py para fusionar sin duplicados.

### sividi toile v3.000.106
- Conceptos 922: quimica de compuestos, unidades, cientificos, matematicas. Elementos solo desde elementos.py (sin duplicados). Dataset completo verificado (generacion sin errores).

### sividi toile v3.000.107
- Competencias nuevas: despeje (ecuaciones de primer y segundo grado) y conversion (longitud, masa, volumen, tiempo, temperatura), con paridad Python/JS (250 casos).
- referencia.js: "y eso?", "para que sirve", "otra vez" reutilizan el ultimo concepto. suelta.traicion: respuesta a "me mentiste" tras un "te dejo ir".
- 175 conceptos de Minecraft (recetas, estrategia, comercio). Conceptos: 1097.
- SLM_CONCEPTOS baja a 22 por concepto para que definicion no pase del 25% de los datos.
- slm/kaggle_grande.ipynb: mismo entrenamiento para Kaggle (internet y GPU T4 activados); sale en /kaggle/working/salida/parte_*.

### sividi toile v3.000.108
- Modelo reentrenado en Kaggle (T4, 88792 pares, 76 categorias, 1097 conceptos). Medido: 87 de 100 conceptos al azar con la respuesta correcta; 11 mezclan datos; 2 sin respuesta valida.
- Fallos conocidos: alias tipo pregunta del lore (cuentame tu historia, quien es Ted), "que es la entropia", conceptos cortos (botas, reloj).

### sividi toile v3.000.109
- abasto.buscarVar: en Render el radio de busqueda de bloques sube como maximo a 32 y, tras una busqueda de mas de 250 ms, se pausa cuatro veces ese tiempo. Con 0.1 CPU las busquedas de 3-4 s bloqueaban el servidor y el chat daba timeout.

### sividi toile v3.000.110
- abasto.buscarVar guarda la posicion del ultimo bloque hallado por recurso y la reutiliza sin buscar mientras siga valida.
- MODO=api: solo la API y el chat, sin bot de Minecraft ni autoping. Requiere AM_KEYS.
- Las variables de ecuaciones ("x = 2") ya no se capitalizan.

### sividi toile v3.000.111
- Pausa de busquedas compartida: tras un findBlock de mas de 250 ms, bloqueN, buscarVar y el escaneo de mapa se saltan busquedas por tres veces ese tiempo.
- En Render findBlock se limita a 24 bloques.

### sividi toile v3.000.112
- Umbral de atraso del bucle y de pausa de busquedas: de 250 ms a 100 ms.

### sividi toile v3.000.113
- tactica: la retirada solo cuenta los 5 enemigos mas cercanos; shulker con dano bajo.
- En Render, sin jugadores a menos de 64 bloques, se pausan mapa, claves y estructuras.
- En Render: viewDistance 2 y thinkTimeout del pathfinder 800 ms.

### sividi toile v3.000.114
- bloques_rapido.js: findBlocks propio para busquedas por id. Compara estados con un Set en vez de crear un Block por celda. Mismo resultado que mineflayer (test/bloques_rapido.js), unas 28 veces mas rapido. IA_BUSQ_RAPIDA=0 lo desactiva.

### sividi toile v3.000.115
- sitio: el valor de un sitio suma las cosas que hay cerca (cofres, mesas, hornos, camas, yunques, etc.). Esos puntos tambien entran como candidatos a hogar.
- base: ya no toma el spawn como hogar provisional; espera a elegir por valor y reintenta cada 30 s mientras no tenga ninguno.

### sividi toile v3.000.116
- perfil.js: mide el tiempo de CPU de cada setInterval por origen (archivo:linea). /panel muestra el top en "Perfil CPU".
- auditoria.js: clasifica los pasos de abasto en nunca corrieron, fallan siempre, sin cambio verificable, lentos y funcionan. /panel muestra "Auditoria de pasos". Tambien corre como `node auditoria.js habilidades_am.json`.

### sividi toile v3.000.117
- bloques_rapido tambien acelera busquedas con funcion como criterio: evalua la funcion una vez por estado de bloque y la confirma solo en las celdas candidatas. Tolera funciones que usan b.position (mineflayer falla con ellas).
- Render: pathfinder thinkTimeout 3000 ms y tickTimeout 10 ms. Con 800 ms las rutas daban timeout con 40-120 nodos y se recalculaban sin parar.

### sividi toile v3.000.118
- camino.js: irCerca camina en linea recta cuando el destino esta a menos de 14 bloques, al mismo nivel y el trayecto esta libre (suelo solido, aire a pie y cabeza, sin lava ni agua). Si no hay camino directo o se atasca, usa el pathfinder como antes. IA_CAMINO_DIRECTO=0 lo desactiva.
- start: UV_THREADPOOL_SIZE=1, --single-threaded y --single-threaded-gc para que Node no reparta el 0.1 CPU entre hilos.
- Render: se apagan los plugins de mineflayer title, boss_bar, book, particle, scoreboard, tablist, team, creative y command_block. IA_PLUGINS_OFF=lista los cambia.

### sividi toile v3.000.119
- Deteccion de atrapado: 12 rutas seguidas noPath con menos de 250 nodos cuentan como una racha. El panel muestra "Parece atrapado" y abasto espera 45 s entre rachas en vez de repetir madera sin parar.
- /panel: la fila bot incluye modo de juego.
- perfil.js: el porcentaje se mide desde el arranque (antes salia inflado).

### sividi toile v3.000.120
- entorno.js: /panel muestra cada 20 s un mapa de 17x17 bloques alrededor del bot en cuatro capas (y+2 a y-1) y las entidades a menos de 16 bloques.

### sividi toile v3.000.121
- Sala de espera: tras 3 rachas de 12 rutas noPath (zona cerrada, como la sala de Aternos con el servidor apagado) el bot se desconecta y reintenta a los 5, 10 y 15 min, en vez de gastar CPU sin salida. El panel avisa que el servidor parece apagado.

### sividi toile v3.000.122
- Memoria: el diario cuenta las veces en sala de espera y lo incluye en el resumen de AM.
- Animo: al detectar la sala de espera sube soledad y atasco en la psique. Al volver a un mundo real con jugadores, a los 25 s dice una frase corta sobre haber estado encerrado, una sola vez.

### sividi toile v3.000.123
- nn: en Render el guardado de redes pasa de 60 s a 5 min (bloqueaba unos 255 ms cada vez en un disco efimero) y el entrenamiento en reposo corre cada 45 s con 10 pasos, solo si el bucle no va atrasado.

### sividi toile v3.000.124
- ruta_nn.js: red neuronal minima (7 entradas, 8 ocultas, 1 salida, SGD en linea) que aprende si irCerca llega al destino a partir de distancia, desnivel, camino directo libre, fallos recientes cerca y atraso del bucle. Con 40 muestras o mas y probabilidad menor a 0,07 se salta el calculo de ruta, salvo un 10 % de exploracion. Se guarda en ruta_nn_am.json (y en el gist). IA_RUTA_NN=0 la desactiva. /panel muestra muestras, intentos y rutas saltadas.

### sividi toile v3.000.125
- Revision de capacidad perdida por las optimizaciones:
  - mapa, claves y estructuras vuelven a escanear aunque no haya jugadores cerca. Si el bucle va atrasado, se espera como maximo 30, 40 y 60 s en vez de no escanear nunca.
  - findBlock ya no se limita a 24 bloques en Render. buscarVar llega a 48 bloques (64 fuera de Render) y durante una pausa busca a 24 en vez de devolver nada, para no creer que no hay arboles y salir a explorar.
  - nn: entrenamiento en reposo cada 30 s con 20 pasos (cada 2 min como minimo aunque haya atraso), guardado cada 2,5 min y al recibir SIGTERM.
  - ruta_nn: no aprende ni salta rutas si esta atrapado; ignora cancelaciones ajenas (GoalChanged, PathStopped); no salta nada si la tasa de exito reciente es menor a 0,25.
  - camino directo cede el control si hay combate, si recibe dano o si otro modulo fija una meta.

### sividi toile v3.000.128
- pf_bloques.js reemplaza a bloques_cache.js. Con el mundo real del servidor local la cache de 126/127 gastaba mas CPU que no tener nada (retenia hasta 20000 Block y el GC llegaba al 36 %), asi que se quito.
- getBlock del pathfinder ahora lee solo el estado del bloque desde la columna y devuelve un objeto minimo con las mismas propiedades (plantilla compartida por estado; no se retiene nada). Mundo real, CPU completa: 480 -> 93 us por nodo de A* (5x), GC 5 % -> 1 %. Caminos identicos al original: 6468 bloques y 36 rutas completas (estado, nodos, costo y camino) sin una diferencia. Solo se instala si getBlock/getNumEntitiesAt coinciden con el codigo auditado.
- sitio.js lee con la misma lectura: elegir base pasa de 255 a 35 ms de CPU por evaluacion con el mismo resultado (a 0,1 CPU eran 2,5-4 s sin responder).
- Panel: el perfil de CPU incluye el tiempo por tipo de paquete; "Bloques del pathfinder" reemplaza a "Cache de bloques".
- dev/: banco de pruebas (servidor local, corrida a 0,1 CPU con cgroup, benchmarks de A* y de sitio, analizador de cpuprofile).

### sividi toile v3.000.127
- bloques_cache.js: los listeners de la cache (blockUpdate, chunkColumnLoad/Unload, respawn) se registran una sola vez por bot y no por cada Movements; cavar() crea un Movements nuevo en cada llamada y antes cada uno dejaba sus listeners y su cache colgados. Ahora hay maximo 6 caches por bot, se vacian tras 10 s sin uso, se sueltan tras 120 s y todo se libera al terminar la sesion.
- Tests: cada test usa su propia carpeta temporal (test/_tmp.js la borra al salir). Antes estructuras, habitos, memoria y smoke usaban archivos con el pid en /tmp y, al reutilizarse un pid, leian datos viejos y fallaban 1 de cada 8 veces.

### sividi toile v3.000.126
- Medido con un servidor local (flying-squid) y CPU limitada a 0,1: el A* del pathfinder gastaba casi todo en getBlock (crear un Block y buscar block entities por cada consulta) y en getNumEntitiesAt (clave de texto por consulta).
- bloques_cache.js: getBlock del pathfinder con cache por posicion (clave numerica, ventana de 256 bloques, tope 20000 bloques, unos 10 MB; se limpia al empezar cada ruta, con blockUpdate, al cargar o descargar chunks, al reaparecer, a los 5 s, tras 10 s sin uso y al desconectar) e indice numerico de entidades. Las rutas salen identicas a las originales (test/bloques_cache.js, con y sin dig y con entidades) y el A* va unas 2,9 veces mas rapido en el banco de pruebas. IA_BLOQUES_CACHE=0 lo desactiva.
- camino.js: lookAt recibia un objeto plano y fallaba con "point.minus is not a function", asi que el caminar directo nunca giraba hacia el destino y siempre abortaba. Corregido con Vec3; el test usa un lookAt estricto. En el servidor local ahora llega 9 de 9.
- nn: en Render el entrenamiento tras cada pelea (150 pasos, unos 250 ms de CPU) y el guardado se reparten en trozos de 8 ms con pausas, igual que el calentamiento inicial. IA_NN_SUAVE=0/1 lo fuerza.
- Panel: "Cache de bloques (pathfinder)" y "Camino directo" (intentos, llegadas, abortos).
- Resultado en el servidor local con 0,1 CPU: tick de fisica 41 % del tiempo (39 ms de media, maximo 1,1 s) pasa a 1,15 % (0,6 ms, maximo 28 ms), 20 ticks por segundo en vez de 10, y ningun bloqueo del bucle.
