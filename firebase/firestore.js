import {
    getFirestore,
    doc,
    getDoc,
    getDocs,
    collection,
    addDoc,
    setDoc,
    updateDoc,
    deleteDoc,
    serverTimestamp,
    writeBatch,
    deleteField,
    query,
    where,
    orderBy,
    limit
} from "./firebaseClient.js"
import { app } from "./firebaseClient.js"
import { functions } from "./firebaseClient.js"
import { httpsCallable } from "https://www.gstatic.com/firebasejs/12.0.0/firebase-functions.js"
import { cacheCapa } from "../js/core/cache.js"
import { sesion } from "../js/core/sesion.js"
import { resolverNombresCuentas } from "../js/core/familiaCuentas.js"

// Persistencia offline DESHABILITADA: la app lee siempre de red. Si no hay
// conexión, las lecturas fallan rápido y la UI muestra un error claro en vez
// de quedarse colgada esperando un cache que no existe.
// DESHABILITADO temporalmente: setPersistence con browser*Persistence usa
// IndexedDB, que en algunos entornos de hosting deja al cliente de Firebase
// en estado "offline" permanente ("Failed to get document because the
// client is offline"). Hasta identificar la causa raíz, se omite la llamada
// a setPersistence y Firebase usa su persistencia en memoria por defecto.
const db = getFirestore(app)

// Re-exportamos utilidades de Firestore para que el resto de la app
// no importe desde la CDN directamente (punto único de acceso).
export {
    db,
    getFirestore,
    doc,
    getDoc,
    getDocs,
    collection,
    addDoc,
    setDoc,
    updateDoc,
    deleteDoc,
    serverTimestamp,
    writeBatch,
    deleteField,
    query,
    where,
    orderBy,
    limit
}

// runTransaction no se exporta por el SDK de Firebase cargado desde CDN, asi
// que se provee una implementacion local de mejor esfuerzo: ejecuta `fn` con
// un objeto transaccional que lee y escribe sobre Firestore. Solo lo usa
// `recuperarFavoritoConId`, que es idempotente (escritores concurrentes
// guardan el mismo documento), por lo que una pasada sin reintentos basta.
export async function runTransaction(baseDeDatos, fn) {
    const tx = {
        get: async (ref) => {
            const snap = await getDoc(ref)
            return {
                exists: () => snap.exists(),
                data: () => snap.data()
            }
        },
        set: (ref, data) => setDoc(ref, data),
        update: (ref, data) => updateDoc(ref, data),
        delete: (ref) => deleteDoc(ref)
    }
    return await fn(tx)
}

// ============================================
// USUARIO
// ============================================

export async function obtenerUsuario(uid) {
    const referencia = doc(db, "usuarios", uid)
    const resultado = await getDoc(referencia)

    if (!resultado.exists()) return null

    return { id: resultado.id, ...resultado.data() }
}

// ============================================
// CUENTAS
// ============================================

// ============================================
// NOTA SOBRE LAS ETIQUETAS
// ============================================
// Antes se sembraban aquí ocho "etiquetas principales" en la cuenta de cada
// usuario. Ya no: las cinco categorías del sistema viven en el código
// (CATEGORIAS_SISTEMA en js/core/etiquetas.js), se cargan siempre y no se
// borran. El catálogo de Firestore guarda únicamente las etiquetas que crea
// el usuario, así que este archivo ya no necesita sembrar nada.

export async function asegurarCuentaEfectivoInicial(uid, usuario = null) {
    if (!uid) return null

    const usuarioRef = doc(db, "usuarios", uid)
    const usuarioDoc = await getDoc(usuarioRef)
    if (!usuarioDoc.exists()) {
        await setDoc(usuarioRef, {
            email: usuario?.email || null,
            nombre: usuario?.displayName || usuario?.nombre || null,
            fechaRegistro: serverTimestamp(),
            preferencias: {}
        })
        // Las categorías del sistema NO se siembran aquí: viven en el código
        // (CATEGORIAS_SISTEMA, js/core/etiquetas.js) y el selector las pinta
        // siempre al principio. El catálogo de Firestore guarda solo lo que
        // crea el usuario.
    }

    const cuentas = await obtenerCuentas(uid)
    const tieneEfectivo = cuentas.some(c => c.tipo === "efectivo")

    if (tieneEfectivo) {
        return null
    }

    const referencia = doc(db, "usuarios", uid, "cuentas", "efectivo-inicial")
    const existente = await getDoc(referencia)
    if (!existente.exists()) {
        // setDoc con merge: si otra pestaña o llamada concurrente ya creó la
        // cuenta, no la sobrescribe. Evita documentos duplicados.
        await setDoc(referencia, {
            nombre: "Efectivo",
            tipo: "efectivo",
            moneda: "pen",
            saldoInicial: 0,
            estado: "activa",
            esPatrimonio: true,
            orden: 0,
            fechaCreacion: serverTimestamp()
        }, { merge: true })
    }

    cacheCapa.invalidar(uid, "cuentas")
    return referencia.id
}

