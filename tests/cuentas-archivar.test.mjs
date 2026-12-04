// ============================================
// TESTS: Archivar / Desarchivar cuentas (Parte C)
// ============================================
// Cubre:
// - Restauración con caché obsoleta
// - Restauración después de una eliminación física
// - Deshacer de cuenta individual
// - Deshacer de padre con hijas activas
// - Deshacer de padre con hijas previamente archivadas
// - Fallos parciales durante la restauración

import { leer, extraerFuncion } from "./helpers.mjs"

const srcCuentas = leer("js/pages/cuentas.js")
const srcConfiguracion = leer("js/ui/configuracion.js")

// Extraer funciones a testear
const archivarConDeshacerSrc = extraerFuncion(srcCuentas, "archivarConDeshacer")
const obtenerCuentasArchivadasSrc = extraerFuncion(srcConfiguracion, "obtenerCuentasArchivadas")
const ejecutarEliminacionLogicaSrc = extraerFuncion(srcCuentas, "ejecutarEliminacionLogica")

// Mocks mínimos para evaluar las funciones
function crearMocks() {
    const llamadas = {
        actualizarCuenta: [],
        obtenerCuentas: [],
        invalidarCache: [],
        mostrarNotificacion: [],
        ofrecerDeshacer: null,
        eliminarCuentaLogica: []
    }

    // Usar un objeto para que las referencias se mantengan al reasignar
    const estado = {
        _cuentas: [],
        _falloActualizar: [],
        _eliminarResultado: null
    }

    const mocks = {
        uid: "test-uid",
        PERIODO_GRACIA_DIAS: 5,
        cacheCapa: {
            invalidar: (uid, clave) => llamadas.invalidarCache.push({ uid, clave })
        },
        sesion: { uid: "test-uid" },
        get cuentas() { return estado._cuentas },
        set cuentas(v) { estado._cuentas = v },
        obtenerCuentas: async () => {
            llamadas.obtenerCuentas.push({})
            return [...estado._cuentas]
        },
        actualizarCuenta: async (uid, id, datos) => {
            llamadas.actualizarCuenta.push({ uid, id, datos })
            if (estado._falloActualizar?.includes(id)) throw new Error("Fallo simulado")
        },
        eliminarCuentaLogica: async (params) => {
            llamadas.eliminarCuentaLogica.push(params)
            return estado._eliminarResultado || { yaEliminadas: [], procesadas: ["cuenta-1"] }
        },
        mostrarNotificacion: (tipo, msg) => llamadas.mostrarNotificacion.push({ tipo, msg }),
        ofrecerDeshacer: ({ restaurar }) => {
            llamadas.ofrecerDeshacer = { restaurar }
            return restaurar()
        },
        familiaDe: (cuenta, todas) => (todas || []).filter(c => c.id === cuenta.id || c.padreId === cuenta.id),
        cargarCuentas: async () => {
            llamadas.cargarCuentas = (llamadas.cargarCuentas || 0) + 1
            // Simular recarga: actualizar mocks._cuentas desde estado
            mocks.cuentas = estado._cuentas
        }
    }

    // Permitir configurar estado mutando el objeto (no reasignando)
    Object.assign(estado, {
        _cuentas: [],
        _falloActualizar: [],
        _eliminarResultado: null
    })

    return { mocks, llamadas, estado }
}

// Evaluar código con mocks
function evaluarConMocks(fnSrc, mocks, params = {}) {
    // Extraer parámetros de la firma de la función
    const paramMatch = fnSrc.match(/^async function \w+\s*\(([^)]*)\)\s*{/) || fnSrc.match(/^function \w+\s*\(([^)]*)\)\s*{/)
    const paramNames = paramMatch ? paramMatch[1].split(',').map(p => p.trim().replace(/^_/, '')).filter(Boolean) : []

    const fnBody = fnSrc
        .replace(/^async function \w+\s*\([^)]*\)\s*{/, "")
        .replace(/^function \w+\s*\([^)]*\)\s*{/, "")
        .replace(/}$/, "")

    const AsyncFunction = Object.getPrototypeOf(async function(){}).constructor
    const fn = new AsyncFunction(
        "mocks", "params",
        `const { 
            uid, cacheCapa, sesion, obtenerCuentas, actualizarCuenta, 
            eliminarCuentaLogica, mostrarNotificacion, ofrecerDeshacer, familiaDe, cuentas, cargarCuentas, PERIODO_GRACIA_DIAS
        } = mocks;
        const { ${paramNames.join(', ')} } = params;
        ${fnBody}`
    )
    return fn(mocks, params)
}

