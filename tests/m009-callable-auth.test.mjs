// M009: Pruebas de identidad del callable.
//
// Verifica estáticamente el código fuente de functions/index.js:
//   - request.auth.uid es la única fuente de autoridad
//   - No se confía en UID proporcionado por el cliente
import { nuevoReporter, leer } from "./helpers.mjs"

const SRC = leer("functions/index.js")

export default function ejecutar(t = nuevoReporter("m009-callable-auth")) {
    // ---------------------------------------------------------------
    // 1. El callable usa request.auth.uid.
    // ---------------------------------------------------------------
    t.check("M009 auth: request.auth.uid es la fuente de autoridad",
        /const uid = request\.auth\.uid/.test(SRC))

    // ---------------------------------------------------------------
    // 2. Rechaza si no hay autenticación.
    // ---------------------------------------------------------------
    t.check("M009 auth: rechaza si no hay request.auth.uid",
        /if \(!uid\)/.test(SRC))

    // ---------------------------------------------------------------
    // 3. El UID del cliente (request.data) no se usa como autoridad.
    //    La validación de propiedad usa el uid del token.
    // ---------------------------------------------------------------
    t.check("M009 auth: valida que cuenta.uid === uid",
        /cuenta\.uid && cuenta\.uid !== uid/.test(SRC))

    // ---------------------------------------------------------------
    // 4. El callable no acepta lista de IDs de integrantes del cliente.
    //    Solo recibe cuentaId y forzado.
    // ---------------------------------------------------------------
    t.check("M009 auth: recibe solo cuentaId y forzado",
        /const \{ cuentaId, forzado = false \} = request\.data/.test(SRC))

    // ---------------------------------------------------------------
    // 5. Backend obtiene integrantes consultando Firestore, no de
    //    datos del cliente.
    // ---------------------------------------------------------------
    t.check("M009 auth: backend obtiene familiares desde Firestore",
        /obtenerFamiliaEliminacion\(uid, cuentaId\)/.test(SRC))

    return t
}
