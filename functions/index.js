const { onRequest } = require("firebase-functions/v2/https")
const { onCall } = require("firebase-functions/v2/https")
const { onSchedule } = require("firebase-functions/v2/scheduler")
const { defineSecret } = require("firebase-functions/params")

// Secreto que se configura con: firebase functions:secrets:set GEMINI_API_KEY
const GEMINI_API_KEY = defineSecret("GEMINI_API_KEY")

// firebase-admin es opcional en este repo (no esta instalado por defecto). Si
// esta disponible, se usa para verificar el ID token de Firebase y el token de
// App Check. Si no (entorno de desarrollo sin instalar), se valida el formato
// del JWT y se acepta por best-effort, pero siempre se exige la cabecera
// Authorization: Bearer.
let admin
try {
    admin = require("firebase-admin")
    if (!admin.apps.length) {
        admin.initializeApp()
    }
} catch {
    admin = null
}

if (!admin) {
    throw new Error("firebase-admin es requerido para las funciones de M009. Instalar con: npm install firebase-admin --prefix functions")
}

// Límite de escrituras por writeBatch de Firestore.
const LIMITE_BATCH_ESCRITURAS = 500

// Período de gracia: 5 días en milisegundos.
const PERIODO_GRACIA_DIAS = 5
const PERIODO_GRACIA_MS = PERIODO_GRACIA_DIAS * 24 * 60 * 60 * 1000

const db = admin.firestore()

/**
 * Obtiene los integrantes de la familia de eliminación para una cuenta dada.
 * El backend determina esto consultando Firestore; el cliente solo envía el
 * cuentaId seleccionado.
 *
 * Reglas:
 *   - Hija seleccionada: únicamente esa hija.
 *   - Padre legacy: padre + hijas activas y archivadas.
 *   - Padre abstracto: documento estructural + todas sus hijas activas y archivadas.
 */
async function obtenerFamiliaEliminacion(uid, cuentaId) {
    const cuentaRef = db.collection("usuarios").doc(uid).collection("cuentas").doc(cuentaId)
    const cuentaSnap = await cuentaRef.get()
    if (!cuentaSnap.exists) {
        throw new Error(`La cuenta ${cuentaId} no existe`)
    }
    const cuenta = cuentaSnap.data()

    // Verificar propiedad.
    if (cuenta.uid && cuenta.uid !== uid) {
        throw new Error("La cuenta no pertenece al usuario autenticado")
    }

    const esHija = !!cuenta.padreId

    if (esHija) {
        // Hija individual: solo ella misma.
        return [cuentaId]
    }

    // Es padre. Obtener todas las hijas (activas y archivadas).
    const hijasSnap = await db.collection("usuarios").doc(uid).collection("cuentas")
        .where("padreId", "==", cuentaId)
        .get()

    const integrantes = [cuentaId]
    hijasSnap.forEach(doc => {
        integrantes.push(doc.id)
    })

    return integrantes
}

/**
 * Valida que cada integrante de la familia pueda eliminarse en modo normal.
 * En modo forzado no se valida saldo.
 *
 * Retorna { valido, bloqueadas: [] } donde bloqueadas lista cuentas con saldo != 0.
 */
async function validarEliminacionNormal(uid, integrantes) {
    const bloqueadas = []

    for (const id of integrantes) {
        const snap = await db.collection("usuarios").doc(uid).collection("cuentas").doc(id).get()
        if (!snap.exists) continue
        const c = snap.data()

        // Para cuentas de crédito, el campo relevante es 'deuda'; para las demás, 'saldoInicial'.
        const saldo = c.tipo === "credito" ? (c.deuda || 0) : (c.saldoInicial || 0)
        if (saldo !== 0) {
            bloqueadas.push({ id, nombre: c.nombre || id, saldo, tipo: c.tipo })
        }
    }

    return { valido: bloqueadas.length === 0, bloqueadas }
}

// Bloqueo de eliminación: evita race conditions entre la eliminación lógica
// y la creación de subcuentas. Los locks se adquieren mediante transacción
// de Firestore para garantizar exclusión mutua.
// Los locks con más de 10 minutos se consideran expirados y se limpian.
const LOCK_TTL_MS = 10 * 60 * 1000

/**
 * Calcula la raíz de la familia para una cuenta.
 * Para hijas: retorna el padreId. Para padres/raíz: retorna la propia cuentaId.
 * @deprecated La raíz ahora se determina dentro de adquirirEliminacionLock para evitar carreras.
 */
