import {
    obtenerCuenta,
    obtenerCuentas,
    actualizarCuenta,
    restaurarDocumento,
    crearSubcuentaConLock,
    aplicarCambioSaldoConLock,
    db,
    doc,
    collection,
    writeBatch,
    serverTimestamp,
    deleteDoc,
    updateDoc,
    getDoc
} from "../../firebase/firestore.js"
import { TIPOS_MOVIMIENTO, CONFIG_MOVIMIENTOS } from "../../constants/tiposMovimiento.js"
import { getFechaHoy } from "../core/fechas.js"
import { obtenerMeta, obtenerMetas, actualizarMeta } from "../repositories/MetaRepositorio.js"
import { buscarActivoPorSimbolo } from "../repositories/ActivoRepositorio.js"
import { actualizarPrecioAutomatico } from "./PrecioServicio.js"
import { evaluarCreditosYNotificar } from "./CreditoServicio.js"
import { mostrarNotificacion } from "../ui/notificaciones.js"
import { cacheCapa } from "../core/cache.js"

// No se permiten fechas futuras: cualquier fechaRealizacion mayor que hoy
// se normaliza al día de hoy. Aplica tanto al registrar como al editar.
function normalizarFechaFutura(datos) {
    const iso = typeof datos?.fechaRealizacion === "string" ? datos.fechaRealizacion.slice(0, 10) : ""
    if (/^\d{4}-\d{2}-\d{2}$/.test(iso) && iso > getFechaHoy()) {
        datos.fechaRealizacion = getFechaHoy()
    }
    return datos
}

/**
 * Obtiene el precio actual del activo automáticamente.
 * Se usa al registrar y editar movimientos de activo cuando el usuario no
 * proveyó un precio. Si el activo no existe o falla la API, lanza error.
 */
async function _obtenerPrecioAutomatico(uid, simbolo) {
    const activo = await buscarActivoPorSimbolo(uid, simbolo)
    if (!activo) {
        throw new Error(`No existe el activo "${simbolo}". Créalo primero en Inversiones.`)
    }

    const resultado = await actualizarPrecioAutomatico(uid, activo)

    if (!resultado?.precio || resultado.precio <= 0) {
        // Fallback al último precio conocido del activo
        if (activo.ultimoPrecio && activo.ultimoPrecio > 0) {
            console.warn(`[WARN] API de precio falló para ${simbolo}, usando último precio conocido: ${activo.ultimoPrecio}`)
            return activo.ultimoPrecio
        }
        throw new Error(`No se pudo obtener precio actual para "${simbolo}". Verifica conexión o ingresa precio manual en el activo.`)
    }

    return resultado.precio
}

// ============================================
// BATCH DE SALDOS (movimiento + cuentas afectadas)
// ============================================
// Los cambios de saldo/deuda se aplican vía callable transaccional
// `aplicarCambioSaldoConLock` que coordina con el lock de eliminación.
// Ver firebase/firestore.js y functions/index.js.

async function _aplicarSaldosBatch(batch, uid, tipo, datos) {
    switch (tipo) {
        case TIPOS_MOVIMIENTO.INGRESO: {
            const cuenta = await obtenerCuenta(uid, datos.cuenta)
            batch.update(doc(db, "usuarios", uid, "cuentas", datos.cuenta), {
                saldoInicial: Number(cuenta?.saldoInicial || 0) + Number(datos.monto)
            })
            break
        }

        case TIPOS_MOVIMIENTO.GASTO: {
            const cuenta = await obtenerCuenta(uid, datos.cuenta)
            if (cuenta?.tipo === "credito") {
                batch.update(doc(db, "usuarios", uid, "cuentas", datos.cuenta), {
                    deuda: Math.max(0, Number(cuenta?.deuda || 0) + Number(datos.monto))
                })
            } else {
                batch.update(doc(db, "usuarios", uid, "cuentas", datos.cuenta), {
                    saldoInicial: Number(cuenta?.saldoInicial || 0) - Number(datos.monto)
                })
            }
            break
        }

        case TIPOS_MOVIMIENTO.TRANSFERENCIA: {
            const { origen, destino } = montosDeTransferencia(datos)
            const cOrigen = await obtenerCuenta(uid, datos.cuentaOrigen)
            const cDestino = await obtenerCuenta(uid, datos.cuentaDestino)
            batch.update(doc(db, "usuarios", uid, "cuentas", datos.cuentaOrigen), {
                saldoInicial: Number(cOrigen?.saldoInicial || 0) - origen
            })
            batch.update(doc(db, "usuarios", uid, "cuentas", datos.cuentaDestino), {
                saldoInicial: Number(cDestino?.saldoInicial || 0) + destino
            })
            break
        }

        case TIPOS_MOVIMIENTO.CAMBIO_DIVISA: {
            const cOrigen = await obtenerCuenta(uid, datos.cuentaOrigen)
            const cDestino = await obtenerCuenta(uid, datos.cuentaDestino)
            batch.update(doc(db, "usuarios", uid, "cuentas", datos.cuentaOrigen), {
                saldoInicial: Number(cOrigen?.saldoInicial || 0) - Number(datos.montoOrigen)
            })
            batch.update(doc(db, "usuarios", uid, "cuentas", datos.cuentaDestino), {
                saldoInicial: Number(cDestino?.saldoInicial || 0) + Number(datos.montoDestino)
            })
            break
        }

        case TIPOS_MOVIMIENTO.COMPRA_ACTIVO:
        case TIPOS_MOVIMIENTO.P2P_COMPRA: {
            if (!datos.cuenta) break
            const total = (Number(datos.cantidad) * Number(datos.precio)) + (Number(datos.comision) || 0)
            const cuenta = await obtenerCuenta(uid, datos.cuenta)
            if (cuenta?.tipo === "credito") {
                batch.update(doc(db, "usuarios", uid, "cuentas", datos.cuenta), {
                    deuda: Math.max(0, Number(cuenta?.deuda || 0) + total)
                })
            } else {
                batch.update(doc(db, "usuarios", uid, "cuentas", datos.cuenta), {
                    saldoInicial: Number(cuenta?.saldoInicial || 0) - total
                })
            }
            break
        }

        case TIPOS_MOVIMIENTO.VENTA_ACTIVO:
        case TIPOS_MOVIMIENTO.P2P_VENTA: {
            if (!datos.cuenta) break
            const total = (Number(datos.cantidad) * Number(datos.precio)) - (Number(datos.comision) || 0)
            const cuenta = await obtenerCuenta(uid, datos.cuenta)
            batch.update(doc(db, "usuarios", uid, "cuentas", datos.cuenta), {
                saldoInicial: Number(cuenta?.saldoInicial || 0) + total
            })
            break
        }

        case TIPOS_MOVIMIENTO.COMPRA_TARJETA: {
            const cuenta = await obtenerCuenta(uid, datos.cuenta)
            batch.update(doc(db, "usuarios", uid, "cuentas", datos.cuenta), {
                deuda: Math.max(0, Number(cuenta?.deuda || 0) + Number(datos.monto))
            })
            break
        }

        case TIPOS_MOVIMIENTO.PAGO_TARJETA: {
            const tarjeta = await obtenerCuenta(uid, datos.tarjeta)
            const origen = await obtenerCuenta(uid, datos.cuentaOrigen)
            batch.update(doc(db, "usuarios", uid, "cuentas", datos.tarjeta), {
                deuda: Math.max(0, Number(tarjeta?.deuda || 0) - Number(datos.monto))
            })
            batch.update(doc(db, "usuarios", uid, "cuentas", datos.cuentaOrigen), {
                saldoInicial: Number(origen?.saldoInicial || 0) - Number(datos.monto)
            })
            break
        }

        case TIPOS_MOVIMIENTO.ERROR: {
            const cuenta = await obtenerCuenta(uid, datos.cuenta)
            if (datos.operacion === "sumar") {
                batch.update(doc(db, "usuarios", uid, "cuentas", datos.cuenta), {
                    saldoInicial: Number(cuenta?.saldoInicial || 0) + Number(datos.monto)
                })
            } else if (datos.operacion === "restar") {
                batch.update(doc(db, "usuarios", uid, "cuentas", datos.cuenta), {
                    saldoInicial: Number(cuenta?.saldoInicial || 0) - Number(datos.monto)
                })
            }
            break
        }

        default:
            console.warn(`Tipo de movimiento sin actualización de saldo: ${tipo}`)
    }
}

