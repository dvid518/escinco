// CP002 — Eliminar cuenta falla por classList de elemento nulo.
//
// El input de confirmación de `tpl-confirmar-escritura` no tiene id hardcodeado:
// declara `data-tpl-attr="id"`, pero `rellenarHuecos` (js/ui/modal.js) no lo
// aplica, así que `document.getElementById("confirmar-eliminar-cuenta")`
// devolvía null y `input.classList.add("input-error")` tiraba TypeError.
//
// Corrección: localizar el input por `data-tpl="campo"` dentro del modal
// abierto en lugar de depender de un id que la plantilla nunca establece.
import { nuevoReporter, leer } from "./helpers.mjs"

const src = leer("js/ui/configuracion.js")

export default async function ejecutar(t = nuevoReporter("cp002-eliminar-cuenta")) {
    // 1. Ya no se busca el input por id (que nunca se establece).
    t.check(
        "abrirModalConfirmacionFinal no usa document.getElementById para el input de cuenta",
        !/document\.getElementById\("confirmar-eliminar-cuenta"\)/.test(src)
    )

    // 2. Ahora se localiza por data-tpl dentro del modal abierto.
    t.check(
        "abrirModalConfirmacionFinal localiza el input por data-tpl='campo'",
        /querySelector\([^)]*data-tpl='campo'[^)]*\)/.test(src)
    )

    // 3. La validación de texto incorrecto sigue presente (no se silenció el error).
    t.check(
        "abrirModalConfirmacionValidacion: rechaza valor distinto de ELIMINAR",
        /valor !== "ELIMINAR"/.test(src)
    )

    // 4. El valor se lee del input localizado (no se asume que existe).
    t.check(
        "abrirModalConfirmacionFinal lee valor del input localizado",
        /const input = document\.querySelector/.test(src) &&
        /const valor = input\?\.value/.test(src)
    )

    return t
}