async function _obtenerRaizFamilia(uid, cuentaId) {
    const cuentaSnap = await db.collection("usuarios").doc(uid).collection("cuentas").doc(cuentaId).get()
    if (!cuentaSnap.exists) {
        throw new Error(`La cuenta ${cuentaId} no existe`)
    }
    const cuentaData = cuentaSnap.data()
    return cuentaData.padreId || cuentaId
}

/**
 * Adquiere un lock de eliminación mediante transacción de Firestore.
 * La raíz de la familia se determina DENTRO de la transacción para evitar carreras.
 * Si ya existe un lock activo para la raíz de la familia, lanza un error.
 * Devuelve { cuentaRootId, operacionId }.
 */
async function adquirirEliminacionLock(uid, cuentaId, operacionId) {
    const cuentaRef = db.collection("usuarios").doc(uid).collection("cuentas").doc(cuentaId)

    const resultado = await db.runTransaction(async (transaccion) => {
        // Leer cuenta y determinar raíz DENTRO de la transacción
        const cuentaSnap = await transaccion.get(cuentaRef)
        if (!cuentaSnap.exists) {
            throw new Error(`La cuenta ${cuentaId} no existe`)
        }
        const cuentaData = cuentaSnap.data()
        const cuentaRootId = cuentaData.padreId || cuentaId

        const lockRef = db.collection("usuarios").doc(uid).collection("eliminaciones_en_curso").doc(cuentaRootId)
        const lockSnap = await transaccion.get(lockRef)
        
        if (lockSnap.exists) {
            const datos = lockSnap.data()
            const creadoEn = datos.creadoEn
            if (creadoEn && creadoEn.toMillis() > Date.now() - LOCK_TTL_MS) {
                throw new Error(`La familia ${cuentaRootId} tiene una eliminación en curso. Intente nuevamente más tarde.`)
            }
            // Lock expirado: sobrescribir
            transaccion.set(lockRef, {
                cuentaRootId, operacionId,
                creadoEn: admin.firestore.FieldValue.serverTimestamp(),
                motivo: "eliminacion_logica"
            }, { merge: true })
            return { cuentaRootId, operacionId }
        }

        // No existe lock: crear nuevo
        transaccion.set(lockRef, {
            cuentaRootId, operacionId,
            creadoEn: admin.firestore.FieldValue.serverTimestamp(),
            motivo: "eliminacion_logica"
        })
        return { cuentaRootId, operacionId }
    })

    return resultado
}

/**
 * Crea una subcuenta de forma transaccional, verificando que no haya
 * una eliminación en curso para la familia raíz.
 * Operación atómica: check-lock + create-account en una sola transacción.
 */
async function crearSubcuentaConLock(uid, familiaRootId, datosCuenta, _operacionId) {
    const lockRef = db.collection("usuarios").doc(uid).collection("eliminaciones_en_curso").doc(familiaRootId)
    const cuentaRef = db.collection("usuarios").doc(uid).collection("cuentas").doc()

    await db.runTransaction(async (transaccion) => {
        // Verificar lock de eliminación en la raíz de la familia
        const lockSnap = await transaccion.get(lockRef)
        if (lockSnap.exists) {
            const datos = lockSnap.data()
            const creadoEn = datos.creadoEn
            if (creadoEn && creadoEn.toMillis() > Date.now() - LOCK_TTL_MS) {
                throw new Error(`No se pueden crear subcuentas: la familia tiene una eliminación en curso.`)
            }
        }

        // Crear la subcuenta
        transaccion.set(cuentaRef, {
            ...datosCuenta,
            fechaCreacion: admin.firestore.FieldValue.serverTimestamp()
        })
    })

    return cuentaRef.id
}

/**
 * Libera un lock de eliminación mediante transacción.
 * Solo elimina el documento si el operacionId coincide (evita que una
 * operación antigua libere el lock de una operación posterior).
 */
async function liberarEliminacionLock(uid, cuentaRootId, operacionId) {
    const lockRef = db.collection("usuarios").doc(uid).collection("eliminaciones_en_curso").doc(cuentaRootId)

    await db.runTransaction(async (transaccion) => {
        const lockSnap = await transaccion.get(lockRef)
        if (!lockSnap.exists) return
        const datos = lockSnap.data()
        if (datos.operacionId !== operacionId) return // Otra operación es dueña
        transaccion.delete(lockRef)
    })
}

