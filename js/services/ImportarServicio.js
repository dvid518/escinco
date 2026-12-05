import {
    addDoc,
    collection,
    doc,
    setDoc,
    serverTimestamp,
    importarNuevaFamiliaConLock
} from "../../firebase/firestore.js"
import {
    db,
    actualizarPreferencias
} from "../../firebase/firestore.js"
import { buscarActivoPorSimbolo, crearActivo } from "../repositories/ActivoRepositorio.js"
import { cacheCapa } from "../core/cache.js"

// ============================================
// IMPORTAR SERVICIO
// ============================================

// Versión mínima del formato aceptado (compatible hacia atrás con la 2.x).
// La 3.x agrega posiciones, trades, historial y preferencias; la 4.x agrega
// ordenes, estrategias y metas. Los respaldos antiguos se importan sin esos
// datos (los importadores son no-op cuando la sección falta).
const VERSION_MINIMA = [2, 0, 0]

/**
 * Convierte de vuelta a Date los campos que fueron exportados como
 * ISO string (ver ExportarServicio.serializarFechas).
 */
function deserializarFechas(valor, camposFecha = []) {
    if (Array.isArray(valor)) {
        return valor.map(v => deserializarFechas(v, camposFecha))
    }
    if (valor === null || typeof valor !== "object") {
        return valor
    }

    const resultado = {}
    for (const [clave, item] of Object.entries(valor)) {
        if (camposFecha.includes(clave)) {
            if (typeof item === "string" && !isNaN(Date.parse(item))) {
                resultado[clave] = new Date(item)
            } else if (
                item && typeof item === "object" &&
                typeof item.seconds === "number" && typeof item.nanoseconds === "number"
            ) {
                // Timestamp de Firestore como mapa plano ({seconds, nanoseconds}).
                resultado[clave] = new Date(item.seconds * 1000 + Math.round(item.nanoseconds / 1e6))
            } else {
                resultado[clave] = item
            }
        } else {
            resultado[clave] = item
        }
    }
    return resultado
}

/**
 * Importa un archivo .dvid en la cuenta del usuario.
 * Los datos se AGREGAN a los existentes (no se borra nada).
 *
 * @param {string} uid
 * @param {File} archivo
 * @returns {Promise<Object>} resumen con contadores y errores
 */
