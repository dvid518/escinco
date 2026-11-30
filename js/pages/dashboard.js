import { asegurarEstilos } from "../core/estilos.js"
import { sesion } from "../core/sesion.js"
import { cacheCapa } from "../core/cache.js"
import { activarSpinLogo, desactivarSpinLogo, navigateTo } from "../core/router.js"
import { obtenerCuentas, obtenerMovimientos, obtenerPreferencias, actualizarPreferencias } from "../../firebase/firestore.js"
import { tieneHijas, hijasDe, esHija, esAbstracta, esSaldoInmovil } from "../core/familiaCuentas.js"
import { CONFIG_MOVIMIENTOS, TIPOS_MOVIMIENTO } from "../../constants/tiposMovimiento.js"
import {
    registrarSnapshot,
    obtenerPatrimonioParaGrafico,
    calcularPatrimonio
} from "../services/SnapshotServicio.js"
import {
    crearGraficoPatrimonio,
    destruirGraficoPatrimonio,
    crearGraficoDistribucion
} from "../ui/graficos.js"
import {
    getDivisaPrincipal,
    getFormatoDivisa,
    convertirMonto,
    convertirMontoConResultado,
    formatearMonto,
    presentarDivisa,
    etiquetaDivisa,
    obtenerDivisasConHistorial
} from "../services/DivisaServicio.js"
import { obtenerPosicionesConValor } from "../services/PosicionServicio.js"
import { estadoCicloDe, nivelUsoDe, proximaAnualidad } from "../services/CreditoServicio.js"
import { esMovimientoPositivo, montoDeMovimiento, compararMovimientosPorFecha, tiempoFecha } from "../core/movimientos.js"
import { obtenerPendientes } from "../repositories/PendienteRepositorio.js"
import { obtenerOrdenes } from "../repositories/OrdenRepositorio.js"
import { obtenerEstrategias } from "../repositories/EstrategiaRepositorio.js"
import { calcularProximaEjecucion } from "../services/EstrategiaServicio.js"
import { abrirModal, contenidoDesdeTemplate, contenidoDesdeFilas } from "../ui/modal.js"
import { abrirModalPresupuestos, abrirModalEditarPresupuesto } from "../ui/presupuestos.js"
import { mostrarNotificacion } from "../ui/notificaciones.js"
import { icono, iconoNodo, LOGO_ESCINCO_CARGA } from "../core/iconos.js"
import { skeletonMarkup, skeletonText, esqueletoContenedor, esqueletoTexto, esqueletoFilas } from "../ui/skeletons.js"
import { rastrearEvento } from "../services/AnalyticsServicio.js"

import { obtenerMetas } from "../repositories/MetaRepositorio.js"
import { abrirModalMeta, abrirModalAporteMeta } from "../ui/metas.js"
import { obtenerPresupuestosConProgreso, eliminarPresupuesto } from "../services/PresupuestoServicio.js"

// Clave localStorage para cache del dashboard por usuario
const CACHE_KEY_PREFIX = "escinco_dashboard_"
const CACHE_MAX_AGE_MS = 10 * 60 * 1000 // 10 minutos

asegurarEstilos("dashboard")

// Estado vacío de las listas del dashboard: `<p class="card-vacio">`.
function tarjetaVacia(texto) {
    return contenidoDesdeTemplate("tpl-card-vacio", { valores: { texto } })
}

// ============================================
// ESTADO
// ============================================

let uid = null
let cuentas = []
let posicionesData = []
let instanciasResueltas = false
let divisaActual = getDivisaPrincipal()
// Cifras ocultas tras el ojo de la card Patrimonio. El estado vive solo en la
// sesión: no se persiste, para no alterar el esquema de preferencias.
let valoresOcultos = false
// Nodo de texto -> texto original, para poder restaurar sin recalcular.
const nodosEnmascarados = new Map()
// Repinta las opciones del toggle de divisa cuando cambian las cuentas.
let repintarDivisasPatrimonio = null
let datosGrafico = null
let inversionesData = null
let vencimientosData = null
let favoritosData = []
let metasData = []
let movimientosCompletosData = []
let pendientesData = []
let ordenesData = []
let estrategiasData = []
let analiticaData = null
let eventosRefreshDashboardListos = false
let timerRefreshDashboard = null
let secuenciaGraficoDashboard = 0
let cardsDimensionesDashboard = {}
// Celda elegida a mano para cada card ({ row, col } 0-indexados). Vive solo en
// memoria: el empaquetado denso no puede expresar huecos, así que sin esta
// pista cualquier card movida a una fila inferior volvía a la fila 0.
let posicionesPreferidasDashboard = {}
// Celda de destino del arrastre en curso. La previsualización se pinta en la
// propia card; aquí se recuerda la celda para no perderla al recalcular.
let celdaDestinoDashboard = null
// Celda que ocupaba la card al empezar: soltarla ahí no es un movimiento.
let celdaOrigenDashboard = null
// Preferencia que tenía la card arrastrada antes de empezar. Se restaura al
// volver a su celda para que el reparto base no cambie a mitad del arrastre.
let preferenciaOrigenDashboard = null
let patrimonioStats = null
// Secciones opcionales que fallaron al cargar en el ciclo actual. Las claves
// son nombres de secciones y los valores son el error capturado. Se usa para
// mostrar estado visual silencioso en la card afectada, sin bloquear el resto
// del dashboard (ver cargarTodo y actualizarUI).
let erroresCargaOpcionales = {}
// Versión de la petición de carga en curso. Se incrementa al iniciar cada
// cargarTodo(); antes de escribir el estado global se comprueba que la versión
// sigue siendo la vigente, descartando respuestas de cargas obsoletas.
let versionCarga = 0
// Promesa de la carga de dashboard en curso. Mientras exista, nuevas peticiones
// a cargarTodo() esperan a que termine en lugar de iniciar una carga duplicada.
let cargaEnVuelo = null

const DIAS_VENCIMIENTO = 7
// Las cards nuevas se añaden por tandas, cada una con su propia marca de
// migración. Una tanda solo se aplica si su marca sigue sin poner: así el
const DASHBOARD_CARDS = [
    { id: "patrimonio", label: "Patrimonio total", spanColumnas: 1, spanFilas: 1 },
    { id: "cuentas", label: "Cuentas", spanColumnas: 1, spanFilas: 1 },
    { id: "inversiones", label: "Inversiones", spanColumnas: 1, spanFilas: 1 },
    { id: "vencimientos", label: "Próximos vencimientos", spanColumnas: 1, spanFilas: 1 },
    { id: "movimientos", label: "Últimos movimientos", spanColumnas: 1, spanFilas: 2, scroll: true },
    { id: "favoritos", label: "Favoritos", spanColumnas: 1, spanFilas: 2 },
    { id: "metas", label: "Metas de ahorro", spanColumnas: 1, spanFilas: 1 },
    { id: "presupuestos", label: "Presupuestos", spanColumnas: 1, spanFilas: 1 },
    { id: "pendientes", label: "Pendientes", spanColumnas: 1, spanFilas: 1 },
    { id: "ordenes", label: "Órdenes", spanColumnas: 1, spanFilas: 1 },
    { id: "estrategias", label: "Estrategias", spanColumnas: 1, spanFilas: 1 },
    { id: "gastos-periodo", label: "Gastado", spanColumnas: 1, spanFilas: 1 },
    { id: "ingresos-periodo", label: "Ingresado", spanColumnas: 1, spanFilas: 1 },
    { id: "balance-periodo", label: "Balance", spanColumnas: 1, spanFilas: 1 },
    { id: "deudas", label: "Deudas", spanColumnas: 1, spanFilas: 1 },
    { id: "distribucion", label: "Distribución patrimonial", spanColumnas: 1, spanFilas: 2 },
    { id: "distribucion-activos", label: "Distribución por tipo de activo", spanColumnas: 1, spanFilas: 2 },
    { id: "patrimonio-divisa", label: "Patrimonio por divisa", spanColumnas: 1, spanFilas: 2 },
    { id: "programados", label: "Movimientos programados", spanColumnas: 1, spanFilas: 1 },
    { id: "alertas", label: "Alertas", spanColumnas: 1, spanFilas: 1 },
    { id: "grafico", label: "Evolución patrimonial", spanColumnas: 2, spanFilas: 2 }
]

// Cards con generador propio que no figuran en DASHBOARD_CARDS. Sin esto el
// editor usaba su id como título ("distribucion-activos").
const ETIQUETAS_CARD = {
    "distribucion-activos": "Distribución por tipo de activo"
}

// Último recurso para un id sin etiqueta: sin guiones y con mayúscula inicial.
function tituloDesdeIdCard(cardId) {
    const texto = cardId.replace(/-/g, " ")
    return texto.charAt(0).toUpperCase() + texto.slice(1)
}

// --- localStorage cache helpers ---
function cacheKey() {
    return `${CACHE_KEY_PREFIX}${uid}`
}

function leerCacheDashboard() {
    if (!uid) return null
    try {
        const raw = localStorage.getItem(cacheKey())
        if (!raw) return null
        const { data, timestamp } = JSON.parse(raw)
        if (Date.now() - timestamp > CACHE_MAX_AGE_MS) {
            localStorage.removeItem(cacheKey())
            return null
        }
        return data
    } catch {
        return null
    }
}

function escribirCacheDashboard(data) {
    if (!uid) return
    try {
        localStorage.setItem(cacheKey(), JSON.stringify({ data, timestamp: Date.now() }))
    } catch {
        // Ignorar errores de cuota/privado
    }
}

// Dimensiones permitidas por card (matriz H2 — aprobada PO 2025-11-25).
// ancho/alto: mínimos y máximos que el usuario puede elegir en el editor.
// default: valor usado cuando no hay preferencia guardada.
const DASHBOARD_DIMENSIONES = {
    // Patrimonio: solo 1x1 y 1x2 (eje Y). Toggle divisa PEN/USD/EUR (sin USDT, solo historial).
    patrimonio:        { anchoMin: 1, anchoMax: 1, altoMin: 1, altoMax: 2, anchoDefault: 1, altoDefault: 1 },

    // Distribución patrimonial: 1x2 y 1x3 (NO 1x1). Única con 3 filas original.
    distribucion:      { anchoMin: 1, anchoMax: 1, altoMin: 2, altoMax: 3, anchoDefault: 1, altoDefault: 2 },

    // Distribución por tipo de activo: 1x2 y 1x3 (NO 1x1). Dona solo en 1x3.
    "distribucion-activos": { anchoMin: 1, anchoMax: 1, altoMin: 2, altoMax: 3, anchoDefault: 1, altoDefault: 2 },

    // Movimientos: 1x1, 1x2, 1x3 (con scroll).
    movimientos:       { anchoMin: 1, anchoMax: 1, altoMin: 1, altoMax: 3, anchoDefault: 1, altoDefault: 2 },

    // Metas: 1x1, 1x2, 1x3. Skeleton persistente = defecto.
    metas:             { anchoMin: 1, anchoMax: 1, altoMin: 1, altoMax: 3, anchoDefault: 1, altoDefault: 1 },

    // Pendientes: 1x1, 1x2, 1x3. Orden: vencidos → próximos → sin fecha.
    pendientes:        { anchoMin: 1, anchoMax: 1, altoMin: 1, altoMax: 3, anchoDefault: 1, altoDefault: 1 },

    // Favoritos: SOLO 1x2 y 1x3 (sin 1x1).
    favoritos:         { anchoMin: 1, anchoMax: 1, altoMin: 2, altoMax: 3, anchoDefault: 1, altoDefault: 2 },

    // Presupuestos: 1x1, 1x2, 1x3. Skeleton persistente = defecto.
    presupuestos:      { anchoMin: 1, anchoMax: 1, altoMin: 1, altoMax: 3, anchoDefault: 1, altoDefault: 1 },

    // Patrimonio por divisa: 1x2 y 1x3 (NO 1x1). Dona solo en 1x3. Divisas: PEN/USD/EUR solo historial.
    "patrimonio-divisa": { anchoMin: 1, anchoMax: 1, altoMin: 2, altoMax: 3, anchoDefault: 1, altoDefault: 2 },

    // Cuentas: máximo 1x2.
    cuentas:           { anchoMin: 1, anchoMax: 1, altoMin: 1, altoMax: 2, anchoDefault: 1, altoDefault: 1 },

    // Inversiones: máximo 1x2.
    inversiones:       { anchoMin: 1, anchoMax: 1, altoMin: 1, altoMax: 2, anchoDefault: 1, altoDefault: 1 },

    // Vencimientos: máximo 1x2.
    vencimientos:      { anchoMin: 1, anchoMax: 1, altoMin: 1, altoMax: 2, anchoDefault: 1, altoDefault: 1 },

    // Métricas de período: SOLO 1x1.
    "gastos-periodo":  { anchoMin: 1, anchoMax: 1, altoMin: 1, altoMax: 1, anchoDefault: 1, altoDefault: 1 },
    "ingresos-periodo":{ anchoMin: 1, anchoMax: 1, altoMin: 1, altoMax: 1, anchoDefault: 1, altoDefault: 1 },
    "balance-periodo": { anchoMin: 1, anchoMax: 1, altoMin: 1, altoMax: 1, anchoDefault: 1, altoDefault: 1 },

    // Deudas: SOLO 1x1. Total obligaciones (saldo deuda tarjetas crédito).
    deudas:            { anchoMin: 1, anchoMax: 1, altoMin: 1, altoMax: 1, anchoDefault: 1, altoDefault: 1 },

    // Órdenes: 1x1, 1x2. Orden: activas → ejecutadas → canceladas.
    ordenes:           { anchoMin: 1, anchoMax: 1, altoMin: 1, altoMax: 2, anchoDefault: 1, altoDefault: 1 },

    // Estrategias: 1x1, 1x2. Orden: próximas → sin fecha → pasadas.
    estrategias:       { anchoMin: 1, anchoMax: 1, altoMin: 1, altoMax: 2, anchoDefault: 1, altoDefault: 1 },

    // Programados: 1x1, 1x2, 1x3. Orden: próximos → pasados.
    programados:       { anchoMin: 1, anchoMax: 1, altoMin: 1, altoMax: 3, anchoDefault: 1, altoDefault: 1 },

    // Alertas: SOLO 1x1.
    alertas:           { anchoMin: 1, anchoMax: 1, altoMin: 1, altoMax: 1, anchoDefault: 1, altoDefault: 1 },

    // Gráfico: eje X, ancho 1-2, alto fijo 2.
    grafico:           { anchoMin: 1, anchoMax: 2, altoMin: 2, altoMax: 2, anchoDefault: 2, altoDefault: 2 },
};

// Cards visibles de partida para una cuenta nueva o sin elección guardada.
// "patrimonio" queda fuera: se pinta siempre y no es personalizable.
const DEFAULT_CARDS_VISIBLES = ["cuentas", "movimientos", "inversiones", "metas", "grafico"]

// El orden conserva el catálogo completo: normalizarCardsOrden lo usa como
// lista de ids conocidos, así que recortarlo descartaría del orden las cards
// que el usuario active más adelante.
const DEFAULT_CARDS_ORDEN = DASHBOARD_CARDS
    .map(card => card.id)
    .filter(id => id !== "patrimonio")

// Devuelve el tamaño (columnas × filas) de una card: primero las dimensiones
// personalizadas del usuario, luego las del catálogo. Fuente única usada por
// clasesCard() y por calcularDistribucion(). Acepta tanto {columnas, filas}
// como el formato antiguo {ancho, alto}: si solo se leía uno, el marcado de la
// card y las celdas reservadas por calcularDistribucion() no coincidían.
function dimensionesCard(id) {
    const personalizada = cardsDimensionesDashboard[id]
    const catalogo = DASHBOARD_DIMENSIONES[id] ?? DASHBOARD_CARDS.find(c => c.id === id)
    const ancho = personalizada?.columnas ?? personalizada?.ancho
        ?? catalogo?.anchoDefault ?? catalogo?.spanColumnas ?? 1
    const alto = personalizada?.filas ?? personalizada?.alto
        ?? catalogo?.altoDefault ?? catalogo?.spanFilas ?? 1
    // `columnas`/`filas` son los nombres que consumen las variantes de
    // contenido; `ancho`/`alto` los que usa el reparto del grid. Devolver
    // ambos evita que `const { filas } = dimensionesCard(id)` sea siempre
    // undefined y que ninguna variante 1x1 llegue a pintarse.
    return { ancho, alto, columnas: ancho, filas: alto }
}

// Devuelve las clases CSS de dimensiones para una card dada su id.
// Ejemplo: "card-span-2 card-con-scroll"
function clasesCard(id) {
    const personalizada = cardsDimensionesDashboard[id]
    const catalogo = DASHBOARD_DIMENSIONES[id] ?? DASHBOARD_CARDS.find(c => c.id === id)
    const { ancho: spanCol, alto: spanFil } = dimensionesCard(id)
    const scroll = personalizada?.scroll ?? catalogo?.scroll ?? false
    const clases = []
    if (spanCol === 2) clases.push("card-span-2")
    if (spanFil === 2) clases.push("card-span-row-2")
    if (spanFil === 3) clases.push("card-alto-3")
    if (spanCol === 2 && spanFil === 2) clases.push("card-span-2x2")
    if (scroll) clases.push("card-con-scroll")
    return clases.join(" ")
}

// Registros que caben en una lista sin scroll según el alto de la card:
// 1x2 deja espacio para 3; 1x3 para 6.
function limiteItemsLista(filas) {
    if (filas <= 1) return 1
    return filas === 2 ? 3 : 6
}

// Columnas que caben en `ancho` con celdas de `anchoMinimo` y separación `gap`.
// Debe coincidir con `repeat(auto-fill, minmax(260px, 1fr))` del CSS.
function calcularColumnas(ancho, anchoMinimo = 260, gap = 16) {
    return Math.max(1, Math.floor((ancho + gap) / (anchoMinimo + gap)))
}

/**
 * Distribuye las cards visibles en celdas explícitas del grid.
 *
 * @param {string[]} cards - ids en el orden de preferencia del usuario
 * @param {Object} dimensiones - overrides por id: { columnas, filas }
 * @param {number} columnas - columnas disponibles
 * @param {Object} metadata - catálogo por id con anchoDefault/altoDefault
 * @param {Object} [opciones] - { posiciones, prioridad }: celdas elegidas por
 *   el usuario y card que debe ganar si dos preferencias chocan.
 * @returns {Array<{id:string,col:number,row:number,ancho:number,alto:number}>}
 *   col/row son 0-indexados (la primera celda es (0,0) → línea grid 1/1).
 */
function calcularDistribucion(cards, dimensiones, columnas, metadata, opciones = {}) {
    // Tope de iteraciones: sin él, una combinación de huecos y cards que no
    // encajan podría recorrer celdas indefinidamente.
    const MAX_ITERACIONES = 10000
    const totalColumnas = Math.max(1, Math.floor(columnas) || 1)

    function medidas(id) {
        const d = dimensiones?.[id] || {}
        const m = metadata?.[id] || {}
        const anchoBruto = d.columnas ?? d.ancho ?? m.anchoDefault ?? m.spanColumnas ?? 1
        const altoBruto = d.filas ?? d.alto ?? m.altoDefault ?? m.spanFilas ?? 1
        // Con menos columnas que el ancho pedido, la card se recorta a 1 columna
        // (limitación temporal: el alto se respeta, el ancho no desborda el grid).
        const ancho = Math.min(Math.max(1, Math.floor(anchoBruto) || 1), totalColumnas)
        const alto = Math.max(1, Math.floor(altoBruto) || 1)
        return { ancho, alto }
    }

    const ocupado = new Set()
    const clave = (fila, col) => fila + "," + col

    function cabe(fila, col, ancho, alto) {
        if (col + ancho > totalColumnas) return false
        for (let f = fila; f < fila + alto; f++) {
            for (let c = col; c < col + ancho; c++) {
                if (ocupado.has(clave(f, c))) return false
            }
        }
        return true
    }

    function ocupar(fila, col, ancho, alto) {
        for (let f = fila; f < fila + alto; f++) {
            for (let c = col; c < col + ancho; c++) ocupado.add(clave(f, c))
        }
    }

    // Marca una celda como no rellenable para que primerHueco avance en la
    // siguiente iteración cuando ninguna card pendiente encaja ahí.
    function marcarNoRellenable(fila, col) {
        ocupado.add(clave(fila, col))
    }

    function primerHueco() {
        let fila = 0
        let col = 0
        while (true) {
            while (col < totalColumnas && ocupado.has(clave(fila, col))) col++
            if (col < totalColumnas) return { fila, col }
            fila++
            col = 0
        }
    }

    const pendientes = [...cards]
    const resultado = []

    // Patrimonio siempre primero, en la esquina superior izquierda.
    const indicePatrimonio = pendientes.indexOf("patrimonio")
    if (indicePatrimonio >= 0) {
        pendientes.splice(indicePatrimonio, 1)
        const { ancho, alto } = medidas("patrimonio")
        ocupar(0, 0, ancho, alto)
        resultado.push({ id: "patrimonio", col: 0, row: 0, ancho, alto })
    }

    // Posiciones elegidas por el usuario: se intentan antes del empaquetado
    // denso. La card recién movida va primero para quedarse con su celda si
    // otra preferencia apunta al mismo sitio; las que no caben caen al reparto
    // normal, así que nunca se pierde una card.
    const preferidas = opciones.posiciones || {}
    const prioridad = opciones.prioridad || null
    const candidatos = prioridad && pendientes.includes(prioridad)
        ? [prioridad, ...pendientes.filter(id => id !== prioridad)]
        : [...pendientes]

    for (const id of candidatos) {
        const posicion = preferidas[id]
        if (!posicion) continue
        const fila = Math.floor(Number(posicion.row))
        const col = Math.floor(Number(posicion.col))
        if (!Number.isFinite(fila) || !Number.isFinite(col) || fila < 0 || col < 0) continue
        const { ancho, alto } = medidas(id)
        if (!cabe(fila, col, ancho, alto)) continue
        ocupar(fila, col, ancho, alto)
        resultado.push({ id, col, row: fila, ancho, alto })
        pendientes.splice(pendientes.indexOf(id), 1)
    }

    let iteraciones = 0
    while (pendientes.length > 0 && iteraciones < MAX_ITERACIONES) {
        iteraciones++
        const { fila, col } = primerHueco()

        // Ancho libre contiguo en la fila del hueco: sirve para preferir la
        // card que rellena exactamente el hueco antes que una más estrecha.
        let anchoLibre = 0
        while (col + anchoLibre < totalColumnas && !ocupado.has(clave(fila, col + anchoLibre))) {
            anchoLibre++
        }

        let elegido = -1
        for (let i = 0; i < pendientes.length; i++) {
            const { ancho, alto } = medidas(pendientes[i])
            if (!cabe(fila, col, ancho, alto)) continue
            const exacto = ancho === anchoLibre
            if (elegido === -1) {
                elegido = i
                continue
            }
            const actual = medidas(pendientes[elegido])
            const actualExacto = actual.ancho === anchoLibre
            // Prioridad: tamaño exacto → orden (ya implícito por el recorrido).
            if (exacto && !actualExacto) elegido = i
        }

        if (elegido === -1) {
            marcarNoRellenable(fila, col)
            continue
        }

        const id = pendientes.splice(elegido, 1)[0]
        const { ancho, alto } = medidas(id)
        ocupar(fila, col, ancho, alto)
        resultado.push({ id, col, row: fila, ancho, alto })
    }

    return resultado
}

/**
 * Genera el HTML de toggle-group(s) para las dimensiones de una card.
 * - Y3 (ancho fijo 1, alto 1-3): un toggle-group de alto [1][2][3]
 * - Y2 (ancho fijo 1, alto 1-2): un toggle-group de alto [1][2]
 * - X2Y2 (gráfico): dos toggle-groups, ancho [1][2] y alto [1][2]
 * - 1x1 fijo: no se muestra toggle (dimensión inmutable)
 *
 * @param {string} cardId
 * @param {number} anchoActual
 * @param {number} altoActual
 * @param {Object} catalogo entrada de DASHBOARD_DIMENSIONES
 * @returns {string} HTML con uno o dos <div class="toggle-group">
 */
function generarToggleGroupDimensiones(cardId, anchoActual, altoActual, catalogo) {
    const rangoAncho = catalogo && catalogo.anchoMin !== catalogo.anchoMax
        ? Array.from({ length: catalogo.anchoMax - catalogo.anchoMin + 1 }, (_, i) => catalogo.anchoMin + i)
        : null
    const rangoAlto = catalogo && catalogo.altoMin !== catalogo.altoMax
        ? Array.from({ length: catalogo.altoMax - catalogo.altoMin + 1 }, (_, i) => catalogo.altoMin + i)
        : null

    let html = ""

    // Renderiza un toggle-group por eje que tenga rango variable. El gráfico
    // permite ambos ejes (1x1, 2x1, 1x2, 2x2); el resto solo uno.
    if (rangoAncho) {
        html += `<div class="toggle-group" data-dimensione="ancho" data-card="${cardId}" role="group" aria-label="Ancho de ${cardId}">`
        for (const v of rangoAncho) {
            html += `<span class="toggle-option${v === anchoActual ? " active" : ""}" data-valor="${v}">${v}</span>`
        }
        html += "</div>"
    }
    if (rangoAlto) {
        html += `<div class="toggle-group" data-dimensione="alto" data-card="${cardId}" role="group" aria-label="Alto de ${cardId}">`
        for (const v of rangoAlto) {
            html += `<span class="toggle-option${v === altoActual ? " active" : ""}" data-valor="${v}">${v}</span>`
        }
        html += "</div>"
    }

    return html
}

// ============================================
// CARDS INSTANCIADAS (cuenta / activo)
// ============================================
// A diferencia del catálogo fijo, estas cards no son un id único del catálogo:
// son una instancia por entidad, con id "cuenta:<cuentaId>" o
// "activo:<activoId>". El usuario las elige una a una desde el selector
// ("Añadir/quitar cards") y se guardan en las mismas listas de preferencias
// que el resto, así que sobreviven a recargas y se reordenan igual.

const PREFIJO_CARD_CUENTA = "cuenta:"
const PREFIJO_CARD_ACTIVO = "activo:"
const REGEX_CARD_INSTANCIA = /^(cuenta|activo):[A-Za-z0-9_-]{1,128}$/

const ETIQUETAS_TIPO_CUENTA = {
    banco: "Banco",
    efectivo: "Efectivo",
    broker: "Broker",
    exchange: "Exchange",
    plazo: "Depósito a plazo",
    debito: "Tarjeta de débito",
    credito: "Tarjeta de crédito"
}

const ETIQUETAS_TIPO_ACTIVO = {
    accion: "Acción",
    etf: "ETF",
    crypto: "Cripto",
    bono: "Bono",
    otros: "Otros"
}

function esCardInstancia(id) {
    return typeof id === "string" && REGEX_CARD_INSTANCIA.test(id)
}

function idCardCuenta(cuentaId) {
    return `${PREFIJO_CARD_CUENTA}${cuentaId}`
}

function idCardActivo(activoId) {
    return `${PREFIJO_CARD_ACTIVO}${activoId}`
}

function entidadDeCardInstancia(id) {
    const [tipo, entidadId] = String(id).split(":")
    return { tipo, entidadId }
}

let cardsVisiblesDashboard = [...DEFAULT_CARDS_VISIBLES]
let cardsOrdenDashboard = [...DEFAULT_CARDS_ORDEN]
let modoEdicionDashboard = false
let cambiosPendientesDashboard = false
let eventosEdicionDashboardListos = false

function normalizarCardsVisibles(valor) {
    if (!Array.isArray(valor)) return [...DEFAULT_CARDS_VISIBLES]
    const idsConocidos = new Set(DASHBOARD_CARDS.map(card => card.id))
    const filtrado = [...new Set(valor.filter(id => id !== "patrimonio" && (idsConocidos.has(id) || esCardInstancia(id))))]
    // Si el array filtrado queda vacío (p. ej. preferencias sin cards guardadas),
    // se usa el catálogo por defecto para que el dashboard no quede vacío.
    return filtrado.length > 0 ? filtrado : [...DEFAULT_CARDS_VISIBLES]
}

function normalizarCardsOrden(valor) {
    if (!Array.isArray(valor)) return [...DEFAULT_CARDS_ORDEN]
    const idsConocidos = new Set(DEFAULT_CARDS_ORDEN)
    const validos = [...new Set(valor.filter(id => idsConocidos.has(id) || esCardInstancia(id)))]
    return [...validos, ...DEFAULT_CARDS_ORDEN.filter(id => !validos.includes(id))]
}

// Clampa las dimensiones guardadas del usuario contra el catálogo permitido
// (DASHBOARD_DIMENSIONES). Solo afecta al valor aplicado en memoria: nunca
// modifica la preferencia guardada en Firestore.
// Acepta el formato actual {columnas, filas} y el antiguo {ancho, alto}: leer
// solo el actual descartaba el alto guardado y lo dejaba en el valor por
// defecto (Patrimonio volvía a alto 1 aunque estuviera guardado en 3).
function clampDimensionesDashboard(dimensiones) {
    if (!dimensiones || typeof dimensiones !== "object") return {}
    const aNumero = (valor, porDefecto) => {
        if (valor === null || valor === undefined || valor === "") return porDefecto
        const numero = Number(valor)
        return Number.isFinite(numero) ? numero : porDefecto
    }
    // Instancias cuenta: y activo: son 1×1 y no redimensionables
    const esInstancia = id => id && (id.startsWith("cuenta:") || id.startsWith("activo:"))
    const resultado = {}
    for (const [id, valor] of Object.entries(dimensiones)) {
        if (esInstancia(id)) {
            // Forzar 1×1 para instancias, sin permitir redimensionar
            resultado[id] = { columnas: 1, filas: 1 }
            continue
        }
        const catalogo = DASHBOARD_DIMENSIONES[id]
        if (!catalogo) {
            resultado[id] = valor
            continue
        }
        const columnas = aNumero(valor?.columnas ?? valor?.ancho, catalogo.anchoDefault)
        const filas = aNumero(valor?.filas ?? valor?.alto, catalogo.altoDefault)
        resultado[id] = {
            columnas: Math.min(Math.max(columnas, catalogo.anchoMin), catalogo.anchoMax),
            filas: Math.min(Math.max(filas, catalogo.altoMin), catalogo.altoMax)
        }
    }
    return resultado
}

// ============================================
// FORMATADOR NUMÉRICO DEL DASHBOARD
// ============================================
// Separa miles con espacio y usa coma decimal (ej. "12 500,00").
// Respeta el formato de divisa del usuario (símbolo o código) definido en
// DivisaServicio.js. Es exclusivo de la presentación del dashboard: no afecta
// a otras pantallas ni a los cálculos financieros.
function formatearMontoDashboard(monto, divisa = null) {
    const importe = Number(monto).toFixed(2)
    const [entera, decimal] = importe.split(".")
    const enteraConSeparador = entera.replace(/\B(?=(\d{3})+(?!\d))/g, " ")
    const importeFormateado = `${enteraConSeparador},${decimal}`
    if (getFormatoDivisa() === "codigo") {
        return `${importeFormateado} ${presentarDivisa(divisa)}`
    }
    return `${presentarDivisa(divisa)} ${importeFormateado}`
}

function configurarCardsDashboardDesdeSesion() {
    const dashboard = sesion.getPreferencias()?.dashboard
    cardsVisiblesDashboard = normalizarCardsVisibles(dashboard?.cardsVisibles)
    cardsOrdenDashboard = normalizarCardsOrden(dashboard?.orden)
    cardsDimensionesDashboard = clampDimensionesDashboard(dashboard?.dimensiones) || {}
    // Las posiciones manuales son de la sesión: al releer las preferencias el
    // reparto vuelve a mandar.
    posicionesPreferidasDashboard = {}
}

async function cargarCardsVisiblesDashboard() {
    if (!uid) return
    try {
        const preferencias = sesion.getPreferencias() || await obtenerPreferencias(uid)
        const dashboard = preferencias?.dashboard
        cardsVisiblesDashboard = normalizarCardsVisibles(dashboard?.cardsVisibles)
        cardsOrdenDashboard = normalizarCardsOrden(dashboard?.orden)
        cardsDimensionesDashboard = clampDimensionesDashboard(dashboard?.dimensiones) || {}
    } catch (error) {
        console.warn("No se pudieron cargar las cards visibles del dashboard:", error)
        cardsVisiblesDashboard = [...DEFAULT_CARDS_VISIBLES]
        cardsOrdenDashboard = [...DEFAULT_CARDS_ORDEN]
        cardsDimensionesDashboard = {}
    }
}

