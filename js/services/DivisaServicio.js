import { actualizarPreferencias, obtenerCuentas, obtenerMovimientos } from "../../firebase/firestore.js"
import { obtenerSnapshots } from "../repositories/SnapshotRepositorio.js"
import { obtenerPosiciones } from "../repositories/PosicionRepositorio.js"
import { DIVISAS, DIVISAS_LABELS, DIVISAS_SYMBOLS, DIVISAS_PALABRAS, TIPO_CAMBIO_DEFAULT } from "../../constants/divisas.js"
import { sesion } from "../core/sesion.js"
import { cacheCapa } from "../core/cache.js"

// ============================================
// DIVISA SERVICIO
// ============================================

export function getDivisaPrincipal() {
    const prefs = sesion.getPreferencias()
    return prefs?.divisaPrincipal || DIVISAS.PEN
}

// ============================================
// FORMATO DE DIVISA · SÍMBOLO ($) O CÓDIGO (USD)
// ============================================
// Preferencia del usuario: "simbolo" (por defecto, muestra $) o "codigo" (USD).

export function getFormatoDivisa() {
    const prefs = sesion.getPreferencias()
    const formato = prefs?.formatoDivisa
    return formato === "codigo" ? "codigo" : "simbolo"
}

/**
 * Devuelve la representación de una moneda según la preferencia:
 *   simbolo → "$" · codigo → "USD"
 */
export function presentarDivisa(moneda) {
    const clave = String(moneda || getDivisaPrincipal()).toLowerCase()
    if (getFormatoDivisa() === "codigo") {
        return DIVISAS_LABELS[clave] ? DIVISAS_LABELS[clave].toUpperCase() : String(clave).toUpperCase()
    }
    // Monedas fuera de las tres base (un cripto "BTC", una divisa libre...):
    // nunca "S/" por defecto, que confundiría; se muestra el código en
    // mayúsculas, que es el mejor símbolo que puede tener una moneda sin uno.
    return DIVISAS_SYMBOLS[clave] || String(clave).toUpperCase()
}

/**
 * Etiqueta de subcuenta según el formato elegido por el usuario:
 *   simbolo → "SOLES" / "DÓLARES" / "USDT" (palabra, nunca solo "$")
 *   codigo  → "PEN" / "USD" / "USDT"
 * Vale para cualquier divisa: fuera de la lista usa el código en mayúsculas.
 */
export function etiquetaDivisa(moneda) {
    const clave = String(moneda || getDivisaPrincipal()).toLowerCase()
    if (getFormatoDivisa() === "codigo") {
        return DIVISAS_LABELS[clave] ? DIVISAS_LABELS[clave].toUpperCase() : String(clave).toUpperCase()
    }
    return DIVISAS_PALABRAS[clave] || DIVISAS_LABELS[clave]?.toUpperCase() || String(clave).toUpperCase()
}

/**
 * Formatea un monto respetando el formato de divisa elegido:
 *   simbolo → "$ 100.00" · codigo → "100.00 USD"
 * `despues` indica si el código va después del número (para cuentas/movimientos).
 */
export function formatearMontoConDivisa(monto, moneda = null) {
    const importe = Number(monto).toFixed(2)
    if (getFormatoDivisa() === "codigo") {
        return `${importe} ${DIVISAS_LABELS[(moneda || getDivisaPrincipal()).toLowerCase()] || String(moneda || "").toUpperCase() || "PEN"}`
    }
    return `${presentarDivisa(moneda)} ${importe}`
}

/**
 * Igual que formatearMontoConDivisa pero sin decimales innecesarios: 97500 →
 * "97500", 512.3 → "512.3", 0.002 → "0.002". Para precios/cantidades donde
 * arrastrar ".00" no aporta nada.
 */
export function formatearMontoMinimo(monto, moneda = null) {
    const importe = recortarDecimales(monto)
    if (getFormatoDivisa() === "codigo") {
        return `${importe} ${DIVISAS_LABELS[(moneda || getDivisaPrincipal()).toLowerCase()] || String(moneda || "").toUpperCase() || "PEN"}`
    }
    return `${presentarDivisa(moneda)} ${importe}`
}

/** Número con la menor cantidad de decimales posibles (máximo 6). */
export function recortarDecimales(valor) {
    const n = Number(valor)
    if (!Number.isFinite(n)) return "0"
    return String(Number(n.toFixed(6)))
}

