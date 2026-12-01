Banco de pruebas de rendimiento. No se despliega.

- servidor_local.js: servidor Minecraft 1.21.4 local (flying-squid, mundo plano con 12 arboles). Hace falta `npm install` en esta carpeta.
- limitado.sh [segundos]: copia el repo a un directorio temporal, levanta el servidor y corre el bot con las banderas de Render a 0,1 CPU (cgroup v1, root). LIBRE=1 quita el limite, PERFIL=1 guarda un cpuprofile, GC=1 traza el GC, ESTADO=<carpeta con *_am.json> parte de un estado caliente. Imprime el perfil de temporizadores del panel. Logs y panel en /tmp/am-dev.
- panel.py: saca secciones del panel guardado.
- perfil_cpu.py <archivo.cpuprofile>: tiempo propio por modulo y funcion.
- bench_astar.js: A* en un mundo sintetico. PARCHE=../pf_bloques.js, ENTS=n, EVITAR=1. Imprime un HASH de los caminos.
- bench_vivo.js: A* contra el servidor local (mundo real, arrancarlo antes). COMPLETO=1 META=cerca|suelo|trunk TICK=10 REP=n mide CPU por nodo y GC; COMPARAR=1 compara bloques y rutas del pathfinder original contra PARCHE.
- bench_sitio.js: CPU de sitio.mejor contra el servidor local (RAPIDO=1 instala el findBlocks rapido, VIEJO=<archivo> compara con otra version de sitio.js).
