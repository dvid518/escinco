/**
 * Hero Typewriter Animation - escinco
 *
 * Máquina de estados: typing → holding → deleting → typingBrand → holdingBrand → deletingBrand → next
 * El hero escribe un mensaje, lo borra, escribe "escinco.", lo borra, y pasa al siguiente mensaje.
 * El navbar (home-marca-nombre) NUNCA cambia, siempre permanece "escinco."
 * Respeta prefers-reduced-motion y gestiona ciclo de vida.
 */

// Mensajes del hero (el primero está en el H1 del HTML)
const MENSAJES = [
    "El dashboard que tu Excel no puede darte.",
    "Descubre cuánto dinero tienes realmente.",
    "Todas tus inversiones. Una sola visión.",
    "Tu patrimonio, siempre bajo control.",
    "Entiende tu patrimonio en segundos."
]

const MARCA_HERO = "escinco."

// Configuración de tiempos (ms)
const CONFIG = {
    escribirPorChar: 55,      // 45-65 ms/caracter
    pausa: 2000,              // 1800-2200 ms (mensajes)
    pausaMarca: 600,          // pausa con "escinco." visible
    borrarPorChar: 30,        // 25-35 ms/caracter
}

// Estados de la máquina
const ESTADO = {
    TYPING: "typing",           // escribiendo mensaje
    HOLDING: "holding",         // mensaje completo visible
    DELETING: "deleting",       // borrando mensaje
    TYPING_BRAND: "typingBrand", // escribiendo "escinco."
    HOLDING_BRAND: "holdingBrand", // "escinco." visible
    DELETING_BRAND: "deletingBrand" // borrando "escinco."
}

let estadoActual = null
let indiceActual = 0
let enPausa = false
let inicializado = false
let visibilidadHandler = null
let timeoutsActivos = []

let elementoTexto = null

// Char index para typing/deleting
let charIndex = 0
let charsActuales = []

function obtenerElementos() {
    elementoTexto = document.querySelector(".home-titular-texto")
}

function limpiarTodo() {
    timeoutsActivos.forEach(id => clearTimeout(id))
    timeoutsActivos = []
}

function setTimeoutSeguro(fn, delay) {
    const id = setTimeout(fn, delay)
    timeoutsActivos.push(id)
    return id
}

function reducirMovimientoHabilitado() {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches
}

function obtenerMensaje(indice) {
    return MENSAJES[indice % MENSAJES.length]
}

function cambiarEstado(nuevoEstado) {
    if (enPausa || reducirMovimientoHabilitado()) return
    estadoActual = nuevoEstado
    ejecutarEstado()
}

function ejecutarEstado() {
    if (enPausa || reducirMovimientoHabilitado()) return

    switch (estadoActual) {
        case ESTADO.TYPING:
            ejecutarTyping()
            break
        case ESTADO.HOLDING:
            ejecutarHolding()
            break
        case ESTADO.DELETING:
            ejecutarDeleting()
            break
        case ESTADO.TYPING_BRAND:
            ejecutarTypingBrand()
            break
        case ESTADO.HOLDING_BRAND:
            ejecutarHoldingBrand()
            break
        case ESTADO.DELETING_BRAND:
            ejecutarDeletingBrand()
            break
    }
}

// Escribir mensaje carácter a carácter
function ejecutarTyping() {
    if (!elementoTexto) return

    const mensaje = obtenerMensaje(indiceActual)
    charsActuales = mensaje.split("")
    charIndex = 0

    elementoTexto.textContent = ""
    elementoTexto.classList.add("home-titular-texto--cursor-activo")

    function escribirSiguiente() {
        if (enPausa || reducirMovimientoHabilitado()) return

        if (charIndex >= charsActuales.length) {
            elementoTexto.classList.add("home-titular-texto--cursor-activo")
            cambiarEstado(ESTADO.HOLDING)
            return
        }

        elementoTexto.textContent += charsActuales[charIndex]
        charIndex++

        const delay = CONFIG.escribirPorChar + Math.random() * 20 - 10
        setTimeoutSeguro(escribirSiguiente, Math.max(20, delay))
    }

    escribirSiguiente()
}

// Pausa tras escribir mensaje completo
function ejecutarHolding() {
    elementoTexto.classList.add("home-titular-texto--cursor-activo")

    setTimeoutSeguro(() => {
        if (enPausa || reducirMovimientoHabilitado()) return
        cambiarEstado(ESTADO.DELETING)
    }, CONFIG.pausa)
}

