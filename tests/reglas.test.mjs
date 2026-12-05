// Invariantes estáticas de firestore.rules (Fase 3, tarea 14a).
//
// No sustituyen al simulador, pero atrapan sin red las regresiones que ya nos
// mordieron: campos que el create rechaza pero el update admite (DEUDA-013), o
// un update de snapshots con hasOnly que tiraría los documentos legacy
// (PEND-001). El simulador real se cubre aparte en rules.test.mjs.
import { leer, nuevoReporter, extraerFuncion } from "./helpers.mjs"
import { TIPOS_MOVIMIENTO, CONFIG_MOVIMIENTOS } from "../constants/tiposMovimiento.js"

const COLECCIONES = ["cuentas", "movimientos", "posiciones", "estrategias", "metas", "pendientes", "snapshots", "trades", "ordenes", "activos", "historial", "etiquetas", "favoritos"]

const AUXILIARES = [
    "estaAutenticado", "esPropietario",
    "esNumero", "esTexto", "esBool", "esTimestamp", "esMapa", "esListaEtiquetas",
    "esColorEtiqueta",
    "esNumeroONulo", "esTextoONulo", "esBoolONulo", "esTimestampONulo",
    "ifPresenteTexto", "ifPresenteNumero", "ifPresenteBool", "ifPresenteTimestamp",
    "ifPresenteTextoONulo", "ifPresenteEtiquetas", "ifPresenteNumeroONulo", "ifPresenteTimestampONulo",
    "ifPresenteColorEtiqueta"
]

function saltarString(texto, i) {
    const q = texto[i]
    i++
    while (i < texto.length) {
        if (texto[i] === "\\") { i += 2; continue }
        if (texto[i] === q) return i + 1
        i++
    }
    return i
}

// Quita comentarios (// y /* */) sin tocar los literales de cadena: los
// comentarios del hasOnly llevan corchetes que romperían el parseo de listas.
function sinComentarios(texto) {
    let out = "", i = 0
    while (i < texto.length) {
        const ch = texto[i]
        if (ch === "'" || ch === '"') { const j = saltarString(texto, i); out += texto.slice(i, j); i = j; continue }
        if (ch === "/" && texto[i + 1] === "/") { i = texto.indexOf("\n", i); if (i === -1) break; continue }
        if (ch === "/" && texto[i + 1] === "*") { const j = texto.indexOf("*/", i + 2); i = j === -1 ? texto.length : j + 2; continue }
        out += ch; i++
    }
    return out
}

function finBloque(texto, i) {
    let nivel = 0
    for (; i < texto.length; i++) {
        const ch = texto[i]
        if (ch === "'" || ch === '"') { i = saltarString(texto, i) - 1; continue }
        if (ch === "/" && texto[i + 1] === "/") { i = texto.indexOf("\n", i); if (i === -1) return texto.length; continue }
        if (ch === "{") nivel++
        else if (ch === "}") { nivel--; if (nivel === 0) return i }
    }
    return texto.length - 1
}

function bloqueDe(texto, nombre) {
    // Salta el comodín ({cuentaId}) y apunta a la llave del cuerpo del match.
    const m = new RegExp(`match\\s+/${nombre}/\\s*\\{[^}]*\\}\\s*\\{`).exec(texto)
    if (!m) return null
    const llave = m.index + m[0].length - 1
    return texto.slice(llave, finBloque(texto, llave) + 1)
}

function capturarSentencia(texto, etiqueta) {
    const i = texto.indexOf(etiqueta)
    if (i === -1) return null
    let nivel = 0
    for (let k = i; k < texto.length; k++) {
        const ch = texto[k]
        if (ch === "'" || ch === '"') { k = saltarString(texto, k) - 1; continue }
        if (ch === "/" && texto[k + 1] === "/") { k = texto.indexOf("\n", k); if (k === -1) return texto.slice(i); continue }
        if (ch === "{") nivel++
        else if (ch === "}") nivel--
        else if (ch === ";" && nivel === 0) return texto.slice(i, k)
    }
    return texto.slice(i)
}

function lista(sentencia, fn) {
    if (!sentencia) return null
    const m = sentencia.match(new RegExp(`${fn}\\s*\\(\\s*\\[([\\s\\S]*?)\\]`))
    if (!m) return null
    return [...m[1].matchAll(/'([^']+)'/g)].map(x => x[1])
}