async function _revertirSaldosBatch(batch, uid, tipo, datos) {
    switch (tipo) {
        case TIPOS_MOVIMIENTO.INGRESO: {
            const cuenta = await obtenerCuenta(uid, datos.cuenta)
            batch.update(doc(db, "usuarios", uid, "cuentas", datos.cuenta), {
                saldoInicial: Number(cuenta?.saldoInicial || 0) - Number(datos.monto)
            })
            break
        }

        case TIPOS_MOVIMIENTO.GASTO: {
            const cuenta = await obtenerCuenta(uid, datos.cuenta)
            if (cuenta?.tipo === "credito") {
                batch.update(doc(db, "usuarios", uid, "cuentas", datos.cuenta), {
                    deuda: Math.max(0, Number(cuenta?.deuda || 0) - Number(datos.monto))
                })
            } else {
                batch.update(doc(db, "usuarios", uid, "cuentas", datos.cuenta), {
                    saldoInicial: Number(cuenta?.saldoInicial || 0) + Number(datos.monto)
                })
            }
            break
        }

        case TIPOS_MOVIMIENTO.TRANSFERENCIA: {
            const { origen, destino } = montosDeTransferencia(datos)
            const cOrigen = await obtenerCuenta(uid, datos.cuentaOrigen)
            const cDestino = await obtenerCuenta(uid, datos.cuentaDestino)
            batch.update(doc(db, "usuarios", uid, "cuentas", datos.cuentaOrigen), {
                saldoInicial: Number(cOrigen?.saldoInicial || 0) + origen
            })
            batch.update(doc(db, "usuarios", uid, "cuentas", datos.cuentaDestino), {
                saldoInicial: Number(cDestino?.saldoInicial || 0) - destino
            })
            break
        }

        case TIPOS_MOVIMIENTO.CAMBIO_DIVISA: {
            const cOrigen = await obtenerCuenta(uid, datos.cuentaOrigen)
            const cDestino = await obtenerCuenta(uid, datos.cuentaDestino)
            batch.update(doc(db, "usuarios", uid, "cuentas", datos.cuentaOrigen), {
                saldoInicial: Number(cOrigen?.saldoInicial || 0) + Number(datos.montoOrigen)
            })
            batch.update(doc(db, "usuarios", uid, "cuentas", datos.cuentaDestino), {
                saldoInicial: Number(cDestino?.saldoInicial || 0) - Number(datos.montoDestino)
            })
            break
        }

        case TIPOS_MOVIMIENTO.COMPRA_ACTIVO:
        case TIPOS_MOVIMIENTO.P2P_COMPRA: {
            if (tipo === TIPOS_MOVIMIENTO.COMPRA_ACTIVO && !datos.cuenta) break
            const total = (Number(datos.cantidad) * Number(datos.precio)) + (Number(datos.comision) || 0)
            const cuenta = await obtenerCuenta(uid, datos.cuenta)
            if (cuenta?.tipo === "credito") {
                batch.update(doc(db, "usuarios", uid, "cuentas", datos.cuenta), {
                    deuda: Math.max(0, Number(cuenta?.deuda || 0) - total)
                })
            } else {
                batch.update(doc(db, "usuarios", uid, "cuentas", datos.cuenta), {
                    saldoInicial: Number(cuenta?.saldoInicial || 0) + total
                })
            }
            break
        }

        case TIPOS_MOVIMIENTO.VENTA_ACTIVO:
        case TIPOS_MOVIMIENTO.P2P_VENTA: {
            if (tipo === TIPOS_MOVIMIENTO.VENTA_ACTIVO && !datos.cuenta) break
            const total = (Number(datos.cantidad) * Number(datos.precio)) - (Number(datos.comision) || 0)
            const cuenta = await obtenerCuenta(uid, datos.cuenta)
            batch.update(doc(db, "usuarios", uid, "cuentas", datos.cuenta), {
                saldoInicial: Number(cuenta?.saldoInicial || 0) - total
            })
            break
        }

        case TIPOS_MOVIMIENTO.COMPRA_TARJETA: {
            const cuenta = await obtenerCuenta(uid, datos.cuenta)
            batch.update(doc(db, "usuarios", uid, "cuentas", datos.cuenta), {
                deuda: Math.max(0, Number(cuenta?.deuda || 0) - Number(datos.monto))
            })
            break
        }

        case TIPOS_MOVIMIENTO.PAGO_TARJETA: {
            const tarjeta = await obtenerCuenta(uid, datos.tarjeta)
            const origen = await obtenerCuenta(uid, datos.cuentaOrigen)
            batch.update(doc(db, "usuarios", uid, "cuentas", datos.tarjeta), {
                deuda: Math.max(0, Number(tarjeta?.deuda || 0) + Number(datos.monto))
            })
            batch.update(doc(db, "usuarios", uid, "cuentas", datos.cuentaOrigen), {
                saldoInicial: Number(origen?.saldoInicial || 0) + Number(datos.monto)
            })
            break
        }

        case TIPOS_MOVIMIENTO.ERROR: {
            const cuenta = await obtenerCuenta(uid, datos.cuenta)
            if (datos.operacion === "sumar") {
                batch.update(doc(db, "usuarios", uid, "cuentas", datos.cuenta), {
                    saldoInicial: Number(cuenta?.saldoInicial || 0) - Number(datos.monto)
                })
            } else if (datos.operacion === "restar") {
                batch.update(doc(db, "usuarios", uid, "cuentas", datos.cuenta), {
                    saldoInicial: Number(cuenta?.saldoInicial || 0) + Number(datos.monto)
                })
            }
            break
        }

        default:
            break
    }
}

