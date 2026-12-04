import re
path = r'C:\Users\david\Downloads\David\prog\escinco\index.html'
content = open(path, 'r', encoding='utf-8').read()

# Handle whitespace/newline variations between </p> and <div class="home-acciones">
old2 = '</p>\n                <div class="home-acciones">'
new2 = '</p>\n                <div class="home-titular-alternativos" aria-hidden="true"><span data-hero-mensaje>Descubre cuánto dinero tienes realmente.</span><span data-hero-mensaje>Todas tus inversiones. Una sola visión.</span><span data-hero-mensaje>Tu patrimonio, siempre bajo control.</span><span data-hero-mensaje>Entiende tu patrimonio en segundos.</span></div>\n                <div class="home-acciones">'
content = content.replace(old2, new2)

open(path, 'w', encoding='utf-8').write(content)
print('Done')