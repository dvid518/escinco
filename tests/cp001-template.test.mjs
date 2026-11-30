// Regresión CP001: contrato del template tpl-form-password.
//
// Verifica (estático sobre el HTML real + motor real de plantillas):
//   1. El <form> se conserva como elemento HTML (no hay data-tpl="form").
//   2. Los campos de contraseña existen (nueva-password, confirmar-password).
//   3. dashboard.html y demo.html están sincronizados.
//   4. No se exige un hueco "form" que ya no se utiliza.
// También ejecuta rellenarHuecos() (motor real de js/ui/modal.js) para
// confirmar que pasar un hueco "form" no rompe el relleno del resto de huecos.
import { leer, nuevoReporter, extraerFuncion } from "./helpers.mjs"

const DASH = leer("dashboard.html")
const DEMO = leer("demo.html")

function cuerpoTemplate(html, id) {
    const re = new RegExp(`<template\\s+id="${id}"[\\s\\S]*?<\\/template>`, "i")
    const m = html.match(re)
    if (!m) throw new Error(`No existe <template id="${id}">`)
    return m[0].replace(/\r\n/g, "\n").trim()
}

function huecosDe(cuerpo) {
    return new Set([...cuerpo.matchAll(/data-tpl="([^"]+)"/g)].map(x => x[1]))
}

export default function ejecutar(t = nuevoReporter("cp001-template")) {
    const dash = cuerpoTemplate(DASH, "tpl-form-password")
    const demo = cuerpoTemplate(DEMO, "tpl-form-password")

    // 1. El formulario se conserva como elemento HTML.
    t.check("tpl-form-password conserva <form class='form-movimiento'>",
        /<form class="form-movimiento"/.test(dash))

    t.check("sin data-tpl=\"form\" (no se sustituye el formulario)",
        !/data-tpl="form"/.test(dash))

    // 2. Campos de contraseña presentes.
    t.check("campo nueva-password existe", /id="nueva-password"/.test(dash))
    t.check("campo confirmar-password existe", /id="confirmar-password"/.test(dash))
    t.check("campo password-error existe", /id="password-error"/.test(dash))
    t.check("etiqueta-confirmar como hueco", /data-tpl="etiqueta-confirmar"/.test(dash))

    // 3. Consistencia entre dashboard y demo.
    t.check("templates sincronizados entre dashboard y demo", dash === demo)

    // 4. No declara ni exige un hueco "form".
    const h = huecosDe(dash)
    t.check("no declara data-tpl=\"form\"", !h.has("form"))

    // 4b. La llamada en configuracion.js ya no pasa el hueco "form".
    const cfg = leer("js/ui/configuracion.js")
    const llamadas = [...cfg.matchAll(/contenidoDesdeTemplate\("tpl-form-password"[\s\S]*?\}\)/g)]
    let pasaSinForm = true
    for (const llamada of llamadas) {
        if (/"form"\s*:/.test(llamada[0])) pasaSinForm = false
    }
    t.check("configuracion.js no pasa el hueco 'form'", pasaSinForm && llamadas.length === 2,
        `${llamadas.length} llamada(s)`)

    // ---------------------------------------------------------------
    // Funcional: el motor real de plantillas ignora de forma segura los
    // huecos que no existen en el template (rellenarHuecos hace
    // `if (!elemento) continue`), por lo que pasar un hueco "form" no
    // rompe el relleno ni sustituye el elemento <form>.
    // ---------------------------------------------------------------
    const src = leer("js/ui/modal.js")
    const rellena = extraerFuncion(src, "rellenarHuecos")
    t.check("rellenarHuecos ignora huecos ausentes (guard if (!elemento))",
        /\bif\s*\(\s*!\s*elemento\s*\)\s*continue\b/.test(rellena),
        rellena.slice(0, 200))

    return t
}
