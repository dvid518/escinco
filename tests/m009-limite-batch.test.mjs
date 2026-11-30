// M009: Pruebas de límites de Firestore batch.
//
// Verifica estáticamente el código fuente de functions/index.js:
//   - Límite de 500 escrituras por writeBatch
//   - Máximo 250 cuentas por operación (2 escrituras por cuenta)
//   - Rechazo si se excede el límite
import { nuevoReporter, leer } from "./helpers.mjs"

const SRC = leer("functions/index.js")

export default function ejecutar(t = nuevoReporter("m009-limite-batch")) {
    // ---------------------------------------------------------------
    // 1. Límite de escrituras por batch.
    // ---------------------------------------------------------------
    t.check("M009 batch: LIMITE_BATCH_ESCRITURAS = 500",
        /const LIMITE_BATCH_ESCRITURAS = 500/.test(SRC))

    // ---------------------------------------------------------------
    // 2. Cada cuenta usa 2 escrituras (historico + cuenta).
    // ---------------------------------------------------------------
    t.check("M009 batch: 2 escrituras por cuenta (historico + cuenta)",
        /batch\.set\(historicoRef,/.test(SRC) && /batch\.update\(ref,/.test(SRC))

    // ---------------------------------------------------------------
    // 3. El callable valida el límite antes del commit.
    // ---------------------------------------------------------------
    t.check("M009 batch: callable rechaza si excede 500 escrituras",
        /escriturasBatch > LIMITE_BATCH_ESCRITURAS/.test(SRC))

    // ---------------------------------------------------------------
    // 4. Rechazo si se excede el límite.
    // ---------------------------------------------------------------
    t.check("M009 batch: rechaza si escriturasBatch > LIMITE_BATCH_ESCRITURAS",
        /if \(escriturasBatch > LIMITE_BATCH_ESCRITURAS\)/.test(SRC))

    // ---------------------------------------------------------------
    // 5. Cada cuenta en el batch hace 2 escrituras (set + update).
    // ---------------------------------------------------------------
    t.check("M009 batch: batch.set para histórico",
        /batch\.set\(historicoRef/.test(SRC))
    t.check("M009 batch: batch.update para cuenta",
        /batch\.update\(ref,/.test(SRC))

    // ---------------------------------------------------------------
    // 6. El scheduler también respeta el límite (un batch por grupo).
    // ---------------------------------------------------------------
    t.check("M009 scheduler: usa batch para eliminación física",
        /const batch = db\.batch\(\)/.test(SRC))

    return t
}
