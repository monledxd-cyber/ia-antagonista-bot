import re,html,sys
s=open(sys.argv[1]).read()
s=re.sub(r'<style.*?</style>','',s,flags=re.S)
t=re.sub(r'</tr>|</h2>|<br>|</pre>','\n',s)
t=re.sub(r'<[^>]+>',' ',t)
t=html.unescape(t)
t=re.sub(r'[ \t]+',' ',t)
lines=[l.strip() for l in t.split('\n') if l.strip()]
i=[k for k,l in enumerate(lines) if 'Perfil CPU' in l]
n=int(sys.argv[2]) if len(sys.argv)>2 else 14
print('\n'.join(lines[i[0]:i[0]+n]) if i else 'no perfil')
for k,l in enumerate(lines):
    if l.startswith('pos ') or 'Cache de bloques' in l: print(lines[k]); 
    if 'Cache de bloques' in l: print(lines[k+1])