// Guarda una parte de las preferencias del dashboard en Firestore (con notación
// de punto) y la refleja en la sesión. Sin el reflejo en sesión, al volver a
// entrar al dashboard se leería la copia vieja (cards del catálogo y orden) y
// las cards agregadas o reordenadas desaparecerían hasta recargar.
async function guardarPreferenciasDashboard(dashboard) {
    const cambios = {}
    if (dashboard.cardsVisibles !== undefined) cambios["dashboard.cardsVisibles"] = dashboard.cardsVisibles
    if (dashboard.orden !== undefined) cambios["dashboard.orden"] = dashboard.orden
    if (dashboard.dimensiones !== undefined) cambios["dashboard.dimensiones"] = dashboard.dimensiones
    // El resaltado de patrimonio es una preferencia de raíz, no de `dashboard`.
    const nivelResalte = dashboard.resaltarPatrimonio === undefined
        ? undefined
        : normalizarNivelResalte(dashboard.resaltarPatrimonio)
    if (nivelResalte !== undefined) cambios.resaltarPatrimonio = nivelResalte

    await actualizarPreferencias(uid, cambios)
    const preferencias = sesion.getPreferencias()
    const cambiosDashboard = { ...dashboard }
    delete cambiosDashboard.resaltarPatrimonio
    sesion.setPreferencias({
        ...preferencias,
        ...(nivelResalte !== undefined ? { resaltarPatrimonio: nivelResalte } : {}),
        dashboard: {
            ...(preferencias.dashboard || {}),
            ...cambiosDashboard
        }
    })
}

// ============================================
// INSTANCIAS: RESOLUCIÓN, MONTAJE Y PODA
// ============================================

// Devuelve la entidad (cuenta o posición) a la que apunta una card
// instanciada, o null si ya no existe (cuenta borrada, posición cerrada).
function entidadDeInstancia(id) {
    const { tipo, entidadId } = entidadDeCardInstancia(id)
    if (tipo === "cuenta") {
        // También las hijas son instancias propias (M6): la card del padre ya
        // no agrega a la familia.
        const cuenta = cuentas.find(item => item.id === entidadId)
        return cuenta ? { tipo, cuenta } : null
    }
    const posicion = posicionesData.find(item => item.activoId === entidadId)
    return posicion ? { tipo, posicion } : null
}

// Las instancias cuya entidad ya no existe se eliminan de las preferencias
// (una cuenta borrada no debe dejar una card fantasma en el orden). Solo
// cuando los datos ya están cargados: si no, la entidad simplemente aún no
// se conoce y se conservaría por error.
function podarInstanciasInvalidas() {
    if (!instanciasResueltas) return
    const validas = cardsVisiblesDashboard.filter(id => !esCardInstancia(id) || entidadDeInstancia(id))
    if (validas.length === cardsVisiblesDashboard.length) return

    cardsVisiblesDashboard = validas
    cardsOrdenDashboard = normalizarCardsOrden(
        cardsOrdenDashboard.filter(id => !esCardInstancia(id) || validas.includes(id))
    )

    guardarPreferenciasDashboard({
        cardsVisibles: cardsVisiblesDashboard,
        orden: cardsOrdenDashboard
    }).catch(error => console.warn("No se pudo limpiar una card de cuenta/activo:", error))
}

// Crea el nodo de las cards instanciadas que falten y retira las que ya no
// apliquen. Se llama tras cargar los datos y al cambiar la selección; el
// grid CSS coloca las tarjetas automáticamente.
function montarCardsInstanciadas() {
    const grid = document.querySelector(".dashboard")
    if (!grid) return

    podarInstanciasInvalidas()

    const requeridas = cardsVisiblesDashboard.filter(esCardInstancia)
    const montadas = new Map()
    grid.querySelectorAll("[data-dashboard-card]").forEach(card => {
        const id = card.dataset.dashboardCard
        if (esCardInstancia(id)) montadas.set(id, card)
    })

    requeridas.forEach(id => {
        if (montadas.has(id)) return
        const nodo = construirCardInstancia(id)
        if (!(nodo instanceof Element)) return
        agregarBotonesAccionCard(nodo, id)
        // Animación de entrada: aparece con fade + translateY.
        nodo.classList.add("dashboard-card-entra")
        // Insertar esqueletos en los contenedores de la card instanciada
        // para que se vea algo mientras llegan los datos reales.
        insertarEsqueletosCardInstancia(nodo, id)
        grid.appendChild(nodo)
        enlazarCardInstancia(nodo, id)
        montadas.set(id, nodo)
    })

    requeridas.forEach(id => {
        const card = montadas.get(id)
        if (card) pintarCardInstancia(id, card)
    })

    montadas.forEach((card, id) => {
        if (card && !requeridas.includes(id)) card.remove()
    })

    // Las instancias se añaden después del render de las cards fijas.
    aplicarPosicionesDashboard()
}

// Inserta esqueletos en los huecos de una card instanciada (cuenta:/activo:)
// mientras se cargan sus datos reales.
function insertarEsqueletosCardInstancia(card, id) {
    const { tipo } = entidadDeCardInstancia(id)
    const prefijo = tipo === "cuenta" ? `cuenta-card-${id.split(":")[1]}` : `activo-card-${id.split(":")[1]}`

    // Valor principal
    const valorEl = card.querySelector(`#${prefijo}-valor`)
    if (valorEl) valorEl.replaceChildren(esqueletoTexto("skeleton-value"))

    // Detalle/subtítulo
    const detalleEl = card.querySelector(`#${prefijo}-detalle`)
    if (detalleEl) detalleEl.replaceChildren(esqueletoTexto())

    // Datos extra (fila inferior)
    const datosEl = card.querySelector(`#${prefijo}-datos`)
    if (datosEl) datosEl.replaceChildren(esqueletoFilas(1))

    // Estado/badge (para cuentas de crédito)
    const estadoEl = card.querySelector(`#${prefijo}-estado`)
    if (estadoEl) estadoEl.replaceChildren(esqueletoTexto("skeleton-badge"))

    // Barra de progreso (crédito)
    const barraEl = card.querySelector(`#${prefijo}-barra`)
    if (barraEl) {
        barraEl.style.setProperty("--barra-ancho", "0%")
        barraEl.className = "barra-progreso normal"
    }
    const porcentajeEl = card.querySelector(`#${prefijo}-porcentaje`)
    if (porcentajeEl) porcentajeEl.replaceChildren(esqueletoTexto("skeleton-badge"))

    // Nombre del activo
    const nombreEl = card.querySelector(`#${prefijo}-nombre`)
    if (nombreEl) nombreEl.replaceChildren(esqueletoTexto("skeleton-line skeleton-line-wide"))
}

// Añade los mismos controles de edición que llevan las cards fijas.
function agregarBotonesAccionCard(card, id) {
    if (card.querySelector(".card-acciones-edicion")) return

    const controles = document.createElement("div")
    controles.className = "card-acciones-edicion"
    const botones = [
        { clase: "btn-mover-card", accion: "arrastrar", titulo: "Mover card", aria: "Mover card", icono: "grip" },
        { clase: "btn-subir-card", accion: "subir", titulo: "Subir card", aria: "Subir card", icono: "chevron-up", id },
        { clase: "btn-bajar-card", accion: "bajar", titulo: "Bajar card", aria: "Bajar card", icono: "chevron-down", id },
        { clase: "btn-eliminar-card", accion: "eliminar", titulo: "Eliminar card del dashboard", aria: "Eliminar card", icono: "minus", id }
    ]

    botones.forEach(config => {
        const boton = document.createElement("button")
        boton.type = "button"
        boton.className = `card-accion-btn ${config.clase}`
        boton.dataset.accion = config.accion
        boton.title = config.titulo
        boton.setAttribute("aria-label", config.aria)
        if (config.id) boton.dataset.id = config.id
        const svg = iconoNodo(config.icono, 16)
        if (svg) boton.appendChild(svg)
        controles.appendChild(boton)
    })

    card.appendChild(controles)
}

function construirCardInstancia(id) {
    const entidad = entidadDeInstancia(id)
    if (!entidad) return null
    const fragmento = entidad.tipo === "cuenta"
        ? plantillaCardCuenta(entidad.cuenta)
        : plantillaCardActivo(entidad.posicion)
    return fragmento?.firstElementChild || null
}

function cantidadDeActivo(valor) {
    const numero = Number(valor)
    if (!Number.isFinite(numero)) return "0"
    return Math.abs(numero) >= 1000
        ? numero.toLocaleString("es-PE", { maximumFractionDigits: 2 })
        : String(Number(numero.toFixed(4)))
}

function filaDato(etiqueta, valor) {
    if (!valor) return null
    return contenidoDesdeTemplate("tpl-card-dato", { valores: { label: etiqueta, valor } })
}

// Card de una cuenta. No lista movimientos ni cantidades de operación: solo
// el estado del saldo. En tarjetas de crédito cambia por completo (línea de
// crédito, uso, ciclo de facturación y anualidad).
function plantillaCardCuenta(cuenta) {
    const esCredito = cuenta.tipo === "credito"
    const prefijo = `cuenta-card-${cuenta.id}`
    const etiqueta = ETIQUETAS_TIPO_CUENTA[cuenta.tipo] || "Cuenta"

    const uso = esCredito
        ? contenidoDesdeTemplate("tpl-dashboard-card-uso", {
            valores: {
                "barra@id": `${prefijo}-barra`,
                "porcentaje@id": `${prefijo}-porcentaje`
            }
        })
        : null

    return contenidoDesdeTemplate("tpl-dashboard-card-cuenta", {
        valores: {
            "card@id": `card-${prefijo}`,
            "card@data-dashboard-card": idCardCuenta(cuenta.id),
            "card@class": `glass card card-navegable card-cuenta${esCredito ? " card-cuenta-credito" : ""}`,
            "card@aria-label": cuenta.nombre || etiqueta,
            "titulo": etiqueta,
            "estado@id": `${prefijo}-estado`,
            "valor@id": `${prefijo}-valor`,
            "detalle@id": `${prefijo}-detalle`,
            "datos@id": `${prefijo}-datos`
        },
        html: {
            uso
        }
    })
}

// Card de un activo con posición abierta: valor, resultado y desglose de la
// posición (cantidad, precio promedio y último precio).
function plantillaCardActivo(posicion) {
    const prefijo = `activo-card-${posicion.activoId}`

    return contenidoDesdeTemplate("tpl-dashboard-card-activo", {
        valores: {
            "card@id": `card-${prefijo}`,
            "card@data-dashboard-card": idCardActivo(posicion.activoId),
            "nombre@id": `${prefijo}-nombre`,
            "estado@id": `${prefijo}-estado`,
            "valor@id": `${prefijo}-valor`,
            "detalle@id": `${prefijo}-detalle`,
            "datos@id": `${prefijo}-datos`
        }
    })
}

function pintarCardInstancia(id, card) {
    const entidad = entidadDeInstancia(id)
    if (!entidad) {
        card.remove()
        return
    }
    if (entidad.tipo === "cuenta") pintarCardCuenta(entidad.cuenta, card)
    else pintarCardActivo(entidad.posicion, card)
}

function pintarCardCuenta(cuenta, card) {
    const prefijo = `cuenta-card-${cuenta.id}`
    const valorEl = card.querySelector(`#${prefijo}-valor`)
    const detalleEl = card.querySelector(`#${prefijo}-detalle`)
    const estadoEl = card.querySelector(`#${prefijo}-estado`)
    const datosEl = card.querySelector(`#${prefijo}-datos`)
    if (!valorEl || !detalleEl) return

    card.setAttribute("title", `Ver ${cuenta.nombre || "cuenta"}`)
    const moneda = String(cuenta.moneda || cuenta.divisa || "pen").toLowerCase()
    if (cuenta.tipo === "credito") {
        const uso = nivelUsoDe(cuenta)
        const ciclo = estadoCicloDe(cuenta, movimientosCompletosData)

        valorEl.textContent = formatearMontoDashboard(uso.deuda, moneda)
        valorEl.classList.remove("positive", "negative")
        if (uso.deuda > 0) valorEl.classList.add("negative")

        if (detalleEl) {
            detalleEl.textContent = uso.limite > 0
                ? `De ${formatearMontoDashboard(uso.limite, moneda)}`
                : "Sin línea de crédito definida"
        }

        if (estadoEl) {
            // `.badge` fija display:inline-flex y gana a [hidden], así que una
            // pastilla vacía seguía viéndose como barra gris junto al título.
            estadoEl.remove()
        }

        const barraEl = card.querySelector(`#${prefijo}-barra`)
        if (barraEl) {
            barraEl.style.setProperty("--barra-ancho", `${Math.min(100, uso.porcentaje).toFixed(1)}%`)
            barraEl.className = "barra-progreso " + uso.nivel
        }
        const porcentajeEl = card.querySelector(`#${prefijo}-porcentaje`)
        if (porcentajeEl) {
            porcentajeEl.textContent = uso.limite > 0 ? `${uso.porcentaje.toFixed(0)}%` : "—"
            porcentajeEl.className = `card-uso-pct ${uso.nivel}`
        }

        if (datosEl) {
            // Solo 1 fila: lo más relevante para crédito = "Por pagar"
            const porPagar = ciclo.pagadoCompleto
                ? "Estado de cuenta pagado"
                : ciclo.restante > 0
                    ? formatearMontoDashboard(ciclo.restante, moneda)
                    : "Sin saldo pendiente"
            datosEl.replaceChildren(filaDato("Por pagar", porPagar))
        }
        return
    }

    // El saldo de una cuenta con subcuentas es su saldo propio (no el familiar
    // agregado): al aplicar M6 las hijas son cards independientes y sumar la
    // familia duplicaría el conteo.
    const saldo = Number(cuenta.saldoInicial) || 0
    valorEl.textContent = formatearMontoDashboard(saldo, moneda)
    valorEl.classList.remove("positive", "negative")
    if (saldo > 0) valorEl.classList.add("positive")
    else if (saldo < 0) valorEl.classList.add("negative")

    if (detalleEl) {
        const monedaDistinta = moneda !== divisaActual
        const nHijas = tieneHijas(cuenta, cuentas) ? hijasDe(cuenta, cuentas).length : 0
        const nSub = esAbstracta(cuenta) ? nHijas : nHijas + 1
        const etiqueta = nHijas > 0 ? `${nSub} subcuentas · saldo disponible` : "Saldo disponible"
        detalleEl.textContent = monedaDistinta
            ? `${etiqueta} · ${formatearMontoDashboard(convertirMonto(saldo, moneda, divisaActual), divisaActual)}`
            : etiqueta
    }

    if (estadoEl) {
        // En una cuenta no crédito el badge queda libre: el estado
        // (activa/archivada) no se muestra. Las archivadas ya ni siquiera
        // llegan aquí, y "activa" es el estado por defecto: solo añadiría ruido.
        // Se quita del DOM: vacío seguía dibujando la pastilla gris.
        estadoEl.remove()
    }

    if (datosEl) {
        // Solo 1 fila: divisa (o fecha si es PEN)
        const esPEN = moneda === "pen"
        datosEl.replaceChildren(filaDato(esPEN ? "Alta" : "Divisa", esPEN
            ? (cuenta.fechaCreacion ? formatearFecha(cuenta.fechaCreacion) : "")
            : presentarDivisa(moneda)))
    }
}

function pintarCardActivo(posicion, card) {
    const activo = posicion.activo || {}
    const prefijo = `activo-card-${posicion.activoId}`
    const nombreEl = card.querySelector(`#${prefijo}-nombre`)
    const estadoEl = card.querySelector(`#${prefijo}-estado`)
    const valorEl = card.querySelector(`#${prefijo}-valor`)
    const detalleEl = card.querySelector(`#${prefijo}-detalle`)
    const datosEl = card.querySelector(`#${prefijo}-datos`)
    if (!valorEl || !detalleEl) return

    const cantidad = Number(posicion.cantidad) || 0
    const precioPromedio = Number(posicion.precioPromedio) || 0
    const ultimoPrecio = Number(activo.ultimoPrecio) || 0
    const valorTotal = cantidad * ultimoPrecio
    const ganancia = (ultimoPrecio - precioPromedio) * cantidad
    const rendimiento = precioPromedio > 0 ? (ultimoPrecio / precioPromedio - 1) * 100 : 0
    const divisa = String(posicion.divisa || "usd").toLowerCase()
    // Sin precio vigente (o sin precio de entrada) no hay nada que valorar:
    // mostrar un -100% inventado sería peor que no mostrar resultado.
    const sinPrecio = ultimoPrecio <= 0 || precioPromedio <= 0

    card.setAttribute("title", `Ver ${activo.nombre || activo.simbolo || "activo"}`)
    if (nombreEl) nombreEl.textContent = activo.nombre || activo.simbolo || "Activo"
    if (estadoEl) estadoEl.textContent = activo.simbolo || ETIQUETAS_TIPO_ACTIVO[activo.tipo] || "Activo"

    valorEl.classList.remove("positive", "negative")

    if (sinPrecio) {
        valorEl.textContent = formatearMontoDashboard(0, divisaActual)
        detalleEl.textContent = "Sin precio para valorar"
    } else {
        valorEl.textContent = formatearMontoDashboard(convertirMonto(valorTotal, divisa, divisaActual), divisaActual)
        const signo = ganancia >= 0 ? "+" : ""
        detalleEl.textContent = `${signo}${formatearMontoDashboard(convertirMonto(ganancia, divisa, divisaActual), divisaActual)} · ${rendimiento >= 0 ? "+" : ""}${rendimiento.toFixed(1)}%`
        if (ganancia > 0) valorEl.classList.add("positive")
        else if (ganancia < 0) valorEl.classList.add("negative")
    }

    if (datosEl) {
        datosEl.replaceChildren(...[
            filaDato("Cantidad", `${cantidadDeActivo(cantidad)} ${activo.simbolo || ""}`.trim()),
            filaDato("Precio", `${formatearMontoDashboard(ultimoPrecio, divisa)} · prom. ${formatearMontoDashboard(precioPromedio, divisa)}`),
            filaDato("Tipo", ETIQUETAS_TIPO_ACTIVO[activo.tipo] || "")
        ].filter(Boolean))
    }
}

// Navegación de las cards instanciadas: la de cuenta aterriza en /cuentas con
// esa cuenta seleccionada; la de activo, en /inversiones.
function enlazarCardInstancia(card, id) {
    const ir = async () => {
        if (modoEdicionDashboard) return
        const entidad = entidadDeInstancia(id)
        if (!entidad) return
        if (entidad.tipo === "cuenta") {
            const { seleccionarCuentaPorId } = await import("./cuentas.js")
            seleccionarCuentaPorId(entidad.cuenta.id)
            navigateTo("/cuentas")
            return
        }
        navigateTo("/inversiones")
    }

    card.addEventListener("click", ir)
    card.addEventListener("keydown", evento => {
        if (evento.key === "Enter" || evento.key === " ") {
            evento.preventDefault()
            ir()
        }
    })

}

// Columnas del grid y estado del arrastre, compartidos por el observer y por
// SortableJS: durante el arrastre no se recalculan posiciones.
let columnasActuales = 0
let arrastrando = false
// Escape durante el arrastre: onEnd lo lee para restaurar sin guardar.
let arrastreCanceladoDashboard = false
let resizeObserverDashboard = null
let gridObservado = null

// Ids en el orden en que deben pintarse: patrimonio primero y el resto según
// cardsOrdenDashboard, filtrado por las visibles.
function ordenVisibleDashboard(grid) {
    const visibles = cardsVisiblesDashboard.length > 0
        ? cardsVisiblesDashboard
        : [...DEFAULT_CARDS_VISIBLES.filter(id => id !== "patrimonio")]
    const ordenPreferido = ["patrimonio", ...cardsOrdenDashboard.filter(id => id !== "patrimonio" && visibles.includes(id))]
    if (!grid) return ordenPreferido

    const idsEnGrid = [...grid.querySelectorAll(":scope > [data-dashboard-card]")]
        .map(card => card.dataset.dashboardCard)
    const idsPresentes = new Set(idsEnGrid)
    const orden = ordenPreferido.filter(id => idsPresentes.has(id))
    idsEnGrid.forEach(id => {
        if (!orden.includes(id)) orden.push(id)
    })
    return orden
}

// Escribe las posiciones explícitas del grid según calcularDistribucion().
// Sustituye a grid-auto-flow: dense; sin esto las cards se auto-colocan y
// quedan huecos que dense ya no rellena.
function aplicarPosicionesDashboard(prioridadId = null, posiciones = posicionesPreferidasDashboard) {
    const grid = document.querySelector(".dashboard")
    if (!grid) return []

    // Se recalcula en cada aplicación: si el primer ancho medido fue 0 px (grid
    // aún sin layout), columnasActuales quedaría en 1 y todas las cards se
    // pintarían de una columna para siempre.
    columnasActuales = calcularColumnas(grid.getBoundingClientRect().width || grid.clientWidth)

    const distribucion = calcularDistribucion(
        ordenVisibleDashboard(grid),
        cardsDimensionesDashboard,
        columnasActuales,
        DASHBOARD_DIMENSIONES,
        { posiciones, prioridad: prioridadId }
    )

    // col/row/… vienen 0-indexados de calcularDistribucion(); las líneas del
    // grid son 1-indexadas, de ahí el +1 en cada extremo. Un end = start +
    // tamaño es lo que convierte "ancho 2" / "alto 2" en un span real.
    // Todas las cards (incluido el Gráfico) se quedan con la celda asignada:
    // sobrescribir después una fila rompía el reparto y dejaba celdas
    // reservadas sin contenido, además de permitir solapamientos.
    distribucion.forEach(({ id, col, row, ancho, alto }) => {
        const card = grid.querySelector(`[data-dashboard-card="${CSS.escape(id)}"]`)
        if (!card) return
        card.style.gridColumnStart = String(col + 1)
        card.style.gridColumnEnd = String(col + ancho + 1)
        card.style.gridRowStart = String(row + 1)
        card.style.gridRowEnd = String(row + alto + 1)
    })

    // Las preferencias de cards que ya no están en el grid (ocultas o
    // eliminadas) no deben reaparecer si vuelven a mostrarse. El reparto en
    // vivo pasa una copia, así que solo se limpia el objeto real.
    if (posiciones === posicionesPreferidasDashboard) {
        const colocadas = new Set(distribucion.map(card => card.id))
        for (const id of Object.keys(posicionesPreferidasDashboard)) {
            if (!colocadas.has(id)) delete posicionesPreferidasDashboard[id]
        }
    }

    return distribucion
}

// FLIP: mide las cards antes de repartir y anima la diferencia. Sin esto las
// cards saltan de celda en vez de deslizarse al hueco nuevo.
function animarRepartoDashboard(grid, antes, idSinAnimar = null) {
    if (!antes.size || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return
    grid.querySelectorAll(":scope > [data-dashboard-card]").forEach(card => {
        if (card.dataset.dashboardCard === idSinAnimar) return
        const desde = antes.get(card)
        if (!desde) return
        const hasta = card.getBoundingClientRect()
        const dx = desde.left - hasta.left
        const dy = desde.top - hasta.top
        if (!dx && !dy) return
        card.animate(
            [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "translate(0, 0)" }],
            { duration: 180, easing: "ease" }
        )
    })
}

// Reparte con `posiciones` y anima el movimiento resultante. `idSinAnimar` es
// la card arrastrada: su hueco debe seguir al puntero sin transición.
function repartirDashboard(prioridadId = null, posiciones = posicionesPreferidasDashboard, idSinAnimar = null) {
    const grid = document.querySelector(".dashboard")
    if (!grid) return []

    const antes = new Map()
    grid.querySelectorAll(":scope > [data-dashboard-card]").forEach(card => {
        antes.set(card, card.getBoundingClientRect())
    })

    const distribucion = aplicarPosicionesDashboard(prioridadId, posiciones)
    animarRepartoDashboard(grid, antes, idSinAnimar)
    return distribucion
}

// Mantiene columnasActuales sincronizado con el ancho real del grid. El
// cálculo replica `repeat(auto-fill, minmax(260px, 1fr))` del CSS.
function observarAnchoDashboard() {
    const grid = document.querySelector(".dashboard")
    if (!grid) return

    if (gridObservado !== grid) {
        resizeObserverDashboard?.disconnect()
        gridObservado = grid
        resizeObserverDashboard = new ResizeObserver(entradas => {
            // Durante el arrastre el grid cambia de tamaño: recalcular aquí
            // haría saltar las cards bajo el cursor.
            if (arrastrando) return
            actualizarColumnasDashboard(entradas[0]?.contentRect?.width ?? grid.clientWidth)
        })
        resizeObserverDashboard.observe(grid)
    }

    actualizarColumnasDashboard(grid.getBoundingClientRect().width || grid.clientWidth)
}

function actualizarColumnasDashboard(ancho) {
    const columnas = calcularColumnas(ancho)
    if (columnas === columnasActuales) return
    columnasActuales = columnas
    aplicarPosicionesDashboard()
}

function reordenarDashboard(prioridadId = null) {
    const grid = document.querySelector(".dashboard")
    if (!grid) return

    const contenedorScroll = document.getElementById("app-content")
    const scrollAntes = contenedorScroll?.scrollTop ?? 0

    // patrimonio siempre va primero y es fija
    const orden = ["patrimonio", ...cardsOrdenDashboard.filter(id => id !== "patrimonio")]

    const cards = new Map()
    grid.querySelectorAll(":scope > [data-dashboard-card]").forEach(card => {
        cards.set(card.dataset.dashboardCard, card)
    })

    const fragmento = document.createDocumentFragment()
    orden.forEach(id => {
        const card = cards.get(id)
        if (card) {
            fragmento.appendChild(card)
            cards.delete(card.dataset.dashboardCard)
        }
    })
    // Tarjetas no listadas en `orden` van al final, nunca se quedan delante
    cards.forEach(card => fragmento.appendChild(card))
    grid.appendChild(fragmento)

    // Restaurar scroll para que no salte tras reordenar las cards
    if (contenedorScroll) contenedorScroll.scrollTop = scrollAntes

    observarAnchoDashboard()
    aplicarPosicionesDashboard(prioridadId)
}

// ============================================
// SCROLL FADE DE LAS LISTAS DEL DASHBOARD
// ============================================
// Las listas con `.scroll-fade` muestran un degradado en el borde que tiene
// contenido oculto (arriba y/o abajo). El degradado se controla con las
// clases .scroll-fade-top / .scroll-fade-bottom de navegacion.css, que ajustan
// las variables --scroll-fade-top / --scroll-fade-bottom de la máscara. Cuando
// no hay contenido oculto en ningún lado no se aplica ninguna clase y la
// máscara base queda opaca: sin fade visible.

function actualizarScrollFade(contenedor) {
    if (!(contenedor instanceof HTMLElement)) return
    const scrollTop = contenedor.scrollTop
    const scrollHeight = contenedor.scrollHeight
    const clientHeight = contenedor.clientHeight
    const ocultoArriba = scrollTop > 0
    const ocultoAbajo = scrollTop + clientHeight < scrollHeight - 1
    contenedor.classList.toggle("scroll-fade-top", ocultoArriba)
    contenedor.classList.toggle("scroll-fade-bottom", ocultoAbajo)
}

function configurarScrollFade() {
    // Se ejecuta tras cada render: los nodos se recrean al navegar de página,
    // así que el atributo de datos evita volver a enganchar listeners a un
    // contenedor que ya los tiene (p. ej. recarga de datos sin render).
    document.querySelectorAll(".scroll-fade").forEach(contenedor => {
        if (contenedor.dataset.scrollFadeListo === "1") return
        contenedor.dataset.scrollFadeListo = "1"
        let solicitud = null
        contenedor.addEventListener("scroll", () => {
            if (solicitud) return
            solicitud = requestAnimationFrame(() => {
                solicitud = null
                actualizarScrollFade(contenedor)
            })
        }, { passive: true })
        actualizarScrollFade(contenedor)
    })
}

// ============================================
// SCROLL FADE DEL CONJUNTO DEL DASHBOARD (main)
// ============================================
// Cuando el dashboard supera la altura del viewport, #app-content scrollea
// internamente. El degradado aparece en el borde que tenga contenido oculto
// (arriba y/o abajo), controlado con .scroll-fade-top / .scroll-fade-bottom.

function actualizarScrollFadeApp() {
    const app = document.getElementById("app-content")
    if (!(app instanceof HTMLElement)) return
    const { scrollTop, scrollHeight, clientHeight } = app
    const ocultoArriba = scrollTop > 0
    const ocultoAbajo = scrollTop + clientHeight < scrollHeight - 1
    app.classList.toggle("scroll-fade-top", ocultoArriba)
    app.classList.toggle("scroll-fade-bottom", ocultoAbajo)
}

function configurarScrollFadeApp() {
    const app = document.getElementById("app-content")
    if (!app || app.dataset.scrollFadeApp === "1") return
    app.dataset.scrollFadeApp = "1"
    app.classList.add("scroll-fade")
    let solicitud = null
    app.addEventListener("scroll", () => {
        if (solicitud) return
        solicitud = requestAnimationFrame(() => {
            solicitud = null
            actualizarScrollFadeApp()
        })
    }, { passive: true })
    actualizarScrollFadeApp()
}

// ============================================
// ARRASTRAR Y SOLTAR CON SORTABLEJS
// ============================================
// SortableJS gestiona el inicio y el fin del arrastre sobre el grid de celdas
// uniformes, con auto-scroll y soporte táctil. El reparto de celdas lo decide
// la app: mientras se arrastra se previsualiza en vivo y al soltar (onEnd) se
// persiste el orden resultante en `cardsOrdenDashboard` y Firestore.

let sortableDashboard = null

// Celda (0-indexada) que ocupa hoy la card: el DOM manda porque refleja el
// último reparto; la preferencia es el respaldo cuando aún no hay estilos.
function celdaCardDashboard(id, card) {
    const filaDom = Number(card?.style?.gridRowStart)
    const colDom = Number(card?.style?.gridColumnStart)
    if (filaDom > 0 && colDom > 0) return { row: filaDom - 1, col: colDom - 1 }
    const preferida = posicionesPreferidasDashboard[id]
    return preferida ? { row: preferida.row, col: preferida.col } : null
}

// Celda (0-indexada) que queda bajo el puntero. Se mide el grid real porque las
// columnas son auto-fill: solo el navegador sabe cuántas hay y cuánto miden.
function celdaEnPuntoDashboard(x, y) {
    const grid = document.querySelector(".dashboard")
    if (!grid || !Number.isFinite(x) || !Number.isFinite(y)) return null
    const caja = grid.getBoundingClientRect()
    const estilos = window.getComputedStyle(grid)
    const anchos = estilos.gridTemplateColumns.split(" ").filter(Boolean)
    const anchoColumna = parseFloat(anchos[0])
    const altoFila = parseFloat(estilos.gridAutoRows)
    const hueco = parseFloat(estilos.rowGap) || 0
    if (!anchos.length || !(anchoColumna > 0) || !(altoFila > 0)) return null
    const col = Math.floor((x - caja.left) / (anchoColumna + hueco))
    const row = Math.floor((y - caja.top) / (altoFila + hueco))
    if (col < 0 || col >= anchos.length || row < 0) return null
    return { row, col }
}

// Previsualización del destino: reparte el grid con la card en la celda bajo
// el puntero, así las demás se apartan en vivo. Se usa pointermove porque el
// arrastre es propio (forceFallback) y porque onMove de SortableJS no distingue
// celdas vacías.
function previsualizarDestinoDashboard(evento) {
    if (!arrastrando) return
    const grid = evento.currentTarget
    const arrastrada = grid.querySelector(":scope > .dashboard-card-ghost")
    if (!arrastrada) return
    const id = arrastrada.dataset.dashboardCard
    const celda = celdaEnPuntoDashboard(evento.clientX, evento.clientY)
    if (!celda) return
    const { ancho } = dimensionesCard(id)
    const col = Math.max(0, Math.min(celda.col, columnasActuales - ancho))
    const fila = Math.max(0, celda.row)
    // Patrimonio es fijo en la esquina: soltar encima no es un destino válido.
    const { ancho: anchoPatrimonio, alto: altoPatrimonio } = dimensionesCard("patrimonio")
    if (col < anchoPatrimonio && fila < altoPatrimonio) return
    if (celdaDestinoDashboard?.row === fila && celdaDestinoDashboard?.col === col) return
    celdaDestinoDashboard = { row: fila, col }

    // Se reparte sobre una copia: las preferencias reales solo cambian al
    // soltar. Volver a la celda de origen restaura la preferencia previa para
    // que el reparto quede exactamente como estaba.
    const posiciones = { ...posicionesPreferidasDashboard }
    const enOrigen = celdaOrigenDashboard?.row === fila && celdaOrigenDashboard?.col === col
    if (enOrigen) {
        if (preferenciaOrigenDashboard) posiciones[id] = preferenciaOrigenDashboard
        else delete posiciones[id]
    } else {
        posiciones[id] = celdaDestinoDashboard
    }
    repartirDashboard(id, posiciones, id)
}

