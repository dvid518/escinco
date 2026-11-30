// M009: Pruebas de flujo de eliminación lógica en la UI.
//
// Verifica estáticamente el código fuente de js/pages/cuentas.js:
//   - ejecutarEliminacionLogica llama al callable
//   - cargarCuentas filtra estado === "eliminada"
//   - estaEliminada helper existe
//   - eliminarCuentaSeleccionada usa el callable con cuentaId + forzado
import { nuevoReporter, leer } from "./helpers.mjs"

const SRC = leer("js/pages/cuentas.js")

export default function ejecutar(t = nuevoReporter("m009-eliminacion-logica")) {
    // ---------------------------------------------------------------
    // 1. ejecutarEliminacionLogica existe y llama al callable.
    // ---------------------------------------------------------------
    t.check("M009 UI: ejecutarEliminacionLogica existe",
        /async function ejecutarEliminacionLogica/.test(SRC))

    // ---------------------------------------------------------------
    // 2. ejecutarEliminacionLogica llama a eliminarCuentaLogica callable.
    // ---------------------------------------------------------------
    t.check("M009 UI: llama al callable eliminarCuentaLogica",
        /eliminarCuentaLogica\(\{ cuentaId: cuenta\.id, forzado \}\)/.test(SRC))

    // ---------------------------------------------------------------
    // 3. ejecutarEliminacionLogica llama a cargarCuentas después.
    // ---------------------------------------------------------------
    t.check("M009 UI: recarga cuentas después de eliminar",
        /await cargarCuentas\(\)/.test(SRC))

    // ---------------------------------------------------------------
    // 4. estaEliminada helper existe.
    // ---------------------------------------------------------------
    t.check("M009 UI: estaEliminada helper existe",
        /function estaEliminada\(cuenta\)/.test(SRC))

    // ---------------------------------------------------------------
    // 5. estaEliminada verifica estado === "eliminada".
    // ---------------------------------------------------------------
    t.check("M009 UI: estaEliminada retorna cuenta?.estado === 'eliminada'",
        /return cuenta\?\.estado === "eliminada"/.test(SRC))

    // ---------------------------------------------------------------
    // 6. cargarCuentas filtra estado === "eliminada".
    // ---------------------------------------------------------------
    t.check("M009 UI: cargarCuentas filtra eliminadas",
        /!estaEliminada\(c\)/.test(SRC))

    // ---------------------------------------------------------------
    // 7. eliminarCuentaSeleccionada usa ejecutarEliminacionLogica.
    // ---------------------------------------------------------------
    t.check("M009 UI: flujo normal usa ejecutarEliminacionLogica(cuenta, false)",
        /ejecutarEliminacionLogica\(cuenta, false\)/.test(SRC))
    t.check("M009 UI: flujo forzado usa ejecutarEliminacionLogica(cuenta, true)",
        /ejecutarEliminacionLogica\(cuenta, true\)/.test(SRC))

    // ---------------------------------------------------------------
    // 8. PERIODO_GRACIA_DIAS = 5.
    // ---------------------------------------------------------------
    t.check("M009 UI: PERIODO_GRACIA_DIAS = 5",
        /const PERIODO_GRACIA_DIAS = 5/.test(SRC))

    // ---------------------------------------------------------------
    // 9. No quedan funciones ejecutarEliminacion / ejecutarEliminacionForzada
    //    (reemplazadas por ejecutarEliminacionLogica).
    // ---------------------------------------------------------------
    t.check("M009 UI: no usa ejecutarEliminacion antigua",
        !/async function ejecutarEliminacion\(/.test(SRC))
    t.check("M009 UI: no usa ejecutarEliminacionForzada antigua",
        !/async function ejecutarEliminacionForzada\(/.test(SRC))

    return t
}
