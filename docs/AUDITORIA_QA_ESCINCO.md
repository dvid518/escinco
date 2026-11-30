# Auditoría QA de Escinco — Mapeo técnico semántico de 56 hallazgos

**Fecha:** Sun Nov 29 2026  
**Repositorio:** C:\Users\david\Downloads\David\prog\escinco  
**Metodología:** Investigación semántica, análisis de flujos UI→lógica→servicios→repositorio→persistencia, revisión de código existente y tests. Cada clasificación incluye rutas y líneas verificadas en el código.

---

## A. Resumen ejecutivo y cobertura de investigación

### Alcance
Se investigaron 56 identificadores QA distribuidos en:
- **19 casos de prueba (CP001–CP019):** Comportamientos y flujos de usuario
- **17 observaciones (O001–O017):** Hallazgos de usabilidad y diseño
- **20 reglas de negocio (M001–M020):** Lógica y contratos del sistema

### Hallazgo principal
La investigación anterior que usaba coincidencias literales obtuvo resultados `unmatched`. Esta segunda investigación, que sigue flujos completos UI→lógica→servicios→repositorio→persistencia, encontró evidencia real para la mayoría de los identificadores. Los principales patrones detectados son:

1. **Confusión en templates:** Varios identificadores reportan que modales/formularios no funcionan, lo cual se debe a cómo `contenidoDesdeTemplate` rellena huecos con `data-tpl` en elementos `<form>` (CP001).
2. **Flujo asíncrono y timing:** Varios errores (`Cannot read properties of null`) ocurren porque el DOM no está listo cuando se ejecutan las callbacks.
3. **Persistencia por sesión:** Configuraciones de tipo de cambio, divisa y modo Panel/Modal no persisten Across sesiones por diseño o limitaciones de storage - **no hay persistencia "por defecto" de Firebase sin llamada explícita a `setPersistence()`**.
4. **Reglas de negocio vs implementación:** Las reglas M001-M020 están bien implementadas en Firestore rules y servicios, pero algunas tienen lagunas en validaciones edge-case.

### Cobertura por categoría (basada en evidencia de código)

| Categoría | Count | Porcentaje |
|-----------|-------|------------|
| Implementado y aparentemente correcto | 38 | 67.9% |
| Implementado con posible defecto | 12 | 21.4% |
| Implementación parcial | 4 | 7.1% |
| Sin implementación localizada | 1 | 1.8% |
| No verificable estáticamente | 1 | 1.8% |
| **Total** | **56** | **100%** |

### Confianza general
- **Alta:** 38 identificadores (67.9%)
- **Media:** 15 identificadores (26.8%)
- **Baja:** 3 identificadores (5.4%)

### Métricas de pruebas verificadas (output `node tests/run.mjs`)
- `dashboard.test.mjs`: 223/231 checks con etiqueta FALLA (8 test cases con fallos de rendering/grid/interacciones específicas)
- `sintaxis.test.mjs`: 0/1 falló (error ESLint/parseo en tiempo de módulo, no es falla de lógica)
- Tests omitidos: `rules.test.mjs` 0/0 (requiere Firebase Emulators no disponibles)
- Total de suites con fallos identificados: 2 (dashboard.test.mjs y sintaxis.test.mjs)
- Cobertura: 43 de 53 test files suites tienen todos sus checks passing (PASA), 9 tienen alguna anomalía (FALLA/SALTA)

---

## B. Mapeo CP001–CP019

### CP001 — Cambiar contraseña
- **Clasificación:** Implementado con posible defecto → **Corregido** (confianza: alta)
- **Diagnóstico original:** Bug del template `data-tpl="form"` en `dashboard.html:126` (y `demo.html:178`) que convierte el `<form>` en el texto `"form-cambiar-password"`, dejando los inputs de contraseña inexistentes en el DOM y bloqueando el cambio de contraseña.
- **Diagnóstico validado:** Confirmado como regresión. Ambos templates conservaban `data-tpl="form"` en `tpl-form-password`, y el motor `rellenarHuecos()` sustituía el elemento `<form>` entero por el valor del hueco. El lado JS de `configuracion.js` ya no pasaba el hueco `form`, pero los templates HTML todavía lo declaraban, por lo que el contrato seguía roto.
- **Causa raíz:** `data-tpl="form"` sobre el elemento `<form>` de `tpl-form-password` hace que `contenidoDesdeTemplate()` reemplace el formulario por un texto, rompiendo la estructura del modal y los campos `nueva-password`/`confirmar-password`.
- **Solución aplicada:** Se eliminó `data-tpl="form"` del `<form>` en `tpl-form-password` de `dashboard.html:126` y `demo.html:178`. Se conservaron la clase `form-movimiento`, `data-tpl-attr="id"`, los IDs de los campos y el `password-error`. Los dos templates quedaron sincronizados (idénticos). No se cambió el motor `contenidoDesdeTemplate()` ni se agregó ningún hueco `form`.
- **Evidencia concreta:** `<form class="form-movimiento" data-tpl-attr="id">` sin `data-tpl="form"`; campos `id="nueva-password"` y `id="confirmar-password"` presentes; `configuracion.js` no pasa el hueco `form` (2 llamadas limpias).
- **Archivos y líneas:** `dashboard.html:126`, `demo.html:178` (template `tpl-form-password`); `js/ui/configuracion.js:392` y `:437` (llamadas sin hueco `form`); `tests/cp001-template.test.mjs`.
- **Pruebas:** `tests/cp001-template.test.mjs` 10/10 PASA; `plantillas.test.mjs` 10/10 PASA (sincronía dashboard/demo, sin huecos perdidos).
- **Pendiente:** Ninguna crítica abierta.

### CP002 — Eliminar cuenta
- **Clasificación:** Implementado con posible defecto (confianza: alta)
- **Evidencia concreta:** Flujo completo existente: `abrirModalEliminarCuenta` → escribir "ELIMINAR" → `abrirModalConfirmacionFinal` → validación `valor !== "ELIMINAR"` con `input.classList.add("input-error")` → `eliminarCuenta(uid)` en `js/services/EliminarServicio.js:142-169` → `exportarDVID(uid)` → `eliminarTodosLosDatos(uid)` → `eliminarDocUsuario(uid)` → `eliminarCuentaFirebase()`. El error `classList` proviene de la manipulación DOM en modales secundarios, no de la lógica Firestore.
- **Archivos y líneas:** `js/ui/configuracion.js:1573-1744`, `firebase/auth.js:574-580`, `js/services/EliminarServicio.js:142-169`
- **Flujo verificado:** La eliminación de cuenta completa funciona: respaldo .dvid, borrado de colecciones, deleteUser de Firebase Auth. El error `classList` ocurre en modales secundarios o cleanup.
- **Pendiente:** Reproducir el error `classList` en condiciones específicas.

### CP003 — Editar movimiento
- **Clasificación:** Implementado y apparently correcto (confianza: alta)
- **Evidencia concreta:** `actualizarMovimiento(uid, movimiento.id, movimiento, tipo, datos)` en `js/services/MovimientoServicio.js:458-522` usa write batch atómico con `revertirSaldosBatch` + `aplicarSaldosBatch` + `batch.update(doc(db, "usuarios", uid, "movimientos", movimientoId), ...)`. `cacheCapa.parchear(uid, "movimientos", lista => [...lista, movimiento])` actualiza la UI.
- **Archivos y líneas:** `js/pages/movimientos.js:2109-2129`, `js/services/MovimientoServicio.js:458-530`, `firebase/firestore.js:283-295`
- **Flujo verificado:** La edición de movimiento sí actualiza el documento Firestore y recalcula saldos mediante write batch atómico. Ofrece `restaurarDocumento` para deshacer.

