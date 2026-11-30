// M009: Pruebas de período de gracia y idempotencia.
//
// Verifica estáticamente el código fuente de functions/index.js (código real)
// para confirmar:
//   - eliminacionDefinitivaEn = eliminadoEn + 5 días
//   - Idempotencia: cuentas ya eliminadas no reinician el plazo
//   - grupoEliminacionId se genera por operación
import { nuevoReporter, leer } from "./helpers.mjs"

const SRC = leer("functions/index.js")

export default function ejecutar(t = nuevoReporter("m009-periodo-gracia")) {
    // ---------------------------------------------------------------
    // 1. PERIODO_GRACIA_DIAS = 5.
    // ---------------------------------------------------------------
    t.check("M009 periodo de gracia: PERIODO_GRACIA_DIAS es 5",
        /const PERIODO_GRACIA_DIAS = 5/.test(SRC))

    // ---------------------------------------------------------------
    // 2. PERIODO_GRACIA_MS = 5 * 24 * 60 * 60 * 1000.
    // ---------------------------------------------------------------
    t.check("M009 periodo de gracia: PERIODO_GRACIA_MS son 5 días en ms",
        /const PERIODO_GRACIA_MS = PERIODO_GRACIA_DIAS \* 24 \* 60 \* 60 \* 1000/.test(SRC))

    // ---------------------------------------------------------------
    // 3. eliminacionDefinitivaEn = ahora + PERIODO_GRACIA_MS.
    // ---------------------------------------------------------------
    t.check("M009 eliminacionDefinitivaEn: usa ahora + PERIODO_GRACIA_MS",
        /admin\.firestore\.Timestamp\.fromMillis\(\s*ahora\.toMillis\(\) \+ PERIODO_GRACIA_MS\s*\)/.test(SRC))

    // ---------------------------------------------------------------
    // 4. Idempotencia: si estado === "eliminada", no tocar (yaEliminadas).
    // ---------------------------------------------------------------
    t.check("M009 idempotencia: verifica datos.estado === 'eliminada'",
        /datos\.estado === "eliminada"/.test(SRC))

    // ---------------------------------------------------------------
    // 5. Idempotencia: cuentas ya eliminadas van a yaEliminadas, no a procesadas.
    // ---------------------------------------------------------------
    t.check("M009 idempotencia: ya eliminadas se agregan a yaEliminadas",
        /yaEliminadas\.push/.test(SRC))

    // ---------------------------------------------------------------
    // 6. grupoEliminacionId se genera por operación.
    // ---------------------------------------------------------------
    t.check("M009 grupo: grupoEliminacionId se genera con Date.now()",
        /grupo_.*Date\.now\(\)/.test(SRC))

    // ---------------------------------------------------------------
    // 7. El callable usa request.auth.uid.
    // ---------------------------------------------------------------
    t.check("M009 auth: usa request.auth.uid",
        /request\.auth\.uid/.test(SRC))

    // ---------------------------------------------------------------
    // 8. writeBatch se usa para atomicidad (histórico + cuentas).
    // ---------------------------------------------------------------
    t.check("M009 atomicidad: usa db.batch()",
        /db\.batch\(\)/.test(SRC))

    // ---------------------------------------------------------------
    // 9. Validación de límite de batch (250 cuentas = 500 escrituras).
    // ---------------------------------------------------------------
    t.check("M009 batch: valida escriturasBatch > LIMITE_BATCH_ESCRITURAS",
        /escriturasBatch > LIMITE_BATCH_ESCRITURAS/.test(SRC))

    // ---------------------------------------------------------------
    // 10. Scheduler: onSchedule every 6 hours.
    // ---------------------------------------------------------------
    t.check("M009 scheduler: schedule every 6 hours",
        /schedule: "every 6 hours"/.test(SRC))

    // ---------------------------------------------------------------
    // 11. Scheduler: agrupa por grupoEliminacionId, no por padreId.
    // ---------------------------------------------------------------
    t.check("M009 scheduler: agrupa por grupoEliminacionId",
        /grupos\.set\(grupoId/.test(SRC))

    // ---------------------------------------------------------------
    // 12. Scheduler: no elimina grupo si algún miembro no venció.
    // ---------------------------------------------------------------
    t.check("M009 scheduler: algunNoVencido detiene eliminación del grupo",
        /algunNoVencido/.test(SRC))

    return t
}