/**
 * Calcula los cambios de saldo/deuda para un tipo de movimiento.
 * @param {string} tipo - Tipo de movimiento
 * @param {Object} datos - Datos del movimiento
 * @returns {Array<{cuentaId, campo, delta}>} Array de cambios a aplicar
 */
function calcularCambiosSaldo(tipo, datos) {
    const cambios = []
    switch (tipo) {
        case TIPOS_MOVIMIENTO.INGRESO:
            cambios.push({ cuentaId: datos.cuenta, campo: "saldoInicial", delta: Number(datos.monto) })
            break
        case TIPOS_MOVIMIENTO.GASTO: {
            const cuenta = datos.tipo === "credito" ? "deuda" : "saldoInicial"
            const delta = datos.tipo === "credito" ? Number(datos.monto) : -Number(datos.monto)
            cambios.push({ cuentaId: datos.cuenta, campo: cuenta, delta })
            break
        }
        case TIPOS_MOVIMIENTO.TRANSFERENCIA: {
            const { origen, destino } = montosDeTransferencia(datos)
            cambios.push({ cuentaId: datos.cuentaOrigen, campo: "saldoInicial", delta: -origen })
            cambios.push({ cuentaId: datos.cuentaDestino, campo: "saldoInicial", delta: destino })
            break
        }
        case TIPOS_MOVIMIENTO.CAMBIO_DIVISA:
            cambios.push({ cuentaId: datos.cuentaOrigen, campo: "saldoInicial", delta: -Number(datos.montoOrigen) })
            cambios.push({ cuentaId: datos.cuentaDestino, campo: "saldoInicial", delta: Number(datos.montoDestino) })
            break
        case TIPOS_MOVIMIENTO.COMPRA_ACTIVO:
        case TIPOS_MOVIMIENTO.P2P_COMPRA: {
            if (!datos.cuenta) break
            const total = (Number(datos.cantidad) * Number(datos.precio)) + (Number(datos.comision) || 0)
            const campo = datos.tipo === "credito" ? "deuda" : "saldoInicial"
            const delta = datos.tipo === "credito" ? total : -total
            cambios.push({ cuentaId: datos.cuenta, campo, delta })
            break
        }
        case TIPOS_MOVIMIENTO.VENTA_ACTIVO:
        case TIPOS_MOVIMIENTO.P2P_VENTA: {
            if (!datos.cuenta) break
            const total = (Number(datos.cantidad) * Number(datos.precio)) - (Number(datos.comision) || 0)
            cambios.push({ cuentaId: datos.cuenta, campo: "saldoInicial", delta: total })
            break
        }
        case TIPOS_MOVIMIENTO.COMPRA_TARJETA:
            cambios.push({ cuentaId: datos.cuenta, campo: "deuda", delta: Number(datos.monto) })
            break
        case TIPOS_MOVIMIENTO.PAGO_TARJETA:
            cambios.push({ cuentaId: datos.tarjeta, campo: "deuda", delta: -Number(datos.monto) })
            cambios.push({ cuentaId: datos.cuentaOrigen, campo: "saldoInicial", delta: -Number(datos.monto) })
            break
        case TIPOS_MOVIMIENTO.ERROR:
            const delta = datos.operacion === "sumar" ? Number(datos.monto) : -Number(datos.monto)
            cambios.push({ cuentaId: datos.cuenta, campo: "saldoInicial", delta })
            break
    }
    return cambios
}

// ============================================
// REGISTRAR MOVIMIENTO
// ============================================