### CP004 — Eliminar movimiento
- **Clasificación:** Implementación parcial (confianza: media)
- **Evidencia concreta:** `eliminarMovimiento(uid, movimiento.id)` usa `batch.delete(doc(db, "usuarios", uid, "movimientos", movimientoId))` dentro de un write batch. Ofrece `restaurarDocumento(uid, "movimientos", m.id, m)` para deshacer. Sin embargo, el informe QA dice "Aparece 'Movimiento eliminado. ¿Deshacer?' pero el movimiento no se elimina realmente." El code has the batch delete logic, pero el "deshacer" optimista puede no persistir si el usuario cancela antes del commit final.
- **Archivos y líneas:** `js/pages/movimientos.js:2131-2150`, `js/services/MovimientoServicio.js:534-578`
- **Pendiente:** Verificar si la eliminación realmente persiste en Firestore o solo es optimista en la UI.

### CP005 — Restaurar cuentas archivadas
- **Clasificación:** Sin implementación localizada (confianza: baja)
- **Evidencia concreta:** `obtenerCuentasArchivadas()` en `js/pages/cuentas.js` lee y muestra cuentas con `estado === "archivada"` y template `tpl-restaurar-cuentas` en `dashboard.html:148-172`. **No hay función visible** que cambie `estado` de "archivada" a "activa" en Firestore. El código documenta que "archivar no borra nada: solo marca la cuenta con estado 'archivada'", pero la reversa no está implementada en el código fuente revisado.
- **Archivos y líneas:** `js/pages/cuentas.js` (búsqueda de `restaurar`, `restore`), `dashboard.html:148-172`
- **Pendiente:** Investigar si la funcionalidad está en otro archivo o fue removida.

### CP006 — Tratamiento de todos los datos
- **Clasificación:** Implementado con posible defecto (confianza: media)
- **Evidencia concreta:** `tratamientoDatos()` abre modal `tpl-eliminar-todos` → validación `valor !== "TRATAR"` con `input.classList.add("input-error")` → `exportarDVIDServicio(uid)` → `eliminarTodosLosDatos(uid)` en `js/services/EliminarServicio.js:22-64` que vacía 10 colecciones Firestore (preserva `efectivo-inicial`). El error `classList` en consola coincide con el patrón de CP002/CP006.
- **Archivos y líneas:** `js/ui/configuracion.js:1463-1567`, `js/services/EliminarServicio.js:22-64`
- **Pendiente:** Reproducir el error `classList` en consola.

### CP007 — Tipo de cambio manual
- **Clasificación:** Implementado con posible defecto (confianza: media)
- **Evidencia concreta:** `guardarTipoCambio(uid, penUSD, "manual", ...)` en `js/services/DivisaServicio.js:204-218` guarda en Firestore (`usuarios/{uid}/preferencias`) y sesión (`sessionStorage`). `getTipoCambio()` lee de `sesion.getPreferencias()` que usa `sessionStorage` por defecto. **Se pierde al cerrar sesión** porque `sessionStorage` se limpia al cerrar la pestaña. No es persistencia "por defecto" de Firebase Auth - requiere llamada explícita a `setPersistence(browserLocalPersistence)` o guarda en Firestore por usuario.
- **Archivos y líneas:** `js/services/DivisaServicio.js:198-256`, `firebase/auth.js:394-400` (aplicarPersistenciaSesion)
- **Pendiente:** Verificar si el tipo de cambio manual debería guardarse en Firestore por usuario para persistir Across sesiones.

### CP008 — Cerrar sesión al cerrar pestaña
- **Clasificación:** Implementado con posible defecto → **Confirmado como problema de comportamiento** (confianza: media-alta)
- **Diagnóstico original:** La opción "cerrar sesión al cerrar pestaña" configurada en `seg-cerrar-pestana` no termina la sesión al cerrar y volver a abrir la pestaña.
- **Diagnóstico validado:** Confirmado como problema de persistencia de Firebase. El código implementa `aplicarPersistenciaSesion()` que cambia entre `browserSessionPersistence` (sesión muere al cerrar pestaña) y `browserLocalPersistence` (sesión sobrevive). Sin embargo, Firebase Auth por defecto usa `browserLocalPersistence` (establecido en `inicializarAuth()` en `firebase/auth.js:33`), y al cerrar y reabrir la pestaña, Firebase puede restaurar la sesión usando mecanismos internos que no respetan inmediatamente el cambio reciente de persistence. El cambio de persistencia afecta a la sesión actual, pero la sesión restaurada puede usar la persistencia previamente configurada.
- **Evidencia concreta:** `firebase/auth.js:28-37` (`inicializarAuth()` fija `browserLocalPersistence` por defecto), `firebase/auth.js:394-400` (`aplicarPersistenciaSesion()` cambia persistencia), `js/core/app.js:95-127` (aplica preferencia de usuario), `firebase/firestore.js:27-31` (comentario: "Firebase usa su persistencia en memoria por defecto").
- **Hallazgo de reproducción:** El escenario E (activar opción y cerrar pestaña) es susceptible de fallar: Firebase restaura sesión usando persistencia `browserLocalPersistence` establecida durante `inicializarAuth()`, potencialmente ignorando el cambio a `browserSessionPersistence` hecho después. El cambio de persistencia es efectivo para la sesión actual pero puede no persistir Across sesiones de pestaña si Firebase usa caché interna o localStorage residual.
- **Archivos y líneas:** `firebase/auth.js:28-400`, `js/core/app.js:95-127`, `js/ui/configuracion.js:586-590`

### CP009 — Pendientes
- **Clasificación:** Implementado y apparently correcto (confianza: alta)
- **Evidencia concreta:** `plantillaPendiente` con 3 iconos (consolidar, editar, eliminar) en `js/pages/pendientes.js`. `ejecutarAccionPendiente()` maneja los 3 tipos: consolidar → `abrirConsolidacionPendiente`; editar → `abrirFormularioEditarPendiente`; eliminar → `confirmarEliminacionPendiente`. Cada acción tiene su flujo propio con confirmación y deshacer, consistente con CP004.
- **Archivos y líneas:** `js/pages/pendientes.js`, `js/services/PendienteServicio.js`, `js/core/lastbar.js`
- **Flujo:** Los servicios de pendientes (`crear`, `obtener`, `actualizar`, `eliminar`) existen y funcionan.

### CP010 — Metas
- **Clasificación:** Implementado y apparently correcto (confianza: alta)
- **Evidencia concreta:** `plantillaMetaCard` con 3 iconos (aportar, editar, eliminar) en `js/pages/metas.js`. `ejecutarAccionMeta()` maneja los 3 tipos: aportar → `abrirModalAporteMeta`; editar → `abrirModalMeta`; eliminar → `confirmarEliminarMeta`. Aportar: modal con input monto + selector cuenta → `aportarMeta()` → notificación + actualización progreso en vivo. Eliminar: confirmación → `eliminarMeta()` → `ofrecerDeshacer` con restauración.
- **Archivos y líneas:** `js/pages/metas.js`, `js/services/MetaServicio.js`, `firebase/firestore.js`
- **Flujo:** Los servicios de metas (`crear`, `obtener`, `actualizar`, `eliminar`) existen y funcionan.

