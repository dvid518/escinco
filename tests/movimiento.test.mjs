// Mutaciones de dinero atómicas (hallazgo #1).
//
// js/services/MovimientoServicio.js inicializa Firebase al cargarse, así que no
// se puede importar en Node. Se verifica estáticamente el código fuente:
//  - Los cambios de saldo/deuda usan callable transaccional `aplicarCambioSaldoConLock`
//  - registrarMovimiento: writeBatch para crear el doc + callable para saldos
//  - actualizarMovimiento: callable para saldos + updateDoc para el doc
//  - eliminarMovimiento: callable para saldos + deleteDoc para el doc
import { nuevoReporter, leer } from "./helpers.mjs"

const src = leer("js/services/MovimientoServicio.js")

export default async function ejecutar(t = nuevoReporter("movimiento")) {
    // 1. No se usa runTransaction (no existe en el SDK de Firebase instalado).
    t.check("no usa runTransaction", !/runTransaction/.test(src))

    // 2. registrarMovimiento usa writeBatch para crear el documento del movimiento.
    t.check("registrarMovimiento usa writeBatch para crear el doc",
        /registrarMovimiento[\s\S]{0,2000}writeBatch\(db\)/.test(src))
    t.check("registrarMovimiento usa batch.set para el movimiento",
        /registrarMovimiento[\s\S]{0,2000}batch\.set\(refMovimiento/.test(src))

    // 3. Las tres operaciones usan callable transaccional para cambios de saldo.
    t.check("registrarMovimiento usa aplicarCambioSaldoConLock para saldos",
        /registrarMovimiento[\s\S]{0,2000}aplicarCambioSaldoConLock\(/.test(src))
    t.check("actualizarMovimiento usa aplicarCambioSaldoConLock para saldos",
        /actualizarMovimiento[\s\S]{0,5000}aplicarCambioSaldoConLock\(/.test(src))
    t.check("eliminarMovimiento usa aplicarCambioSaldoConLock para saldos",
        /eliminarMovimiento[\s\S]{0,2000}aplicarCambioSaldoConLock\(/.test(src))

    // 4. actualizarMovimiento usa updateDoc para el documento del movimiento.
    t.check("actualizarMovimiento usa updateDoc para el movimiento",
        /actualizarMovimiento[\s\S]{0,5000}updateDoc\(/.test(src))
    t.check("actualizarMovimiento verifica existencia con getDoc",
        /actualizarMovimiento[\s\S]{0,5000}getDoc\(/.test(src))

    // 5. eliminarMovimiento usa deleteDoc para el documento del movimiento.
    t.check("eliminarMovimiento usa deleteDoc para el movimiento",
        /eliminarMovimiento[\s\S]{0,2000}deleteDoc\(/.test(src))

    // 6. NO usan writeBatch para actualizar/eliminar el documento del movimiento.
    t.check("actualizarMovimiento NO usa batch.update para el movimiento",
        !/actualizarMovimiento[\s\S]{0,5000}batch\.update\(/.test(src))
    t.check("eliminarMovimiento NO usa batch.delete para el movimiento",
        !/eliminarMovimiento[\s\S]{0,2000}batch\.delete\(/.test(src))

    return t
}
