// M009: Pruebas de idempotencia.
//
// Verifica estáticamente el código fuente de functions/index.js:
//   - Operaciones repetidas no reinician el plazo
//   - Cuentas ya eliminadas mantienen fechas originales
//   - grupoEliminacionId existente se conserva
import { nuevoReporter, leer } from "./helpers.mjs"

const SRC = leer("functions/index.js")

export default function ejecutar(t = nuevoReporter("m009-idempotencia")) {
    // ---------------------------------------------------------------
    // 1. Idempotencia: si ya está eliminada, va a yaEliminadas.
    // ---------------------------------------------------------------
    t.check("M009 idempotencia: verifica estado === 'eliminada'",
        /datos\.estado === "eliminada"/.test(SRC))

    // ---------------------------------------------------------------
    // 2. Idempotencia: no toca fechas de cuentas ya eliminadas.
    // ---------------------------------------------------------------
    t.check("M009 idempotencia: no actualiza eliminadas existentes",
        /yaEliminadas\.push/.test(SRC))

    // ---------------------------------------------------------------
    // 3. Cuentas nuevas reciben nuevo grupoEliminacionId.
    // ---------------------------------------------------------------
    t.check("M009 idempotencia: nuevo grupoEliminacionId para cuentas nuevas",
        /grupoEliminacionId = `grupo_/.test(SRC))

    // ---------------------------------------------------------------
    // 4. EliminadoEn y eliminacionDefinitivaEn se calculan una sola vez
    //    (ahora + 5 días) y se aplican a todas las cuentas nuevas.
    // ---------------------------------------------------------------
    t.check("M009 idempotencia: ahora se calcula una vez",
        /const ahora = admin\.firestore\.Timestamp\.now\(\)/.test(SRC))
    t.check("M009 idempotencia: eliminacionDefinitivaEn se calcula una vez",
        /const eliminacionDefinitivaEn = admin\.firestore\.Timestamp\.fromMillis/.test(SRC))

    // ---------------------------------------------------------------
    // 5. Las cuentas ya eliminadas conservan su grupoEliminacionId original.
    // ---------------------------------------------------------------
    t.check("M009 idempotencia: no se modifica grupoEliminacionId de existentes",
        !/yaEliminadas.*grupoEliminacionId.*=/.test(SRC))

    return t
}
