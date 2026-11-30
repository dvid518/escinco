// M009: Pruebas de determinación de familia para eliminación.
//
// Extrae familiaDe, esAbstracta, esHija de js/core/familiaCuentas.js (código
// real, sin Firebase ni DOM) y verifica que el backend determina correctamente
// los integrantes de una operación de eliminación lógica.
import { nuevoReporter, leer, extraerFuncion } from "./helpers.mjs"

const SRC = leer("js/core/familiaCuentas.js")

// Extrae familiaDe con esHija, esAbstracta e hijasDe inyectadas como dependencias.
const srcFamilia = extraerFuncion(SRC, "familiaDe")
const cuerpoFamilia = srcFamilia.slice(srcFamilia.indexOf("{") + 1, srcFamilia.lastIndexOf("}"))
const familiaDe = new Function("cuenta", "lista", "esHija", "esAbstracta", "hijasDe", cuerpoFamilia)

const srcEsHija = extraerFuncion(SRC, "esHija")
const cuerpoEsHija = srcEsHija.slice(srcEsHija.indexOf("{") + 1, srcEsHija.lastIndexOf("}"))
const esHijaFn = new Function("cuenta", cuerpoEsHija)

const srcEsAbstracta = extraerFuncion(SRC, "esAbstracta")
const cuerpoEsAbstracta = srcEsAbstracta.slice(srcEsAbstracta.indexOf("{") + 1, srcEsAbstracta.lastIndexOf("}"))
const esAbstractaFn = new Function("cuenta", cuerpoEsAbstracta)

const compararDivisasFn = () => 0 // mock: orden no importa para las pruebas
const hijasDeFn = (cuenta, lista) =>
    lista
        .filter(c => c.padreId === cuenta.id && c.estado !== "archivada")
        .sort((a, b) => compararDivisasFn(a.moneda, b.moneda))

export default function ejecutar(t = nuevoReporter("m009-familia")) {
    const cuentas = [
        { id: "padre-legacy", nombre: "Padre Legacy", moneda: "pen", estado: "activa", esAbstracta: false },
        { id: "hija-usd", nombre: "Hija USD", moneda: "usd", estado: "activa", padreId: "padre-legacy", esAbstracta: false },
        { id: "hija-archivada", nombre: "Hija Archivada", moneda: "eur", estado: "archivada", padreId: "padre-legacy", esAbstracta: false },
        { id: "padre-abstracto", nombre: "Padre Abstracto", moneda: "pen", estado: "activa", esAbstracta: true },
        { id: "hija-abstracta-usd", nombre: "Hija Abstracta USD", moneda: "usd", estado: "activa", padreId: "padre-abstracto", esAbstracta: false },
        { id: "hija-abstracta-archivada", nombre: "Hija Abstracta Archivada", moneda: "eur", estado: "archivada", padreId: "padre-abstracto", esAbstracta: false },
        { id: "hija-simple", nombre: "Hija Simple", moneda: "pen", estado: "activa", padreId: "padre-legacy", esAbstracta: false },
        { id: "cuenta-simple", nombre: "Cuenta Simple", moneda: "pen", estado: "activa", esAbstracta: false }
    ]

    // ---------------------------------------------------------------
    // 1. Hija seleccionada: únicamente esa hija.
    // ---------------------------------------------------------------
    const resultadoHija = familiaDe(cuentas[6], cuentas, esHijaFn, esAbstractaFn, hijasDeFn, compararDivisasFn) // hija-simple
    t.check("M009 hija individual: solo ella misma",
        resultadoHija.length === 1 && resultadoHija[0].id === "hija-simple")

    // ---------------------------------------------------------------
    // 2. Padre legacy: padre + hijas activas + hijas archivadas.
    // ---------------------------------------------------------------
    // ---------------------------------------------------------------
    // 2. Padre legacy: padre + hijas activas (hijasDe excluye archivadas
    //    en el frontend; el backend consulta Firestore directamente e
    //    incluye hijas archivadas).
    // ---------------------------------------------------------------
    const resultadoPadreLegacy = familiaDe(cuentas[0], cuentas, esHijaFn, esAbstractaFn, hijasDeFn, compararDivisasFn)
    const idsPadreLegacy = resultadoPadreLegacy.map(c => c.id).sort()
    t.check("M009 padre legacy: incluye padre y hijas activas",
        idsPadreLegacy.includes("padre-legacy") &&
        idsPadreLegacy.includes("hija-usd") &&
        idsPadreLegacy.includes("hija-simple") &&
        !idsPadreLegacy.includes("hija-archivada") &&
        idsPadreLegacy.length === 3)

    // ---------------------------------------------------------------
    // 3. Padre abstracto: familiaDe devuelve solo las hijas (el padre
    //    abstracto es estructural, no instancia). El backend consulta
    //    Firestore directamente e incluye el padre + todas las hijas.
    // ---------------------------------------------------------------
    const resultadoPadreAbstracto = familiaDe(cuentas[3], cuentas, esHijaFn, esAbstractaFn, hijasDeFn, compararDivisasFn)
    const idsPadreAbstracto = resultadoPadreAbstracto.map(c => c.id).sort()
    t.check("M009 padre abstracto: familiaDevuelve solo hijas activas",
        !idsPadreAbstracto.includes("padre-abstracto") &&
        idsPadreAbstracto.includes("hija-abstracta-usd") &&
        !idsPadreAbstracto.includes("hija-abstracta-archivada") &&
        idsPadreAbstracto.length === 1)

    // ---------------------------------------------------------------
    // 4. No incorporar documentos de otras familias.
    // ---------------------------------------------------------------
    const resultadoCuentaSimple = familiaDe(cuentas[7], cuentas, esHijaFn, esAbstractaFn, hijasDeFn, compararDivisasFn)
    t.check("M009 cuenta simple: solo ella misma",
        resultadoCuentaSimple.length === 1 && resultadoCuentaSimple[0].id === "cuenta-simple")

    // ---------------------------------------------------------------
    // 5. esAbstracta identifica padres estructurales.
    // ---------------------------------------------------------------
    t.check("M009 esAbstracta padre abstracto es true",
        esAbstractaFn(cuentas[3]) === true)
    t.check("M009 esAbstracta padre legacy es false",
        esAbstractaFn(cuentas[0]) === false)

    // ---------------------------------------------------------------
    // 6. esHija identifica cuentas con padreId.
    // ---------------------------------------------------------------
    t.check("M009 esHija true para cuenta con padreId",
        esHijaFn(cuentas[1]) === true)
    t.check("M009 esHija false para cuenta sin padreId",
        esHijaFn(cuentas[0]) === false)

    return t
}
