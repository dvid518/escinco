import { icono } from "./iconos.js"
import { navigateTo } from "./router.js"
import { sesion } from "./sesion.js"
import { etiquetaDivisa } from "../services/DivisaServicio.js"
import { CONFIG_MOVIMIENTOS } from "../../constants/tiposMovimiento.js"
import { contenidoDesdeTemplate, contenidoDesdeFilas } from "../ui/modal.js"

// ============================================
// DETECCIÓN DE PLATAFORMA
// ============================================
// En Mac el modificador principal de los atajos globales es Comando (⌘),
// no Alt. Se detecta una sola vez al cargar el módulo.
const ES_MAC = /Mac|iPod|iPhone|iPad/.test(navigator.platform)

/**
 * Formatea una secuencia de teclas para mostrarla en la UI.
 * En Mac reemplaza "Alt+" por "⌘+".
 */
function formatearTeclas(teclas) {
    return ES_MAC ? teclas.replace(/^Alt\+/, "⌘+") : teclas
}

// ============================================
// BÚSCADOR GLOBAL
// ============================================

// Páginas navegables. Se duplican aquí porque `routes` en router.js
// es privado; este listado es el contrato público para el buscador.
const PAGINAS = [
    { path: "/dashboard", nombre: "Dashboard", icono: "home" },
    { path: "/cuentas", nombre: "Cuentas", icono: "wallet" },
    { path: "/movimientos", nombre: "Movimientos", icono: "list" },
    { path: "/inversiones", nombre: "Inversiones", icono: "trending-up" },
    { path: "/trading", nombre: "Trading", icono: "chart-candlestick" },
    { path: "/configuracion", nombre: "Configuración", icono: "settings" }
]

const ICONO_POR_TIPO = {
    pagina: "list",
    cuenta: "landmark",
    movimiento: "arrow-left-right",
    activo: "bitcoin"
}

/**
 * Abre el modal del buscador global. Filtra páginas, cuentas, movimientos
 * y activos; se navega con ↑↓ / Enter / clic.
 */