export async function registrarMovimiento(uid, tipo, datos) {
    const tipoUpper = tipo.toUpperCase()
    const tipoValido = Object.values(TIPOS_MOVIMIENTO).find(
        t => t.toUpperCase() === tipoUpper
    )

    if (!tipoValido) {
        throw new Error(`Tipo de movimiento inválido: ${tipo}`)
    }

    const tipoFinal = tipoValido
    const config = CONFIG_MOVIMIENTOS[tipoFinal]

    if (!config) {
        throw new Error(`Configuración no encontrada para: ${tipoFinal}`)
    }

    const camposFaltantes = config.camposObligatorios.filter(campo => {
        return datos[campo] === undefined || datos[campo] === null || datos[campo] === ""
    })

    if (camposFaltantes.length > 0) {
        throw new Error(`Campos obligatorios faltantes: ${camposFaltantes.join(", ")}`)
    }

    normalizarFechaFutura(datos)

    // Precio automático para movimientos de activo (compra/venta/P2P)
    // El precio escrito por el usuario manda; solo se obtiene automáticamente
    // si no se proveyó uno válido.
    if (esMovimientoDeActivo(tipoFinal) && datos.activo && !(datos.precio > 0)) {
        datos.precio = await _obtenerPrecioAutomatico(uid, datos.activo)
    }

    // Los pagos de tarjeta se limitan a la deuda pendiente: si el monto la
    // supera, solo se registra lo necesario para pagarla por completo.
    await ajustarPagoDeTarjeta(uid, tipoFinal, datos)
    await validarTransferencia(uid, tipoFinal, datos)

    // 1. Crear movimiento SIN saldos en batch local
    const batch = writeBatch(db)
    const refMovimiento = doc(collection(db, "usuarios", uid, "movimientos"))
    batch.set(refMovimiento, {
        tipo: tipoFinal,
        ...datos,
        fechaRegistro: serverTimestamp()
    })
    await batch.commit()

    const movimientoId = refMovimiento.id

    try {
        // 2. Calcular cambios de saldo y aplicar vía callable transaccional
        const cambiosSaldo = calcularCambiosSaldo(tipoFinal, datos)
        if (cambiosSaldo.length > 0) {
            await aplicarCambioSaldoConLock(uid, cambiosSaldo)
        }

        // 3. Invalidar caches
        cacheCapa.invalidar(uid, "cuentas")
        cacheCapa.invalidar(uid, "movimientos")
    } catch (error) {
        // Compensación: eliminar movimiento si falló actualización de saldos
        await deleteDoc(refMovimiento)
        cacheCapa.invalidar(uid, "movimientos")
        throw error
    }

    const movimiento = { id: movimientoId, tipo: tipoFinal, ...datos }

    // 2b. Si un movimiento cambió la deuda de una tarjeta, avisar al cruzar un umbral.
    await evaluarCreditosYNotificar(uid)

    // 3. Actualizar posición si es compra/venta de activo.
    if (esMovimientoDeActivo(tipoFinal)) {
        try {
            await aplicarPosicion(uid, tipoFinal, datos)
            console.info(`[INFO] Posición actualizada para activo: ${datos.activo}`)
        } catch (error) {
            console.error("[ERROR] Error actualizando posición:", error)
            throw new Error(
                `El movimiento se guardó, pero no se pudo actualizar la posición de "${datos.activo}": ${error.message}`
            )
        }
    }

    notificarMovimientosActualizados()

    // Evento de analytics: movimiento creado (sin montos ni datos personales).
    try {
        const { rastrearEvento } = await import("./AnalyticsServicio.js")
        rastrearEvento("movimiento_creado", { tipo: tipoFinal })
    } catch {
        // Silencioso: Analytics no bloquea la lógica de negocio.
    }

    return movimiento
}

// ============================================
// SUBCUENTAS CRIPTO EN EXCHANGES
// ============================================
// Un exchange funciona así: la cuenta nace en USDT y cada criptomoneda que se
// compra crea una pestaña propia. Aquí "pestaña" es una subcuenta real con
// `moneda` = símbolo (BTC, ETH...) que guarda SU cantidad. La cuenta sigue en
// USDT, sin tocar su saldo ni su número/CCI/vigencia; las pestañas se ven como
// pills en el panel de la cuenta y no son patrimoniales (la posición se valora
// por separado). El movimiento de efectivo (idr la cantidad x precio al saldo
// USDT) lo hace actualizarSaldos como siempre.

// ¿Qué se cuenta como cripto? Todo símbolo que no sea una de las tres divisas
// base: el modelo del exchange no tiene por qué conocer cada token de antemano.
function esCriptoParaExchange(simbolo) {
    return !["PEN", "USD", "USDT"].includes(simbolo)
}

async function sincronizarSubcuentaExchange(uid, tipo, datos) {
    if (!datos?.cuenta || !datos?.activo) return
    const esCompra = tipo === TIPOS_MOVIMIENTO.COMPRA_ACTIVO || tipo === TIPOS_MOVIMIENTO.P2P_COMPRA
    const esVenta = tipo === TIPOS_MOVIMIENTO.VENTA_ACTIVO || tipo === TIPOS_MOVIMIENTO.P2P_VENTA
    if (!esCompra && !esVenta) return

    const simbolo = String(datos.activo).trim().toUpperCase()
    if (!esCriptoParaExchange(simbolo)) return

    const cuenta = await obtenerCuenta(uid, datos.cuenta)
    if (!cuenta || cuenta.tipo !== "exchange") return

    const cantidad = Number(datos.cantidad) || 0
    if (cantidad <= 0) return

    const hermanas = (await obtenerCuentas(uid)).filter(c => c.padreId === cuenta.id)
    const pestana = hermanas.find(c => (c.moneda || "").toUpperCase() === simbolo)

    if (pestana) {
        const delta = esCompra ? cantidad : -cantidad
        await actualizarCuenta(uid, pestana.id, {
            saldoInicial: Math.max(0, (pestana.saldoInicial || 0) + delta)
        })
        return
    }

    // No hay pestaña para esa cripto: se crea al comprar. Una venta sin
    // pestaña previa no tiene sentido y no crea nada.
    if (esVenta) return
    await crearSubcuentaConLock(uid, cuenta.id, {
        tipo: "exchange",
        moneda: simbolo,
        saldoInicial: cantidad,
        estado: "activa",
        esPatrimonio: false,
        orden: (cuenta.orden ?? 0) + hermanas.length + 1
    })
}

/**
 * Aplica el efecto de un movimiento de activo a la posición.
 * Se reutiliza tras crear, al revertir y al volver a aplicar en ediciones.
 */
async function aplicarPosicion(uid, tipo, datos) {
    // Las pestañas cripto de un exchange se crean/actualizan junto a la
    // posición; revertirPosicion la llama con el tipo inverso y deshace.
    await sincronizarSubcuentaExchange(uid, tipo, datos)
    const { actualizarPosicionPorMovimiento } = await import("./PosicionServicio.js")
    await actualizarPosicionPorMovimiento(uid, {
        tipo,
        activo: datos.activo,
        cuenta: datos.cuenta,
        cantidad: datos.cantidad,
        precio: datos.precio,
        comision: datos.comision || 0,
        divisa: datos.divisa
    })
}

/**
 * Revierte el efecto de un movimiento de activo (compra ↔ venta).
 */