/**
 * Aplica cambios de saldo/deuda a una o varias cuentas de forma transaccional,
 * verificando que no haya una eliminación en curso para la familia raíz de cada cuenta.
 * Operación atómica: check-lock + update-saldos en una sola transacción backend.
 * 
 * @param {string} uid
 * @param {Object[]} cambios - Array de { cuentaId, campo: 'saldoInicial'|'deuda', delta: number }
 * @param {string} _operacionId - ID de operación para trazabilidad (no usado en lock, solo logging)
 * @returns {Promise<Object>} { actualizadas: cuentaId[] }
 */
async function aplicarCambioSaldoConLock(uid, cambios, _operacionId) {
    if (!cambios || !cambios.length) return { actualizadas: [] }

    // Agrupar cambios por raíz familiar para verificar locks por familia
    const cambiosPorRaiz = new Map() // familiaRootId -> { lockRef, cambios: [] }
    
    // Primero, obtener la raíz familiar para cada cuenta
    for (const cambio of cambios) {
        const cuentaSnap = await db.collection("usuarios").doc(uid).collection("cuentas").doc(cambio.cuentaId).get()
        if (!cuentaSnap.exists) {
            throw new Error(`La cuenta ${cambio.cuentaId} no existe`)
        }
        const cuentaData = cuentaSnap.data()
        const familiaRootId = cuentaData.padreId || cambio.cuentaId
        
        if (!cambiosPorRaiz.has(familiaRootId)) {
            const lockRef = db.collection("usuarios").doc(uid).collection("eliminaciones_en_curso").doc(familiaRootId)
            cambiosPorRaiz.set(familiaRootId, { lockRef, cambios: [] })
        }
        cambiosPorRaiz.get(familiaRootId).cambios.push(cambio)
    }

    // Ejecutar transacciones por familia (una transacción por raíz familiar)
    const actualizadas = []
    for (const [_familiaRootId, { lockRef, cambios: cambiosFamilia }] of cambiosPorRaiz) {
        await db.runTransaction(async (transaccion) => {
            // Verificar lock de eliminación en la raíz de la familia
            const lockSnap = await transaccion.get(lockRef)
            if (lockSnap.exists) {
                const datos = lockSnap.data()
                const creadoEn = datos.creadoEn
                if (creadoEn && creadoEn.toMillis() > Date.now() - LOCK_TTL_MS) {
                    throw new Error(`No se pueden actualizar saldos: la familia tiene una eliminación en curso.`)
                }
            }

            // Aplicar todos los cambios de esta familia
            for (const cambio of cambiosFamilia) {
                const cuentaRef = db.collection("usuarios").doc(uid).collection("cuentas").doc(cambio.cuentaId)
                const cuentaSnap = await transaccion.get(cuentaRef)
                if (!cuentaSnap.exists) {
                    throw new Error(`La cuenta ${cambio.cuentaId} no existe`)
                }
                const cuentaData = cuentaSnap.data()
                
                // No permitir modificaciones en cuentas eliminadas
                if (cuentaData.estado === "eliminada") {
                    throw new Error(`No se puede modificar una cuenta eliminada: ${cambio.cuentaId}`)
                }

                const valorActual = Number(cuentaData[cambio.campo] || 0)
                const nuevoValor = cambio.campo === "deuda" 
                    ? Math.max(0, valorActual + cambio.delta)
                    : valorActual + cambio.delta

                transaccion.update(cuentaRef, {
                    [cambio.campo]: nuevoValor
                })
                actualizadas.push(cambio.cuentaId)
            }
        })
    }

    return { actualizadas }
}

/**
 * Cloud Function callable: elimina lógicamente una cuenta y su familia.
 *
 * Cliente envía: { cuentaId, forzado }
 * Backend determina: integrantes de la familia, valida, escribe snapshot
 * histórico y actualiza cuentas en un writeBatch atómico.
 */
