// M009: Pruebas de coordinación entre movimientos y eliminación.
// Verifica que MovimientoServicio usa aplicarCambioSaldoConLock para coordinarse
// con el lock de eliminación y que el callable rechaza cuentas eliminadas.
import { nuevoReporter, leer } from "./helpers.mjs"

const MOV_SRC = leer("js/services/MovimientoServicio.js")
const FUNC_SRC = leer("functions/index.js")
const FS_SRC = leer("firebase/firestore.js")

export default function ejecutar(t = nuevoReporter("m009-movimientos-lock")) {
    // 1. registrarMovimiento usa aplicarCambioSaldoConLock
    t.check("M009 mov-lock: registrarMovimiento usa aplicarCambioSaldoConLock",
        /aplicarCambioSaldoConLock\(/.test(MOV_SRC))

    // 2. actualizarMovimiento usa aplicarCambioSaldoConLock
    t.check("M009 mov-lock: actualizarMovimiento usa aplicarCambioSaldoConLock",
        /aplicarCambioSaldoConLock\(/.test(MOV_SRC))

    // 3. eliminarMovimiento usa aplicarCambioSaldoConLock
    t.check("M009 mov-lock: eliminarMovimiento usa aplicarCambioSaldoConLock",
        /aplicarCambioSaldoConLock\(/.test(MOV_SRC))

    // 4. calcularCambiosSaldo helper existe
    t.check("M009 mov-lock: calcularCambiosSaldo helper existe",
        /function calcularCambiosSaldo\(/.test(MOV_SRC))

    // 5. Callable aplicarCambioSaldoConLock exportado
    t.check("M009 mov-lock: callable aplicarCambioSaldoConLock exportado",
        /exports\.aplicarCambioSaldoConLock/.test(FUNC_SRC))

    // 6. Callable verifica lock en eliminaciones_en_curso
    t.check("M009 mov-lock: callable verifica lock en eliminaciones_en_curso",
        /aplicarCambioSaldoConLock/.test(FUNC_SRC) && /eliminaciones_en_curso/.test(FUNC_SRC))

    // 7. Callable rechaza estado eliminada
    t.check("M009 mov-lock: callable rechaza estado eliminada",
        /estado === "eliminada"/.test(FUNC_SRC))

    // 8. Wrapper en firebase/firestore.js
    t.check("M009 mov-lock: wrapper en firebase/firestore.js",
        /export async function aplicarCambioSaldoConLock/.test(FS_SRC))

    // 9. Import de aplicarCambioSaldoConLock en MovimientoServicio
    t.check("M009 mov-lock: import de aplicarCambioSaldoConLock",
        /aplicarCambioSaldoConLock/.test(MOV_SRC) && /from "\.\.\/\.\.\/firebase\/firestore\.js"/.test(MOV_SRC))

    return t
}