// SortableJS no cancela el arrastre propio con Escape: se le envía el soltado
// que espera para que aborte. onEnd lee la marca y restaura sin guardar.
function cancelarArrastreDashboard(evento) {
    if (evento.key !== "Escape" || !arrastrando) return
    evento.preventDefault()
    evento.stopPropagation()
    arrastreCanceladoDashboard = true
    document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }))
}

function moverCardDashboard(id, direccion) {
    if (id === "patrimonio") return

    const grid = document.querySelector(".dashboard")
    const card = grid?.querySelector(`[data-dashboard-card="${CSS.escape(id)}"]`)
    const celda = celdaCardDashboard(id, card)
    if (!celda) return

    // Patrimonio ocupa la columna 0 desde arriba: en esa columna la primera
    // fila libre es la que queda debajo de él.
    const filaMinima = celda.col === 0 ? dimensionesCard("patrimonio").alto : 0
    const fila = celda.row + direccion
    if (fila < filaMinima) return

    posicionesPreferidasDashboard[id] = { row: fila, col: celda.col }
    cambiosPendientesDashboard = true
    reordenarDashboard(id)
}

async function quitarCardDashboard(id) {
    if (id === "patrimonio") return
    delete posicionesPreferidasDashboard[id]
    const idxVis = cardsVisiblesDashboard.indexOf(id)
    if (idxVis >= 0) cardsVisiblesDashboard.splice(idxVis, 1)
    const card = document.querySelector(`[data-dashboard-card="${CSS.escape(id)}"]`)
    if (card) {
        card.classList.add("dashboard-card-sale")
        await new Promise(resolve => setTimeout(resolve, 200))
        card.remove()
    }
    cambiosPendientesDashboard = true
    reordenarDashboard()
}

function prepararEdicionCardsDashboard() {
    document.querySelectorAll(".dashboard [data-dashboard-card]").forEach(card => {
        const id = card.dataset.dashboardCard
        if (id === "patrimonio") {
            card.draggable = false
            return
        }
        // El arrastre lo inicia SortableJS desde .btn-mover-card: es él quien
        // marca la card como draggable. Si el handle fuera el elemento
        // draggable, el navegador arrastraría solo el botón y no se vería la
        // card siguiendo al cursor.
        const controlesExistentes = card.querySelector(".card-acciones-edicion")
        if (controlesExistentes) return
        const controles = document.createElement("div")
        controles.className = "dashboard-card-edicion"
        const botones = [
            {
                clase: "handle",
                accion: "arrastrar",
                title: "Arrastrar card",
                aria: "Arrastrar card",
                icono: "grip",
                attrs: { "data-dashboard-drag-handle": "", "data-accion": "arrastrar" }
            },
            {
                clase: "mover-arriba",
                accion: "subir",
                title: "Subir card",
                aria: "Subir card",
                icono: "chevron-up",
                attrs: { "data-dashboard-mover": "", "data-accion": "subir", "data-id": id }
            },
            {
                clase: "mover-abajo",
                accion: "bajar",
                title: "Bajar card",
                aria: "Bajar card",
                icono: "chevron-down",
                attrs: { "data-dashboard-mover": "", "data-accion": "bajar", "data-id": id }
            },
            {
                clase: "eliminar",
                accion: "eliminar",
                title: "Eliminar card del dashboard",
                aria: "Eliminar card",
                icono: "minus",
                attrs: { "data-dashboard-eliminar": "", "data-accion": "eliminar", "data-id": id }
            }
        ]
        for (const b of botones) {
            const btn = document.createElement("button")
            btn.type = "button"
            btn.className = "card-accion-btn " + b.clase
            btn.title = b.title
            btn.setAttribute("aria-label", b.aria)
            for (const [k, v] of Object.entries(b.attrs)) btn.setAttribute(k, v)
            const svg = iconoNodo(b.icono, 16)
            if (svg) btn.appendChild(svg)
            controles.appendChild(btn)
        }
        card.appendChild(controles)
    })
}

function desactivarEdicionCardsDashboard() {
    document.querySelectorAll(".dashboard [data-dashboard-card]").forEach(card => {
        card.draggable = false
    })
    document.body.classList.remove("dashboard-card-dragging")
    if (sortableDashboard) {
        sortableDashboard.destroy()
        sortableDashboard = null
    }
}

function configurarEventosReordenamientoDashboard() {
    const grid = document.querySelector(".dashboard")
    if (!grid) return

    // Si SortableJS ya está inicializado, destruirlo antes de reiniciar
    if (sortableDashboard) {
        sortableDashboard.destroy()
        sortableDashboard = null
    }

    grid.addEventListener("click", (evento) => {
        const botonMover = evento.target.closest("[data-accion='subir'], [data-accion='bajar']")
        if (!modoEdicionDashboard || !botonMover) return
        evento.stopPropagation()
        const direccion = botonMover.dataset.accion === "subir" ? -1 : 1
        moverCardDashboard(botonMover.dataset.id, direccion)
    })

    grid.addEventListener("click", (evento) => {
        const boton = evento.target.closest("[data-accion='eliminar']")
        if (!modoEdicionDashboard || !boton) return
        evento.stopPropagation()
        evento.preventDefault()
        const id = boton.dataset.id
        quitarCardDashboard(id)
        cambiosPendientesDashboard = true
        mostrarNotificacion("exito", "Card eliminada del dashboard")
    })
}

// Chart.js dibuja sobre <canvas>, y cloneNode no copia el bitmap: el clon que
// sigue al puntero salía en blanco. Se replica el contenido píxel a píxel.
function copiarCanvasAlClon(original, clon) {
    const origenes = original.querySelectorAll("canvas")
    const copias = clon.querySelectorAll("canvas")
    origenes.forEach((origen, indice) => {
        const destino = copias[indice]
        if (!destino) return
        destino.width = origen.width
        destino.height = origen.height
        destino.getContext("2d")?.drawImage(origen, 0, 0)
    })
}

function inicializarSortableDashboard() {
    const grid = document.querySelector(".dashboard")
    if (!grid || sortableDashboard) return

    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches

    sortableDashboard = new Sortable(grid, {
        // El arrastre nace en cualquier zona no interactiva del cuerpo de la
        // card (y en la empuñadura). Los controles internos quedan fuera para
        // que un clic en un botón, enlace o campo no mueva la card.
        handle: null,
        filter: "button:not(.btn-mover-card), a, input, textarea, select, label, [contenteditable='true']",
        preventOnFilter: false,
        // Patrimonio no se arrastra: es fija y va siempre primero.
        draggable: "[data-dashboard-card]:not([data-dashboard-card='patrimonio'])",
        animation: reduceMotion ? 0 : 150,
        scroll: true,
        scrollSensitivity: 30,
        scrollSpeed: 10,
        disabled: !modoEdicionDashboard,
        // Arrastre propio en vez del nativo de HTML5: el nativo no permite
        // controlar el cursor (grab/grabbing) ni el aspecto de la card en mano.
        forceFallback: true,
        fallbackClass: "dashboard-card-fallback",
        // El clon se cuelga del grid (y no del body) para heredar el mismo
        // estilo de card: fondo opaco, padding y tipografía.
        fallbackOnBody: false,
        fallbackTolerance: 3,
        // El reparto lo decide aplicarPosicionesDashboard(): SortableJS no debe
        // mover nodos ni animar por su cuenta.
        onMove: () => false,
        // Única clase visual del arrastre: SortableJS la pone en la card que
        // queda en el grid. La que sigue al cursor es el clon del fallback.
        ghostClass: "dashboard-card-ghost",
        onStart: (evt) => {
            const id = evt.item.dataset.dashboardCard
            if (!modoEdicionDashboard || id === "patrimonio") {
                sortableDashboard.sort(true) // cancelar el drag
                return
            }
            // El clon copia id y atributo de la card: dentro del grid contaría
            // como una card más en el reparto. Se limpia también la opacidad
            // inline que le pone SortableJS.
            const clon = document.querySelector(".dashboard-card-fallback")
            if (clon) {
                clon.removeAttribute("id")
                clon.removeAttribute("data-dashboard-card")
                clon.style.removeProperty("opacity")
                copiarCanvasAlClon(evt.item, clon)
            }
            // Celda de origen: se compara al soltar para no guardar un
            // arrastre que acaba donde empezó.
            celdaOrigenDashboard = celdaCardDashboard(id, evt.item)
            preferenciaOrigenDashboard = posicionesPreferidasDashboard[id]
                ? { ...posicionesPreferidasDashboard[id] }
                : null
            celdaDestinoDashboard = null
            arrastreCanceladoDashboard = false
            arrastrando = true
            document.body.classList.add("dashboard-card-dragging")
            document.addEventListener("keydown", cancelarArrastreDashboard, true)
        },
        onEnd: (evt) => {
            const card = evt.item
            const idArrastrada = card.dataset.dashboardCard
            try {
                if (!modoEdicionDashboard) return

                const mismaCelda = celdaOrigenDashboard &&
                    celdaDestinoDashboard?.row === celdaOrigenDashboard.row &&
                    celdaDestinoDashboard?.col === celdaOrigenDashboard.col
                if (arrastreCanceladoDashboard || !celdaDestinoDashboard || mismaCelda) {
                    reordenarDashboard()
                    return
                }

                // La celda de destino manda sobre el orden: sin guardarla, el
                // empaquetado denso devolvía la card a su hueco anterior.
                if (idArrastrada && idArrastrada !== "patrimonio") {
                    posicionesPreferidasDashboard[idArrastrada] = celdaDestinoDashboard
                }

                // Reescribir las celdas explícitas de todas las cards.
                const distribucion = repartirDashboard(idArrastrada)

                // El DOM no se mueve durante el arrastre (onMove devuelve
                // false): el orden sale del reparto, en orden de lectura. Las
                // cards ocultas conservan su orden relativo al final.
                const visibles = distribucion
                    .filter(({ id }) => id !== "patrimonio")
                    .sort((a, b) => a.row - b.row || a.col - b.col)
                    .map(({ id }) => id)
                const ocultas = cardsOrdenDashboard.filter(id =>
                    id !== "patrimonio" && !visibles.includes(id)
                )
                cardsOrdenDashboard = [...visibles, ...ocultas]
                cambiosPendientesDashboard = true

                // Guardar en Firestore
                guardarPreferenciasDashboard({
                    orden: cardsOrdenDashboard
                }).then(() => {
                    cambiosPendientesDashboard = false
                }).catch(error => {
                    console.error("Error guardando orden del dashboard:", error)
                })
            } finally {
                celdaDestinoDashboard = null
                celdaOrigenDashboard = null
                preferenciaOrigenDashboard = null
                arrastreCanceladoDashboard = false
                document.body.classList.remove("dashboard-card-dragging")
                document.removeEventListener("keydown", cancelarArrastreDashboard, true)
                arrastrando = false
            }
        }
    })

    // El grid recibe pointermove durante todo el arrastre: de ahí sale la celda
    // de destino y el reacomodo en vivo.
    if (!grid.dataset.arrastrePreparado) {
        grid.dataset.arrastrePreparado = "1"
        grid.addEventListener("pointermove", previsualizarDestinoDashboard)
    }
}

async function manejarTeclaEdicionDashboard(evento) {
    if ((evento.key !== "Escape" && evento.key !== "Enter") || !modoEdicionDashboard) return
    if (document.querySelector(".modal-overlay")) return
    if (evento.target instanceof Element && evento.target.closest("button, a, input, select, textarea, [contenteditable='true']")) return
    evento.preventDefault()
    if (evento.key === "Enter" || cambiosPendientesDashboard) {
        await guardarYSalirEdicionDashboard()
        return
    }
    salirModoEdicionDashboard()
}

function configurarEdicionDashboard() {
    if (!eventosEdicionDashboardListos) {
        eventosEdicionDashboardListos = true
        document.addEventListener("pagina-cambiando", manejarCambioPaginaDashboard)
        document.addEventListener("keydown", manejarTeclaEdicionDashboard)
        // Delegación: render() reconstruye el innerHTML del dashboard (incluyendo
        // los botones de edición) en cada actualización, así que los listeners
        // directos se perderían. Usamos delegación en document.body para que
        // sigan funcionando aunque el nodo se reemplace.
        document.body.addEventListener("click", (evento) => {
            const abrir = evento.target.closest("#dashboard-abrir-cards")
            if (abrir) {
                activarModoEdicionDashboard()
                abrirSelectorCardsDashboard()
                return
            }
            const listo = evento.target.closest("#dashboard-listo")
            if (listo) {
                guardarYSalirEdicionDashboard()
            }
        })
    }
}

function activarModoEdicionDashboard() {
    modoEdicionDashboard = true
    cambiosPendientesDashboard = false
    document.getElementById("dashboard-edicion-bar")?.removeAttribute("hidden")
    document.querySelector(".dashboard")?.classList.add("dashboard-edicion-activo")
    configurarEventosReordenamientoDashboard()
    prepararEdicionCardsDashboard()
    inicializarSortableDashboard()
    mostrarNotificacion("info", "Modo edición del dashboard activo")
}

function salirModoEdicionDashboard(forzar = false) {
    if (!modoEdicionDashboard) return
    if (cambiosPendientesDashboard && !forzar) {
        mostrarNotificacion("warning", "Guarda o reinicia los cambios antes de salir")
        return
    }
    modoEdicionDashboard = false
    cambiosPendientesDashboard = false
    document.getElementById("dashboard-edicion-bar")?.setAttribute("hidden", "")
    document.querySelector(".dashboard")?.classList.remove("dashboard-edicion-activo")
    desactivarEdicionCardsDashboard()
}

async function guardarOrdenDashboard() {
    try {
        await guardarPreferenciasDashboard({
            cardsVisibles: cardsVisiblesDashboard,
            orden: cardsOrdenDashboard,
            dimensiones: cardsDimensionesDashboard
        })
        cambiosPendientesDashboard = false
        return true
    } catch (error) {
        console.error("Error guardando preferencias del dashboard:", error)
        mostrarNotificacion("error", "No se pudo guardar los cambios del dashboard")
        return false
    }
}

async function guardarYSalirEdicionDashboard() {
    if (!cambiosPendientesDashboard) {
        salirModoEdicionDashboard()
        return
    }
    if (!await guardarOrdenDashboard()) return
    salirModoEdicionDashboard(true)
    mostrarNotificacion("exito", "Orden del dashboard guardado")
}

function manejarCambioPaginaDashboard(evento) {
    if (evento.detail?.desde !== "dashboard") return
    if (!modoEdicionDashboard || !cambiosPendientesDashboard) {
        salirModoEdicionDashboard(true)
        return
    }

    evento.preventDefault()
    const hacia = evento.detail.hacia
    mostrarNotificacion("warning", "Hay cambios sin guardar en el dashboard", 0, [
        {
            texto: "Guardar y salir",
            primaria: true,
            alClick: async () => {
                if (!await guardarOrdenDashboard()) return
                salirModoEdicionDashboard(true)
                navigateTo(`/${hacia}`)
            }
        },
        {
            texto: "Cancelar",
            clase: "cancel",
            alClick: () => {}
        }
    ])
}

// Estado temporal del editor: se edita una copia y solo se persiste al pulsar
// "Guardar". `estadoInicial` es el snapshot de apertura; la detección de
// cambios compara el estado actual contra él (sin un booleano suelto).
function clonarDimensiones(dimensiones) {
    const salida = {}
    for (const [id, d] of Object.entries(dimensiones || {})) {
        salida[id] = { columnas: d.columnas, filas: d.filas }
    }
    return salida
}

function crearEditorState(orden, visibles, dimensiones) {
    const visiblesSet = new Set(visibles)
    return {
        ordenModal: [...orden],
        visiblesModal: visiblesSet,
        dimensionesModal: clonarDimensiones(dimensiones),
        estadoInicial: {
            orden: [...orden],
            visibles: new Set(visibles),
            dimensiones: clonarDimensiones(dimensiones)
        }
    }
}

// Compara el estado actual del editor contra su snapshot inicial.
// Devuelve true si hay cambios: se basa en la comparación, no en un booleano.
function hayCambiosEditor(editorState) {
    const ini = editorState.estadoInicial
    if (JSON.stringify(editorState.ordenModal) !== JSON.stringify(ini.orden)) return true
    if (editorState.visiblesModal.size !== ini.visibles.size) return true
    for (const id of editorState.visiblesModal) if (!ini.visibles.has(id)) return true
    return JSON.stringify(editorState.dimensionesModal) !== JSON.stringify(ini.dimensiones)
}

// Cuentas finales: hojas del árbol familiar, sin hijas propias. Incluye las
// cuentas sueltas y las subcuentas de M6 (que sí tienen `padreId`): cada hoja
// es una instancia operable. Los padres, abstractos o legacy, nunca entran.
function cuentasFinales(lista) {
    return lista.filter(cuenta => {
        if (!cuenta || esAbstracta(cuenta)) return false
        return !lista.some(otra => otra.padreId === cuenta.id)
    })
}

// Las cuentas y los activos son entidades dinámicas: en el editor aparecen
// siempre como pills en su contenedor, nunca como cards del grid.
function esCardInstanciaDashboard(id) {
    return id.startsWith("cuenta:") || id.startsWith("activo:")
}

// Ids del grid del editor: solo cards estándar. Patrimonio siempre primero y
// las instancias dinámicas quedan fuera (van a los contenedores de pills).
function idsGridEditor(orden) {
    return [
        "patrimonio",
        ...orden.filter(id => id !== "patrimonio" && !esCardInstanciaDashboard(id))
    ]
}

// Alterna la visibilidad de una card o pill dentro del editor. Al activar una
// instancia que no estaba en el orden completo se añade al final: render()
// solo pinta lo visible que figura en cardsOrdenDashboard.
function alternarVisibilidadEditor(editorState, cardId) {
    if (editorState.visiblesModal.has(cardId)) {
        editorState.visiblesModal.delete(cardId)
        delete editorState.dimensionesModal[cardId]
    } else {
        editorState.visiblesModal.add(cardId)
        if (!editorState.ordenModal.includes(cardId)) editorState.ordenModal.push(cardId)
    }
}

// Pinta las pills de una sección del editor (cuentas o activos). Cada pill
// alterna la visibilidad de su entidad al pulsarla.
function pintarPillsEditor(contenedor, entidades, prefijo, editorState) {
    if (!contenedor) return
    contenedor.replaceChildren()

    const fragmento = document.createDocumentFragment()
    for (const entidad of entidades) {
        const { id: entidadId, nombre, tipo } = entidad
        const id = `${prefijo}:${entidadId}`
        const visible = editorState.visiblesModal.has(id)
        const pill = document.createElement("button")
        pill.type = "button"
        pill.className = `editor-pill ${visible ? "pill-seleccionada" : "pill-oculta"}`
        pill.dataset.card = id
        pill.title = tipo

        const punto = document.createElement("span")
        punto.className = "editor-pill-punto"
        punto.classList.add(visible ? "punto-visible" : "punto-oculto")

        const span = document.createElement("span")
        span.className = "editor-pill-nombre"
        span.textContent = nombre

        pill.appendChild(punto)
        pill.appendChild(span)
        fragmento.appendChild(pill)
    }

    contenedor.appendChild(fragmento)
}

function abrirSelectorCardsDashboard() {
    if (!modoEdicionDashboard) return

    // Estado local del modal (no se persiste hasta pulsar "Guardar")
    // ordenModal contiene el orden COMPLETO (visibles y ocultas). Patrimonio
    // se prepende al renderizar y nunca se mueve ni se oculta.
    let editorState = crearEditorState(cardsOrdenDashboard, cardsVisiblesDashboard, cardsDimensionesDashboard)
    // Cards cuyo toggle ha tocado el usuario en esta apertura del editor: solo
    // esas muestran una opción marcada. El resto va neutro (sin reflejar lo
    // guardado) hasta que se pulse un número.
    const dimensionesTocadas = new Set()
    // Nivel de resaltado de patrimonio dentro del editor: se previsualiza en su
    // card y solo se persiste al pulsar Guardar (Cancelar lo descarta).
    const nivelResalteInicial = normalizarNivelResalte(sesion.getPreferencias()?.resaltarPatrimonio)
    let nivelResalteModal = nivelResalteInicial
    const hayCambiosModal = () => hayCambiosEditor(editorState) || nivelResalteModal !== nivelResalteInicial
    let modal = null

    const cuentasFinalesLista = cuentasFinales(cuentas)
    const cuentasEditor = cuentasFinalesLista.map(cuenta => ({
        id: cuenta.id,
        nombre: cuenta.nombre || "Cuenta",
        tipo: ETIQUETAS_TIPO_CUENTA[cuenta.tipo] || "Cuenta"
    }))
    const activosEditor = (posicionesData || []).map(posicion => ({
        id: posicion.activoId,
        nombre: posicion.activo?.nombre || posicion.activoId,
        tipo: ETIQUETAS_TIPO_ACTIVO[posicion.activo?.tipo] || "Activo"
    }))

    // Renderiza la sección 1: grid de cards estándar con esqueleto + toggle-group
    // de dimensiones. Las cuentas y activos no entran aquí: van como pills.
    function renderizarGridEsqueleto() {
        const contenedor = modal.querySelector(".editor-grid-esqueleto")
        if (!contenedor) return
        contenedor.replaceChildren()

        const fragmento = document.createDocumentFragment()
        // Patrimonio siempre se renderiza primero, independientemente de su
        // posición en ordenModal (las preferencias pueden haberlo desplazado).
        // Nunca se mueve ni se oculta; se prepende solo al render.
        for (const cardId of idsGridEditor(editorState.ordenModal)) {
            const d = editorState.dimensionesModal[cardId]
            const cat = DASHBOARD_DIMENSIONES[cardId] ?? DASHBOARD_CARDS.find(c => c.id === cardId)
            // Dimensión actual: valor guardado, o el defecto del catálogo (1).
            // Siempre se marca la opción activa para que el toggle refleje el estado.
            const columnas = d?.columnas ?? cat?.anchoDefault ?? cat?.spanColumnas ?? 1
            const filas = d?.filas ?? cat?.altoDefault ?? cat?.spanFilas ?? 1
            // Patrimonio siempre se muestra (no se puede ocultar). Para el resto,
            // se lee la visibilidad del Set local.
            const visible = cardId === "patrimonio" ? true : editorState.visiblesModal.has(cardId)

            // Etiqueta del catálogo fijo. Nunca el id crudo: el usuario ve un
            // nombre legible, sin guiones.
            const etiqueta = cat?.label || ETIQUETAS_CARD[cardId] || tituloDesdeIdCard(cardId)

            const card = document.createElement("div")
            card.className = `editor-card ${visible ? "" : "card-oculta"}`
            // El card de patrimonio del editor reproduce el nivel de resaltado
            // del dashboard, aplicado solo a su contenedor.
            if (cardId === "patrimonio" && nivelResalteModal > 0) {
                card.classList.add(`resaltado-${nivelResalteModal}`)
            }
            card.dataset.card = cardId
            card.role = "button"
            card.tabIndex = 0

            // Título
            const titulo = document.createElement("h4")
            titulo.className = "editor-card-titulo"
            titulo.textContent = etiqueta

            // Placeholder gris (esqueleto) que simula el contenido de la card
            const placeholder = document.createElement("div")
            placeholder.className = "editor-card-esqueleto"

            // Toggle-group de dimensiones permitidas por la card
            const dimensionesHtml = generarToggleGroupDimensiones(cardId, columnas, filas, cat)
            const dims = document.createElement("div")
            dims.className = "editor-card-dimensiones"
            dims.innerHTML = dimensionesHtml

            card.appendChild(titulo)
            card.appendChild(placeholder)
            card.appendChild(dims)
            fragmento.appendChild(card)
        }
        contenedor.appendChild(fragmento)
    }

    // Sección 2: pills de cuentas finales (nunca padres). Se listan todas,
    // visibles u ocultas: el punto de estado indica cuáles están en el dashboard.
    function renderizarPillsCuentas() {
        pintarPillsEditor(
            modal.querySelector(".editor-pills-cuentas"),
            cuentasEditor,
            "cuenta",
            editorState
        )
    }

    // Sección 3: pills de activos en su propio bloque, debajo de Cuentas.
    function renderizarPillsActivos() {
        pintarPillsEditor(
            modal.querySelector(".editor-pills-activos"),
            activosEditor,
            "activo",
            editorState
        )
    }

    function renderizarPills() {
        renderizarPillsCuentas()
        renderizarPillsActivos()
    }

    const cambiosPendientesAntesModal = cambiosPendientesDashboard
    modal = abrirModal({
        titulo: "Elegir cards del dashboard",
        variante: "wide",
        confirmText: "Guardar",
        cancelText: "Cancelar",
        onCancel: () => { cambiosPendientesDashboard = cambiosPendientesAntesModal },
        footerExtra: '<button type="button" class="modal-btn modal-btn-secondary" data-dashboard-reset>Restablecer</button>',
        contenido: contenidoDesdeTemplate("tpl-dashboard-editor", {
            valores: {
                "titulo-modal": "Elegir cards del dashboard",
                "subtitulo-modal": "Activa o desactiva las cards, ajusta su tamaño y elige qué cuentas y activos ver."
            }
        }),
        onConfirm: async () => {
            const visibles = [...editorState.visiblesModal]
            // El orden se construye a partir de ordenModal (orden completo: visibles y
            // ocultas), no desde visiblesModal (que es solo un Set
            // de visibilidad y perdería el orden de arrastre al reconstruirse).
            const orden = [...editorState.ordenModal]

            try {
                await guardarPreferenciasDashboard({
                    cardsVisibles: visibles,
                    orden,
                    dimensiones: editorState.dimensionesModal,
                    resaltarPatrimonio: nivelResalteModal
                })
                // Solo actualizar el estado global tras confirmar la persistencia
                // en Firestore. Si falla, se conserva el estado anterior y el
                // modal permanece abierto para reintentar.
                cardsVisiblesDashboard = visibles
                cardsOrdenDashboard = orden
                cardsDimensionesDashboard = editorState.dimensionesModal
                // El editor fija orden y tamaño: las celdas elegidas a mano
                // dejan de tener sentido y se recalculan desde cero.
                posicionesPreferidasDashboard = {}
                cambiosPendientesDashboard = false

                // Re-renderiza el dashboard completo en vivo para reflejar
                // inmediatamente los cambios de visibilidad, orden y dimensiones.
                const contenedorRender = document.createElement("div")
                contenedorRender.innerHTML = render()
                const nuevoDashboard = contenedorRender.querySelector(".dashboard")
                const dashboardExistente = document.querySelector(".dashboard")
                if (nuevoDashboard && dashboardExistente) {
                    dashboardExistente.replaceWith(nuevoDashboard)
                    // render() devuelve el dashboard con dashboard-cargando
                    // (pointer-events: none, bloquea todos los clics). Quitarlo
                    // tras el reemplazo para que los botones de acción y el resto
                    // de la UI vuelvan a ser interactivos.
                    // La hoja ya está aplicada a estas alturas (el editor solo
                    // se abre con el dashboard cargado): el nodo nuevo nace
                    // visible, sin esperar a un segundo init().
                    nuevoDashboard.classList.add("dashboard-estilos-listos")
                    nuevoDashboard.classList.remove("dashboard-cargando")
                }

                montarCardsInstanciadas()
                if (modoEdicionDashboard && nuevoDashboard) {
                    // Tras reemplazar el DOM del dashboard, el nuevo nodo perdió
                    // la clase de edición y la instancia de SortableJS. Se
                    // restauran para que los botones de acción sigan visibles y
                    // el arrastre siga funcionando.
                    nuevoDashboard.classList.add("dashboard-edicion-activo")
                    document.getElementById("dashboard-edicion-bar")?.removeAttribute("hidden")
                    configurarEventosReordenamientoDashboard()
                    prepararEdicionCardsDashboard()
                    inicializarSortableDashboard()
                }
                reordenarDashboard()
                // Cargar datos reales en las cards recién renderizadas para
                // evitar que se queden con esqueletos tras guardar.
                await actualizarUI()
                // actualizarUI no repinta el gráfico: sin esto su card se
                // quedaba con el esqueleto de "Cargando gráfico".
                await cargarGraficoPatrimonio()

                const previas = new Set(cardsVisiblesDashboard)
                const nuevas = visibles.filter(id => !previas.has(id))
                for (const cardId of nuevas) {
                    rastrearEvento("dashboard_card_agregada", { card_id: cardId })
                }

                mostrarNotificacion("exito", "Cards del dashboard actualizadas")
                return true
            } catch (error) {
                console.error("Error guardando cards del dashboard:", error)
                mostrarNotificacion("error", "No se pudo guardar la selección de cards")
                return false
            }
        }
    })

    // Renderizar tras montar el modal en el DOM
    renderizarGridEsqueleto()
    renderizarPills()

    // Inicializar SortableJS en la lista de cards activas para drag & drop
    // Delegación de eventos: clic en card (toggle visibilidad fuera del toggle-group),
    // toggle-group de dimensiones, clic en pill (toggle visibilidad).
    modal.addEventListener("click", (evento) => {
        // Toggle-group de dimensiones (ancho y/o alto)
        const opcion = evento.target.closest(".toggle-option")
        const grupo = opcion && opcion.closest(".toggle-group[data-card]")
        if (opcion && grupo && !opcion.classList.contains("active")) {
            const cardId = grupo.dataset.card
            const dimensione = grupo.dataset.dimensione // "ancho" | "alto"
            const valor = parseInt(opcion.dataset.valor, 10)
            if (!cardId || !dimensione || !Number.isFinite(valor)) return

            grupo.querySelectorAll(".toggle-option").forEach(o => o.classList.remove("active"))
            opcion.classList.add("active")

            if (!editorState.dimensionesModal[cardId]) editorState.dimensionesModal[cardId] = {}
            if (dimensione === "ancho") editorState.dimensionesModal[cardId].columnas = valor
            if (dimensione === "alto") editorState.dimensionesModal[cardId].filas = valor
            dimensionesTocadas.add(cardId)

            renderizarGridEsqueleto()
            cambiosPendientesDashboard = hayCambiosModal()
            return
        }

        // Clic en una card regular: alterna visibilidad (fuera del toggle-group)
        const card = evento.target.closest(".editor-card")
        if (card && !evento.target.closest(".toggle-group") && !evento.target.closest("button")) {
            const cardId = card.dataset.card
            if (!cardId) return
            // Patrimonio: siempre visible, no se puede ocultar ni desplazar.
            // Al hacer clic recorre sus niveles de resaltado (0 → 1 → 2 → 0),
            // igual que en configuración. Se actualiza el elemento existente en
            // el DOM (sin recrear el grid) para que la transición CSS se vea.
            if (cardId === "patrimonio") {
                nivelResalteModal = (nivelResalteModal + 1) % 3
                const cardExistente = modal.querySelector('.editor-card[data-card="patrimonio"]')
                if (cardExistente) {
                    cardExistente.classList.remove("resaltado-1", "resaltado-2")
                    if (nivelResalteModal > 0) cardExistente.classList.add(`resaltado-${nivelResalteModal}`)
                }
                cambiosPendientesDashboard = hayCambiosModal()
                return
            }
            alternarVisibilidadEditor(editorState, cardId)
            renderizarGridEsqueleto()
            renderizarPills()
            cambiosPendientesDashboard = hayCambiosModal()
            return
        }

        // Clic en un pill: alterna visibilidad de la entidad (cuentas o activos)
        const pill = evento.target.closest(".editor-pill")
        if (pill) {
            const cardId = pill.dataset.card
            if (!cardId) return
            alternarVisibilidadEditor(editorState, cardId)
            renderizarPills()
            cambiosPendientesDashboard = hayCambiosModal()
            return
        }

        // Botón Restablecer: carga valores por defecto sin persistir hasta Guardar.
        if (evento.target.closest("[data-dashboard-reset]")) {
            cambiosPendientesDashboard = hayCambiosModal()
            editorState = crearEditorState(DEFAULT_CARDS_ORDEN, DEFAULT_CARDS_VISIBLES, {})
            dimensionesTocadas.clear()
            renderizarGridEsqueleto()
            renderizarPills()
        }
    })
}

export function abrirEditorDashboard() {
    // Toggle del botón "Editar Dashboard": si ya está activo, sale del modo
    // edición (sin guardar silenciosamente: `salirModoEdicionDashboard`
    // advierte si hay cambios pendientes).
    if (modoEdicionDashboard) {
        salirModoEdicionDashboard()
        return
    }
    activarModoEdicionDashboard()
}