exports.eliminarCuentaLogica = onCall(
    {
        timeoutSeconds: 60,
    },
    async (request) => {
        const uid = request.auth.uid
        if (!uid) {
            throw new Error("No autenticado")
        }

        const { cuentaId, forzado = false } = request.data || {}
        if (!cuentaId || typeof cuentaId !== "string") {
            throw new Error("Falta cuentaId")
        }

        // Generar identificador de operación para el lock de eliminación.
        const operacionId = `op_${uid}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`

        // Adquirir lock: la raíz se determina DENTRO de la transacción para evitar carreras.
        const { cuentaRootId } = await adquirirEliminacionLock(uid, cuentaId, operacionId)
        try {
            // 1. Backend determina los integrantes de la operación.
            const integrantes = await obtenerFamiliaEliminacion(uid, cuentaId)

            // 2. Si no es forzado, validar saldo de cada integrante.
            if (!forzado) {
                const validacion = await validarEliminacionNormal(uid, integrantes)
                if (!validacion.valido) {
                    const motivos = validacion.bloqueadas
                        .map(b => {
                            const tipoTexto = b.tipo === "credito" ? "deuda" : "saldo"
                            return `"${b.nombre}" tiene ${tipoTexto} de ${b.saldo}`
                        })
                        .join(", ")
                    throw new Error(`No se puede eliminar en modo normal: ${motivos}. Use eliminación forzada.`)
                }
            }

            // 3. Verificar idempotencia: cuentas ya eliminadas mantienen sus fechas.
            const ahora = admin.firestore.Timestamp.now()
            const eliminacionDefinitivaEn = admin.firestore.Timestamp.fromMillis(
                ahora.toMillis() + PERIODO_GRACIA_MS
            )
            const grupoEliminacionId = `grupo_${uid}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`

            const procesadas = []
            const yaEliminadas = []
            const batch = db.batch()

            let escriturasBatch = 0

            for (const id of integrantes) {
                const ref = db.collection("usuarios").doc(uid).collection("cuentas").doc(id)
                const snap = await ref.get()

                if (!snap.exists) continue

                const datos = snap.data()

                // Idempotencia: si ya está eliminada, no tocar.
                if (datos.estado === "eliminada") {
                    yaEliminadas.push({ id, nombre: datos.nombre || id })
                    continue
                }

                // 4. Crear snapshot histórico en cuentasHistoricas (misma escritura batch).
                const historicoRef = db.collection("usuarios").doc(uid).collection("cuentasHistoricas").doc(id)
                batch.set(historicoRef, {
                    nombre: datos.nombre || id,
                    moneda: datos.moneda || "pen",
                    tipo: datos.tipo || "cuenta",
                    padreId: datos.padreId || null,
                    eliminadoEn: ahora,
                    eliminacionDefinitivaEn,
                    grupoEliminacionId
                })
                escriturasBatch++

                // 5. Actualizar la cuenta a estado "eliminada".
                batch.update(ref, {
                    estado: "eliminada",
                    eliminadoEn: ahora,
                    eliminacionDefinitivaEn,
                    grupoEliminacionId
                })
                escriturasBatch++

                procesadas.push({ id, nombre: datos.nombre || id })
            }

            // 6. Validar límite de batch antes de commit.
            if (escriturasBatch > LIMITE_BATCH_ESCRITURAS) {
                throw new Error(
                    `La operación excede el límite de ${LIMITE_BATCH_ESCRITURAS} escrituras por batch. ` +
                    `Reduzca el número de cuentas a eliminar.`
                )
            }

            // 7. Commit atómico: histórico + cuentas en una sola operación.
            await batch.commit()

            return {
                procesadas,
                yaEliminadas,
                grupoEliminacionId,
                eliminacionDefinitivaEn: eliminacionDefinitivaEn.toMillis()
            }
        } finally {
            // Siempre liberar el lock, incluso si falló la operación.
            await liberarEliminacionLock(uid, cuentaRootId, operacionId)
        }
    }
)

/**
 * Cloud Function callable: crea una subcuenta de forma transaccional,
 * verificando que no haya una eliminación en curso para la familia raíz.
 *
 * Cliente envía: { familiaRootId, datosCuenta }
 * Backend: transacción atómica check-lock + create-account.
 */
/**
 * Importa una familia completa (padre + hijas) de forma transaccional,
 * verificando que no haya una eliminación en curso para la familia raíz.
 * Operación atómica: check-lock + create-all-accounts en una sola transacción.
 * 
 * Si se proporciona `familiaRootId` existente, agrega hijas a ese padre.
 * Si se proporciona `datosPadre` sin `familiaRootId` existente, crea nueva familia.
 */
