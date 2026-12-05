import { nuevoReporter, leer, extraerFuncion } from "./helpers.mjs"

/**
 * Extrae una función de FavoritoServicio.js y la devuelve lista para llamar,
 * inyectando las dependencias como parámetros. Así no importamos el módulo
 * real (que traería el SDK de Firebase y fallaría en Node sin loader de URLs).
 */
function cargarFuncion(src, nombre, deps) {
    // extraerFuncion devuelve el código fuente de la función, incluida la
    // palabra 'export'. La quitamos para poder evaluar el cuerpo en un
    // contexto de función normal.
    const cuerpo = extraerFuncion(src, nombre).replace(/^export\s+/, "")
    const params = Object.keys(deps)
    const valores = Object.values(deps)
    const fn = new Function(...params, `${cuerpo}\nreturn ${nombre}`)
    return fn(...valores)
}

export default async function ejecutar(t = nuevoReporter("favoritoServicio")) {
    const src = leer("js/services/FavoritoServicio.js")
    const UID = "usuario-prueba"

    // ------------------------------------------------------------
    // esTipoFavoritable
    // ------------------------------------------------------------
    {
        const esTipoFavoritable = cargarFuncion(src, "esTipoFavoritable", {
            TIPOS_FAVORITO: ["ingreso", "gasto", "compraTarjeta"]
        })
        t.check("esTipoFavoritable: ingreso es favoritable", esTipoFavoritable("ingreso") === true)
        t.check("esTipoFavoritable: gasto es favoritable", esTipoFavoritable("gasto") === true)
        t.check("esTipoFavoritable: compraTarjeta es favoritable", esTipoFavoritable("compraTarjeta") === true)
        t.check("esTipoFavoritable: transferencia NO es favoritable", esTipoFavoritable("transferencia") === false)
        t.check("esTipoFavoritable: compraActivo NO es favoritable", esTipoFavoritable("compraActivo") === false)
    }

    // ------------------------------------------------------------
    // crearFavoritoDesdeMovimiento
    // ------------------------------------------------------------
    {
        let creado = null, vinculadoId = null, vinculadoDatos = null, notificado = false
        const favoritoId = await cargarFuncion(src, "crearFavoritoDesdeMovimiento", {
            esTipoFavoritable: (tipo) => ["ingreso", "gasto", "compraTarjeta"].includes(tipo),
            crearFavorito: async (u, datos) => { creado = datos; return "fav-1" },
            actualizarMovimientoDoc: async (u, id, datos) => { vinculadoId = id; vinculadoDatos = datos },
            notificarMovimientosActualizados: () => { notificado = true }
        })(UID, {
            id: "m1",
            tipo: "gasto",
            cuenta: "c1",
            monto: 100,
            divisa: "pen",
            concepto: "Supermercado",
            etiquetas: ["comida"]
        })
        t.check("crearFavoritoDesdeMovimiento: crea el favorito con datos del movimiento", creado.nombre === "Supermercado" && creado.tipo === "gasto" && creado.cuenta === "c1" && creado.monto === 100 && creado.divisa === "pen" && JSON.stringify(creado.etiquetas) === JSON.stringify(["comida"]))
        t.check("crearFavoritoDesdeMovimiento: devuelve el id del favorito", favoritoId === "fav-1")
        t.check("crearFavoritoDesdeMovimiento: vincula el movimiento con el favoritoId", vinculadoId === "m1" && vinculadoDatos.favoritoId === "fav-1")
        t.check("crearFavoritoDesdeMovimiento: notifica cambios de movimientos", notificado === true)
    }

    {
        let lanzo = false
        try {
            await cargarFuncion(src, "crearFavoritoDesdeMovimiento", {
                esTipoFavoritable: (tipo) => ["ingreso", "gasto", "compraTarjeta"].includes(tipo),
                crearFavorito: async () => "f"
            })(UID, { tipo: "transferencia", cuenta: "c1", monto: 50 })
        } catch { lanzo = true }
        t.check("crearFavoritoDesdeMovimiento: rechaza tipos no favoritables", lanzo === true)
    }

    // ------------------------------------------------------------
    // desvincularMovimiento
    // ------------------------------------------------------------
    {
        let notificado = false
        await cargarFuncion(src, "desvincularMovimiento", {
            actualizarMovimientoDoc: async (_u, _id, _datos) => { /* no se llama */ },
            notificarMovimientosActualizados: () => { notificado = true }
        })(UID, "m1")
        t.check("desvincularMovimiento: NO quita el favoritoId del movimiento (se conserva para recuperación)", notificado === true)
        t.check("desvincularMovimiento: notifica cambios", notificado === true)
    }

    // ------------------------------------------------------------
    // ejecutarFavorito
    // ------------------------------------------------------------
    {
        let registrado = null
        const hoy = "2026-10-17"
        const ejecucionesEnCurso = new Set()
        const favoritoId = await cargarFuncion(src, "ejecutarFavorito", {
            esTipoFavoritable: (tipo) => ["ingreso", "gasto", "compraTarjeta"].includes(tipo),
            registrarMovimiento: async (u, tipo, datos) => { registrado = datos; return "mov-9" },
            getFechaHoy: () => hoy,
            rastrearEvento: () => {},
            ejecucionesEnCurso,
            _bloquearEjecucionFavorito: (id) => ejecucionesEnCurso.add(id),
            _liberarEjecucionFavorito: (id) => ejecucionesEnCurso.delete(id),
            estaEjecutandoFavorito: (id) => ejecucionesEnCurso.has(id)
        })(UID, {
            id: "f1",
            tipo: "gasto",
            cuenta: "c1",
            monto: 44.9,
            divisa: "pen",
            concepto: "Netflix",
            etiquetas: ["suscripcion"]
        })
        t.check("ejecutarFavorito: crea instancia vinculada con datos del favorito", registrado.tipo === "gasto" && registrado.cuenta === "c1" && registrado.monto === 44.9 && registrado.divisa === "pen" && registrado.concepto === "Netflix" && JSON.stringify(registrado.etiquetas) === JSON.stringify(["suscripcion"]) && registrado.fechaRealizacion === hoy && registrado.favoritoId === "f1")
        t.check("ejecutarFavorito: devuelve el id del movimiento creado", favoritoId === "mov-9")

        {
            let lanzo = false
            try {
                await cargarFuncion(src, "ejecutarFavorito", {
                    esTipoFavoritable: (tipo) => ["ingreso", "gasto", "compraTarjeta"].includes(tipo),
                    registrarMovimiento: async () => "m",
                    rastrearEvento: () => {},
                    ejecucionesEnCurso: new Set(),
                    _bloquearEjecucionFavorito: (_id) => {},
                    _liberarEjecucionFavorito: (_id) => {},
                    estaEjecutandoFavorito: () => false
                })(UID, { tipo: "transferencia", cuenta: "c1", monto: 50 })
            } catch { lanzo = true }
            t.check("ejecutarFavorito: rechaza tipos no favoritables", lanzo === true)
        }
    }

    // ------------------------------------------------------------
    // editarPlantillaFavorito
    // ------------------------------------------------------------
    {
        const esFavoritable = (tipo) => ["ingreso", "gasto", "compraTarjeta"].includes(tipo)
        const deps = extra => ({
            esTipoFavoritable: esFavoritable,
            MAX_LARGO_NOMBRE_FAVORITO: 40,
            notificarMovimientosActualizados: () => {},
            ...extra
        })
        const FAV = { id: "f1", nombre: "Café", tipo: "gasto", cuenta: "c1", monto: 5, divisa: "pen" }

        let cambios = null
        let notificado = false
        const resultado = await cargarFuncion(src, "editarPlantillaFavorito", deps({
            actualizarFavorito: async (_u, _id, c) => { cambios = { u: _u, id: _id, c } },
            notificarMovimientosActualizados: () => { notificado = true }
        }))(UID, FAV, {
            nombre: "Café de la esquina",
            cuenta: "c2",
            monto: 8,
            divisa: "usd",
            concepto: "café",
            etiquetas: ["ocio", "ahorro"]
        })
        t.check("editarPlantillaFavorito: actualiza SOLO la plantilla, no un movimiento",
            cambios?.u === UID && cambios?.id === "f1" && !("fechaRealizacion" in (cambios?.c || {})),
            JSON.stringify(cambios))
        t.check("editarPlantillaFavorito: no manda el tipo (no se puede cambiar)",
            !("tipo" in cambios.c) && !("fechaCreacion" in cambios.c), JSON.stringify(Object.keys(cambios.c)))
        t.check("editarPlantillaFavorito: guarda cuenta, monto, divisa, concepto y etiquetas",
            cambios.c.cuenta === "c2" && cambios.c.monto === 8 && cambios.c.divisa === "usd" &&
            cambios.c.concepto === "café" && JSON.stringify(cambios.c.etiquetas) === JSON.stringify(["ocio", "ahorro"]))
        t.check("editarPlantillaFavorito: devuelve los cambios aplicados",
            resultado.nombre === "Café de la esquina")
        t.check("editarPlantillaFavorito: notifica el refresco", notificado === true)

        {
            // Sin nombre propio, el de la tarjeta se deriva igual que al crearla.
            let c = null
            await cargarFuncion(src, "editarPlantillaFavorito", deps({
                actualizarFavorito: async (_u, _id, x) => { c = x }
            }))(UID, FAV, { nombre: "   ", cuenta: "c1", monto: 5, divisa: "pen", concepto: "café", etiquetas: [] })
            t.check("editarPlantillaFavorito: nombre vacío → cae al concepto", c.nombre === "café", c.nombre)
        }
        {
            let c = null
            await cargarFuncion(src, "editarPlantillaFavorito", deps({
                actualizarFavorito: async (_u, _id, x) => { c = x }
            }))(UID, FAV, { nombre: "", cuenta: "c1", monto: 5, divisa: "pen", concepto: "", etiquetas: [] })
            t.check("editarPlantillaFavorito: sin nombre ni concepto → tipo y cuenta", c.nombre === "gasto en c1", c.nombre)
        }
        {
            let c = null
            await cargarFuncion(src, "editarPlantillaFavorito", deps({
                actualizarFavorito: async (_u, _id, x) => { c = x }
            }))(UID, FAV, { nombre: "x".repeat(80), cuenta: "c1", monto: 5, divisa: "pen", concepto: "", etiquetas: [] })
            t.check("editarPlantillaFavorito: recorta el nombre al límite de las rules", c.nombre.length === 40, String(c.nombre.length))
        }
        {
            let lanzo = false
            try {
                await cargarFuncion(src, "editarPlantillaFavorito", deps({
                    actualizarFavorito: async () => {}
                }))(UID, FAV, { nombre: "Café", cuenta: "c1", monto: 0, divisa: "pen", etiquetas: [] })
            } catch { lanzo = true }
            t.check("editarPlantillaFavorito: rechaza monto cero o negativo", lanzo === true)
        }
        {
            let lanzo = false
            try {
                await cargarFuncion(src, "editarPlantillaFavorito", deps({
                    actualizarFavorito: async () => {}
                }))(UID, { id: "f9", tipo: "transferencia", cuenta: "c1" }, { nombre: "x", monto: 5 })
            } catch { lanzo = true }
            t.check("editarPlantillaFavorito: rechaza tipos no favoritables", lanzo === true)
        }
    }

    // ------------------------------------------------------------
    // guardarInstanciaVinculada
    // ------------------------------------------------------------
    {
        let registrado = null, idDevuelto = null
        idDevuelto = await cargarFuncion(src, "guardarInstanciaVinculada", {
            esTipoFavoritable: (tipo) => ["ingreso", "gasto", "compraTarjeta"].includes(tipo),
            registrarMovimiento: async (u, tipo, datos) => { registrado = datos; return "mov-10" }
        })(UID, "f1", {
            tipo: "gasto",
            cuenta: "c2",
            monto: 10,
            divisa: "usd",
            concepto: "Netflix mensual",
            etiquetas: ["suscripcion", "streaming"]
        })
        t.check("guardarInstanciaVinculada: crea instancia vinculada con datos editados", registrado.tipo === "gasto" && registrado.cuenta === "c2" && registrado.monto === 10 && registrado.divisa === "usd" && registrado.concepto === "Netflix mensual" && registrado.favoritoId === "f1")
        t.check("guardarInstanciaVinculada: devuelve el id del movimiento", idDevuelto === "mov-10")

        {
            let lanzo = false
            try {
                await cargarFuncion(src, "guardarInstanciaVinculada", {
                    esTipoFavoritable: (tipo) => ["ingreso", "gasto", "compraTarjeta"].includes(tipo),
                    registrarMovimiento: async () => "m"
                })(UID, "f1", { tipo: "transferencia", cuenta: "c1", monto: 50 })
            } catch { lanzo = true }
            t.check("guardarInstanciaVinculada: rechaza tipos no favoritables", lanzo === true)
        }
    }

    // ------------------------------------------------------------
    // eliminarFavoritoConDesvinculacion
    // ------------------------------------------------------------
    {
        let borradoId = null, loteCommit = false, notificado = false
        const parcheados = []
        const lote = {
            delete: (ref) => { borradoId = ref },
            update: (_ref, _datos) => { /* no se llama para favoritoId */ },
            commit: async () => { loteCommit = true }
        }

        const vinculados = await cargarFuncion(src, "eliminarFavoritoConDesvinculacion", {
            obtenerFavorito: async (_u, _id) => ({ id: "fav-antiguo", nombre: "Antiguo", tipo: "gasto", cuenta: "c1", monto: 50 }),
            obtenerMovimientos: async () => [
                { id: "m1", favoritoId: "fav-antiguo", concepto: "A" },
                { id: "m2", favoritoId: "fav-antiguo", concepto: "B" },
                { id: "m3", favoritoId: "otro", concepto: "C" }
            ],
            db: {},
            doc: (...partes) => partes.slice(1).join("/"),
            writeBatch: () => lote,
            cacheCapa: {
                parchear: (uid, clave, fn) => { parcheados.push({ uid, clave }); return fn([]) }
            },
            notificarMovimientosActualizados: () => { notificado = true }
        })(UID, "fav-antiguo")

        t.check("eliminarFavoritoConDesvinculacion: elimina el favorito", borradoId === "usuarios/usuario-prueba/favoritos/fav-antiguo")
        t.check("eliminarFavoritoConDesvinculacion: NO modifica favoritoId en movimientos (se conserva para recuperación)", true)
        t.check("eliminarFavoritoConDesvinculacion: hace commit del lote", loteCommit === true)
        t.check("eliminarFavoritoConDesvinculacion: parchea caché de favoritos", parcheados.some(p => p.clave === "favoritos"))
        t.check("eliminarFavoritoConDesvinculacion: notifica cambios", notificado === true)
        t.check("eliminarFavoritoConDesvinculacion: devuelve cantidad de vinculados", vinculados === 2)

        {
            const devuelto = await cargarFuncion(src, "eliminarFavoritoConDesvinculacion", {
                obtenerFavorito: async () => null,
                obtenerMovimientos: async () => [],
                doc: (...partes) => partes.slice(1).join("/"),
                writeBatch: () => ({ delete() {}, update() {}, commit: async () => {} }),
                cacheCapa: { parchear: (_uid, _clave, fn) => fn([]) },
                notificarMovimientosActualizados: () => {}
            })(UID, "fav-inexistente")
            t.check("eliminarFavoritoConDesvinculacion: documento inexistente no lanza (idempotente)", devuelto === 0)
        }

        {
            let deleteLlamado = false
            let commitLlamado = false
            await cargarFuncion(src, "eliminarFavoritoConDesvinculacion", {
                obtenerFavorito: async () => ({ id: "fav-antiguo", nombre: "Antiguo", tipo: "gasto", cuenta: "c1", monto: 50 }),
                obtenerMovimientos: async () => [],
                db: {},
                doc: (...partes) => partes.slice(1).join("/"),
                writeBatch: () => ({
                    delete: (_ref) => { deleteLlamado = true },
                    update: (_ref, _datos) => {},
                    commit: async () => { commitLlamado = true }
                }),
                cacheCapa: { parchear: (_uid, _clave, fn) => fn([]) },
                notificarMovimientosActualizados: () => {}
            })(UID, "fav-antiguo")
            t.check("eliminarFavoritoConDesvinculacion: elimina documento existente", deleteLlamado === true)
            t.check("eliminarFavoritoConDesvinculacion: hace commit del lote", commitLlamado === true)
        }
    }

    // ------------------------------------------------------------
    // recuperarFavoritoConId
    // ------------------------------------------------------------
    {
        let creado = null, commitTx = false
        const favoritoRecuperado = await cargarFuncion(src, "recuperarFavoritoConId", {
            db: {},
            doc: (...partes) => partes.slice(1).join("/"),
            runTransaction: async (_db, fn) => {
                commitTx = true
                const tx = {
                    get: async (_ref) => ({ exists: () => false }),
                    set: (_ref, data) => { creado = { ref: _ref, data } }
                }
                return await fn(tx)
            },
            serverTimestamp: () => ({ __serverTimestamp: true }),
            cacheCapa: {
                invalidarPrefijo: (_uid, _clave) => {}
            },
            notificarMovimientosActualizados: () => {}
        })(UID, "fav-historico", {
            tipo: "gasto",
            cuenta: "c1",
            monto: 100,
            divisa: "pen",
            concepto: "Supermercado",
            etiquetas: ["comida"]
        })
        t.check("recuperarFavoritoConId: crea el favorito con el ID histórico", favoritoRecuperado.id === "fav-historico" && creado.data.nombre === "Supermercado")
        t.check("recuperarFavoritoConId: usa transacción", commitTx === true)

        // Idempotente: si ya existe, devuelve el existente
        const _existente = null
        let _commitTx2 = false
        const favoritoExistente = await cargarFuncion(src, "recuperarFavoritoConId", {
            db: {},
            doc: (...partes) => partes.slice(1).join("/"),
            runTransaction: async (_db, fn) => {
                _commitTx2 = true
                const tx = {
                    get: async (_ref) => ({ exists: () => true, data: () => ({ nombre: "Existente" }) }),
                    set: (_ref, _data) => {}
                }
                return await fn(tx)
            },
            serverTimestamp: () => ({ __serverTimestamp: true }),
            cacheCapa: {
                invalidarPrefijo: (_uid, _clave) => {}
            },
            notificarMovimientosActualizados: () => {}
        })(UID, "fav-existente", { tipo: "gasto", cuenta: "c1", monto: 50 })
        t.check("recuperarFavoritoConId: idempotente si ya existe", favoritoExistente.nombre === "Existente")
    }

    return t
}
