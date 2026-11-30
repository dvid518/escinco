// Regresión CP015/O015: persistencia real de Panel/Modal al navegar, recargar
// y volver de Modal a Panel.
//
// Extrae el código REAL de js/ui/configuracion.js (configurarModoConfiguracion,
// configComoPagina, modoConfigActual) y lo ejecuta con un DOM simulado y una
// sesión simulada, sin tocar Firebase Auth ni reglas de Firestore.
//
// Comprueba:
//   1. Al abrir, el modo guardado se refleja en los toggles (panel activo por defecto).
//   2. Al clickear "modal", se persiste inmediatamente en sesión (no se espera a "Guardar").
//   3. Al "recargar" (nueva instancia de sesión con los valores guardados), el modo se mantiene.
//   4. Se puede volver de Modal a Panel (el handler no debe quedar bloqueado por un
//      modo "activo" capturado al montar).
//   5. Al navegar (volver a montar configuración), el modo guardado se respeta.
import { leer, nuevoReporter, extraerFuncion } from "./helpers.mjs"

export default function ejecutar(t = nuevoReporter("cp015-panel-modal")) {
    const SRC = leer("js/ui/configuracion.js")

    // Extrae el cuerpo (sin firma) de las funciones reales.
    function cuerpo(nombre) {
        const src = extraerFuncion(SRC, nombre)
        return src.slice(src.indexOf("{") + 1, src.lastIndexOf("}"))
    }

    const cuerpoComoPagina = cuerpo("configComoPagina")
    const cuerpoModoActual = cuerpo("modoConfigActual")
    const cuerpoConfigurar = cuerpo("configurarModoConfiguracion")

    // Crea ejecutables inyectando las dependencias libres.
    const configComoPagina = new Function("sesion", cuerpoComoPagina)
    const modoConfigActual = new Function("configComoPagina", cuerpoModoActual)
    const configurarModoConfiguracion = new Function(
        "document", "sesion", "modoConfigActual", "marcarCambioNuevo", "actualizarEstadoGuardar",
        cuerpoConfigurar
    )

    // -------------------------------------------------------------------
    // DOM simulado mínimo: toggles con dataset.configModo y classList.
    // -------------------------------------------------------------------
    function mkToggle(modo) {
        const clases = new Set()
        return {
            dataset: { configModo: modo },
            classList: {
                add: (c) => clases.add(c),
                remove: (c) => clases.delete(c),
                toggle: (c, forzado) => {
                    if (forzado === undefined) {
                        if (clases.has(c)) clases.delete(c)
                        else clases.add(c)
                    } else {
                        if (forzado) clases.add(c); else clases.delete(c)
                    }
                },
                contains: (c) => clases.has(c)
            },
            addEventListener: () => {},
            get active() { return clases.has("active") }
        }
    }

    function mkDocument(modoPanel, modoModal) {
        const opts = [mkToggle(modoPanel), mkToggle(modoModal)]
        return { querySelectorAll: () => opts, getElementById: () => null }
    }

    // -------------------------------------------------------------------
    // Sesión simulada: getPreferencias / setPreferencias.
    // -------------------------------------------------------------------
    function mkSesion(prefs = {}) {
        let almacenado = { ...prefs }
        return {
            getPreferencias: () => ({ ...almacenado }),
            setPreferencias: (p) => { almacenado = { ...almacenado, ...p } },
            leido: () => almacenado
        }
    }

    const marcar = { n: 0, fn: () => { marcar.n++ } }
    const guardar = { n: 0, fn: () => { guardar.n++ } }

    // ---------------------------------------------------------------
    // 1. Al abrir, el modo guardado se refleja en los toggles (panel por defecto).
    // ---------------------------------------------------------------
    const sesion1 = mkSesion({ accesibilidad: { configComoPagina: true } })
    const doc1 = mkDocument("panel", "modal")
    const modoActual1 = () => modoConfigActual(() => configComoPagina(sesion1))
    configurarModoConfiguracion(doc1, sesion1, modoActual1, marcar.fn, guardar.fn)

    const [tPanel1, tModal1] = doc1.querySelectorAll()
    t.check("CP015 por defecto está en Panel", tPanel1.active === true && tModal1.active === false,
        `panel=${tPanel1.active} modal=${tModal1.active}`)

    // ---------------------------------------------------------------
    // 2. Al clickear "modal", se persiste inmediatamente en sesión.
    // ---------------------------------------------------------------
    const capturados = {}
    const doc2 = (function () {
        const opts = [mkToggle("panel"), mkToggle("modal")]
        opts[0].addEventListener = (_, cb) => { capturados.panel = cb }
        opts[1].addEventListener = (_, cb) => { capturados.modal = cb }
        return { querySelectorAll: () => opts, getElementById: () => null }
    })()

    const sesion2 = mkSesion({ accesibilidad: { configComoPagina: true } })
    const modoActual2 = () => modoConfigActual(() => configComoPagina(sesion2))
    configurarModoConfiguracion(doc2, sesion2, modoActual2, marcar.fn, guardar.fn)

    // Click en "modal".
    capturados.modal()
    t.check("CP015 click modal persiste configComoPagina=false",
        sesion2.leido().accesibilidad.configComoPagina === false)
    const [p2, m2] = doc2.querySelectorAll()
    t.check("CP015 click modal activa toggle modal y desactiva panel",
        m2.active === true && p2.active === false,
        `panel=${p2.active} modal=${m2.active}`)

    // ---------------------------------------------------------------
    // 3. Al "recargar" (nueva sesión con los valores guardados), el modo se mantiene.
    // ---------------------------------------------------------------
    const sesion3 = mkSesion(sesion2.leido()) // sesión nueva tras recarga, mismos valores
    const modoTrasRecarga = configComoPagina(sesion3)
    t.check("CP015 tras recarga configComoPagina sigue siendo false", modoTrasRecarga === false)
    const modoActualTrasRecarga = modoConfigActual(() => configComoPagina(sesion3))
    t.check("CP015 modo actual tras recarga es 'modal'", modoActualTrasRecarga === "modal")

    // ---------------------------------------------------------------
    // 4. Se puede volver de Modal a Panel (no queda bloqueado por 'activo' capturado).
    // ---------------------------------------------------------------
    const sesion4 = mkSesion(sesion2.leido()) // modo actual: modal
    const modoActual4 = () => modoConfigActual(() => configComoPagina(sesion4))
    const doc4 = (function () {
        const opts = [mkToggle("panel"), mkToggle("modal")]
        opts[0].addEventListener = (_, cb) => { capturados.panel = cb }
        opts[1].addEventListener = (_, cb) => { capturados.modal = cb }
        return { querySelectorAll: () => opts, getElementById: () => null }
    })()
    configurarModoConfiguracion(doc4, sesion4, modoActual4, marcar.fn, guardar.fn)

    // El modo actual es modal. Click en panel.
    capturados.panel()
    t.check("CP015 click panel desde modal vuelve a configComoPagina=true",
        sesion4.leido().accesibilidad.configComoPagina === true)
    const [p4, m4] = doc4.querySelectorAll()
    t.check("CP015 click panel activa panel y desactiva modal",
        p4.active === true && m4.active === false,
        `panel=${p4.active} modal=${m4.active}`)

    // ---------------------------------------------------------------
    // 5. Al navegar (volver a montar configuración), el modo guardado se respeta
    //    y no se acumulan listeners que dupliquen el comportamiento.
    // ---------------------------------------------------------------
    const sesion5 = mkSesion({ accesibilidad: { configComoPagina: true } })
    const doc5 = (function () {
        const opts = [mkToggle("panel"), mkToggle("modal")]
        opts[0].addEventListener = (_, cb) => { capturados.panel = cb }
        opts[1].addEventListener = (_, cb) => { capturados.modal = cb }
        return { querySelectorAll: () => opts, getElementById: () => null }
    })()
    const modoActual5 = () => modoConfigActual(() => configComoPagina(sesion5))
    configurarModoConfiguracion(doc5, sesion5, modoActual5, marcar.fn, guardar.fn)
    configurarModoConfiguracion(doc5, sesion5, modoActual5, marcar.fn, guardar.fn)

    const [p5, m5] = doc5.querySelectorAll()
    t.check("CP015 doble montaje respeta modo panel guardado",
        p5.active === true && m5.active === false,
        `panel=${p5.active} modal=${m5.active}`)

    return t
}