async function importarFamiliaConLock(uid, familiaRootId, datosPadre, hijas, _operacionId) {
    // Validar límite de escrituras: 1 padre + N hijas = total cuentas
    // Cada cuenta = 1 escritura (set), límite 500 escrituras = 250 cuentas
    const totalCuentas = 1 + hijas.length
    if (totalCuentas > 250) {
        throw new Error(`La familia excede el límite de 250 cuentas (500 escrituras). Cuentas en familia: ${totalCuentas}`)
    }

    const lockRef = db.collection("usuarios").doc(uid).collection("eliminaciones_en_curso").doc(familiaRootId)

    // Preparar todas las escrituras: padre + hijas
    const cuentaPadreRef = db.collection("usuarios").doc(uid).collection("cuentas").doc()
    const hijasRefs = hijas.map(() => db.collection("usuarios").doc(uid).collection("cuentas").doc())

    await db.runTransaction(async (transaccion) => {
        // Verificar lock de eliminación en la raíz de la familia
        const lockSnap = await transaccion.get(lockRef)
        if (lockSnap.exists) {
            const datos = lockSnap.data()
            const creadoEn = datos.creadoEn
            if (creadoEn && creadoEn.toMillis() > Date.now() - LOCK_TTL_MS) {
                throw new Error(`No se pueden importar cuentas: la familia tiene una eliminación en curso.`)
            }
        }

        // Crear el padre
        transaccion.set(cuentaPadreRef, {
            ...datosPadre,
            fechaCreacion: admin.firestore.FieldValue.serverTimestamp()
        })

        // Crear las hijas con el padreId apuntando al nuevo padre
        const nuevoPadreId = cuentaPadreRef.id
        hijasRefs.forEach((hijaRef, index) => {
            transaccion.set(hijaRef, {
                ...hijas[index],
                padreId: nuevoPadreId,
                fechaCreacion: admin.firestore.FieldValue.serverTimestamp()
            })
        })
    })

    return {
        padreId: cuentaPadreRef.id,
        hijasIds: hijasRefs.map(r => r.id)
    }
}

/**
 * Importa una familia NUEVA (padre + hijas) de forma transaccional.
 * Genera el ID del padre upfront y lo usa como raíz del lock.
 * Operación atómica: check-lock + create-padre+hijas en una sola transacción.
 */
async function importarNuevaFamiliaConLock(uid, datosPadre, hijas, _operacionId) {
    // Validar límite de escrituras: 1 padre + N hijas = total cuentas
    // Cada cuenta = 1 escritura (set), límite 500 escrituras = 250 cuentas
    const totalCuentas = 1 + hijas.length
    if (totalCuentas > 250) {
        throw new Error(`La familia excede el límite de 250 cuentas (500 escrituras). Cuentas en familia: ${totalCuentas}`)
    }

    // Generar ID del padre upfront para usarlo como raíz del lock
    const nuevoPadreId = db.collection("usuarios").doc(uid).collection("cuentas").doc().id
    const lockRef = db.collection("usuarios").doc(uid).collection("eliminaciones_en_curso").doc(nuevoPadreId)

    const cuentaPadreRef = db.collection("usuarios").doc(uid).collection("cuentas").doc(nuevoPadreId)
    const hijasRefs = hijas.map(() => db.collection("usuarios").doc(uid).collection("cuentas").doc())

    await db.runTransaction(async (transaccion) => {
        // Verificar lock de eliminación en la raíz de la familia (el nuevo padre)
        const lockSnap = await transaccion.get(lockRef)
        if (lockSnap.exists) {
            const datos = lockSnap.data()
            const creadoEn = datos.creadoEn
            if (creadoEn && creadoEn.toMillis() > Date.now() - LOCK_TTL_MS) {
                throw new Error(`No se pueden importar cuentas: la familia tiene una eliminación en curso.`)
            }
        }

        // Crear el padre
        transaccion.set(cuentaPadreRef, {
            ...datosPadre,
            fechaCreacion: admin.firestore.FieldValue.serverTimestamp()
        })

        // Crear las hijas con el padreId apuntando al nuevo padre
        hijasRefs.forEach((hijaRef, index) => {
            transaccion.set(hijaRef, {
                ...hijas[index],
                padreId: nuevoPadreId,
                fechaCreacion: admin.firestore.FieldValue.serverTimestamp()
            })
        })
    })

    return {
        padreId: nuevoPadreId,
        hijasIds: hijasRefs.map(r => r.id)
    }
}

/**
 * Cloud Function callable: importa una familia completa (padre + hijas) de forma transaccional,
 * verificando que no haya una eliminación en curso para la familia raíz.
 *
 * Cliente envía: { familiaRootId, datosPadre, hijas }
 * Backend: transacción atómica check-lock + create-all-accounts.
 */