export async function importarDVID(uid, archivo) {
    try {
        console.info("[INFO] Importando .dvid...")

        const texto = await leerArchivo(archivo)
        const datos = JSON.parse(texto)

        if (datos.formato?.toLowerCase() !== "escinco") {
            throw new Error("El archivo no es un respaldo válido de escinco")
        }

        validarVersion(datos.version)

        console.info("[INFO] Datos a importar:", {
            formato: datos.formato,
            version: datos.version,
            cuentas: datos.cuentas?.length || 0,
            movimientos: datos.movimientos?.length || 0,
            activos: datos.activos?.length || 0,
            pendientes: datos.pendientes?.length || 0,
            posiciones: datos.posiciones?.length || 0,
            trades: datos.trades?.length || 0,
            ordenes: datos.ordenes?.length || 0,
            estrategias: datos.estrategias?.length || 0,
            metas: datos.metas?.length || 0,
            historial: datos.historial?.length || 0,
            snapshots: datos.snapshots?.length || 0
        })

        const resultado = {
            cuentas: 0,
            movimientos: 0,
            activos: 0,
            pendientes: 0,
            posiciones: 0,
            trades: 0,
            ordenes: 0,
            estrategias: 0,
            metas: 0,
            historial: 0,
            snapshots: 0,
            errores: []
        }

        const cuentaIdMap = new Map() // id de cuenta del .dvid -> id nuevo en Firestore
        const activoIdMap = new Map() // id de activo del .dvid -> id nuevo en Firestore

        // --------------------------------------
        // 1. ACTIVOS (las posiciones/historial los referencian)
        // --------------------------------------
        await importarActivos(uid, datos.activos, resultado, activoIdMap)

        // --------------------------------------
        // 2. CUENTAS
        // --------------------------------------
        await importarCuentas(uid, datos.cuentas, resultado, cuentaIdMap)

        // --------------------------------------
        // 3. MOVIMIENTOS (referencian cuentas/activos ya importados)
        // --------------------------------------
        await importarMovimientos(uid, datos.movimientos, resultado, cuentaIdMap)

        // --------------------------------------
        // 4. PENDIENTES
        // --------------------------------------
        await importarPendientes(uid, datos.pendientes, resultado)

        // --------------------------------------
        // 5. POSICIONES (necesita activos ya importados)
        // --------------------------------------
        await importarPosiciones(uid, datos.posiciones, resultado)

        // --------------------------------------
        // 6. TRADES
        // --------------------------------------
        await importarTrades(uid, datos.trades, resultado)

        // --------------------------------------
        // 7. ÓRDENES
        // --------------------------------------
        await importarOrdenes(uid, datos.ordenes, resultado)

        // --------------------------------------
        // 8. ESTRATEGIAS
        // --------------------------------------
        await importarEstrategias(uid, datos.estrategias, resultado)

        // --------------------------------------
        // 9. METAS
        // --------------------------------------
        await importarMetas(uid, datos.metas, resultado)

        // --------------------------------------
        // 10. HISTORIAL DE PRECIOS (por símbolo)
        // --------------------------------------
        await importarHistorial(uid, datos.historial, resultado)

        // --------------------------------------
        // 11. SNAPSHOTS
        // --------------------------------------
        await importarSnapshots(uid, datos.snapshots, resultado)

        // --------------------------------------
        // 12. PREFERENCIAS
        // --------------------------------------
        await importarPreferencias(uid, datos.preferencias, resultado)

        invalidarCaches(uid)

        console.info("[INFO] Importación completada:", resultado)
        return resultado
    } catch (error) {
        console.error("[ERROR] Error importando:", error)
        throw error
    }
}

// ============================================
// VALIDAR VERSIÓN
// ============================================

function validarVersion(version) {
    const partes = String(version || "").split(".").map(n => parseInt(n, 10) || 0)

    if (partes.length < 2) {
        throw new Error("Versión de respaldo inválida o ausente")
    }

    for (let i = 0; i < VERSION_MINIMA.length; i++) {
        const requerida = VERSION_MINIMA[i]
        const actual = partes[i]
        if (actual > requerida) return
        if (actual < requerida) {
            throw new Error(`Versión de respaldo no compatible (${version}). Exporta de nuevo desde escinco.`)
        }
    }
}

// ============================================
// IMPORTADORES POR COLECCIÓN
// ============================================

async function importarActivos(uid, activos, resultado, activoIdMap) {
    if (!activos || activos.length === 0) return

    const CAMPOS_FECHA = ["fechaCreacion", "ultimaActualizacion"]

    for (const activo of activos) {
        try {
            const existente = await buscarActivoPorSimbolo(uid, activo.simbolo)

            if (!existente) {
                const { id: _id, ...datosLimpios } = activo
                const nuevoId = await crearActivo(uid, deserializarFechas(datosLimpios, CAMPOS_FECHA), { validarApiSimbolo: true })
                activoIdMap.set(activo.id, nuevoId)
                resultado.activos++
            } else {
                // Ya existe un activo con ese símbolo: se reusa su id para que
                // las posiciones e historial puedan remapearse contra él.
                activoIdMap.set(activo.id, existente.id)
            }
        } catch (error) {
            resultado.errores.push(`Activo ${activo.simbolo}: ${error.message}`)
        }
    }
}

/**
 * Importa una colección aplanada: quita el id, deserializa fechas y agrega
 * cada doc con addDoc. El primer campo de `camposFecha` es el que, de
 * faltar, se rellena con serverTimestamp (igual que los importadores a los
 * que reemplaza).
 */