export async function normalizarOrdenCuentas(uid, cuentas) {
    if (!uid || !cuentas.length || cuentas.every(c => Number.isFinite(Number(c.orden)))) return

    const ordenadas = cuentas.slice().sort((a, b) => {
        if (a.id === "efectivo-inicial") return -1
        if (b.id === "efectivo-inicial") return 1
        const fa = a.fechaCreacion?.toDate?.()?.getTime?.() || a.fechaCreacion?.seconds || 0
        const fb = b.fechaCreacion?.toDate?.()?.getTime?.() || b.fechaCreacion?.seconds || 0
        return fa - fb
    })

    const batch = writeBatch(db)
    ordenadas.forEach((cuenta, index) => {
        batch.update(doc(db, "usuarios", uid, "cuentas", cuenta.id), { orden: index })
    })
    await batch.commit()
    cacheCapa.invalidar(uid, "cuentas")
}

export async function reordenarCuentas(uid, cuentasOrdenados) {
    if (!uid || !Array.isArray(cuentasOrdenados)) return
    const batch = writeBatch(db)
    cuentasOrdenados.forEach((cuenta, index) => {
        batch.update(doc(db, "usuarios", uid, "cuentas", cuenta.id), { orden: index })
    })
    await batch.commit()
    cacheCapa.invalidar(uid, "cuentas")
}

export async function crearCuenta(uid, datos) {
    const referencia = collection(db, "usuarios", uid, "cuentas")
    const resultado = await addDoc(referencia, {
        ...datos,
        fechaCreacion: serverTimestamp()
    })
    cacheCapa.invalidar(uid, "cuentas")
    return resultado
}

export async function obtenerCuentas(uid) {
    if (!uid || typeof uid !== "string" || uid.trim() === "") {
        throw new Error("UID inválido para obtenerCuentas")
    }

    let ultimoError
    for (let intento = 0; intento < 5; intento++) {
        try {
            return await cacheCapa.obtener(uid, "cuentas", async () => {
                const referencia = collection(db, "usuarios", uid, "cuentas")
                const resultado = await getDocs(referencia)
                const cuentas = resultado.docs.map(documento => ({
                    id: documento.id,
                    ...documento.data()
                }))
                const formato = sesion.getPreferencias()?.formatoDivisa === "codigo" ? "codigo" : "simbolo"
                return resolverNombresCuentas(cuentas, formato)
            })
        } catch (error) {
            ultimoError = error
            console.warn(`[WARN] obtenerCuentas intento ${intento + 1}/5 falló:`, error.message)
            // Si es el último intento, no esperar más
            if (intento < 4) {
                await new Promise(resolve => setTimeout(resolve, 800 * (intento + 1)))
            }
        }
    }

    console.error("[ERROR] No se pudieron cargar las cuentas después de 5 intentos:", ultimoError)
    throw ultimoError
}

export async function obtenerCuenta(uid, cuentaId) {
    const referencia = doc(db, "usuarios", uid, "cuentas", cuentaId)
    const resultado = await getDoc(referencia)

    if (!resultado.exists()) return null

    return { id: resultado.id, ...resultado.data() }
}

export async function actualizarCuenta(uid, cuentaId, datos) {
    const referencia = doc(db, "usuarios", uid, "cuentas", cuentaId)
    const resultado = await updateDoc(referencia, datos)
    cacheCapa.invalidar(uid, "cuentas")
    return resultado
}

export async function eliminarCuenta(uid, cuentaId) {
    const referencia = doc(db, "usuarios", uid, "cuentas", cuentaId)
    const resultado = await deleteDoc(referencia)
    cacheCapa.invalidar(uid, "cuentas")
    invalidarNombreCuenta(cuentaId)
    return resultado
}