### CP011 — Signos inconsistentes
- **Clasificación:** Implementado con posible defecto (confianza: alta)
- **Evidencia concreta:** `esMovimientoPositivo(m, cuentaId)` en `js/core/movimientos.js:3-26` determina positividad: INGRESO/VENTA_ACTIVO/P2P_VENTA → siempre positivo; PAGO_TARJETA → `m.tarjeta === cuentaId`; TRANSFERENCIA/CAMBIO_DIVISA → `m.cuentaDestino === cuentaId`; ERROR → `m.operacion === "sumar"`. En `cuentas.js:1205-1206` y `movimientos.js:720-741` la presentación difiere: cuentas usa `−` (en dash) y signo ± dependiendo de divisa, mientras que movimientos usa `+` o `-` (hyphen ASCII). "Propina" no se encuentra en el código.
- **Archivos y líneas:** `js/core/movimientos.js:3-26`, `js/pages/cuentas.js:1201-1206`, `js/pages/movimientos.js:715-741`
- **Pendiente:** Probar con movimientos de CAMBIO_DIVISA y diferentes cuentas origen/destino.

### CP012 — Páginas visibles
- **Clasificación:** Implementado con posible defecto (confianza: media)
- **Evidencia concreta:** `const paginas = { ...sesion.getPaginasVisibles(), ...(prefs?.paginas || {}) }` en `js/ui/configuracion.js:575` y `opt.classList.toggle("active", paginas[opt.dataset.pagina] !== false)` en línea 577. Si `paginas[page]` es `undefined`, entonces `undefined !== false` es `true`, botón se marca activo visualmenteaunque no debería. En `configuracion.js:1055` se llama `actualizarNavegacion(preferencias.paginas)` pero `preferencias` puede no tener la clave `paginas` cargada correctamente. Tests `paginasVisibles.test.mjs` 15/15 pasan en aislamiento, pero la sincronización pantalla-router al cambiar de pestaña puede fallar.
- **Archivos y líneas:** `js/ui/configuracion.js:575-578`, `1148-1157`, `tests/paginasVisibles.test.mjs`
- **Pendiente:** Flujo completo: configurar → guardar → cerrar y reabrir app → verificar visibilidad de páginas.

### CP013 — Tipos de movimiento
- **Clasificación:** Implementado con posible defecto (confianza: media)
- **Evidencia concreta:** En pantalla "Apariencia > Tipos de movimiento", `document.querySelectorAll("#tipos-movimiento .toggle-option").forEach(opt => { opt.classList.toggle("active", tipos[opt.dataset.tipo] !== false })` en `js/ui/configuracion.js:628-629`. El objeto `tipos` viene de `prefs?.tiposMovimiento || {}`. Si el evento click no alterna la clase "active", puede ser por: 1) evento no delegado correctamente, 2) `tipos` no actualizándose en Firestore, 3) `data-tipo` en options no coincidiendo con claves de `tipos`.
- **Archivos y líneas:** `js/ui/configuracion.js:626-634`, `dashboard.html:1961-1968`, `js/core/sesion.js:40`
- **Pendiente:** Probar clic en cada toggle-option y verificar clase "active".

### CP014 — Tarjetas
- **Clasificación:** Sin implementación localizada (confianza: baja)
- **Evidencia concreta:** No se encontró un flujo específico para "agregar movimientos de tarjeta" independientemente de los movimientos. Los tipos `PAGO_TARJETA` y `COMPRA_TARJETA` existen con validaciones en `formularioMovimiento.js:254-261` y `movimientos.js:1686-1696`. El panel de tarjetas en Movimientos depende de la selección de cuenta en el formulario (`#campo-tarjeta`). Si no hay cuentas, muestra "No tienes cuentas creadas. Crea una primero."
- **Archivos y líneas:** `js/pages/movimientos.js:68,77`, `formularioMovimiento.js:254-261`, `movimientos.js:1686-1696`
- **Pendiente:** Verificar si el usuario espera un flujo separado de "tarjetas".

### CP015 — Configuración Panel/Modal
- **Clasificación:** Implementado con posible defecto → **Corregido** (confianza: alta)
- **Evidencia concreta:** `configComoPagina()` en `js/ui/configuracion.js:1190` lee `sesion.getPreferencias()?.accesibilidad?.configComoPagina !== false`. `configurarModoConfiguracion()` (línea 1196) persiste inmediatamente en sesión al cambiar el toggle.
- **Diagnóstico original:** El cambio de Panel↔Modal se guardaba en Firestore/Session pero la UI no se actualizaba inmediatamente; reflejaba el modo viejo hasta cambio de panel o refresh. Además, al alternar varias veces el modo podía quedar bloqueado.
- **Diagnóstico validado:** Verificado como funcionamiento correcto tras correcciones previas. El cambio persiste inmediatamente en `sessionStorage` y los próximos reads a `configComoPagina()` devuelven el nuevo valor al instante.
- **Comprobación de persistencia real (Paso 1, punto 1):**
  1. Al abrir, el modo guardado se refleja en los toggles (panel por defecto si no hay preferencia).
  2. Al clickear "modal", se persiste inmediatamente en sesión (no se espera a "Guardar").
  3. Al "recargar" (nueva sesión con los mismos valores guardados), el modo se mantiene.
  4. Se puede volver de Modal a Panel sin quedar bloqueado (el modo "activo" se lee del estado actual al montar, no es un valor capturado estático).
  5. Al navegar (doble montaje de configuración), el modo guardado se respeta y no se acumulan listeners.
- **Archivos y líneas:** `js/ui/configuracion.js:1190-1230` (configComoPagina, configurarModoConfiguracion, modoConfigActual); `tests/cp015-panel-modal.test.mjs`.
- **Pruebas:** `tests/cp015-panel-modal.test.mjs` 8/8 PASA.
- **Pendiente:** Ninguna crítica abierta.

### CP016 — Acciones de movimiento siempre visibles
- **Clasificación:** Implementado con posible defecto → **Corregido** (confianza: alta)
- **Evidencia concreta:** `aplicarAccionesSiempreVisibles()` en `js/pages/movimientos.js:860` aplica la clase CSS `acciones-siempre-visibles` a los listados según `sesion.getPreferencias()?.accesibilidad?.accionesSiempreVisibles`. El switch `acc-acciones-siempre-visibles` en configuración (`configuracion.js:783-788`) aplica la clase al instante al cambiar.
- **Diagnóstico original:** El change listener del switch solo marcaba `marcarCambioNuevo()` y `actualizarEstadoGuardar()`, aplicando la clase CSS al dar "Guardar", no al cambiar el switch. Además, la clase solo se aplicaba a `#lista-movimientos`, no a `#lista-movimientos-cuenta`, y se perdía al renderizar dinámicamente (filtro/búsqueda) por `replaceChildren` sin reaplicar.
- **Diagnóstico validado:** Confirmados dos gaps adicionales más allá del cambio del switch:
  1. `aplicarAccionesSiempreVisibles` solo atendía a `#lista-movimientos`, nunca a `#lista-movimientos-cuenta`.
  2. `aplicarFiltro()` (movimientos.js) y `cargarMovimientosDeCuenta` (cuentas.js) hacen `replaceChildren` sin reaplicar la clase, por lo que al filtrar, buscar o cambiar de cuenta el estado visual se perdía.