export async function abrirBuscadorGlobal() {
    const { abrirModal, cerrarModal, estaAbierto } = await import("../ui/modal.js")

    // Las funciones internas usan el modal y su contenedor antes de que se
    // creen (se invocan después de abrirlo), así que viven en el ámbito.
    let modalEl = null
    let resultadosContainer = null

    // Toggle: si el buscador ya está abierto, cerrarlo.
    if (estaAbierto?.() && document.querySelector(".buscador-global")) {
        cerrarModal()
        return
    }

    let indice = 0
    let resultados = []
    let todosResultados = []
    let filtroCategoria = "todos"
    let textoActual = ""

    function navegarA(resultado) {
        const path = resultado?.navega
        cerrarModal()
        if (path) setTimeout(() => navigateTo(path), 100)
    }

    function items() {
        return Array.from(modalEl.querySelectorAll(".buscador-resultado"))
    }

    function actualizarSeleccion() {
        items().forEach((item, i) => item.classList.toggle("seleccionado", i === indice))
    }

    function renderResultados() {
        if (resultados.length === 0) {
            if (textoActual.trim() === "") {
                restaurarMensajeInicial()
            } else {
                const fragmento = contenidoDesdeTemplate("tpl-buscador-resultado-vacio")
                resultadosContainer.replaceChildren(fragmento.firstElementChild)
            }
            renderCategorias()
            return
        }

        const filas = resultados.map((r, i) => ({
            valores: {
                "item@data-tipo": r.tipo,
                "item@class": `buscador-resultado${i === indice ? " seleccionado" : ""}`,
                concepto: r.concepto || "-",
                detalle: r.detalle || ""
            },
            html: {
                icono: icono(ICONO_POR_TIPO[r.tipo] || "list", 16)
            }
        }))
        const fragmento = contenidoDesdeFilas("tpl-buscador-resultado", filas)
        resultadosContainer.replaceChildren(fragmento)

        // El texto del usuario se inserta con textContent (nunca con innerHTML).
        const filasDOM = items()
        resultados.forEach((r, i) => {
            const fila = filasDOM[i]
            if (!fila) return
            fila.querySelector(".buscador-concepto").textContent = r.concepto || "-"
            fila.querySelector(".buscador-detalle").textContent = r.detalle || ""
            fila.addEventListener("click", () => navegarA(r))
            fila.addEventListener("mouseenter", () => {
                indice = i
                actualizarSeleccion()
            })
        })
        renderCategorias()
    }

    function aplicarFiltro() {
        resultados = filtroCategoria === "todos"
            ? [...todosResultados]
            : todosResultados.filter(r => r.tipo === filtroCategoria)
        indice = 0
        renderResultados()
    }

    function renderCategorias() {
        modalEl.querySelectorAll(".buscador-categoria").forEach(chip => {
            const activo = chip.dataset.categoria === filtroCategoria
            chip.classList.toggle("activo", activo)
            chip.setAttribute("aria-pressed", activo)
        })
    }

    function restaurarMensajeInicial() {
        const p = document.createElement("p")
        p.className = "lista-vacia"
        p.textContent = "Escribe para buscar…"
        resultadosContainer.replaceChildren(p)
        renderCategorias()
    }

    async function buscar(texto) {
        textoActual = texto
        const resultadosFin = []

        if (!texto) {
            todosResultados = []
            aplicarFiltro()
            return
        }

        // 1. Páginas
        for (const p of PAGINAS) {
            if (p.nombre.toLowerCase().includes(texto) || p.path.toLowerCase().includes(texto)) {
                resultadosFin.push({ tipo: "pagina", concepto: p.nombre, detalle: p.path, navega: p.path })
            }
        }

        const uid = sesion.uid

        // 2. Cuentas
        try {
            const { obtenerCuentas } = await import("../../firebase/firestore.js")
            const cuentas = await obtenerCuentas(uid)
            cuentas.forEach(c => {
                if (`${c.nombre} ${c.moneda || ""}`.toLowerCase().includes(texto)) {
                    resultadosFin.push({ tipo: "cuenta", concepto: c.nombre, detalle: etiquetaDivisa(c.moneda || "pen"), navega: "/cuentas" })
                }
            })
        } catch (error) {
            console.warn("[WARN] Buscador: error cargando cuentas:", error)
        }

        // 3. Movimientos (últimos 50)
        try {
            const { obtenerMovimientos } = await import("../../firebase/firestore.js")
            const movimientos = await obtenerMovimientos(uid)
            movimientos.slice(0, 50).forEach(m => {
                const etiqueta = m.concepto || m.activo || CONFIG_MOVIMIENTOS[m.tipo]?.nombre || m.tipo || "Sin concepto"
                const textoMov = [m.concepto, m.activo, CONFIG_MOVIMIENTOS[m.tipo]?.nombre || m.tipo].filter(Boolean).join(" ").toLowerCase()
                if (textoMov.includes(texto)) {
                    resultadosFin.push({ tipo: "movimiento", concepto: etiqueta, detalle: "", navega: "/movimientos" })
                }
            })
        } catch (error) {
            console.warn("[WARN] Buscador: error cargando movimientos:", error)
        }

        // 4. Activos
        try {
            const { obtenerActivos } = await import("../repositories/ActivoRepositorio.js")
            const activos = await obtenerActivos(uid)
            activos.forEach(a => {
                const simbolo = (a.simbolo || "").toUpperCase()
                const nombre = a.nombre || simbolo
                if (simbolo.toLowerCase().includes(texto) || nombre.toLowerCase().includes(texto)) {
                    resultadosFin.push({ tipo: "activo", concepto: nombre, detalle: simbolo, navega: "/inversiones" })
                }
            })
        } catch (error) {
            console.warn("[WARN] Buscador: error cargando activos:", error)
        }

        resultados = resultadosFin
        indice = 0
        renderResultados()
    }

    modalEl = abrirModal({
        titulo: "Buscar",
        contenido: contenidoDesdeTemplate("tpl-buscador-global", {
            html: {
                icono: icono("eye", 20),
                chipTodos: icono("list", 16),
                chipPagina: icono("home", 16),
                chipCuenta: icono("wallet", 16),
                chipMovimiento: icono("arrow-left-right", 16),
                chipActivo: icono("bitcoin", 16)
            }
        }),
        variante: "form",
        cancelText: null,
        confirmText: null
    })

    const input = modalEl.querySelector("#buscador-input")
    resultadosContainer = modalEl.querySelector(".buscador-resultados")

    // Filtro por categoría: los chips cambian el filtro sobre el mismo texto.
    modalEl.querySelectorAll(".buscador-categoria").forEach(chip => {
        chip.addEventListener("click", () => {
            if (chip.dataset.categoria === filtroCategoria) return
            filtroCategoria = chip.dataset.categoria
            aplicarFiltro()
            input.focus()
        })
    })

    renderCategorias()

    input.addEventListener("input", () => buscar(input.value.trim().toLowerCase()))

    modalEl.addEventListener("keydown", evento => {
        if (evento.key === "ArrowDown" || evento.key === "ArrowUp") {
            evento.preventDefault()
            if (resultados.length === 0) return
            indice = evento.key === "ArrowDown"
                ? Math.min(indice + 1, resultados.length - 1)
                : Math.max(indice - 1, 0)
            actualizarSeleccion()
        } else if (evento.key === "Enter") {
            evento.preventDefault()
            if (resultados[indice]) navegarA(resultados[indice])
        }
    })

    input.focus()
}