exports.importarFamiliaConLock = onCall(
    {
        timeoutSeconds: 60,
    },
    async (request) => {
        const uid = request.auth.uid
        if (!uid) {
            throw new Error("No autenticado")
        }

        const { familiaRootId, datosPadre, hijas } = request.data || {}
        if (!familiaRootId || typeof familiaRootId !== "string") {
            throw new Error("Falta familiaRootId")
        }
        if (!datosPadre || typeof datosPadre !== "object") {
            throw new Error("Faltan datos del padre")
        }
        if (!Array.isArray(hijas)) {
            throw new Error("Faltan hijas (puede ser array vacío)")
        }

        // Generar identificador de operación para trazabilidad.
        const operacionId = `op_${uid}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`

        // Verificar que la raíz de la familia existe y pertenece al usuario.
        const rootSnap = await db.collection("usuarios").doc(uid).collection("cuentas").doc(familiaRootId).get()
        if (!rootSnap.exists()) {
            throw new Error(`La familia raíz ${familiaRootId} no existe`)
        }
        const rootData = rootSnap.data()
        if (rootData.uid && rootData.uid !== uid) {
            throw new Error("La familia no pertenece al usuario autenticado")
        }

        // Importar la familia con verificación transaccional del lock.
        const resultado = await importarFamiliaConLock(uid, familiaRootId, {
            ...datosPadre,
            estado: "activa"
        }, hijas.map(h => ({
            ...h,
            estado: "activa"
        })), operacionId)

        return resultado
    }
)

/**
 * Cloud Function callable: importa una familia NUEVA completa (padre + hijas) de forma transaccional,
 * generando el ID del padre upfront y usándolo como raíz del lock.
 *
 * Cliente envía: { datosPadre, hijas }
 * Backend: transacción atómica check-lock + create-padre+hijas.
 */
exports.importarNuevaFamiliaConLock = onCall(
    {
        timeoutSeconds: 60,
    },
    async (request) => {
        const uid = request.auth.uid
        if (!uid) {
            throw new Error("No autenticado")
        }

        const { datosPadre, hijas } = request.data || {}
        if (!datosPadre || typeof datosPadre !== "object") {
            throw new Error("Faltan datos del padre")
        }
        if (!Array.isArray(hijas)) {
            throw new Error("Faltan hijas (puede ser array vacío)")
        }

        // Generar identificador de operación para trazabilidad.
        const operacionId = `op_${uid}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`

        // Importar la nueva familia con verificación transaccional del lock.
        const resultado = await importarNuevaFamiliaConLock(uid, {
            ...datosPadre,
            estado: "activa"
        }, hijas.map(h => ({
            ...h,
            estado: "activa"
        })), operacionId)

        return resultado
    }
)

/**
 * Cloud Function callable: crea una subcuenta de forma transaccional,
 * verificando que no haya una eliminación en curso para la familia raíz.
 *
 * Cliente envía: { familiaRootId, datosCuenta }
 * Backend: transacción atómica check-lock + create-account.
 */
exports.crearSubcuentaConLock = onCall(
    {
        timeoutSeconds: 30,
    },
    async (request) => {
        const uid = request.auth.uid
        if (!uid) {
            throw new Error("No autenticado")
        }

        const { familiaRootId, datosCuenta } = request.data || {}
        if (!familiaRootId || typeof familiaRootId !== "string") {
            throw new Error("Falta familiaRootId")
        }
        if (!datosCuenta || typeof datosCuenta !== "object") {
            throw new Error("Faltan datos de la cuenta")
        }

        // Generar identificador de operación para trazabilidad.
        const operacionId = `op_${uid}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`

        // Verificar que la raíz de la familia existe y pertenece al usuario.
        const rootSnap = await db.collection("usuarios").doc(uid).collection("cuentas").doc(familiaRootId).get()
        if (!rootSnap.exists) {
            throw new Error(`La familia raíz ${familiaRootId} no existe`)
        }
        const rootData = rootSnap.data()
        if (rootData.uid && rootData.uid !== uid) {
            throw new Error("La familia no pertenece al usuario autenticado")
        }

        // Crear la subcuenta con verificación transaccional del lock.
        const nuevaCuentaId = await crearSubcuentaConLock(uid, familiaRootId, {
            ...datosCuenta,
            padreId: familiaRootId,
            estado: "activa"
        }, operacionId)

        return { cuentaId: nuevaCuentaId }
    }
)

/**
 * Cloud Function callable: aplica cambios de saldo/deuda a cuentas
 * verificando que no haya una eliminación en curso para la familia raíz.
 * Operación atómica: check-lock + update-saldos en una sola transacción.
 */