/**
 * Clave de localStorage para el tipo de cambio del usuario autenticado.
 * Se scopea por UID para que un usuario nunca lea el tipo de cambio local de
 * otro usuario y no exista una clave global compartida entre cuentas.
 *
 * La clave anterior `escinco_tipo_cambio` era global (sin UID): su propietario
 * no puede determinarse con seguridad a partir del dato almacenado, por lo que
 * NO se asigna automáticamente a ningún usuario ni se borra de forma
 * destructiva. Simplemente se deja de leer y escribir; el valor antiguo queda
 * tal cual para no destruir datos ajenos.
 */
function claveTipoCambioLocal(uid) {
    return `escinco_tipo_cambio_${uid}`
}

export function getTipoCambio() {
    // 1. Sesión (cargada desde Firestore al iniciar sesión): tiene precedencia
    //    sobre cualquier valor local. Es la fuente de verdad del usuario actual.
    const prefs = sesion.getPreferencias()
    if (prefs?.tipoCambio) return prefs.tipoCambio

    // 2. Fallback: localStorage SOLO del usuario autenticado (UID-scoped).
    //    Sin UID no se lee nada de local: evita leer el tipo de cambio de otro
    //    usuario y evita una clave global compartida entre cuentas.
    const uid = sesion.uid
    if (uid) {
        try {
            const local = localStorage.getItem(claveTipoCambioLocal(uid))
            if (local) return JSON.parse(local)
        } catch {
            // Ignorar errores de storage
        }
    }

    // 3. Fallback a defaults
    return TIPO_CAMBIO_DEFAULT
}

// --------------------------------------------
// CONVERSIÓN
// --------------------------------------------
// Cada tasa se guarda como "unidades de la divisa por 1 USD". USDT ya NO se
// normaliza a USD: es una divisa propia (por defecto 1 USDT = 1 USD, ajustable).

function numeroPositivo(valor, respaldo) {
    const n = Number(valor)
    return Number.isFinite(n) && n > 0 ? n : respaldo
}

/** Devuelve las unidades por 1 USD de una divisa, o null si no es fiat conocida. */
export function getTasaCambio(divisa) {
    const tc = getTipoCambio()
    const d = String(divisa || "").toLowerCase()

    if (d === DIVISAS.USD) return 1
    if (d === DIVISAS.PEN) return numeroPositivo(tc.pen_usd, TIPO_CAMBIO_DEFAULT.pen_usd)
    if (d === DIVISAS.EUR) return numeroPositivo(tc.eur_usd, TIPO_CAMBIO_DEFAULT.eur_usd)
    if (d === DIVISAS.USDT) return numeroPositivo(tc.usdt_usd, TIPO_CAMBIO_DEFAULT.usdt_usd)

    // Cripto o divisa libre: sin tasa. No se convierte.
    return null
}

export function convertirMonto(monto, desde, hacia) {
    if (desde === hacia) return monto

    const tasaDesde = getTasaCambio(desde)
    const tasaHacia = getTasaCambio(hacia)

    // Sin tasa conocida en alguno de los lados, se devuelve el monto tal cual.
    if (tasaDesde == null || tasaHacia == null) return monto

    // Normalizar a USD y volver a la divisa destino.
    return (monto / tasaDesde) * tasaHacia
}

/**
 * Convierte un monto y reporta explícitamente si la conversión fue posible.
 * A diferencia de `convertirMonto()`, no devuelve el monto original en caso
 * de fallo silencioso: el booleano `convertido` permite distinguir entre
 * "conversión exitosa" y "tasa inexistente".
 *
 * @param {number} monto - Importe a convertir.
 * @param {string} desde - Divisa de origen.
 * @param {string} hacia - Divisa de destino.
 * @returns {{valor: number, convertido: boolean}} Objeto con el valor convertido
 *   (o el original si falló) y un booleano que indica si la conversión se realizó.
 */
export function convertirMontoConResultado(monto, desde, hacia) {
    if (!Number.isFinite(monto) || monto <= 0) {
        return { valor: monto, convertido: false }
    }

    if (desde === hacia) return { valor: monto, convertido: true }

    const tasaDesde = getTasaCambio(desde)
    const tasaHacia = getTasaCambio(hacia)

    // Sin tasa conocida en alguno de los lados, no se convierte.
    if (tasaDesde == null || tasaHacia == null) {
        return { valor: monto, convertido: false }
    }

    // Normalizar a USD y volver a la divisa destino.
    return { valor: (monto / tasaDesde) * tasaHacia, convertido: true }
}

