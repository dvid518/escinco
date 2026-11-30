import { icono } from "./iconos.js"
import { getTemaLocal } from "./tema.js"
import { animarColeccion } from "../ui/animaciones.js"

// ============================================
// ITEMS REUTILIZABLES
// ============================================

const ICONO_POR_MODO = {
    dark: "moon",
    light: "sun",
    system: "sun-moon"
}

// Marcador resuelto en getLastbar() para que el ícono del tema se
// genere SIEMPRE con el modo actual (no se congela al construir LASTBARS).
const ITEM_EDITAR_DASHBOARD = `
    <div class="item glass" data-accion="editar-dashboard" data-tooltip="Editar dashboard" role="button" tabindex="0">
        <svg id="icon-edit-dashboard" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M12 20h9"/>
            <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>
        </svg>
    </div>
`

const PLACEHOLDER_TEMA = "<!--item-tema-->"

function itemTema() {
    const modo = getTemaLocal()
    const iconoTema = ICONO_POR_MODO[modo] || "sun"
    return `
        <div class="item glass" data-accion="tema" data-tooltip="Tema" id="lastbar-item-tema" role="button" tabindex="0">
            ${icono(iconoTema, 24)}
        </div>
    `
}

/** Actualiza el ícono del botón de tema según el modo actual (mantiene el DOM). */
export function actualizarIconoTema(tema = getTemaLocal()) {
    const item = document.getElementById("lastbar-item-tema")
    if (!item) return

    const iconoTema = ICONO_POR_MODO[tema] || "sun"
    const svg = item.querySelector("svg")
    if (svg) {
        svg.style.transition = "opacity 0.15s ease"
        svg.style.opacity = "0"
        setTimeout(() => {
            svg.outerHTML = icono(iconoTema, 24)
            const nuevoSvg = item.querySelector("svg")
            if (nuevoSvg) {
                nuevoSvg.style.transition = "opacity 0.15s ease"
                nuevoSvg.style.opacity = "1"
            }
        }, 150)
    }
}

// Sincroniza el ícono cuando el tema cambia desde cualquier lugar
// (configuración, lastbar, etc.) sin recargar la página.
window.addEventListener("tema-cambiado", (event) => {
    actualizarIconoTema(event.detail?.tema)
})

const ITEM_PENDIENTES = `
    <div class="item glass" data-accion="pendientes" data-tooltip="Pendientes" role="button" tabindex="0">
        <svg id="icon-pen" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="m16 6-8.414 8.586a2 2 0 0 0 2.829 2.829l8.414-8.586a4 4 0 1 0-5.657-5.657l-8.379 8.551a6 6 0 1 0 8.485 8.485l8.379-8.551"/>
        </svg>
    </div>
`

const ITEM_METAS = `
    <div class="item glass" data-accion="metas" data-tooltip="Metas" role="button" tabindex="0">
        <svg id="icon-target" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="12" cy="12" r="10"/>
            <circle cx="12" cy="12" r="6"/>
            <circle cx="12" cy="12" r="2"/>
        </svg>
    </div>
`

const ITEM_PRESUPUESTOS = `
    <div class="item glass" data-accion="presupuestos" data-tooltip="Presupuestos" role="button" tabindex="0">
        ${icono("receipt-text", 20)}
    </div>
`

const ITEM_BUSCAR = `
    <div class="item glass" data-accion="buscar" data-tooltip="Buscar" role="button" tabindex="0">
        <svg id="icon-search" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="11" cy="11" r="8"/>
            <path d="m21 21-4.3-4.3"/>
        </svg>
    </div>
`

const ITEM_CERRAR_SESION = `
    <div class="item glass" data-accion="cerrar-sesion" data-tooltip="Cerrar sesión" role="button" tabindex="0">
        <svg id="icon-logout" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/>
            <path d="M16 17l5-5-5-5" class="arrow"/>
            <line x1="21" y1="12" x2="9" y2="12" class="arrow"/>
        </svg>
    </div>
`