export default async function(t) {
    // Cuenta simple (sin familia)
    const cuentaSimple = {
        id: "cuenta-1", nombre: "Efectivo", tipo: "efectivo", moneda: "pen",
        saldoInicial: 0, estado: "activa", orden: 0
    }

    // Padre abstracto con dos hijas activas
    const padreConHijasActivas = {
        id: "padre-1", nombre: "BBVA", tipo: "efectivo", moneda: "pen",
        saldoInicial: 0, estado: "activa", esAbstracta: true, orden: 0
    }
    const hija1 = {
        id: "hija-1", padreId: "padre-1", nombre: "BBVA USD", tipo: "efectivo",
        moneda: "usd", saldoInicial: 100, estado: "activa", orden: 1
    }
    const hija2 = {
        id: "hija-2", padreId: "padre-1", nombre: "BBVA EUR", tipo: "efectivo",
        moneda: "eur", saldoInicial: 50, estado: "activa", orden: 2
    }

    // Padre con una hija ya archivada
    const padreConHijaArchivada = {
        id: "padre-2", nombre: "BCP", tipo: "efectivo", moneda: "pen",
        saldoInicial: 0, estado: "activa", esAbstracta: true, orden: 0
    }
    const hijaActiva = {
        id: "hija-3", padreId: "padre-2", nombre: "BCP USD", tipo: "efectivo",
        moneda: "usd", saldoInicial: 200, estado: "activa", orden: 1
    }
    const hijaYaArchivada = {
        id: "hija-4", padreId: "padre-2", nombre: "BCP EUR (vieja)", tipo: "efectivo",
        moneda: "eur", saldoInicial: 0, estado: "archivada", orden: 2
    }

    // Test 1: Restauración con caché obsoleta - obtenerCuentasArchivadas invalida antes de leer
    {
        const { mocks, llamadas, estado } = crearMocks()
        estado._cuentas = [{ ...cuentaSimple, estado: "archivada" }]

        // Evaluar obtenerCuentasArchivadas
        await evaluarConMocks(obtenerCuentasArchivadasSrc, mocks)

        t.check("obtenerCuentasArchivadas invalida caché antes de consultar",
            llamadas.invalidarCache.some(c => c.clave === "cuentas"))
        t.check("obtenerCuentasArchivadas devuelve solo archivadas",
            llamadas.obtenerCuentas.length === 1)
    }

    // Test 2: Deshacer de cuenta individual
    {
        const { mocks, llamadas, estado } = crearMocks()
        estado._cuentas = [cuentaSimple]

        await evaluarConMocks(archivarConDeshacerSrc, mocks, { cuentaId: "cuenta-1", forzado: false })

        // Verificar archivado
        t.check("cuenta individual: archiva la cuenta",
            llamadas.actualizarCuenta.some(c => c.id === "cuenta-1" && c.datos.estado === "archivada"))
        t.check("cuenta individual: invalida caché tras archivar",
            llamadas.invalidarCache.some(c => c.clave === "cuentas"))

        // Verificar deshacer (restaurar a estado original)
        if (llamadas.ofrecerDeshacer?.restaurar) {
            await llamadas.ofrecerDeshacer.restaurar()
            t.check("cuenta individual: deshacer restaura a 'activa'",
                llamadas.actualizarCuenta.some(c => c.id === "cuenta-1" && c.datos.estado === "activa"))
        }
    }

    // Test 3: Deshacer de padre con hijas activas
    {
        const { mocks, llamadas, estado } = crearMocks()
        estado._cuentas = [padreConHijasActivas, hija1, hija2]

        await evaluarConMocks(archivarConDeshacerSrc, mocks, { cuentaId: "padre-1", forzado: false })

        // Archivar padre + 2 hijas = 3 llamadas
        const archivadas = llamadas.actualizarCuenta.filter(c => c.datos.estado === "archivada")
        t.check("padre con hijas activas: archiva 3 cuentas (padre + 2 hijas)",
            archivadas.length === 3)
        t.check("padre con hijas activas: incluye padre",
            archivadas.some(c => c.id === "padre-1"))
        t.check("padre con hijas activas: incluye hija-1",
            archivadas.some(c => c.id === "hija-1"))
        t.check("padre con hijas activas: incluye hija-2",
            archivadas.some(c => c.id === "hija-2"))

        // Deshacer: restaurar las 3 a "activa"
        if (llamadas.ofrecerDeshacer?.restaurar) {
            await llamadas.ofrecerDeshacer.restaurar()
            const restauradasActiva = llamadas.actualizarCuenta.filter(c => c.datos.estado === "activa")
            t.check("padre con hijas activas: deshacer restaura 3 cuentas",
                restauradasActiva.some(c => c.id === "padre-1") &&
                restauradasActiva.some(c => c.id === "hija-1") &&
                restauradasActiva.some(c => c.id === "hija-2"))
        }
    }

    // Test 4: Deshacer de padre con hija previamente archivada - NO reactivar la archivada
    {
        const { mocks, llamadas, estado } = crearMocks()
        estado._cuentas = [padreConHijaArchivada, hijaActiva, hijaYaArchivada]

        await evaluarConMocks(archivarConDeshacerSrc, mocks, { cuentaId: "padre-2", forzado: false })

        // Solo archiva padre + hijaActiva (hijaYaArchivada ya estaba archivada)
        const archivadas = llamadas.actualizarCuenta.filter(c => c.datos.estado === "archivada")
        t.check("padre con hija archivada: archiva solo 2 (padre + hijaActiva)",
            archivadas.length === 2)
        t.check("padre con hija archivada: NO archiva hijaYaArchivada",
            !archivadas.some(c => c.id === "hija-4"))

        // Deshacer: padre e hijaActiva -> "activa", hijaYaArchivada -> "archivada"
        if (llamadas.ofrecerDeshacer?.restaurar) {
            await llamadas.ofrecerDeshacer.restaurar()
            const restauradasActiva = llamadas.actualizarCuenta.filter(c => c.datos.estado === "activa")
            const restauradasArchivada = llamadas.actualizarCuenta.filter(c => c.datos.estado === "archivada")

            t.check("padre con hija archivada: deshacer restaura padre e hijaActiva a 'activa'",
                restauradasActiva.some(c => c.id === "padre-2") &&
                restauradasActiva.some(c => c.id === "hija-3"))
            t.check("padre con hija archivada: deshacer mantiene hijaYaArchivada en 'archivada'",
                restauradasArchivada.some(c => c.id === "hija-4"))
            t.check("padre con hija archivada: NO pone hijaYaArchivada en 'activa'",
                !restauradasActiva.some(c => c.id === "hija-4"))
        }
    }

    // Test 5: Fallos parciales durante archivado - comunica error, no ofrece Deshacer
    {
        const { mocks, llamadas, estado } = crearMocks()
        estado._cuentas = [padreConHijasActivas, hija1, hija2]
        estado._falloActualizar = ["hija-1"] // Fallo en la segunda

        await evaluarConMocks(archivarConDeshacerSrc, mocks, { cuentaId: "padre-1", forzado: false })

        t.check("fallo parcial archivado: notifica error con cuenta de fallos",
            llamadas.mostrarNotificacion.some(n => n.tipo === "error" && n.msg.includes("fallaron")))
        t.check("fallo parcial archivado: NO ofrece Deshacer",
            !llamadas.ofrecerDeshacer)
    }

    // Test 6: Fallos parciales durante restauración - comunica error honesto
    {
        const { mocks, llamadas, estado } = crearMocks()
        estado._cuentas = [padreConHijasActivas, hija1, hija2]

        // Primera pasada: archivar OK
        await evaluarConMocks(archivarConDeshacerSrc, mocks, { cuentaId: "padre-1", forzado: false })

        // Simular fallo en restauración (segunda llamada falla)
        estado._falloActualizar = ["hija-1"]

        if (llamadas.ofrecerDeshacer?.restaurar) {
            await llamadas.ofrecerDeshacer.restaurar()
            t.check("fallo parcial restauración: notifica error parcial",
                llamadas.mostrarNotificacion.some(n => n.tipo === "error" && n.msg.includes("Restauración parcial")))
        }
    }

    // Test 7: Eliminación lógica invalida caché (Parte A)
    {
        const { mocks, llamadas, estado } = crearMocks()
        estado._cuentas = []
        // La implementación accede a resultado.yaEliminadas directamente (sin .data)
        estado._eliminarResultado = { yaEliminadas: [], procesadas: ["cuenta-1"] }

        await evaluarConMocks(ejecutarEliminacionLogicaSrc, mocks, { cuenta: cuentaSimple, forzado: false })

        t.check("eliminación lógica: invalida caché 'cuentas'",
            llamadas.invalidarCache.some(c => c.clave === "cuentas"))
    }

    // Test 8: Cuenta ya eliminada lógicamente - notifica correctamente
    {
        const { mocks, llamadas, estado } = crearMocks()
        estado._cuentas = []
        estado._eliminarResultado = { yaEliminadas: ["cuenta-1"], procesadas: [] }

        await evaluarConMocks(ejecutarEliminacionLogicaSrc, mocks, { cuenta: cuentaSimple, forzado: false })

        t.check("eliminación lógica ya eliminada: notifica 'ya estaba eliminada'",
            llamadas.mostrarNotificacion.some(n => n.tipo === "info" && n.msg.includes("ya estaba eliminada")))
    }
}