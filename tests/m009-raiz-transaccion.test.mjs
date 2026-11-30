// M009: Pruebas de resolución de raíz familiar dentro de transacción.
// Verifica que obtenerRaizFamilia NO se llama fuera de la transacción en eliminarCuentaLogica
// y que adquirirEliminacionLock determina la raíz DENTRO de la transacción.
import { nuevoReporter, leer } from "./helpers.mjs"

const FUNC_SRC = leer("functions/index.js")

// Extrae el callback de exports.eliminarCuentaLogica = onCall(...)
function extraerCallbackEliminarCuentaLogica(src) {
    const idx = src.indexOf("exports.eliminarCuentaLogica = onCall")
    if (idx === -1) throw new Error("no existe exports.eliminarCuentaLogica")
    
    // Buscar "async (request) => {" después de onCall
    const asyncIdx = src.indexOf("async (request)", idx)
    if (asyncIdx === -1) throw new Error("no se encontró async (request)")
    
    // Encontrar el { que abre el cuerpo de la función
    let nivel = 0, inicio = -1, fin = -1
    for (let k = asyncIdx; k < src.length; k++) {
        const ch = src[k]
        if (ch === "{") {
            if (nivel === 0) inicio = k
            nivel++
        } else if (ch === "}") {
            nivel--
            if (nivel === 0 && inicio !== -1) {
                fin = k
                break
            }
        }
    }
    if (inicio === -1 || fin === -1) throw new Error("no se pudo extraer callback")
    return src.slice(inicio + 1, fin)
}

export default function ejecutar(t = nuevoReporter("m009-raiz-transaccion")) {
    const eliminarCallback = extraerCallbackEliminarCuentaLogica(FUNC_SRC)

    // 1. NO llama obtenerRaizFamilia fuera de transacción en eliminarCuentaLogica
    t.check("M009 raíz: NO llama obtenerRaizFamilia fuera de transacción",
        !/obtenerRaizFamilia\(uid, cuentaId\)/.test(eliminarCallback))

    // 2. adquirirEliminacionLock lee cuenta dentro de transacción
    t.check("M009 raíz: adquirirEliminacionLock lee cuenta dentro de transacción",
        /transaccion\.get\(cuentaRef\)/.test(FUNC_SRC))

    // 3. adquirirEliminacionLock calcula padreId dentro de transacción
    t.check("M009 raíz: adquirirEliminacionLock calcula padreId dentro de transacción",
        /padreId \|\| cuentaId/.test(FUNC_SRC))

    // 4. adquirirEliminacionLock retorna cuentaRootId
    t.check("M009 raíz: adquirirEliminacionLock retorna cuentaRootId",
        /cuentaRootId/.test(FUNC_SRC))

    // 5. eliminarCuentaLogica usa destructuring del retorno
    t.check("M009 raíz: eliminarCuentaLogica usa destructuring { cuentaRootId }",
        /const\s+\{\s*cuentaRootId\s*\}\s*=\s*await adquirirEliminacionLock/.test(eliminarCallback))

    return t
}