async function revertirPosicion(uid, m) {
    if (!esMovimientoDeActivo(m.tipo)) return

    const tipoInverso = {
        [TIPOS_MOVIMIENTO.COMPRA_ACTIVO]: TIPOS_MOVIMIENTO.VENTA_ACTIVO,
        [TIPOS_MOVIMIENTO.VENTA_ACTIVO]: TIPOS_MOVIMIENTO.COMPRA_ACTIVO,
        [TIPOS_MOVIMIENTO.P2P_COMPRA]: TIPOS_MOVIMIENTO.P2P_VENTA,
        [TIPOS_MOVIMIENTO.P2P_VENTA]: TIPOS_MOVIMIENTO.P2P_COMPRA
    }[m.tipo]

    await aplicarPosicion(uid, tipoInverso, {
        activo: m.activo,
        cuenta: m.cuenta,
        cantidad: Math.abs(m.cantidad || 0),
        precio: m.precio,
        comision: 0,
        divisa: m.divisa
    })
}

// ============================================
// ACTUALIZAR MOVIMIENTO
// ============================================
// Revierte el efecto del movimiento original (saldos + posición) y aplica
// el del nuevo. NO reescribe fechaRegistro (se mantiene la creación).

export async function actualizarMovimiento(uid, movimientoId, movimientoOriginal, tipo, datos) {
    const tipoUpper = tipo.toUpperCase()
    const tipoFinal = Object.values(TIPOS_MOVIMIENTO).find(
        t => t.toUpperCase() === tipoUpper
    )

    if (!tipoFinal) {
        throw new Error(`Tipo de movimiento inválido: ${tipo}`)
    }

    const config = CONFIG_MOVIMIENTOS[tipoFinal]
    if (!config) {
        throw new Error(`Configuración no encontrada para: ${tipoFinal}`)
    }

    const camposFaltantes = config.camposObligatorios.filter(campo => {
        return datos[campo] === undefined || datos[campo] === null || datos[campo] === ""
    })

    if (camposFaltantes.length > 0) {
        throw new Error(`Campos obligatorios faltantes: ${camposFaltantes.join(", ")}`)
    }

    normalizarFechaFutura(datos)

    // Precio automático para movimientos de activo (compra/venta/P2P)
    // - Activo cambiado y sin precio del usuario: obtener del activo.
    // - Activo sin cambios y sin precio del usuario: conservar el original.
    // - Precio del usuario (válido): respetarlo siempre.
    if (esMovimientoDeActivo(tipoFinal) && datos.activo) {
        const activoCambio = datos.activo !== movimientoOriginal.activo
        const precioUsuario = Number.isFinite(datos.precio) && datos.precio > 0
        if (activoCambio && !precioUsuario) {
            datos.precio = await _obtenerPrecioAutomatico(uid, datos.activo)
        } else if (!activoCambio && !precioUsuario) {
            datos.precio = movimientoOriginal.precio
        }
    }

    await ajustarPagoDeTarjeta(uid, tipoFinal, datos, movimientoOriginal)
    await validarTransferencia(uid, tipoFinal, datos)

    const metaVinculada = await resolverMetaDeMovimiento(uid, movimientoOriginal)

    // Calcular deltas: revertir original + aplicar nuevo
    const cambiosRevertir = calcularCambiosSaldo(movimientoOriginal.tipo, movimientoOriginal).map(c => ({
        ...c, delta: -c.delta
    }))
    const cambiosAplicar = calcularCambiosSaldo(tipoFinal, datos)
    const todosCambios = [...cambiosRevertir, ...cambiosAplicar]

    // Aplicar cambios de saldo vía callable transaccional
    if (todosCambios.length > 0) {
        await aplicarCambioSaldoConLock(uid, todosCambios)
    }

    // Actualizar documento del movimiento
    // updateDoc lanza "No document to update" sobre un documento inexistente:
    // se verifica primero para fallar con un error claro y nunca crear un
    // movimiento que no debiera existir (no se usa setDoc({merge:true})).
    const refMovimiento = doc(db, "usuarios", uid, "movimientos", movimientoId)
    const snapMovimiento = await getDoc(refMovimiento)
    if (!snapMovimiento.exists()) {
        throw new Error(`El movimiento "${movimientoId}" ya no existe`)
    }
    await updateDoc(refMovimiento, {
        tipo: tipoFinal,
        ...datos,
        ...(metaVinculada ? { metaId: metaVinculada.id } : {})
    })

    // Fuera del batch: posición y metas (no tocan dinero de cuentas).
    if (esMovimientoDeActivo(tipoFinal)) {
        await aplicarPosicion(uid, tipoFinal, datos)
    }
    if (metaVinculada) {
        await aplicarAporteMeta(uid, metaVinculada.id, Math.abs(datos.monto || 0))
    }

    // 2b. El resultado final puede haber cruzado (o dejado de cruzar) un umbral.
    await evaluarCreditosYNotificar(uid)

    cacheCapa.parchear(uid, "movimientos", lista =>
        lista.map(m => (m.id === movimientoId ? { ...m, tipo: tipoFinal, ...datos } : m))
    )

    notificarActualizacionMetas()
    notificarMovimientosActualizados()

    return true
}

// ============================================
// ELIMINAR MOVIMIENTO
// ============================================
// Revierte el efecto del movimiento (saldos + posición) y borra el doc.

export async function eliminarMovimiento(uid, m) {
    // Calcular cambios de saldo inversos
    const cambiosRevertir = calcularCambiosSaldo(m.tipo, m).map(c => ({
        ...c, delta: -c.delta
    }))

    // Aplicar cambios de saldo vía callable transaccional
    if (cambiosRevertir.length > 0) {
        await aplicarCambioSaldoConLock(uid, cambiosRevertir)
    }

    // Borrar documento del movimiento
    await deleteDoc(doc(db, "usuarios", uid, "movimientos", m.id))
    // Invalidar la caché de movimientos para que cargarMovimientos() re-lea de
    // Firestore y el movimiento deje de aparecer en la interfaz. Sin esto, la
    // caché caliente conserva el documento borrado y parece que no se eliminó.
    cacheCapa.invalidar(uid, "movimientos")

    await revertirPosicion(uid, m)
    await revertirAporteMeta(uid, m)
    await evaluarCreditosYNotificar(uid)
    notificarActualizacionMetas()
    notificarMovimientosActualizados()
    return true
}