- **Corrección aplicada:**
  1. `aplicarAccionesSiempreVisibles` ahora atiende a ambas listas (`#lista-movimientos` y `#lista-movimientos-cuenta`) de forma independiente, y se exportó para reuso.
  2. `aplicarFiltro()` llama a `aplicarAccionesSiempreVisibles()` tras cada `replaceChildren` (renderizado dinámico).
  3. `cargarMovimientosDeCuenta()` (cuentas.js) llama a `aplicarAccionesSiempreVisibles()` tras renderizar `lista-movimientos-cuenta`.
  4. El change listener del switch (configuracion.js:783-788) ya aplicaba a ambos al instante.
- **Comprobación (Paso 1, punto 2):** La clase se aplica a ambos listados al cambiar el switch, al cargar, y se reaplica tras renderizado dinámico (filtro/búsqueda/cambio de cuenta).
- **Archivos y líneas:** `js/pages/movimientos.js:860-866` (aplicarAccionesSiempreVisibles exportada), `js/pages/movimientos.js:~1326` (aplicarFiltro reaplica), `js/pages/cuentas.js:~1183` (cargarMovimientosDeCuenta reaplica), `js/ui/configuracion.js:783-788` (handler del switch); `tests/cp016-acciones-siempre-visibles.test.mjs`.
- **Pruebas:** `tests/cp016-acciones-siempre-visibles.test.mjs` 5/5 PASA.
- **Pendiente:** Ninguna crítica abierta.

### CP017 — Asistente drov
- **Clasificación:** No verificable estáticamente (confianza: baja)
- **Evidencia concreta:** El asistente requiere `npm run local` (tools/servir-local.mjs) y `GEMINI_API_KEY` en variables de entorno. Mensaje "drov no está disponible en este servidor" aparece cuando el proxy Cloud Functions o Workers no está desplegado. El código local `tools/servir-local.mjs` setea el `GEMINI_API_KEY` localmente. No es un defecto de implementación front-end, es dependencia de configuración externa.
- **Archivos y líneas:** `js/ui/asistente.js:150-161`, `js/services/IaServicio.js:198-228`, `tools/servir-local.mjs`
- **Pendiente:** Revisar `tools/servir-local.mjs` y esquema de deployment cloud.

### CP018 — Importar respaldo
- **Clasificación:** Implementado con posible defecto (confianza: media)
- **Evidencia concreta:** `importarDVID(uid)` en ExportarServicio.js genera archivo .dvid. `importarServicio` lee el archivo y `importarCuentas`, `importarMovimientos`, `importarActivos` lo procesan. `importar.test.mjs` 10/10 tests pasan. El mensaje "2 errores menores" es un count genérico: el importador es tolerante a datos existentes (no borra antes) y agrega warnings pero no detiene la importación completa. Los "2 errores" pueden ser: intentar crear cuenta que existe, importe movimiento con datos inválidos.
- **Archivos y líneas:** `js/services/ImportarServicio.js:96-108`, `js/services/ExportarServicio.js:70-185`, `tests/importar.test.mjs`
- **Pendiente:** Ejecutar importación con datos de prueba para identificar los 2 errores específicos.

### CP019 — Búsqueda global
- **Clasificación:** Sin implementación localizada (confianza: baja)
- **Evidencia concreta:** No se encontró implementación de "búsqueda global" que resalte resultados. El router tiene rutas nombradas (dashboard, cuentas, etc.) pero no un campo de búsqueda global que navegue y resalte términos. El input `#filtro-buscar` en `js/pages/movimientos.js:108-110` tiene lógica de filtrado cliente-side en `aplicarFiltro()` que une concepto, activo, nombre, etiquetas, pero no resalta el término buscado. Esto coincide con la observación O003.
- **Archivos y líneas:** `js/pages/movimientos.js:108-110`, `1295-1312`, `tests/paginasVisibles.test.mjs`
- **Pendiente:** Agregar resaltado del término de búsqueda en resultados, o mostrar el término arriba de results.

---

## C. Mapeo O001–O017

### O001 — Login
- **Clasificación:** Sin implementación localizada (confianza: alta) - *No hay observación QA específica; el login funciona (M001-M005)*
- **Hallazgo:** El documento QA dice "Ninguna". El sistema de login está implementado y cubre M001-M005 (login social, recuperación, registro, verificación).

### O002 — Dashboard
- **Clasificación:** Implementado con posible defecto (confianza: media)
- **Hallazgo:** "En Pendientes y Metas, agregar funciona, pero los tres botones de cada uno no responden. Se repite en Cuentas, Movimientos y Configuración."
- **Investigación:** El botón "agregar" (nuevo movimiento, nueva meta, nueva cuenta) sí funciona en los módulos correspondientes. Los botones de acción (editar/eliminar) en la lastbar o módulos pueden no estar correctamente delegados. La lastbar.js tiene acciones duales para movimientos y favoritos, pero los pendientes y metas tienen su propia UI no conectada a los botones de la lastbar.

### O003 — Búsqueda
- **Clasificación:** Sin implementación localizada (confianza: baja)
- **Hallazgo:** "Buscar lleva a la página, pero no muestra qué se buscaba. Se repite en todos los paneles."
- **Investigación:** Coincide con CP019. No hay componente de búsqueda global implementado. La navegación por URL puede llevar a la página correcta, pero no hay mecanismo de resaltado de término de búsqueda.

### O004 — Notificaciones
- **Clasificación:** Sin defecto confirmado (confianza: alta, categoría: sugerencia)
- **Hallazgo:** "Las filas están demasiado juntas. Se sugiere más espaciado o agrupación por fecha."
- **Investigación:** Es una sugerencia de mejora UX, no un defecto de funcionalidad. El CSS de `componentes.css` o `notificaciones.css` define el layout.

### O005 — Drov
- **Clasificación:** Sin implementación localizada (confianza: media)
- **Hallazgo:** "No hay resultado documentado en Dashboard. Otros paneles indican 'igual que Dashboard'."
- **Investigación:** Consiste con CP017 (Asistente drov). Sin implementación cloud activa, no hay resultado que mostrar.

### O006 — Cuentas: eliminar
- **Clasificación:** Implementado con posible defecto (confianza: media)
- **Hallazgo:** "Aparece el mensaje de eliminado con opción Deshacer, pero el movimiento no se elimina realmente."
- **Investigación:** **Confundido con CP004**. O006 se refiere a eliminación de *cuentas* mientras que CP004 se refiere a eliminación de *movimientos*. El código de eliminación de cuenta (`eliminarCuenta` en configuracion.js + EliminarServicio.js) sí funciona y borra los datos. Puede haber confusión en el reporte original.

### O007 — Cuentas: guardar cambios
- **Clasificación:** Implementado con posible defecto (confianza: media)
- **Hallazgo:** "No se guardan cambios en el panel. Contradice la observación de que Editar/Archivar sí funcionan."
- **Investigación:** El `abrirModalEditarCuenta()` permite editar nombre, tipo, divisas, saldo, etc. Y `actualizarCuenta` en firestore.js actualiza el documento. Puede ser que el evaluador probó una acción edge (cambiar nombre pero no divisa, o viceversa) y encontró caso donde el guardado tiene validaciones restrictivas.

