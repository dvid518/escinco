// CP003 — Editar movimiento falla con "No document to update".
//
// actualizarMovimiento hacía updateDoc directamente sobre el documento del
// movimiento. Si ese documento ya no existe (p. ej. se borró entre la carga y
// la edición, o la caché no se invalidó tras una eliminación), Firestore lanza
// "No document to update" sin contexto.
//
// Corrección: antes de updateDoc se verifica con getDoc que el documento existe;
// si no, se lanza un error claro y nunca se crea un movimiento nuevo (no se usa
// setDoc({merge:true})).
import { nuevoReporter, leer } from "./helpers.mjs"

const src = leer("js/services/MovimientoServicio.js")

export default async function ejecutar(t = nuevoReporter("cp003-editar-movimiento")) {
    // 1. getDoc está disponible para verificar existencia.
    t.check("actualizarMovimiento importa getDoc de firestore",
        /\bgetDoc\b/.test(src))

    // 2. Antes de updateDoc se comprueba que el documento existe.
    t.check("actualizarMovimiento verifica existencia con getDoc antes de updateDoc",
        /getDoc\(refMovimiento\)/.test(src) && /snapMovimiento\.exists\(\)/.test(src))

    // 3. Si no existe, se lanza un error controlado (no se deja que Firestore
    //    lance el criptico "No document to update").
    t.check("actualizarMovimiento lanza error cuando el documento no existe",
        /!snapMovimiento\.exists\(\)/.test(src) && /throw new Error/.test(src))

    // 4. No se convierte updateDoc en setDoc({merge:true}): no debe crear
    //    movimientos que deberían seguir considerados inexistentes.
    t.check("actualizarMovimiento no usa setDoc({merge:true})",
        !/setDoc\s*\(\s*refMovimiento\s*,\s*\{\s*[^{}]*merge\s*:\s*true/.test(src))

    return t
}