// ============================================
// RESTAURAR MOVIMIENTO (deshacer eliminación)
// ============================================
// Reaplica el efecto del movimiento (saldos + posición + aporte a meta)
// y recrea el documento con su id y fecha originales.

export async function restaurarMovimiento(uid, m) {
    if (!m?.id) return false

    await actualizarSaldos(uid, m.tipo, m)
    await evaluarCreditosYNotificar(uid)
    if (esMovimientoDeActivo(m.tipo)) {
        await aplicarPosicion(uid, m.tipo, m)
    }
    const meta = await resolverMetaDeMovimiento(uid, m)
    if (meta) {
        await aplicarAporteMeta(uid, meta.id, Math.abs(m.monto || 0))
    }

    await restaurarDocumento(uid, "movimientos", m.id, m)

    notificarActualizacionMetas()
    notificarMovimientosActualizados()
    return true
}

// ============================================
// VÍNCULO CON METAS DE AHORRO
// ============================================
// Un gasto creado por "Aportar a meta" guarda `metaId`. Al eliminar o editar
// ese movimiento se ajusta el monto actual de la meta para que el fondo y el
// total aportado reflejen el nuevo estado de la cuenta.
//
// Los movimientos de aporte creados antes de que existiera el vínculo explícito
// (sin `metaId`) se resuelven por su concepto "Aporte a meta: {nombre}" cuando
// ese nombre coincide con una única meta.

async function resolverMetaDeMovimiento(uid, m) {
    if (m?.metaId) {
        try {
            const meta = await obtenerMeta(uid, m.metaId)
            if (meta) return meta
        } catch {
            // La meta pudo haber sido borrada; intentar el fallback por nombre.
        }
    }

    const nombre = nombreMetaDesdeConcepto(m?.concepto)
    if (!nombre) return null

    try {
        const metas = await obtenerMetas(uid)
        const coincidencias = metas.filter(meta =>
            (meta.nombre || "").trim().toLowerCase() === nombre
        )
        return coincidencias.length === 1 ? coincidencias[0] : null
    } catch {
        return null
    }
}

function nombreMetaDesdeConcepto(concepto) {
    const prefijo = "aporte a meta: "
    const texto = String(concepto || "").trim().toLowerCase()
    if (!texto.startsWith(prefijo)) return null
    const nombre = String(concepto).trim().slice(prefijo.length).trim()
    return nombre ? nombre.toLowerCase() : null
}

async function revertirAporteMeta(uid, m) {
    const meta = await resolverMetaDeMovimiento(uid, m)
    if (!meta) return
    await revertirAporteMetaDeMeta(uid, meta, Math.abs(m.monto || 0))
}

async function revertirAporteMetaDeMeta(uid, meta, monto) {
    if (!meta || !monto || monto <= 0) return
    await actualizarMeta(uid, meta.id, {
        montoActual: Math.max(0, (meta.montoActual || 0) - monto)
    })
}

async function aplicarAporteMeta(uid, metaId, monto) {
    if (!metaId || !monto || monto <= 0) return

    const meta = await obtenerMeta(uid, metaId)
    if (!meta) return

    await actualizarMeta(uid, metaId, {
        montoActual: (meta.montoActual || 0) + monto
    })
}

// Cuando un movimiento vinculado a una meta cambia, las vistas abiertas de
// metas (dashboard y modal) deben refrescar sus datos.
function notificarActualizacionMetas() {
    try {
        window.dispatchEvent(new CustomEvent("metas-actualizadas"))
    } catch {
        // Entorno sin window (p.ej. tests): el evento se ignora.
    }
}

// Cuando cualquier movimiento cambia (crear/editar/eliminar/restaurar), las
// páginas abiertas (cuentas, dashboard) deben refrescar sus datos.
export function notificarMovimientosActualizados() {
    try {
        window.dispatchEvent(new CustomEvent("movimientos-actualizados"))
    } catch {
        // Entorno sin window (p.ej. tests): el evento se ignora.
    }
}

/**
 * Limita el monto de un pago de tarjeta a la deuda pendiente. Si el pago
 * supera la deuda, solo se registra lo necesario para pagarla por completo
 * y se avisa al usuario. Si la tarjeta no tiene deuda, el pago se rechaza.
 */
async function ajustarPagoDeTarjeta(uid, tipo, datos, movimientoOriginal = null) {
    if (tipo !== TIPOS_MOVIMIENTO.PAGO_TARJETA) return datos

    const tarjeta = datos?.tarjeta ? await obtenerCuenta(uid, datos.tarjeta) : null
    const origen = datos?.cuentaOrigen ? await obtenerCuenta(uid, datos.cuentaOrigen) : null
    if (!tarjeta) throw new Error("No se encontró la tarjeta a pagar")
    if (!origen) throw new Error("No se encontró la cuenta de origen")
    if (origen.tipo === "credito") throw new Error("Una tarjeta de crédito no puede ser origen de un pago de tarjeta")
    if ((origen.moneda || "pen").toLowerCase() !== (tarjeta.moneda || "pen").toLowerCase()) {
        throw new Error("La cuenta de origen debe usar la misma divisa que la tarjeta")
    }

    const montoSolicitado = Number(datos.monto) || 0
    if (montoSolicitado <= 0) throw new Error("El monto del pago debe ser mayor a cero")

    let deudaMaxima = Math.max(0, Number(tarjeta.deuda) || 0)
    if (
        movimientoOriginal?.tipo === TIPOS_MOVIMIENTO.PAGO_TARJETA &&
        movimientoOriginal.tarjeta === datos.tarjeta
    ) {
        deudaMaxima += Math.max(0, Number(movimientoOriginal.monto) || 0)
    }

    if (deudaMaxima <= 0) throw new Error(`"${tarjeta.nombre}" no tiene deuda pendiente`)

    if (montoSolicitado > deudaMaxima) {
        datos.monto = deudaMaxima
        mostrarNotificacion(
            "info",
            `El pago superaba la deuda de "${tarjeta.nombre}". Solo se registró ${deudaMaxima.toFixed(2)}.`
        )
    }

    return datos
}