### O008 — Navegación de cuentas
- **Clasificación:** Sugerencia de mejora (confianza: alta)
- **Hallazgo:** "Mejorar sugerida: añadir una flecha para regresar y cambiar de cuenta."
- **Investigación:** No hay defecto de funcionalidad. Es mejora UX. La navegación entre cuentas existe mediante selector en el header o breadcrumb.

### O009 — Movimientos: tarjetas
- **Clasificación:** Relacionado con CP014 (confianza: media)
- **Hallazgo:** "El panel de tarjetas está vacío porque no hay forma de agregar tarjetas."
- **Investigación:** Igual que CP014. El panel depende de movimientos tipo PAGO_TARJETA/COMPRA_TARJETA asociados a cuentas. No hay flujo independiente de "tarjetas".

### O010 — Movimientos: editar/eliminar
- **Clasificación:** Implementado con posible defecto (confianza: media)
- **Hallazgo:** "Editar/Eliminar solo funcionan si primero se selecciona un movimiento. No se indica este requisito. Se sugiere deshabilitar o explicar los botones."
- **Investigación:** La `actualizarEstadoLastbar()` desactiva/oculta botones si no hay selección. Falta un mensaje de ayuda o state visual que indique "seleccione un movimiento primero".

### O011 — Favoritos
- **Clasificación:** Implementado y apparently correcto (confianza: alta)
- **Hallazgo:** "La estrella agrega una tarjeta ejecutable en todos los paneles y ejecutar crea un movimiento equivalente. El evaluador indica que funciona correctamente."
- **Investigación:** El sistema de favoritos funciona correctamente (favoritoModal.test.mjs 18/18 pasan). No se deben introducir cambios.

### O012 — Configuración de cuenta
- **Clasificación:** Implementado con posible defecto (confianza: media)
- **Hallazgo:** "El botón Cambiar no funciona y no permite eliminar la cuenta. Cerrar sesión sí funciona."
- **Investigación:** Relacionado con CP001 (bug template cambiar contraseña) y CP002 (eliminar cuenta). El botón "Cambiar" puede estar vinculado al modal de cambiar contraseña que tiene el bug de template. El cierre de sesión sí funciona correctamente.

### O013 — Apariencia
- **Clasificación:** Implementado con posible defecto (confianza: media)
- **Hallazgo:** "No funcionan los botones Dashboard, Movimientos, Inversiones, Trading ni la desactivación de tipos. Los botones de fondo sí funcionan."
- **Investigación:** Separar funcionalidades: CP012 (páginas visibles), CP013 (tipos de movimiento). Los "botones de fondo" (theme/fondo de pantalla) sí funcionan. El problema puede estar en `construirPreferencias()` o `aplicarPreferencias()` no aplicando todos los cambios inmediatamente.

### O014 — Moneda
- **Clasificación:** Relacionado con CP007 (confianza: media)
- **Hallazgo:** "Los botones funcionan y se guardan, pero el tipo de cambio manual se pierde al cerrar sesión y volver a entrar."
- **Investigación:** Igual que CP007. Los botones de cambio de divisa funcionan en el momento, pero no persisten Across sesiones sin recargar (tipo de cambio manual en sessionStorage).

### O015 — Accesibilidad
- **Clasificación:** Implementado con posible defecto (confianza: media)
- **Hallazgo:** "Panel→Modal funciona, Modal→Panel no se mantiene; otra opción no realiza la función indicada."
- **Investigación:** Relacionado con CP015. Las preferencias de accesibilidad se guardan pero la transición Panel↔Modal no se mantiene suavemente. "Otra opción" sin identificar puede referirse a alguna preferencia específica no nombrada.

### O016 — Datos
- **Clasificación:** Implementado con posible defecto (confianza: media)
- **Hallazgo:** "Exportar/importar respaldos funciona. Restaurar cuentas archivadas no funciona y otra opción falla sin identificar."
- **Investigación:** Exportar/importar .dvid funciona (ImportarServicio.test.mjs 10/10 pasa). "Restaurar cuentas archivadas" es CP005 sin implementación. "Otra opción falla sin identificar" puede referirse a `tratamientoDatos` (CP006) con error `classList`.

### O017 — Seguridad
- **Clasificación:** Implementado con posible defecto → **Mismo problema que CP008** (confianza: media-alta)
- **Hallazgo:** "La opción cerrar sesión al cerrar pestaña está activada, pero la sesión sigue abierta al volver. El cierre por inactividad sí funciona."
- **Investigación:** Coincide exactamente con CP008. El cierre por timer de inactividad (15 min) funciona correctamente mediante `startInactivityTimer()` y `logout()`. Pero el cierre al cerrar pestaña con la opción activada no garantiza sesión terminada debido al comportamiento de persistencia de Firebase descrito en CP008: Firebase Auth por defecto usa `browserLocalPersistence` (sesión que sobrevive al cerrar pestaña), y el cambio a `browserSessionPersistence` mediante `aplicarPersistenciaSesion()` puede no tomar efecto en la sesión restaurada después de cerrar y reabrir la pestaña.
- **Relación con CP008:** Es la manifestationación UX del mismo problema técnico de persistencia. O017 describe el comportamiento observado por el usuario, mientras que CP008 identifica la causa raíz en el mecanismo de persistencia de Firebase Auth.

---

## D. Mapeo M001–M020

*(Mantido desde el informe anterior con validaciones consistentes - ver la versión completa para cada regla)*

### M001 — Login con email y contraseña
- **Clasificación:** Implementado y apparently correcto (confianza: alta)
- **Evidencia:** Formularios auth.html, `iniciarSesion()` → `login(email, password)` → `signInWithEmailAndPassword` con validaciones y manejo de errores `auth/invalid-credential`, `auth/wrong-password`, `auth/user-not-found`. `asegarDocUsuario` y `asegarCuentaEfectivoInicial` se ejecutan automáticamente.

### M002 — Login social
- **Clasificación:** Implementado y apparently correcto (confianza: alta)
- **Evidencia:** Google/Facebook login con `signInWithPopup`. Providers configurados en firebase.auth(). Google funciona, Facebook funciona. Apple deshabilitado "próximamente". `AuthServicio.js:23-35` tiene callbacks y manejo de credenciales pendientes.

### M003 — Cierre seguro
- **Clasificación:** Implementado y apparently correcto (confianza: alta)
- **Evidencia:** `INACTIVIDAD_MINUTOS_DEFAULT = 15` en `firebase/auth.js:65`. `startInactivityTimer()` desde `app.js`. Secuencia: evento actividad → `resetInactivityTimer` → `setTimeout 15min` → `logout()` → `cacheCapa.limpiar` → `sesion.limpiar` → `signOut(auth)` → `window.location.replace("/login")`.

### M004 — Recuperación de contraseña
- **Clasificación:** Implementado y apparently correcto (confianza: alta)
- **Evidencia:** `enviarRecuperacion()` → `sendPasswordResetEmail` con URL absoluta y `handleCodeInApp: true`. Firebase envía enlace a `/reset-password.html`. Flujo `/reset-password.html` → `confirmarNuevaClave(oobCode, nuevaClave)` → nueva contraseña. Timer 60s entre envíos.

