// ============================================
// CATÁLOGO DE ACTIVOS (BÚSQUEDA API)
// ============================================
// Busca y valida símbolos en proveedores públicos:
// - Crypto: Binance exchangeInfo (pares *USDT)
// - Acciones/ETFs: Yahoo Finance search API via allorigins
//
// Devuelve: [{ simbolo, nombre, tipo, moneda, exchange, apiSimbolo }]
// ============================================

const CACHE_TTL = 5 * 60 * 1000 // 5 min
const MAX_CACHE_ENTRIES = 100
const cacheBusqueda = new Map()

// --------------------------------------------
// CACHÉ SIMPLE EN MEMORIA CON LRU
// --------------------------------------------
function cacheKey(query, tipo) {
    return `v1:${tipo}:${query.toLowerCase().trim()}`
}

function obtenerCache(key) {
    const entrada = cacheBusqueda.get(key)
    if (entrada && Date.now() < entrada.expira) {
        // Mover al final (MRU)
        cacheBusqueda.delete(key)
        cacheBusqueda.set(key, entrada)
        return entrada.datos
    }
    if (entrada) cacheBusqueda.delete(key)
    return null
}

function guardarCache(key, datos) {
    // LRU: eliminar el más antiguo si excede el límite
    if (cacheBusqueda.size >= MAX_CACHE_ENTRIES) {
        const primeraClave = cacheBusqueda.keys().next().value
        if (primeraClave) cacheBusqueda.delete(primeraClave)
    }
    cacheBusqueda.set(key, { datos, expira: Date.now() + CACHE_TTL })
}

// --------------------------------------------
// FETCH CON ABORT SIGNAL
// --------------------------------------------
async function fetchJsonConAbort(url, signal) {
    const controlador = new AbortController()
    const temporizador = setTimeout(() => controlador.abort(), 10000)

    // Combinar signals
    const combinedSignal = signal
        ? AbortSignal.any([signal, controlador.signal])
        : controlador.signal

    try {
        const respuesta = await fetch(url, { signal: combinedSignal })

        if (!respuesta.ok) {
            throw new Error(`La API respondió ${respuesta.status}`)
        }

        return await respuesta.json()
    } catch (error) {
        if (error.name === "AbortError") {
            throw new Error("La API tardó demasiado en responder")
        }
        throw error
    } finally {
        clearTimeout(temporizador)
    }
}

// --------------------------------------------
// PROVEEDORES
// --------------------------------------------

// Binance: exchangeInfo → filtra símbolos *USDT (spot)
async function buscarBinance(query, signal) {
    const BINANCE_API_BASE = "https://api.binance.com/api/v3"
    const datos = await fetchJsonConAbort(`${BINANCE_API_BASE}/exchangeInfo`, signal)

    const simbolos = datos?.symbols || []
    const q = query.toUpperCase().trim()

    return simbolos
        .filter(s => s.status === "TRADING" && s.isSpotTradingAllowed)
        .filter(s => s.symbol.endsWith("USDT"))
        .filter(s => {
            const base = s.baseAsset.toUpperCase()
            return base.includes(q) || s.symbol.includes(q)
        })
        .slice(0, 20)
        .map(s => ({
            simbolo: s.baseAsset,
            nombre: `${s.baseAsset} / ${s.quoteAsset}`,
            tipo: "crypto",
            moneda: "USDT",
            exchange: "BINANCE",
            apiSimbolo: s.symbol
        }))
}

// Yahoo Finance search API via allorigins
async function buscarYahoo(query, signal) {
    const PROXY_CORS = "https://api.allorigins.win/raw?url="
    const YAHOO_SEARCH = "https://query1.finance.yahoo.com/v1/finance/search"
    const url = `${YAHOO_SEARCH}?q=${encodeURIComponent(query)}&quotesCount=20&newsCount=0`
    const datos = await fetchJsonConAbort(`${PROXY_CORS}${encodeURIComponent(url)}`, signal)

    // Validar respuesta de Yahoo
    if (datos?.chart?.error) {
        throw new Error(datos.chart.error.description || "Yahoo no respondió para esta búsqueda")
    }

    const quotes = datos?.quotes
    if (!Array.isArray(quotes)) {
        throw new Error("Respuesta inválida de Yahoo Finance")
    }

    const q = query.toUpperCase().trim()

    return quotes
        .filter(qt => {
            const sym = (qt.symbol || "").toUpperCase()
            const short = (qt.shortname || "").toUpperCase()
            const long = (qt.longname || "").toUpperCase()
            return sym.includes(q) || short.includes(q) || long.includes(q)
        })
        .filter(qt => {
            const type = (qt.quoteType || "").toLowerCase()
            return ["equity", "etf", "mutualfund"].includes(type)
        })
        .slice(0, 20)
        .map(qt => {
            const type = (qt.quoteType || "").toLowerCase()
            return {
                simbolo: qt.symbol,
                nombre: qt.shortname || qt.longname || qt.symbol,
                tipo: type === "etf" ? "etf" : type === "mutualfund" ? "fondomutuo" : "accion",
                moneda: qt.currency || "USD",
                exchange: qt.exchange || "YAHOO",
                apiSimbolo: qt.symbol
            }
        })
}