/**
 * Una transferencia tiene dos formas:
 *
 *  - Origen y destino comparten divisa: se mueve `monto` en los dos lados.
 *  - Origen y destino usan divisas distintas: se mueven `montoOrigen` y
 *    `montoDestino`, con `tasa` como dato informativo (DEUDA-002/002b). Así se
 *    puede cruzar divisas sin el salto silencioso de nominal que denunciaba
 *    DEUDA-002: 100 USD salen y entran, por ejemplo, 375 PEN.
 *
 * No se convierte con `convertirMonto` a propósito: la app tiene un único tipo
 * de cambio global (PEN/USD) y no uno por par, así que la tasa aplicada es la
 * que el usuario deja escrita en el movimiento y puede revisar.
 *
 * Valida además que ninguna de las dos cuentas sea una tarjeta de crédito
 * (BUG-028): una tarjeta no tiene saldo que mover.
 *
 * Solo se valida al crear y al editar, nunca al revertir: los movimientos
 * heredados que ya están corruptos deben poder borrarse y deshacerse.
 */
async function validarTransferencia(uid, tipo, datos) {
    if (tipo !== TIPOS_MOVIMIENTO.TRANSFERENCIA) return datos

    const origen = datos?.cuentaOrigen ? await obtenerCuenta(uid, datos.cuentaOrigen) : null
    const destino = datos?.cuentaDestino ? await obtenerCuenta(uid, datos.cuentaDestino) : null
    if (!origen) throw new Error("No se encontró la cuenta de origen")
    if (!destino) throw new Error("No se encontró la cuenta de destino")

    // Una tarjeta de crédito no tiene saldo que mover: su deuda vive en
    // `deuda`, y una transferencia terminaría restando o sumando a
    // `saldoInicial`, un campo que las tarjetas no usan para nada. El efecto
    // es un `saldoInicial` basura, invisible salvo que alguien lo mire. El
    // formulario ya no ofrece tarjetas (BUG-028); esto es la misma regla en
    // la única capa donde no se puede confiar en el cliente.
    if (destino.tipo === "credito") {
        throw new Error(
            `"${destino.nombre}" es una tarjeta de crédito y no admite transferencias. ` +
            `Para pagar su deuda usa "Pago de tarjeta", y para gastar con ella, "Gasto".`
        )
    }
    if (origen.tipo === "credito") {
        throw new Error(
            `"${origen.nombre}" es una tarjeta de crédito y no tiene saldo del que transferir. ` +
            `Para pagar su deuda usa "Pago de tarjeta".`
        )
    }

    const monedaOrigen = (origen.moneda || "pen").toLowerCase()
    const monedaDestino = (destino.moneda || "pen").toLowerCase()

    if (monedaOrigen === monedaDestino) {
        const monto = Number(datos.monto) || 0
        if (monto <= 0) throw new Error("El monto de la transferencia debe ser mayor a cero")
        delete datos.montoOrigen
        delete datos.montoDestino
        delete datos.tasa
        return datos
    }

    const montoOrigen = Number(datos.montoOrigen) || 0
    const montoDestino = Number(datos.montoDestino) || 0
    if (montoOrigen <= 0) throw new Error('Para transferir entre divisas, indica el monto de origen')
    if (montoDestino <= 0) throw new Error('Para transferir entre divisas, indica el monto de destino')

    const tasa = Number(datos.tasa) || 0
    datos.tasa = tasa > 0 ? tasa : Number((montoOrigen / montoDestino).toFixed(6))
    delete datos.monto
    return datos
}

function esMovimientoDeActivo(tipo) {
    return (
        tipo === TIPOS_MOVIMIENTO.COMPRA_ACTIVO ||
        tipo === TIPOS_MOVIMIENTO.VENTA_ACTIVO ||
        tipo === TIPOS_MOVIMIENTO.P2P_COMPRA ||
        tipo === TIPOS_MOVIMIENTO.P2P_VENTA
    )
}

// ============================================
// ACTUALIZAR SALDOS SEGÚN TIPO
// ============================================

/**
 * Devuelve cuánto mueve la transferencia de cada lado. Las transferencias
 * nuevas entre divisas traen `montoOrigen`/`montoDestino`; las normales y las
 * heredadas, un único `monto` que aplica a los dos lados.
 */
function montosDeTransferencia(datos) {
    const origen = Number(datos?.montoOrigen)
    const destino = Number(datos?.montoDestino)
    if (Number.isFinite(origen) && origen > 0 && Number.isFinite(destino) && destino > 0) {
        return { origen, destino }
    }
    const monto = Number(datos?.monto) || 0
    return { origen: monto, destino: monto }
}