// ============================================
// AYUDA DE ATAJOS
// ============================================
// Única fuente de la lista que muestra el modal de ayuda. Los grupos y las
// combinaciones se reflejan aquí y en ningún otro sitio; el modal solo pinta.
// Si se añade o cambia un atajo, se actualiza esta tabla.

const ATAJOS_AYUDA = [
    {
        titulo: "Globales",
        filas: [
            { teclas: "Alt+K", descripcion: "Buscar en toda la app" },
            { teclas: "Alt+I", descripcion: "Abrir drov" },
            { teclas: "Alt+P", descripcion: "Pendientes" },
            { teclas: "Alt+M", descripcion: "Metas" },
            { teclas: "Alt+N", descripcion: "Centro de notificaciones" },
            { teclas: "Alt+A", descripcion: "Esta ayuda de atajos" },
            { teclas: "Supr", descripcion: "Cerrar la notificación más antigua" }
        ]
    },
    {
        titulo: "Listas (Cuentas, Movimientos, Inversiones y Trading)",
        filas: [
            { teclas: "Esc", descripcion: "Limpiar la selección" },
            { teclas: "Supr / Retroceso", descripcion: "Quitar el último elemento seleccionado" }
        ]
    },
    {
        titulo: "Panel de inicio (edición de tarjetas)",
        filas: [
            { teclas: "Enter", descripcion: "Guardar y salir de la edición" },
            { teclas: "Esc", descripcion: "Salir de la edición (guarda si hay cambios)" }
        ]
    },
    {
        titulo: "Ventanas",
        filas: [
            { teclas: "Esc", descripcion: "Cerrar la ventana" },
            { teclas: "Tab / Shift+Tab", descripcion: "Recorrer los controles de la ventana" }
        ]
    },
    {
        titulo: "Formularios",
        filas: [
            { teclas: "Enter", descripcion: "Enviar (iniciar sesión, registro, contraseña)" }
        ]
    }
]

/**
 * Abre el modal de ayuda con todas las combinaciones de atajos. Funciona como
 * interruptor: si ya está abierto, lo cierra.
 */
export async function abrirModalAtajos() {
    const { abrirModal, cerrarModal, estaAbierto } = await import("../ui/modal.js")

    if (estaAbierto?.() && document.querySelector(".atajos-modal")) {
        cerrarModal()
        return
    }

    const grupos = contenidoDesdeFilas("tpl-atajos-grupo", ATAJOS_AYUDA, grupo => ({
        valores: { titulo: grupo.titulo },
        html: {
            filas: contenidoDesdeFilas("tpl-atajo-fila", grupo.filas, fila => ({
                valores: { teclas: formatearTeclas(fila.teclas), descripcion: fila.descripcion }
            }))
        }
    }))

    abrirModal({
        titulo: "Atajos de teclado",
        variante: "narrow",
        contenido: contenidoDesdeTemplate("tpl-atajos-modal", { html: { grupos } }),
        cancelText: null,
        confirmText: null
    })
}

// ============================================
// ATAJOS GLOBALES
// ============================================
// Alt+K buscador · Alt+I asistente · Alt+P pendientes · Alt+M metas ·
// Alt+N notificaciones · Alt+A ayuda de atajos. En Mac: ⌘+letra.
// Funcionan aunque haya un campo de texto enfocado.

let atajosInicializados = false

export function initAtajos() {
    if (atajosInicializados) return
    atajosInicializados = true

    document.addEventListener("keydown", evento => {
        if (evento.repeat) return
        // Modificador principal: Alt en Windows/Linux, Comando (meta) en Mac.
        const modificadorPrincipal = ES_MAC ? evento.metaKey : evento.altKey
        if (!modificadorPrincipal || evento.ctrlKey || evento.shiftKey) return

        let accion = null

        switch (evento.code) {
            case "KeyK":
                accion = abrirBuscadorGlobal
                break
            case "KeyI":
                accion = () => import("../ui/asistente.js").then(m => m.abrirAsistente())
                break
            case "KeyP":
                accion = () => import("../ui/pendientes.js").then(m => m.mostrarPendientes())
                break
            case "KeyM":
                accion = () => import("../ui/metas.js").then(m => m.mostrarMetas())
                break
            case "KeyN":
                accion = () => import("../ui/notificaciones.js").then(m => m.abrirCentroNotificaciones())
                break
            case "KeyA":
                accion = abrirModalAtajos
                break
        }

        if (!accion) return
        evento.preventDefault()
        accion()
    })
}