const ITEM_DROV = `
    <div class="item glass" data-accion="asistente" data-tooltip="drov" id="lastbar-item-drov" role="button" tabindex="0">
        ${icono("orbit", 24)}
    </div>
`

const PENDIENTES_BLOCK = `<div class="persistente">${ITEM_PENDIENTES}${ITEM_METAS}${ITEM_PRESUPUESTOS}${ITEM_BUSCAR}</div>`

// Mapa de lastbars por página.
// El botón de tema SOLO aparece en el dashboard.
const LASTBARS = {
    dashboard: `
        <div class="lastbar">
            <div class="variable">
                <div class="item glass" data-accion="mov" data-tooltip="Movimiento">
                    <svg id="icon-mov" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <circle cx="12" cy="12" r="10"/>
                        <path d="M8 12h8"/>
                        <path d="M12 8v8"/>
                    </svg>
                </div>
                <div class="item glass" data-accion="actualizar" data-tooltip="Actualizar">
                    <svg id="icon-act" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/>
                        <path d="M3 3v5h5"/>
                    </svg>
                </div>
                <div class="item glass" data-accion="extracto" data-tooltip="Extracto">
                    <svg id="icon-ext" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <path class="arrow" d="M12 15V3"/>
                        <path class="arrow" d="m7 10 5 5 5-5"/>
                        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
                    </svg>
                </div>
                 ${PLACEHOLDER_TEMA}
                 ${ITEM_EDITAR_DASHBOARD}
                 ${ITEM_CERRAR_SESION}
            </div>
            ${PENDIENTES_BLOCK}
            <div class="drov">${ITEM_DROV}</div>
        </div>
    `,
    cuentas: `
        <div class="lastbar">
            <div class="variable">
                <div class="item glass" data-accion="cuenta" data-tooltip="Cuenta">
                    <svg id="icon-mov" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <circle cx="12" cy="12" r="10"/>
                        <path d="M8 12h8"/>
                        <path d="M12 8v8"/>
                    </svg>
                </div>
                <div class="item glass desact" data-accion="editar-cuenta" data-tooltip="Editar">
                    <svg id="icon-edit" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/>
                        <path d="m15 5 4 4"/>
                    </svg>
                </div>
                <div class="item glass desact" data-accion="archivar-cuenta" data-tooltip="Archivar">
                    <svg id="icon-arch" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <rect width="20" height="5" x="2" y="3" rx="1"/>
                        <path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/>
                        <path d="M10 12h4"/>
                    </svg>
                </div>
            </div>
            ${PENDIENTES_BLOCK}
            <div class="drov">${ITEM_DROV}</div>
        </div>
    `,
    movimientos: `
        <div class="lastbar">
            <div class="variable">
                <div class="item glass" data-accion="mov" data-tooltip="Movimiento">
                    <svg id="icon-mov" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <circle cx="12" cy="12" r="10"/>
                        <path d="M8 12h8"/>
                        <path d="M12 8v8"/>
                    </svg>
                </div>
                <div class="item glass desact" data-accion="editar-movimiento" data-tooltip="Editar">
                    <svg id="icon-edit" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/>
                        <path d="m15 5 4 4"/>
                    </svg>
                </div>
                <div class="item glass desact" data-accion="etiquetar-movimiento" data-tooltip="Etiquetar">
                    <svg id="icon-tag" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42z"/>
                        <circle cx="7.5" cy="7.5" r=".5" fill="currentColor"/>
                    </svg>
                </div>
                <div class="item glass desact" data-accion="eliminar-movimiento" data-tooltip="Eliminar">
                    <svg id="icon-trash" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M10 11v6"/>
                        <path d="M14 11v6"/>
                        <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/>
                        <path class="cover" d="M3 6h18"/>
                        <path class="cover" d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
                    </svg>
                </div>
                <div class="item glass" data-accion="extracto" data-tooltip="Extracto">
                    <svg id="icon-ext" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <path class="arrow" d="M12 15V3"/>
                        <path class="arrow" d="m7 10 5 5 5-5"/>
                        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
                    </svg>
                </div>
            </div>
            ${PENDIENTES_BLOCK}
            <div class="drov">${ITEM_DROV}</div>
        </div>
    `,
    inversiones: `
        <div class="lastbar">
            <div class="variable">
                <div class="item glass" data-accion="comprar" data-tooltip="Comprar">
                    <svg id="icon-up" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <path d="m5 12 7-7 7 7"/>
                        <path d="M12 19V5"/>
                    </svg>
                </div>
                <div class="item glass" data-accion="vender" data-tooltip="Vender">
                    <svg id="icon-down" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M12 5v14"/>
                        <path d="m19 12-7 7-7-7"/>
                    </svg>
                </div>
                <div class="item glass" data-accion="actualizar" data-tooltip="Actualizar">
                    <svg id="icon-act" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/>
                        <path d="M3 3v5h5"/>
                    </svg>
                </div>
                <div class="item glass" data-accion="nueva-estrategia" data-tooltip="Estrategia">
                    <svg id="icon-mov" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <circle cx="12" cy="12" r="10"/>
                        <path d="M8 12h8"/>
                        <path d="M12 8v8"/>
                    </svg>
                </div>
                <div class="item glass" data-accion="exportar" data-tooltip="Exportar">
                    <svg id="icon-ext" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <path class="arrow" d="M12 15V3"/>
                        <path class="arrow" d="m7 10 5 5 5-5"/>
                        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
                    </svg>
                </div>
            </div>
            ${PENDIENTES_BLOCK}
            <div class="drov">${ITEM_DROV}</div>
        </div>
    `,
    trading: `
        <div class="lastbar">
            <div class="variable">
                <div class="item glass" data-accion="largo" data-tooltip="Largo">
                    <svg id="icon-trend-up" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M16 7h6v6"/>
                        <path d="m22 7-8.5 8.5-5-5L2 17"/>
                    </svg>
                </div>
                <div class="item glass" data-accion="corto" data-tooltip="Corto">
                    <svg id="icon-trend-down" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M16 17h6v-6"/>
                        <path d="m22 17-8.5-8.5-5 5L2 7"/>
                    </svg>
                </div>
                <div class="item glass" data-accion="actualizar" data-tooltip="Actualizar">
                    <svg id="icon-act" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/>
                        <path d="M3 3v5h5"/>
                    </svg>
                </div>
                <div class="item glass" data-accion="nueva-orden" data-tooltip="Orden">
                    <svg id="icon-mov" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <circle cx="12" cy="12" r="10"/>
                        <path d="M8 12h8"/>
                        <path d="M12 8v8"/>
                    </svg>
                </div>
                <div class="item glass" data-accion="exportar" data-tooltip="Exportar">
                    <svg id="icon-ext" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <path class="arrow" d="M12 15V3"/>
                        <path class="arrow" d="m7 10 5 5 5-5"/>
                        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
                    </svg>
                </div>
            </div>
            ${PENDIENTES_BLOCK}
            <div class="drov">${ITEM_DROV}</div>
        </div>
    `,

    // Solo se usa en el modo "página" de la configuración (Accesibilidad).
    // En modo panel el Guardar es el botón de confirmar del modal.
    configuracion: `
        <div class="lastbar">
            <div class="variable">
                <div class="item glass desact" data-accion="guardar" data-tooltip="Guardar">
                    <svg id="icon-save" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/>
                        <polyline points="17 21 17 13 7 13 7 21"/>
                        <polyline points="7 3 7 8 15 8"/>
                    </svg>
                </div>
                ${ITEM_CERRAR_SESION}
                ${PLACEHOLDER_TEMA}
            </div>
            ${PENDIENTES_BLOCK}
            <div class="drov">${ITEM_DROV}</div>
        </div>
    `
}