async function importarColeccion(uid, elementos, resultado, config) {
    const { coleccion: nombreColeccion, camposFecha, contador, etiqueta, transformar } = config

    if (!elementos || elementos.length === 0) return

    for (const elemento of elementos) {
        try {
            const { id: _id, ...datosLimpios } = elemento
            const datos = transformar
                ? transformar(datosLimpios, elemento)
                : deserializarFechas(datosLimpios, camposFecha)
            const campoFecha = camposFecha[0]
            const referencia = collection(db, "usuarios", uid, nombreColeccion)
            await addDoc(referencia, {
                ...datos,
                [campoFecha]: datos[campoFecha] || serverTimestamp()
            })
            resultado[contador]++
        } catch (error) {
            const detalle = elemento.nombre ? ` ${elemento.nombre}` : ""
            resultado.errores.push(`${etiqueta}${detalle}: ${error.message}`)
        }
    }
}

async function importarCuentas(uid, cuentas, resultado, cuentaIdMap) {
    if (!cuentas || cuentas.length === 0) return

    const CAMPOS_FECHA = ["fechaCreacion"]

    // Agrupar cuentas por familia usando los oldIds del .dvid
    // Una familia es: un padre (sin padreId o con padreId fuera del batch) + sus hijas
    const cuentasPorOldId = new Map(cuentas.map(c => [c.id, c]))
    const familias = new Map() // oldId del padre -> { padre: cuenta, hijas: cuenta[] }

    for (const cuenta of cuentas) {
        const padreId = cuenta.padreId
        if (padreId && cuentasPorOldId.has(padreId)) {
            // Esta cuenta tiene un padre que TAMBIÉN está en el batch -> es una hija
            if (!familias.has(padreId)) {
                familias.set(padreId, { padre: cuentasPorOldId.get(padreId), hijas: [] })
            }
            familias.get(padreId).hijas.push(cuenta)
        } else {
            // No tiene padre en el batch -> es una raíz de familia (puede ser individual o padre)
            // La guardaremos en familias con array de hijas vacío si no tiene hijas
            if (!familias.has(cuenta.id)) {
                familias.set(cuenta.id, { padre: cuenta, hijas: [] })
            }
        }
    }

    // Procesar cada familia
    for (const [_oldPadreId, { padre, hijas }] of familias) {
        try {
            if (hijas.length === 0) {
                // Cuenta individual sin subcuentas: crear normalmente
                const { id: _id, ...datosLimpios } = padre
                const datos = {
                    ...deserializarFechas(datosLimpios, CAMPOS_FECHA),
                    saldoInicial: Number(datosLimpios.saldoInicial) || 0,
                    estado: datosLimpios.estado || "activa",
                    esPatrimonio: datosLimpios.esPatrimonio !== false,
                    orden: Number.isFinite(Number(datosLimpios.orden))
                        ? Number(datosLimpios.orden)
                        : resultado.cuentas
                }
                const referencia = collection(db, "usuarios", uid, "cuentas")
                const resultadoDoc = await addDoc(referencia, {
                    ...datos,
                    fechaCreacion: datos.fechaCreacion || serverTimestamp()
                })
                const nuevoId = resultadoDoc.id
                cuentaIdMap.set(padre.id, nuevoId)
                resultado.cuentas++
            } else {
                // Familia con subcuentas: importar transaccionalmente con lock
                // Preparar datos del padre (sin padreId, ya que es la raíz)
                const { id: _idPadre, padreId: _padreId, ...datosPadreLimpios } = padre
                const datosPadre = {
                    ...deserializarFechas(datosPadreLimpios, CAMPOS_FECHA),
                    saldoInicial: Number(datosPadreLimpios.saldoInicial) || 0,
                    estado: datosPadreLimpios.estado || "activa",
                    esPatrimonio: datosPadreLimpios.esPatrimonio !== false,
                    orden: Number.isFinite(Number(datosPadreLimpios.orden))
                        ? Number(datosPadreLimpios.orden)
                        : resultado.cuentas
                }

                // Preparar datos de las hijas (sin padreId, se asigna en la transacción)
                const hijasDatos = hijas.map(hija => {
                    const { id: _idHija, padreId: _padreIdHija, ...datosHijaLimpios } = hija
                    return {
                        ...deserializarFechas(datosHijaLimpios, CAMPOS_FECHA),
                        saldoInicial: Number(datosHijaLimpios.saldoInicial) || 0,
                        estado: datosHijaLimpios.estado || "activa",
                        esPatrimonio: datosHijaLimpios.esPatrimonio !== false,
                        orden: Number.isFinite(Number(datosHijaLimpios.orden))
                            ? Number(datosHijaLimpios.orden)
                            : resultado.cuentas
                    }
                })

                // Validar límite de escrituras ANTES de iniciar (250 cuentas = 500 escrituras)
                const totalCuentasFamilia = 1 + hijas.length // padre + hijas
                if (totalCuentasFamilia > 250) {
                    throw new Error(`Familia excede límite de 250 cuentas (500 escrituras). Cuentas en familia: ${totalCuentasFamilia}`)
                }

                // Importar familia completa con lock transaccional
                const resultadoFamilia = await importarNuevaFamiliaConLock(uid, datosPadre, hijasDatos)

                // Mapear oldIds a nuevos IDs
                cuentaIdMap.set(padre.id, resultadoFamilia.padreId)
                hijas.forEach((hija, index) => {
                    cuentaIdMap.set(hija.id, resultadoFamilia.hijasIds[index])
                })
                resultado.cuentas += 1 + hijas.length
            }
        } catch (error) {
            const detalle = padre.nombre ? ` ${padre.nombre}` : ""
            resultado.errores.push(`Cuenta${detalle}: ${error.message}`)
            // En caso de error en una familia, continuar con las demás
        }
    }
}