// --------------------------------------------
// FORMATEO
// --------------------------------------------

export function formatearMonto(monto, divisa = null) {
    const div = divisa || getDivisaPrincipal()
    if (getFormatoDivisa() === "codigo") {
        const codigo = DIVISAS_LABELS[div] || String(div).toUpperCase()
        return `${Number(monto).toFixed(2)} ${codigo}`
    }
    const simbolo = DIVISAS_SYMBOLS[div] || "S/"
    return `${simbolo} ${Number(monto).toFixed(2)}`
}

// --------------------------------------------
// PERSISTENCIA
// --------------------------------------------

/**
 * Guarda la divisa principal en Firestore y sesión.
 * Usa dot notation para no pisar otras preferencias.
 */
export async function guardarDivisaPrincipal(uid, divisa) {
    if (!["pen", "usd", "usdt", "eur"].includes(divisa)) {
        throw new Error(`Divisa inválida: ${divisa}`)
    }

    await actualizarPreferencias(uid, { divisaPrincipal: divisa })

    const prefs = sesion.getPreferencias()
    sesion.setPreferencias({ ...prefs, divisaPrincipal: divisa })
}

/**
 * Guarda el tipo de cambio en Firestore y sesión.
 * `actualizacion` refleja cuándo se actualizó el TC: si la persona guarda
 * las preferencias con la moneda en modo "auto" y ya hay una fecha previa,
 * se conserva (el TC no cambió); si se pasa null se sella ahora.
 * `extras` permite adjuntar las tasas de EUR/USDT (unidades por 1 USD).
 */
export async function guardarTipoCambio(uid, penUSD, modo = "manual", actualizacion = null, extras = {}) {
    const previo = getTipoCambio()
    const tipoCambio = {
        pen_usd: penUSD,
        eur_usd: numeroPositivo(extras.eur_usd, numeroPositivo(previo.eur_usd, TIPO_CAMBIO_DEFAULT.eur_usd)),
        usdt_usd: numeroPositivo(extras.usdt_usd, numeroPositivo(previo.usdt_usd, TIPO_CAMBIO_DEFAULT.usdt_usd)),
        modo,
        actualizacion: actualizacion || new Date().toISOString()
    }

    await actualizarPreferencias(uid, { tipoCambio })

    const prefs = sesion.getPreferencias()
    sesion.setPreferencias({ ...prefs, tipoCambio })

    // Persistir en localStorage SCOPEADO por UID: sobrevive al cierre de
    // sesión y al volver a entrar para el mismo usuario, pero aislado por
    // usuario (nunca una clave global compartida). `previo` proviene de
    // getTipoCambio(), que prioriza la sesión (Firestore), así que un valor
    // local obsoleto no sobrescribe un valor remoto más reciente.
    if (uid) {
        try {
            localStorage.setItem(claveTipoCambioLocal(uid), JSON.stringify(tipoCambio))
        } catch {
            // Ignorar errores de storage
        }
    }
}

// --------------------------------------------
// TIPO DE CAMBIO AUTOMÁTICO
// --------------------------------------------

const TIEMPO_MAXIMO_API = 10000

/**
 * Consulta el tipo de cambio PEN/USD en una API pública y lo guarda en
 * Firestore (modo: "auto"). Si el servidor falla, lanza error sin tocar el
 * valor actual; la capa de UI conserva así el valor manual como respaldo.
 */
export async function actualizarTipoCambioAuto(uid) {
    const API_TIPO_CAMBIO = "https://open.er-api.com/v6/latest/USD"
    const controlador = new AbortController()
    const temporizador = setTimeout(() => controlador.abort(), TIEMPO_MAXIMO_API)

    try {
        const respuesta = await fetch(API_TIPO_CAMBIO, { signal: controlador.signal })

        if (!respuesta.ok) {
            throw new Error(`La API respondió ${respuesta.status}`)
        }

        const datos = await respuesta.json()
        const penUSD = datos?.result === "success" ? Number(datos.rates?.PEN) : null
        const eurUSD = datos?.result === "success" ? Number(datos.rates?.EUR) : null

        if (!penUSD || penUSD <= 0) {
            throw new Error("La API no devolvió el tipo de cambio PEN")
        }

        await guardarTipoCambio(uid, penUSD, "auto", null, {
            eur_usd: eurUSD > 0 ? eurUSD : undefined
        })
        return penUSD
    } catch (error) {
        console.error("Error actualizando tipo de cambio automático:", error)
        throw error
    } finally {
        clearTimeout(temporizador)
    }
}