// Periodos del gráfico de patrimonio. "todo" usa un tope alto de días.
const PERIODOS_GRAFICO = [
    { id: "7d", etiqueta: "7D", dias: 7, sub: "Últimos 7 días" },
    { id: "30d", etiqueta: "30D", dias: 30, sub: "Últimos 30 días" },
    { id: "90d", etiqueta: "90D", dias: 90, sub: "Últimos 90 días" },
    { id: "todo", etiqueta: "Todo", dias: 3650, sub: "Histórico completo" }
]
const PERIODO_POR_DEFECTO = "30d"

let periodoGrafico = PERIODO_POR_DEFECTO

// Series del modal de evolución. "todo" es el patrimonio neto; el resto son
// los mismos bloques de la card de distribución, para poder ver cómo evoluciona
// cada uno sin perder la temporalidad elegida.
const CATEGORIAS_GRAFICO = [
    { id: "todo", etiqueta: "Todo", etiquetaSerie: "Patrimonio" },
    { id: "liquidez", etiqueta: "Liquidez", etiquetaSerie: "Liquidez" },
    { id: "inversiones", etiqueta: "Inversiones", etiquetaSerie: "Inversiones" },
    { id: "inmovil", etiqueta: "Inmovilizado", etiquetaSerie: "Inmovilizado" },
    { id: "deudas", etiqueta: "Deudas", etiquetaSerie: "Deudas" }
]

// Ventana deslizante de las cards Gastado / Ingresado / Balance / Ahorro. Usa
// los mismos cinco periodos que el gráfico de patrimonio para que el toggle se
// lea igual en todas partes y el usuario no tenga que aprender dos escalas.
const PERIODOS_FLUJO = [
    { id: "7d", etiqueta: "7D", dias: 7, sub: "Últimos 7 días" },
    { id: "30d", etiqueta: "30D", dias: 30, sub: "Últimos 30 días" },
    { id: "90d", etiqueta: "90D", dias: 90, sub: "Últimos 90 días" },
    { id: "todo", etiqueta: "Todo", dias: 3650, sub: "Histórico completo" }
]
const PERIODO_FLUJO_POR_DEFECTO = "30d"

let periodoFlujo = PERIODO_FLUJO_POR_DEFECTO

function normalizarNivelResalte(valor) {
    const nivel = Number(valor)
    return [0, 1, 2].includes(nivel) ? nivel : 0
}

function obtenerPeriodo(id) {
    return PERIODOS_GRAFICO.find(p => p.id === id) || PERIODOS_GRAFICO[1]
}

function obtenerPeriodoFlujo(id) {
    return PERIODOS_FLUJO.find(p => p.id === id) || PERIODOS_FLUJO[1]
}

// ============================================
// GENERADORES DE CARDS (HTML dinámico)
// ============================================
// Cada función recibe el id de la card y devuelve su HTML.
// Se usan para renderizar el dashboard dinámicamente a partir de
// cardsVisiblesDashboard y cardsOrdenDashboard.

function generarCardMetrica(cardId, titulo, subtitulo, valorId, detalleId, claseAdicional = "", _config = {}) {
    const id = `card-${cardId}`;
    const clasesSpan = clasesCard(cardId)
    // El detalle se pinta en cualquier tamaño: es el contenido de b00ba4 y
    // esconderlo dejaba la métrica con solo la cifra.
    const detalle = detalleId
        ? `<div class="card-sub" id="${detalleId}">${skeletonText()}</div>`
        : "";
    return `
        <div class="glass card card-navegable metric-card ${claseAdicional} ${clasesSpan}" id="${id}" data-dashboard-card="${cardId}" role="button" tabindex="0" title="${titulo}">
            <div class="card-title">${titulo}</div>
            <div class="card-value" id="${valorId}">${skeletonText("skeleton-value")}</div>
            ${detalle}
        </div>
    `;
}

// Calcula ingresos y egresos totales, convirtiendo cada movimiento desde su
// divisa original hacia `divisaActual`. Los importes que no pueden convertirse
// (falta de tasa) se excluyen del total convertido y se listan por separado.
// Los importes originales se agrupan por divisa en `porDivisa`, nunca se suman
// entre divisas distintas.
function calcularIngresosEgresos(movimientos = [], divisaDestino) {
    const resultado = {
        ingresos: { convertido: 0, porDivisa: {} },
        egresos: { convertido: 0, porDivisa: {} },
        noConvertibles: [],
        balanceConvertido: 0
    }

    for (const m of movimientos) {
        const montoOriginal = montoDeMovimiento(m)
        if (!Number.isFinite(montoOriginal) || montoOriginal <= 0) continue

        const divisaOrigen = divisaDeMovimiento(m)
        const { valor: montoConvertido, convertido } = convertirMontoConResultado(montoOriginal, divisaOrigen, divisaDestino)

        if (esMovimientoPositivo(m)) {
            if (!resultado.ingresos.porDivisa[divisaOrigen]) {
                resultado.ingresos.porDivisa[divisaOrigen] = 0
            }
            if (convertido) {
                resultado.ingresos.convertido += montoConvertido
            }
            resultado.ingresos.porDivisa[divisaOrigen] += montoOriginal
        } else {
            if (!resultado.egresos.porDivisa[divisaOrigen]) {
                resultado.egresos.porDivisa[divisaOrigen] = 0
            }
            if (convertido) {
                resultado.egresos.convertido += montoConvertido
            }
            resultado.egresos.porDivisa[divisaOrigen] += montoOriginal
        }

        if (!convertido) {
            resultado.noConvertibles.push({
                monto: montoOriginal,
                divisa: divisaOrigen,
                motivo: "sin_tasa",
                movimientoId: m.id,
                tipo: esMovimientoPositivo(m) ? "ingreso" : "egreso"
            })
        }
    }

    resultado.balanceConvertido = resultado.ingresos.convertido - resultado.egresos.convertido
    return resultado
}

function generarCardPatrimonio(nivelResalte) {
    const resaltado = nivelResalte ? ` resaltado-${nivelResalte}` : "";
    // 1x1: solo el total. 1x2: desglose de distribución patrimonial
    // (liquidez, inmovilizado, inversiones, deudas) que ya calcula
    // calcularPatrimonio().
    const detalle = dimensionesCard("patrimonio").filas >= 2
        ? `<div class="patrimonio-desglose" id="patrimonio-detalle">
                <div class="patrimonio-desglose-fila">
                    <span class="patrimonio-desglose-etiqueta">Liquidez</span>
                    <span class="patrimonio-desglose-valor" id="patrimonio-liquidez">${skeletonText()}</span>
                </div>
                <div class="patrimonio-desglose-fila">
                    <span class="patrimonio-desglose-etiqueta">Inmovilizado</span>
                    <span class="patrimonio-desglose-valor" id="patrimonio-inmovilizado">${skeletonText()}</span>
                </div>
                <div class="patrimonio-desglose-fila">
                    <span class="patrimonio-desglose-etiqueta">Inversiones</span>
                    <span class="patrimonio-desglose-valor" id="patrimonio-inversiones">${skeletonText()}</span>
                </div>
                <div class="patrimonio-desglose-fila">
                    <span class="patrimonio-desglose-etiqueta">Deudas</span>
                    <span class="patrimonio-desglose-valor negative" id="patrimonio-deudas">${skeletonText()}</span>
                </div>
            </div>`
        : ""
    const claseAlto = dimensionesCard("patrimonio").filas >= 2 ? " patrimonio-card-alto" : ""
    return `
        <div class="glass card primary patrimonio-card${resaltado}${claseAlto}" data-dashboard-card="patrimonio" role="button" tabindex="0" aria-haspopup="dialog" aria-label="Patrimonio total, valor actual">
            <div class="card-header">
                <span class="card-title">Patrimonio Total</span>
                <button type="button" class="patrimonio-ojo" id="patrimonio-ojo" aria-label="Ocultar valores" aria-pressed="false">
                    ${icono("eye", 18)}
                </button>
            </div>
            <div class="card-value" id="patrimonio-valor" aria-live="polite">${skeletonText("skeleton-value-large")}</div>
            <div class="toggle-group patrimonio-divisas" id="patrimonio-divisas" role="group" aria-label="Divisa del patrimonio"></div>
            ${detalle}
        </div>
    `;
}

function generarCardGrafico(_config = {}) {
    const clasesSpan = clasesCard("grafico")
    return `
        <div class="glass card grafico-patrimonio-card ${clasesSpan}" data-dashboard-card="grafico" role="region" tabindex="0" aria-label="Evolución patrimonial">
            <div class="card-header">
                <span class="card-title">Evolución patrimonial</span>
            </div>
            <div class="toggle-group grafico-periodos" id="grafico-periodos">
                ${PERIODOS_GRAFICO.map(p => `
                    <span class="toggle-option" data-periodo="${p.id}">${p.etiqueta}</span>
                `).join('')}
            </div>
            <div class="grafico-container-dashboard" role="button" tabindex="0" aria-label="Abrir evolución patrimonial">
                <canvas id="grafico-patrimonio"></canvas>
                <div class="grafico-estado" id="grafico-estado">${skeletonMarkup({ variant: "chart", label: "Cargando gráfico" })}</div>
            </div>
        </div>
    `;
}

function generarCardDistribucionDona(_config = {}) {
    const clasesSpan = clasesCard("distribucion")
    const { filas } = dimensionesCard("distribucion")
    // 1x1 ya no permitido (altoMin: 2). 1x2: solo lista+barras. 1x3: dona + lista+barras.
    const dona = filas === 3
        ? `<div class="distribucion-dona distribucion-dona-top" id="distribucion-dona-placeholder"><div class="dona-esqueleto" aria-hidden="true"></div></div>`
        : ""
    return `
        <div class="glass card card-navegable distribucion-card ${clasesSpan}" id="card-distribucion" data-dashboard-card="distribucion" role="button" tabindex="0" title="Distribución patrimonial">
            <div class="card-header">
                <span class="card-title">Distribución patrimonial</span>
            </div>
            ${dona}
            <div class="distribucion-lista distribucion-lista-bottom" id="distribucion-lista">${skeletonMarkup({ rows: 3, className: "skeleton-dashboard-list" })}</div>
        </div>
    `;
}

// Mapa de generadores por id de card (excepto patrimonio que es fija y va primero)
const GENERADORES_CARD = {
    "grafico": generarCardGrafico,
    "distribucion": generarCardDistribucionDona,
    "metas": () => {
        const clasesSpan = clasesCard("metas")
        return `
        <div class="glass card metas-card ${clasesSpan}" id="card-metas" data-dashboard-card="metas" role="region" tabindex="0" aria-label="Metas de ahorro">
            <div class="card-header">
                <span class="card-title">Metas de ahorro</span>
                <span class="badge" id="metas-cantidad">${skeletonText("skeleton-badge")}</span>
            </div>
            <div class="metas-lista scroll-fade" id="metas-lista">${skeletonMarkup({ rows: 2, className: "skeleton-dashboard-list" })}</div>
        </div>
    `;
    },
    "presupuestos": () => {
        const clasesSpan = clasesCard("presupuestos")
        return `
        <div class="glass card presupuestos-card ${clasesSpan}" id="card-presupuestos" data-dashboard-card="presupuestos" role="region" tabindex="0" aria-label="Presupuestos">
            <div class="card-header">
                <span class="card-title">Presupuestos</span>
                <span class="badge" id="presupuestos-cantidad">${skeletonText("skeleton-badge")}</span>
            </div>
            <div class="presupuestos-lista scroll-fade" id="presupuestos-lista">${skeletonMarkup({ rows: 3, className: "skeleton-dashboard-list" })}</div>
        </div>
    `;
    },
    "cuentas": () => {
        const clasesSpan = clasesCard("cuentas")
        const { filas } = dimensionesCard("cuentas")
        if (filas === 2) {
            return `
            <div class="glass card card-navegable cuentas-card ${clasesSpan}" id="card-cuentas" data-dashboard-card="cuentas" role="button" tabindex="0" title="Cuentas">
                <div class="card-title">Cuentas</div>
                <div class="cuentas-lista scroll-fade" id="cuentas-lista">${skeletonMarkup({ rows: filas, className: "skeleton-dashboard-list" })}</div>
            </div>
        `;
        }
        return generarCardMetrica("cuentas", "Cuentas", null, "total-cuentas", "cuentas-detalle");
    },
    "inversiones": () => {
        const clasesSpan = clasesCard("inversiones")
        const { filas } = dimensionesCard("inversiones")
        if (filas === 2) {
            return `
            <div class="glass card card-navegable inversiones-card ${clasesSpan}" id="card-inversiones" data-dashboard-card="inversiones" role="button" tabindex="0" title="Inversiones">
                <div class="card-title">Inversiones</div>
                <div class="inversiones-lista scroll-fade" id="inversiones-lista">${skeletonMarkup({ rows: filas, className: "skeleton-dashboard-list" })}</div>
            </div>
        `;
        }
        return generarCardMetrica("inversiones", "Inversiones", null, "inversiones-valor", "inversiones-detalle");
    },
    "vencimientos": () => generarCardMetrica("vencimientos", "Próximos vencimientos", null, "vencimientos-cantidad", "vencimientos-detalle"),
    "movimientos": (_config = {}) => {
        const clasesSpan = clasesCard("movimientos")
        const { filas } = dimensionesCard("movimientos")
        const esUnoXUno = filas === 1
        if (esUnoXUno) {
            return `
            <div class="glass card card-navegable movimientos-card ${clasesSpan}" id="card-movimientos" data-dashboard-card="movimientos" role="button" tabindex="0" title="Últimos movimientos">
                <div class="card-header">
                    <span class="card-title">Últimos movimientos</span>
                </div>
                <div class="movimientos-resumen">
                    <div class="movimientos-resumen-col">
                        <span class="movimientos-resumen-etiqueta">Ingresos</span>
                        <span class="movimientos-resumen-valor positive" id="movimientos-ingresos">${skeletonText("skeleton-value")}</span>
                    </div>
                    <div class="movimientos-resumen-col">
                        <span class="movimientos-resumen-etiqueta">Egresos</span>
                        <span class="movimientos-resumen-valor negative" id="movimientos-egresos">${skeletonText("skeleton-value")}</span>
                    </div>
                </div>
                <div class="card-sub" id="movimientos-detalle">${skeletonText()}</div>
            </div>
        `;
        }
        return `
        <div class="glass card card-navegable movimientos-card ${clasesSpan}" id="card-movimientos" data-dashboard-card="movimientos" role="button" tabindex="0" title="Últimos movimientos">
            <div class="card-title">Últimos movimientos</div>
            <div class="movimientos-lista scroll-fade" id="movimientos-lista">${skeletonMarkup({ rows: filas, className: "skeleton-dashboard-list" })}</div>
        </div>
    `;
    },
    "favoritos": () => {
        const clasesSpan = clasesCard("favoritos")
        return `
        <div class="glass card card-navegable favoritos-card ${clasesSpan}" id="card-favoritos" data-dashboard-card="favoritos" role="button" tabindex="0" title="Favoritos">
            <div class="card-header">
                <span class="card-title">Favoritos</span>
                <span class="badge" id="favoritos-cantidad">${skeletonText("skeleton-badge")}</span>
            </div>
            <div class="favoritos-lista scroll-fade" id="favoritos-lista">${skeletonMarkup({ rows: 2, className: "skeleton-dashboard-list" })}</div>
        </div>
    `;
    },
    "pendientes": () => {
        const clasesSpan = clasesCard("pendientes")
        return `
        <div class="glass card card-navegable pendientes-card ${clasesSpan}" id="card-pendientes" data-dashboard-card="pendientes" role="button" tabindex="0" title="Pendientes">
            <div class="card-header">
                <span class="card-title">Pendientes</span>
                <span class="badge" id="pendientes-cantidad">${skeletonText("skeleton-badge")}</span>
            </div>
            <div class="pendientes-lista scroll-fade" id="pendientes-lista">${skeletonMarkup({ rows: 2, className: "skeleton-dashboard-list" })}</div>
        </div>
    `;
    },
    "ordenes": () => {
        const clasesSpan = clasesCard("ordenes")
        const { filas } = dimensionesCard("ordenes")
        return `
        <div class="glass card card-navegable ordenes-card ${clasesSpan}" id="card-ordenes" data-dashboard-card="ordenes" role="button" tabindex="0" title="Órdenes">
            <div class="card-header">
                <span class="card-title">Órdenes</span>
                <span class="badge" id="ordenes-cantidad">${skeletonText("skeleton-badge")}</span>
            </div>
            <div class="ordenes-lista scroll-fade" id="ordenes-lista">${skeletonMarkup({ rows: filas, className: "skeleton-dashboard-list" })}</div>
        </div>
    `;
    },
    "distribucion-activos": () => {
        const clasesSpan = clasesCard("distribucion-activos")
        const { filas } = dimensionesCard("distribucion-activos")
        // 1x1 ya no permitido (altoMin: 2). 1x2: solo lista+barras. 1x3: dona + lista+barras.
        const dona = filas === 3
            ? `<div class="distribucion-dona distribucion-activos-dona-top" id="distribucion-activos-dona-placeholder"><div class="dona-esqueleto" aria-hidden="true"></div></div>`
            : ""
        return `
        <div class="glass card card-navegable distribucion-activos-card ${clasesSpan}" id="card-distribucion-activos" data-dashboard-card="distribucion-activos" role="button" tabindex="0" title="Distribución por tipo de activo">
            <div class="card-header">
                <span class="card-title">Distribución por activo</span>
            </div>
            ${dona}
            <div class="distribucion-lista distribucion-activos-lista-bottom" id="distribucion-activos-lista">${skeletonMarkup({ rows: 3, className: "skeleton-dashboard-list" })}</div>
        </div>
    `;
    },
    "patrimonio-divisa": () => {
        const clasesSpan = clasesCard("patrimonio-divisa")
        const { filas } = dimensionesCard("patrimonio-divisa")
        const dona = filas === 3
            ? `<div class="divisa-dona divisa-dona-top" id="patrimonio-divisa-dona-placeholder"><div class="dona-esqueleto" aria-hidden="true"></div></div>`
            : ""
        return `
        <div class="glass card card-navegable patrimonio-divisa-card ${clasesSpan}" id="card-patrimonio-divisa" data-dashboard-card="patrimonio-divisa" role="button" tabindex="0" title="Patrimonio por divisa">
            <div class="card-header">
                <span class="card-title">Patrimonio por divisa</span>
            </div>
            ${dona}
            <div class="divisa-lista divisa-lista-bottom" id="patrimonio-divisa-lista">${skeletonMarkup({ rows: 3, className: "skeleton-dashboard-list" })}</div>
        </div>
    `;
    },
    "estrategias": () => {
        const clasesSpan = clasesCard("estrategias")
        const { filas } = dimensionesCard("estrategias")
        return `
        <div class="glass card estrategias-card ${clasesSpan}" id="card-estrategias" data-dashboard-card="estrategias" role="region" tabindex="0" aria-label="Próximas estrategias">
            <div class="card-header">
                <span class="card-title">Estrategias</span>
                <span class="badge" id="estrategias-cantidad">${skeletonText("skeleton-badge")}</span>
            </div>
            <div class="estrategias-lista scroll-fade" id="estrategias-lista">${skeletonMarkup({ rows: filas, className: "skeleton-dashboard-list skeleton-dashboard-list-estrategias" })}</div>
        </div>
    `;
    },
    "gastos-periodo": () => {
        const clasesSpan = clasesCard("gastos-periodo")
        return `
        <div class="glass card card-navegable metric-card gastos-periodo-card ${clasesSpan}" id="card-gastos-periodo" data-dashboard-card="gastos-periodo" role="button" tabindex="0" title="Gastado">
            <div class="card-header">
                <span class="card-title">Gastado</span>
            </div>
            <div class="card-value negative" id="gastos-periodo-valor">${skeletonText("skeleton-value")}</div>
            <div class="toggle-group periodo-flujo" id="periodo-flujo-gastos" role="group" aria-label="Período de gastos">
                ${PERIODOS_FLUJO.map(p => `
                    <span class="toggle-option${p.id === periodoFlujo ? " active" : ""}" data-periodo-flujo="${p.id}">${p.etiqueta}</span>
                `).join('')}
            </div>
        </div>
    `;
    },
    "ingresos-periodo": () => {
        const clasesSpan = clasesCard("ingresos-periodo")
        return `
        <div class="glass card card-navegable metric-card ${clasesSpan}" id="card-ingresos-periodo" data-dashboard-card="ingresos-periodo" role="button" tabindex="0" title="Ingresado">
            <div class="card-header">
                <span class="card-title">Ingresado</span>
            </div>
            <div class="card-value positive" id="ingresos-periodo-valor">${skeletonText("skeleton-value")}</div>
            <div class="toggle-group periodo-flujo" id="periodo-flujo-ingresos" role="group" aria-label="Período de ingresos">
                ${PERIODOS_FLUJO.map(p => `
                    <span class="toggle-option${p.id === periodoFlujo ? " active" : ""}" data-periodo-flujo="${p.id}">${p.etiqueta}</span>
                `).join('')}
            </div>
        </div>
    `;
    },
    "balance-periodo": () => {
        const clasesSpan = clasesCard("balance-periodo")
        return `
        <div class="glass card card-navegable metric-card ${clasesSpan}" id="card-balance-periodo" data-dashboard-card="balance-periodo" role="button" tabindex="0" title="Balance">
            <div class="card-header">
                <span class="card-title">Balance</span>
            </div>
            <div class="card-value" id="balance-periodo-valor">${skeletonText("skeleton-value")}</div>
            <div class="toggle-group periodo-flujo" id="periodo-flujo-balance" role="group" aria-label="Período de balance">
                ${PERIODOS_FLUJO.map(p => `
                    <span class="toggle-option${p.id === periodoFlujo ? " active" : ""}" data-periodo-flujo="${p.id}">${p.etiqueta}</span>
                `).join('')}
            </div>
        </div>
    `;
    },
    "deudas": () => generarCardMetrica("deudas", "Deudas", null, "deudas-valor", "deudas-detalle"),
    "programados": () => {
        const clasesSpan = clasesCard("programados")
        return `
        <div class="glass card programados-card ${clasesSpan}" id="card-programados" data-dashboard-card="programados" role="button" tabindex="0" title="Movimientos programados">
            <div class="card-header">
                <span class="card-title">Programados</span>
                <span class="badge" id="programados-cantidad">${skeletonText("skeleton-badge")}</span>
            </div>
            <div class="programados-lista scroll-fade" id="programados-lista">${skeletonMarkup({ rows: 2, className: "skeleton-dashboard-list" })}</div>
        </div>
    `;
    },
    "alertas": () => {
        const clasesSpan = clasesCard("alertas")
        return `
        <div class="glass card alertas-card ${clasesSpan}" id="card-alertas" data-dashboard-card="alertas" role="button" tabindex="0" title="Alertas">
            <div class="card-header">
                <span class="card-title">Alertas</span>
                <span class="badge" id="alertas-cantidad">${skeletonText("skeleton-badge")}</span>
            </div>
            <div class="alertas-lista scroll-fade" id="alertas-lista">${skeletonMarkup({ rows: 2, className: "skeleton-dashboard-list" })}</div>
        </div>
    `;
    },
};

// HTML de los 4 botones de acción por card (modo edición). Se inyecta en
// render() para que viajen en el markup inicial y no solo se añadan después.
function htmlBotonesAccionCard(id) {
    return `
        <div class="card-acciones-edicion">
            <button type="button" class="card-accion-btn btn-mover-card" data-accion="arrastrar" title="Mover card" aria-label="Mover card">${icono("grip", 16)}</button>
            <button type="button" class="card-accion-btn btn-subir-card" data-accion="subir" data-id="${id}" title="Subir card" aria-label="Subir card">${icono("chevron-up", 16)}</button>
            <button type="button" class="card-accion-btn btn-bajar-card" data-accion="bajar" data-id="${id}" title="Bajar card" aria-label="Bajar card">${icono("chevron-down", 16)}</button>
            <button type="button" class="card-accion-btn btn-eliminar-card" data-accion="eliminar" data-id="${id}" title="Eliminar card del dashboard" aria-label="Eliminar card">${icono("minus", 16)}</button>
        </div>
    `
}

export function render() {
    // Destroy SortableJS instance before re-rendering to avoid orphaned nodes
    // and memory leaks. A new instance is created when entering edit mode.
    if (sortableDashboard) {
        sortableDashboard.destroy()
        sortableDashboard = null
    }

    configurarCardsDashboardDesdeSesion()
    const nivelResalte = normalizarNivelResalte(sesion.getPreferencias()?.resaltarPatrimonio)

    // Orden de renderizado: patrimonio siempre primero (fija), luego el resto
    // según cardsOrdenDashboard filtrado por las visibles.
    // Si cardsVisiblesDashboard está vacío (preferencias sin cards guardadas),
    // se usa el catálogo por defecto para que el dashboard no quede vacío.
    const visibles = cardsVisiblesDashboard.length > 0
        ? cardsVisiblesDashboard
        : [...DEFAULT_CARDS_VISIBLES.filter(id => id !== "patrimonio")]
    const ordenRender = ["patrimonio", ...cardsOrdenDashboard.filter(id => id !== "patrimonio" && visibles.includes(id))]

    const contenido = `
        <div class="dashboard-edicion-bar" id="dashboard-edicion-bar" hidden>
            <div class="dashboard-edicion-acciones">
                <button type="button" class="glass-btn glass" id="dashboard-abrir-cards">Añadir/quitar cards</button>
                <button type="button" class="glass-btn glass" id="dashboard-listo">Listo</button>
            </div>
        </div>
        <div class="dashboard dashboard-cargando">
            ${generarCardPatrimonio(nivelResalte)}
            ${ordenRender.map(id => {
                const generador = GENERADORES_CARD[id]
                const config = DASHBOARD_CARDS.find(c => c.id === id) || {}
                if (!generador) return ""
                try {
                    let html = generador(config)
                    // Patrimonio no lleva botones de acción (es fija y va primero).
                    if (id !== "patrimonio") {
                        html = html.replace(/<\/div>\s*$/, htmlBotonesAccionCard(id) + "</div>")
                    }
                    return html
                } catch (error) {
                    console.error(`[ERROR] Generador de card "${id}" falló:`, error)
                    return `<div class="glass card card-error" data-dashboard-card="${CSS.escape(id)}" role="button" tabindex="0" title="${CSS.escape(id)}">
                        <div class="card-header">
                            <span class="card-title">${CSS.escape(DASHBOARD_CARDS.find(c => c.id === id)?.label || id)}</span>
                        </div>
                        <div class="card-value negative">Error al cargar esta card</div>
                    </div>`
                }
            }).join('')}
        </div>
    `

    const contenedor = document.createElement("div")
    contenedor.innerHTML = contenido
    return contenedor.innerHTML
}

// Qué listas del dashboard se vacían al mostrar esqueletos y al fallar la
// carga, y con cuántas filas. Se declara una sola vez porque las dos rutas
// (esqueleto y error) tienen que usar exactamente la misma lista: si una se
// olvidara, esa card se quedaría con los datos del ciclo anterior.
const LISTAS_DASHBOARD = [
    { id: "cuentas-lista", filas: 6 },
    { id: "inversiones-lista", filas: 4 },
    { id: "movimientos-lista", filas: 2 },
    { id: "favoritos-lista", filas: 2 },
    { id: "metas-lista", filas: 2 },
    { id: "presupuestos-lista", filas: 3 },
    { id: "pendientes-lista", filas: 2 },
    { id: "ordenes-lista", filas: 2 },
    { id: "estrategias-lista", filas: 2, clase: "skeleton-dashboard-list skeleton-dashboard-list-estrategias" },
    { id: "distribucion-lista", filas: 3 },
    { id: "distribucion-activos-lista", filas: 3 },
    { id: "patrimonio-divisa-lista", filas: 3 },
    { id: "programados-lista", filas: 2 },
    { id: "alertas-lista", filas: 2 }
]

const VALORES_DASHBOARD = [
    "patrimonio-valor", "patrimonio-activos", "patrimonio-deuda",
    "total-cuentas", "inversiones-valor", "vencimientos-cantidad",
    "deudas-valor",
    "gastos-periodo-valor", "ingresos-periodo-valor", "balance-periodo-valor"
]

// `patrimonio-detalle` no entra aquí: es el contenedor de las filas de 1x2, y
// vaciarlo dejaba el desglose sin sus valores (se gestionan en VALORES).
const DETALLES_DASHBOARD = [
    "inversiones-detalle", "vencimientos-detalle",
    "cuentas-detalle", "deudas-detalle", "ordenes-detalle"
]

const CONTADORES_DASHBOARD = [
    "favoritos-cantidad", "pendientes-cantidad", "ordenes-cantidad",
    "estrategias-cantidad", "programados-cantidad", "alertas-cantidad",
    "metas-cantidad", "presupuestos-cantidad"
]

function limpiarEsqueletosDashboard() {
    // Añadir clase para fade-out suave de los esqueletos antes de limpiar
    const esqueletos = document.querySelectorAll(".dashboard .skeleton")
    esqueletos.forEach(el => el.classList.add("oculto"))

    // Esperar un frame para que la transición inicie, luego limpiar
    requestAnimationFrame(() => {
        const listas = ["cuentas-lista", "movimientos-lista", "favoritos-lista", "metas-lista", "presupuestos-lista",
            "pendientes-lista", "ordenes-lista", "estrategias-lista", "distribucion-lista",
            "distribucion-activos-lista", "patrimonio-divisa-lista", "programados-lista", "alertas-lista"]
        listas.forEach(id => {
            const lista = document.getElementById(id)
            if (lista) {
                lista.replaceChildren()
                actualizarScrollFade(lista)
            }
        })
        const dona = document.getElementById("distribucion-dona-placeholder")
        if (dona) dona.replaceChildren()
        const donaDivisa = document.getElementById("patrimonio-divisa-dona-placeholder")
        if (donaDivisa) donaDivisa.replaceChildren()
        const donaActivos = document.getElementById("distribucion-activos-dona-placeholder")
        if (donaActivos) donaActivos.replaceChildren()
        const valores = ["patrimonio-valor", "patrimonio-activos", "patrimonio-deuda",
            "total-cuentas", "inversiones-valor", "vencimientos-cantidad",
            "deudas-valor", "gastos-periodo-valor", "ingresos-periodo-valor", "balance-periodo-valor"]
        valores.forEach(id => {
            const valor = document.getElementById(id)
            if (valor) valor.replaceChildren()
        })
        const detalles = ["inversiones-detalle", "vencimientos-detalle",
            "cuentas-detalle", "deudas-detalle", "ordenes-detalle"]
        detalles.forEach(id => {
            const detalle = document.getElementById(id)
            if (detalle) detalle.replaceChildren()
        })
        CONTADORES_DASHBOARD.forEach(id => {
            const contador = document.getElementById(id)
            if (contador) contador.replaceChildren()
        })
    })
}

function mostrarEsqueletosDashboard() {
    const dashboard = document.querySelector(".dashboard")
    dashboard?.setAttribute("aria-busy", "true")
    LISTAS_DASHBOARD.forEach(({ id, filas, clase }) => {
        const lista = document.getElementById(id)
        if (lista) lista.replaceChildren(esqueletoContenedor("list", filas, clase || "skeleton-dashboard-list"))
    })
    const dona = document.getElementById("distribucion-dona-placeholder")
    if (dona) {
        dona.replaceChildren()
        const div = document.createElement("div")
        div.className = "dona-esqueleto"
        div.setAttribute("aria-hidden", "true")
        dona.appendChild(div)
    }
    const donaDivisa = document.getElementById("patrimonio-divisa-dona-placeholder")
    if (donaDivisa) {
        donaDivisa.replaceChildren()
        const div = document.createElement("div")
        div.className = "dona-esqueleto"
        div.setAttribute("aria-hidden", "true")
        donaDivisa.appendChild(div)
    }
    const donaActivos = document.getElementById("distribucion-activos-dona-placeholder")
    if (donaActivos) {
        donaActivos.replaceChildren()
        const div = document.createElement("div")
        div.className = "dona-esqueleto"
        div.setAttribute("aria-hidden", "true")
        donaActivos.appendChild(div)
    }
    VALORES_DASHBOARD.forEach(id => {
        const valor = document.getElementById(id)
        if (valor) valor.replaceChildren(esqueletoTexto("skeleton-value"))
    })
    DETALLES_DASHBOARD.forEach(id => {
        const detalle = document.getElementById(id)
        if (detalle) detalle.replaceChildren(esqueletoTexto())
    })
    CONTADORES_DASHBOARD.forEach(id => {
        const contador = document.getElementById(id)
        if (contador) contador.replaceChildren(esqueletoTexto("skeleton-badge"))
    })
    mostrarEstadoGrafico("cargando", "")
}

