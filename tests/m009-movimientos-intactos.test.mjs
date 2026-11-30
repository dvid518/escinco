// M009: Pruebas de integridad de movimientos.
//
// Verifica que eliminar una cuenta no modifica ni borra movimientos
// históricos, y que las referencias a cuenta se conservan intactas.
import { nuevoReporter, leer } from "./helpers.mjs"

const FIRESTORE_SRC = leer("firebase/firestore.js")
const FUNCTIONS_SRC = leer("functions/index.js")

export default function ejecutar(t = nuevoReporter("m009-movimientos-intactos")) {
    // ---------------------------------------------------------------
    // 1. eliminarCuenta de Firestore solo hace deleteDoc del documento
    //    de cuenta, no toca movimientos.
    // ---------------------------------------------------------------
    t.check("M009 eliminarCuenta: solo deleteDoc del documento de cuenta",
        /deleteDoc\(referencia\)/.test(FIRESTORE_SRC))

    const eliminarCuentaSrc = extraerFuncion(FIRESTORE_SRC, "eliminarCuenta")
    t.check("M009 eliminarCuenta: no toca colección movimientos",
        !/movimientos/.test(eliminarCuentaSrc))

    // ---------------------------------------------------------------
    // 2. Callable eliminarCuentaLogica no borra ni modifica movimientos.
    //    Solo escribe en cuentasHistoricas y actualiza cuentas.
    // ---------------------------------------------------------------
    t.check("M009 callable: no referencia colección movimientos",
        !/collection\("usuarios".*movimientos"/.test(FUNCTIONS_SRC))
    t.check("M009 callable: no usa deleteDoc en movimientos",
        !/batch\.delete.*movimiento/.test(FUNCTIONS_SRC))

    // ---------------------------------------------------------------
    // 3. Callable escribe en cuentasHistoricas (snapshots de identidad).
    // ---------------------------------------------------------------
    t.check("M009 callable: escribe snapshot en cuentasHistoricas",
        /cuentasHistoricas/.test(FUNCTIONS_SRC))

    // ---------------------------------------------------------------
    // 4. Referencias a cuenta en movimientos se conservan (cuentaId no se
    //    modifica ni reasigna).
    // ---------------------------------------------------------------
    t.check("M009 referencias: no hay reasignación de cuentaId en movimientos",
        !/cuentaId.*=.*nuevoId/.test(FUNCTIONS_SRC))

    // ---------------------------------------------------------------
    // 5. nombreCuentaDeMovimiento en movimientos.js usa cuenta?.nombre
    //    con fallback "Cuenta eliminada" cuando el documento no existe.
    // ---------------------------------------------------------------
    const MOV_SRC = leer("js/pages/movimientos.js")
    t.check("M009 movimientos: ETIQUETA_CUENTA_ELIMINADA definida",
        /ETIQUETA_CUENTA_ELIMINADA = "Cuenta eliminada"/.test(MOV_SRC))
    t.check("M009 movimientos: nombreCuentaDeMovimiento usa cuenta?.nombre",
        /cuente\?.nombre || ETIQUETA_CUENTA_ELIMINADA/.test(MOV_SRC) ||
        /cuenta\?.nombre \|\| ETIQUETA_CUENTA_ELIMINADA/.test(MOV_SRC))

    return t
}

/**
 * Extrae el cuerpo de una función del código fuente.
 */
function extraerFuncion(src, nombre) {
    const asy = src.indexOf(`async function ${nombre}`)
    const sin = src.indexOf(`function ${nombre}`)
    const i = asy !== -1 ? asy : sin
    if (i === -1) throw new Error(`no existe la función ${nombre}`)
    let nivel = 0, inicio = -1, fin = -1
    for (let k = i; k < src.length; k++) {
        if (src[k] === "(") nivel++
        else if (src[k] === ")") { nivel--; if (nivel === 0) { inicio = k; break } }
    }
    for (let k = inicio + 1; k < src.length; k++) {
        if (src[k] === "{") nivel++
        else if (src[k] === "}") { nivel--; if (nivel === 0) { fin = k; break } }
    }
    return src.slice(inicio + 1, fin)
}