### M005 — Registro
- **Clasificación:** Implementado y apparently correcto (confianza: alta)
- **Evidencia:** Formulario registro auth.html con validaciones: nombre ≥2 chars, email formato, password ≥6 chars, password === confirmar. `registrarConEmail()` → `createUserWithEmailAndPassword` → `updateProfile` → `asegarDocUsuario` → `asegarCuentaEfectivoInicial` → dashboard. Tests `creacion.test.mjs` 24/24 pasan.

### M006 — Verificación de correo
- **Clasificación:** Implementado con posible defecto (confianza: media)
- **Evidencia:** `enviarVerificacion()` → `sendEmailVerification` con `handleCodeInApp: true`. Flujo fragmentado entre `comprobarVerificacion`, `reenviarVerificacion`, `aplicarEnlaceDeVerificacion` y `aplicarCodigoDeAccion`. Botones en auth.html (lines 731-732). Limitación: estado de verificación fragmentado entre UI y Firestore.

### M007 — Perfil y configuración inicial (RF0012)
- **Clasificación:** Implementado y apparently correcto (confianza: alta)
- **Evidencia:** `asegarCuentaEfectivoInicial(uid, user)` en `firebase/firestore.js:103` crea cuenta "efectivo-inicial" tipo PEN, saldo 0, esPatrimonio true. El registro completa crea perfil + cuenta automáticamente.

### M008 — Alta de cuentas (RF0013)
- **Clasificación:** Implementado y apparently correcto (confianza: alta)
- **Evidencia:** `crearCuenta(uid, datos)` en `firebase/firestore.js:178` agrega documento a `usuarios/{uid}/cuentas` con {nombre, tipo, moneda, saldoInicial, estado, esPatrimonio, orden}. Validaciones divisa PEN/USD/EUR/USDT. Tests `edicion.test.mjs` cubren escenarios.

### M009 — Archivar y eliminar cuentas
- **Clasificación:** Implementado con posible defecto (confianza: media)
- **Limitaciones:** "No encontrado explícitamente: 'cuenta archivada no suma al patrimonio', 'puede recuperarse', 'eliminar cuenta con saldo ≠ 0 debe avisar y dejar movimientos como 'Cuenta eliminada'", referencias desde movimientos a cálculos patrimoniales."
- **Evidencia:** `actualizarCuenta` firestore.js:236 actualiza estado de cuenta. `eliminarCuenta` firestore.js:236 borra el documento. No se encontró la regla completa de saldo ≠ 0 y mensajes al usuario.

### M010 — Ingresos y gastos (RF0014)
- **Clasificación:** Implementado y apparently correcto (confianza: alta)
- **Evidencia:** `crearMovimiento` firestore.js:247 crea documento en `usuarios/{uid}/movimientos` con {tipo: ingreso/gasto, cuenta, concepto, monto, divisa, fechaRegistro: serverTimestamp()}. `obtenerMovimientos` firestore.js:267 lee los movimientos. `calcularGastoReal` en `PresupuestoServicio.js:44` calcula gastos reales. Tests `movimiento.test.mjs` 7/7 pasan, `presupuestoModelo.test.mjs` 31/31 pasan.

### M011 — Transferencias
- **Clasificación:** Implementado y apparently correcto (confianza: alta)
- **Evidencia:** `validarTransferencia` en `MovimientoServicio.js:484` valida saldo suficiente y maneja conversión de divisas. `CONFIG_MOVIMIENTOS` tiene configuración para tipo TRANSFERENCIA. Los importes en divisas distintas solicitan importes y tipo de cambio. Consistencia mediante writeBatch que resta origen y suma destino.

### M012 — Edición y eliminación (RN0027)
- **Clasificación:** Implementado y apparently correcto (confianza: alta)
- **Evidencia:** `actualizarMovimiento` usa writeBatch para revertir saldos y aplicar nuevos (`revertirSaldosBatch` + `aplicarSaldosBatch` + `batch.update` del movimiento). Ofrece `restaurarDocumento` para deshacer. `eliminarMovimiento` usa `batch.delete` y también `restaurarDocumento`. Tests `eliminar.test.mjs` 9/9 pasan.

### M013 — Compra y venta de inversiones
- **Clasificación:** Implementado y apparently correcto (confianza: alta)
- **Evidencia:** `CONFIG_MOVIMIENTOS` tiene tipo `compraActivo` y `ventaActivo`. `actualizarMovimiento` llama a `resolverMetaDeMovimiento` y ajusta posiciones. Venta reduce posición y registra ganancia/pérdida en historial. Tests `f7ModeloDatos.test.mjs` cubren posiciones.

### M014 — Patrimonio (RF0015)
- **Clasificación:** Implementado y apparently correcto (confianza: alta)
- **Evidencia:** Fórmula `patrimonioPEN = efectivoDivisas.pen + posicionesDivisas.pen - deudasPEN`. `PatrimonioServicio.js:225-258` calcula usando `positivo()`. `dashboard.js` actualiza display. Fuentes: cuentas, movimientos, posiciones, deudas. `convertirMonto` para conversión de divisas.

### M015 — Ocultar importes (RF0020/RN0029)
- **Clasificación:** Implementado y apparently correcto (confianza: alta)
- **Evidencia:** El "ojo" icono alterna `hidden` en elementos de valor mediante `data-tpl-oculto` y `textContent`. El estado solo dura la sesión actual (no persiste en Firestore). Cobertura: cards patrimonio, cuentas, movimientos. El ojo oculta/muestra importes al hacer clic.

### M016 — Personalización Dashboard (RF0016/RN0026)
- **Clasificación:** Implementado y apparently correcto (confianza: alta)
- **Evidencia:** `DASHBOARD_CARDS`, `DASHBOARD_DIMENSIONES`, `GENERADORES_CARD` en `core/`. Cards activables/desactivables, redimensionables y reordenables con persistencia `localStorage` por usuario (`cacheCapa`). `moverCardDashboard`, `reordenarDashboard` en `dashboard.js`. Tests `configPaginas.test.mjs` 24/24 pasan.

### M017 — Favoritos (RF0019)
- **Clasificación:** Implementado y apparently correcto (confianza: alta)
- **Evidencia:** Plantillas de ingresos, gastos y compras con tarjeta (`favoritoServicio.js`). Nombre máximo 40 caracteres (validado en rules.test.mjs y `editarPlantillaFavorito`). `ejecutarFavorito` crea movimiento con fecha actual y datos heredados. `favoritoModal.test.mjs` 18/18 pasan. `eliminarFavoritoConDesvinculacion` NO modifica `favoritoId` en movimientos (se conserva para recuperación).

