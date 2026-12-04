import re
path = r'C:\Users\david\Downloads\David\prog\escinco\index.html'
content = open(path, 'r', encoding='utf-8').read()
old = '<h1 class="home-titular">El dashboard que tu Excel no puede darte.</h1>'
new = '<h1 class="home-titular"><span class="home-titular-texto">El dashboard que tu Excel no puede darte.</span><span class="home-titular-cursor" aria-hidden="true"></span></h1>'
content = content.replace(old, new)
old2 = '</p><div class="home-acciones">'
new2 = '</p><div class="home-titular-alternativos" aria-hidden="true"><span data-hero-mensaje>Descubre cuánto dinero tienes realmente.</span><span data-hero-mensaje>Todas tus inversiones. Una sola visión.</span><span data-hero-mensaje>Tu patrimonio, siempre bajo control.</span><span data-hero-mensaje>Entiende tu patrimonio en segundos.</span></div><div class="home-acciones">'
content = content.replace(old2, new2)
open(path, 'w', encoding='utf-8').write(content)
print('Done')