async function actualizarSaldos(uid, tipo, datos) {
    switch (tipo) {
        case TIPOS_MOVIMIENTO.INGRESO:
            await actualizarSaldoCuenta(uid, datos.cuenta, datos.monto, "sumar")
            break

        case TIPOS_MOVIMIENTO.GASTO: {
            const cuenta = await obtenerCuenta(uid, datos.cuenta)
            if (cuenta?.tipo === "credito") {
                // Comprar con una tarjeta de crédito es un gasto que
                // aumenta su deuda (no mueve saldoInicial).
                await actualizarDeudaTarjeta(uid, datos.cuenta, datos.monto, "aumentar")
            } else {
                await actualizarSaldoCuenta(uid, datos.cuenta, datos.monto, "restar")
            }
            break
        }

        case TIPOS_MOVIMIENTO.TRANSFERENCIA: {
            const { origen, destino } = montosDeTransferencia(datos)
            await actualizarSaldoCuenta(uid, datos.cuentaOrigen, origen, "restar")
            await actualizarSaldoCuenta(uid, datos.cuentaDestino, destino, "sumar")
            break
        }

        case TIPOS_MOVIMIENTO.CAMBIO_DIVISA:
            await actualizarSaldoCuenta(uid, datos.cuentaOrigen, datos.montoOrigen, "restar")
            await actualizarSaldoCuenta(uid, datos.cuentaDestino, datos.montoDestino, "sumar")
            break

        case TIPOS_MOVIMIENTO.COMPRA_ACTIVO: {
            // La cuenta es opcional (una compra puede no salir de ninguna
            // cuenta: un regalo, una aportación). Sin cuenta solo se registra
            // la posición, sin tocar saldos.
            if (!datos.cuenta) break
            const totalCompra = (datos.cantidad * datos.precio) + (datos.comision || 0)
            const cuenta = await obtenerCuenta(uid, datos.cuenta)
            if (cuenta?.tipo === "credito") await actualizarDeudaTarjeta(uid, datos.cuenta, totalCompra, "aumentar")
            else await actualizarSaldoCuenta(uid, datos.cuenta, totalCompra, "restar")
            break
        }

        case TIPOS_MOVIMIENTO.VENTA_ACTIVO: {
            // ✅ Comisión descontada del saldo recibido
            if (!datos.cuenta) break
            const totalVenta = (datos.cantidad * datos.precio) - (datos.comision || 0)
            await actualizarSaldoCuenta(uid, datos.cuenta, totalVenta, "sumar")
            break
        }

        case TIPOS_MOVIMIENTO.P2P_COMPRA: {
            const totalP2PCompra = (datos.cantidad * datos.precio) + (datos.comision || 0)
            const cuenta = await obtenerCuenta(uid, datos.cuenta)
            if (cuenta?.tipo === "credito") await actualizarDeudaTarjeta(uid, datos.cuenta, totalP2PCompra, "aumentar")
            else await actualizarSaldoCuenta(uid, datos.cuenta, totalP2PCompra, "restar")
            break
        }

        case TIPOS_MOVIMIENTO.P2P_VENTA: {
            const totalP2PVenta = (datos.cantidad * datos.precio) - (datos.comision || 0)
            await actualizarSaldoCuenta(uid, datos.cuenta, totalP2PVenta, "sumar")
            break
        }

        case TIPOS_MOVIMIENTO.COMPRA_TARJETA:
            await actualizarDeudaTarjeta(uid, datos.cuenta, datos.monto, "aumentar")
            break

        case TIPOS_MOVIMIENTO.PAGO_TARJETA:
            await actualizarDeudaTarjeta(uid, datos.tarjeta, datos.monto, "reducir")
            await actualizarSaldoCuenta(uid, datos.cuentaOrigen, datos.monto, "restar")
            break

        case TIPOS_MOVIMIENTO.ERROR:
            if (datos.operacion === "sumar") {
                await actualizarSaldoCuenta(uid, datos.cuenta, datos.monto, "sumar")
            } else if (datos.operacion === "restar") {
                await actualizarSaldoCuenta(uid, datos.cuenta, datos.monto, "restar")
            }
            break

        default:
            console.warn(`Tipo de movimiento sin actualización de saldo: ${tipo}`)
    }
}

// ============================================
// ACTUALIZAR SALDO DE UNA CUENTA
// ============================================

async function actualizarSaldoCuenta(uid, cuentaId, monto, operacion) {
    if (!cuentaId) {
        console.warn("No se proporcionó cuentaId para actualizar saldo")
        return
    }

    try {
        const cuenta = await obtenerCuenta(uid, cuentaId)
        if (!cuenta) {
            console.warn(`Cuenta no encontrada: ${cuentaId}`)
            return
        }

        const saldoActual = cuenta.saldoInicial || 0
        let nuevoSaldo

        switch (operacion) {
            case "sumar":
                nuevoSaldo = saldoActual + monto
                break
            case "restar":
                nuevoSaldo = saldoActual - monto
                break
            default:
                throw new Error(`Operación inválida: ${operacion}`)
        }

        // Se permite gastar más de lo que hay, pero se advierte con una
        // notificación en el momento en que el saldo pasa a negativo.
        if (cuenta.tipo !== "credito" && nuevoSaldo < 0) {
            console.warn(`Saldo negativo en cuenta ${cuenta.nombre}: ${nuevoSaldo}`)
            mostrarNotificacion(
                "warning",
                `El movimiento dejó la cuenta "${cuenta.nombre}" en saldo negativo (${nuevoSaldo.toFixed(2)}). Se registró igual.`
            )
        }

        await actualizarCuenta(uid, cuentaId, { saldoInicial: nuevoSaldo })
        console.info(`[INFO] Cuenta ${cuenta.nombre}: ${saldoActual} → ${nuevoSaldo}`)
    } catch (error) {
        console.error("Error actualizando saldo:", error)
        throw error
    }
}

// ============================================
// ACTUALIZAR DEUDA DE UNA TARJETA
// ============================================

async function actualizarDeudaTarjeta(uid, tarjetaId, monto, operacion) {
    if (!tarjetaId) {
        console.warn("No se proporcionó tarjetaId para actualizar deuda")
        return
    }

    try {
        const tarjeta = await obtenerCuenta(uid, tarjetaId)
        if (!tarjeta) {
            console.warn(`Tarjeta no encontrada: ${tarjetaId}`)
            return
        }

        if (tarjeta.tipo !== "credito") {
            console.warn(`La cuenta ${tarjetaId} no es una tarjeta de crédito`)
            return
        }

        const deudaActual = tarjeta.deuda || 0
        let nuevaDeuda

        switch (operacion) {
            case "aumentar":
                nuevaDeuda = deudaActual + monto
                break
            case "reducir":
                nuevaDeuda = Math.max(0, deudaActual - monto)
                break
            default:
                throw new Error(`Operación inválida: ${operacion}`)
        }

        await actualizarCuenta(uid, tarjetaId, { deuda: nuevaDeuda })
        console.info(`[INFO] Tarjeta ${tarjeta.nombre}: deuda ${deudaActual} → ${nuevaDeuda}`)
    } catch (error) {
        console.error("Error actualizando deuda:", error)
        throw error
    }
}

// ============================================
// ETIQUETADO MASIVO
// ============================================

/**
 * Aplica un set de etiquetas a varios movimientos en un solo batch. NO pasa
 * por actualizarMovimiento: tocar etiquetas no mueve saldos ni posiciones, y
 * revalidar todo el movimiento sería revisar de más. Parchea la caché de
 * movimientos igual que actualizarMovimientoDoc.
 *
 * cambios: [{ id, etiquetas }]
 */
export async function aplicarEtiquetasEnLote(uid, cambios) {
    if (!cambios.length) return
    const lote = writeBatch(db)
    for (const { id, etiquetas } of cambios) {
        lote.update(doc(db, "usuarios", uid, "movimientos", id), { etiquetas })
    }
    await lote.commit()
    cacheCapa.parchear(uid, "movimientos", lista =>
        lista.map(m => {
            const cambio = cambios.find(c => c.id === m.id)
            return cambio ? { ...m, etiquetas: cambio.etiquetas } : m
        })
    )
}