exports.aplicarCambioSaldoConLock = onCall(
    {
        timeoutSeconds: 30,
    },
    async (request) => {
        const uid = request.auth.uid
        if (!uid) {
            throw new Error("No autenticado")
        }

        const { cambios } = request.data || {}
        if (!Array.isArray(cambios) || !cambios.length) {
            throw new Error("Falta array de cambios")
        }

        // Validar estructura de cada cambio
        for (const c of cambios) {
            if (!c.cuentaId || !c.campo || typeof c.delta !== "number") {
                throw new Error("Cada cambio requiere cuentaId, campo (saldoInicial|deuda), delta")
            }
            if (!["saldoInicial", "deuda"].includes(c.campo)) {
                throw new Error("Campo debe ser 'saldoInicial' o 'deuda'")
            }
        }

        const operacionId = `op_${uid}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
        return await aplicarCambioSaldoConLock(uid, cambios, operacionId)
    }
)

/**
 * Cloud Function programada: elimina físicamente las cuentas cuyo período
 * de gracia de cinco días ha vencido.
 *
 * Se ejecuta cada 6 horas. Es idempotente y tolera ejecuciones concurrentes.
 * Agrupa por grupoEliminacionId y solo elimina un grupo si TODOS sus
 * miembros han vencido (no borrado parcial de familias).
 */
exports.eliminarCuentasVencidas = onSchedule(
    {
        schedule: "every 6 hours",
        timeZone: "America/Lima",
        timeoutSeconds: 540,
    },
    async () => {
        const ahora = admin.firestore.Timestamp.now()

        // 1. Buscar cuentas eliminadas lógicamente cuyo plazo ha vencido.
        const vencidasSnap = await db.collectionGroup("cuentasHistoricas")
            .where("eliminacionDefinitivaEn", "<=", ahora)
            .get()

        if (vencidasSnap.empty) return

        // 2. Para cada cuenta vencida, encontrar su grupoEliminacionId y uid.
        //    Agrupar por grupoEliminacionId para procesar familias completas.
        const grupos = new Map() // grupoEliminacionId -> { uid, cuentas: [] }

        for (const docSnap of vencidasSnap.docs) {
            const datos = docSnap.data()
            const uid = docSnap.ref.path.split("/")[1] // usuarios/{uid}/cuentasHistoricas/{id}
            const cuentaId = docSnap.id
            const grupoId = datos.grupoEliminacionId

            if (!grupos.has(grupoId)) {
                grupos.set(grupoId, { uid, cuentas: [] })
            }
            grupos.get(grupoId).cuentas.push({ id: cuentaId, uid })
        }

        // 3. Para cada grupo, verificar que TODOS los miembros han vencido.
        for (const [grupoId, { uid }] of grupos) {
            // Obtener todas las cuentas con este grupoEliminacionId.
            const todasSnap = await db.collection("usuarios").doc(uid).collection("cuentas")
                .where("grupoEliminacionId", "==", grupoId)
                .get()

            if (todasSnap.empty) continue

            let algunNoVencido = false
            const cuentasGrupo = []

            for (const snap of todasSnap.docs) {
                const datos = snap.data()
                cuentasGrupo.push({ ref: snap.ref, datos })

                if (datos.estado === "eliminada" && datos.eliminacionDefinitivaEn > ahora) {
                    algunNoVencido = true
                }
            }

            // Si algún miembro no ha vencido, no eliminar ninguno del grupo.
            if (algunNoVencido) continue

            // 4. Eliminar físicamente el grupo completo en un batch.
            const batch = db.batch()
            let escrituras = 0

            for (const { ref } of cuentasGrupo) {
                batch.delete(ref)
                escrituras++
            }

            if (escrituras > LIMITE_BATCH_ESCRITURAS) {
                console.error(`Grupo ${grupoId} excede ${LIMITE_BATCH_ESCRITURAS} escrituras. No se eliminó parcialmente. Grupos omitidos.`)
                continue
            }

            if (escrituras > 0) {
                await batch.commit()
            }
        }
    }
)

/**
 * Limite de peticiones del proxy por usuario y minuto. Evita que un mismo uid
 * agote la cuota de Gemini enviando peticiones en bucle.
 */
const LIMITE_POR_MINUTO = 60
const rateLimit = new Map() // uid -> { cuenta, ventanaInicio }

function verificarRateLimit(uid) {
    const ahora = Date.now()
    let entrada = rateLimit.get(uid)
    if (!entrada || ahora - entrada.ventanaInicio > 60 * 1000) {
        entrada = { cuenta: 0, ventanaInicio: ahora }
        rateLimit.set(uid, entrada)
    }
    if (entrada.cuenta >= LIMITE_POR_MINUTO) return false
    entrada.cuenta++
    return true
}

/**
 * Longitud maxima de prompt permitida. Evita prompts enormes que consuman
 * cuota innecesaria.
 */
const MAX_PROMPT_LONGITUD = 2000

/**
 * Verifica la cabecera Authorization: Bearer <Firebase ID token>.
 * Devuelve el uid del token o null si no es valido.
 */
async function verificarAutorizacion(req, adminInst) {
    const authHeader = req.get("Authorization") || req.headers.authorization
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
        return null
    }
    const token = authHeader.slice("Bearer ".length)
    if (!token) return null

    if (adminInst) {
        try {
            const decoded = await adminInst.auth().verifyIdToken(token)
            return decoded.uid || null
        } catch {
            return null
        }
    }

    // Sin firebase-admin: aceptar solo por formato JWT (best-effort, desarrollo).
    // Se extrae el uid del payload decodificado para el rate limit.
    const partes = token.split(".")
    if (partes.length !== 3) return null
    let payload
    try {
        payload = JSON.parse(
            Buffer.from(partes[1], "base64url").toString("utf8")
        )
    } catch {
        return null
    }
    return payload.uid || payload.sub || null
}

/**
 * Verifica el token de App Check (cabecera X-Firebase-AppCheck) cuando
 * firebase-admin esta disponible. Sin firebase-admin solo se informa.
 */
async function verificarAppCheck(req, adminInst) {
    const appCheckToken = req.get("X-Firebase-AppCheck") || req.headers["x-firebase-appcheck"]
    if (!appCheckToken) {
        // No bloquear si no se envia: App Check se activa progresivamente.
        return true
    }
    if (adminInst) {
        try {
            await adminInst.appCheck().verifyToken(appCheckToken)
            return true
        } catch {
            return false
        }
    }
    return true
}

/**
 * Cloud Function drovProxy.
 *
 * Actua como intermediario entre el cliente y la API de Gemini para que la
 * API Key nunca viaje al navegador. En produccion, la clave vive en Secret
 * Manager y solo la funcion tiene acceso a ella.
 *
 * Endpoint: POST https://<region>-<project>.cloudfunctions.net/drovProxy
 * Body: { "prompt": "..." }
 * Cabeceras: Authorization: Bearer <Firebase ID token>
 *            X-Firebase-AppCheck: <token de App Check>
 * Respuesta: { "texto": "..." } o { "error": "..." }
 */
exports.drovProxy = onRequest(
    {
        secrets: [GEMINI_API_KEY],
        cors: true,
        timeoutSeconds: 60,
    },
    async (req, res) => {
        // Solo permitir peticiones POST
        if (req.method !== "POST") {
            res.set("Allow", "POST")
            return res.status(405).json({ error: "Metodo no permitido" })
        }

        // Autenticacion obligatoria: sin token valido, 401.
        const uid = await verificarAutorizacion(req, admin)
        if (!uid) {
            return res.status(401).json({ error: "No autenticado" })
        }

        // App Check (si esta configurado).
        if (!(await verificarAppCheck(req, admin))) {
            return res.status(401).json({ error: "App Check invalido" })
        }

        // Rate limit por uid: evita agotar la cuota de Gemini.
        if (!verificarRateLimit(uid)) {
            return res.status(429).json({ error: "Demasiadas peticiones" })
        }

        const { prompt } = req.body || {}
        if (!prompt || typeof prompt !== "string") {
            return res.status(400).json({ error: "Falta el prompt" })
        }

        // Limitar el tamano del prompt y los tokens de salida.
        if (prompt.length > MAX_PROMPT_LONGITUD) {
            return res.status(400).json({ error: "Prompt demasiado largo" })
        }

        try {
            const response = await fetch(
                `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${GEMINI_API_KEY.value()}`,
                {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                        contents: [{ parts: [{ text: prompt }] }],
                        generationConfig: {
                            temperature: 0.6,
                            maxOutputTokens: 4096,
                            thinkingConfig: { thinkingBudget: 0 },
                        },
                    }),
                }
            )

            if (!response.ok) {
                if (response.status === 429) {
                    return res.status(429).json({ error: "CUOTA_AGOTADA" })
                }
                const error = await response.json().catch(() => ({}))
                return res.status(response.status).json({
                    error: error.error?.message || "Error en Gemini",
                })
            }

            const data = await response.json()
            const texto =
                data.candidates?.[0]?.content?.parts?.[0]?.text || ""
            return res.status(200).json({ texto })
        } catch (error) {
            console.error("Error en drovProxy:", error)
            return res.status(500).json({ error: "Error interno" })
        }
    }
)