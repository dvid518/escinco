import { observeAuth, startInactivityTimer, aplicarPersistenciaSesion } from "../../firebase/auth.js"
import { sesion } from "./sesion.js"
import { initRouter } from "./router.js"
import { obtenerPreferencias, asegurarCuentaEfectivoInicial } from "../../firebase/firestore.js"
import { db } from "../../firebase/firestore.js"
import { doc, updateDoc, serverTimestamp } from "../../firebase/firebaseClient.js"
import { eliminarEtiquetasPrincipales } from "../repositories/EtiquetaRepositorio.js"
import { initTemaLocal, sincronizarTemaFirestore } from "./tema.js"
import { initPWA } from "./pwa.js"
import { initDoodles } from "../ui/doodles.js"
import { initAtajos } from "./atajos.js"
import { configurarDelegacionLastbar, activarTooltipsLastbar } from "./lastbar.js"
import { configurarColapsoSidebar } from "../ui/colapsoSidebar.js"
import { iniciarDesvanecidoScrolls } from "../ui/scrollEdges.js"

let appInicializado = false
let bootFinalizado = false
let bootEnProgreso = false
let avisoBootVisible = false

// Aplicar tema ANTES de cualquier otra cosa (evita flash)
initTemaLocal()
initPWA()
iniciarDesvanecidoScrolls()

// Escincos doodles (solo el tap de 5 dedos; el spin del logo es de login/register)
initDoodles({ logoSpin: false })

export async function initApp() {
    if (bootEnProgreso) return
    bootEnProgreso = true

    // Timeout de seguridad: si en 10 s el arranque no termina,
    // se quita el .loading igualmente (evita pantalla negra).
    const timeoutBoot = setTimeout(mostrarAvisoTimeout, 10000)

    await observeAuth(async (user) => {
        if (bootFinalizado) return

        // Sin sesión, o con sesión pero sin el correo verificado, el dashboard
        // no se pinta: se sustituye la URL y no se toca nada más. El dashboard
        // exige las dos cosas. Un usuario recién registrado tiene sesión pero
        // no está verificado, y puede llegar aquí por un /dashboard guardado o
        // por la copia del SW en caché, no solo desde auth.js.
        if (!user || !user.emailVerified) {
            quitarCarga()
            clearTimeout(timeoutBoot)
            // El dashboard exige sesión: sin ella se va a /login. La landing
            // pública vive en "/" y no redirige, así que mandar aquí a "/"
            // mostraría la presentación en vez del panel.
            window.location.replace("/login")
            return
        }

        // Actualizar último ingreso en Firestore
        try {
            const userRef = doc(db, "usuarios", user.uid)
            await updateDoc(userRef, { ultimoIngreso: serverTimestamp() })
        } catch (error) {
            console.warn("[WARN] No se pudo actualizar último ingreso:", error)
        }

        try {
            sesion.setUsuario({
                uid: user.uid,
                email: user.email,
                nombre: user.displayName || "Usuario"
            })
            console.info("[INFO] Usuario autenticado:", user.uid)

            // Las tres llamadas son independientes: se lanzan en paralelo para
            // no sumar sus latencias en serie. Si una falla, las otras ya están
            // en marcha y el catch de abajo continúa con valores por defecto.
            const [, , prefs] = await Promise.all([
                asegurarCuentaEfectivoInicial(user.uid, user),
                // Limpieza puntual: borra las 8 etiquetas principales que se
                // sembraban por cuenta. Las 5 categorías del sistema ya no están
                // aquí (viven en el código), así que el catálogo se queda solo
                // con lo que creó el usuario.
                eliminarEtiquetasPrincipales(user.uid),
                obtenerPreferencias(user.uid)
            ])
            if (prefs) {
                sesion.setPreferencias(prefs)
                console.info("[INFO] Preferencias cargadas:", prefs)

                // Sincronizar tema local ↔ Firestore
                await sincronizarTemaFirestore(user.uid, prefs.tema)
            } else {
                console.info("[INFO] Sin preferencias guardadas, usando valores por defecto")
                // Sincronizar el tema local hacia Firestore
                await sincronizarTemaFirestore(user.uid, null)
            }
        } catch (error) {
            // Si cargar preferencias falla, continuar con los valores por defecto
            console.warn("[WARN] Error cargando preferencias:", error)
            sesion.setPreferencias({})
        }

        // Persistencia de sesión según preferencias.seg.cerrarAlCerrarPestana
        // (true = sessionStorage, false = localStorage).
        const seg = sesion.getPreferencias()?.seg || {}
        try {
            await aplicarPersistenciaSesion(seg.cerrarAlCerrarPestana !== false)
        } catch (error) {
            console.warn("[WARN] No se pudo aplicar la persistencia de sesión:", error)
        }

        try {
            if (!appInicializado) {
                appInicializado = true
                aplicarAparienciaInicial()
                initRouter("dashboard")
                startInactivityTimer()
                configurarDelegacionLastbar()
                configurarColapsoSidebar()
                initAtajos()
            }

            // Esperar a que el dashboard emita "dashboard-listo" (esqueletos pintados
            // o datos de cache) antes de quitar body.loading y animar el logo.
            // Con timeout de seguridad por si el evento no llega.
            const dashboardListo = new Promise(resolve => {
                const onListo = () => {
                    document.removeEventListener("dashboard-listo", onListo)
                    resolve()
                }
                document.addEventListener("dashboard-listo", onListo)
                // Fallback: si en 3s no llega el evento, continuar anyway
                setTimeout(() => {
                    document.removeEventListener("dashboard-listo", onListo)
                    resolve()
                }, 3000)
            })

            await Promise.all([
                dashboardListo,
                new Promise(resolve => setTimeout(resolve, 50))
            ])
            clearTimeout(timeoutBoot)
            finalizarBoot()
        } catch (error) {
            console.error("[ERROR] Error inicializando la app:", error)
            clearTimeout(timeoutBoot)
            finalizarBoot()
            mostrarErrorBoot(error)
        }
    }).catch(error => {
        console.error("[ERROR] Error en el observer de auth:", error)
        clearTimeout(timeoutBoot)
        finalizarBoot()
        mostrarErrorBoot(error)
    })
}

