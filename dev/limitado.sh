#!/bin/sh
dur=${1:-120}
dev=$(cd "$(dirname "$0")" && pwd)
raiz=$(dirname "$dev")
tmp=${TMPDIR:-/tmp}/am-dev
puerto=${PUERTO:-25570}
cg=/sys/fs/cgroup/cpu/amtest

[ -d "$dev/node_modules" ] || (cd "$dev" && npm install --no-audit --no-fund) || exit 1
rm -rf "$tmp"
mkdir -p "$tmp/run" "$tmp/prof"
for f in "$raiz"/*.js "$raiz"/package.json; do cp "$f" "$tmp/run/"; done
for d in node_modules slm; do ln -s "$raiz/$d" "$tmp/run/$d"; done
[ -n "$ESTADO" ] && cp "$ESTADO"/* "$tmp/run/"

(cd "$dev" && exec env PUERTO="$puerto" MUNDO="$tmp/mundo" node servidor_local.js > "$tmp/servidor.log" 2>&1) &
srv=$!
trap 'kill $bot 2>/dev/null; kill -9 $srv 2>/dev/null' EXIT INT TERM PIPE
i=0
until grep -q "servidor listo" "$tmp/servidor.log" 2>/dev/null; do
  i=$((i + 1))
  [ $i -gt 90 ] && { echo "el servidor no arranco"; exit 1; }
  sleep 1
done

limite=""
if [ -z "$LIBRE" ]; then
  mkdir -p "$cg" && echo 100000 > "$cg/cpu.cfs_period_us" && echo 10000 > "$cg/cpu.cfs_quota_us" || { echo "sin cgroup v1 (usa LIBRE=1)"; exit 1; }
  limite="echo \$\$ > $cg/cgroup.procs;"
fi
flags="--max-old-space-size=200 --single-threaded --single-threaded-gc"
[ -n "$PERFIL" ] && flags="$flags --cpu-prof --cpu-prof-dir=$tmp/prof"
[ -n "$GC" ] && flags="$flags --trace-gc"
(cd "$tmp/run" && exec env RENDER=1 MC_HOST=127.0.0.1 MC_PORT="$puerto" MC_VERSION=1.21.4 OPENROUTER_API_KEY=dummy PORT=3987 PANEL_TOKEN=t sh -c "$limite exec node $flags index.js" > "$tmp/bot.log" 2>&1) &
bot=$!

sleep "$dur"
curl -s -m 20 "http://127.0.0.1:3987/panel?k=t" > "$tmp/panel.html"
python3 "$dev/panel.py" "$tmp/panel.html" 16
kill -TERM $bot 2>/dev/null
sleep 3
echo "logs y panel en $tmp"
