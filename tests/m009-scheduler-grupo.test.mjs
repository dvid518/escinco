// M009: Pruebas de agrupación del scheduler y atomicidad.
//
// Verifica estáticamente el código fuente de functions/index.js:
//   - Scheduler agrupa por grupoEliminacionId (no por padreId)
//   - Scheduler verifica que TODOS los miembros del grupo hayan vencido
//   - Histórico y actualización de cuentas en el mismo writeBatch (atomicidad)
//   - Límite de 250 cuentas por operación (500 escrituras)
import { nuevoReporter, leer } from "./helpers.mjs"

const SRC = leer("functions/index.js")

export default function ejecutar(t = nuevoReporter("m009-scheduler-grupo")) {
    // ---------------------------------------------------------------
    // 1. Scheduler agrupa por grupoEliminacionId.
    // ---------------------------------------------------------------
    t.check("M009 scheduler: Map para agrupar por grupoEliminacionId",
        /const grupos = new Map\(\)/.test(SRC))

    // ---------------------------------------------------------------
    // 2. Scheduler recupera TODOS los documentos del grupo, no solo vencidos.
    // ---------------------------------------------------------------
    t.check("M009 scheduler: consulta todas las cuentas del grupo",
        /where\("grupoEliminacionId", "==", grupoId\)/.test(SRC))

    // ---------------------------------------------------------------
    // 3. Scheduler verifica que todos hayan vencido antes de eliminar.
    // ---------------------------------------------------------------
    t.check("M009 scheduler: verifica eliminacionDefinitivaEn > ahora",
        /datos\.eliminacionDefinitivaEn > ahora/.test(SRC))

    // ---------------------------------------------------------------
    // 4. Scheduler no elimina grupo parcialmente (algunNoVencido).
    // ---------------------------------------------------------------
    t.check("M009 scheduler: algumNoVencido detiene eliminación",
        /if \(algunNoVencido\) continue/.test(SRC))

    // ---------------------------------------------------------------
    // 5. Atomicidad: histórico y cuentas en el mismo writeBatch.
    // ---------------------------------------------------------------
    t.check("M009 atomicidad: batch.set para cuentasHistoricas",
        /batch\.set\(historicoRef/.test(SRC))
    t.check("M009 atomicidad: batch.update para cuentas",
        /batch\.update\(ref,/.test(SRC))
    t.check("M009 atomicidad: un solo batch.commit()",
        /await batch\.commit\(\)/.test(SRC))

    // ---------------------------------------------------------------
    // 6. Límite: 250 cuentas máximo (500 escrituras = 2 por cuenta).
    // ---------------------------------------------------------------
    t.check("M009 batch: LIMITE_BATCH_ESCRITURAS = 500",
        /const LIMITE_BATCH_ESCRITURAS = 500/.test(SRC))
    t.check("M009 batch: scheduler rechaza grupos que exceden el límite",
        /escrituras > LIMITE_BATCH_ESCRITURAS/.test(SRC))

    // ---------------------------------------------------------------
    // 7. El histórico persiste después del purge: el scheduler NO borra
    //    documentos de cuentasHistoricas.
    // ---------------------------------------------------------------
    t.check("M009 scheduler: NO borra documentos de cuentasHistoricas",
        !/batch\.delete\(historicoRef\)/.test(SRC) &&
        !/batch\.delete\(.*historico/.test(SRC))

    // ---------------------------------------------------------------
    // 8. Grupos independientes se procesan de forma independiente:
    //    cada grupo se evalúa por separado en el bucle for...of.
    // ---------------------------------------------------------------
    t.check("M009 scheduler: itera sobre grupos con for...of",
        /for\s*\(const\s*\[.*?\]\s+of\s+grupos\s*\)/.test(SRC))

    return t
}
