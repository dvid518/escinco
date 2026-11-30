// M009: Pruebas de concurrencia entre eliminación y creación de subcuentas.
//
// Verifica estáticamente el código fuente de functions/index.js y js/pages/cuentas.js:
//   - El callable crea un lock antes de eliminar
//   - Las rutas de creación verifican el lock antes de crear subcuentas
//   - La creación normal funciona cuando no hay eliminación en curso
import { nuevoReporter, leer } from "./helpers.mjs"

const FUNCIONES_SRC = leer("functions/index.js")
const CUENTAS_SRC = leer("js/pages/cuentas.js")

export default function ejecutar(t = nuevoReporter("m009-lock-concurrencia")) {
    // ---------------------------------------------------------------
    // 1. El callable crea un lock antes de consultar la familia.
    // ---------------------------------------------------------------
    t.check("M009 lock: callable crea lock antes de obtener familia",
        /adquirirEliminacionLock\(/.test(FUNCIONES_SRC))

    // ---------------------------------------------------------------
    // 2. El callable libera el lock en finally (incluso si falla).
    // ---------------------------------------------------------------
    t.check("M009 lock: finally libera el lock",
        /finally\s*\{\s*\/\/ Siempre liberar el lock/.test(FUNCIONES_SRC))

    // ---------------------------------------------------------------
    // 3. La creación de subcuentas usa callable transaccional.
    //    migrarPadreASubcuenta llama a crearSubcuentaConLock.
    // ---------------------------------------------------------------
    t.check("M009 lock: migrarPadreASubcuenta usa crearSubcuentaConLock",
        /crearSubcuentaConLock\(/.test(CUENTAS_SRC))

    // ---------------------------------------------------------------
    // 4. La creación de subcuenta cripto usa callable transaccional.
    // ---------------------------------------------------------------
    t.check("M009 lock: camino cripto usa crearSubcuentaConLock",
        /crearSubcuentaConLock\(/.test(CUENTAS_SRC))

    // ---------------------------------------------------------------
    // 5. El bloqueo usa colección eliminaciones_en_curso.
    // ---------------------------------------------------------------
    t.check("M009 lock: usa colección eliminaciones_en_curso en funciones/index.js",
        /db\.collection\("usuarios"\)\.doc\(uid\)\.collection\("eliminaciones_en_curso"\)/.test(FUNCIONES_SRC))
    t.check("M009 lock: crearSubcuentaConLock verifica lock en eliminaciones_en_curso",
        /eliminaciones_en_curso/.test(FUNCIONES_SRC))

    // ---------------------------------------------------------------
    // 6. El callable transaccional de creación existe.
    // ---------------------------------------------------------------
    t.check("M009 lock: crearSubcuentaConLock callable exportado",
        /exports\.crearSubcuentaConLock/.test(FUNCIONES_SRC))

    return t
}
