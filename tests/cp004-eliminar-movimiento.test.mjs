// CP004 — Eliminar movimiento muestra éxito, pero no elimina realmente.
//
// eliminarMovimiento borraba el documento de Firestore pero no invalidaba la
// caché de `movimientos`. cargarMovimientos() lee la caché (leerCache) y
// retorna temprano si hay datos, así que el movimiento borrado seguía visible
// en la interfaz (el aviso de éxito y el Deshacer se mostraban, pero el dato
// persistía en la caché caliente).
//
// Corrección: tras deleteDoc se invalida cacheCapa(uid, "movimientos") para que
// la siguiente carga re-lea de Firestore. El deshacer (restaurarDocumento en
// firebase/firestore.js) ya invalida la caché, así que un movimiento restaurado
// vuelve a leerse de Firestore.
import { nuevoReporter, leer } from "./helpers.mjs"

const srcServicio = leer("js/services/MovimientoServicio.js")
const srcFirestore = leer("firebase/firestore.js")

export default async function ejecutar(t = nuevoReporter("cp004-eliminar-movimiento")) {
    // 1. eliminarMovimiento borra el documento con deleteDoc.
    t.check("eliminarMovimiento borra el documento con deleteDoc",
        /eliminarMovimiento[\s\S]{0,1500}deleteDoc\(doc\(db, "usuarios", uid, "movimientos", m\.id\)\)/.test(srcServicio))

    // 2. Tras el borrado invalida la caché de movimientos.
    t.check("eliminarMovimiento invalida cacheCapa(uid, 'movimientos') tras deleteDoc",
        /deleteDoc\(doc\(db, "usuarios", uid, "movimientos", m\.id\)\)[\s\S]{0,300}cacheCapa\.invalidar\(uid, "movimientos"\)/.test(srcServicio))

    // 3. El deshacer (restaurarDocumento) invalida la caché de movimientos, así
    //    que un movimiento restaurado vuelve a leerse de Firestore.
    t.check("restaurarDocumento invalida la caché de movimientos (deshacer)",
        /restaurarDocumento[\s\S]{0,800}cacheCapa\.invalidar\(uid, coleccion\)/.test(srcFirestore))

    return t
}
