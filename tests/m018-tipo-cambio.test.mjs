// Regresión M018: aislar el tipo de cambio por usuario.
//
// Verifica el código real de js/services/DivisaServicio.js (extraído con
// extraerFuncion, sin modificar Firebase Auth ni reglas de Firestore):
//
//   1. Persistencia del tipo de cambio para el usuario A (sesión + localStorage UID-scoped).
//   2. Aislamiento entre usuario A y usuario B (claves localStorage distintas).
//   3. Ausencia de contaminación cuando no existe UID.
//   4. Precedencia: sesión (Firestore) > localStorage del UID > default.
//   5. No sobrescribir valor remoto más reciente con local obsoleto.
//   6. Logout y nuevo login del mismo usuario: el localStorage UID-scoped se conserva.
//   7. Migración: la clave antigua escinco_tipo_cambio (sin UID) NO se lee ni
//      se asigna automáticamente a un usuario (su dueño no es determinable).
import { leer, nuevoReporter } from "./helpers.mjs"

const DIVISA_SRC = leer("js/services/DivisaServicio.js")

// Extrae el SOLO cuerpo (sin la firma) de una función real del módulo.
// Localiza el cierre de paréntesis de la firma (balanceado) y luego el
// cuerpo entre llaves (balanceado), para no confundirse con { } en defaults
// como `extras = {}`.
function cuerpoDe(src, nombre) {
    const asy = src.indexOf(`async function ${nombre}`)
    const sin = src.indexOf(`function ${nombre}`)
    const i = asy !== -1 ? asy : sin
    let p = 0, finSig = -1
    for (let k = i; k < src.length; k++) {
        const ch = src[k]
        if (ch === "(") p++
        else if (ch === ")") { p--; if (p === 0) { finSig = k; break } }
    }
    let llave = -1
    for (let k = finSig + 1; k < src.length; k++) {
        if (src[k] === "{") { llave = k; break }
    }
    let n = 0, finCuerpo = -1
    for (let k = llave; k < src.length; k++) {
        if (src[k] === "{") n++
        else if (src[k] === "}") { n--; if (n === 0) { finCuerpo = k; break } }
    }
    return src.slice(llave + 1, finCuerpo)
}

function cuerpo(nombre) {
    return cuerpoDe(DIVISA_SRC, nombre)
}

const cuerpoClave = cuerpo("claveTipoCambioLocal")
const cuerpoGet = cuerpo("getTipoCambio")
const cuerpoGuardar = cuerpo("guardarTipoCambio")
const cuerpoNumeroPositivo = cuerpo("numeroPositivo")

// Dependencias inyectables.
const TIPO_CAMBIO_DEFAULT = {
    pen_usd: 3.75,
    eur_usd: 0.92,
    usdt_usd: 1,
    modo: "manual"
}

function mkNumeroPositivo() {
    const fn = new Function("valor", "respaldo", cuerpoNumeroPositivo)
    return (v, r) => fn(v, r)
}
const numeroPositivo = mkNumeroPositivo()

function mkClaveTipoCambioLocal() {
    return new Function("uid", cuerpoClave)
}
const claveTipoCambioLocal = mkClaveTipoCambioLocal()

function mkGetTipoCambio() {
    return new Function(
        "sesion", "localStorage", "TIPO_CAMBIO_DEFAULT", "numeroPositivo", "claveTipoCambioLocal",
        cuerpoGet
    )
}

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor

function mkGuardarTipoCambio() {
    return new AsyncFunction(
        "uid", "penUSD", "modo", "actualizacion", "extras",
        "getTipoCambio", "numeroPositivo", "TIPO_CAMBIO_DEFAULT", "actualizarPreferencias",
        "sesion", "localStorage", "claveTipoCambioLocal",
        cuerpoGuardar
    )
}

// -------------------------------------------------------------------
// Sesión simulada (usa el código real de sesion.getPreferencias no; se
// inyecta un objeto ligero que expone uid y getPreferencias).
// -------------------------------------------------------------------
function mkSesion(uid, prefs = {}) {
    return {
        uid,
        getPreferencias: () => prefs,
        setPreferencias: (p) => { prefs = { ...prefs, ...p } }
    }
}

