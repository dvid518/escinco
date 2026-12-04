import re
path = r'C:\Users\david\Downloads\David\prog\escinco\sw.js'
content = open(path, 'r', encoding='utf-8').read()

# Add heroAnimation.js to the JS UI section
old_ui = '''    // JS UI
    "/js/ui/modal.js",
    "/js/ui/asistente.js",
    "/js/ui/textoEnriquecido.js",
    "/js/ui/configuracion.js",
    "/js/ui/panelVersion.js",
    "/js/ui/formularioMovimiento.js",
    "/js/ui/pendientes.js",
    "/js/ui/metas.js",
    "/js/ui/presupuestos.js",
    "/js/ui/graficos.js",
    "/js/ui/notificaciones.js",
    "/js/ui/exportar.js",
    "/js/ui/colapsoSidebar.js",
    "/js/ui/skeletons.js",
    "/js/ui/scrollEdges.js",
    "/js/ui/animaciones.js",
    "/js/ui/seleccion.js",
    "/js/ui/seleccionVisual.js",
    "/js/ui/etiquetas.js",
    "/js/ui/accionesLista.js",
    "/js/ui/doodles.js",
    "/js/ui/autocompletarActivo.js",'''

new_ui = '''    // JS UI
    "/js/ui/modal.js",
    "/js/ui/asistente.js",
    "/js/ui/textoEnriquecido.js",
    "/js/ui/configuracion.js",
    "/js/ui/panelVersion.js",
    "/js/ui/formularioMovimiento.js",
    "/js/ui/pendientes.js",
    "/js/ui/metas.js",
    "/js/ui/presupuestos.js",
    "/js/ui/graficos.js",
    "/js/ui/notificaciones.js",
    "/js/ui/exportar.js",
    "/js/ui/colapsoSidebar.js",
    "/js/ui/skeletons.js",
    "/js/ui/scrollEdges.js",
    "/js/ui/animaciones.js",
    "/js/ui/heroAnimation.js",
    "/js/ui/seleccion.js",
    "/js/ui/seleccionVisual.js",
    "/js/ui/etiquetas.js",
    "/js/ui/accionesLista.js",
    "/js/ui/doodles.js",
    "/js/ui/autocompletarActivo.js",'''

content = content.replace(old_ui, new_ui)

open(path, 'w', encoding='utf-8').write(content)
print('Done')