// ============================================
// CACHÉ DE NOMBRES DE CUENTA HISTÓRICOS
// ============================================
// Resuelve el nombre de una cuenta para mostrar en movimientos, incluso
// después de que el documento de la cuenta haya sido eliminado físicamente.
//
// Orden de resolución:
//   1. Caché en memoria (evita consultas N+1 al renderizar listas).
//   2. Documento cuentas/{cuentaId} (activa, archivada o eliminada lógicamente).
//   3. Documento cuentasHistoricas/{cuentaId} (snapshot tras eliminación física).
//   4. Fallback: "Cuenta eliminada".
//
// La caché se invalida cuando cambia el estado o nombre de una cuenta.
const nombreCuentaCache = new Map()

function cacheKey(uid, cuentaId) {
    return `${uid}:${cuentaId}`
}

export function invalidarNombreCuenta(cuentaId) {
    // Invalidar todas las entradas de este cuentaId (cualquier uid).
    for (const key of nombreCuentaCache.keys()) {
        if (key.endsWith(`:${cuentaId}`)) {
            nombreCuentaCache.delete(key)
        }
    }
}

/**
 * Obtiene el nombre para mostrar de una cuenta, con fallback a "Cuenta
 * eliminada" cuando no existe ni el documento ni el registro histórico.
 * @param {string} uid
 * @param {string} cuentaId
 * @returns {Promise<string>}
 */
export async function obtenerNombreCuenta(uid, cuentaId) {
    if (!cuentaId) return ""

    const clave = cacheKey(uid, cuentaId)
    const cached = nombreCuentaCache.get(clave)
    if (cached !== undefined) return cached

    // 1. Intentar leer el documento de cuenta (puede estar activa, archivada
    //    o eliminada lógicamente: en los tres casos el documento sigue ahí).
    try {
        const cuenta = await obtenerCuenta(uid, cuentaId)
        if (cuenta && cuenta.nombre) {
            nombreCuentaCache.set(clave, cuenta.nombre)
            return cuenta.nombre
        }
    } catch {
        // Ignorar errores de lectura: continuar con el fallback histórico.
    }

    // 2. Intentar leer el registro histórico (tras eliminación física).
    try {
        const ref = doc(db, "usuarios", uid, "cuentasHistoricas", cuentaId)
        const snap = await getDoc(ref)
        if (snap.exists() && snap.data().nombre) {
            const nombre = snap.data().nombre
            nombreCuentaCache.set(clave, nombre)
            return nombre
        }
    } catch {
        // Ignorar errores de lectura: usar fallback.
    }

    // 3. Fallback.
    nombreCuentaCache.set(clave, "Cuenta eliminada")
    return "Cuenta eliminada"
}

/**
 * Precarga nombres de varias cuentas en una sola operación para evitar
 * consultas N+1 al renderizar listas de movimientos.
 * @param {string} uid
 * @param {string[]} cuentaIds
 */
export async function precargarNombresCuentas(uid, cuentaIds) {
    if (!cuentaIds || cuentaIds.length === 0) return

    const idsPorCargar = cuentaIds.filter(id => !nombreCuentaCache.has(cacheKey(uid, id)))
    if (idsPorCargar.length === 0) return

    // Leer documentos de cuenta en batch (una consulta por ID, getDocs con
    // where no es eficiente para IDs arbitrarios; usamos getDoc individual
    // pero la caché evita repeticiones en renders posteriores).
    await Promise.all(idsPorCargar.map(id => obtenerNombreCuenta(uid, id)))
}

/**
 * Lee el nombre de cuenta de la caché en memoria, sin consultar Firestore.
 * Útil para renderizado síncrono de filas de movimiento.
 * @param {string} uid
 * @param {string} cuentaId
 * @returns {string|undefined}
 */
export function obtenerNombreCuentaCache(uid, cuentaId) {
    if (!cuentaId) return undefined
    return nombreCuentaCache.get(cacheKey(uid, cuentaId))
}

// ============================================
// BLOQUEO DE ELIMINACIÓN
// ============================================
// Permite al frontend verificar si una cuenta está siendo eliminada lógicamente
// por el callable backend, para evitar crear subcuentas durante una eliminación
// en curso. Los locks con más de 10 minutos se consideran expirados.
export async function eliminarLockExiste(uid, cuentaId) {
    const haceDiezMinutos = new Date(Date.now() - 10 * 60 * 1000)
    const lockSnap = await getDocs(
        query(
            collection(db, "usuarios", uid, "eliminaciones_en_curso"),
            where("cuentaId", "==", cuentaId),
            where("createdAt", ">", haceDiezMinutos)
        )
    )
    return !lockSnap.empty
}

