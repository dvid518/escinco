// CP006 — Tratamiento/eliminación de todos los datos falla por classList de elemento nulo.
//
// El input de confirmación de `tpl-confirmar-escritura` no tiene id hardcodeado:
// declara `data-tpl-attr="id"`, pero `rellenarHuecos` (js/ui/modal.js) no lo
// aplica, así que `document.getElementById("confirmar-tratamiento")` devolvía
// null y `input.classList.add("input-error")` tiraba TypeError.
//
// Corrección: localizar el input por `data-tpl="campo"` dentro del modal
// abierto en lugar de depender de un id que la plantilla nunca establece.
import { nuevoReporter, leer } from "./helpers.mjs"

const src = leer("js/ui/configuracion.js")

export default async function ejecutar(t = nuevoReporter("cp006-tratamiento-datos")) {
    // 1. Ya no se busca el input por id (que nunca se establece).
    t.check(
        "confirmarEliminacionFinal no usa document.getElementById para el input de tratamiento",
        !/document\.getElementById\("confirmar-tratamiento"\)/.test(src)
    )

    // 2. Ahora se localiza por data-tpl dentro del modal abierto.
    t.check(
        "confirmarEliminacionFinal localiza el input por data-tpl='campo'",
        /querySelector\([^)]*data-tpl='campo'[^)]*\)/.test(src)
    )

    // 3. La validación de texto incorrecto sigue presente (no se silenció el error).
    t.check(
        "confirmarEliminacionValidacion: rechaza valor distinto de TRATAR",
        /valor !== "TRATAR"/.test(src)
    )

    // 4. El valor se lee del input localizado (no se asume que existe).
    t.check(
        "confirmarEliminacionFinal lee valor del input localizado",
        /const input = document\.querySelector/.test(src) &&
        /const valor = input\?\.value/.test(src)
    )

    return t
}
