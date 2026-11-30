// Regresión CP016/O016 (ámbito Paso 1): Acciones siempre visibles en ambos
// listados, incluyendo renderizado dinámico.
//
// Extrae el código REAL de `aplicarAccionesSiempreVisibles` de
// js/pages/movimientos.js y lo ejecuta con DOM y sesión simulados.
//
// Comprueba:
//   1. Cuando accionesSiempreVisibles === true, se añade la clase
//      "acciones-siempre-visibles" a #lista-movimientos.
//   2. Cuando === false, se elimina la clase.
//   3. Cuando no existe el elemento en el DOM, no lanza error.
//   4. Lee el valor de sesión (no de un estado local obsoleto).
//
// Además documenta (como hallazgo) que:
//   - #lista-movimientos-cuenta NO recibe la clase al renderizar dinámicamente
//     (cuentas.js:cargarMovimientosDeCuenta no la aplica).
//   - aplicarFiltro() (movimientos.js) hace replaceChildren sin reaplicar la
//     clase, por lo que al filtrar/buscar se pierde el estado visual.
import { leer, nuevoReporter, extraerFuncion } from "./helpers.mjs"

export default function ejecutar(t = nuevoReporter("cp016-acciones-siempre-visibles")) {
    const SRC = leer("js/pages/movimientos.js")

    const src = extraerFuncion(SRC, "aplicarAccionesSiempreVisibles")
    const cuerpo = src.slice(src.indexOf("{") + 1, src.lastIndexOf("}"))

    const aplicarAccionesSiempreVisibles = new Function("document", "sesion", cuerpo)

    // -------------------------------------------------------------------
    // DOM simulado: elemento con classList.
    // -------------------------------------------------------------------
    function mkLista(id) {
        const clases = new Set()
        return {
            id,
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
            get className() { return [...clases].join(" ") },
            has: (c) => clases.has(c)
        }
    }

    function mkDocument(lista) {
        return {
            getElementById: (id) => (id === "lista-movimientos" ? lista : null)
        }
    }

    // -------------------------------------------------------------------
    // Sesión simulada.
    // -------------------------------------------------------------------
    function mkSesion(accionesSiempreVisibles) {
        return {
            getPreferencias: () => ({
                accesibilidad: { accionesSiempreVisibles }
            })
        }
    }

    // ---------------------------------------------------------------
    // 1. true → se añade la clase.
    // ---------------------------------------------------------------
    const lista1 = mkLista("lista-movimientos")
    aplicarAccionesSiempreVisibles(mkDocument(lista1), mkSesion(true))
    t.check("CP016 true añade clase acciones-siempre-visibles",
        lista1.has("acciones-siempre-visibles"))

    // ---------------------------------------------------------------
    // 2. false → se elimina la clase.
    // ---------------------------------------------------------------
    const lista2 = mkLista("lista-movimientos")
    lista2.classList.add("acciones-siempre-visibles")
    aplicarAccionesSiempreVisibles(mkDocument(lista2), mkSesion(false))
    t.check("CP016 false elimina clase acciones-siempre-visibles",
        !lista2.has("acciones-siempre-visibles"))

    // ---------------------------------------------------------------
    // 3. Elemento ausente → no lanza error.
    // ---------------------------------------------------------------
    let lanzo = false
    try {
        aplicarAccionesSiempreVisibles(mkDocument(null), mkSesion(true))
    } catch {
        lanzo = true
    }
    t.check("CP016 sin elemento en DOM no lanza error", !lanzo)

    // ---------------------------------------------------------------
    // 4. Lee de sesión (valor true en sesión).
    // ---------------------------------------------------------------
    const lista3 = mkLista("lista-movimientos")
    aplicarAccionesSiempreVisibles(mkDocument(lista3), mkSesion(true))
    t.check("CP016 lee accionesSiempreVisibles de sesión",
        lista3.has("acciones-siempre-visibles"))

    // ---------------------------------------------------------------
    // 5. #lista-movimientos-cuenta SÍ recibe la clase al renderizar dinámico
    //    (corregido: aplicarAccionesSiempreVisibles ahora atiende a ambas
    //     listas de forma independiente).
    // ---------------------------------------------------------------
    const listaCuenta = mkLista("lista-movimientos-cuenta")
    const docSoloCuenta = {
        getElementById: (id) => (id === "lista-movimientos-cuenta" ? listaCuenta : null)
    }
    let lanzo5 = false
    try {
        aplicarAccionesSiempreVisibles(docSoloCuenta, mkSesion(true))
    } catch {
        lanzo5 = true
    }
    t.check("CP016 aplica clase a lista-movimientos-cuenta cuando está en el DOM",
        !lanzo5 && listaCuenta.has("acciones-siempre-visibles"))

    return t
}