async function importarMovimientos(uid, movimientos, resultado, cuentaIdMap) {
    if (!movimientos || movimientos.length === 0) return

    const CAMPOS_FECHA = ["fechaRegistro"]
    const CAMPOS_CUENTA = ["cuenta", "cuentaOrigen", "cuentaDestino", "tarjeta"]

    for (const movimiento of movimientos) {
        try {
            const { id: _id, ...datosLimpios } = movimiento
            const datos = deserializarFechas(datosLimpios, CAMPOS_FECHA)
            // Reescribir referencias a ids de cuenta viejos -> ids nuevos, para
            // que el movimiento quede vinculado a la cuenta correcta.
            reescribirRefCuenta(datos, "cuenta", cuentaIdMap)
            reescribirRefCuenta(datos, "cuentaOrigen", cuentaIdMap)
            reescribirRefCuenta(datos, "cuentaDestino", cuentaIdMap)
            reescribirRefCuenta(datos, "tarjeta", cuentaIdMap)

            // Verificar que todas las referencias a cuentas se pudieron remapear.
            // Si alguna referencia quedó con un id viejo (no está en el mapa),
            // la cuenta no se importó (p.ej. familia >250, error validación, archivada).
            // En ese caso, saltamos el movimiento con error claro en lugar de
            // intentar escribirlo y fallar con error de permisos críptico.
            const refsInvalidas = CAMPOS_CUENTA.filter(campo =>
                datos[campo] && !cuentaIdMap.has(datos[campo])
            )
            if (refsInvalidas.length > 0) {
                const detalle = movimiento.concepto ? ` ${movimiento.concepto}` : ""
                resultado.errores.push(
                    `Movimiento${detalle}: cuentas no importadas (${refsInvalidas.join(", ")}), omitido`
                )
                continue
            }

            const referencia = collection(db, "usuarios", uid, "movimientos")
            await addDoc(referencia, {
                ...datos,
                fechaRegistro: datos.fechaRegistro || serverTimestamp()
            })
            resultado.movimientos++
        } catch (error) {
            const detalle = movimiento.concepto ? ` ${movimiento.concepto}` : ""
            resultado.errores.push(`Movimiento${detalle}: ${error.message}`)
        }
    }
}

