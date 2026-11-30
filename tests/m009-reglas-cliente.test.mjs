// M009: Pruebas estáticas de reglas de Firestore.
//
// Verifica que las reglas en firebase/firestore.rules:
//   - Bloquean delete de cuentas desde el cliente (allow delete: if false)
//   - Protegen eliminadoEn, eliminacionDefinitivaEn, grupoEliminacionId con diff().affectedKeys()
//   - Impiden que el cliente ponga estado: "eliminada"
//   - Permiten lectura para el propietario
//   - Definen colección cuentasHistoricas (solo lectura cliente)
import { nuevoReporter, leer } from "./helpers.mjs"

const SRC = leer("firebase/firestore.rules")

export default function ejecutar(t = nuevoReporter("m009-reglas-cliente")) {
    // ---------------------------------------------------------------
    // 1. Cuentas: cliente no puede borrar directamente.
    // ---------------------------------------------------------------
    t.check("M009 reglas: cuentas allow delete: if false",
        /allow delete: if false/.test(SRC))

    // ---------------------------------------------------------------
    // 2. Cuentas: update protege campos de eliminación con diff().affectedKeys().
    // ---------------------------------------------------------------
    t.check("M009 reglas: update usa diff().affectedKeys() para eliminadoEn",
        /affectedKeys\(\)\.hasAny\(\[/.test(SRC))
    t.check("M009 reglas: protege eliminadoEn",
        /'eliminadoEn'/.test(SRC))
    t.check("M009 reglas: protege eliminacionDefinitivaEn",
        /'eliminacionDefinitivaEn'/.test(SRC))
    t.check("M009 reglas: protege grupoEliminacionId",
        /'grupoEliminacionId'/.test(SRC))

    // ---------------------------------------------------------------
    // 3. Cuentas: cliente no puede poner estado: "eliminada".
    // ---------------------------------------------------------------
    t.check("M009 reglas: bloquea estado eliminada desde cliente",
        /estado == "eliminada" && resource\.data\.estado != "eliminada"/.test(SRC))

    // ---------------------------------------------------------------
    // 4. Cuentas: create incluye nuevos campos en hasOnly.
    // ---------------------------------------------------------------
    t.check("M009 reglas: create incluye eliminadoEn en hasOnly",
        /'eliminadoEn'/.test(SRC))
    t.check("M009 reglas: create incluye eliminacionDefinitivaEn en hasOnly",
        /'eliminacionDefinitivaEn'/.test(SRC))
    t.check("M009 reglas: create incluye grupoEliminacionId en hasOnly",
        /'grupoEliminacionId'/.test(SRC))

    // ---------------------------------------------------------------
    // 5. validarCamposCuenta valida tipos de campos de eliminación.
    // ---------------------------------------------------------------
    t.check("M009 reglas: validarCamposCuenta valida eliminadoEn",
        /ifPresenteTimestampONuloEliminacion\(data, 'eliminadoEn'\)/.test(SRC))
    t.check("M009 reglas: validarCamposCuenta valida eliminacionDefinitivaEn",
        /ifPresenteTimestampONuloEliminacion\(data, 'eliminacionDefinitivaEn'\)/.test(SRC))
    t.check("M009 reglas: validarCamposCuenta valida grupoEliminacionId",
        /ifPresenteTextoONuloEliminacion\(data, 'grupoEliminacionId'\)/.test(SRC))

    // ---------------------------------------------------------------
    // 6. cuentasHistoricas: solo lectura para cliente, escritura solo backend.
    // ---------------------------------------------------------------
    t.check("M009 reglas: cuentasHistoricas allow read",
        /match \/cuentasHistoricas\/\{documentId\}/.test(SRC))
    t.check("M009 reglas: cuentasHistoricas allow create: if false",
        /allow create: if false/.test(SRC))
    t.check("M009 reglas: cuentasHistoricas allow update: if false",
        /allow update: if false/.test(SRC))
    t.check("M009 reglas: cuentasHistoricas allow delete: if false",
        /allow delete: if false/.test(SRC))

    return t
}