export default async function ejecutar(t = nuevoReporter("m018-tipo-cambio")) {
    const getTC = mkGetTipoCambio()
    const guardarTC = mkGuardarTipoCambio()

    // getTipoCambio ya ligado a una sesión y localStorage concretos, para que
    // la llamada interna getTipoCambio() de guardarTipoCambio lea el contexto
    // correcto (sesion.uid / localStorage del usuario bajo prueba).
    function getTipoCambioContexto(sesion, ls) {
        return () => getTC(sesion, ls, TIPO_CAMBIO_DEFAULT, numeroPositivo, claveTipoCambioLocal)
    }

    // ---------------------------------------------------------------
    // 1. Persistencia para el usuario A: guarda y lee en su clave local.
    // ---------------------------------------------------------------
    const storeA = {}
    const lsA = { getItem: (k) => (k in storeA ? String(storeA[k]) : null), setItem: (k, v) => { storeA[k] = v } }
    const sesionA = mkSesion("uid-a", { tipoCambio: null })
    const actualizacionesA = []
    const actualizarA = (uid, datos) => { actualizacionesA.push({ uid, datos }) }

    await guardarTC("uid-a", 3.80, "manual", null, {}, getTipoCambioContexto(sesionA, lsA), numeroPositivo,
        TIPO_CAMBIO_DEFAULT, actualizarA, sesionA, lsA, claveTipoCambioLocal)

    t.check("M018 guarda tipoCambio en sesión del usuario A",
        sesionA.getPreferencias().tipoCambio.pen_usd === 3.80)
    t.check("M018 guarda tipoCambio en Firestore del usuario A",
        actualizacionesA.some((x) => x.uid === "uid-a" && x.datos.tipoCambio.pen_usd === 3.80))
    t.check("M018 guarda tipoCambio en localStorage UID-scoped de A",
        lsA.getItem("escinco_tipo_cambio_uid-a") !== null)

    // Lee de nuevo: sesión tiene precedencia (ya está en sesión).
    const leidoA = getTC(sesionA, lsA, TIPO_CAMBIO_DEFAULT, numeroPositivo, claveTipoCambioLocal)
    t.check("M018 lee tipoCambio de sesión para usuario A", leidoA.pen_usd === 3.80)

    // ---------------------------------------------------------------
    // 2. Aislamiento entre usuario A y usuario B.
    // ---------------------------------------------------------------
    const storeB = {}
    const lsB = { getItem: (k) => (k in storeB ? String(storeB[k]) : null), setItem: (k, v) => { storeB[k] = v } }
    const sesionB = mkSesion("uid-b", { tipoCambio: null })

    await guardarTC("uid-b", 4.00, "manual", null, {}, getTipoCambioContexto(sesionB, lsB), numeroPositivo,
        TIPO_CAMBIO_DEFAULT, actualizarA, sesionB, lsB, claveTipoCambioLocal)

    // A no lee el localStorage de B (claves distintas).
    const claveA = claveTipoCambioLocal("uid-a")
    const claveB = claveTipoCambioLocal("uid-b")
    t.check("M018 claves de localStorage distintas por UID", claveA !== claveB,
        `${claveA} vs ${claveB}`)
    t.check("M018 A no ve la clave de B", !lsB.getItem(claveA))

    // B lee su propio valor (no el de A).
    const leidoB = getTC(sesionB, lsB, TIPO_CAMBIO_DEFAULT, numeroPositivo, claveTipoCambioLocal)
    t.check("M018 usuario B lee su propio tipoCambio (no el de A)", leidoB.pen_usd === 4.00)

    // ---------------------------------------------------------------
    // 3. Ausencia de contaminación cuando no existe UID.
    // ---------------------------------------------------------------
    const sesionAnon = mkSesion(null, { tipoCambio: null })
    const leidoAnon = getTC(sesionAnon, lsA, TIPO_CAMBIO_DEFAULT, numeroPositivo, claveTipoCambioLocal)
    t.check("M018 sin UID no lee localStorage (devuelve default)", leidoAnon.pen_usd === TIPO_CAMBIO_DEFAULT.pen_usd)

    // ---------------------------------------------------------------
    // 4. Precedencia: sesión (Firestore) > localStorage del UID > default.
    // ---------------------------------------------------------------
    const sesionConTC = mkSesion("uid-a", { tipoCambio: { pen_usd: 9.99 } })
    const leidoConSesion = getTC(sesionConTC, lsA, TIPO_CAMBIO_DEFAULT, numeroPositivo, claveTipoCambioLocal)
    t.check("M018 sesión (Firestore) tiene precedencia sobre localStorage", leidoConSesion.pen_usd === 9.99)

    // localStorage del UID gana al default cuando sesión no tiene tipoCambio.
    const sesionSinTC = mkSesion("uid-a", {})
    lsA.setItem(claveTipoCambioLocal("uid-a"), JSON.stringify({ pen_usd: 7.77 }))
    const leidoLocal = getTC(sesionSinTC, lsA, TIPO_CAMBIO_DEFAULT, numeroPositivo, claveTipoCambioLocal)
    t.check("M018 localStorage del UID gana al default", leidoLocal.pen_usd === 7.77)

    // ---------------------------------------------------------------
    // 5. No sobrescribir valor remoto más reciente con local obsoleto.
    //    sesión (remoto/Firestore) tiene precedencia: local obsoleto se ignora.
    // ---------------------------------------------------------------
    const sesionRemoto = mkSesion("uid-a", { tipoCambio: { pen_usd: 5.55 } }) // remoto más reciente
    lsA.setItem(claveTipoCambioLocal("uid-a"), JSON.stringify({ pen_usd: 1.11 })) // local obsoleto
    const leidoRemoto = getTC(sesionRemoto, lsA, TIPO_CAMBIO_DEFAULT, numeroPositivo, claveTipoCambioLocal)
    t.check("M018 no sobrescribe remoto reciente con local obsoleto", leidoRemoto.pen_usd === 5.55)

    // ---------------------------------------------------------------
    // 6. Logout y nuevo login del mismo usuario: localStorage UID-scoped se conserva.
    //    (sesion.limpiar borra sessionStorage pero NO toca localStorage.)
    // ---------------------------------------------------------------
    const sesionDespuesLogout = mkSesion("uid-a", { tipoCambio: null }) // sesión vacía tras logout/login
    lsA.setItem(claveTipoCambioLocal("uid-a"), JSON.stringify({ pen_usd: 3.80 }))
    const leidoTrasLogin = getTC(sesionDespuesLogout, lsA, TIPO_CAMBIO_DEFAULT, numeroPositivo, claveTipoCambioLocal)
    t.check("M018 tras logout/login del mismo usuario se conserva localStorage UID-scoped",
        leidoTrasLogin.pen_usd === 3.80)

    // ---------------------------------------------------------------
    // 7. Migración: clave antigua escinco_tipo_cambio (sin UID) no se lee ni
    //    asigna automáticamente (su dueño no es determinable).
    // ---------------------------------------------------------------
    const sesionSinUid = mkSesion(null, { tipoCambio: null })
    // Coloca un valor bajo la clave antigua global.
    lsA.setItem("escinco_tipo_cambio", JSON.stringify({ pen_usd: 8.88 }))
    const leidoAntigua = getTC(sesionSinUid, lsA, TIPO_CAMBIO_DEFAULT, numeroPositivo, claveTipoCambioLocal)
    t.check("M018 clave antigua sin UID no se lee (no asignada a nadie)",
        leidoAntigua.pen_usd === TIPO_CAMBIO_DEFAULT.pen_usd)

    // Y ni siquiera con UID se lee la clave antigua global (solo la clave
    // scoped del propio usuario). Tienda limpia: solo existe la clave antigua
    // sin UID; no hay clave scoped para este UID.
    const storeC = { escinco_tipo_cambio: JSON.stringify({ pen_usd: 8.88 }) }
    const lsC = {
        getItem: (k) => (k in storeC ? String(storeC[k]) : null),
        setItem: (k, v) => { storeC[k] = v }
    }
    const sesionC = mkSesion("uid-x", { tipoCambio: null })
    const leidoAntiguaConUid = getTC(sesionC, lsC, TIPO_CAMBIO_DEFAULT, numeroPositivo, claveTipoCambioLocal)
    t.check("M018 con UID no se lee la clave antigua global",
        leidoAntiguaConUid.pen_usd === TIPO_CAMBIO_DEFAULT.pen_usd)

    return t
}
