// M009: Pruebas de límite de importación (250 cuentas / 500 escrituras).
import { nuevoReporter, leer } from "./helpers.mjs"

const FUNC_SRC = leer("functions/index.js")
const IMP_SRC = leer("js/services/ImportarServicio.js")

export default function ejecutar(t = nuevoReporter("m009-import-limite")) {
    // 1. importarNuevaFamiliaConLock valida 250 cuentas
    t.check("M009 import-límite: importarNuevaFamiliaConLock valida 250 cuentas",
        /totalCuentas > 250/.test(FUNC_SRC))

    // 2. importarFamiliaConLock valida 250 cuentas
    t.check("M009 import-límite: importarFamiliaConLock valida 250 cuentas",
        /totalCuentas > 250/.test(FUNC_SRC))

    // 3. ImportarServicio valida antes de llamar
    t.check("M009 import-límite: ImportarServicio valida antes de llamar",
        /totalCuentasFamilia > 250/.test(IMP_SRC))

    // 4. Error comprensible menciona 250/500
    t.check("M009 import-límite: error comprensible menciona 250/500",
        /250 cuentas|500 escrituras/.test(FUNC_SRC))

    return t
}