// --------------------------------------------
// BÚSQUEDA UNIFICADA
// --------------------------------------------

/**
 * Busca activos en los proveedores según el tipo.
 * @param {string} query - Texto a buscar (símbolo, nombre, etc.)
 * @param {"todos"|"accion"|"etf"|"crypto"|"fondomutuo"} tipo - Filtro por tipo
 * @param {AbortSignal} [signal] - Signal para cancelar la búsqueda
 * @returns {Promise<Array<{simbolo,nombre,tipo,moneda,exchange,apiSimbolo}>>}
 */
export async function buscarActivos(query, tipo = "todos", signal) {
    const q = query?.trim()
    if (!q || q.length < 1) return []

    const key = cacheKey(q, tipo)
    const cached = obtenerCache(key)
    if (cached) return cached

    const promesas = []

    if (tipo === "todos" || tipo === "crypto") {
        promesas.push(buscarBinance(q, signal).catch(err => {
            console.warn("[CatalogoServicio] Error Binance:", err.message)
            return []
        }))
    }

    if (tipo === "todos" || tipo === "accion" || tipo === "etf" || tipo === "fondomutuo") {
        promesas.push(buscarYahoo(q, signal).catch(err => {
            console.warn("[CatalogoServicio] Error Yahoo:", err.message)
            return []
        }))
    }

    const resultados = await Promise.all(promesas)
    const combinados = resultados.flat()

    // Deduplicar por simbolo+exchange
    const vistos = new Set()
    const unicos = combinados.filter(item => {
        const k = `${item.simbolo}:${item.exchange}`
        if (vistos.has(k)) return false
        vistos.add(k)
        return true
    })

    // Ordenar: coincidencias exactas primero, luego por longitud de símbolo
    unicos.sort((a, b) => {
        const aExact = a.simbolo.toUpperCase() === q.toUpperCase()
        const bExact = b.simbolo.toUpperCase() === q.toUpperCase()
        if (aExact && !bExact) return -1
        if (!aExact && bExact) return 1
        return a.simbolo.length - b.simbolo.length
    })

    const final = unicos.slice(0, 15)
    guardarCache(key, final)
    return final
}

/**
 * Obtiene detalles de un activo específico por su símbolo y exchange.
 * Útil para validar/prellenar al seleccionar en el autocomplete.
 */
export async function obtenerDetalleActivo(simbolo, exchange = "BINANCE", signal) {
    const key = `detalle:${exchange}:${simbolo.toUpperCase()}`
    const cached = obtenerCache(key)
    if (cached) return cached

    let resultado = null

    if (exchange === "BINANCE") {
        const BINANCE_API_BASE = "https://api.binance.com/api/v3"
        const datos = await fetchJsonConAbort(`${BINANCE_API_BASE}/exchangeInfo`, signal)
        const s = (datos?.symbols || []).find(x => x.symbol === `${simbolo.toUpperCase()}USDT`)
        if (s) {
            resultado = {
                simbolo: s.baseAsset,
                nombre: `${s.baseAsset} / ${s.quoteAsset}`,
                tipo: "crypto",
                moneda: "USDT",
                exchange: "BINANCE",
                apiSimbolo: s.symbol
            }
        }
    } else {
        // Yahoo: buscar por símbolo exacto
        const PROXY_CORS = "https://api.allorigins.win/raw?url="
        const YAHOO_SEARCH = "https://query1.finance.yahoo.com/v1/finance/search"
        const url = `${YAHOO_SEARCH}?q=${encodeURIComponent(simbolo)}&quotesCount=5&newsCount=0`
        const datos = await fetchJsonConAbort(`${PROXY_CORS}${encodeURIComponent(url)}`, signal)
        
        if (datos?.chart?.error) {
            throw new Error(datos.chart.error.description || "Yahoo no respondió")
        }
        
        const quotes = datos?.quotes
        if (!Array.isArray(quotes)) {
            throw new Error("Respuesta inválida de Yahoo Finance")
        }
        
        const qt = quotes.find(x => x.symbol === simbolo)
        if (qt) {
            const type = (qt.quoteType || "").toLowerCase()
            resultado = {
                simbolo: qt.symbol,
                nombre: qt.shortname || qt.longname || qt.symbol,
                tipo: type === "etf" ? "etf" : type === "mutualfund" ? "fondomutuo" : "accion",
                moneda: qt.currency || "USD",
                exchange: qt.exchange || "YAHOO",
                apiSimbolo: qt.symbol
            }
        }
    }

    if (resultado) guardarCache(key, resultado)
    return resultado
}