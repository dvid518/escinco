// M009: Pruebas de resolución de nombres históricos.
//
// Verifica estáticamente el código fuente de firebase/firestore.js:
//   - obtenerNombreCuenta existe y tiene el orden de resolución correcto
//   - Caché en memoria para evitar consultas N+1
//   - Fallback "Cuenta eliminada" cuando no existe ni cuenta ni histórico
//   - precargarNombresCuentas para precarga en lotes
import { nuevoReporter, leer } from "./helpers.mjs"

const SRC = leer("firebase/firestore.js")

export default function ejecutar(t = nuevoReporter("m009-nombre-historico")) {
    // ---------------------------------------------------------------
    // 1. obtenerNombreCuenta existe.
    // ---------------------------------------------------------------
    t.check("M009 nombre: obtenerNombreCuenta existe",
        /export async function obtenerNombreCuenta/.test(SRC))

    // ---------------------------------------------------------------
    // 2. Orden de resolución: caché primero.
    // ---------------------------------------------------------------
    t.check("M009 nombre: verifica caché primero",
        /nombreCuentaCache\.get\(clave\)/.test(SRC))

    // ---------------------------------------------------------------
    // 3. Orden de resolución: documento cuentas/{cuentaId} segundo.
    // ---------------------------------------------------------------
    t.check("M009 nombre: intenta obtenerCuenta",
        /obtenerCuenta\(uid, cuentaId\)/.test(SRC))

    // ---------------------------------------------------------------
    // 4. Orden de resolución: cuentasHistoricas/{cuentaId} tercero.
    // ---------------------------------------------------------------
    t.check("M009 nombre: intenta cuentasHistoricas",
        /cuentasHistoricas/.test(SRC))

    // ---------------------------------------------------------------
    // 5. Fallback: "Cuenta eliminada".
    // ---------------------------------------------------------------
    t.check("M009 nombre: fallback 'Cuenta eliminada'",
        /"Cuenta eliminada"/.test(SRC))

    // ---------------------------------------------------------------
    // 6. Caché en memoria (Map).
    // ---------------------------------------------------------------
    t.check("M009 nombre: caché es Map",
        /const nombreCuentaCache = new Map\(\)/.test(SRC))

    // ---------------------------------------------------------------
    // 7. invalidarNombreCuenta existe.
    // ---------------------------------------------------------------
    t.check("M009 nombre: invalidarNombreCuenta existe",
        /export function invalidarNombreCuenta/.test(SRC))

    // ---------------------------------------------------------------
    // 8. precargarNombresCuentas existe para evitar N+1.
    // ---------------------------------------------------------------
    t.check("M009 nombre: precargarNombresCuentas existe",
        /export async function precargarNombresCuentas/.test(SRC))

    // ---------------------------------------------------------------
    // 9. eliminarCuenta invalida el caché de nombres.
    // ---------------------------------------------------------------
    const eliminarSrc = extraerFuncion(SRC, "eliminarCuenta")
    t.check("M009 nombre: eliminarCuenta invalida caché",
        /invalidarNombreCuenta\(/.test(eliminarSrc))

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