export async function init() {
    uid = sesion.uid
    const barraEdicion = document.getElementById("dashboard-edicion-bar")
    if (barraEdicion && barraEdicion.parentElement !== document.body) {
        document.body.appendChild(barraEdicion)
    }
    // Divisiva reactiva: se relee al entrar, no solo al importar el módulo.
    divisaActual = getDivisaPrincipal()
    periodoGrafico = obtenerPeriodo(sesion.getPreferencias()?.periodoEvolucion || PERIODO_POR_DEFECTO).id
    periodoFlujo = obtenerPeriodoFlujo(sesion.getPreferencias()?.periodoFlujo || PERIODO_FLUJO_POR_DEFECTO).id
    console.info("[INFO] Dashboard iniciado para UID:", uid)

    // La hoja del dashboard se inyecta de forma diferida. Hasta que esté
    // aplicada, style.css mantiene el grid oculto (anti-FOUC): sin esto se veía
    // como una lista vertical sin estilos durante la carga.
    await asegurarEstilos("dashboard")
    document.querySelector(".dashboard")?.classList.add("dashboard-estilos-listos")

    await cargarCardsVisiblesDashboard()
    // Posiciones explícitas desde el primer frame (esqueletos incluidos): sin
    // grid-auto-flow dense, la auto-colocación dejaría huecos hasta la recarga.
    reordenarDashboard()

    // Entrada escalonada de las cards del dashboard
    if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        document.querySelectorAll(".dashboard > [data-dashboard-card]").forEach((card, i) => {
            card.animate([{ opacity: 0 }, { opacity: 1 }], {
                duration: 800, delay: Math.min(i, 10) * 20, easing: "ease", fill: "backwards"
            })
        })
    }

    // 1) Pintar datos del localStorage inmediatamente (sin esperar red)
    // Esto reemplaza los esqueletos del render() con datos reales del último
    // conocido, dando sensación de carga instantánea.
    const cache = leerCacheDashboard()
    if (cache) {
        console.info("[INFO] Dashboard: pintando datos de localStorage")
        aplicarCacheDashboard(cache)
    }

    configurarDivisa()
    configurarPeriodos()
    configurarPeriodoFlujoDashboard()
    configurarCardsNavegacion()
    configurarMetas()
    configurarPresupuestos()
    configurarEdicionDashboard()
    configurarRefreshDashboard()

    // 2) Avisar a app.js que el dashboard está listo con esqueletos/datos de cache
    // para que quite body.loading y anime el logo a la navbar.
    document.dispatchEvent(new CustomEvent("dashboard-listo"))

    // 3) Cargar datos frescos en segundo plano (no bloquea la UI)
    try {
        await cargarTodo()
        // Se repite tras cargar los datos reales para que el orden de las
        // tarjetas se ajuste con sus alturas definitivas y no con esqueletos.
        reordenarDashboard()
        await actualizarGraficoPatrimonio()
    } finally {
        const dashboard = document.querySelector(".dashboard")
        dashboard?.classList.remove("dashboard-cargando")
        dashboard?.removeAttribute("aria-busy")
        configurarScrollFade()
        configurarScrollFadeApp()
    }
}

// Aplica los datos guardados en localStorage al DOM, reutilizando la misma
// lógica que actualizarUI() pero sin llamadas a red.
function aplicarCacheDashboard(cache) {
    if (!cache) return
    // Restaurar variables globales desde cache
    cuentas = cache.cuentas || []
    inversionesData = cache.inversionesData || null
    posicionesData = cache.posicionesData || []
    vencimientosData = cache.vencimientosData || null
    favoritosData = cache.favoritosData || []
    metasData = cache.metasData || []
    movimientosCompletosData = cache.movimientosCompletosData || []
    pendientesData = cache.pendientesData || []
    ordenesData = cache.ordenesData || []
    estrategiasData = cache.estrategiasData || []
    analiticaData = cache.analiticaData || null

    instanciasResueltas = true

    // Montar cards de instancia (cuenta:/activo:) con datos de cache
    montarCardsInstanciadas()

    // Pintar UI igual que actualizarUI() pero sin limpiar esqueletos (ya están)
    actualizarMovimientos()
    actualizarCuentasDesdeCache()
    actualizarPatrimonioDesdeCache()
    actualizarPatrimonioDivisa()
    actualizarInversiones(null)
    actualizarDistribucionActivos()
    actualizarVencimientos(null)
    actualizarFavoritos()
    actualizarMetas(null)
    actualizarPendientes(null)
    actualizarOrdenes(null)
    actualizarEstrategias(null)
    actualizarFlujoPeriodo()
    actualizarDeudas()
    actualizarPresupuestos()
    actualizarDistribucion()
    actualizarProgramados()
    actualizarAlertas()
    reordenarDashboard()
    repintarDivisasPatrimonio?.()
    aplicarMascaraValores()
}

// Versiones ligeras de actualizarCuentas/Patrimonio que usan stats del cache
function actualizarCuentasDesdeCache() {
    const stats = analiticaData
    if (!stats) return

    const { filas } = dimensionesCard("cuentas")
    if (filas === 2) {
        const listaEl = document.getElementById("cuentas-lista")
        if (!listaEl) return
        const cuentasConDinero = cuentas.filter(cuenta => {
            if (cuenta.esAbstracta === true) return false
            if (tieneHijas(cuenta, cuentas)) return false
            const esCredito = cuenta.tipo === "credito"
            return esCredito
                ? (Number(cuenta.deuda) || 0) > 0
                : (Number(cuenta.saldoInicial) || 0) > 0
        })
        const ultimoPorCuenta = new Map()
        for (const m of movimientosCompletosData) {
            const id = m.cuentaId
            if (!id) continue
            const fecha = tiempoFecha(m.fechaRealizacion) ?? tiempoFecha(m.fechaRegistro) ?? 0
            const previo = ultimoPorCuenta.get(id)
            if (previo === undefined || fecha > previo) ultimoPorCuenta.set(id, fecha)
        }
        cuentasConDinero.sort((a, b) => {
            const fa = ultimoPorCuenta.get(a.id) ?? 0
            const fb = ultimoPorCuenta.get(b.id) ?? 0
            return fb - fa
        })
        if (cuentasConDinero.length === 0) {
            listaEl.replaceChildren(tarjetaVacia("Sin cuentas con saldo."))
        } else {
            const visibles = cuentasConDinero.slice(0, limiteItemsLista(filas))
            listaEl.replaceChildren(contenidoDesdeFilas("tpl-dashboard-list-item", visibles, cuenta => {
                const esCredito = cuenta.tipo === "credito"
                const monto = esCredito
                    ? Math.max(0, Number(cuenta.deuda) || 0)
                    : Number(cuenta.saldoInicial) || 0
                const moneda = String(cuenta.moneda || cuenta.divisa || "pen").toLowerCase()
                return {
                    "item@class": "movimiento-item",
                    valores: {
                        "titulo": cuenta.nombre || "Cuenta",
                        "detalle": cuenta.tipo || "",
                        "valor@class": `dashboard-list-value${esCredito && monto > 0 ? " negative" : ""}`,
                        "valor-texto": formatearMontoDashboard(monto, moneda)
                    }
                }
            }))
        }
        actualizarScrollFade(listaEl)
        return
    }

    const totalEl = document.getElementById("total-cuentas")
    if (totalEl) totalEl.replaceChildren(document.createTextNode(cuentas.length))

    const detalleEl = document.getElementById("cuentas-detalle")
    if (detalleEl) {
        const hace7d = Date.now() - 7 * 24 * 60 * 60 * 1000
        const recientes = movimientosCompletosData.filter(m => {
            const f = tiempoFecha(m.fechaRealizacion) ?? tiempoFecha(m.fechaRegistro) ?? 0
            return f >= hace7d
        })
        const { ingresos, egresos } = calcularIngresosEgresos(recientes, divisaActual)
        const neto = ingresos.convertido - egresos.convertido
        const signo = neto >= 0 ? "+" : ""
        detalleEl.textContent = `7d: ${signo}${formatearMontoDashboard(neto, divisaActual)} (↑${formatearMontoDashboard(ingresos.convertido, divisaActual)} ↓${formatearMontoDashboard(egresos.convertido, divisaActual)})`
    }
}

function actualizarPatrimonioDesdeCache() {
    if (!analiticaData) return
    const valorEl = document.getElementById("patrimonio-valor")
    if (!valorEl) return

    const valor = convertirMonto(analiticaData.liquidez + analiticaData.inmovil + analiticaData.inversiones - analiticaData.deudas, "pen", divisaActual)
    valorEl.textContent = formatearMontoDashboard(valor, divisaActual)
    valorEl.classList.remove("positive", "negative")
    if (valor > 0) valorEl.classList.add("positive")
    else if (valor < 0) valorEl.classList.add("negative")

    // Desglose 1x2
    const liquidez = convertirMonto(analiticaData.liquidez, "pen", divisaActual)
    const inmovilizado = convertirMonto(analiticaData.inmovil, "pen", divisaActual)
    const inversiones = convertirMonto(analiticaData.inversiones, "pen", divisaActual)
    const deudas = convertirMonto(analiticaData.deudas, "pen", divisaActual)
    const liquidezEl = document.getElementById("patrimonio-liquidez")
    const inmovilizadoEl = document.getElementById("patrimonio-inmovilizado")
    const inversionesEl = document.getElementById("patrimonio-inversiones")
    const deudasEl = document.getElementById("patrimonio-deudas")
    if (liquidezEl) liquidezEl.replaceChildren(document.createTextNode(formatearMontoDashboard(liquidez, divisaActual)))
    if (inmovilizadoEl) inmovilizadoEl.replaceChildren(document.createTextNode(formatearMontoDashboard(inmovilizado, divisaActual)))
    if (inversionesEl) inversionesEl.replaceChildren(document.createTextNode(formatearMontoDashboard(inversiones, divisaActual)))
    if (deudasEl) deudasEl.replaceChildren(document.createTextNode(formatearMontoDashboard(deudas, divisaActual)))
}

function configurarRefreshDashboard() {
    if (eventosRefreshDashboardListos) return
    eventosRefreshDashboardListos = true
    window.addEventListener("movimientos-actualizados", () => {
        if (!document.getElementById("dashboard") && !document.querySelector(".dashboard")) return
        clearTimeout(timerRefreshDashboard)
        timerRefreshDashboard = setTimeout(async () => {
            // SIN invalidar la caché a propósito.
            //
            // Antes esto hacía cacheCapa.limpiar(uid), y era un error: al
            // escribir, cada repositorio ya invalida su propia clave
            // (movimientos, cuentas, posiciones, metas, snapshots). El
            // limpiar global no aportaba nada nuevo, pero sí tiraba las
            // colecciones que un movimiento NO toca —pendientes, órdenes,
            // estrategias, activos, trades, historial— obligando a releerlas
            // de Firestore en cada movimiento registrado, y en cada edición.
            //
            // Los datos se repintan sin esqueletos: el refresco ya solo pide
            // red para `movimientos` y `cuentas`, y vaciar las 24 cards para
            // enseñar un esqueleto un instante era lo que se notaba, no la
            // lectura.
            //
            // Si ya hay una carga en vuelo (p.ej. init() o recargarDatos()),
            // esperar a que termine y no iniciar una carga duplicada.
            if (cargaEnVuelo) {
                await cargaEnVuelo
                document.querySelector(".dashboard")?.removeAttribute("aria-busy")
                return
            }

            document.querySelector(".dashboard")?.setAttribute("aria-busy", "true")
            try {
                await cargarTodo()
                reordenarDashboard()
            } catch (error) {
                console.error("Error refrescando el dashboard:", error)
            } finally {
                document.querySelector(".dashboard")?.removeAttribute("aria-busy")
            }
        }, 150)
    })
    instalarSincronizacionPendientes()
}

export async function recargarDatos() {
    activarSpinLogo()
    mostrarEsqueletosDashboard()
    // Limpiar cache localStorage para forzar datos frescos en la próxima visita
    if (uid) {
        try { localStorage.removeItem(`${CACHE_KEY_PREFIX}${uid}`) } catch {}
    }
    try {
        // Si ya hay una carga en curso, esperar a que termine antes de
        // limpiar y volver a cargar. Así el usuario no pierde la petición
        // de recarga aunque haya una carga previa en vuelo.
        if (cargaEnVuelo) {
            await cargaEnVuelo
        }
        // Aquí el limpiar SÍ es correcto, y es la excepción deliberada al
        // camino de `movimientos-actualizados`: el usuario pidió recargar a
        // propósito, para traerse cambios hechos en otro dispositivo. Eso no
        // se puede deducir de ninguna invalidación granular porque aquí no
        // hubo ninguna escritura.
        cacheCapa.limpiar(uid)
        await cargarTodo()
        await actualizarGraficoPatrimonio()
    } catch (error) {
        console.error("Error recargando dashboard:", error)
    } finally {
        reordenarDashboard()
        document.querySelector(".dashboard")?.removeAttribute("aria-busy")
        desactivarSpinLogo()
    }
}

// ============================================
// CARGA GLOBAL
// ============================================

async function cargarTodo() {
    // Si ya hay una carga en curso, esperar a que termine y no iniciar una
    // duplicada. La carga en vuelo ya tiene su propia versión y escribirá el
    // estado cuando termine.
    if (cargaEnVuelo) {
        await cargaEnVuelo
        return
    }

    erroresCargaOpcionales = {}
    const miVersion = ++versionCarga

    const ejecutar = async () => {
        try {
            // Críticas: si cuentas o movimientos fallan, no hay dashboard.
            const [cuentasResp, movimientosResp] = await Promise.all([
                obtenerCuentas(uid),
                cargarMovimientos()
            ])

            // Si mientras tanto arrancó una carga más reciente, esta respuesta está
            // obsoleta: no se escribe el estado global ni se repinta.
            if (versionCarga !== miVersion) return

            // Opcionales: cada una se carga de forma independiente. Si una falla,
            // se registra el error y se usa un valor por defecto, sin bloquear el
            // resto del dashboard.
            let inversionesResp
            try { inversionesResp = await cargarInversiones() } catch (error) {
                erroresCargaOpcionales.inversiones = error
                inversionesResp = { valorTotal: 0, gananciaTotal: 0, cantidad: 0, posiciones: [], divisa: "pen", favoritos: [] }
            }
            let vencimientosResp
            try { vencimientosResp = await cargarVencimientos(cuentasResp, movimientosResp) } catch (error) {
                erroresCargaOpcionales.vencimientos = error
                vencimientosResp = { items: [], total: 0, vencidos: 0 }
            }
            let metasResp
            try { metasResp = await cargarMetas() } catch (error) {
                erroresCargaOpcionales.metas = error
                metasResp = []
            }
            let pendientesResp
            try { pendientesResp = await cargarPendientes() } catch (error) {
                erroresCargaOpcionales.pendientes = error
                pendientesResp = []
            }
            let ordenesResp
            try { ordenesResp = await cargarOrdenes() } catch (error) {
                erroresCargaOpcionales.ordenes = error
                ordenesResp = []
            }
            let estrategiasResp
            try { estrategiasResp = await cargarEstrategias() } catch (error) {
                erroresCargaOpcionales.estrategias = error
                estrategiasResp = []
            }

            // Las cuentas archivadas no se muestran en el dashboard: ni en las
            // cards, ni en el selector para añadirlas, ni en los cálculos. Sus
            // movimientos se conservan y vuelven a aparecer al restaurarlas.
            cuentas = cuentasResp.filter(cuenta => cuenta.estado !== "archivada")
            inversionesData = inversionesResp
            posicionesData = inversionesResp.posiciones || []
            vencimientosData = vencimientosResp
            favoritosData = inversionesResp.favoritos || []
            metasData = metasResp
            movimientosCompletosData = movimientosResp
            pendientesData = pendientesResp
            ordenesData = ordenesResp
            estrategiasData = estrategiasResp
            analiticaData = construirAnaliticaDashboard(movimientosResp)
            // Ya hay datos: a partir de aquí se puede saber qué cards de
            // cuenta/activo siguen apuntando a algo real.
            instanciasResueltas = true
            // El patrimonio se invalida aquí para que el próximo ciclo lo vuelva a
            // calcular: si no, tras un movimiento seguiría mostrando las cifras
            // de la carga anterior.
            patrimonioStats = null

            // Comprobación final antes de pintar: si una carga más reciente ya
            // empezó, esta respuesta está obsoleta.
            if (versionCarga !== miVersion) return

            await actualizarUI()
        } catch (error) {
            // Solo mostramos error global si esta carga sigue siendo la vigente.
            if (versionCarga !== miVersion) return
            console.error("Error cargando dashboard:", error)
            mostrarErrorCarga()
            limpiarEsqueletosDashboard()
        } finally {
            // Liberar la carga en vuelo solo si sigue siendo la vigente.
            if (versionCarga === miVersion) cargaEnVuelo = null
        }
    }

    const ejecucionPromise = ejecutar()
    cargaEnVuelo = ejecucionPromise
    return ejecucionPromise
}

async function cargarInversiones() {
    try {
        const data = await obtenerPosicionesConValor(uid)
        const posiciones = data.posiciones || []
        return {
            valorTotal: data.valorTotal || 0,
            gananciaTotal: data.gananciaTotal || 0,
            cantidad: data.cantidad || 0,
            // Las posiciones con su activo, para las cards de activo
            posiciones,
            // La divisa a la que ya fueron convertidos los totales
            divisa: data.divisa || "pen",
            // Posiciones cuyo activo está marcado como favorito
            favoritos: posiciones.filter(p => p.activo?.favorito === true)
        }
    } catch (error) {
        console.error("Error cargando inversiones:", error)
        return { valorTotal: 0, gananciaTotal: 0, cantidad: 0, posiciones: [], divisa: "pen", favoritos: [] }
    }
}

async function cargarMetas() {
    try {
        return await obtenerMetas(uid)
    } catch (error) {
        console.error("Error cargando metas:", error)
        return []
    }
}

async function cargarPendientes() {
    try {
        return await obtenerPendientes(uid, true)
    } catch (error) {
        console.error("Error cargando pendientes:", error)
        return []
    }
}

async function cargarOrdenes() {
    try {
        const ordenes = await obtenerOrdenes(uid)
        return ordenes.filter(orden => orden.estaPendiente)
    } catch (error) {
        console.error("Error cargando órdenes:", error)
        return []
    }
}

async function cargarEstrategias() {
    try {
        const estrategias = await obtenerEstrategias(uid)
        return estrategias
            .filter(estrategia => estrategia.activa)
            .map(estrategia => ({
                ...estrategia,
                proximaEjecucion: estrategia.proximaEjecucion ||
                    calcularProximaEjecucion(estrategia.frecuencia, estrategia.diaPreferido)
            }))
            .sort((a, b) => new Date(a.proximaEjecucion) - new Date(b.proximaEjecucion))
    } catch (error) {
        console.error("Error cargando estrategias:", error)
        return []
    }
}

/**
 * Acumula ingresos y gastos de una ventana deslizante de `dias` días.
 * El corte es a medianoche local y va hasta hoy incluido, así que "30D"
 * son los 30 días calendario que terminan hoy.
 */
function acumularFlujoDeslizante(movimientos, dias) {
    const limite = new Date()
    limite.setHours(0, 0, 0, 0)
    limite.setDate(limite.getDate() - (dias - 1))

    let ingresos = 0
    let gastos = 0
    let movimientosIngresos = 0
    let movimientosGastos = 0

    for (const movimiento of movimientos) {
        if (movimiento.tipo !== TIPOS_MOVIMIENTO.INGRESO && movimiento.tipo !== TIPOS_MOVIMIENTO.GASTO) continue
        const fecha = fechaDeMovimiento(movimiento)
        if (!fecha || Number.isNaN(fecha.getTime()) || fecha < limite) continue
        const monto = convertirMonto(
            Math.abs(montoDeMovimiento(movimiento)),
            divisaDeMovimiento(movimiento),
            divisaActual
        )
        if (movimiento.tipo === TIPOS_MOVIMIENTO.INGRESO) {
            ingresos += monto
            movimientosIngresos++
        } else {
            gastos += monto
            movimientosGastos++
        }
    }

    return {
        ingresos,
        gastos,
        balance: ingresos - gastos,
        movimientosIngresos,
        movimientosGastos,
        total: movimientosIngresos + movimientosGastos
    }
}

function construirAnaliticaDashboard(movimientos) {
    const ahora = new Date()
    const anio = ahora.getFullYear()
    const mes = ahora.getMonth()
    let ingresos = 0
    let gastos = 0

    for (const movimiento of movimientos) {
        if (movimiento.tipo !== TIPOS_MOVIMIENTO.INGRESO && movimiento.tipo !== TIPOS_MOVIMIENTO.GASTO) continue
        const fecha = fechaDeMovimiento(movimiento)
        if (!fecha || fecha.getFullYear() !== anio || fecha.getMonth() !== mes) continue
        const monto = convertirMonto(
            Math.abs(montoDeMovimiento(movimiento)),
            divisaDeMovimiento(movimiento),
            divisaActual
        )
        if (movimiento.tipo === TIPOS_MOVIMIENTO.INGRESO) ingresos += monto
        else gastos += monto
    }

    const balance = ingresos - gastos
    const tarjetas = cuentas.filter(cuenta => cuenta.tipo === "credito" && cuenta.estado !== "archivada" && cuenta.esPatrimonio !== false)
    const deudas = tarjetas.reduce((total, cuenta) => {
        return total + convertirMonto(Math.max(0, Number(cuenta.deuda) || 0), cuenta.moneda || "pen", divisaActual)
    }, 0)
    // El saldo se reparte entre liquidez e inmovil: lo que está en la divisa
    // base de un broker o un exchange no es dinero suelto, aunque esté en la
    // cuenta. Va en su propio bloque para que el reparto patrimonial lo
    // distinga de la liquidez de verdad.
    const saldos = cuentas
        .filter(cuenta => cuenta.tipo !== "credito" && cuenta.estado !== "archivada" && cuenta.esPatrimonio !== false)
        .reduce((acc, cuenta) => {
            const monto = convertirMonto(Number(cuenta.saldoInicial) || 0, cuenta.moneda || "pen", divisaActual)
            if (esSaldoInmovil(cuenta, cuentas)) acc.inmovil += monto
            else acc.liquidez += monto
            return acc
        }, { liquidez: 0, inmovil: 0 })
    const liquidez = saldos.liquidez
    const inmovil = saldos.inmovil
    const inversiones = convertirMonto(
        inversionesData?.valorTotal || 0,
        inversionesData?.divisa || divisaActual,
        divisaActual
    )
    const brutoDistribucion = Math.max(0, liquidez) + Math.max(0, inversiones) + Math.max(0, inmovil) + Math.max(0, deudas)
    const distribucion = [
        { label: "Liquidez", valor: Math.max(0, liquidez), clase: "liquidez" },
        { label: "Inversiones", valor: Math.max(0, inversiones), clase: "inversiones" },
        { label: "Inmovilizado", valor: Math.max(0, inmovil), clase: "inmovil" },
        { label: "Deudas", valor: Math.max(0, deudas), clase: "deudas" }
    ].map(item => ({
        ...item,
        porcentaje: brutoDistribucion > 0 ? (item.valor / brutoDistribucion) * 100 : 0
    }))

    const hoy = new Date()
    hoy.setHours(0, 0, 0, 0)
    const programados = (vencimientosData?.items || []).map(item => {
        const fecha = new Date(hoy)
        fecha.setDate(fecha.getDate() + Number(item.diasRestantes || 0))
        const cuenta = item.cuenta
        const divisa = item.divisa || cuenta?.moneda || "pen"
        const monto = convertirMonto(Math.abs(Number(item.monto) || 0), divisa, divisaActual)
        const titulo = item.tipo === "pendiente"
            ? item.titulo
            : item.tipo === "meta"
                ? item.titulo
                : item.tipo === "anualidad"
                    ? `Anualidad · ${item.titulo}`
                    : `Pago de tarjeta · ${item.titulo}`
        return { titulo, fecha, monto, tipo: item.tipo }
    })

    estrategiasData.forEach(estrategia => {
        const fecha = new Date(estrategia.proximaEjecucion)
        if (Number.isNaN(fecha.getTime())) return
        programados.push({
            titulo: `${estrategia.nombre} · ${estrategia.activoSimbolo}`,
            fecha,
            monto: convertirMonto(estrategia.montoFijo, estrategia.divisa, divisaActual),
            tipo: "estrategia"
        })
    })
    programados.sort((a, b) => a.fecha - b.fecha)

    const alertas = []
    ;(vencimientosData?.items || []).filter(item => item.vencido).forEach(item => {
        alertas.push({ titulo: `${item.titulo} está vencido`, detalle: item.subtitulo, nivel: "critico" })
    })
    tarjetas.forEach(cuenta => {
        const uso = nivelUsoDe(cuenta)
        if (uso.nivel !== "normal") {
            alertas.push({
                titulo: `${cuenta.nombre} · uso ${uso.porcentaje.toFixed(0)}%`,
                detalle: uso.nivel === "critico" ? "Uso crítico del límite" : "Uso elevado del límite",
                nivel: uso.nivel
            })
        }
    })
    cuentas
        .filter(cuenta => cuenta.tipo !== "credito" && cuenta.estado !== "archivada" && Number(cuenta.saldoInicial) < 0)
        .forEach(cuenta => {
            alertas.push({ titulo: `${cuenta.nombre} tiene saldo negativo`, detalle: "Revisa los movimientos de la cuenta", nivel: "aviso" })
        })
    estrategiasData.forEach(estrategia => {
        const fecha = new Date(estrategia.proximaEjecucion)
        if (!Number.isNaN(fecha.getTime()) && fecha < hoy) {
            alertas.push({ titulo: `${estrategia.nombre} está atrasada`, detalle: "Revisa la próxima ejecución", nivel: "critico" })
        }
    })

    return {
        ingresos,
        gastos,
        balance,
        tasaAhorro: ingresos > 0 ? (balance / ingresos) * 100 : null,
        tarjetasConDeuda: tarjetas.filter(cuenta => Number(cuenta.deuda) > 0).length,
        deudas,
        liquidez,
        inmovil,
        inversiones,
        brutoDistribucion,
        distribucion,
        programados,
        alertas,
        flujoPorPeriodo: PERIODOS_FLUJO.reduce((acumulado, periodo) => {
            acumulado[periodo.id] = acumularFlujoDeslizante(movimientos, periodo.dias)
            return acumulado
        }, {})
    }
}

function divisaDeMovimiento(movimiento) {
    if (movimiento.divisa) return String(movimiento.divisa).toLowerCase()
    const cuentaId = movimiento.cuenta || movimiento.cuentaOrigen
    const cuenta = cuentas.find(item => item.id === cuentaId)
    return cuenta?.moneda || "pen"
}

async function cargarMovimientos() {
    try {
        const lista = await obtenerMovimientos(uid)
        return lista
            .slice()
            .sort(compararMovimientosPorFecha)
    } catch (error) {
        console.error("Error cargando movimientos:", error)
        return []
    }
}

// Cantidad de "últimos movimientos" a mostrar, desde Configuración (2-5).
function cantidadMovimientosRecientes() {
    const prefs = sesion.getPreferencias()
    const n = Number.parseInt(prefs?.movimientosRecientes, 10)
    if (!Number.isFinite(n)) return 5
    return Math.min(5, Math.max(2, n))
}

async function cargarVencimientos(cuentasDeUsuario, movimientos = []) {
    try {
        const [pendientes, tarjetas, metas] = await Promise.all([
            obtenerPendientesConVencimiento(),
            obtenerTarjetasConPagoProximo(cuentasDeUsuario, movimientos),
            obtenerMetasConVencimiento()
        ])

        // Combinar y ordenar por días restantes ascendente
        const anualidades = obtenerAnualidadesConVencimiento(cuentasDeUsuario)
        const todos = [...pendientes, ...tarjetas, ...anualidades, ...metas]
        todos.sort((a, b) => a.diasRestantes - b.diasRestantes)

        return {
            items: todos,
            total: todos.length,
            vencidos: todos.filter(v => v.vencido).length
        }
    } catch (error) {
        console.error("Error cargando vencimientos:", error)
        return { items: [], total: 0, vencidos: 0 }
    }
}

async function obtenerPendientesConVencimiento() {
    const pendientes = await obtenerPendientes(uid, true)

    return pendientes
        .filter(p => p.fechaVencimiento)
        .map(p => {
            const dias = diasHasta(p.fechaVencimiento)
            return {
                tipo: "pendiente",
                id: p.id,
                titulo: p.concepto,
                subtitulo: p.tipo ? "Cobrar" : "Pagar",
                esCobrar: p.tipo,
                monto: p.monto,
                divisa: p.divisa,
                diasRestantes: dias,
                vencido: dias < 0,
                icono: "",
                pendiente: p
            }
        })
        .filter(v => v.diasRestantes <= DIAS_VENCIMIENTO)
}

async function obtenerMetasConVencimiento() {
    const metas = await obtenerMetas(uid)

    return metas
        .filter(m => m.fechaLimite && m.activa !== false && !m.completada)
        .map(m => {
            const dias = diasHasta(m.fechaLimite)
            return {
                tipo: "meta",
                id: m.id,
                titulo: m.nombre,
                subtitulo: "Meta de ahorro",
                monto: m.montoRestante,
                divisa: m.divisa,
                diasRestantes: dias,
                vencido: dias < 0,
                icono: "",
                meta: m
            }
        })
        .filter(v => v.diasRestantes <= DIAS_VENCIMIENTO)
}

function obtenerAnualidadesConVencimiento(listaCuentas) {
    return (listaCuentas || [])
        .filter(c => c.tipo === "credito" && c.estado !== "archivada")
        .map(c => ({ cuenta: c, proxima: proximaAnualidad(c) }))
        .filter(item => item.proxima)
        .map(item => ({
            tipo: "anualidad",
            id: `${item.cuenta.id}-anualidad`,
            titulo: item.cuenta.nombre,
            subtitulo: "Anualidad de tarjeta",
            monto: item.proxima.monto,
            divisa: item.cuenta.moneda || "pen",
            diasRestantes: diasHasta(item.proxima.fecha),
            vencido: false,
            icono: "",
            cuenta: item.cuenta
        }))
        .filter(v => v.diasRestantes <= DIAS_VENCIMIENTO)
}

function obtenerTarjetasConPagoProximo(listaCuentas, movimientos = []) {
    return (listaCuentas || [])
        .filter(c => c.tipo === "credito" && c.estado !== "archivada" && c.diaPago)
        .map(t => {
            const ciclo = estadoCicloDe(t, movimientos)
            return {
                tipo: "tarjeta",
                id: t.id,
                titulo: t.nombre,
                subtitulo: "Pago tarjeta",
                monto: Math.max(0, Number(t.deuda) || 0),
                divisa: t.moneda || "pen",
                diasRestantes: diasHastaDiaDelMes(t.diaPago),
                vencido: false,
                icono: "",
                cuenta: t,
                ciclo
            }
        })
        .filter(v => !v.ciclo.pagadoCompleto && v.monto > 0 && v.diasRestantes <= DIAS_VENCIMIENTO)
}

// ============================================
// UTILIDADES DE FECHAS
// ============================================

function diasHasta(fecha) {
    const hoy = new Date()
    hoy.setHours(0, 0, 0, 0)
    const objetivo = new Date(fecha)
    objetivo.setHours(0, 0, 0, 0)
    const diff = objetivo - hoy
    return Math.ceil(diff / (1000 * 60 * 60 * 24))
}

function diasHastaDiaDelMes(diaMes) {
    if (!diaMes || diaMes < 1 || diaMes > 31) return null
    const hoy = new Date()
    hoy.setHours(0, 0, 0, 0)
    const crear = (anio, mes) => {
        const ultimo = new Date(anio, mes + 1, 0).getDate()
        return new Date(anio, mes, Math.min(diaMes, ultimo))
    }
    let objetivo = crear(hoy.getFullYear(), hoy.getMonth())
    if (objetivo < hoy) objetivo = crear(hoy.getFullYear(), hoy.getMonth() + 1)
    return Math.round((objetivo - hoy) / 86400000)
}

// ============================================
// PATRIMONIO (fuente única: SnapshotServicio.calcularPatrimonio)
// ============================================

// ============================================
// ACTUALIZAR UI
// ============================================

