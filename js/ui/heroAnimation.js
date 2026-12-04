/**
 * Hero Typewriter Animation - escinco
 *
 * Efecto de escritura/borrado progresivo con Anime.js v4.
 * Coordina el hero (H1) con el dominio en el header.
 * Respeta prefers-reduced-motion y gestiona ciclo de vida.
 */

import { animate } from "../lib/anime.esm.min.js"

// Mensajes del hero (el primero esta en el H1 del HTML)
const MENSAJES = [
    "El dashboard que tu Excel no puede darte.",
    "Descubre cuanto dinero tienes realmente.",
    "Todas tus inversiones. Una sola vision.",
    "Tu patrimonio, siempre bajo control.",
    "Entiende tu patrimonio en segundos."
]

const DOMINIO = "www.escinco.com"

// Configuracion de tiempos (ms)
const CONFIG = {
    escribirPorChar: 55,      // 45-65 ms/caracter
    pausa: 2000,              // 1800-2200 ms
    borrarPorChar: 30,        // 25-35 ms/caracter
    transicionDominio: 300,   // fade in/out del dominio
    cursorBlink: 530          // parpadeo cursor
}

let animacionActual = null
let indiceActual = 0
let enPausa = false
let inicializado = false
let visibilidadHandler = null

const elementoTexto = document.querySelector(".home-titular-texto")
const elementoCursor = document.querySelector(".home-titular-cursor")
const elementoDominio = document.getElementById("home-marca-nombre")

// Guarda el texto original de la marca
const marcaOriginal = elementoDominio?.textContent?.trim() || "escinco."

function reducirMovimientoHabilitado() {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches
}

function obtenerMensaje(indice) {
    return MENSAJES[indice % MENSAJES.length]
}

function escribirTexto(texto, onComplete) {
    if (!elementoTexto) return

    const chars = texto.split("")
    let charIndex = 0

    function escribirSiguiente() {
        if (charIndex >= chars.length) {
            elementoCursor.classList.add("home-titular-cursor--parpadea")
            onComplete?.()
            return
        }

        elementoTexto.textContent += chars[charIndex]
        charIndex++

        // Pequeno delay aleatorio para sensacion natural
        const delay = CONFIG.escribirPorChar + Math.random() * 20 - 10
        setTimeout(escribirSiguiente, Math.max(20, delay))
    }

    elementoTexto.textContent = ""
    elementoCursor.classList.remove("home-titular-cursor--parpadea")
    escribirSiguiente()
}

function borrarTexto(onComplete) {
    if (!elementoTexto) return

    const textoActual = elementoTexto.textContent
    let charIndex = textoActual.length

    function borrarSiguiente() {
        if (charIndex <= 0) {
            elementoCursor.classList.remove("home-titular-cursor--parpadea")
            onComplete?.()
            return
        }

        charIndex--
        elementoTexto.textContent = textoActual.substring(0, charIndex)

        const delay = CONFIG.borrarPorChar + Math.random() * 10 - 5
        setTimeout(borrarSiguiente, Math.max(10, delay))
    }

    elementoCursor.classList.remove("home-titular-cursor--parpadea")
    borrarSiguiente()
}

function mostrarDominio(onComplete) {
    if (!elementoDominio) {
        onComplete?.()
        return
    }

    // Transicion: fade out marca -> cambio texto -> fade in dominio
    animate(elementoDominio, {
        opacity: [1, 0],
        duration: CONFIG.transicionDominio / 2,
        easing: "easeOutQuad"
    }).finished.then(() => {
        elementoDominio.textContent = DOMINIO
        return animate(elementoDominio, {
            opacity: [0, 1],
            duration: CONFIG.transicionDominio / 2,
            easing: "easeOutQuad"
        }).finished
    }).then(() => {
        onComplete?.()
    })
}

function restaurarMarca(onComplete) {
    if (!elementoDominio) {
        onComplete?.()
        return
    }

    animate(elementoDominio, {
        opacity: [1, 0],
        duration: CONFIG.transicionDominio / 2,
        easing: "easeOutQuad"
    }).finished.then(() => {
        elementoDominio.textContent = marcaOriginal
        return animate(elementoDominio, {
            opacity: [0, 1],
            duration: CONFIG.transicionDominio / 2,
            easing: "easeOutQuad"
        }).finished
    }).then(() => {
        onComplete?.()
    })
}

function cicloAnimacion() {
    if (enPausa || reducirMovimientoHabilitado()) return

    const mensaje = obtenerMensaje(indiceActual)

    escribirTexto(mensaje, () => {
        if (enPausa) return

        // Pausa tras escribir completo
        setTimeout(() => {
            if (enPausa) return

            borrarTexto(() => {
                if (enPausa) return

                // Mostrar dominio en header
                mostrarDominio(() => {
                    if (enPausa) return

                    // Pausa breve con dominio visible
                    setTimeout(() => {
                        if (enPausa) return

                        // Restaurar marca y avanzar al siguiente mensaje
                        restaurarMarca(() => {
                            if (enPausa) return

                            indiceActual = (indiceActual + 1) % MENSAJES.length
                            cicloAnimacion()
                        })
                    }, 600)
                })
            })
        }, CONFIG.pausa)
    })
}

function pausarAnimacion() {
    enPausa = true
}

function reanudarAnimacion() {
    if (enPausa && !reducirMovimientoHabilitado()) {
        enPausa = false
        cicloAnimacion()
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
    if (!elementoTexto || !elementoCursor || !elementoDominio) {
        console.warn("[heroAnimation] Elementos requeridos no encontrados")
        return
    }

    // Modo reducido: solo primer mensaje estatico
    if (reducirMovimientoHabilitado()) {
        elementoCursor.style.display = "none"
        inicializado = true
        return
    }

    // Configurar cursor parpadeante (CSS se encarga, solo clase)
    elementoCursor.classList.add("home-titular-cursor--parpadea")

    // Pausar en background tab
    visibilidadHandler = manejarVisibilidad.bind(null)
    document.addEventListener("visibilitychange", visibilidadHandler)

    // Iniciar ciclo tras breve delay para que se vea el primer mensaje
    setTimeout(() => {
        if (!enPausa && !reducirMovimientoHabilitado()) {
            // El primer mensaje ya esta en el HTML, empezar borrandolo
            borrarTexto(() => {
                if (!enPausa) {
                    indiceActual = 1 // Segundo mensaje (indice 1)
                    cicloAnimacion()
                }
            })
        }
    }, 1500)

    inicializado = true
}

export function destroyHeroAnimation() {
    if (!inicializado) return

    enPausa = true
    if (visibilidadHandler) {
        document.removeEventListener("visibilitychange", visibilidadHandler)
        visibilidadHandler = null
    }

    // Cancelar animaciones Anime.js activas
    if (animacionActual) {
        try { animacionActual.pause() } catch {}
        animacionActual = null
    }

    // Restaurar estado original
    if (elementoDominio) {
        elementoDominio.textContent = marcaOriginal
        elementoDominio.style.opacity = ""
    }
    if (elementoCursor) {
        elementoCursor.classList.remove("home-titular-cursor--parpadea")
    }

    inicializado = false
}