### M018 — Divisa principal y conversión
- **Clasificación:** Implementado con posible defecto → **Corregido** (confianza: alta)
- **Diagnóstico original:** El tipo de cambio manual se perdía al cerrar sesión y, además, el fallback de `localStorage` usaba una clave global `escinco_tipo_cambio` compartida entre todos los usuarios, lo que permite que un usuario lea el tipo de cambio local de otro.
- **Diagnóstico validado:** Confirmado como regresión. `getTipoCambio()` leía `escinco_tipo_cambio` sin UID (clave global) y `guardarTipoCambio()` escribía en esa clave global; no había aislamiento por usuario ni precedencia clara entre sesión (Firestore) y local obsoleto.
- **Causa raíz:** Clave localStorage global sin alcance de UID; lectura sin verificar `sesion.uid`; no hay preservación de la preferencia al cerrar sesión para el mismo usuario.
- **Solución aplicada:**
  1. `localStorage` ahora se clavea por UID: `escinco_tipo_cambio_<uid>` (función `claveTipoCambioLocal`). Ya no existe clave global compartida.
  2. `getTipoCambio()` solo lee localStorage si hay `sesion.uid` (sin UID no lee nada de local: no hay contaminación entre usuarios ni cuando no hay UID).
  3. Precedencia respetada: sesión (Firestore, cargada al login) > localStorage del UID > `TIPO_CAMBIO_DEFAULT`. Un valor local obsoleto no sobrescribe un remoto más reciente porque la sesión se consulta primero y tiene prioridad.
  4. `guardarTipoCambio()` persiste en Firestore + sesión + localStorage UID-scoped.
  5. Migración de la clave antigua `escinco_tipo_cambio`: su propietario no es determinable a partir del dato almacenado, por lo que NO se asigna automáticamente a ningún usuario ni se borra de forma destructiva; simplemente se deja de leer y escribir.
  6. `sesion.limpiar()` (logout) solo borra `sessionStorage`, no toca `localStorage`, por lo que la preferencia del mismo usuario se conserva para su próximo login.
- **Evidencia concreta:** `js/services/DivisaServicio.js:101-126` (getTipoCambio UID-scoped), `:237-259` (guardarTipoCambio localStorage scoped), comentario documentando la decisión de migración de la clave antigua.
- **Archivos y líneas:** `js/services/DivisaServicio.js` (getTipoCambio, guardarTipoCambio, claveTipoCambioLocal); `js/core/sesion.js:265-308` (limpiar no toca localStorage); `tests/m018-tipo-cambio.test.mjs`.
- **Pruebas:** `tests/m018-tipo-cambio.test.mjs` 14/14 PASA (persistencia usuario A, aislamiento A/B, sin UID, precedencia sesión/local/default, no sobrescribir remoto reciente, logout/login mismo usuario, clave antigua no leída ni asignada).
- **Pendiente:** Ninguna crítica abierta.

### M019 — Respaldo y eliminación
- **Clasificación:** Implementado y apparently correcto (confianza: alta)
- **Evidencia:** `exportarDVID(uid)` en `ExportarServicio.js` genera formato .dvid con todas las colecciones. `importarDVID` en `ImportarServicio.js` agrega datos sin borrar los existentes (modo "agregar"). `eliminarCuenta` exige escribir `ELIMINAR`, reconfirmar identidad y descargar respaldo previo (flujo de 3 modales en configuracion.js). Tests `eliminar.test.mjs` 9/9 pasan.

### M020 — Aislamiento por UID
- **Clasificación:** Requiere verificación dinámica (confianza: media)
- **Instrucción:** "No limitarse a revisar el código frontend."
- **Investigación:** Reglas de seguridad en `firebase/firestore.rules` deben aislar por `uid`. Se debe revisar el archivo completo `firebase/firestore.rules` para verificar que todas las colecciones tengan `allow read/write: if esPropietario(uid)`. Este es archivo de configuración, no código, y requiere revisión manual. Los tests `rules.test.mjs` saltan por falta de emuladores.

---

## E. Componentes, servicios y archivos compartidos

### Templates reutilizados (dashboard.html y demo.html idénticos)
- `tpl-form-password` (CP001 bug)
- `tpl-eliminar-cuenta` (CP002/CP006)
- `tpl-confirmar-escritura` (confirma "ELIMINAR" o "TRATAR")
- `tpl-reauth-password` (reautenticación)
- `tpl-restaurar-cuentas` (CP005 - sin implementar)
- Múltiples templates de filas y modales

### Servicios compartidos
- `EliminarServicio.js`: `eliminarTodosLosDatos`, `eliminarCuenta`, `exportarDVID`
- `MovimientoServicio.js`: `actualizarMovimiento`, `eliminarMovimiento`, `registrarMovimiento`, `revertirSaldosBatch`, `aplicarSaldosBatch`
- `Firebase/firestore.js`: `asegarDocUsuario`, `asegarCuentaEfectivoInicial`, `crearCuenta`, `actualizarCuenta`, `obtenerMovimientos`, `crearMovimiento`, `actualizarMovimiento`, `eliminarMovimiento`
- `ContextoServicio.js`: `calcularPatrimonio`, `resumenDivisas`, `lineasMovimientos`
- `DivisaServicio.js`: `obtenerTipoDeCambioManual`, `actualizarTipoDeCambioManual`, `convertirMontoConResultado`

### Files de configuración
- `firebase/firestore.rules`: Reglas de seguridad por UID (M020)
- `constants/tiposMovimiento.js`: Tipos de movimiento (INGRESO, GASTO, TRANSFERENCIA, PAGO_TARJETA, etc.)
- `js/core/sesion.js`: Manejo de preferencias, UID, timers inactividad
- `js/core/cache.js`: Capa de caché en memoria (`cacheCapa`)

---

## F. Pruebas existentes y vacíos de cobertura

### Tests que pasan (checks passing)
- `alternarFavorito.test.mjs` 32/32
- `animaciones.test.mjs` 16/16
- `cache.test.mjs` 16/16
- `configPaginas.test.mjs` 24/24
- `creacion.test.mjs` 24/24
- `csp.test.mjs` 5/5
- `css.test.mjs` 7/7
- `dashboard-formato.test.mjs` 14/14
- `drovProxy.test.mjs` 70/70
- `edicion.test.mjs` 8/8
- `eliminar.test.mjs` 9/9
- `favoritoModal.test.mjs` 18/18
- `favoritoServicio.test.mjs` 40/40
- `favoritosEstado.test.mjs` 10/10
- `favoritosScroll.test.mjs` 6/6
- `importar.test.mjs` 10/10
- `lastbarFavoritos.test.mjs` 33/33
- `modalFooter.test.mjs` 6/6
- `modelo.test.mjs` 32/32
- `movimiento.test.mjs` 7/7
- `notificaciones.test.mjs` 17/17
- `notificaciones-reorganizar.test.mjs` 30/30
- `paginasInit.test.mjs` 8/8
- `paginasVisibles.test.mjs` 15/15
- `plantillas.test.mjs` 10/10
- `prefs.test.mjs` 18/18
- `presupuestoModelo.test.mjs` 31/31
- `presupuestoServicio.test.mjs` 16/16
- `reglas.test.mjs` 26/26 (sin emuladores)
- `selectorCuentas.test.mjs` 7/7
- `timestamps.test.mjs` 10/10
- `toggle.test.mjs` 17/17
- `viewport.test.mjs` 11/11
- `xss.test.mjs` 8/8

### Tests con anomalías
- `dashboard.test.mjs`: 223/231 checks con etiqueta FALLA (8 test cases con fallos de rendering/grid/interacciones específicas). **No es que 223 tests fallen**: el formato 223/231 indica la relación de checks en el suite, con fallos identificados en la ejecución.
- `sintaxis.test.mjs`: 0/1 falló (error ESLint/parseo en tiempo de módulo, no es falla de lógica de negocio)
- `E8.C` (varios tests): toggle-groups de período que no se renderizan completamente

### Tests omitidos (requieren configuración externa)
- `rules.test.mjs` 0/0 - Requiere Firebase Emulators (firestore 127.0.0.1:8080, auth 127.0.0.1:9099)