export function getLastbar(page) {
    const plantilla = LASTBARS[page] || LASTBARS.dashboard
    return plantilla.replaceAll(PLACEHOLDER_TEMA, itemTema())
}

export function activarTooltipsLastbar() {
    const lastbar = document.querySelector(".lastbar")
    if (!lastbar) return

    lastbar.querySelectorAll(".item").forEach(item => {
        const texto = item.dataset.tooltip
        if (!texto) return

        const tooltip = document.createElement("div")
        tooltip.className = "lastbar-tooltip glass"
        tooltip.setAttribute("role", "tooltip")
        tooltip.textContent = texto
        tooltip.style.left = "50%"
        tooltip.style.top = "0"
        tooltip.style.transform = "translate(-50%, -100%)"
        tooltip.style.visibility = "hidden"
        tooltip.style.opacity = "0"
        tooltip.style.transition = "transform 0.15s ease, opacity 0.15s ease, visibility 0.15s"
        item.appendChild(tooltip)

        const mostrar = () => {
            tooltip.style.visibility = "visible"
            tooltip.style.opacity = "1"
            tooltip.style.transform = "translate(-50%, -120%)"
        }
        const ocultar = () => {
            tooltip.style.visibility = "hidden"
            tooltip.style.opacity = "0"
            tooltip.style.transform = "translate(-50%, -100%)"
        }

        item.addEventListener("mouseenter", mostrar)
        item.addEventListener("mouseleave", ocultar)
        item.addEventListener("click", ocultar)
    })

    // Aparición suave de los items de la lastbar al montar/recargar.
    const items = lastbar.querySelectorAll(".item")
    if (items.length) {
        animarColeccion(items, { duracion: 200, estagger: 40, contexto: "lastbar" })
    }
}

