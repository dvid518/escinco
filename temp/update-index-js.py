import re
path = r'C:\Users\david\Downloads\David\prog\escinco\js\pages\index.js'
content = open(path, 'r', encoding='utf-8').read()

# Add import after existing imports
old_imports = '''import { initTemaLocal, getTemaLocal, cambiarTemaLocal } from "../core/tema.js"
import { initPWA } from "../core/pwa.js"
import { contenidoDesdeTemplate } from "../ui/modal.js"
import { crearGraficoPatrimonio, crearGraficoDistribucion } from "../ui/graficos.js"
import { pintarVersionPanel } from "../ui/panelVersion.js"'''

new_imports = '''import { initTemaLocal, getTemaLocal, cambiarTemaLocal } from "../core/tema.js"
import { initPWA } from "../core/pwa.js"
import { contenidoDesdeTemplate } from "../ui/modal.js"
import { crearGraficoPatrimonio, crearGraficoDistribucion } from "../ui/graficos.js"
import { pintarVersionPanel } from "../ui/panelVersion.js"
import { initHeroAnimation } from "../ui/heroAnimation.js"'''

content = content.replace(old_imports, new_imports)

# Add initHeroAnimation call in initLanding
old_init = '''function initLanding() {
    initBotonTema()
    initMarca()
    initNavMaqueta()
    initFaq()
    initGraficosMaqueta().catch(error => {
        console.error("[ERROR] No se pudieron pintar los gráficos de la maqueta:", error)
    })
}'''

new_init = '''function initLanding() {
    initBotonTema()
    initMarca()
    initNavMaqueta()
    initFaq()
    initHeroAnimation()
    initGraficosMaqueta().catch(error => {
        console.error("[ERROR] No se pudieron pintar los gráficos de la maqueta:", error)
    })
}'''

content = content.replace(old_init, new_init)

open(path, 'w', encoding='utf-8').write(content)
print('Done')