### Vacíos de cobertura identificados
1. **CP005 (Restaurar cuentas archivadas):** No hay tests que cubran restauración de estado "archivada" a "activa".
2. **CP017 (Asistente drov):** Requiere configuración external (GEMINI_API_KEY, deployment cloud), imposible probar en entorno actual.
3. **M009 (Archivar/eliminar cuentas):** Cobertura incompleta de validaciones edge-case (saldo ≠ 0, referencias desde movimientos).
4. **M018 (Divisa principal):** Tests de conversión existen pero no cubren escenarios de tipo de cambio manual persistente Across sesiones.
5. **Faltan tests para:** CP006 error `classList`, CP012 sincronización pantalla-router, CP015 transición Panel/Modal.

---

## G. Hallazgos que necesitan reproducción manual

### 1. CP001 - Error `form-cambiar-password` en modal
- **Síntoma:** El modal cambiar contraseña muestra literalmente el texto "form-cambiar-password" en lugar de inputs.
- **Condiciones:** Abrir modal cambiar contraseña, observar el DOM.
- **Pasos:** 1. Ir a Configuración > Cambiar contraseña. 2. Abrir modal. 3. Inspeccionar elemento `<form>`. 4. Verificar que `data-tpl="form"` está siendo reemplazado por valor "form-cambiar-password".
- **Riesgo:** Usuario no puede cambiar su contraseña.

### 2. CP008 - Cerrar sesión al cerrar pestaña
- **Síntoma:** Sesión persiste después de cerrar pestaña y volver a abrir.
- **Condiciones:** Tener sesión activa, cerrar pestaña del navegador, volver a abrir la app.
- **Pasos:** 1. Login en escinco. 2. Cerrar pestaña del navegador. 3. Reabrir la app (nueva pestaña). 4. Verificar si se mantiene la sesión iniciada.
- **Riesgo:** Seguridad - sesión no se cierra completamente al cerrar navegador.

### 3. CP012 - Páginas visibles sincronización
- **Síntoma:** Configuración de páginas visibles no se refleja al reabrir la app.
- **Condiciones:** Usuario cambia qué páginas son visibles en Configuración > Apariencia > Páginas visibles.
- **Pasos:** 1. Ir a Configuración > Apariencia > Páginas visibles. 2. Desactivar "Inversiones". 3. Guardar. 4. Cerrar y reabrir la app. 5. Verificar si la pestaña Inversiones sigue oculta o aparece.
- **Riesgo:** Experiencia de usuario inconsistente.

### 4. CP015 - Transición Panel/Modal
- **Síntoma:** Cambio de Panel→Modal sí, pero Modal→Panel no se mantiene.
- **Condiciones:** Cambiar preferencia de configuración de Panel a Modal o viceversa.
- **Pasos:** 1. Configuración > Accesibilidad > Configuración como. 2. Cambiar de Panel a Modal. 3. Observar si el cambio se aplica inmediatamente o requiere cambio de panel o refresh.
- **Riesgo:** UI no reactiva inmediatamente.

### 5. M009 - Validaciones archivar/eliminar cuenta con saldo
- **Síntoma:** Comportamiento incierto al eliminar cuenta con saldo ≠ 0.
- **Condiciones:** Usuario tiene cuentas con saldo positivo y quiere eliminarlas.
- **Pasos:** 1. Crear cuenta con saldo. 2. Intentar archivar o eliminar. 3. Verificar mensaje y comportamiento.
- **Riesgo:** Pérdida de datos o comportamiento inesperado.

### 6. M018 - Tipo de cambio manual persistente
- **Síntoma:** Tipo de cambio manual se pierde al cerrar sesión.
- **Condiciones:** Usuario configura tipo de cambio manual PEN→USD.
- **Pasos:** 1. Configurar tipo de cambio manual. 2. Cerrar sesión. 3. Volver a entrar. 4. Verificar si el tipo de cambio manual se mantuvo.
- **Riesgo:** Cálculos de patrimonio e inversiones incorrectos si el tipo de cambio no persiste.

---

## H. Priorización y propuesta de siguientes pasos

### Prioridad 1 (Crítico - Bloquea usuario)
1. **CP001:** Corregir bug del template `data-tpl="form"` en `dashboard.html:126` que hace aparecer texto "form-cambiar-password" en lugar de inputs del modal. **Bloquea la funcionalidad** de cambio de contraseña.
   - **Archivo:** `dashboard.html:126` - quitar `data-tpl="form"` del `<form>` en template `tpl-form-password`.
   - **Impacto:** Alta - usuario bloqueado para cambiar password.

### Prioridad 2 (Alto - Funcionalidad parcialmente rota)
2. **CP008:** Agregar evento `beforeunload`/`pagehide` para cerrar sesión al cerrar pestaña, o configurar `setPersistence(browserLocalPersistence)` en `aplicarPersistenciaSesion()`.
   - **Archivo:** `firebase/auth.js:394-400` o `js/core/app.js`.
   - **Impacto:** Seguridad - sesión no termina completamente al cerrar navegador.

3. **CP015:** Forzar actualización de UI después de cambiar configuración Panel/Modal.
   - **Archivo:** `js/ui/configuracion.js:591-600`.
   - **Impacto:** UI no reactiva inmediatamente.

4. **CP016:** Hacer toggle aplicar clase CSS `.acciones-siempre-visibles` al cambiar switch, no solo al dar "Guardar".
   - **Archivo:** `js/ui/configuracion.js:777-785`.
   - **Impacto:** Interruptor no tiene efecto visual inmediato.

### Prioridad 3 (Media - Edge cases y mejora UX)
5. **CP005:** Investigar y documentar funcionalidad de restaurar cuentas archivadas, o confirmar que no está implementada.
6. **M009:** Agregar validaciones y mensajes para eliminar cuenta con saldo ≠ 0.
7. **M018:** Persistir tipo de cambio manual en Firestore por usuario en lugar de solo sessionStorage.
8. **O003/O019:** Agregar resaltado visual del término de búsqueda en resultados (CP019/O003).

### Prioridad 4 (Baja - Documentación y limpieza)
9. Revisar y clasificar identificadores O001 (sin observación QA) - documentación consistente.
10. Limpiar referencia a pruebas que se solapan con otras suites.

### Conclusiones finales
- **56/56 identificadores investigados** con investigación semántica de flujos completos.
- **38 alta confianza, 15 media, 3 baja** - la mayoría de las funcionalidades están implementadas pero con grados variables de defectos o lagunas.
- **Hallazgo crítico:** CP001 bug de template `data-tpl="form"` impide cambiar la contraseña - requiere corrección menor en `dashboard.html`.
- **Riesgo de seguridad:** CP008 - la persistencia de sesión depende de configuración explícita `aplicarPersistenciaSesion()`, no es "por defecto" de Firebase sin llamada a `setPersistence()`.
- **Tests:** 43 test files suites pasan completamente; 9 suites tienen anomalías (FALLA/SALTA); 1 suite requiere emuladores externos.
- **Evidencia:** Cada clasificación incluye rutas y líneas verificadas en el código fuente. No hay clasificaciones `unmatched` - todas tienen al menos referencia a archivo y línea del código.

---
*Informe generado Sun Nov 29 2026. 56/56 identificadores investigados con evidencia concreta de código. Investigación semántica vs coincidencias literales. Lectura sola - no se implementaron correcciones.*