// ============================================
// APARIENCIA INICIAL (lastbar + navegación)
// ============================================
// Se aplica en cada arranque según preferencias, no solo al guardar.

function aplicarAparienciaInicial() {
    const prefs = sesion.getPreferencias()

    // Páginas visibles en el menú (bug de persistencia)
    const paginas = prefs.paginas || {}
    document.querySelectorAll(".nav-container a").forEach(link => {
        const page = link.dataset.page
        if (page && paginas[page] === false) {
            link.classList.add("nav-oculto")
        } else {
            link.classList.remove("nav-oculto")
        }
    })

    // La lastbar es siempre visible: se aplica en router.js tras renderizar
    // cada lastbar (sin modo de ocultar).
}

// ============================================
// ARRANQUE · CONTROL DE LA PANTALLA DE CARGA
// ============================================

function quitarCarga() {
    const logoLoading = document.getElementById("logo-loading")

    // Quitar body.loading e iniciar el desvanecimiento del logo al mismo tiempo
    document.body.classList.remove("loading")

    if (logoLoading) {
        logoLoading.classList.add("desapareciendo")
    }

    // Animar entrada de la lastbar sincronizada con la salida del logo
    activarTooltipsLastbar()

    // Eliminar el nodo del logo tras la transición
    setTimeout(() => logoLoading?.remove(), 400)
}

function finalizarBoot() {
    if (bootFinalizado) return
    bootFinalizado = true
    quitarCarga()
    ocultarAvisoBoot()
}

function mostrarAvisoTimeout() {
    if (bootFinalizado) return
    console.warn("[WARN] La app tarda más de 5 s en arrancar. Se muestra la interfaz igualmente.")
    quitarCarga()
    mostrarAvisoBoot("La aplicación tardó demasiado en cargar. Si el problema persiste, recarga la página.")
}

function mostrarAvisoBoot(mensaje) {
    const contenido = document.getElementById("app-content")
    if (!contenido) return
    avisoBootVisible = true
    const aviso = document.createElement("div")
    aviso.className = "lista-vacia"
    aviso.id = "aviso-boot"
    const parrafo = document.createElement("p")
    parrafo.textContent = mensaje
    aviso.append(parrafo)
    contenido.replaceChildren(aviso)
}

function ocultarAvisoBoot() {
    if (!avisoBootVisible) return
    avisoBootVisible = false
    document.getElementById("aviso-boot")?.remove()
}

function mostrarErrorBoot(error) {
    const contenido = document.getElementById("app-content")
    if (!contenido) return
    const aviso = document.createElement("div")
    aviso.className = "lista-vacia error"
    const titulo = document.createElement("p")
    titulo.textContent = "No se pudo cargar la aplicación."
    const detalle = document.createElement("p")
    detalle.className = "lista-vacia-hint"
    detalle.textContent = error?.message || "Error desconocido"
    aviso.append(titulo, detalle)
    contenido.replaceChildren(aviso)
}

document.addEventListener("DOMContentLoaded", () => initApp().catch(error => {
    console.error("[ERROR] Error en initApp:", error)
}))