function camposUpdate(sentencia) {
    const refs = new Set()
    for (const m of sentencia.matchAll(/ifPresente\w*\s*\(\s*[\w.]+\s*,\s*'([^']+)'/g)) refs.add(m[1])
    for (const m of sentencia.matchAll(/'([^']+)'\s+in\s+\w+/g)) refs.add(m[1])
    if (/ifPresenteEtiquetas\s*\(/.test(sentencia)) refs.add("etiquetas")
    if (/ifPresenteColorEtiqueta\s*\(/.test(sentencia)) refs.add("color")
    return refs
}

// Nombre de la función de validación que invoca una sentencia create/update
// (p. ej. validarCamposMovimiento), o null si valida los campos en línea.
function validadorDe(sentencia) {
    if (!sentencia) return null
    const m = sentencia.match(/\b(validar\w+)\s*\(\s*request\.resource\.data\s*\)/)
    return m ? m[1] : null
}

export default async function ejecutar(t = nuevoReporter("reglas")) {
    const src = sinComentarios(leer("firebase/firestore.rules"))

    // Llaves equilibradas.
    let prof = 0
    for (const ch of src) { if (ch === "{") prof++; else if (ch === "}") prof-- }
    t.check("llaves equilibradas", prof === 0, `balance ${prof}`)

    // Auxiliares definidos y usados.
    const definidas = new Set([...src.matchAll(/function\s+(\w+)\s*\(/g)].map(m => m[1]))
    const sinDefinir = AUXILIARES.filter(f => !definidas.has(f))
    t.check("auxiliares declarados", sinDefinir.length === 0, sinDefinir.join(", "))

    const usadas = new Set([...src.matchAll(/\b((?:es|ifPresente|validar)\w*)\s*\(/g)].map(m => m[1]))
    const usadasSinDefinir = [...usadas].filter(f => !definidas.has(f))
    t.check("todo auxiliar usado está definido", usadasSinDefinir.length === 0, usadasSinDefinir.join(", "))

    // Ningún allow write abierto.
    t.check("no hay allow write: if true", !/allow\s+write\s*:\s*if\s+true/.test(src))

    const faltanCreate = [], faltanUpdate = [], faltanRead = [], faltanDelete = []
    const sinHasOnly = [], asimetrias = [], hasAllSinValidar = [], sinPropietario = []
    let snapshotsSinHasOnlyUpdate = true

    for (const col of COLECCIONES) {
        const bloque = bloqueDe(src, col)
        if (!bloque) { asimetrias.push(`${col}: sin bloque`); continue }

        for (const [accion, arr] of [["read", faltanRead], ["create", faltanCreate], ["update", faltanUpdate], ["delete", faltanDelete]]) {
            if (!new RegExp(`allow\\s+${accion}\\s*:`).test(bloque)) arr.push(col)
        }

        const create = capturarSentencia(bloque, "allow create:")
        const update = capturarSentencia(bloque, "allow update:")
        const permitidos = lista(create, "hasOnly")
        const requeridos = lista(create, "hasAll")

        // create sin hasOnly deja entrar cualquier campo: la puerta abierta clásica.
        if (!permitidos) sinHasOnly.push(col)

        // Toda operación de la colección debe exigir propiedad (uid del path).
        // Exception: cuentas.delete usa "if false" (borrado solo desde backend/Admin SDK).
        for (const [accion, sentencia] of [["read", capturarSentencia(bloque, "allow read:")], ["create", create], ["update", update], ["delete", capturarSentencia(bloque, "allow delete:")]]) {
            if (col === "cuentas" && accion === "delete") {
                if (sentencia && !/if\s+false/.test(sentencia)) sinPropietario.push(`${col}.${accion}: delete debe ser "if false"`)
            } else if (sentencia && !/esPropietario\s*\(\s*uid\s*\)/.test(sentencia)) {
                sinPropietario.push(`${col}.${accion}`)
            }
        }

        // DEUDA-012: create y update pueden compartir una función de validación
        // (validarCamposMovimiento/validarCamposCuenta). Si la comparten, los
        // campos que se validan son los del cuerpo de esa función; si no, los
        // que aparecen en línea en el update.
        const validador = validadorDe(update)
        const compartida = !!validador && validadorDe(create) === validador
        const camposValidador = compartida ? camposUpdate(extraerFuncion(src, validador)) : null

        // Cada campo que el update valida debe estar permitido en el create
        // (si no, se puede crear un doc que luego nunca se deja actualizar).
        if (permitidos) {
            const fuentes = compartida ? camposValidador : camposUpdate(update || "")
            const fuera = [...fuentes].filter(f => !permitidos.includes(f))
            if (fuera.length) asimetrias.push(`${col}: referencia ${fuera.join(", ")} fuera del hasOnly`)
        }

        // Cada campo obligatorio del create debe validarse (tipo) en el create
        // o en la función compartida.
        if (requeridos) {
            for (const f of requeridos) {
                const enLinea = new RegExp(`\\.${f}\\b`).test(create)
                if (!enLinea && !(camposValidador && camposValidador.has(f))) hasAllSinValidar.push(`${col}.${f}`)
            }
        }

        if (col === "snapshots") snapshotsSinHasOnlyUpdate = !/allow update:[\s\S]*?hasOnly\s*\(/.test(bloque)
    }

    t.check("cada colección define read/create/update/delete",
        [faltanRead, faltanCreate, faltanUpdate, faltanDelete].every(a => a.length === 0),
        [...faltanRead, ...faltanCreate, ...faltanUpdate, ...faltanDelete].join(", "))
    t.check("cada create tiene hasOnly", sinHasOnly.length === 0, sinHasOnly.join(", "))
    t.check("toda operación exige esPropietario(uid)", sinPropietario.length === 0, sinPropietario.join(", "))
    t.check("update no usa campos fuera del hasOnly del create", asimetrias.length === 0, asimetrias.join(" | "))
    t.check("campos obligatorios del create están validados", hasAllSinValidar.length === 0, hasAllSinValidar.join(", "))
    t.check("snapshots no usa hasOnly en update (PEND-001)", snapshotsSinHasOnlyUpdate)

    // DEUDA-012: create y update validan los MISMOS campos a través de una
    // función común. Atrapamos las dos derivas: que dejen de compartirla, y que
    // el validador toque un campo que el create no deja entrar.
    for (const col of ["movimientos", "cuentas"]) {
        const bloque = bloqueDe(src, col)
        const vCreate = validadorDe(capturarSentencia(bloque, "allow create:"))
        const vUpdate = validadorDe(capturarSentencia(bloque, "allow update:"))
        t.check(`${col}: create y update comparten el validador (DEUDA-012)`,
            !!vCreate && vCreate === vUpdate, `${vCreate} / ${vUpdate}`)
        if (vCreate && vCreate === vUpdate) {
            const permitidos = lista(capturarSentencia(bloque, "allow create:"), "hasOnly") || []
            const fuera = [...camposUpdate(extraerFuncion(src, vCreate))].filter(f => !permitidos.includes(f))
            t.check(`${col}: el validador no usa campos fuera del hasOnly (DEUDA-012)`, fuera.length === 0, fuera.join(", "))
        }
    }

    // DEUDA-013: el hasOnly de movimientos es una lista manual que se queda
    // atrás (o delante) de CONFIG_MOVIMIENTOS. Comparamos ambos lados.
    const hasOnlyMov = lista(capturarSentencia(bloqueDe(src, "movimientos"), "allow create:"), "hasOnly") || []
    const deLaApp = new Set()
    for (const cfg of Object.values(CONFIG_MOVIMIENTOS)) {
        for (const f of cfg.camposObligatorios || []) deLaApp.add(f)
        for (const f of cfg.camposOpcionales || []) deLaApp.add(f)
    }
    const comunes = ["tipo", "divisa", "fechaRegistro", "metaId", "etiquetas", "favoritoId", "precio"]
    const faltanEnReglas = [...deLaApp].filter(f => !hasOnlyMov.includes(f))
    t.check("todo campo de CONFIG_MOVIMIENTOS está en el hasOnly de movimientos (DEUDA-013)", faltanEnReglas.length === 0, faltanEnReglas.join(", "))

    const sobranEnReglas = hasOnlyMov.filter(f => !deLaApp.has(f) && !comunes.includes(f))
    t.check("el hasOnly de movimientos no admite campos huérfanos (DEUDA-013)", sobranEnReglas.length === 0, sobranEnReglas.join(", "))

    const sinConfig = Object.values(TIPOS_MOVIMIENTO).filter(tp => !CONFIG_MOVIMIENTOS[tp])
    t.check("cada tipo de movimiento tiene configuración", sinConfig.length === 0, sinConfig.join(", "))

    // BUG-030: el .dvid no debe llevar `id` al historial, y el importador debe
    // descartarlo aunque venga (respaldos anteriores a f05fef5). La lista de las
    // reglas es manual (DEUDA-013), así que un campo de mas rompe el create.
    const hasOnlyHist = lista(capturarSentencia(bloqueDe(src, "historial"), "allow create:"), "hasOnly") || []
    t.check("el hasOnly de historial no admite id (BUG-030)", !hasOnlyHist.includes("id"), hasOnlyHist.join(", "))

    const exportador = sinComentarios(leer("js/services/ExportarServicio.js"))
    t.check("el exportador no inyecta id en los documentos (BUG-030)", !/[{,]\s*id\s*:/.test(exportador))

    const cuerpoHistorial = extraerFuncion(leer("js/services/ImportarServicio.js"), "importarHistorial")
    const escrituras = []
    const importarHistorial = new Function(
        "buscarActivoPorSimbolo", "deserializarFechas", "doc", "db", "setDoc", "serverTimestamp",
        `${cuerpoHistorial}\nreturn importarHistorial`
    )(
        async () => ({ id: "activo1" }),
        (obj) => ({ ...obj }),
        (_db, ...ruta) => ({ ruta }),
        {},
        async (_ref, datos) => { escrituras.push(datos) },
        () => "SERVIDOR"
    )
    await importarHistorial("u1",
        [{ activoSimbolo: "BTC", registros: [{ fecha: "2026-01-01", id: "2026-01-01", precio: 100 }] }],
        { errores: [], historial: 0 })
    t.check("el importador descarta id del historial (BUG-030)",
        escrituras.length === 1 && !("id" in escrituras[0]), JSON.stringify(escrituras[0] || {}))

    // ETIQUETAS: el hasOnly del catálogo es manual (mismo riesgo DEUDA-013)
    // y la paleta vive en dos sitios (reglas y style.css). Comparamos ambos.
    const bloqueEtiquetas = bloqueDe(src, "etiquetas")
    const hasOnlyEtiquetas = lista(capturarSentencia(bloqueEtiquetas, "allow create:"), "hasOnly") || []
    const esperadoEtiquetas = ["nombre", "color", "esPrincipal", "fechaCreacion"]
    t.check("el hasOnly de etiquetas no admite campos huérfanos",
        hasOnlyEtiquetas.length === esperadoEtiquetas.length && esperadoEtiquetas.every(f => hasOnlyEtiquetas.includes(f)),
        hasOnlyEtiquetas.join(", "))

    t.check("el nombre de una etiqueta está limitado en las reglas",
        /nombre\.size\(\)\s*<=\s*24/.test(bloqueEtiquetas))

    const clavesReglas = [...extraerFuncion(src, "esColorEtiqueta").matchAll(/'([a-z]+)'/g)].map(m => m[1])
    const clavesCss = [...leer("css/style.css").matchAll(/--etiqueta-([a-z]+)\s*:/g)].map(m => m[1])
    const soloReglas = clavesReglas.filter(c => !clavesCss.includes(c))
    const soloCss = clavesCss.filter(c => !clavesReglas.includes(c))
    t.check("la paleta de etiquetas coincide entre reglas y style.css (DEUDA-013)",
        soloReglas.length === 0 && soloCss.length === 0,
        `${soloReglas.join(", ")} / ${soloCss.join(", ")}`)

    // FAVORITOS: el hasOnly del catálogo es manual (riesgo DEUDA-013) y
    // comparte validadores con movimientos. Comparamos ambos.
    const bloqueFavoritos = bloqueDe(src, "favoritos")
    const hasOnlyFavoritos = lista(capturarSentencia(bloqueFavoritos, "allow create:"), "hasOnly") || []
    const camposFavoritos = ["nombre", "tipo", "cuenta", "monto", "divisa", "concepto", "etiquetas", "fechaCreacion"]
    t.check("el hasOnly de favoritos no admite campos huérfanos",
        hasOnlyFavoritos.length === camposFavoritos.length && camposFavoritos.every(f => hasOnlyFavoritos.includes(f)),
        hasOnlyFavoritos.join(", "))

    t.check("el nombre de un favorito está acotado en las reglas",
        /nombre\.size\(\)\s*>\s*0/.test(bloqueFavoritos) && /nombre\.size\(\)\s*<=\s*40/.test(bloqueFavoritos))

    t.check("el monto de un favorito debe ser positivo",
        /monto\s*>\s*0/.test(bloqueFavoritos))

    return t
}