// ============================================
// MOVIMIENTOS
// ============================================

export async function crearMovimiento(uid, datos) {
    const referencia = collection(db, "usuarios", uid, "movimientos")
    const resultado = await addDoc(referencia, {
        ...datos,
        fechaRegistro: serverTimestamp()
    })
    // Parchear en vez de invalidar: las vistas de Movimientos, Cuentas y
    // Dashboard se suscriben a `movimientos-actualizados` y las tres releen
    // movimientos al guardar. Invalidando, las tres perdían la caché y cada
    // una pagaba la colección entera (que no pagina). Con el parche, la
    // primera lectura repuebla y las otras dos aciertan.
    //
    // `serverTimestamp()` se resuelve en local con una estimación, así que la
    // copia cacheada puede diferir del valor final del servidor por unos
    // milisegundos. El TTL de 5 min la corrige sola.
    const movimiento = { id: resultado.id, ...datos, fechaRegistro: serverTimestamp() }
    cacheCapa.parchear(uid, "movimientos", lista => [...lista, movimiento])
    return resultado
}

export async function obtenerMovimientos(uid) {
    try {
        return await cacheCapa.obtener(uid, "movimientos", async () => {
            const referencia = collection(db, "usuarios", uid, "movimientos")
            const resultado = await getDocs(referencia)
            return resultado.docs.map(documento => ({
                id: documento.id,
                ...documento.data()
            }))
        })
    } catch (error) {
        console.error("[WARN] Error obteniendo movimientos:", error)
        throw error
    }
}

export async function actualizarMovimientoDoc(uid, movimientoId, datos) {
    const referencia = doc(db, "usuarios", uid, "movimientos", movimientoId)
    const resultado = await updateDoc(referencia, datos)
    cacheCapa.parchear(uid, "movimientos", lista =>
        lista.map(m => (m.id === movimientoId ? { ...m, ...datos } : m))
    )
    return resultado
}

export async function eliminarMovimientoDoc(uid, movimientoId) {
    const referencia = doc(db, "usuarios", uid, "movimientos", movimientoId)
    const resultado = await deleteDoc(referencia)
    cacheCapa.parchear(uid, "movimientos", lista =>
        lista.filter(m => m.id !== movimientoId)
    )
    return resultado
}

export async function restaurarDocumento(uid, coleccion, id, datos) {
    if (!datos || typeof datos !== "object") {
        throw new Error("No hay datos para restaurar")
    }
    const { id: _id, ...datosGuardados } = datos
    const referencia = doc(db, "usuarios", uid, coleccion, id)
    const resultado = await setDoc(referencia, datosGuardados)
    cacheCapa.invalidar(uid, coleccion)
    return resultado
}

// ============================================
// PREFERENCIAS DE USUARIO
// ============================================
// Usa dot notation para no pisar campos no tocados.
// Ejemplo: actualizarPreferencias(uid, { tema: 'dark' })
//          NO borra `divisaPrincipal`.
// ============================================

export async function obtenerPreferencias(uid) {
    const usuario = await obtenerUsuario(uid)
    if (!usuario) return null
    return usuario.preferencias || null
}

export async function actualizarPreferencias(uid, preferencias) {
    if (!preferencias || typeof preferencias !== "object") {
        throw new Error("Las preferencias deben ser un objeto")
    }

    const referencia = doc(db, "usuarios", uid)

    // Construimos un objeto con notación de punto para merge real
    // Ejemplo: actualizarPreferencias(uid, { tema: 'dark' })
    //          NO borra `divisaPrincipal`.
    const datosMerge = {}
    for (const [clave, valor] of Object.entries(preferencias)) {
        if (valor !== undefined) {
            datosMerge[`preferencias.${clave}`] = valor
        }
    }

    return await updateDoc(referencia, datosMerge)
}

/**
 * Guarda SOLO lo que el usuario ha cambiado de verdad.
 *
 * `actualizarPreferencias` hace merge y por eso no puede BORRAR: si el usuario
 * vuelve a marcar un default, la clave se queda en Firestore con el valor por
 * escrito. Esto la borra de verdad, de modo que un usuario recien creado tiene
 * el documento de preferencias vacio y solo crecen las claves tocadas.
 *
 * @param {string} uid
 * @param {{set?: Object, unset?: string[]}} cambios  `unset` son rutas con
 *        notación de punto ("accesibilidad.doodles").
 */
