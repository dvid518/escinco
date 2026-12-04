import re
path = r'C:\Users\david\Downloads\David\prog\escinco\js\ui\heroAnimation.js'
content = open(path, 'r', encoding='utf-8').read()

# Remove the unused mensajesAlternativos line
old = '''const elementoTexto = document.querySelector(".home-titular-texto")
const elementoCursor = document.querySelector(".home-titular-cursor")
const elementoDominio = document.getElementById("home-marca-nombre")
const mensajesAlternativos = document.querySelectorAll("[data-hero-mensaje]")

// Guarda el texto original de la marca'''

new = '''const elementoTexto = document.querySelector(".home-titular-texto")
const elementoCursor = document.querySelector(".home-titular-cursor")
const elementoDominio = document.getElementById("home-marca-nombre")

// Guarda el texto original de la marca'''

content = content.replace(old, new)

open(path, 'w', encoding='utf-8').write(content)
print('Done')