/**
 * Si `datos[campo]` es un id de cuenta del .dvid que ya se importó, lo
 * reemplaza por el id nuevo asignado en Firestore.
 */
function reescribirRefCuenta(datos, campo, cuentaIdMap) {
    const idViejo = datos[campo]
    if (idViejo && cuentaIdMap.has(idViejo)) {
        datos[campo] = cuentaIdMap.get(idViejo)
    }
}

async function importarPendientes(uid, pendientes, resultado) {
    await importarColeccion(uid, pendientes, resultado, {
        coleccion: "pendientes",
        camposFecha: ["fechaRegistro", "fechaVencimiento", "fechaConsolidacion"],
        contador: "pendientes",
        etiqueta: "Pendiente"
    })
}

async function importarPosiciones(uid, posiciones, resultado) {
    if (!posiciones || posiciones.length === 0) return

    for (const posicion of posiciones) {
        try {
            if (!posicion.activoSimbolo) {
                resultado.errores.push("Posición sin símbolo de activo, omitida")
                continue
            }

            const activo = await buscarActivoPorSimbolo(uid, posicion.activoSimbolo)

            if (!activo) {
                resultado.errores.push(
                    `Posición de ${posicion.activoSimbolo}: activo no encontrado, omitida`
                )
                continue
            }

            const { id: _id, activoSimbolo: _activoSimbolo, ...datosPosicion } = posicion
            const datos = deserializarFechas(datosPosicion, ["ultimaActualizacion"])

            const referencia = collection(db, "usuarios", uid, "posiciones")
            await addDoc(referencia, {
                ...datos,
                activoId: activo.id
            })
            resultado.posiciones++
        } catch (error) {
            resultado.errores.push(`Posición: ${error.message}`)
        }
    }
}

async function importarTrades(uid, trades, resultado) {
    await importarColeccion(uid, trades, resultado, {
        coleccion: "trades",
        camposFecha: ["fechaRegistro", "fechaCierre"],
        contador: "trades",
        etiqueta: "Trade"
    })
}

async function importarOrdenes(uid, ordenes, resultado) {
    await importarColeccion(uid, ordenes, resultado, {
        coleccion: "ordenes",
        camposFecha: ["fechaCreacion", "fechaEjecucion"],
        contador: "ordenes",
        etiqueta: "Orden"
    })
}

async function importarEstrategias(uid, estrategias, resultado) {
    await importarColeccion(uid, estrategias, resultado, {
        coleccion: "estrategias",
        camposFecha: ["fechaCreacion", "proximaEjecucion", "ultimaEjecucion"],
        contador: "estrategias",
        etiqueta: "Estrategia"
    })
}

async function importarMetas(uid, metas, resultado) {
    await importarColeccion(uid, metas, resultado, {
        coleccion: "metas",
        camposFecha: ["fechaCreacion", "fechaLimite"],
        contador: "metas",
        etiqueta: "Meta"
    })
}

