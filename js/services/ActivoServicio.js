import {
    buscarActivoPorSimbolo,
    crearActivo,
    actualizarPrecioActivo
} from "../repositories/ActivoRepositorio.js"
import { CatalogoServicio } from "./CatalogoServicio.js"

// ============================================
// ACTIVO SERVICIO
// ============================================

/**
 * Busca un activo por símbolo. Si existe, actualiza su precio
 * (si es distinto). Si no existe, lo crea.
 *
 * @param {string} uid
 * @param {Object} datos - { nombre, simbolo, tipo, ultimoPrecio }
 * @returns {Promise<Activo>}
 */
export async function obtenerOCrearActivo(uid, datos) {
    if (!uid) throw new Error("uid requerido")
    if (!datos?.simbolo) throw new Error("símbolo requerido")

    // 1. Buscar por símbolo
    const activo = await buscarActivoPorSimbolo(uid, datos.simbolo)

    if (activo) {
        // 2. Si existe y el precio cambió, actualizarlo
        if (
            datos.ultimoPrecio !== undefined &&
            activo.ultimoPrecio !== datos.ultimoPrecio
        ) {
            await actualizarPrecioActivo(uid, activo.id, datos.ultimoPrecio)
            activo.ultimoPrecio = datos.ultimoPrecio
            activo.ultimaActualizacion = new Date()
        }
        return activo
    }

    // 3. Si no existe, crearlo
    const id = await crearActivo(uid, datos)

    // 4. Devolver el activo recién creado
    return {
        id,
        nombre: datos.nombre,
        simbolo: (datos.simbolo || "").toUpperCase(),
        tipo: datos.tipo || "accion",
        ultimoPrecio: datos.ultimoPrecio || 0,
        ultimaActualizacion: new Date(),
        fechaCreacion: new Date()
    }
}

/**
 * Valida que un apiSimbolo existe en el proveedor correspondiente.
 * Solo valida si fuente === "api" y se proveyó apiSimbolo.
 *
 * @param {string} apiSimbolo - Símbolo a validar (ej: "BTCUSDT", "AAPL")
 * @param {"crypto"|"accion"|"etf"|"fondomutuo"} tipo - Tipo de activo
 * @returns {Promise<{valido: boolean, error?: string, detalle?: Object}>}
 */
async function validarApiSimbolo(apiSimbolo, tipo) {
    if (!apiSimbolo) return { valido: true }

    const exchange = tipo === "crypto" ? "BINANCE" : "YAHOO"

    try {
        const detalle = await CatalogoServicio.obtenerDetalleActivo(apiSimbolo, exchange)
        if (!detalle) {
            return {
                valido: false,
                error: `El símbolo "${apiSimbolo}" no existe en ${exchange === "BINANCE" ? "Binance" : "Yahoo Finance"}.`
            }
        }
        return { valido: true, detalle }
    } catch (error) {
        // Diferenciar error de red vs símbolo no encontrado
        if (error.name === "AbortError" || error.message.includes("tardó demasiado") || error.message.includes("network") || error.message.includes("Failed to fetch")) {
            return {
                valido: false,
                error: `No se pudo verificar el símbolo en ${exchange === "BINANCE" ? "Binance" : "Yahoo Finance"} (problema de conexión). Intenta más tarde.`
            }
        }
        // Error de validación de catálogo (símbolo no encontrado, etc.)
        if (error.message.includes("no existe") || error.message.includes("inválido")) {
            return { valido: false, error: error.message }
        }
        // Otros errores: tratamos como error de red
        return {
            valido: false,
            error: `Error verificando el símbolo en ${exchange === "BINANCE" ? "Binance" : "Yahoo Finance"}: ${error.message}`
        }
    }
}

/**
 * Crea un activo validando apiSimbolo si fuente === "api".
 * Lanza error descriptivo si la validación falla.
 *
 * @param {string} uid
 * @param {Object} datos - { nombre, simbolo, tipo, fuente, apiSimbolo, ultimoPrecio }
 * @returns {Promise<{id, ...datos}>}
 */
export async function crearActivoConValidacion(uid, datos) {
    if (!uid) throw new Error("uid requerido")
    if (!datos?.simbolo) throw new Error("símbolo requerido")

    const { simbolo, nombre, tipo, fuente, apiSimbolo, ultimoPrecio } = datos

    // Validar apiSimbolo solo si fuente === "api" y se proveyó
    if (fuente === "api" && apiSimbolo) {
        const validacion = await validarApiSimbolo(apiSimbolo, tipo)
        if (!validacion.valido) {
            throw new Error(validacion.error)
        }
    }

    // 1. Buscar por símbolo (comportamiento existente)
    const activo = await buscarActivoPorSimbolo(uid, simbolo)

    if (activo) {
        // Si existe y el precio cambió, actualizarlo
        if (
            ultimoPrecio !== undefined &&
            activo.ultimoPrecio !== ultimoPrecio
        ) {
            await actualizarPrecioActivo(uid, activo.id, ultimoPrecio)
            activo.ultimoPrecio = ultimoPrecio
            activo.ultimaActualizacion = new Date()
        }
        return activo
    }

    // 3. Si no existe, crearlo
    const id = await crearActivo(uid, datos)

    // 4. Devolver el activo recién creado
    return {
        id,
        nombre,
        simbolo: (simbolo || "").toUpperCase(),
        tipo: tipo || "accion",
        ultimoPrecio: ultimoPrecio || 0,
        ultimaActualizacion: new Date(),
        fechaCreacion: new Date()
    }
}