async function actualizarUI() {
    // Las cards de cuenta/ activo se crean y pintan aquí: dependen de datos
    // que acaban de cargar, así que no pueden vivir en el render().
    // Cada actualizador* reemplaza su contenido específico (esqueleto → dato)
    // de forma incremental, así no hace falta limpiar todo el dashboard de golpe.
    montarCardsInstanciadas()
    // actualizarMovimientos va primero: si cualquier actualización posterior
    // falla, al menos la lista de movimientos queda pintada y no con esqueleto
    // permanente.
    actualizarMovimientos()
    await actualizarCuentas()
    await actualizarPatrimonio()
    actualizarPatrimonioDivisa()
    actualizarInversiones(erroresCargaOpcionales.inversiones)
    actualizarDistribucionActivos()
    actualizarVencimientos(erroresCargaOpcionales.vencimientos)
    actualizarFavoritos()
    actualizarMetas(erroresCargaOpcionales.metas)
    actualizarPendientes(erroresCargaOpcionales.pendientes)
    actualizarOrdenes(erroresCargaOpcionales.ordenes)
    actualizarEstrategias(erroresCargaOpcionales.estrategias)
    actualizarFlujoPeriodo()
    actualizarDeudas()
    actualizarPresupuestos()
    actualizarDistribucion()
    actualizarProgramados()
    actualizarAlertas()
    reordenarDashboard()
    // Con las cuentas ya cargadas, el toggle muestra las divisas reales.
    repintarDivisasPatrimonio?.()
    // Si el usuario ocultó las cifras, cada refresco las vuelve a enmascarar.
    aplicarMascaraValores()

    // Guardar snapshot en localStorage para próxima carga instantánea
    escribirCacheDashboard({
        cuentas,
        inversionesData,
        posicionesData,
        vencimientosData,
        favoritosData,
        metasData,
        movimientosCompletosData,
        pendientesData,
        ordenesData,
        estrategiasData,
        analiticaData
    })
}

// calcularPatrimonio() ya devuelve los totales por divisa, y tres cards los
// necesitan. Antes cada una llamaba por su cuenta y se leían las cuentas tres
// veces por refresco; se resuelve una vez por ciclo y se invalida al recargar.
async function obtenerPatrimonioStats() {
    if (!patrimonioStats) patrimonioStats = await calcularPatrimonio(uid)
    return patrimonioStats
}

async function actualizarCuentas() {
    let stats
    try {
        stats = await obtenerPatrimonioStats()
    } catch (error) {
        console.error("Error cargando cuentas:", error)
        stats = { totalCuentas: 0 }
    }

    const { filas } = dimensionesCard("cuentas")

    // 1x2: lista de cuentas que contienen dinero, excluyendo padres y abstractas,
    // ordenadas por última actualización (fecha del movimiento más reciente).
    if (filas === 2) {
        const listaEl = document.getElementById("cuentas-lista")
        if (!listaEl) return
        const cuentasConDinero = cuentas.filter(cuenta => {
            if (cuenta.esAbstracta === true) return false
            if (tieneHijas(cuenta, cuentas)) return false
            const esCredito = cuenta.tipo === "credito"
            return esCredito
                ? (Number(cuenta.deuda) || 0) > 0
                : (Number(cuenta.saldoInicial) || 0) > 0
        })
        // Último movimiento por cuenta, para ordenar por actualización.
        const ultimoPorCuenta = new Map()
        for (const m of movimientosCompletosData) {
            const id = m.cuentaId
            if (!id) continue
            const fecha = tiempoFecha(m.fechaRealizacion) ?? tiempoFecha(m.fechaRegistro) ?? 0
            const previo = ultimoPorCuenta.get(id)
            if (previo === undefined || fecha > previo) ultimoPorCuenta.set(id, fecha)
        }
        cuentasConDinero.sort((a, b) => {
            const fa = ultimoPorCuenta.get(a.id) ?? 0
            const fb = ultimoPorCuenta.get(b.id) ?? 0
            return fb - fa
        })
        if (cuentasConDinero.length === 0) {
            listaEl.replaceChildren(tarjetaVacia("Sin cuentas con saldo."))
        } else {
            const visibles = cuentasConDinero.slice(0, limiteItemsLista(filas))
            listaEl.replaceChildren(contenidoDesdeFilas("tpl-dashboard-list-item", visibles, cuenta => {
                const esCredito = cuenta.tipo === "credito"
                const monto = esCredito
                    ? Math.max(0, Number(cuenta.deuda) || 0)
                    : Number(cuenta.saldoInicial) || 0
                const moneda = String(cuenta.moneda || cuenta.divisa || "pen").toLowerCase()
                return {
                    "item@class": "movimiento-item",
                    valores: {
                        "titulo": cuenta.nombre || "Cuenta",
                        "detalle": cuenta.tipo || "",
                        "valor@class": `dashboard-list-value${esCredito && monto > 0 ? " negative" : ""}`,
                        "valor-texto": formatearMontoDashboard(monto, moneda)
                    }
                }
            }))
        }
        actualizarScrollFade(listaEl)
        return
    }

    // 1x1: métrica con número de cuentas y card sub (cuentas con saldo).
    const totalEl = document.getElementById("total-cuentas")
    if (totalEl) totalEl.replaceChildren(document.createTextNode(stats.totalCuentas ?? 0))

    const detalleEl = document.getElementById("cuentas-detalle")
    if (detalleEl) {
        // Entrada/Salida últimos 7 días (convertido a divisa actual)
        const hace7d = Date.now() - 7 * 24 * 60 * 60 * 1000
        const recientes = movimientosCompletosData.filter(m => {
            const f = tiempoFecha(m.fechaRealizacion) ?? tiempoFecha(m.fechaRegistro) ?? 0
            return f >= hace7d
        })
        const { ingresos, egresos } = calcularIngresosEgresos(recientes, divisaActual)
        const neto = ingresos.convertido - egresos.convertido
        const signo = neto >= 0 ? "+" : ""
        detalleEl.textContent = `7d: ${signo}${formatearMontoDashboard(neto, divisaActual)} (↑${formatearMontoDashboard(ingresos.convertido, divisaActual)} ↓${formatearMontoDashboard(egresos.convertido, divisaActual)})`
    }

    const detalleEl2 = document.getElementById("patrimonio-detalle")
    if (detalleEl2) {
        const liquidez = convertirMonto(stats.liquidezPEN, "pen", divisaActual)
        const inmovilizado = convertirMonto(stats.inmovilPEN, "pen", divisaActual)
        const inversiones = convertirMonto(stats.inversionesPEN, "pen", divisaActual)
        const deudas = convertirMonto(stats.deudasPEN, "pen", divisaActual)
        const liquidezEl = document.getElementById("patrimonio-liquidez")
        const inmovilizadoEl = document.getElementById("patrimonio-inmovilizado")
        const inversionesEl = document.getElementById("patrimonio-inversiones")
        const deudasEl = document.getElementById("patrimonio-deudas")
        if (liquidezEl) liquidezEl.replaceChildren(document.createTextNode(formatearMontoDashboard(liquidez, divisaActual)))
        if (inmovilizadoEl) inmovilizadoEl.replaceChildren(document.createTextNode(formatearMontoDashboard(inmovilizado, divisaActual)))
        if (inversionesEl) inversionesEl.replaceChildren(document.createTextNode(formatearMontoDashboard(inversiones, divisaActual)))
        if (deudasEl) deudasEl.replaceChildren(document.createTextNode(formatearMontoDashboard(deudas, divisaActual)))
    }
}

async function actualizarPatrimonio() {
    const stats = await obtenerPatrimonioStats()
    const valorEl = document.getElementById("patrimonio-valor")

    if (!valorEl) return

    const valor = convertirMonto(stats.patrimonio, "pen", divisaActual)
    valorEl.textContent = formatearMontoDashboard(valor, divisaActual)

    valorEl.classList.remove("positive", "negative")
    if (valor > 0) valorEl.classList.add("positive")
    else if (valor < 0) valorEl.classList.add("negative")

    // Actualizar desglose 1x2 (distribución patrimonial)
    const liquidezEl = document.getElementById("patrimonio-liquidez")
    const inmovilizadoEl = document.getElementById("patrimonio-inmovilizado")
    const inversionesEl = document.getElementById("patrimonio-inversiones")
    const deudasEl = document.getElementById("patrimonio-deudas")
    if (liquidezEl || inmovilizadoEl || inversionesEl || deudasEl) {
        const liquidez = convertirMonto(stats.liquidezPEN, "pen", divisaActual)
        const inmovilizado = convertirMonto(stats.inmovilPEN, "pen", divisaActual)
        const inversiones = convertirMonto(stats.inversionesPEN, "pen", divisaActual)
        const deudas = convertirMonto(stats.deudasPEN, "pen", divisaActual)
        if (liquidezEl) liquidezEl.replaceChildren(document.createTextNode(formatearMontoDashboard(liquidez, divisaActual)))
        if (inmovilizadoEl) inmovilizadoEl.replaceChildren(document.createTextNode(formatearMontoDashboard(inmovilizado, divisaActual)))
        if (inversionesEl) inversionesEl.replaceChildren(document.createTextNode(formatearMontoDashboard(inversiones, divisaActual)))
        if (deudasEl) deudasEl.replaceChildren(document.createTextNode(formatearMontoDashboard(deudas, divisaActual)))
    }
}

function actualizarInversiones(error) {
    const valorEl = document.getElementById("inversiones-valor")
    const detalleEl = document.getElementById("inversiones-detalle")
    const cardEl = document.getElementById("card-inversiones")
    const listaEl = document.getElementById("inversiones-lista")

    if (!inversionesData) return

    // 1x2: lista de posiciones ordenadas por última actualización (más reciente primero).
    if (listaEl) {
        if (error) {
            listaEl.replaceChildren(tarjetaVacia("Error al cargar inversiones"))
            actualizarScrollFade(listaEl)
            cardEl?.classList.remove("positive", "negative")
            return
        }
        const posiciones = (inversionesData.posiciones || [])
            .filter(pos => (Number(pos.cantidad) || 0) > 0)
            .sort((a, b) => {
                const fa = tiempoFecha(a.ultimaActualizacion) ?? 0
                const fb = tiempoFecha(b.ultimaActualizacion) ?? 0
                return fb - fa
            })
        if (posiciones.length === 0) {
            listaEl.replaceChildren(tarjetaVacia("Sin posiciones activas."))
        } else {
            const visibles = posiciones.slice(0, limiteItemsLista(2))
            listaEl.replaceChildren(contenidoDesdeFilas("tpl-dashboard-list-item", visibles, pos => {
                const activo = pos.activo || {}
                const valorNativo = (Number(pos.cantidad) || 0) * (Number(pos.precioPromedio) || 0)
                const valor = convertirMonto(valorNativo, pos.divisa || "usd", divisaActual)
                return {
                    "item@class": "movimiento-item",
                    valores: {
                        "titulo": activo.nombre || pos.activoId,
                        "detalle": activo.tipo || "",
                        "valor@class": "dashboard-list-value",
                        "valor-texto": formatearMontoDashboard(valor, divisaActual)
                    }
                }
            }))
        }
        actualizarScrollFade(listaEl)
        return
    }

    if (!valorEl) return

    // Estado visual silencioso cuando la sección falló al cargar.
    if (error) {
        if (detalleEl) detalleEl.textContent = "Error al cargar esta sección"
        valorEl.textContent = "—"
        cardEl?.classList.remove("positive", "negative")
        return
    }

    if (inversionesData.cantidad === 0) {
        valorEl.textContent = formatearMonto(0, divisaActual)
        if (detalleEl) detalleEl.textContent = "Sin posiciones"
        cardEl?.classList.remove("positive", "negative")
        return
    }

    // `valorTotal` ya viene convertido a `inversionesData.divisa`; una sola
    // conversión hasta la divisa elegida en el selector (nada de doble).
    const valorConvertido = convertirMonto(
        inversionesData.valorTotal,
        inversionesData.divisa,
        divisaActual
    )

    valorEl.textContent = formatearMontoDashboard(valorConvertido, divisaActual)

    if (detalleEl) {
        const signo = inversionesData.gananciaTotal >= 0 ? "+" : ""
        detalleEl.textContent =
            `${signo}${formatearMontoDashboard(inversionesData.gananciaTotal, inversionesData.divisa)}` +
            ` · ${inversionesData.cantidad} posici${inversionesData.cantidad === 1 ? "ón" : "ones"}`
    }

    cardEl?.classList.remove("positive", "negative")
    if (inversionesData.gananciaTotal > 0) cardEl?.classList.add("positive")
    else if (inversionesData.gananciaTotal < 0) cardEl?.classList.add("negative")
}

function actualizarVencimientos(error) {
    const cantidadEl = document.getElementById("vencimientos-cantidad")
    const detalleEl = document.getElementById("vencimientos-detalle")
    const cardEl = document.getElementById("card-vencimientos")

    if (!cantidadEl || !vencimientosData) return

    // Estado visual silencioso cuando la sección falló al cargar.
    if (error) {
        cantidadEl.textContent = "—"
        if (detalleEl) detalleEl.textContent = "Error al cargar esta sección"
        cardEl?.classList.remove("positive", "negative")
        return
    }

    if (dimensionesCard("vencimientos").filas === 3) {
        const lista = document.getElementById("vencimientos-lista")
        if (!lista) return
        cantidadEl.textContent = vencimientosData.total
        cardEl?.classList.toggle("negative", vencimientosData.vencidos > 0)
        if (vencimientosData.items.length === 0) {
            lista.replaceChildren(tarjetaVacia(`Sin vencimientos en los próximos ${DIAS_VENCIMIENTO} días`))
            actualizarScrollFade(lista)
            return
        }
        // Ya vienen ordenados por días restantes: lo más urgente, primero.
        lista.replaceChildren(contenidoDesdeFilas(
            "tpl-dashboard-list-item",
            vencimientosData.items.slice(0, limiteItemsLista(3)),
            v => ({
                valores: {
                    "titulo": v.titulo,
                    "detalle": v.diasRestantes == null ? v.subtitulo : `${v.subtitulo} · ${textoDias(v.diasRestantes)}`,
                    "valor@class": `dashboard-list-value ${v.tipo === "pendiente" ? (v.esCobrar ? "positive" : "negative") : (v.vencido ? "negative" : "")}`,
                    "valor-texto": formatearMontoDashboard(v.monto, v.divisa)
                }
            })
        ))
        actualizarScrollFade(lista)
        return
    }

    cantidadEl.textContent = vencimientosData.total

    if (detalleEl) {
        if (vencimientosData.total === 0) {
            detalleEl.textContent = `Sin vencimientos en los próximos ${DIAS_VENCIMIENTO} días`
        } else {
            const vencidos = vencimientosData.vencidos
            let resumen = `${vencimientosData.total} en los próximos ${DIAS_VENCIMIENTO} días`
            if (vencidos > 0) {
                resumen += ` · ${vencidos} vencido${vencidos === 1 ? "" : "s"}`
            }
            detalleEl.textContent = resumen
        }
    }

    cardEl?.classList.remove("positive", "negative")
    if (vencimientosData.vencidos > 0) cardEl?.classList.add("negative")
}

function mostrarErrorCarga() {
    const detalleEl = document.getElementById("patrimonio-detalle")
    if (detalleEl) detalleEl.textContent = "Error al cargar datos"
    LISTAS_DASHBOARD.forEach(({ id }) => {
        const lista = document.getElementById(id)
        if (lista) {
            lista.replaceChildren(tarjetaVacia("No se pudieron cargar estos datos."))
            actualizarScrollFade(lista)
        }
    })
    VALORES_DASHBOARD.forEach(id => {
        const valor = document.getElementById(id)
        if (valor) valor.textContent = "—"
    })
    DETALLES_DASHBOARD.forEach(id => {
        const detalle = document.getElementById(id)
        if (detalle) detalle.textContent = "—"
    })
    CONTADORES_DASHBOARD.forEach(id => {
        const contador = document.getElementById(id)
        if (contador) contador.textContent = "—"
    })
}

// Ordena pendientes: vencidos (más antiguos primero) → próximos (más cercanos primero) → sin fecha
function ordenarPendientesPorVencimiento(pendientes) {
    const hoy = new Date()
    hoy.setHours(0, 0, 0, 0)

    const conFecha = []
    const sinFecha = []

    for (const p of pendientes) {
        if (p.fechaVencimiento) {
            const venc = new Date(p.fechaVencimiento)
            // Fecha inválida (NaN) se trata como sin fecha
            if (Number.isNaN(venc.getTime())) {
                sinFecha.push(p)
                continue
            }
            venc.setHours(0, 0, 0, 0)
            p._vencimientoNormalizado = venc
            conFecha.push(p)
        } else {
            sinFecha.push(p)
        }
    }

    // Vencidos: vencimiento < hoy, ordenados por más antiguo primero (más urgente)
    const vencidos = conFecha.filter(p => p._vencimientoNormalizado < hoy)
        .sort((a, b) => a._vencimientoNormalizado - b._vencimientoNormalizado)

    // Próximos: vencimiento >= hoy, ordenados por más cercano primero
    const proximos = conFecha.filter(p => p._vencimientoNormalizado >= hoy)
        .sort((a, b) => a._vencimientoNormalizado - b._vencimientoNormalizado)

    // Limpiar propiedad temporal
    for (const p of conFecha) delete p._vencimientoNormalizado

    return [...vencidos, ...proximos, ...sinFecha]
}

function actualizarPendientes(error) {
    const lista = document.getElementById("pendientes-lista")
    const cantidadEl = document.getElementById("pendientes-cantidad")
    if (!lista) return

    // Estado visual silencioso cuando la sección falló al cargar.
    if (error) {
        if (cantidadEl) cantidadEl.textContent = "—"
        lista.replaceChildren(tarjetaVacia("Error al cargar esta sección"))
        actualizarScrollFade(lista)
        return
    }

    if (cantidadEl) cantidadEl.textContent = pendientesData.length
    if (pendientesData.length === 0) {
        lista.replaceChildren(tarjetaVacia("No tienes cobros ni pagos pendientes."))
        actualizarScrollFade(lista)
        return
    }

    // Ordenar sin mutar el array original
    const pendientesOrdenados = ordenarPendientesPorVencimiento([...pendientesData])

    lista.replaceChildren(contenidoDesdeFilas("tpl-dashboard-list-item", pendientesOrdenados, pendiente => {
        const clase = pendiente.tipo ? "positive" : "negative"
        const signo = pendiente.tipo ? "+" : "−"
        const detalle = pendiente.fechaVencimiento
            ? `Vence ${formatearFecha(pendiente.fechaVencimiento)}`
            : pendiente.tipoTexto
        return {
            valores: {
                "titulo": pendiente.concepto,
                "detalle": detalle,
                "valor@class": `dashboard-list-value ${clase}`,
                "valor-texto": `${signo} ${formatearMontoDashboard(pendiente.monto, pendiente.divisa)}`
            }
        }
    }))
    actualizarScrollFade(lista)
}

// ============================================
// ÓRDENES
// ============================================
// Antes la card mezclaba las tres estados en la lista y el badge contaba
// todas, así que no se distinguía lo accionable de lo histórico. Ahora:
//   · el badge cuenta solo las PENDIENTES (las que vigilan un precio),
//   · la lista muestra las pendientes con lo lejos que está el precio actual
//     del precio de disparo —que es lo único accionable de una orden—,
//   · el pie resume cuántas hay ejecutadas y canceladas.
// Si no hay pendientes, la lista lo dice y el pie da el resumen.


// Último precio conocido por símbolo, tomado de las posiciones abiertas. Una
// orden puede apuntar a un activo del que no se tiene posición, y entonces no
// hay contra qué medir la distancia.
function preciosPorSimbolo() {
    const mapa = new Map()
    for (const posicion of posicionesData) {
        const simbolo = String(posicion.activo?.simbolo || posicion.activo?.nombre || "").toUpperCase()
        if (!simbolo) continue
        mapa.set(simbolo, Number(posicion.activo.ultimoPrecio) || 0)
    }
    return mapa
}

// Distancia porcentual entre el precio actual y el de disparo, en valor
// absoluto y con signo que indique hacia dónde se mueve el precio. Un 0
// significa "en el precio de disparo": la orden debería disparar ya.
function distanciaAlDisparo(orden, precioActual) {
    if (!precioActual || precioActual <= 0 || !orden.precioDisparo) return null
    return ((precioActual - orden.precioDisparo) / orden.precioDisparo) * 100
}

// Órdenes: la lista muestra como máximo 3 pendientes en 1x2 (2 filas = 3 items), 1 en 1x1.

function actualizarOrdenes(error) {
    const lista = document.getElementById("ordenes-lista")
    const cantidadEl = document.getElementById("ordenes-cantidad")
    const detalleEl = document.getElementById("ordenes-detalle")
    if (!lista) return

    // Estado visual silencioso cuando la sección falló al cargar.
    if (error) {
        if (cantidadEl) cantidadEl.textContent = "—"
        if (cantidadEl) cantidadEl.hidden = false
        if (detalleEl) detalleEl.textContent = "Error al cargar esta sección"
        lista.replaceChildren(tarjetaVacia("Error al cargar esta sección"))
        actualizarScrollFade(lista)
        return
    }

    const pendientes = ordenesData.filter(orden => orden.estaPendiente)
    const ejecutadas = ordenesData.filter(orden => orden.fueEjecutada).length
    const canceladas = ordenesData.length - pendientes.length - ejecutadas

    if (cantidadEl) {
        cantidadEl.textContent = pendientes.length
        cantidadEl.hidden = pendientes.length === 0
    }

    const resumen = [ejecutadas > 0 ? `${ejecutadas} ejecutada${ejecutadas === 1 ? "" : "s"}` : "",
        canceladas > 0 ? `${canceladas} cancelada${canceladas === 1 ? "" : "s"}` : ""]
        .filter(Boolean)
        .join(" · ")
    if (detalleEl) {
        detalleEl.textContent = resumen
    }

    if (pendientes.length === 0) {
        lista.replaceChildren(tarjetaVacia("No tienes órdenes pendientes."))
        actualizarScrollFade(lista)
        return
    }

    const precios = preciosPorSimbolo()

    const limiteOrdenes = limiteItemsLista(dimensionesCard("ordenes").filas)
    const fragmento = contenidoDesdeFilas("tpl-dashboard-list-item", pendientes.slice(0, limiteOrdenes), orden => {
        const precioActual = precios.get(String(orden.activo || "").toUpperCase()) || 0
        const distancia = distanciaAlDisparo(orden, precioActual)
        // Por debajo del 2% la orden está a punto de saltar: se resalta.
        const claseDistancia = distancia === null ? "" : Math.abs(distancia) <= 2 ? "critico" : ""
        const detalle = distancia === null
            ? `${orden.tipoLabel} · ${orden.direccionLabel} · sin precio`
            : `${orden.tipoLabel} · ${orden.direccionLabel} · a ${Math.abs(distancia).toFixed(1)}% del disparo`

        return {
            valores: {
                "titulo": orden.activo,
                "detalle@class": claseDistancia ? `dashboard-list-detail ${claseDistancia}` : "dashboard-list-detail",
                "detalle": detalle,
                "valor-texto": formatearMontoDashboard(orden.precioDisparo, orden.divisa)
            }
        }
    })
    if (pendientes.length > limiteOrdenes) {
        fragmento.appendChild(tarjetaVacia(`y ${pendientes.length - limiteOrdenes} más…`))
    }
    lista.replaceChildren(fragmento)
    actualizarScrollFade(lista)
}

function actualizarEstrategias(error) {
    const lista = document.getElementById("estrategias-lista")
    const cantidadEl = document.getElementById("estrategias-cantidad")
    if (!lista) return

    // Estado visual silencioso cuando la sección falló al cargar.
    if (error) {
        if (cantidadEl) cantidadEl.textContent = "—"
        lista.replaceChildren(tarjetaVacia("Error al cargar esta sección"))
        actualizarScrollFade(lista)
        return
    }

    if (cantidadEl) cantidadEl.textContent = estrategiasData.length
    if (estrategiasData.length === 0) {
        lista.replaceChildren(tarjetaVacia("No tienes estrategias activas."))
        actualizarScrollFade(lista)
        return
    }

    const limiteEstrategias = limiteItemsLista(dimensionesCard("estrategias").filas)
    lista.replaceChildren(contenidoDesdeFilas("tpl-dashboard-list-item", estrategiasData.slice(0, limiteEstrategias), estrategia => {
        const cuenta = cuentas.find(item => item.id === estrategia.cuentaId)
        const controlCuenta = cuenta
            ? contenidoDesdeTemplate("tpl-dashboard-estrategia-cuenta", {
                valores: {
                    "btn@data-dashboard-cuenta-estrategia": estrategia.cuentaId,
                    "nombre": cuenta.nombre
                },
                html: { icono: icono("landmark", 11) }
            })
            : null
        return {
            valores: {
                "item@class": "dashboard-list-item estrategia-dashboard-item",
                "titulo": estrategia.nombre,
                "detalle": `${estrategia.activoSimbolo} · ${formatearProximaEjecucion(estrategia.proximaEjecucion)}`,
                "valor-texto": formatearMontoDashboard(estrategia.montoFijo, estrategia.divisa)
            },
            html: { extra: controlCuenta }
        }
    }))
    actualizarScrollFade(lista)
}

function actualizarFlujoPeriodo() {
    const datos = analiticaData?.flujoPorPeriodo?.[periodoFlujo]
    const gastosEl = document.getElementById("gastos-periodo-valor")
    const ingresosEl = document.getElementById("ingresos-periodo-valor")
    const balanceEl = document.getElementById("balance-periodo-valor")

    // Cada card se pinta por separado: se pueden ocultar Gastado e Ingresado y
    // dejar solo Balance, y el guard anterior (que exigía las tres) le dejaba
    // el esqueleto pegado para siempre.
    if (!datos) {
        [gastosEl, ingresosEl, balanceEl]
            .forEach(el => el?.replaceChildren())
        return
    }

    if (gastosEl) gastosEl.textContent = formatearMontoDashboard(datos.gastos, divisaActual)

    if (ingresosEl) ingresosEl.textContent = formatearMontoDashboard(datos.ingresos, divisaActual)

    if (balanceEl) balanceEl.textContent = formatearMontoDashboard(datos.balance, divisaActual)

    document.getElementById("card-balance-periodo")?.classList.toggle("positive", datos.balance > 0)
    document.getElementById("card-balance-periodo")?.classList.toggle("negative", datos.balance < 0)
}

function actualizarDeudas() {
    const valorEl = document.getElementById("deudas-valor")
    const detalleEl = document.getElementById("deudas-detalle")
    const cardEl = document.getElementById("card-deudas")
    if (!valorEl || !analiticaData) {
        if (valorEl) valorEl.textContent = ""
        if (detalleEl) detalleEl.textContent = ""
        return
    }

    valorEl.textContent = formatearMontoDashboard(analiticaData.deudas, divisaActual)
    if (detalleEl) {
        const proximo = analiticaData.programados.find(item => item.tipo === "tarjeta")
        detalleEl.textContent = proximo
            ? `Próximo pago: ${proximo.fecha.toLocaleDateString("es-PE", { day: "2-digit", month: "2-digit" })}`
            : `${analiticaData.tarjetasConDeuda} tarjeta${analiticaData.tarjetasConDeuda === 1 ? "" : "s"} con deuda`
    }
    cardEl?.classList.toggle("negative", analiticaData.deudas > 0)
}

// Misma paleta que las barras de `.distribucion-barra`: el anillo y las
// barras deben contar con los mismos colores. Los cuatro bloques de la
// distribución patrimonial usan una paleta FIJA (la misma en los dos temas);
// el resto de gráficos siguen con las variables del tema.
const COLORES_DISTRIBUCION = {
    liquidez: "--distribucion-liquidez",
    inversiones: "--distribucion-inversiones",
    inmovil: "--distribucion-inmovil",
    deudas: "--distribucion-deudas",
    accion: "--violet",
    etf: "--aqua",
    cripto: "--orange",
    bono: "--piggie",
    otros: "--cappuccino",
    pen: "--orange",
    usd: "--violet",
    eur: "--piggie",
    usdt: "--aqua"
}

// La dona solo se recrea si cambió la composición: comparar huellas evita
// redibujar en cada refresco del dashboard cuando el reparto no varió. La
// huella va por canvas porque hay dos donas de distribución (patrimonio y
// tipos de activo).
const huellasDonaDistribucion = new Map()
let ultimaDonaDivisa = ""

async function dibujarDonaDivisa(items) {
    const contenedor = document.getElementById("patrimonio-divisa-dona-placeholder")
    if (!contenedor) return
    if (!items || items.length === 0) {
        contenedor.replaceChildren()
        return
    }

    const huella = items.map(item => `${item.clave}:${item.valor}`).join("|")
    if (huella === ultimaDonaDivisa && contenedor.querySelector("canvas")) return
    ultimaDonaDivisa = huella

    let canvas = contenedor.querySelector("canvas")
    if (!canvas) {
        contenedor.replaceChildren()
        canvas = document.createElement("canvas")
        canvas.id = "patrimonio-divisa-dona"
        contenedor.appendChild(canvas)
    }

    if (!document.getElementById("patrimonio-divisa-dona")) return

    await crearGraficoDistribucion("patrimonio-divisa-dona", {
        labels: items.map(item => item.etiqueta),
        data: items.map(item => convertirMonto(item.valor, item.clave, divisaActual)),
        colores: items.map(item => COLORES_DISTRIBUCION[item.clave] || "--positive")
    }, {
        chartKey: "patrimonio-divisa-dona",
        formatear: monto => formatearMontoDashboard(monto, divisaActual)
    })
}

// Hay dos cards con dona de distribución (patrimonio y tipos de activo), así
// que contenedor, canvas y chartKey se reciben por parámetro: antes la función
// escribía siempre en el contenedor de patrimonio.
async function dibujarDonaDistribucion(items, contenedorId, canvasId, chartKey) {
    const contenedor = document.getElementById(contenedorId)
    if (!contenedor) return
    if (!items || items.length === 0) {
        contenedor.replaceChildren()
        return
    }

    const huella = items.map(item => `${item.clase}:${item.valor}`).join("|")
    if (huella === huellasDonaDistribucion.get(canvasId) && contenedor.querySelector("canvas")) return
    huellasDonaDistribucion.set(canvasId, huella)

    let canvas = contenedor.querySelector("canvas")
    if (!canvas) {
        // Quitar el esqueleto antes de pintar: si no, dona y esqueleto se
        // superponen en el mismo contenedor.
        contenedor.replaceChildren()
        canvas = document.createElement("canvas")
        canvas.id = canvasId
        contenedor.appendChild(canvas)
    }

    // `limpiarEsqueletosDashboard()` puede borrar el placeholder mientras
    // esperamos a que cargue Chart.js. Verificar que el canvas sigue vivo.
    if (!document.getElementById(canvasId)) return

    await crearGraficoDistribucion(canvasId, {
        labels: items.map(item => item.label),
        data: items.map(item => item.valor),
        colores: items.map(item => COLORES_DISTRIBUCION[item.clase] || "--distribucion-liquidez")
    }, {
        chartKey,
        formatear: monto => formatearMontoDashboard(monto, divisaActual)
    })
}

/* Aplica el ancho de cada barra de distribución vía variable CSS
   (el width vive en .distribucion-barra .barra-progreso). */
function aplicoAnchoBarras(lista, items) {
    const barras = lista.querySelectorAll(".distribucion-barra .barra-progreso")
    barras.forEach((barra, i) => {
        if (!items[i]) return
        const pct = items[i].porcentaje
        barra.style.display = "block"
        barra.style.width = `${pct}%`
    })
}

function actualizarDistribucion() {
    const { filas } = dimensionesCard("distribucion")
    const lista = document.getElementById("distribucion-lista")
    const totalEl = document.getElementById("distribucion-total")
    const donaPlaceholder = document.getElementById("distribucion-dona-placeholder")
    const cardEl = document.getElementById("card-distribucion")
    if (!lista) return

    try {

        if (!analiticaData) {
            lista.replaceChildren(tarjetaVacia("Sin patrimonio para distribuir"))
            actualizarScrollFade(lista)
            if (totalEl) totalEl.textContent = ""
            if (cardEl) cardEl.classList.remove("card-error")
            return
        }

        // Recalcular porcentajes basándose en los valores reales para que la
        // lista y la dona siempre usen los mismos datos y los porcentajes
        // siempre sumen 100%.
        const items = analiticaData.distribucion.map(item => ({
            ...item,
            valor: Math.max(0, item.valor)
        }))
        const total = items.reduce((sum, item) => sum + item.valor, 0)
        // Orden por valor descendente (mayor participación primero)
        const itemsConPorcentaje = items
            .map(item => ({
                ...item,
                porcentaje: total > 0 ? (item.valor / total) * 100 : 0
            }))
            .sort((a, b) => b.valor - a.valor)

        if (totalEl) totalEl.textContent = formatearMontoDashboard(total, divisaActual)

        if (total <= 0 || itemsConPorcentaje.length === 0) {
            lista.replaceChildren(tarjetaVacia("Sin patrimonio para distribuir"))
            actualizarScrollFade(lista)
            if (cardEl) cardEl.classList.remove("card-error")
            return
        }

        lista.replaceChildren(contenidoDesdeFilas("tpl-distribucion-item", itemsConPorcentaje, item => ({
            valores: {
                "etiqueta": item.label,
                "porcentaje": `${item.porcentaje.toFixed(0)}%`,
                "barra-clase@data-clase": item.clase,
                "valor": formatearMontoDashboard(item.valor, divisaActual)
            }
        })))

        if (filas >= 2) {
            aplicoAnchoBarras(lista, itemsConPorcentaje)
        }
        actualizarScrollFade(lista)

        if (filas === 3 && donaPlaceholder) {
            dibujarDonaDistribucion(
                itemsConPorcentaje,
                "distribucion-dona-placeholder",
                "distribucion-dona",
                "distribucion-dashboard"
            ).catch(() => {})
        }

        if (cardEl) cardEl.classList.remove("card-error")
    } catch (error) {
        console.error("Error actualizando distribución:", error)
        if (lista) lista.replaceChildren(tarjetaVacia("Error al cargar distribución patrimonial"))
        if (cardEl) cardEl.classList.add("card-error")
    }
}

