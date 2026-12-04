// ============================================
// PRECIO SERVICIO
// ============================================
// Orquesta las estrategias de precio (manual | api) sobre los
// repositorios. La UI siempre trabaja contra este servicio.
//
// historialParaGrafico usa cacheCapa (TTL 10 min) para lecturas rápidas
// y persiste en Firestore el histórico para exportación/backup/auditoría.
// ============================================

import { cacheCapa } from "../core/cache.js"
import {
    obtenerHistorialPrecios,
    guardarPrecio,
    guardarRegistroPrecio,
    obtenerEstrategia
} from "../repositories/PrecioRepositorio.js"
import { ManualPrecioStrategy } from "../strategies/ManualPrecioStrategy.js"
import { PrecioAutomaticoStrategy } from "../strategies/PrecioAutomaticoStrategy.js"

const PRECIOS_GRAFICO_TTL = 10 * 60 * 1000 // 10 min

// --------------------------------------------
// SELECCIÓN DE ESTRATEGIA
// --------------------------------------------

export function obtenerEstrategiaPrecio(activo) {
    return obtenerEstrategia(activo) === "api"
        ? PrecioAutomaticoStrategy
        : ManualPrecioStrategy
}

// --------------------------------------------
// LECTURA
// --------------------------------------------

// --------------------------------------------
// ESCRITURA
// --------------------------------------------

/**
 * Guarda un precio ingresado a mano (fuente "manual").
 */
export async function actualizarPrecioManual(uid, activo, precio) {
    if (!precio || precio <= 0) {
        throw new Error("El precio debe ser mayor a 0")
    }

    await guardarPrecio(uid, activo.id, precio, "manual")
    return precio
}

/**
 * Consulta la API y guarda el precio (fuente "api").
 * Para activos manuales devuelve el último precio conocido, sin tocar nada.
 */
export async function actualizarPrecioAutomatico(uid, activo) {
    const estrategia = obtenerEstrategiaPrecio(activo)

    if (estrategia === ManualPrecioStrategy) {
        return {
            precio: activo?.ultimoPrecio ?? null,
            fuente: "manual",
            actualizado: false
        }
    }

    const precio = await estrategia.obtenerPrecio(activo)
    await guardarPrecio(uid, activo.id, precio, "api")

    return {
        precio,
        fuente: "api",
        actualizado: true
    }
}

/**
 * Serie diaria [{fecha, precio}] de la API para un activo automático.
 * En activos manuales devuelve [].
 */
export function obtenerPreciosDiarios(activo, dias = 7) {
    const estrategia = obtenerEstrategiaPrecio(activo)

    if (estrategia === ManualPrecioStrategy) {
        return []
    }

    return estrategia.obtenerPreciosDiarios(activo, dias)
}

/**
 * Datos listos para Chart.js ({ labels, data }) de los últimos `dias` días.
 *
 * - Activos manuales: lee histórico de Firestore (precios ingresados a mano).
 * - Activos automáticos: intenta cacheCapa (TTL 10 min), si miss consulta API,
 *   guarda en cacheCapa Y persiste en Firestore para histórico/exportación.
 * - Cualquier fallo degrada a lo disponible localmente o gráfico vacío.
 */
export async function historialParaGrafico(uid, activo, dias = 7) {
    const estrategia = obtenerEstrategiaPrecio(activo)
    const cacheKey = `precios:${activo.id}:${dias}`

    // 1. Intentar cacheCapa (memoria + localStorage, TTL 10 min)
    const cached = cacheCapa.leerCache(uid, cacheKey)
    if (cached) {
        return aDatosGrafico(cached)
    }

    // 2. Si es manual, leer histórico de Firestore (precios guardados a mano)
    if (estrategia === ManualPrecioStrategy) {
        try {
            const historial = await obtenerHistorialPrecios(uid, activo.id, dias)
            if (historial.length > 0) {
                const datosGrafico = aDatosGrafico(historial)
                // Guardar en cacheCapa para próximas lecturas
                cacheCapa.obtener(uid, cacheKey, () => historial, { ttl: PRECIOS_GRAFICO_TTL })
                return datosGrafico
            }
        } catch (error) {
            console.warn("No se pudo leer el historial local:", error.message)
        }
        return { labels: [], data: [] }
    }

    // 3. Activo automático: fetch directo a la API
    try {
        const serie = await estrategia.obtenerPreciosDiarios(activo, dias)

        if (serie.length === 0) {
            return { labels: [], data: [] }
        }

        // 3a. Guardar en cacheCapa (TTL 10 min) para lecturas rápidas
        cacheCapa.obtener(uid, cacheKey, () => serie, { ttl: PRECIOS_GRAFICO_TTL })

        // 3b. Persistir en Firestore para histórico/exportación/backup
        // Solo guarda días que no existan (guardarRegistroPrecio es idempotente)
        for (const registro of serie) {
            try {
                await guardarRegistroPrecio(uid, activo.id, registro.fecha, registro.precio)
            } catch (error) {
                console.warn("No se pudo guardar el registro diario:", error.message)
            }
        }

        return aDatosGrafico(serie)
    } catch (error) {
        console.warn("No se pudo descargar la serie desde la API:", error.message)
        
        // Fallback: intentar leer histórico local aunque sea automático
        try {
            const historial = await obtenerHistorialPrecios(uid, activo.id, dias)
            if (historial.length > 0) {
                return aDatosGrafico(historial)
            }
        } catch {
            // Ignorar
        }
        
        return { labels: [], data: [] }
    }
}

// --------------------------------------------
// UTILIDAD
// --------------------------------------------

function aDatosGrafico(serie) {
    return {
        labels: serie.map(item => {
            const fecha = item.fecha instanceof Date
                ? item.fecha
                : new Date(`${item.fecha}T00:00:00`)
            return Number.isNaN(fecha.getTime())
                ? ""
                : fecha.toLocaleDateString("es-PE", {
                    day: "2-digit",
                    month: "2-digit"
                })
        }),
        data: serie.map(item => item.precio)
    }
}