// Borrar mensaje carácter a carácter
function ejecutarDeleting() {
    if (!elementoTexto) return

    const textoActual = elementoTexto.textContent
    charsActuales = textoActual.split("")
    charIndex = charsActuales.length

    elementoTexto.classList.remove("home-titular-texto--cursor-activo")

    function borrarSiguiente() {
        if (enPausa || reducirMovimientoHabilitado()) return

        if (charIndex <= 0) {
            elementoTexto.textContent = ""
            cambiarEstado(ESTADO.TYPING_BRAND)
            return
        }

        charIndex--
        elementoTexto.textContent = charsActuales.slice(0, charIndex).join("")

        const delay = CONFIG.borrarPorChar + Math.random() * 10 - 5
        setTimeoutSeguro(borrarSiguiente, Math.max(10, delay))
    }

    borrarSiguiente()
}

// Escribir "escinco." en el hero
function ejecutarTypingBrand() {
    if (!elementoTexto) return

    charsActuales = MARCA_HERO.split("")
    charIndex = 0

    elementoTexto.textContent = ""
    elementoTexto.classList.add("home-titular-texto--cursor-activo")

    function escribirSiguiente() {
        if (enPausa || reducirMovimientoHabilitado()) return

        if (charIndex >= charsActuales.length) {
            elementoTexto.classList.add("home-titular-texto--cursor-activo")
            cambiarEstado(ESTADO.HOLDING_BRAND)
            return
        }

        elementoTexto.textContent += charsActuales[charIndex]
        charIndex++

        const delay = CONFIG.escribirPorChar + Math.random() * 20 - 10
        setTimeoutSeguro(escribirSiguiente, Math.max(20, delay))
    }

    escribirSiguiente()
}

// Pausa con "escinco." visible
function ejecutarHoldingBrand() {
    elementoTexto.classList.add("home-titular-texto--cursor-activo")

    setTimeoutSeguro(() => {
        if (enPausa || reducirMovimientoHabilitado()) return
        cambiarEstado(ESTADO.DELETING_BRAND)
    }, CONFIG.pausaMarca)
}

// Borrar "escinco." y pasar al siguiente mensaje
function ejecutarDeletingBrand() {
    if (!elementoTexto) return

    const textoActual = elementoTexto.textContent
    charsActuales = textoActual.split("")
    charIndex = charsActuales.length

    elementoTexto.classList.remove("home-titular-texto--cursor-activo")

    function borrarSiguiente() {
        if (enPausa || reducirMovimientoHabilitado()) return

        if (charIndex <= 0) {
            elementoTexto.textContent = ""
            avanzarIndice()
            return
        }

        charIndex--
        elementoTexto.textContent = charsActuales.slice(0, charIndex).join("")

        const delay = CONFIG.borrarPorChar + Math.random() * 10 - 5
        setTimeoutSeguro(borrarSiguiente, Math.max(10, delay))
    }

    borrarSiguiente()
}

function avanzarIndice() {
    indiceActual = (indiceActual + 1) % MENSAJES.length
    cambiarEstado(ESTADO.TYPING)
}

function pausarAnimacion() {
    enPausa = true
    if (elementoTexto) {
        elementoTexto.classList.remove("home-titular-texto--cursor-activo")
    }
}

function reanudarAnimacion() {
    if (enPausa && !reducirMovimientoHabilitado()) {
        enPausa = false
        if (estadoActual) {
            ejecutarEstado()
        } else {
            cambiarEstado(ESTADO.TYPING)
        }
    }
}

function manejarVisibilidad() {
    if (document.hidden) {
        pausarAnimacion()
    } else {
        reanudarAnimacion()
    }
}

export function initHeroAnimation() {
    if (inicializado) return
    obtenerElementos()

    if (!elementoTexto) {
        console.warn("[heroAnimation] Elementos requeridos no encontrados")
        return
    }

    if (reducirMovimientoHabilitado()) {
        inicializado = true
        return
    }

    visibilidadHandler = manejarVisibilidad.bind(null)
    document.addEventListener("visibilitychange", visibilidadHandler)

    // Iniciar: el primer mensaje ya está en el HTML, esperar y empezar a borrar
    setTimeoutSeguro(() => {
        if (!enPausa && !reducirMovimientoHabilitado()) {
            indiceActual = 0
            cambiarEstado(ESTADO.DELETING)
        }
    }, 1500)

    inicializado = true
}

export function destroyHeroAnimation() {
    if (!inicializado) return

    enPausa = true
    limpiarTodo()

    if (visibilidadHandler) {
        document.removeEventListener("visibilitychange", visibilidadHandler)
        visibilidadHandler = null
    }

    if (elementoTexto) {
        elementoTexto.classList.remove("home-titular-texto--cursor-activo")
        elementoTexto.textContent = MENSAJES[0]
    }

    estadoActual = null
    indiceActual = 0
    inicializado = false
}