// ============================================
// DISTRIBUCIÓN POR TIPO DE ACTIVO
// ============================================
// Complementa a "Distribución patrimonial", que reparte el total entre
// liquidez / inversiones / deudas. Esta reparte solo la cartera: qué clase de
// activo se lleva cada parte de lo invertido. Se agrupa por `activo.tipo` de
// las posiciones abiertas, que es el dato que ya trae la card de cada activo.

const CLASES_TIPO_ACTIVO = {
    accion: "accion",
    etf: "etf",
    crypto: "cripto",
    bono: "bono",
    otros: "otros"
}

// Orden fijo de los 5 tipos de activo para Distribución por tipo de activo.
// PO: mostrar siempre los 5 tipos en este orden, aunque tengan 0%.
const ORDEN_TIPOS_ACTIVO = ["accion", "etf", "crypto", "bono", "otros"]

function actualizarDistribucionActivos() {
    const { filas } = dimensionesCard("distribucion-activos")
    const lista = document.getElementById("distribucion-activos-lista")
    const donaPlaceholder = document.getElementById("distribucion-activos-dona-placeholder")
    const cardEl = document.getElementById("card-distribucion-activos")
    if (!lista) return

    try {

        if (!posicionesData || posicionesData.length === 0) {
            if (donaPlaceholder) donaPlaceholder.replaceChildren()
            lista.replaceChildren(tarjetaVacia("Sin posiciones abiertas"))
            actualizarScrollFade(lista)
            if (cardEl) cardEl.classList.remove("card-error")
            return
        }

        const porTipo = new Map()
        for (const posicion of posicionesData) {
            const activo = posicion.activo || {}
            const tipo = String(activo.tipo || "accion").toLowerCase()
            const cantidad = Number(posicion.cantidad) || 0
            const ultimoPrecio = Number(activo.ultimoPrecio) || 0
            if (cantidad <= 0 || ultimoPrecio <= 0) continue
            const valor = convertirMonto(cantidad * ultimoPrecio, posicion.divisa || "usd", divisaActual)
            porTipo.set(tipo, (porTipo.get(tipo) || 0) + valor)
        }

        // Siempre los 5 tipos en orden fijo, aunque tengan 0
        const items = ORDEN_TIPOS_ACTIVO.map(tipo => {
            const valor = porTipo.get(tipo) || 0
            return {
                label: ETIQUETAS_TIPO_ACTIVO[tipo] || "Otros",
                valor,
                clase: CLASES_TIPO_ACTIVO[tipo] || "otros",
                porcentaje: 0
            }
        })

        const total = items.reduce((suma, item) => suma + item.valor, 0)
        if (total <= 0) {
            if (donaPlaceholder) donaPlaceholder.replaceChildren()
            lista.replaceChildren(tarjetaVacia("Sin posiciones valorables"))
            actualizarScrollFade(lista)
            if (cardEl) cardEl.classList.remove("card-error")
            return
        }
        for (const item of items) item.porcentaje = (item.valor / total) * 100

        // Lista completa en orden fijo (no solo los que tienen valor)
        lista.replaceChildren(contenidoDesdeFilas("tpl-distribucion-item", items, item => ({
            valores: {
                "etiqueta": item.label,
                "porcentaje": `${item.porcentaje.toFixed(0)}%`,
                "barra-clase@data-clase": item.clase,
                "valor": formatearMontoDashboard(item.valor, divisaActual)
            }
        })))
        aplicoAnchoBarras(lista, items)
        actualizarScrollFade(lista)

        if (filas === 3 && donaPlaceholder) {
            // Dona solo en 1x3
            dibujarDonaDistribucion(
                items,
                "distribucion-activos-dona-placeholder",
                "distribucion-activos-dona",
                "distribucion-activos-dashboard"
            ).catch(() => {})
        }

        if (cardEl) cardEl.classList.remove("card-error")
    } catch (error) {
        console.error("Error actualizando distribución por tipo de activo:", error)
        if (lista) lista.replaceChildren(tarjetaVacia("Error al cargar distribución por tipo de activo"))
        if (cardEl) cardEl.classList.add("card-error")
    }
}

// ============================================
// PATRIMONIO POR DIVISA
// ============================================
// Desglose del mismo patrimonio que da la card grande, pero en la moneda en la
// que está cada parte, en vez de convertido a una sola. Es la lectura que
// importa cuando hay saldo en varias divisas: cuánto tienes de cada una y qué
// peso tiene cada una. calcularPatrimonio() ya devuelve los tres totales
// convertidos, así que no hace falta ninguna consulta extra.

// `calcularPatrimonio()` devuelve los tres totales en campos con nombre de
// variable (patrimonioPEN/USD/USDT): el campo NO es la clave de divisa en
// minúscula que usaba antes, y leer patrimonioStats["pen"] daba siempre 0
// (BUG-029). El campo y la clave van por separado a propósito.
const ORDEN_DIVISAS_PATRIMONIO = ["pen", "usd", "eur"]

async function actualizarPatrimonioDivisa() {
    const { filas } = dimensionesCard("patrimonio-divisa")
    const lista = document.getElementById("patrimonio-divisa-lista")
    const donaPlaceholder = document.getElementById("patrimonio-divisa-dona-placeholder")
    const cardEl = document.getElementById("card-patrimonio-divisa")
    if (!lista) return

    try {

        // Divisas con historial (PEN/USD/EUR, orden fijo, sin USDT)
        const divisasHistorial = await obtenerDivisasConHistorial(uid)

        if (!patrimonioStats) {
            lista.replaceChildren(tarjetaVacia("No se pudo calcular el patrimonio."))
            actualizarScrollFade(lista)
            if (cardEl) cardEl.classList.remove("card-error")
            return
        }

        // Desglose actual por divisa (puede estar vacío para divisas históricas)
        const desglose = patrimonioStats.porDivisa || {}

        // Construir items para todas las divisas con historial (orden fijo PEN→USD→EUR)
        const items = divisasHistorial.map(clave => ({
            etiqueta: etiquetaDivisa(clave),
            clave,
            valor: Number(desglose[clave]) || 0
        }))

        // Porcentajes sobre total convertido a moneda común
        const total = items.reduce((suma, item) => suma + convertirMonto(item.valor, item.clave, "pen"), 0)

        if (total <= 0) {
            lista.replaceChildren(tarjetaVacia("Sin patrimonio en divisas registradas"))
            actualizarScrollFade(lista)
            if (cardEl) cardEl.classList.remove("card-error")
            return
        }

        const itemsConPorcentaje = items
            .map(item => ({
                ...item,
                porcentaje: Math.max(0, Math.min(100, (convertirMonto(item.valor, item.clave, divisaActual) / total) * 100))
            }))
            // Orden fijo PEN→USD→EUR (no por porcentaje)
            .sort((a, b) => ORDEN_DIVISAS_PATRIMONIO.indexOf(a.clave) - ORDEN_DIVISAS_PATRIMONIO.indexOf(b.clave))

        // En 1x2/1x3 se muestran todas las divisas con historial; 1x1 ya no existe
        const visibles = itemsConPorcentaje

        lista.replaceChildren(contenidoDesdeFilas("tpl-distribucion-item", visibles, item => ({
            valores: {
                "etiqueta": item.etiqueta,
                "porcentaje": `${item.porcentaje.toFixed(0)}%`,
                "barra-clase@data-clase": item.clave,
                "valor": formatearMontoDashboard(item.valor, item.clave) // moneda original
            }
        })))
        aplicoAnchoBarras(lista, visibles)
        actualizarScrollFade(lista)

        if (filas === 3 && donaPlaceholder) {
            dibujarDonaDivisa(itemsConPorcentaje).catch(() => {})
        }

        if (cardEl) cardEl.classList.remove("card-error")
    } catch (error) {
        console.error("Error actualizando patrimonio por divisa:", error)
        if (lista) lista.replaceChildren(tarjetaVacia("Error al cargar patrimonio por divisa"))
        if (cardEl) cardEl.classList.add("card-error")
    }
}

function actualizarProgramados() {
    const lista = document.getElementById("programados-lista")
    const cantidadEl = document.getElementById("programados-cantidad")
    if (!lista) return
    if (!analiticaData) {
        lista.replaceChildren(tarjetaVacia("No hay datos de movimientos programados."))
        actualizarScrollFade(lista)
        if (cantidadEl) cantidadEl.textContent = "0"
        return
    }

    if (cantidadEl) cantidadEl.textContent = analiticaData.programados.length
    if (analiticaData.programados.length === 0) {
        lista.replaceChildren(tarjetaVacia("No hay movimientos programados próximos."))
        actualizarScrollFade(lista)
        return
    }

    lista.replaceChildren(contenidoDesdeFilas("tpl-dashboard-list-item", analiticaData.programados, item => ({
        valores: {
            "titulo": item.titulo,
            "detalle": formatearProximaEjecucion(item.fecha),
            "valor-texto": formatearMontoDashboard(item.monto, divisaActual)
        }
    })))
    actualizarScrollFade(lista)
}

function actualizarAlertas() {
    const lista = document.getElementById("alertas-lista")
    const cantidadEl = document.getElementById("alertas-cantidad")
    const cardEl = document.getElementById("card-alertas")
    if (!lista) return
    if (!analiticaData) {
        lista.replaceChildren(tarjetaVacia("No hay datos de alertas."))
        actualizarScrollFade(lista)
        if (cantidadEl) cantidadEl.textContent = "0"
        cardEl?.classList.remove("negative", "positive")
        return
    }

    const alertas = analiticaData.alertas
    if (cantidadEl) cantidadEl.textContent = alertas.length
    cardEl?.classList.toggle("negative", alertas.some(alerta => alerta.nivel === "critico"))
    cardEl?.classList.toggle("positive", alertas.length === 0)

    if (alertas.length === 0) {
        lista.replaceChildren(tarjetaVacia("Todo en orden. No hay alertas."))
        actualizarScrollFade(lista)
        return
    }

    lista.replaceChildren(contenidoDesdeFilas("tpl-alerta-item", alertas, alerta => ({
        valores: {
            "alerta@class": `alerta-item ${alerta.nivel}`,
            "titulo": alerta.titulo,
            "detalle": alerta.detalle
        },
        html: { icono: icono("triangle-alert", 14) }
    })))
    actualizarScrollFade(lista)
}

function formatearProximaEjecucion(fecha) {
    if (!fecha) return "Sin próxima ejecución"
    const proxima = new Date(fecha)
    if (Number.isNaN(proxima.getTime())) return "Sin próxima ejecución"
    const dias = diasHasta(proxima)
    const momento = dias === 0 ? "hoy" : dias === 1 ? "mañana" : proxima.toLocaleDateString("es-PE", { day: "2-digit", month: "short" })
    return `Próxima: ${momento}`
}

// ============================================
// ÚLTIMOS MOVIMIENTOS
// ============================================

function actualizarMovimientos() {
    const { filas } = dimensionesCard("movimientos")
    const esUnoXUno = filas === 1

    if (esUnoXUno) {
        const ingresosEl = document.getElementById("movimientos-ingresos")
        const egresosEl = document.getElementById("movimientos-egresos")
        const detalleEl = document.getElementById("movimientos-detalle")
        if (!ingresosEl || !egresosEl) return

        const { ingresos, egresos } = calcularIngresosEgresos(movimientosCompletosData, divisaActual)
        const ingresosStr = formatearMontoDashboard(ingresos.convertido, divisaActual)
        const egresosStr = formatearMontoDashboard(egresos.convertido, divisaActual)
        ingresosEl.textContent = `+ ${ingresosStr}`
        egresosEl.textContent = `- ${egresosStr}`

        if (detalleEl) {
            const total = movimientosCompletosData ? movimientosCompletosData.length : 0
            if (total === 0) {
                detalleEl.textContent = "Sin movimientos"
            } else {
                // Mismo criterio de título que plantillaMovimiento(): el
                // concepto del último movimiento, no un campo inexistente.
                const reciente = movimientosCompletosData[0]
                const signo = esMovimientoPositivo(reciente) ? "+" : "-"
                const montoReciente = formatearMontoDashboard(montoDeMovimiento(reciente), reciente.divisa)
                const nombre = reciente.concepto || reciente.activo
                    || CONFIG_MOVIMIENTOS[reciente.tipo]?.nombre || "Movimiento"
                detalleEl.textContent = `${nombre} · ${signo} ${montoReciente}`
            }
        }
        ingresosEl.classList.remove("positive", "negative")
        egresosEl.classList.remove("positive", "negative")
        if (ingresos.convertido > egresos.convertido) ingresosEl.classList.add("positive")
        else if (egresos.convertido > ingresos.convertido) egresosEl.classList.add("negative")
        return
    }

    const lista = document.getElementById("movimientos-lista")
    const detalleEl = document.getElementById("movimientos-detalle")
    if (!lista) return

    if (detalleEl) detalleEl.replaceChildren()

    // La preferencia de "movimientos recientes" (2-5) manda en 1x2; en 1x3 se
    // amplía para que la card alta muestre el listado más completo posible.
    const limite = filas === 3 ? limiteItemsLista(3) : cantidadMovimientosRecientes()
    const visibles = movimientosCompletosData.slice(0, limite)

    if (visibles.length === 0) {
        lista.replaceChildren(tarjetaVacia("Sin movimientos por ahora."))
        actualizarScrollFade(lista)
        return
    }

    lista.replaceChildren(contenidoDesdeFilas("tpl-dashboard-movimiento", visibles, plantillaMovimiento))
    enlazarMovimientos(lista)
    actualizarScrollFade(lista)
}

function enlazarMovimientos(lista) {
    lista.querySelectorAll(".movimiento-item").forEach(item => {
        const abrir = async (evento) => {
            evento?.preventDefault?.()
            evento?.stopPropagation?.()
            const m = movimientosCompletosData.find(x => x.id === item.dataset.movimientoId)
            if (!m) return
            const { abrirFormularioDetalle } = await import("./movimientos.js")
            abrirFormularioDetalle(m)
        }
        item.addEventListener("click", abrir)
        item.addEventListener("keydown", (e) => {
            if (e.key === "Enter" || e.key === " ") abrir(e)
        })
    })
}

function plantillaMovimiento(m) {
    const monto = montoDeMovimiento(m)
    const esPositivo = esMovimientoPositivo(m)
    const signo = esPositivo ? "+" : "-"
    let clase = esPositivo ? "positive" : "negative"
    if (m.tipo === "error") clase = "ambar"
    const tipoNombre = CONFIG_MOVIMIENTOS[m.tipo]?.nombre || m.tipo || "Movimiento"
    const etiquetas = (m.etiquetas || []).filter(Boolean)

    const etiquetasFrag = document.createDocumentFragment()
    for (const e of etiquetas) {
        etiquetasFrag.append(" ")
        etiquetasFrag.append(contenidoDesdeTemplate("tpl-badge-etiqueta", { valores: { badge: e } }))
    }

    return {
        valores: {
            "item@data-movimiento-id": m.id,
            "titulo": m.concepto || m.activo || tipoNombre,
            "detalle": formatearFecha(fechaDeMovimiento(m)),
            "monto@class": `movimiento-monto ${clase}`,
            "monto-texto": `${signo} ${formatearMontoDashboard(Math.abs(monto), m.divisa || "pen")}`
        },
        html: { etiquetas: etiquetasFrag }
    }
}

function fechaDeMovimiento(m) {
    const valor = m.fechaRealizacion || m.fechaRegistro
    if (!valor) return null
    if (typeof valor === "string" && /^\d{4}-\d{2}-\d{2}/.test(valor)) {
        const [anio, mes, dia] = valor.split("-").map(Number)
        return new Date(anio, mes - 1, dia)
    }
    if (valor?.toDate) return valor.toDate()
    if (valor?.seconds) return new Date(valor.seconds * 1000)
    return new Date(valor)
}

// ============================================
// CARDS NAVEGABLES
// ============================================

function configurarCardsNavegacion() {
    const bindNavegacion = (id, ruta) => {
        const el = document.getElementById(id)
        if (!el) return
        const ir = () => {
            if (modoEdicionDashboard) return
            navigateTo(ruta)
        }
        el.addEventListener("click", ir)
        el.addEventListener("keydown", (e) => {
            if (e.key === "Enter" || e.key === " ") {
                e.preventDefault()
                ir()
            }
        })
    }

    bindNavegacion("card-cuentas", "/cuentas")
    bindNavegacion("card-inversiones", "/inversiones")
    bindNavegacion("card-favoritos", "/inversiones")
    bindNavegacion("card-ordenes", "/trading")
    bindNavegacion("card-estrategias", "/inversiones")
    bindNavegacion("card-movimientos", "/movimientos")
    bindNavegacion("card-gastos-periodo", "/movimientos")
    bindNavegacion("card-ingresos-periodo", "/movimientos")
    bindNavegacion("card-balance-periodo", "/movimientos")
    bindNavegacion("card-deudas", "/cuentas")
    bindNavegacion("card-distribucion-activos", "/inversiones")
    bindNavegacion("card-patrimonio-divisa", "/cuentas")

    const vencimientos = document.getElementById("card-vencimientos")
    vencimientos?.addEventListener("click", () => {
        if (modoEdicionDashboard) return
        abrirModalVencimientos()
    })
    vencimientos?.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
            e.preventDefault()
            if (modoEdicionDashboard) return
            abrirModalVencimientos()
        }
    })

    const pendientes = document.getElementById("card-pendientes")
    const abrirPendientes = async () => {
        if (modoEdicionDashboard) return
        const { mostrarPendientes } = await import("../ui/pendientes.js")
        await mostrarPendientes()
    }
    pendientes?.addEventListener("click", abrirPendientes)
    pendientes?.addEventListener("keydown", (evento) => {
        if (evento.key === "Enter" || evento.key === " ") {
            evento.preventDefault()
            abrirPendientes()
        }
    })

    const bindModalDashboard = (id, abrir) => {
        const card = document.getElementById(id)
        card?.addEventListener("click", () => {
            if (!modoEdicionDashboard) abrir()
        })
        card?.addEventListener("keydown", evento => {
            if (evento.key === "Enter" || evento.key === " ") {
                evento.preventDefault()
                if (!modoEdicionDashboard) abrir()
            }
        })
    }
    bindModalDashboard("card-distribucion", abrirModalDistribucionPatrimonial)
    bindModalDashboard("card-programados", abrirModalProgramados)
    bindModalDashboard("card-alertas", abrirModalAlertas)

    const patrimonio = document.querySelector('[data-dashboard-card="patrimonio"]')
    const abrirPatrimonio = () => {
        if (modoEdicionDashboard) return
        abrirModalPatrimonioDashboard()
    }
    patrimonio?.addEventListener("click", evento => {
        // Los controles del card no abren el modal: el toggle de divisa cambia
        // la divisa y el ojo oculta las cifras.
        if (evento.target.closest("#patrimonio-divisas")) return
        if (evento.target.closest("#patrimonio-ojo")) return
        abrirPatrimonio()
    })
    patrimonio?.addEventListener("keydown", evento => {
        if (evento.key !== "Enter" && evento.key !== " ") return
        if (evento.target.closest("#patrimonio-divisas")) return
        if (evento.target.closest("#patrimonio-ojo")) return
        evento.preventDefault()
        abrirPatrimonio()
    })

    const grafico = document.querySelector('[data-dashboard-card="grafico"] .grafico-container-dashboard')
    grafico?.addEventListener("click", abrirModalEvolucionDashboard)
    grafico?.addEventListener("keydown", evento => {
        if (evento.key === "Enter" || evento.key === " ") {
            evento.preventDefault()
            abrirModalEvolucionDashboard()
        }
    })

    document.getElementById("estrategias-lista")?.addEventListener("click", async evento => {
        const botonCuenta = evento.target.closest("[data-dashboard-cuenta-estrategia]")
        if (!botonCuenta || modoEdicionDashboard) return
        evento.preventDefault()
        evento.stopPropagation()
        const { seleccionarCuentaPorId } = await import("./cuentas.js")
        seleccionarCuentaPorId(botonCuenta.dataset.dashboardCuentaEstrategia)
        navigateTo("/cuentas")
    })
}

function abrirModalPatrimonioDashboard() {
    const modal = abrirModal({
        titulo: "Patrimonio total",
        contenido: contenidoDesdeTemplate("tpl-patrimonio-loading", {
            html: { logo: LOGO_ESCINCO_CARGA }
        }),
        variante: "form",
        confirmText: "Cerrar",
        cancelText: null,
        onConfirm: () => true
    })

    calcularPatrimonio(uid)
        .then(stats => {
            const body = modal?.querySelector(".modal-body")
            if (!body || !modal.isConnected) return
            const activos = convertirMonto(stats.totalActivos, "pen", divisaActual)
            const deudas = convertirMonto(stats.totalDeuda, "pen", divisaActual)
            const invertido = convertirMonto(inversionesData?.valorTotal || 0, inversionesData?.divisa || divisaActual, divisaActual)
            const disponible = Math.max(0, activos - invertido)
            const patrimonioNeto = activos - deudas
            const nombreUsuario = sesion.nombre?.trim() || "Tú"
            body.replaceChildren(contenidoDesdeTemplate("tpl-patrimonio", {
                valores: {
                    nombre: nombreUsuario,
                    "total@class": `patrimonio-modal-total ${patrimonioNeto < 0 ? "negative" : "positive"}`,
                    patrimonio: formatearMontoDashboard(patrimonioNeto, divisaActual),
                    disponible: formatearMontoDashboard(disponible, divisaActual),
                    invertido: formatearMontoDashboard(invertido, divisaActual),
                    deudas: formatearMontoDashboard(deudas, divisaActual)
                }
            }))
        })
        .catch(error => {
            const body = modal?.querySelector(".modal-body")
            if (!body || !modal.isConnected) return
            body.replaceChildren(contenidoDesdeTemplate("tpl-mensaje", {
                valores: {
                    mensaje: `No se pudo calcular el patrimonio: ${error.message || "error desconocido"}`
                }
            }))
        })
}

function abrirModalDistribucionPatrimonial() {
    if (modoEdicionDashboard) return
    if (!analiticaData) return

    const wrapper = contenidoDesdeTemplate("tpl-distribucion-patrimonial")

    // --- Datos para la dona (categorías) ---
    const itemsDona = [
        { etiqueta: "Liquidez", valor: analiticaData.liquidez, clase: "liquidez" },
        { etiqueta: "Inversiones", valor: analiticaData.inversiones, clase: "inversiones" },
        { etiqueta: "Inmovilizado", valor: analiticaData.inmovil, clase: "inmovil" },
        { etiqueta: "Deudas", valor: analiticaData.deudas, clase: "deudas" }
    ].filter(item => Math.abs(Number(item.valor) || 0) > 0)

    const totalDona = itemsDona.reduce((sum, item) => sum + item.valor, 0)
    const itemsDonaConPct = itemsDona.map(item => {
        return {
            ...item,
            porcentaje: totalDona > 0 ? (item.valor / totalDona) * 100 : 0
        };
    });

    // --- Categorias (lista) ---
    const categorias = itemsDonaConPct
        .map(item => contenidoDesdeTemplate("tpl-distribucion-modal-item", {
            valores: {
                etiqueta: item.etiqueta,
                valor: formatearMontoDashboard(item.valor, divisaActual)
            }
        }))

    // --- Por tipo de activo ---
    const porTipo = new Map()
    for (const posicion of posicionesData || []) {
        const activo = posicion.activo || {}
        const tipo = String(activo.tipo || "accion").toLowerCase()
        const cantidad = Number(posicion.cantidad) || 0
        const ultimoPrecio = Number(activo.ultimoPrecio) || 0
        if (cantidad <= 0 || ultimoPrecio <= 0) continue
        const valor = convertirMonto(cantidad * ultimoPrecio, posicion.divisa || "usd", divisaActual)
        porTipo.set(tipo, (porTipo.get(tipo) || 0) + valor)
    }
    const tiposActivo = [...porTipo.entries()]
        .filter(([, valor]) => valor > 0)
        .sort((a, b) => b[1] - a[1])
        .map(([tipo, valor]) => contenidoDesdeTemplate("tpl-distribucion-modal-item", {
            valores: {
                etiqueta: ETIQUETAS_TIPO_ACTIVO[tipo] || "Otros",
                valor: formatearMontoDashboard(valor, divisaActual)
            }
        }))

    // --- Por divisa ---
    const desgloseDivisa = patrimonioStats?.porDivisa || {}
    const divisas = Object.keys(desgloseDivisa)
        .filter(clave => Math.abs(Number(desgloseDivisa[clave]) || 0) > 0)
        .sort((a, b) => {
            const ia = ORDEN_DIVISAS_PATRIMONIO.indexOf(a)
            const ib = ORDEN_DIVISAS_PATRIMONIO.indexOf(b)
            return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || (a < b ? -1 : 1)
        })
        .map(clave => contenidoDesdeTemplate("tpl-distribucion-modal-item", {
            valores: {
                etiqueta: etiquetaDivisa(clave),
                valor: formatearMontoDashboard(desgloseDivisa[clave], clave)
            }
        }))

    // --- Cuentas involucradas ---
    const cuentasInvolucradas = (cuentas || [])
        .filter(cuenta => {
            if (cuenta.estado === "archivada") return false
            if (cuenta.esPatrimonio === false) return false
            if (esHija(cuenta)) return false
            if (cuenta.tipo === "credito") return Number(cuenta.deuda) > 0
            if (esAbstracta(cuenta)) return true
            if (esSaldoInmovil(cuenta, cuentas)) return Number(cuenta.saldoInicial) !== 0
            return Number(cuenta.saldoInicial) !== 0
        })
        .sort((a, b) => String(a.nombre || "").localeCompare(String(b.nombre || "")))
        .map(cuenta => {
            const esCredito = cuenta.tipo === "credito"
            const moneda = String(cuenta.moneda || cuenta.divisa || "pen").toLowerCase()
            const monto = esCredito ? Math.max(0, Number(cuenta.deuda) || 0) : Number(cuenta.saldoInicial) || 0
            const etiqueta = esCredito ? "Deuda" : (esSaldoInmovil(cuenta, cuentas) ? "Inmovilizado" : "Liquidez")
            return contenidoDesdeTemplate("tpl-distribucion-modal-item", {
                valores: {
                    etiqueta: `${cuenta.nombre} · ${etiqueta}`,
                    valor: esCredito
                        ? formatearMontoDashboard(convertirMonto(monto, moneda, divisaActual), divisaActual)
                        : formatearMontoDashboard(convertirMonto(monto, moneda, divisaActual), divisaActual),
                    detalle: etiquetaDivisa(moneda)
                }
            })
        })

    const contenedorCategorias = wrapper.querySelector('[data-tpl="categorias"]')
    const contenedorTipos = wrapper.querySelector('[data-tpl="tipos-activo"]')
    const contenedorDivisas = wrapper.querySelector('[data-tpl="divisas"]')
    const contenedorCuentas = wrapper.querySelector('[data-tpl="cuentas"]')

    if (contenedorCategorias) contenedorCategorias.replaceChildren(...categorias)
    if (contenedorTipos) contenedorTipos.replaceChildren(...tiposActivo)
    if (contenedorDivisas) contenedorDivisas.replaceChildren(...divisas)
    if (contenedorCuentas) contenedorCuentas.replaceChildren(...cuentasInvolucradas)

    // Abrir modal y luego dibujar dona
    abrirModal({
        titulo: "Distribución patrimonial",
        contenido: wrapper,
        variante: "wide",
        confirmText: "Cerrar",
        onConfirm: () => true,
        onOpen: () => {
            // Dibujar dona en el modal
            const canvas = wrapper.querySelector("#distribucion-modal-dona")
            const totalEl = wrapper.querySelector("#distribucion-modal-dona-total")
            if (canvas && itemsDonaConPct.length > 0) {
                // Total en el centro
                if (totalEl) {
                    const totalHtml = '<span class="distribucion-modal-dona-total-label">Total</span>' +
                        '<span class="distribucion-modal-dona-total-valor">' +
                        formatearMontoDashboard(totalDona, divisaActual) + '</span>'
                    totalEl.innerHTML = totalHtml
                }
                // Dibujar dona
                import("../ui/graficos.js").then(({ crearGraficoDistribucion: crearGraficoDistribucionModal }) => {
                    crearGraficoDistribucionModal("distribucion-modal-dona", {
                        labels: itemsDonaConPct.map(item => item.etiqueta),
                        data: itemsDonaConPct.map(item => item.valor),
                        colores: itemsDonaConPct.map(item => COLORES_DISTRIBUCION[item.clase])
                    }, {
                        chartKey: "distribucion-modal",
                        formatear: monto => formatearMontoDashboard(monto, divisaActual)
                    })
                })
            }
        }
    })
}

async function abrirModalEvolucionDashboard() {
    if (modoEdicionDashboard) return

    let cancelado = false
    let secuenciaModal = 0
    let categoriaEvolucion = "todo"
    let datosModal = null

    const opcionesGrafico = categoria => {
        const item = CATEGORIAS_GRAFICO.find(c => c.id === categoria) || CATEGORIAS_GRAFICO[0]
        return {
            divisa: divisaActual,
            etiquetaDivisa: presentarDivisa(divisaActual),
            chartKey: "evolucion-modal",
            categoria: item.id,
            etiqueta: item.etiquetaSerie
        }
    }

    const dibujarModal = (datos, categoria = categoriaEvolucion) => {
        datosModal = datos
        return crearGraficoPatrimonio(
            "grafico-patrimonio-modal",
            datos,
            opcionesGrafico(categoria)
        )
    }

    const restaurarGrafico = () => {
        cancelado = true
        secuenciaModal++
        destruirGraficoPatrimonio("evolucion-modal")
        if (datosGrafico?.labels?.length) dibujarGrafico()
    }

    const modal = abrirModal({
        titulo: "Evolución patrimonial",
        contenido: contenidoDesdeTemplate("tpl-patrimonio-loading", {
            html: { logo: LOGO_ESCINCO_CARGA }
        }),
        variante: "wide",
        confirmText: "Cerrar",
        cancelText: null,
        onConfirm: () => {
            restaurarGrafico()
            return true
        },
        onCancel: restaurarGrafico
    })

    try {
        const periodo = obtenerPeriodo(periodoGrafico)
        const datos = datosGrafico?.labels?.length
            ? datosGrafico
            : await obtenerPatrimonioParaGrafico(uid, periodo.dias)
        const body = modal?.querySelector(".modal-body")
        if (!body || !modal.isConnected || cancelado) return

        const categorias = contenidoDesdeFilas("tpl-categoria-grafico", CATEGORIAS_GRAFICO, c => ({
            valores: { "categoria@data-categoria": c.id, etiqueta: c.etiqueta }
        }))
        const periodos = contenidoDesdeFilas("tpl-periodo-grafico", PERIODOS_GRAFICO, p => ({
            valores: { "periodo@data-periodo": p.id, etiqueta: p.etiqueta }
        }))
        const contenido = contenidoDesdeTemplate("tpl-evolucion", {
            html: { categorias, periodos }
        })
        body.replaceChildren(contenido)

        // El selector de categoría no vuelve a leer Firestore: todas las
        // series vienen en los mismos snapshots. Solo cambia la línea que se
        // dibuja, y el periodo elegido sigue intacto.
        const opcionesCategoria = body.querySelectorAll("#grafico-categorias-modal .toggle-option")
        const marcarCategoria = () => {
            opcionesCategoria.forEach(opt => {
                opt.classList.toggle("active", opt.dataset.categoria === categoriaEvolucion)
            })
        }
        opcionesCategoria.forEach(opt => {
            opt.addEventListener("click", async () => {
                if (!modal?.isConnected || cancelado) return
                if (opt.dataset.categoria === categoriaEvolucion) return
                categoriaEvolucion = opt.dataset.categoria
                marcarCategoria()
                await dibujarModal(datosModal || datos, categoriaEvolucion)
            })
        })
        marcarCategoria()

        configurarPeriodos(body.querySelector("#grafico-periodos-modal"), async () => {
            if (!modal?.isConnected || cancelado) return
            const secuencia = ++secuenciaModal
            const datosPeriodo = await obtenerPatrimonioParaGrafico(uid, obtenerPeriodo(periodoGrafico).dias)
            if (!modal.isConnected || cancelado || secuencia !== secuenciaModal) return
            datosGrafico = datosPeriodo
            await dibujarModal(datosPeriodo, categoriaEvolucion)
        })
        await dibujarModal(datos, categoriaEvolucion)
        if (cancelado && datosGrafico?.labels?.length) dibujarGrafico()
    } catch (error) {
        const body = modal?.querySelector(".modal-body")
        if (!body || !modal.isConnected || cancelado) return
        const parrafo = document.createElement("p")
        parrafo.className = "modal-message-desc"
        parrafo.textContent = `No se pudo cargar la evolución: ${error.message || "error desconocido"}`
        body.replaceChildren(parrafo)
    }
}

