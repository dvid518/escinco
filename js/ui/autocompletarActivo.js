// ============================================
// AUTOCOMPLETAR ACTIVO
// ============================================
// Componente reutilizable <input data-autocompletar-activo>
// Integra con CatalogoServicio.buscarActivos()
// ============================================

import { buscarActivos } from "../services/CatalogoServicio.js"

const DEBOUNCE_MS = 200
const MIN_QUERY_LEN = 2

const instanciasActivas = new WeakMap()

// Caché de resultados de búsqueda por query (evita llamar a la API dos veces
// con el mismo texto: el usuario borra, vuelve a escribir, etc.).
const cacheBusquedas = new Map()

/**
 * Inicializa un input con autocompletado de activos.
 * @param {HTMLInputElement} input
 * @param {Object} opciones
 * @param {("todos"|"accion"|"etf"|"crypto")} [opciones.tipo="todos"]
 * @param {Function} [opciones.onSeleccion] - Callback al seleccionar: (activo) => void
 * @param {HTMLElement} [opciones.contenedor] - Contenedor padre para el dropdown (default: input.parentElement)
 */
export function inicializarAutocompletarActivo(input, opciones = {}) {
    if (instanciasActivas.has(input)) return instanciasActivas.get(input)

    const { tipo = "todos", onSeleccion, contenedor = input.parentElement } = opciones

    let dropdown = null
    let debounceTimer = null
    let seleccionIndex = -1
    let resultadosActuales = []
    let estaAbierto = false
    let ignorarBlur = false
    let busquedaId = 0
    let controladorAbort = null
    let suprimirProximaBusqueda = false

    // --------------------------------------------
    // CREAR DROPDOWN
    // --------------------------------------------
    function crearDropdown() {
        const div = document.createElement("div")
        div.className = "autocompletar-dropdown"
        div.setAttribute("role", "listbox")
        div.setAttribute("aria-label", "Resultados de búsqueda de activos")
        div.hidden = true
        // Listener para mousedown: evita que blur cierre el dropdown antes de click
        div.addEventListener("mousedown", manejarMousedownDropdown)
        contenedor.appendChild(div)
        return div
    }

    // --------------------------------------------
    // RENDER RESULTADOS
    // --------------------------------------------
    function renderResultados(resultados, requestId) {
        // Descartar si esta respuesta es obsoleta
        if (requestId !== busquedaId) return

        resultadosActuales = resultados
        seleccionIndex = -1

        if (!dropdown) dropdown = crearDropdown()

        if (resultados.length === 0) {
            dropdown.innerHTML = `
                <div class="autocompletar-empty" role="status" aria-live="polite">
                    <span class="autocompletar-empty-icon">🔍</span>
                    <span>No se encontraron activos</span>
                </div>
            `
            dropdown.hidden = false
            estaAbierto = true
            return
        }

        dropdown.innerHTML = resultados.map((activo, i) => `
            <div class="autocompletar-item${i === 0 ? " seleccionado" : ""}"
                 role="option"
                 aria-selected="${i === 0}"
                 data-index="${i}"
                 data-simbolo="${activo.simbolo}"
                 data-exchange="${activo.exchange}">
                <div class="autocompletar-item-main">
                    <span class="autocompletar-item-simbolo">${activo.simbolo}</span>
                    <span class="autocompletar-item-tipo badge badge--${tipoBadge(activo.tipo)}">${activo.tipo.toUpperCase()}</span>
                </div>
                <div class="autocompletar-item-detalle">
                    <span class="autocompletar-item-nombre">${escapeHtml(truncarTexto(activo.nombre, 100))}</span>
                    <span class="autocompletar-item-meta">${activo.exchange} · ${activo.moneda}</span>
                </div>
            </div>
        `).join("")

        dropdown.hidden = false
        estaAbierto = true

        // Event listeners en items
        dropdown.querySelectorAll(".autocompletar-item").forEach(item => {
            item.addEventListener("click", () => seleccionarItem(parseInt(item.dataset.index, 10)))
            item.addEventListener("mouseenter", () => resaltarItem(parseInt(item.dataset.index, 10)))
        })
    }

    function tipoBadge(tipoActivo) {
        switch (tipoActivo) {
            case "crypto": return "positive"
            case "etf": return "info"
            case "accion": return "border"
            default: return "border"
        }
    }

    function escapeHtml(text) {
        const div = document.createElement("div")
        div.textContent = text
        return div.innerHTML
    }

    function truncarTexto(text, maxLen) {
        if (!text || text.length <= maxLen) return text
        return text.slice(0, maxLen) + "…"
    }

    // --------------------------------------------
    // NAVEGACIÓN TECLADO
    // --------------------------------------------
    function resaltarItem(index) {
        if (index < 0 || index >= resultadosActuales.length) return
        dropdown.querySelectorAll(".autocompletar-item").forEach((item, i) => {
            item.classList.toggle("seleccionado", i === index)
            item.setAttribute("aria-selected", i === index)
        })
        seleccionIndex = index
    }

    function seleccionarItem(index) {
        if (index < 0 || index >= resultadosActuales.length) return
        const activo = resultadosActuales[index]
        suprimirProximaBusqueda = true
        cerrarDropdown()
        input.value = activo.simbolo
        input.dispatchEvent(new Event("input", { bubbles: true }))
        if (onSeleccion) onSeleccion(activo)
    }

    function manejarTeclado(e) {
        if (!estaAbierto) return

        switch (e.key) {
            case "ArrowDown":
                e.preventDefault()
                resaltarItem(Math.min(seleccionIndex + 1, resultadosActuales.length - 1))
                break
            case "ArrowUp":
                e.preventDefault()
                resaltarItem(Math.max(seleccionIndex - 1, 0))
                break
            case "Enter":
                e.preventDefault()
                if (seleccionIndex >= 0) seleccionarItem(seleccionIndex)
                break
            case "Escape":
                cerrarDropdown()
                input.blur()
                break
        }
    }

    // --------------------------------------------
    // BÚSQUEDA
    // --------------------------------------------
    async function buscar(query) {
        if (!query || query.length < MIN_QUERY_LEN) {
            cerrarDropdown()
            return
        }

        // Incrementar ID de búsqueda para invalidar respuestas anteriores
        const requestId = ++busquedaId

        // Cancelar request anterior si existe
        if (controladorAbort) {
            controladorAbort.abort()
        }
        controladorAbort = new AbortController()

        try {
            // Mostrar loading
            if (!dropdown) dropdown = crearDropdown()
            dropdown.innerHTML = `
                <div class="autocompletar-loading" role="status" aria-live="polite">
                    <span class="autocompletar-spinner"></span>
                    <span>Buscando...</span>
                </div>
            `
            dropdown.hidden = false
            estaAbierto = true

            const clave = query.trim().toLowerCase()
            const cached = cacheBusquedas.get(clave)
            if (cached) {
                if (controladorAbort.signal.aborted || requestId !== busquedaId) return
                renderResultados(cached, requestId)
                return
            }

            // Pasar signal a buscarActivos si lo soporta, sino manejar abort manualmente
            const resultados = await buscarActivos(query, tipo, controladorAbort.signal)
            
            // Verificar si la búsqueda fue abortada o es obsoleta
            if (controladorAbort.signal.aborted || requestId !== busquedaId) return
            
            renderResultados(resultados, requestId)
            // Guardar en caché (incluido 0 resultados) para no repetir la llamada
            cacheBusquedas.set(clave, resultados)
        } catch (error) {
            // Ignorar errores de abort
            if (error.name === "AbortError" || requestId !== busquedaId) return
            
            console.warn("[autocompletarActivo] Error en búsqueda:", error.message)
            if (dropdown) {
                dropdown.innerHTML = `
                    <div class="autocompletar-error" role="alert">
                        <span>Error al buscar: ${escapeHtml(truncarTexto(error.message, 200))}</span>
                    </div>
                `
            }
        }
    }

    // --------------------------------------------
    // ABRIR / CERRAR
    // --------------------------------------------
    function cerrarDropdown() {
        if (dropdown) {
            dropdown.hidden = true
            estaAbierto = false
        }
        seleccionIndex = -1
    }

    function manejarFocus() {
        if (suprimirProximaBusqueda) {
            suprimirProximaBusqueda = false
            return
        }
        const valor = input.value.trim()
        if (valor.length >= MIN_QUERY_LEN) {
            buscar(valor)
        }
    }

    function manejarInput() {
        if (suprimirProximaBusqueda) {
            suprimirProximaBusqueda = false
            return
        }
        clearTimeout(debounceTimer)
        const valor = input.value.trim()
        if (valor.length < MIN_QUERY_LEN) {
            cerrarDropdown()
            return
        }
        debounceTimer = setTimeout(() => buscar(valor), DEBOUNCE_MS)
    }

    function manejarBlur() {
        if (ignorarBlur) {
            ignorarBlur = false
            return
        }
        // Pequeño delay para permitir click en item
        setTimeout(() => {
            if (!ignorarBlur) cerrarDropdown()
        }, 150)
    }

    function manejarMousedownDropdown() {
        ignorarBlur = true
    }

    // --------------------------------------------
    // EVENT LISTENERS
    // --------------------------------------------
    input.addEventListener("focus", manejarFocus)
    input.addEventListener("input", manejarInput)
    input.addEventListener("blur", manejarBlur)
    input.addEventListener("keydown", manejarTeclado)

    // --------------------------------------------
    // API PÚBLICA
    // --------------------------------------------
    const api = {
        destruir() {
            input.removeEventListener("focus", manejarFocus)
            input.removeEventListener("input", manejarInput)
            input.removeEventListener("blur", manejarBlur)
            input.removeEventListener("keydown", manejarTeclado)
            if (dropdown) {
                dropdown.removeEventListener("mousedown", manejarMousedownDropdown)
                dropdown.remove()
                dropdown = null
            }
            clearTimeout(debounceTimer)
            if (controladorAbort) {
                controladorAbort.abort()
                controladorAbort = null
            }
            instanciasActivas.delete(input)
        },
        cerrar: cerrarDropdown,
        buscar,
        obtenerResultados: () => resultadosActuales
    }

    instanciasActivas.set(input, api)
    return api
}

/**
 * Inicializa todos los inputs con data-autocompletar-activo en un contenedor.
 * Útil para inicializar en masa tras renderizar un modal.
 * @param {HTMLElement} contenedor
 * @param {Object} opciones
 */
export function inicializarAutocompletarEnContenedor(contenedor, opciones = {}) {
    const inputs = contenedor.querySelectorAll("input[data-autocompletar-activo]")
    inputs.forEach(input => inicializarAutocompletarActivo(input, opciones))
}