// ============================================
// HISTORIAL DE DIVISAS (para toggle Patrimonio y card patrimonio-divisa)
// ============================================

/**
 * Consulta las divisas que el usuario ha utilizado ALGUNA VEZ en su historial.
 * Fuentes: movimientos, cuentas (activas + archivadas), snapshots, posiciones.
 * Solo devuelve PEN, USD, EUR (excluye USDT y otras).
 * Orden fijo: PEN → USD → EUR.
 * Cache 5 min (cacheCapa).
 */
export async function obtenerDivisasConHistorial(uid) {
    if (!uid) return ["pen"]

    const cacheKey = `divisas:historial:${uid}`
    const cached = cacheCapa.obtenerCache ? cacheCapa.obtenerCache(uid, cacheKey) : null
    if (cached) return cached

    try {
        const [movimientos, cuentas, snapshots, posiciones] = await Promise.allSettled([
            obtenerMovimientos(uid),
            obtenerCuentas(uid),
            obtenerSnapshots(uid, 365), // último año
            obtenerPosiciones(uid)
        ])

        const divisasUsadas = new Set()

        // 1. Movimientos: campo `divisa`
        if (movimientos.status === "fulfilled") {
            for (const m of movimientos.value) {
                const d = String(m.divisa || m.moneda || "").toLowerCase()
                if (["pen", "usd", "eur"].includes(d)) divisasUsadas.add(d)
            }
        }

        // 2. Cuentas (activas + archivadas): campo `moneda`
        if (cuentas.status === "fulfilled") {
            for (const c of cuentas.value) {
                const d = String(c.moneda || "").toLowerCase()
                if (["pen", "usd", "eur"].includes(d)) divisasUsadas.add(d)
            }
        }

        // 3. Snapshots: campos *PEN, *USD, *EUR con valor > 0
        if (snapshots.status === "fulfilled") {
            for (const s of snapshots.value) {
                if (Number(s.patrimonioPEN) > 0 || Number(s.liquidezPEN) > 0 || Number(s.inversionesPEN) > 0 || Number(s.inmovilPEN) > 0 || Number(s.deudasPEN) > 0) divisasUsadas.add("pen")
                if (Number(s.patrimonioUSD) > 0 || Number(s.liquidezUSD) > 0 || Number(s.inversionesUSD) > 0 || Number(s.inmovilUSD) > 0 || Number(s.deudasUSD) > 0) divisasUsadas.add("usd")
                if (Number(s.patrimonioEUR) > 0 || Number(s.liquidezEUR) > 0 || Number(s.inversionesEUR) > 0 || Number(s.inmovilEUR) > 0 || Number(s.deudasEUR) > 0) divisasUsadas.add("eur")
            }
        }

        // 4. Posiciones: campo `divisa`
        if (posiciones.status === "fulfilled") {
            for (const p of posiciones.value) {
                const d = String(p.divisa || "").toLowerCase()
                if (["pen", "usd", "eur"].includes(d)) divisasUsadas.add(d)
            }
        }

        // Orden fijo PEN → USD → EUR
        const resultado = ["pen", "usd", "eur"].filter(d => divisasUsadas.has(d))
        if (resultado.length === 0) resultado.push("pen") // fallback

        // Cache 5 min
        if (cacheCapa.guardarCache) cacheCapa.guardarCache(uid, cacheKey, resultado, 5 * 60 * 1000)

        return resultado
    } catch (error) {
        console.error("[ERROR] obtenerDivisasConHistorial:", error)
        return ["pen"] // fallback seguro
    }
}

// Funciones auxiliares para cacheCapa (cache simple en memoria)
if (!cacheCapa.obtenerCache) {
    const _memCache = new Map()
    cacheCapa.obtenerCache = (uid, key) => {
        const entry = _memCache.get(`${uid}:${key}`)
        if (entry && Date.now() < entry.expires) return entry.value
        _memCache.delete(`${uid}:${key}`)
        return null
    }
    cacheCapa.guardarCache = (uid, key, value, ttl) => {
        _memCache.set(`${uid}:${key}`, { value, expires: Date.now() + ttl })
    }
}