export async function aplicarPreferenciasDiff(uid, { set = {}, unset = [] } = {}) {
    const referencia = doc(db, "usuarios", uid)
    const datosMerge = {}

    for (const [clave, valor] of Object.entries(set)) {
        if (valor !== undefined) datosMerge[`preferencias.${clave}`] = valor
    }
    for (const ruta of unset) {
        if (typeof ruta === "string" && ruta.trim() !== "") {
            datosMerge[`preferencias.${ruta}`] = deleteField()
        }
    }

    // Sin cambios no se escribe nada: abrir y cerrar la configuracion sin tocar
    // nada no debe crear un documentoPreferences vacio ni generar escrituras.
    if (Object.keys(datosMerge).length === 0) return null
    return await updateDoc(referencia, datosMerge)
}

// ============================================
// CALLABLE WRAPPERS
// ============================================

// Callable de creación de subcuenta con verificación transaccional de lock.
// Garantiza atomicidad: check-lock + create-account en una sola transacción backend.
const crearSubcuentaConLockCallable = httpsCallable(functions, "crearSubcuentaConLock")

/**
 * Crea una subcuenta mediante callable transaccional que verifica el lock
 * de eliminación en la raíz de la familia.
 * @param {string} uid
 * @param {string} familiaRootId
 * @param {Object} datosCuenta
 * @returns {Promise<string>} ID de la subcuenta creada
 */
export async function crearSubcuentaConLock(uid, familiaRootId, datosCuenta) {
    const resultado = await crearSubcuentaConLockCallable({
        familiaRootId,
        datosCuenta
    })
    return resultado.data.cuentaId
}

// Callable de importación de familia completa con verificación transaccional de lock.
// Garantiza atomicidad: check-lock + create-padre+hijas en una sola transacción backend.
const importarFamiliaConLockCallable = httpsCallable(functions, "importarFamiliaConLock")

/**
 * Importa una familia completa (padre + hijas) mediante callable transaccional
 * que verifica el lock de eliminación en la raíz de la familia.
 * @param {string} uid
 * @param {string} familiaRootId - ID de la raíz de la familia (padre en Firestore)
 * @param {Object} datosPadre - Datos de la cuenta padre
 * @param {Object[]} hijas - Array de datos de las cuentas hijas
 * @returns {Promise<{padreId: string, hijasIds: string[]}>}
 */
export async function importarFamiliaConLock(uid, familiaRootId, datosPadre, hijas) {
    const resultado = await importarFamiliaConLockCallable({
        familiaRootId,
        datosPadre,
        hijas
    })
    return resultado.data
}

// Callable de importación de familia NUEVA completa con verificación transaccional de lock.
// Garantiza atomicidad: check-lock + create-padre+hijas en una sola transacción backend.
const importarNuevaFamiliaConLockCallable = httpsCallable(functions, "importarNuevaFamiliaConLock")

/**
 * Importa una familia NUEVA completa (padre + hijas) mediante callable transaccional
 * que verifica el lock de eliminación en la raíz de la familia (generada upfront).
 * @param {string} uid
 * @param {Object} datosPadre - Datos de la cuenta padre
 * @param {Object[]} hijas - Array de datos de las cuentas hijas
 * @returns {Promise<{padreId: string, hijasIds: string[]}>}
 */
export async function importarNuevaFamiliaConLock(uid, datosPadre, hijas) {
    const resultado = await importarNuevaFamiliaConLockCallable({
        datosPadre,
        hijas
    })
    return resultado.data
}

// Callable de actualización de saldos con verificación transaccional de lock.
// Garantiza atomicidad: check-lock + update-saldos en una sola transacción backend.
const aplicarCambioSaldoConLockCallable = httpsCallable(functions, "aplicarCambioSaldoConLock")

/**
 * Aplica cambios de saldo/deuda mediante callable transaccional que verifica
 * el lock de eliminación en la raíz de la familia de cada cuenta afectada.
 * @param {string} uid
 * @param {Object[]} cambios - Array de { cuentaId, campo: 'saldoInicial'|'deuda', delta: number }
 * @returns {Promise<string[]>} IDs de cuentas actualizadas
 */
export async function aplicarCambioSaldoConLock(uid, cambios) {
    const resultado = await aplicarCambioSaldoConLockCallable({ cambios })
    return resultado.data.actualizadas
}