// ============================================
// DELEGACIÓN CENTRAL DE CLICKS
// ============================================
// Un único listener delegado en #app-footer que sobrevive a los
// re-renders (el footer es permanente). Usa `data-accion` para
// identificar el botón y la página actual.

const MAPA_ACCIONES = {
    // ── GLOBAL ──
    "pendientes": async () => {
        const { mostrarPendientes } = await import("../ui/pendientes.js")
        await mostrarPendientes()
    },

    "metas": async () => {
        const { mostrarMetas } = await import("../ui/metas.js")
        await mostrarMetas()
    },

    "presupuestos": async () => {
        const { abrirModalPresupuestos } = await import("../ui/presupuestos.js")
        await abrirModalPresupuestos()
    },

    "buscar": async () => {
        const { abrirBuscadorGlobal } = await import("./atajos.js")
        await abrirBuscadorGlobal()
    },

    "asistente": async () => {
        const { abrirAsistente } = await import("../ui/asistente.js")
        await abrirAsistente()
    },

    "cerrar-sesion": async () => {
        const { abrirModalLogout } = await import("../ui/configuracion.js")
        abrirModalLogout()
    },

    "tema": async () => {
        const { ciclarTema } = await import("./tema.js")
        const { sesion } = await import("./sesion.js")

        try {
            await ciclarTema(sesion.uid)
            actualizarIconoTema()
        } catch (error) {
            console.error("[ERROR] No se pudo cambiar el tema:", error)
        }
    },

    // ── MOVIMIENTO / EXTRACTO ──
    "mov": async () => {
        const { abrirSelectorTipoMovimiento } = await import("../pages/movimientos.js")
        abrirSelectorTipoMovimiento()
    },

    "editar-dashboard": async () => {
        const { abrirEditorDashboard } = await import("../pages/dashboard.js")
        abrirEditorDashboard()
    },

    "extracto": async (pagina) => {
        if (pagina === "movimientos") {
            const { exportarExtractoCSV } = await import("../pages/movimientos.js")
            await exportarExtractoCSV()
        } else {
            const { accionExportar } = await import("../ui/exportar.js")
            await accionExportar()
        }
    },

    "editar-movimiento": async () => {
        const { editarSeleccionados } = await import("../pages/movimientos.js")
        await editarSeleccionados()
    },

    "eliminar-movimiento": async () => {
        const { eliminarSeleccionados } = await import("../pages/movimientos.js")
        await eliminarSeleccionados()
    },

    "etiquetar-movimiento": async () => {
        const { etiquetarSeleccionados } = await import("../pages/movimientos.js")
        await etiquetarSeleccionados()
    },

    "actualizar": async (pagina) => {
        switch (pagina) {
            case "dashboard": {
                const m = await import("../pages/dashboard.js")
                await m.recargarDatos()
                break
            }
            case "inversiones": {
                const m = await import("../pages/inversiones.js")
                if (typeof m.actualizarPrecios === "function") {
                    await m.actualizarPrecios()
                } else {
                    await m.cargarPosiciones()
                }
                break
            }
            default:
                console.warn(`"Actualizar" no implementado para la página "${pagina}"`)
        }
    },

    "exportar": async () => {
        const { accionExportar } = await import("../ui/exportar.js")
        await accionExportar()
    },

    // Los favoritos NO tienen acciones propias en la barra: se gestionan con los
    // botones de siempre. Editar y eliminar sirven para los dos tipos de
    // selección (ver `editarSeleccionados` y `eliminarSeleccionados`).

    // ── CUENTAS ──
    "cuenta": async () => {
        const { abrirModalCrearCuenta } = await import("../pages/cuentas.js")
        abrirModalCrearCuenta()
    },

    "editar-cuenta": async () => {
        const { editarCuentaSeleccionada } = await import("../pages/cuentas.js")
        editarCuentaSeleccionada()
    },

    "archivar-cuenta": async () => {
        const { archivarCuentaSeleccionada } = await import("../pages/cuentas.js")
        archivarCuentaSeleccionada()
    },

    // ── INVERSIONES ──
    "comprar": async () => {
        const { abrirModalCompra } = await import("../pages/inversiones.js")
        abrirModalCompra()
    },

    "vender": async () => {
        const { abrirModalVenta } = await import("../pages/inversiones.js")
        abrirModalVenta()
    },

    "nueva-estrategia": async () => {
        const { abrirModalEstrategia } = await import("../pages/inversiones.js")
        abrirModalEstrategia()
    },

    "nueva-orden": async () => {
        const { abrirModalNuevaOrden } = await import("../pages/trading.js")
        abrirModalNuevaOrden()
    },

    // ── TRADING ──
    "largo": async () => {
        const { abrirModalNuevoTrade } = await import("../pages/trading.js")
        abrirModalNuevoTrade("long")
    },

    "corto": async () => {
        const { abrirModalNuevoTrade } = await import("../pages/trading.js")
        abrirModalNuevoTrade("short")
    },

    // ── CONFIGURACIÓN (modo página) ──
    "guardar": async () => {
        const { guardarDesdePagina } = await import("../ui/configuracion.js")
        guardarDesdePagina()
    }
}

export function configurarDelegacionLastbar() {
    const footer = document.getElementById("app-footer")
    if (!footer) return

    footer.addEventListener("click", async (e) => {
        const item = e.target.closest(".lastbar .item")
        if (!item) return

        const accion = item.dataset.accion
        if (!accion) {
            console.warn(`[WARN] Sin acción para lastbar: "${item.querySelector("span")?.textContent?.trim() || "?"}"`)
            return
        }

        const manejador = MAPA_ACCIONES[accion]
        if (!manejador) {
            console.warn(`[WARN] Sin manejador para acción: "${accion}"`)
            return
        }

        const { getPaginaActual } = await import("./router.js")

        try {
            await manejador(getPaginaActual())
        } catch (error) {
            console.error(`[ERROR] Error en lastbar "${accion}":`, error)
        }
    })
}