function abrirModalProgramados() {
    const items = analiticaData?.programados || []

    let contenido
    if (items.length === 0) {
        contenido = contenidoDesdeTemplate("tpl-modal-mensaje", {
            valores: { texto: "No hay movimientos programados próximos." }
        })
    } else {
        const wrapper = document.createElement("div")
        wrapper.className = "modal-lista-dashboard"
        wrapper.append(contenidoDesdeFilas("tpl-dashboard-list-item", items, item => ({
            valores: {
                "titulo": item.titulo,
                "detalle": formatearFecha(item.fecha),
                "valor-texto": formatearMontoDashboard(item.monto, divisaActual)
            }
        })))
        contenido = wrapper
    }

    abrirModal({
        titulo: "Movimientos programados",
        contenido,
        variante: "info",
        confirmText: "Cerrar",
        onConfirm: () => true
    })
}

function abrirModalAlertas() {
    const items = analiticaData?.alertas || []

    let contenido
    if (items.length === 0) {
        contenido = contenidoDesdeTemplate("tpl-modal-mensaje", {
            valores: { texto: "Todo en orden. No hay alertas." }
        })
    } else {
        const wrapper = document.createElement("div")
        wrapper.className = "modal-lista-dashboard"
        wrapper.append(contenidoDesdeFilas("tpl-alerta-item", items, alerta => ({
            valores: {
                "alerta@class": `alerta-item ${alerta.nivel}`,
                "titulo": alerta.titulo,
                "detalle": alerta.detalle
            },
            html: { icono: icono("triangle-alert", 16) }
        })))
        contenido = wrapper
    }

    abrirModal({
        titulo: "Alertas",
        contenido,
        variante: "info",
        confirmText: "Cerrar",
        onConfirm: () => true
    })
}

function abrirModalVencimientos() {
    const items = vencimientosData?.items || []

    let contenido
    if (items.length === 0) {
        contenido = contenidoDesdeTemplate("tpl-vencimientos-vacio", {
            valores: { dias: DIAS_VENCIMIENTO }
        })
    } else {
        const wrapper = document.createElement("div")
        wrapper.className = "lista-cards vencimientos-lista"
        wrapper.append(contenidoDesdeFilas("tpl-dashboard-vencimiento", items, plantillaVencimiento))
        contenido = wrapper
    }

    const modalEl = abrirModal({
        titulo: "Próximos vencimientos",
        contenido,
        variante: "info",
        confirmText: "Cerrar",
        onConfirm: () => true
    })

    // Click en una tarjeta abre el modal específico: aporte para metas,
    // vista detalle para pendientes. Sin botones dentro de las tarjetas.
    const lista = modalEl?.querySelector(".vencimientos-lista")
    lista?.addEventListener("keydown", (evento) => {
        if (evento.key !== "Enter" && evento.key !== " ") return
        const card = evento.target.closest(".card-item")
        if (!card) return
        evento.preventDefault()
        card.click()
    })
    lista?.addEventListener("click", async (evento) => {
        const card = evento.target.closest(".card-item")
        if (!card) return

        const opcion = vencimientosData.items.find(
            v => v.tipo === card.dataset.tipo && v.id === card.dataset.id
        )
        if (!opcion) return

        if (opcion.tipo === "meta") {
            abrirModalAporteMeta(opcion.meta)
            return
        }

        if (opcion.tipo === "pendiente") {
            const { abrirVistaPendiente } = await import("../ui/pendientes.js")
            abrirVistaPendiente(opcion.pendiente, uid)
            return
        }

        if (opcion.tipo === "tarjeta") {
            const { abrirPagarTarjeta } = await import("./cuentas.js")
            await abrirPagarTarjeta(opcion.cuenta)
        }
    })
}

function plantillaVencimiento(v) {
    const esPendiente = v.tipo === "pendiente"
    const accionable = esPendiente || v.tipo === "meta" || v.tipo === "tarjeta"
    const signo = esPendiente ? (v.esCobrar ? "+" : "-") : ""
    const claseValor = esPendiente
        ? (v.esCobrar ? "positive" : "negative")
        : (v.vencido ? "negative" : "")

    return {
        valores: {
            "item@class": `card-item vencimiento-item${v.vencido ? " vencido" : ""}${accionable ? " clickeable" : ""}`,
            "item@data-tipo": v.tipo,
            "item@data-id": v.id,
            "titulo": `${v.titulo}${v.vencido ? " · VENCIDO" : ""}`,
            "detalle": `${v.subtitulo} · ${textoDias(v.diasRestantes)}`,
            "valor@class": `card-item-valor ${claseValor}`.trim(),
            "valor-texto": `${signo ? `${signo} ` : ""}${formatearMontoDashboard(v.monto, v.divisa)}`
        }
    }
}

function textoDias(dias) {
    if (dias < 0) return "vencido"
    if (dias === 0) return "hoy"
    if (dias === 1) return "mañana"
    return `en ${dias} días`
}

// ============================================
// FAVORITOS
// ============================================

function actualizarFavoritos() {
    const { filas } = dimensionesCard("favoritos")
    const esUnoXUno = filas === 1

    if (esUnoXUno) {
        const contadorEl = document.getElementById("favoritos-cantidad")
        if (!contadorEl) return
        contadorEl.textContent = favoritosData.length

        const destaque = document.getElementById("favorito-destacado")
        if (destaque) {
            if (favoritosData.length === 0) {
                destaque.replaceChildren(document.createTextNode("Sin favoritos"))
            } else {
                const primero = favoritosData[0]
                const activo = primero.activo || {}
                const precio = (activo.ultimoPrecio || 0)
                destaque.replaceChildren(contenidoDesdeFilas("tpl-dashboard-list-item", [{
                    valores: {
                        "item@data-activo-id": primero.activoId,
                        "titulo": activo.nombre || primero.activoId,
                        "detalle": activo.simbolo || "",
                        "valor-texto": formatearMontoDashboard(precio, primero.divisa)
                    }
                }]))
            }
        }
        return
    }

    const lista = document.getElementById("favoritos-lista")
    const cantidadEl = document.getElementById("favoritos-cantidad")
    if (!lista) return

    if (cantidadEl) cantidadEl.textContent = favoritosData.length

    if (favoritosData.length === 0) {
        lista.replaceChildren(tarjetaVacia("Marca activos con la estrella en Inversiones."))
        actualizarScrollFade(lista)
        return
    }

    lista.replaceChildren(contenidoDesdeFilas("tpl-dashboard-list-item", favoritosData.slice(0, limiteItemsLista(filas)), plantillaFavorito))
    enlazarFavoritos(lista)
    actualizarScrollFade(lista)
}

function enlazarFavoritos(lista) {
    lista.querySelectorAll(".dashboard-list-item[data-activo-id]").forEach(item => {
        const abrir = async (evento) => {
            evento?.preventDefault?.()
            evento?.stopPropagation?.()
            const posicion = favoritosData.find(p => p.activoId === item.dataset.activoId)
            const activo = posicion?.activo
            if (!posicion || !activo) return
            const { mostrarGraficoActivo } = await import("./inversiones.js")
            await mostrarGraficoActivo(activo.id, activo, posicion)
        }
        item.addEventListener("click", abrir)
        item.addEventListener("keydown", (e) => {
            if (e.key === "Enter" || e.key === " ") abrir(e)
        })
    })
}

function plantillaFavorito(posicion) {
    const activo = posicion.activo || {}
    const precio = Number(activo.ultimoPrecio) || 0

    return {
        valores: {
            "item@data-activo-id": posicion.activoId,
            "item@class": "movimiento-item",
            "titulo": activo.nombre || posicion.activoId,
            "detalle": activo.simbolo || "",
            "valor@class": "dashboard-list-value",
            "valor-texto": formatearMontoDashboard(precio, posicion.divisa)
        }
    }
}

// ============================================
// METAS DE AHORRO
// ============================================

function configurarMetas() {
    instalarSincronizacionMetas()
}

function configurarPresupuestos() {
    actualizarPresupuestos()
    instalarSincronizacionPresupuestos()
}


// Cuando las metas cambian desde el modal del lastbar (metas.js), refresca
// la sección del dashboard sin recargar. Se instala una sola vez.
let sincronizacionMetasInstalada = false
function instalarSincronizacionMetas() {
    if (sincronizacionMetasInstalada) return
    sincronizacionMetasInstalada = true
    window.addEventListener("metas-actualizadas", async () => {
        metasData = await cargarMetas()
        actualizarMetas()
        reordenarDashboard()
    })
}

// ============================================
// PRESUPUESTOS EN EL DASHBOARD
// ============================================
// La card "Presupuestos" muestra todos los presupuestos con su progreso.
// Al hacer clic en uno se abre el modal de presupuestos con ese presupuesto
// activado (se abre el mismo modal que usa la lastbar persistente).

let sincronizacionPresupuestosInstalada = false
function instalarSincronizacionPresupuestos() {
    if (sincronizacionPresupuestosInstalada) return
    sincronizacionPresupuestosInstalada = true
    window.addEventListener("presupuestos-actualizados", async () => {
        await actualizarPresupuestos()
        reordenarDashboard()
    })
}

let sincronizacionPendientesInstalada = false
function instalarSincronizacionPendientes() {
    if (sincronizacionPendientesInstalada) return
    sincronizacionPendientesInstalada = true
    window.addEventListener("pendientes-actualizados", () => {
        if (!document.getElementById("dashboard") && !document.querySelector(".dashboard")) return
        clearTimeout(timerRefreshDashboard)
        timerRefreshDashboard = setTimeout(async () => {
            if (cargaEnVuelo) {
                await cargaEnVuelo
                document.querySelector(".dashboard")?.removeAttribute("aria-busy")
                return
            }
            document.querySelector(".dashboard")?.setAttribute("aria-busy", "true")
            try {
                await refrescarPendientesDashboard()
            } catch (error) {
                console.error("Error refrescando pendientes del dashboard:", error)
            } finally {
                document.querySelector(".dashboard")?.removeAttribute("aria-busy")
            }
        }, 150)
    })
}

async function refrescarPendientesDashboard() {
    // Actualización selectiva: solo leer pendientes (caché ya invalidada por crearPendiente).
    // No recarga cuentas, movimientos, metas ni ninguna otra tarjeta.
    const pendientes = await obtenerPendientes(uid, true)
    pendientesData = pendientes
    actualizarPendientes()
}

async function actualizarPresupuestos() {
    const { filas } = dimensionesCard("presupuestos")
    const contador = document.getElementById("presupuestos-cantidad")

    const lista = document.getElementById("presupuestos-lista")
    if (!lista) return

    let presupuestos
    try {
        presupuestos = await obtenerPresupuestosConProgreso(uid)
    } catch (error) {
        console.error("[ERROR] Error cargando presupuestos para dashboard:", error)
        lista.replaceChildren(tarjetaVacia("Error al cargar presupuestos."))
        actualizarScrollFade(lista)
        if (contador) contador.textContent = "0"
        return
    }

    if (contador) contador.textContent = String(presupuestos.length)

    if (presupuestos.length === 0) {
        lista.replaceChildren(tarjetaVacia("Crea tu primer presupuesto."))
        actualizarScrollFade(lista)
        return
    }

    // 1x2 muestra hasta 3 presupuestos y 1x3 hasta 6; el resto, en el modal.
    const limite = limiteItemsLista(filas)
    const itemsAMostrar = presupuestos.slice(0, limite)
    lista.replaceChildren(contenidoDesdeFilas("tpl-presupuesto-card", itemsAMostrar, plantillaPresupuestoDashboard))

    if (presupuestos.length > limite) {
        const btnVerMas = document.createElement("button")
        btnVerMas.type = "button"
        btnVerMas.className = "glass-btn glass btn-ver-mas-presupuestos"
        btnVerMas.textContent = `Ver más presupuestos (${presupuestos.length})`
        btnVerMas.addEventListener("click", (evento) => {
            evento?.preventDefault?.()
            evento?.stopPropagation?.()
            abrirModalPresupuestos()
        })
        lista.appendChild(btnVerMas)
    }

    enlazarListaPresupuestos(lista)
    actualizarScrollFade(lista)
}

function plantillaPresupuestoDashboard(p) {
    const pp = p.presupuesto
    const estadoClase = `estado-${p.estado}`
    return {
        valores: {
            "presupuesto@data-id": pp.id,
            "presupuesto@class": `presupuesto-item ${estadoClase}`,
            nombre: pp.nombre,
            estado: p.estadoTexto,
            detalle: `${formatearMontoDashboard(p.gastoReal, pp.divisa)} de ${formatearMontoDashboard(pp.monto, pp.divisa)}`,
            valor: `${p.porcentaje.toFixed(0)}%`
        },
        html: {
            "icono-activar": icono("play", 16),
            "icono-editar": icono("pencil", 16),
            "icono-eliminar": icono("trash", 16)
        }
    }
}

// --------------------------------------------
// MENÚ CONTEXTUAL DE PRESUPUESTOS (≤ 380px)
// --------------------------------------------
// Editar y Eliminar se ocultan del flujo principal y se
// trasladan a un menú ⋮ desplegable. El menú se cierra
// al ejecutar una acción, al hacer clic fuera o con Escape.

function cerrarMenusPresupuesto() {
    document.querySelectorAll(".menu-presupuesto").forEach(m => { m.hidden = true })
    document.removeEventListener("click", manejarClickFueraMenuPresupuesto)
    document.removeEventListener("keydown", manejarEscapeMenuPresupuesto)
}

function toggleMenuPresupuesto(btn) {
    const card = btn.closest(".card-item")
    const menu = card?.querySelector(".menu-presupuesto")
    if (!menu) return

    cerrarMenusPresupuesto()

    if (menu.hasAttribute("hidden")) {
        menu.hidden = false
        document.addEventListener("click", manejarClickFueraMenuPresupuesto)
        document.addEventListener("keydown", manejarEscapeMenuPresupuesto)
    }
}

function manejarClickFueraMenuPresupuesto(e) {
    if (!e.target.closest(".menu-presupuesto") && !e.target.closest(".btn-menu-presupuesto")) {
        cerrarMenusPresupuesto()
    }
}

function manejarEscapeMenuPresupuesto(e) {
    if (e.key === "Escape") {
        cerrarMenusPresupuesto()
    }
}

async function manejarClickPresupuestos(e) {
    const btn = e.target.closest(".card-action-btn, .menu-item-presupuesto")
    if (!btn) return
    const accion = btn.dataset.accion
    const card = btn.closest(".card-item")
    const id = card?.dataset.id
    if (!id) return

    // Botón ⋮: abrir/cerrar menú de la tarjeta.
    if (accion === "abrir-menu-presupuesto") {
        e.stopPropagation()
        toggleMenuPresupuesto(btn)
        return
    }

    // Cerrar menú antes de ejecutar la acción.
    cerrarMenusPresupuesto()

    if (accion === "activar-presupuesto") {
        abrirModalPresupuestos(id)
    } else if (accion === "editar-presupuesto") {
        e.stopPropagation()
        abrirModalEditarPresupuesto(id)
    } else if (accion === "eliminar-presupuesto") {
        e.stopPropagation()
        if (!confirm("¿Eliminar este presupuesto?")) return
        try {
            await eliminarPresupuesto(uid, id)
            window.dispatchEvent(new CustomEvent("presupuestos-actualizados"))
        } catch (error) {
            console.error("[ERROR] No se pudo eliminar el presupuesto:", error)
            mostrarNotificacion("error", "No se pudo eliminar el presupuesto")
        }
    }
}

function enlazarListaPresupuestos(lista) {
    // Evitar duplicar listeners en cada actualización del Dashboard.
    lista?.removeEventListener("click", manejarClickPresupuestos)
    lista?.addEventListener("click", manejarClickPresupuestos)
}


function actualizarMetas(error) {
    const { filas } = dimensionesCard("metas")
    const cantidadEl = document.getElementById("metas-cantidad")

    const lista = document.getElementById("metas-lista")
    if (!lista) return

    // Estado visual silencioso cuando la sección falló al cargar.
    if (error) {
        if (cantidadEl) cantidadEl.textContent = "0"
        lista.replaceChildren(tarjetaVacia("Error al cargar esta sección"))
        actualizarScrollFade(lista)
        return
    }

    if (cantidadEl) cantidadEl.textContent = String(metasData.length)

    if (metasData.length === 0) {
        lista.replaceChildren(tarjetaVacia("Crea tu primera meta de ahorro."))
        actualizarScrollFade(lista)
        return
    }

    // 1x2 muestra hasta 3 metas y 1x3 hasta 6; el resto, en el modal.
    const limite = limiteItemsLista(filas)
    const itemsAMostrar = metasData.slice(0, limite)
    lista.replaceChildren(contenidoDesdeFilas("tpl-dashboard-meta", itemsAMostrar, plantillaMeta))

    if (metasData.length > limite) {
        const btnVerMas = document.createElement("button")
        btnVerMas.type = "button"
        btnVerMas.className = "glass-btn glass btn-ver-mas-metas"
        btnVerMas.textContent = `Ver más metas (${metasData.length})`
        btnVerMas.addEventListener("click", (evento) => {
            evento?.preventDefault?.()
            evento?.stopPropagation?.()
            abrirModalMeta()
        })
        lista.appendChild(btnVerMas)
    }

    enlazarListaMetas(lista)
    actualizarScrollFade(lista)
}

// Tarjeta al estilo de "Últimos movimientos"/"Favoritos": el nombre con el
// monto acumulado como información secundaria y el porcentaje a la derecha.
function plantillaMeta(meta) {
    const clases = [
        "meta-item",
        meta.completada ? "completada" : "",
        meta.activa ? "" : "pausada"
    ].filter(Boolean).join(" ")

    const monto = Number(meta.montoActual) || 0
    const pct = Number(meta.porcentaje) || 0
    return {
        valores: {
            "item@class": clases,
            "item@data-meta-id": meta.id,
            "nombre": meta.nombre,
            "cantidad": formatearMontoDashboard(monto, meta.divisa),
            "porcentaje": `${pct.toFixed(0)}%`
        }
    }
}

function enlazarListaMetas(lista) {
    lista.querySelectorAll(".meta-item").forEach(item => {
        const abrir = (evento) => {
            evento?.preventDefault?.()
            evento?.stopPropagation?.()
            const meta = metasData.find(m => m.id === item.dataset.metaId)
            if (meta) abrirModalAporteMeta(meta)
        }
        item.addEventListener("click", abrir)
        item.addEventListener("keydown", (e) => {
            if (e.key === "Enter" || e.key === " ") abrir(e)
        })
    })
}

function formatearFecha(fecha) {
    if (!fecha) return "—"
    const d = new Date(fecha)
    if (isNaN(d.getTime())) return "—"
    return d.toLocaleDateString("es-PE", { day: "2-digit", month: "2-digit", year: "numeric" })
}

// ============================================
// SELECTOR DE DIVISA
// ============================================

// ============================================
// OCULTAR CIFRAS (OJO DE PATRIMONIO)
// ============================================

// Detecta si un nodo de texto representa un monto monetario (formato del
// dashboard: símbolo/código de divisa + número con separador decimal y/o
// miles). Excluye fechas (2024-01-15, 15/01/2024) y códigos alfanuméricos
// (creditc1), que no deben enmascararse.
function esValorMonetario(texto) {
    const tieneDecimales = /[\d\s][.,]\d{2}\b/.test(texto)
    const tieneMiles = /\d\s\d{3}/.test(texto)
    const esFecha = /\d{4}[-/]\d{2}[-/]\d{2}|\d{2}[-/]\d{2}[-/]\d{4}/.test(texto)
    return (tieneDecimales || tieneMiles) && !esFecha
}

// Sustituye los dígitos de un nodo de texto por "*" y guarda el original para
// poder restaurarlo sin recalcular las cards.
function alternarMascaraTexto(nodo, ocultar) {
    if (ocultar) {
        if (!nodosEnmascarados.has(nodo)) nodosEnmascarados.set(nodo, nodo.nodeValue)
        nodo.nodeValue = nodo.nodeValue.replace(/\d/g, "*")
    } else if (nodosEnmascarados.has(nodo)) {
        nodo.nodeValue = nodosEnmascarados.get(nodo)
        nodosEnmascarados.delete(nodo)
    }
}

// Recorre las cards del dashboard y enmascara sus cifras. Se salta los
// controles (toggle de divisa y ojo) para no ocultar sus etiquetas.
function aplicarMascaraValores() {
    if (!valoresOcultos) return
    const dashboard = document.querySelector(".dashboard")
    if (!dashboard) return
    const paseo = document.createTreeWalker(dashboard, NodeFilter.SHOW_TEXT, {
        acceptNode(nodo) {
            const padre = nodo.parentElement
            if (!padre) return NodeFilter.FILTER_REJECT
            if (padre.closest(".toggle-group, .patrimonio-ojo")) return NodeFilter.FILTER_REJECT
            const texto = nodo.nodeValue || ""
            return /\d/.test(texto) && esValorMonetario(texto) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT
        }
    })
    const nodos = []
    while (paseo.nextNode()) nodos.push(paseo.currentNode)
    nodos.forEach(nodo => alternarMascaraTexto(nodo, true))
}

function desenmascararValores() {
    nodosEnmascarados.forEach((texto, nodo) => { nodo.nodeValue = texto })
    nodosEnmascarados.clear()
}

// Recalcula los valores de las cards con la divisa activa. No vuelve a montar
// ni a reordenar cards: el toggle de divisa solo actualiza cifras en su sitio.
async function refrescarValoresDashboard() {
    await actualizarCuentas()
    await actualizarPatrimonio()
    actualizarPatrimonioDivisa()
    actualizarInversiones()
    actualizarDistribucionActivos()
    analiticaData = construirAnaliticaDashboard(movimientosCompletosData)
    actualizarFlujoPeriodo()
    actualizarDeudas()
    actualizarDistribucion()
    actualizarProgramados()
    actualizarAlertas()
    if (datosGrafico?.labels?.length) {
        await crearGraficoPatrimonio("grafico-patrimonio", datosGrafico, {
            divisa: divisaActual,
            etiquetaDivisa: presentarDivisa(divisaActual)
        })
    }
    aplicarMascaraValores()
}

async function configurarDivisa() {
    const grupo = document.getElementById("patrimonio-divisas")
    const btnOjo = document.getElementById("patrimonio-ojo")
    if (!grupo || !btnOjo) return

    // Las divisas dependen del historial completo (movimientos, cuentas archivadas,
    // snapshots, posiciones). Se recalcula en cada repintado y actualizarUI
    // vuelve a llamarla al terminar de cargar.
    const pintarOpciones = async () => {
        const divisas = await obtenerDivisasConHistorial(uid)
        if (!divisas.includes(divisaActual)) divisaActual = divisas[0]
        grupo.replaceChildren(...divisas.map(divisa => {
            const opcion = document.createElement("span")
            const activa = divisa === divisaActual
            opcion.className = "toggle-option" + (activa ? " active" : "")
            opcion.dataset.divisa = divisa
            opcion.setAttribute("role", "button")
            opcion.setAttribute("tabindex", "0")
            opcion.setAttribute("aria-pressed", String(activa))
            opcion.textContent = presentarDivisa(divisa)
            return opcion
        }))
    }
    repintarDivisasPatrimonio = pintarOpciones
    await pintarOpciones()

    const elegir = async (opcion) => {
        const divisa = opcion?.dataset?.divisa
        if (!divisa || divisa === divisaActual) return
        divisaActual = divisa
        await pintarOpciones()
        await refrescarValoresDashboard()
    }

    // El toggle no abre el modal ni recarga cards: solo cambia la divisa.
    grupo.addEventListener("click", async evento => {
        const opcion = evento.target.closest(".toggle-option")
        if (!opcion) return
        evento.preventDefault()
        evento.stopPropagation()
        await elegir(opcion)
    })
    grupo.addEventListener("keydown", async evento => {
        if (evento.key !== "Enter" && evento.key !== " ") return
        const opcion = evento.target.closest(".toggle-option")
        if (!opcion) return
        evento.preventDefault()
        evento.stopPropagation()
        await elegir(opcion)
    })

    // El ojo oculta las cifras de todas las cards del dashboard.
    btnOjo.addEventListener("click", evento => {
        evento.preventDefault()
        evento.stopPropagation()
        valoresOcultos = !valoresOcultos
        btnOjo.setAttribute("aria-pressed", String(valoresOcultos))
        btnOjo.setAttribute("aria-label", valoresOcultos ? "Mostrar valores" : "Ocultar valores")
        const svg = btnOjo.querySelector("svg")
        if (svg) {
            svg.style.transition = "opacity 0.15s ease"
            svg.style.opacity = "0"
            setTimeout(() => {
                btnOjo.replaceChildren(iconoNodo(valoresOcultos ? "eye-off" : "eye", 18))
                const nuevoSvg = btnOjo.querySelector("svg")
                if (nuevoSvg) {
                    nuevoSvg.style.transition = "opacity 0.15s ease"
                    nuevoSvg.style.opacity = "1"
                }
            }, 150)
        } else {
            btnOjo.replaceChildren(iconoNodo(valoresOcultos ? "eye-off" : "eye", 18))
        }
        document.querySelector(".dashboard")?.classList.toggle("valores-ocultos", valoresOcultos)
        if (valoresOcultos) aplicarMascaraValores()
        else desenmascararValores()
    })
}

// ============================================
// SELECTOR DE PERIODO
// ============================================

function configurarPeriodos(contenedor = document.getElementById("grafico-periodos"), alCambiar = cargarGraficoPatrimonio) {
    if (!contenedor) return

    const opciones = contenedor.querySelectorAll(".toggle-option")

    const marcarActivo = () => {
        opciones.forEach(opt => {
            opt.classList.toggle("active", opt.dataset.periodo === periodoGrafico)
        })
    }

    opciones.forEach(opt => {
        opt.addEventListener("click", async () => {
            if (opt.dataset.periodo === periodoGrafico) return
            periodoGrafico = opt.dataset.periodo
            marcarActivo()
            sesion.setPreferencias({ periodoEvolucion: periodoGrafico })
            actualizarPreferencias(uid, { periodoEvolucion: periodoGrafico }).catch(error => {
                console.warn("No se pudo guardar el periodo del gráfico:", error)
            })
            await alCambiar()
        })
    })

    marcarActivo()
}

// Toggle compartido por las cards Gastado / Ingresado / Balance: cada card
// con métricas lleva su propio grupo con `data-periodo-flujo`, porque todas
// comparten el MISMO `periodoFlujo`. Solo redibuja texto: los totales de
// cada ventana ya vienen calculados en `analiticaData.flujoPorPeriodo`, así
// que no hace falta releer Firestore.
function configurarPeriodoFlujoDashboard() {
    const contenedores = document.querySelectorAll("#periodo-flujo-gastos, #periodo-flujo-ingresos, #periodo-flujo-balance")

    contenedores.forEach(contenedor => {
        if (!contenedor || contenedor.dataset.eventosListos === "1") return
        contenedor.dataset.eventosListos = "1"

        const opciones = contenedor.querySelectorAll(".toggle-option")

        const marcarActivo = () => {
            opciones.forEach(opt => {
                opt.classList.toggle("active", opt.dataset.periodoFlujo === periodoFlujo)
            })
        }

        opciones.forEach(opt => {
            opt.addEventListener("click", event => {
                // La card es clicable y navega a /movimientos: sin esto, el
                // toggle se dispararía y la navegación también.
                event.stopPropagation()
                if (opt.dataset.periodoFlujo === periodoFlujo) return
                periodoFlujo = opt.dataset.periodoFlujo
                marcarActivo()
                actualizarFlujoPeriodo()
                sesion.setPreferencias({ periodoFlujo })
                actualizarPreferencias(uid, { periodoFlujo }).catch(error => {
                    console.warn("No se pudo guardar el periodo del flujo:", error)
                })
            })
        })

        marcarActivo()
    })
}

// ============================================
// GRÁFICO DE PATRIMONIO
// ============================================

async function actualizarGraficoPatrimonio() {
    if (!document.querySelector('[data-dashboard-card="grafico"]')?.isConnected) return
    if (!uid) return
    try {
        await registrarSnapshot(uid)
    } catch (error) {
        console.warn("No se pudo registrar snapshot:", error?.code, error?.message)
    }
    return cargarGraficoPatrimonio()
}

async function cargarGraficoPatrimonio() {
    const secuencia = ++secuenciaGraficoDashboard
    const periodo = obtenerPeriodo(periodoGrafico)
    const card = document.querySelector('[data-dashboard-card="grafico"]')
    if (!card?.isConnected) return
    mostrarEstadoGrafico("cargando", "")

    try {
        const datos = await obtenerPatrimonioParaGrafico(uid, periodo.dias)
        if (secuencia !== secuenciaGraficoDashboard || !card.isConnected) return
        datosGrafico = datos

        if (!datos?.labels?.length) {
            mostrarEstadoGrafico("vacio", "Sin datos para este periodo", "Los datos se registran automáticamente cada día")
            ocultarCanvas()
            return
        }

        mostrarCanvas()
        const instancia = await dibujarGrafico(datos, secuencia)
        if (!instancia) throw new Error("No se pudo crear el gráfico")
        if (secuencia === secuenciaGraficoDashboard && card.isConnected) ocultarEstadoGrafico()
    } catch (error) {
        if (secuencia !== secuenciaGraficoDashboard || !card.isConnected) return
        console.error("Error cargando gráfico de patrimonio:", error)
        mostrarEstadoGrafico("vacio", "No se pudo cargar el gráfico", error.message)
        ocultarCanvas()
    }
}

function dibujarGrafico(datos = datosGrafico, secuencia = secuenciaGraficoDashboard) {
    const card = document.querySelector('[data-dashboard-card="grafico"]')
    const canvas = document.getElementById("grafico-patrimonio")
    if (!card?.isConnected || !canvas?.isConnected || secuencia !== secuenciaGraficoDashboard) return null
    return crearGraficoPatrimonio("grafico-patrimonio", datos, {
        divisa: divisaActual,
        etiquetaDivisa: presentarDivisa(divisaActual)
    })
}

function mostrarEstadoGrafico(tipo, texto, hint = "") {
    const estado = document.getElementById("grafico-estado")
    if (!estado) return

    estado.replaceChildren(tipo === "cargando"
        ? contenidoDesdeTemplate("tpl-grafico-cargando")
        : contenidoDesdeTemplate("tpl-grafico-vacio", { valores: { texto, hint } }))
    estado.hidden = false
}

function ocultarEstadoGrafico() {
    const estado = document.getElementById("grafico-estado")
    if (!estado) return
    estado.hidden = true
    estado.replaceChildren()
}

function mostrarCanvas() {
    const canvas = document.getElementById("grafico-patrimonio")
    if (canvas) canvas.hidden = false
}

function ocultarCanvas() {
    const canvas = document.getElementById("grafico-patrimonio")
    if (canvas) canvas.hidden = true
}

// ============================================
// LIMPIEZA
// ============================================

export function destroy() {
    secuenciaGraficoDashboard++
    destruirGraficoPatrimonio()
    destruirGraficoPatrimonio("evolucion-modal")
    resizeObserverDashboard?.disconnect()
    resizeObserverDashboard = null
    gridObservado = null
    const app = document.getElementById("app-content")
    if (app) {
        app.classList.remove("scroll-fade", "scroll-fade-top", "scroll-fade-bottom")
    }
}

