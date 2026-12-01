import json,sys,collections,re
p=json.load(open(sys.argv[1]))
nodes={n['id']:n for n in p['nodes']}
self_t=collections.Counter()
for s,d in zip(p['samples'],p['timeDeltas']):
    self_t[s]+=d
tot=sum(self_t.values())
fn=collections.Counter(); mod=collections.Counter()
for i,t in self_t.items():
    cf=nodes[i]['callFrame']; url=cf['url']; name=cf['functionName'] or '(anon)'
    short=re.sub(r'.*node_modules/','',url) if 'node_modules' in url else url.split('/')[-1]
    fn[f"{name} {short}:{cf['lineNumber']+1}"]+=t
    m=re.search(r'node_modules/(@?[^/]+(?:/[^/]+)?)',url)
    mod[m.group(1) if m else (url.split('/')[-1] or cf['functionName'] or '(native)')]+=t
print('total ms',round(tot/1000))
print('--- por modulo');
for k,v in mod.most_common(14): print(f"{v/tot*100:5.1f}% {k}")
print('--- por funcion');
for k,v in fn.most_common(28): print(f"{v/tot*100:5.1f}% {k}")

import collections as _c
def _inclusivo(ruta, n=22):
    p = json.load(open(ruta))
    nodos = {x['id']: x for x in p['nodes']}
    padre = {}
    for x in p['nodes']:
        for h in x.get('children', []): padre[h] = x['id']
    propio = _c.Counter()
    for s, d in zip(p['samples'], p['timeDeltas']): propio[s] += d
    tot = sum(d for s, d in zip(p['samples'], p['timeDeltas']) if not nodos[s]['callFrame']['functionName'].startswith('(idle)')) or 1
    inc = _c.Counter()
    def nom(i):
        f = nodos[i]['callFrame']
        return f['functionName'] + ' ' + f['url'].split('/')[-1] + ':' + str(f['lineNumber'] + 1)
    for nid, t in propio.items():
        if nodos[nid]['callFrame']['functionName'].startswith('(idle)'): continue
        vistos = set(); x = nid
        while x is not None:
            c = nodos[x]['callFrame']
            if 'node_modules' not in c['url'] and c['url'].endswith('.js') and not c['url'].startswith('node:'):
                k = nom(x)
                if k not in vistos: inc[k] += t; vistos.add(k)
            x = padre.get(x)
    print('--- inclusivo (solo codigo del bot), % del tiempo activo')
    for k, v in inc.most_common(n): print(f"{v/tot*100:5.1f}% {v/1000:8.0f}ms {k}")
if len(sys.argv) > 1: _inclusivo(sys.argv[1])