async function importarHistorial(uid, historial, resultado) {
    if (!historial || historial.length === 0) return

    const activosImportados = new Map()

    for (const grupo of historial) {
        try {
            if (!grupo.activoSimbolo || !grupo.registros?.length) {
                resultado.errores.push("Grupo de historial sin símbolo o sin registros, omitido")
                continue
            }

            let activo = activosImportados.get(grupo.activoSimbolo)
            if (!activo) {
                activo = await buscarActivoPorSimbolo(uid, grupo.activoSimbolo)
                if (!activo) {
                    resultado.errores.push(
                        `Historial de ${grupo.activoSimbolo}: activo no encontrado, omitido`
                    )
                    continue
                }
                activosImportados.set(grupo.activoSimbolo, activo)
            }

            for (const registro of grupo.registros) {
                const fecha = registro.fecha || registro.id
                if (!fecha) continue

                const { id: _id, ...registroLimpio } = registro
                const datos = deserializarFechas(registroLimpio, ["actualizacion"])
                const referencia = doc(db, "usuarios", uid, "activos", activo.id, "historial", fecha)
                await setDoc(referencia, {
                    ...datos,
                    fecha: fecha,
                    actualizacion: datos.actualizacion || serverTimestamp()
                }, { merge: true })
                resultado.historial++
            }
        } catch (error) {
            resultado.errores.push(`Historial: ${error.message}`)
        }
    }
}

async function importarSnapshots(uid, snapshots, resultado) {
    if (!snapshots || snapshots.length === 0) return

    for (const snapshot of snapshots) {
        try {
            const { fecha, id, ...datosLimpios } = snapshot
            const fechaFinal = fecha || id

            if (!fechaFinal) {
                resultado.errores.push("Snapshot sin fecha, omitido")
                continue
            }

            const referencia = doc(db, "usuarios", uid, "snapshots", fechaFinal)
            await setDoc(referencia, {
                ...datosLimpios,
                actualizacion: serverTimestamp()
            }, { merge: true })
            resultado.snapshots++
        } catch (error) {
            resultado.errores.push(`Snapshot ${snapshot.fecha}: ${error.message}`)
        }
    }
}

async function importarPreferencias(uid, preferencias, resultado) {
    if (!preferencias || typeof preferencias !== "object") return

    // Merge por dot-notation: nunca se borran preferencias existentes.
    try {
        await actualizarPreferencias(uid, preferencias)
    } catch (error) {
        resultado.errores.push(`Preferencias: ${error.message}`)
    }
}

// ============================================
// CACHES
// ============================================

function invalidarCaches(uid) {
    for (const prefijo of [
        "cuentas", "movimientos", "activos", "posiciones",
        "trades", "ordenes", "estrategias", "metas",
        "pendientes", "snapshots", "historial"
    ]) {
        try {
            if (prefijo === "historial") {
                cacheCapa.invalidarPrefijo(uid, "historial")
            } else {
                cacheCapa.invalidar(uid, prefijo)
            }
        } catch (error) {
            console.warn("[WARN] No se pudo invalidar caché:", prefijo, error)
        }
    }
}

// ============================================
// LEER ARCHIVO
// ============================================

function leerArchivo(archivo) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = (e) => resolve(e.target.result)
        reader.onerror = () => reject(new Error("Error leyendo archivo"))
        reader.readAsText(archivo)
    })
}

// ============================================
// PREVISUALIZAR IMPORTACIÓN
// ============================================

export async function previsualizarImportacion(archivo) {
    const texto = await leerArchivo(archivo)
    const datos = JSON.parse(texto)

    if (datos.formato?.toLowerCase() !== "escinco") {
        throw new Error("El archivo no es un respaldo válido de escinco")
    }

    validarVersion(datos.version)

    return {
        formato: datos.formato,
        version: datos.version,
        versionMinima: VERSION_MINIMA.join("."),
        fechaExportacion: datos.fechaExportacion,
        resumen: {
            cuentas: datos.cuentas?.length || 0,
            movimientos: datos.movimientos?.length || 0,
            activos: datos.activos?.length || 0,
            pendientes: datos.pendientes?.length || 0,
            posiciones: datos.posiciones?.length || 0,
            trades: datos.trades?.length || 0,
            ordenes: datos.ordenes?.length || 0,
            estrategias: datos.estrategias?.length || 0,
            metas: datos.metas?.length || 0,
            historial: datos.historial?.length || 0,
            snapshots: datos.snapshots?.length || 0
        }
    }
}