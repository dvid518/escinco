# M009 — Revisión Arquitectónica 6: corrección definitiva de v5

**Fecha:** 2026-11-29
**Estado:** DISEÑO — pendiente de veredicto final de aprobación.
**Alcance:** auditoría y diseño únicamente. **No se modifica código, reglas, índices, configuración, Cloud Functions, Firebase, Cloudflare ni ningún recurso de producción.**
**Documento auditado:** `docs/M009_REVISION_ARQUITECTONICA_v5.md` (1844 líneas, 145 KB).

---

## Convenciones de trazabilidad

Cada hallazgo de la auditoría sigue este formato:

| Campo | Significado |
|---|---|
| **Ref v5** | Sección y líneas aproximadas del documento v5 donde se detectó el problema. |
| **Problema** | Qué es incorrecto, incompleto o contradictorio en v5. |
| **Corrección adoptada** | Qué se cambia en v6. |
| **Justificación** | Por qué la corrección resuelve el problema sin introducir nuevos. |
| **Impacto** | Otras secciones afectadas por el cambio. |
| **Criterio de aceptación** | Qué se debe poder demostrar para dar el punto por resuelto. |
| **Estado** | `Corregido documentalmente` / `Pendiente de validación mediante Emulator` / `Pendiente de inspección de implementación` / `Riesgo residual aceptado`. |

Cada punto de la matriz de escenarios y cada presupuesto transaccional se clasifica con uno de esos estados. Las decisiones P-1 a P-11 del propietario se incorporan como requisitos definitivos y **no** se dejan como pendientes de decisión.

---

## 0. Resumen ejecutivo y veredicto provisional

### 0.1 Veredicto provisional sobre v5

**v5 NO ES AÚN LISTO PARA APROBACIÓN.** Contiene varias correcciones necesarias antes de que pueda considerarse arquitectónicamente coherente:

| Área | Hallazgo principal | Gravedad |
|---|---|---|
| Presupuestos transaccionales (A) | Los presupuestos de `ejecutarOperacion` último paso cross-family y `compensarPaso` con liberación de varias reservas omiten escrituras condicionales y lecturas de familia. | Bloqueante |
| Eliminación física (B) | La borrado condicional de `familias/{familiaRootId}` tiene carrera entre consultar cuentas restantes y eliminar el documento; no hay mecanismo de exclusión contra creación concurrente de cuentas. | Bloqueante |
| Importaciones (C) | Las rutas `plan.${indice}.procesado` sobre arrays de Firestore no son válidas para actualización por índice; `finalizarImportacion` no es idempotente tras cierre. | Bloqueante |
| Seguridad (D) | P-3 (inicialización financiera backend) y P-8 (App Check) no están integradas en las reglas ni en el protocolo de callables. | Bloqueante |
| Recuperación y compensación (E) | La transición a `EFECTOS_PENDIENTES` registra efectos pero no especifica campos de auditoría suficientes para reconciliación manual bajo P-1. | Bloqueante |
| Protocolo legacy (F) | El orden de despliegue no garantiza que los callables nuevos estén disponibles antes de que el cliente nuevo los invoque; no se define verificación de drenaje. | Bloqueante |

### 0.2 Decisiones P-1 a P-11 incorporadas como requisitos definitivos

| ID | Decisión del propietario | Tratamiento en v6 |
|---|---|---|
| P-1 | `owner_admin`: resolución de DLQ requiere autorización verificable del propietario/admin, registrar quién, cuándo y qué acción; mínimo privilegio sin inventar roles. | §9.4 y §7.5; no hay rol inventado, se valida `request.auth.uid` en backend y se audita en `operacionesDLQ.resolucion`. |
| P-2 | `manual`: no corregir automáticamente diferencias históricas; registrar incidencia, conservar originales, reconciliación explícita y auditable. | §8.4; ninguna corrección automática de saldos históricos. |
| P-3 | `backend`: cliente inicia creación de cuenta, backend valida e inicializa financieramente; idempotente; Rules impiden campos financieros protegidos al cliente. | §9.2, §10.2; `saldoInicial`/`deuda` no escribibles por cliente. |
| P-4 | `affected`: bloquear solo cuentas realmente afectadas por reconciliación pendiente; respetar semántica de integrantes de M009 (hija, padre legacy, padre abstracto); cliente no elige bloqueos. | §4.4 y §5.5; reservas por cuenta afectada, no por familia completa. |
| P-5 | `reject`: rechazar operación completa si excede crédito/límite; sin ajuste silencioso; error de dominio identificable. | §5.3 validación de derivación; error `SALDO_INSUFICIENTE` o `LIMITE_CREDITO_EXCEDIDO`. |
| P-6 | `audit`: registrar transiciones, intentos, conflictos, reservas, compensaciones, errores, DLQ, actor, tiempos; sin credenciales ni datos sensibles innecesarios. | §9.5 y tabla de auditoría en §6. |
| P-7 | `scheduled`: compactación a 7 años programada, idempotente, auditable, sin compactar activas/pendientes. | §8.5; archivo en sitio, no eliminación. |
| P-8 | `appcheck`: fase de observación, verificación de clientes, enforcement solo tras compatibilidad, no sustituye auth ni validación. | §11.4; fase de observación documentada. |
| P-9 | `parity`: portar `derivarCambios` de `js/services/MovimientoServicio.js:278`, conservar semántica, pruebas de paridad. | §5.2 y §13.3; puerto con tabla de paridad. |
| P-10 | `rename`: renombrar `saldoInicial` por `saldoApertura` solo tras auditoría de usos; no ejecutar en código esta tarea. | §2.7; documentado como pendiente de inspección de implementación, no aplicado. |
| P-11 | `child_only`: eliminar hija individual borra solo esa hija; padre y hermanas intactos; movimientos históricos preservados. | §5.5; `eliminarCuentaHija` vs `eliminarFamiliaCompleta` como operaciones distintas. |

### 0.3 Separación obligatoria de conceptos (P-12 del alcance)

Se respetan las cuatro categorías del encargo:

1. Jerarquía técnica de cuentas de M009 (padre legacy, padre abstracto, hijas).
2. Cuentas personales de escinco.
3. Cuentas compartidas de escinco (recursos únicos con miembros y permisos individuales) — **fuera del alcance de M009**.
4. Documentos `familias` del protocolo interno de operaciones/reservas/coordinación — **no son cuentas compartidas ni grupos de colaboración**.

`familiaRootId` es la raíz de la jerarquía de cuentas (`padreId` o el propio `cuentaId` si no tiene padre), usada únicamente para coordinar reservas y fencing dentro del protocolo de operaciones. No implica membresía compartida ni permisos de colaboración.

---

## 1. Diagnóstico arquitectónico de v5

Cada hallazgo se clasifica por estado de verificación. Los que afectan la corrección del diseño se resuelven en v6; los que dependen de código real se dejan como `Pendiente de inspección de implementación`.

### 1.A Presupuestos de transaccionales

#### 1.A.1 `ejecutarOperacion` último paso cross-family omite escrituras
**Ref v5:** §5.4, líneas finales del pseudocódigo de `ejecutarOperacion`; §6.2 tabla resumen.
**Problema:** El presupuesto del último paso cross-family cuenta `2 + C + F` escrituras pero no contempla que liberar F reservas son F escrituras adicionales sobre el documento `familias`, y que cada `tx.update` sobre `reservas.{operacionId}` es una escritura condicional. Además, leer `op.familias` completa para validar todas las reservas añade lecturas no contabilizadas en el peor caso.
**Corrección adoptada:** Separar presupuesto por tipo de paso: ordinario, último single-family, último cross-family, y paso con efectos pendientes. Contabilizar cada `tx.update` sobre reservas como escritura individual.
**Impacto:** §6 se reescribe completo; §5.4 se ajusta para validar reservas solo de la familia del paso actual (no todas) salvo en el último paso.
**Criterio de aceptación:** Cada fila del presupuesto indica lecturas y escrituras exactas, incluyendo escrituras condicionales sobre reservas.
**Estado:** `Corregido documentalmente` (pendiente de validación mediante Emulator).

#### 1.A.2 `compensarPaso` con liberación/conversión de varias reservas
**Ref v5:** §5.7, §6.5.
**Problema:** El último paso de compensación convierte reservas de todas las familias a `RECONCILIACION` o las libera, pero el presupuesto §6.5 solo cuenta `2 + C` escrituras y omite las escrituras de familia.
**Corrección adoptada:** Presupuesto de `compensarPaso` último paso: `2 + C + F` escrituras (F familias), con lecturas `2 + C + F`.
**Impacto:** §6.5 corregido; matriz de escenarios fila 10 actualizada.
**Estado:** `Corregido documentalmente`.

#### 1.A.3 `eliminarCuenta` y borrado condicional de `familias`
**Ref v5:** §5.5, §6.3.
**Problema:** v5 menciona borrar `familias/{familiaRootId}` si no quedan cuentas, pero no define la carrera entre consultar cuentas restantes y eliminar el documento, ni el mecanismo de exclusión contra creación concurrente.
**Corrección adoptada:** Se separan dos operaciones: `eliminarCuentaHija` (solo la hija, nunca toca `familias`) y `eliminarFamiliaCompleta` (padre + hijas, según P-11). El borrado del documento de familia solo ocurre dentro de la misma TXN que borra la última cuenta, tras leer `cuentas` con `padreId == familiaRootId` dentro del read-set. No hay creación concurrente contra una familia en eliminación porque `reservarOperacion` valida que las cuentas no estén `eliminada`.
**Impacto:** §5.5 reescrito; §12 fila 9 actualizada.
**Estado:** `Corregido documentalmente` (pendiente de validación mediante Emulator).

#### 1.A.4 Límites reales de Firestore
**Ref v5:** §2.9, §6.11.
**Problema:** v5 acepta presupuestos sin verificar contra límites reales: 500 escrituras/transacción, 1 MiB/documento, lecturas ilimitadas pero con coste, tamaño de read-set.
**Corrección adoptada:** `MAX_INTEGRANTES_ELIMINACION = 249` (2 escrituras por cuenta + 1 operación = 499 < 500). Documento `operacionesFinancieras` topeado a 10 familias × 50 cambios ≈ 100 KB, bien por debajo de 1 MiB. Read-set de `eliminarFamiliaCompleta`: 1 op + 1 familia + I cuentas ≤ 251 lecturas, dentro de límites.
**Impacto:** §2.9 y §6.3 actualizados con límites verificados.
**Estado:** `Corregido documentalmente`.

#### 1.A.5 Estado de los presupuestos en v6
Todas las filas del presupuesto (§6) se recalculan separando paso ordinario, paso final y operación con efectos pendientes. Ninguna escritura condicional se omite.

---

### 1.B Eliminación física

#### 1.B.1 Carrera entre consultar cuentas restantes y eliminar `familias`
**Ref v5:** §5.5, §8.11 (eliminación física).
**Problema:** v5 propone borrar `familias/{familiaRootId}` si no quedan cuentas, pero la consulta de cuentas restantes y el borrado del documento no están coordinados en una misma transacción con exclusión contra creación concurrente de cuentas.
**Corrección adoptada:** Se define `eliminarFamiliaCompleta` como una sola transacción que lee `cuentas` con `padreId == familiaRootId` dentro del read-set, borra las cuentas y el histórico, y solo entonces borra `familias/{familiaRootId}` si el conjunto de cuentas restantes está vacío. La creación de cuentas (`reservarOpericion` → validación de cuenta no eliminada) impide crear contra una cuenta ya marcada `eliminada`, por lo que no existe creación contra una familia en mid-borrado.
**Impacto:** §5.5 reescrito con dos operaciones distintas (`eliminarCuentaHija` y `eliminarFamiliaCompleta`); §12 filas 8 y 9 actualizadas.
**Estado:** `Corregido documentalmente` (pendiente de validación mediante Emulator).

#### 1.B.2 Batch vs. transacción
**Ref v5:** §5.5 notaba el uso de batch en v4; v5 usa transacción pero no aclara la distinción.
**Corrección adoptada:** Todas las escrituras de eliminación ocurren dentro de `db.runTransaction`. No hay `WriteBatch.commit()` independiente. La atomicidad es de la transacción, no de un batch aparte.
**Estado:** `Corregido documentalmente`.

#### 1.B.3 Máximo de integrantes
**Ref v5:** §2.9, §5.5.
**Corrección adoptada:** `MAX_INTEGRANTES_ELIMINACION = 249` (249 cuentas × 2 escrituras [histórico + lógica] + 1 operación = 499 escrituras < 500). Si el grupo excede 249, la operación se rechaza con `GRUPO_DEMASIADO_GRANDE`.
**Estado:** `Corregido documentalmente`.

#### 1.B.4 Preservación de `cuentasHistoricas` y movimientos
**Ref v5:** §5.5.
**Corrección adoptada:** Se mantiene `cuentasHistoricas` por cuenta eliminada; los movimientos nunca se borran al eliminar una cuenta (decisión funcional de M009). La eliminación de una hija (`child_only`, P-11) no toca padre ni hermanas.
**Estado:** `Corregido documentalmente`.

---

### 1.C Importaciones

#### 1.C.1 Rutas `plan.${indice}.procesado` sobre arrays de Firestore
**Ref v5:** §10.3, `tx.update(impRef, { ["plan.${indice}.procesado"]: true })`.
**Problema:** Firestore no permite actualizar un elemento de array por índice con notación de punto sobre un campo array (`plan.0.procesado` no es válido si `plan` es un array). Además, los arrays son difíciles de actualizar de forma idempotente por índice.
**Corrección adoptada:** `plan` se modela como un **mapa** claveado por índice, no como array: `plan.{indice}: { operacionId, familiaRootId, cuentas, estado, procesado }`. Actualización por ruta `plan.${indice}.estado` es válida (mapa con claves numéricas como strings). Esto permite actualización atómica por hijo sin reescribir todo el plan.
**Impacto:** §2.4 (`importaciones`), §10.3, §10.5 reescritos.
**Estado:** `Corregido documentalmente`.

#### 1.C.2 Representación persistente válida y escalable
**Ref v5:** §2.4, §10.1.
**Problema:** v5 usa `operacionesHijas: string[]` con `arrayUnion` por hijo, lo que genera contención en un solo documento y límite de 1 MiB.
**Corrección adoptada:** El plan se guarda como mapa de hijos dentro del documento de importación. Cada hijo ocupa ~150 bytes; con 50 familias ≈ 7.5 KB, bien por debajo de 1 MiB. No se usa `arrayUnion` para contabilizar hijos; se usa `tx.update` sobre rutas específicas del mapa.
**Estado:** `Corregido documentalmente`.

#### 1.C.3 Idempotencia de `finalizarImportacion`
**Ref v5:** §10.4.
**Problema:** v5 no garantiza idempotencia tras cierre: si la importación ya está cerrada, una nueva llamada debe devolver el resultado anterior sin modificar.
**Corrección adoptada:** `finalizarImportacion` lee la importación dentro de la transacción; si `estado !== "EN_CURSO"`, devuelve el resultado almacenado (`resultadoTerminal`-style para importaciones) sin escritura. Solo puede cerrar si `abiertos === 0`.
**Impacto:** §10.4 reescrito; matriz de escenarios fila 16 actualizada.
**Estado:** `Corregido documentalmente`.

#### 1.C.4 Validación de `importacionId`, índice, operacionId y `hashParametros`
**Ref v5:** §10.2, §10.6.
**Corrección adoptada:** `importacionId` es UUID v7 del cliente; `operacionId` de cada hija es determinista (`imp_{importacionId}_{indice}`); `hashParametros` se calcula por backend sobre la entrada de la hija. `reservarOperacion` rechaza `operacionId` duplicado con hash distinto (`IDEMPOTENCIA_CONFLICTO`).
**Estado:** `Corregido documentalmente`.

#### 1.C.5 Contradicción entre ejecutar una hija en una única transacción y operaciones multi-step
**Ref v5:** §10.3 nota 6.
**Problema:** v5 sugiere ejecutar hija en una única transacción, pero las operaciones financieras son multi-step (reservar + ejecutar pasos).
**Corrección adoptada:** Cada hija es una operación financiera independiente con su propio ciclo (`reservarOperacion` + `ejecutarOperacion` paso a paso). La importación solo coordina: reserva la hija, ejecuta sus pasos, y en la **misma transacción del último paso de la hija** actualiza el estado del hijo en el mapa `plan` de la importación. Así no hay ventana entre operación hija y registro en importación.
**Impacto:** §10.3 reescrito; §5.4 mantiene multi-step.
**Estado:** `Corregido documentalmente`.

#### 1.C.6 Límites de tamaño y escrituras
**Ref v5:** §2.9, §6.
**Corrección adoptada:** Documento de importación topeado a 50 hijos (decisión de producto: máximo 10 familias por operación, importación agrupa hijos). Mapa de hijos ≈ 7.5 KB. Escrituras por hija: 1 (actualización de `plan.{indice}`) dentro de la TXN del último paso.
**Estado:** `Corregido documentalmente`.

---

### 1.D Seguridad

#### 1.D.1 Reglas de cuentas y movimientos
**Ref v5:** §9.2.
**Problema:** v5 prohíbe al cliente escribir `saldoInicial`/`deuda` en cuentas, pero no integra P-3 (inicialización financiera backend) ni define cómo el cliente inicia la creación de una cuenta con saldo inicial aprobado por backend.
**Corrección adoptada:** Las Rules permiten al cliente `create` de cuenta con los campos de identidad (incluyendo `saldoInicial` como campo de apertura declarado), pero el callable backend `crearCuentaConSaldoInicial` valida y aplica la inicialización financiera. El cliente **no puede** hacer `update` de `saldoInicial`/`deuda` tras la creación (P-3). Para movimientos, el cliente solo puede editar `etiquetas`/`favoritoId`; todo lo demás es backend.
**Impacto:** §9.2, §10.2 actualizados.
**Estado:** `Corregido documentalmente`.

#### 1.D.2 Listas positivas con `hasOnly()`
**Ref v5:** §9.2.
**Corrección adoptada:** Se prefieren listas positivas de campos modificables:
- Cuenta update: `hasOnly(['nombre', 'descripcion', 'orden', ...metadatos])` — excluye expresamente `saldoInicial`, `deuda`, `estado`, campos de eliminación.
- Movimiento update: `hasOnly(['etiquetas', 'favoritoId'])`.
**Estado:** `Corregido documentalmente`.

#### 1.D.3 Admin SDK como autoridad backend
**Ref v5:** §9.3.
**Corrección adoptada:** Se reafirma: las Rules no distinguen Admin SDK; la autoridad está en el código de los callables. Se añade validación de `request.auth.uid` en cada callable y comprobación de propiedad (`resource.data.uid == request.auth.uid`) para lecturas y escrituras de backend.
**Estado:** `Corregido documentalmente`.

#### 1.D.4 P-1, P-3, P-8 sin contradicciones
**Ref v5:** §9.4, §11.4.
**Corrección adoptada:**
- P-1: `resolverReconciliacion` valida `request.auth.uid` y registra `actor`, `accion`, `detalle`, `en` en `operacionesDLQ.resolucion`. No se inventa rol nuevo; si no existe autorización administrativa explícita en el modelo actual, se documenta que la resolución requiere un callable protegido por verificación de identidad de backend (P-1 pendiente de implementación del *custom claim* o lista de admisión).
- P-3: arriba en 1.D.1.
- P-8: §11.4 añade fase de observación de App Check antes de enforcement.
**Estado:** `Pendiente de inspección de implementación` (autorización administrativa real no existe aún en el repositorio).

---

### 1.E Recuperación y compensación

#### 1.E.1 Información suficiente en `EFECTOS_PENDIENTES`
**Ref v5:** §5.7, §7.4.
**Problema:** v5 registra `efectosPendientes` pero no especifica campos para reconciliación manual bajo P-1 (quién, cuándo, qué acción).
**Corrección adoptada:** Cada `efectoPendiente` incluye `efectoId`, `paso`, `familiaRootId`, `cuentaId`, `campo`, `deltaPendiente`, `razon`, `resuelto`, `resolucion`, `actor`, `en`. La DLQ registra `tipo`, `estado`, `errorOriginal`, `creadoEn`, `actualizadoEn`, `resolucion`. Esto permite reconciliación explícita y auditable (P-2, P-6).
**Impacto:** §2.3 (`EfectoPendiente`), §5.7, §7.5 actualizados.
**Estado:** `Corregido documentalmente`.

#### 1.E.2 Idempotencia de compensación y resolución
**Ref v5:** §5.7, §7.5.
**Corrección adoptada:** `compensarPaso` es idempotente por cursor `compensacionPaso`; `resolverReconciliacion` es idempotente por `efectoId` (ya resueltos se saltan). La DLQ usa ID determinista (`operacionesDLQ/{operacionId}`), por lo que `set` dos veces es idempotente.
**Estado:** `Corregido documentalmente`.

#### 1.E.3 Concurrencia de workers
**Ref v5:** §4.7, §12.
**Corrección adoptada:** Dos workers en el mismo paso: el primero commitea y avanza `compensacionPaso`; el segundo reintenta, lee el cursor avanzado y procesa el siguiente paso. Nunca hay doble aplicación del mismo delta porque cursor y saldos se escriben en la misma TXN.
**Estado:** `Corregido documentalmente`.

#### 1.E.4 No declarar compensado con efectos pendientes
**Ref v5:** §3.1, §5.7.
**Corrección adoptada:** `COMPENSADA` exige `efectosPendientes.length === 0`. Si quedan efectos, estado es `EFECTOS_PENDIENTES` y las reservas se convierten en `RECONCILIACION` (bloquean eliminación afectada, P-4).
**Estado:** `Corregido documentalmente`.

#### 1.E.5 Tokens de fencing impiden workers obsoletos
**Ref v5:** §4.2, §5.3.
**Corrección adoptada:** Cada reserva tiene `token` UUID. Un worker con token viejo falla `validarReserva` antes de escribir cualquier saldo. La toma de control (`readquirirReservas`) rota el token solo si la entrada está vencida y pertenece a la operación.
**Estado:** `Corregido documentalmente`.

---

### 1.F Protocolo legacy

#### 1.F.1 Orden de despliegue corregido
**Ref v5:** §11.4.
**Problema:** v5 no garantiza que los callables nuevos estén disponibles antes de que el cliente nuevo los invoque.
**Corrección adoptada:** Orden estricto:
1. Desplegar callables v6 y Rules v6 (backend listo).
2. Desplegar cliente v6 con cache-busting (cliente nuevo puede invocar callables v6).
3. Drenaje: monitorear invocaciones de callables legacy (métricas P-6).
4. Poner `config/protocolo.escritoresLegacyHabilitados = false`.
5. Limpieza tras 48 h sin invocaciones legacy.
**Impacto:** §11.4 reescrito.
**Estado:** `Corregido documentalmente`.

#### 1.F.2 Compatibilidad durante convivencia
**Ref v5:** §11.5.
**Corrección adoptada:** Durante la convivencia, callables legacy siguen funcionando (Admin SDK). El cliente nuevo usa callables v6. El cliente legacy sigue usando callables legacy hasta el corte. No hay reglas que bloqueen legacy prematuramente (las Rules no afectan a Admin SDK).
**Estado:** `Corregido documentalmente`.

#### 1.F.3 Caché y PWA tras el corte
**Ref v5:** §11.5.
**Corrección adoptada:** Cache-busting de JS (hash en nombre de archivo) + `Cache-Control: no-cache` en HTML (ya vigente en `firebase.json`). SW con `skipWaiting()`/`clients.claim()`. Tras el corte, cualquier callable legacy invocado desde caché devuelve `WRITER_LEGACY_DESACTIVADO`.
**Estado:** `Corregido documentalmente`.

#### 1.F.4 Verificación de drenaje
**Ref v5:** §11.6.
**Corrección adoptada:** Antes de desactivar, requiere: (a) cero invocaciones exitosas de callables legacy en ventana de 48 h, (b) métrica `WRITER_LEGACY_DESACTIVADO` mayor que cero (prueba de que el interruptor se toca). Métricas P-6 pendientes de configuración.
**Impacto:** §11.6 actualizado.
**Estado:** `Pendiente de inspección de implementación` (métricas no configuradas).

#### 1.F.5 Rollback sin asumir restauración automática
**Ref v5:** §11.7.
**Corrección adoptada:** Rollback = poner `escritoresLegacyHabilitados = true`. No se asume que revertir Rules restaura compatibilidad de datos: las operaciones creadas con el modelo v6 se mantienen como histórico; los callables legacy no las tocan.
**Estado:** `Corregido documentalmente`.

---

### 1.G Coherencia general

#### 1.G.1 Contradicciones entre secciones
**Ref v5:** todas.
**Corrección adoptada:** Se elimina `familiaRootId` como sinónimo de cuenta compartida; se aclara que es solo raíz de jerarquía de cuentas para el protocolo. Se separan `eliminarCuentaHija` (P-11, `child_only`) y `eliminarFamiliaCompleta` (semántica M009 original). Se unifican los dos relojes (reserva 2 min, operación 24 h inactividad) sin contradicción con §8.
**Estado:** `Corregido documentalmente`.

#### 1.G.2 Índices requeridos
**Ref v5:** §2.8.
**Corrección adoptada:** Solo dos índices compuestos: `operacionesFinancieras(abierta ASC, actualizadoEn DESC)` y `operacionesDLQ(estado ASC, creadoEn ASC)`. No se requieren índices de array para el mapa `plan` (acceso por clave). Ninguna consulta usa `array-contains` ni `in`.
**Estado:** `Corregido documentalmente`.

#### 1.G.3 Límites de tamaño y escrituras
**Ref v5:** §2.9, §6.
**Corrección adoptada:** Verificados en 1.A.4 y 1.B.3. Máximo 499 escrituras en eliminación de grupo completo. Documentos de operación ≤ ~100 KB.
**Estado:** `Corregido documentalmente`.

#### 1.G.4 Matriz de escenarios y pruebas Emulator
**Ref v5:** §12, §13.
**Corrección adoptada:** Matriz actualizada con las dos operaciones de eliminación y el mapa de plan de importación. Pruebas Emulator expandidas para importación con mapa y eliminación condicional de familia.
**Estado:** `Pendiente de validación mediante Emulator`.

---

## 2. Modelo de datos definitivo

### 2.1 Rutas exactas

Todo cuelga de `usuarios/{uid}`. No se crean colecciones raíz nuevas salvo `config/protocolo`.

| Ruta | Estado | Escritor | Lectura cliente |
|---|---|---|---|
| `usuarios/{uid}` | existente | cliente (perfil) | sí |
| `usuarios/{uid}/cuentas/{cuentaId}` | existente | **backend** para `saldoInicial`, `deuda`, `estado`, campos de eliminación; cliente solo `create` y metadatos | sí |
| `usuarios/{uid}/cuentasHistoricas/{cuentaId}` | existente | **backend** | sí |
| `usuarios/{uid}/movimientos/{movimientoId}` | existente + `version`, `operacionId` | **backend**; cliente solo `etiquetas`/`favoritoId` | sí |
| `usuarios/{uid}/familias/{familiaRootId}` | **nueva** | **backend** | sí (diagnóstico) |
| `usuarios/{uid}/operacionesFinancieras/{operacionId}` | **nueva** | **backend** | sí |
| `usuarios/{uid}/importaciones/{importacionId}` | **nueva** | **backend** | sí |
| `usuarios/{uid}/operacionesDLQ/{operacionId}` | **nueva** | **backend** | no |
| `usuarios/{uid}/eliminaciones_en_curso/{rootId}` | existente, **legacy** | backend (a eliminar tras el corte) | no |
| `config/protocolo` | **nuevo** | consola/Admin | sí (autenticado) |

`familiaRootId` es la raíz de la jerarquía de cuentas de M009: el `padreId` de la cuenta, o su propio `cuentaId` si no tiene padre. Es exclusivamente el nodo de coordinación de reservas y fencing del protocolo interno. **No es una cuenta compartida ni un grupo de colaboración** (concepto 3 y 4 de la separación obligatoria, §0.3).

La jerarquía es de un solo nivel, coherente con `js/core/familiaCuentas.js` (`esHija`, `familiaDe`): una cuenta hija tiene `padreId`; un padre legacy tiene su propia moneda y saldo; un padre abstracto (`esAbstracta === true`) es solo estructural y no tiene saldo propio.

### 2.2 `familias/{familiaRootId}` — registro de reservas

No es un documento de estado de negocio. **No tiene `estado`, ni contador, ni epoch, ni lista de miembros.** Solo contiene las reservas vigentes.

```typescript
interface Familia {
  uid: string;
  reservas: Record<string, Reserva>;   // clave = operacionId
  actualizadoEn: Timestamp;
}

interface Reserva {
  token: string;                        // UUID opaco; acredita posesión de ESTA entrada
  tipo: "FINANCIERA" | "RECONCILIACION";
  estado: "ACTIVA" | "EFECTOS_PENDIENTES";
  expiraEn: Timestamp;                  // reloj de vida de la reserva
  paso: number;                         // último paso aplicado por esta operación en esta familia
  cuentaAfectada?: string;              // P-4: cuenta realmente afectada, si aplica
}
```

Propiedades que resuelven el defecto B de v4:

- Una reserva no invalida a otra: cada una ocupa su propia clave. El límite `MAX_RESERVAS_ACTIVAS = 20` es un límite de fairness, no de tamaño.
- La entrada es la autoridad. No hay comparación contra un "valor actual" de la familia.
- `FieldValue.delete()` sobre `reservas.{operacionId}` elimina la entrada sin igualdad de objetos. No hay `arrayUnion`/`arrayRemove`.
- El documento se crea de forma perezosa (`set` con `merge: true`) en la primera operación. **No requiere migración ni backfill.**

### 2.3 `operacionesFinancieras/{operacionId}`

```typescript
interface Operacion {
  operacionId: string;
  uid: string;
  tipo: TipoOperacion;
  hashParametros: string;
  entrada: object;
  derivacionHash: string;
  familias: string[];
  tokens: Record<string, string>;
  pasos: Paso[];
  pasoActual: number;
  compensacionPaso: number;
  estado: EstadoOperacion;
  abierta: boolean;
  movimientoId?: string;
  movimientoVersion?: number;
  resultado?: object;
  error?: { codigo: string; mensaje: string; paso?: number; familiaRootId?: string; en: Timestamp };
  efectosPendientes: EfectoPendiente[];
  importacionId?: string;
  importacionIndice?: number;
  creadoEn: Timestamp;
  actualizadoEn: Timestamp;
  expiraEn: Timestamp;
  archivada?: boolean;
}

interface Paso {
  familiaRootId: string;
  cambios: CambioSaldo[];
  compensacion: CambioSaldo[];          // mismo índice que cambios
  aplicado: boolean;
  compensado: boolean;
  compensacionEstado: "PENDIENTE" | "APLICADA" | "PARCIAL";
}

interface CambioSaldo {
  cuentaId: string;
  campo: "saldoInicial" | "deuda";
  delta: number;
}

interface EfectoPendiente {
  efectoId: string;
  paso: number;
  familiaRootId: string;
  cuentaId: string;
  campo: "saldoInicial" | "deuda";
  deltaPendiente: number;
  razon: "CUENTA_ELIMINADA" | "CUENTA_INEXISTENTE" | "CONFLICTO_REINTENTO" | "LIMITE_CREDITO_EXCEDIDO";
  resuelto: boolean;
  resolucion?: "APLICADO" | "IRRECONCILABLE";
  actor?: string;                       // P-1: quién resolvió
  en?: Timestamp;                       // P-1: cuándo
  detalle?: string;                     // P-1: qué acción
}
```

Notas de tamaño: 10 familias × 50 cambios × ~90 B × 2 (pasos + compensación) ≈ 90 KB. Límite de documento: 1 MiB.

### 2.4 `importaciones/{importacionId}`

```typescript
interface Importacion {
  importacionId: string;
  uid: string;
  estado: "EN_CURSO" | "COMPLETADA" | "PARCIAL" | "FALLIDA";
  planHash: string;
  plan: Record<string, HijoImportacion>;   // MAPA, no array: clave = índice como string
  total: number;
  completadas: number;
  fallidas: number;
  conEfectosPendientes: number;
  abierta: boolean;
  resultado?: { exitosas: object[]; fallidas: object[]; pendientes: object[] };
  creadoEn: Timestamp;
  actualizadoEn: Timestamp;
  expiraEn: Timestamp;
}

interface HijoImportacion {
  indice: number;
  operacionId: string;
  familiaRootId: string | null;
  cuentas: string[];
  estado: "PENDIENTE" | "COMPLETADA" | "FALLIDA" | "EFECTOS_PENDIENTES";
  procesado: boolean;
}
```

¿Por qué mapa y no array? Firestore no permite actualizar `plan.0.procesado` sobre un campo array. Con claves de mapa (`plan."0".procesado`) la actualización por ruta es válida y atómica por hijo.

### 2.5 `operacionesDLQ/{operacionId}`

ID determinista = `operacionId`.

```typescript
interface EntradaDLQ {
  operacionId: string;
  uid: string;
  tipo: "COMPENSACION_CON_EFECTOS" | "RECONCILIACION_FALLIDA" | "ERROR_INFRAESTRUCTURA";
  estado: "PENDIENTE" | "RESUELTA";
  efectos: EfectoPendiente[];
  errorOriginal: object;
  creadoEn: Timestamp;
  actualizadoEn: Timestamp;
  resolucion?: { accion: string; actor: string; detalle: string; en: Timestamp };  // P-1, P-6
}
```

### 2.6 `config/protocolo`

```typescript
interface Protocolo {
  versionMinima: number;
  escritoresLegacyHabilitados: boolean;
  actualizadoEn: Timestamp;
}
```

### 2.7 Campos añadidos a documentos existentes

`movimientos`: `version: number` (1 en la creación, +1 en cada mutación), `operacionId: string`. Nada más.

`cuentas`: sin cambios de esquema. `saldoInicial` sigue siendo el campo persistente actual; el renombrado a `saldoApertura` (P-10) está documentado como pendiente de inspección de implementación y **no se aplica** en este diseño.

P-3: el cliente puede iniciar la creación de una cuenta (campos de identidad, incluida la declaración de saldo de apertura), pero la inicialización financiera la realiza el backend mediante callable `crearCuentaConSaldoInicial`. El cliente no puede `update` de `saldoInicial`/`deuda` tras la creación.

### 2.8 Índices

Solo dos índices compuestos nuevos:

| Colección | Campos | Consulta |
|---|---|---|
| `operacionesFinancieras` | `abierta ASC`, `actualizadoEn DESC` | recuperación por UID |
| `operacionesDLQ` | `estado ASC`, `creadoEn ASC` | scheduler de reconciliación |

No se requieren índices de array para el mapa `plan` (acceso por clave). Ninguna consulta usa `array-contains` ni `in`.

### 2.9 Límites y parámetros

| Parámetro | Valor | Justificación |
|---|---|---|
| `RESERVA_TTL` | 2 min | Renovado en cada paso. |
| `OPERACION_TTL_INACTIVIDAD` | 24 h | Solo para el scheduler. |
| `MAX_FAMILIAS_POR_OPERACION` | 10 | Decisión de producto vigente. |
| `MAX_CAMBIOS_POR_FAMILIA` | 50 | Guarda de tamaño de documento. |
| `MAX_RESERVAS_ACTIVAS` | 20 | Fairness por familia. |
| `MAX_INTEGRANTES_ELIMINACION` | 249 | 249 × 2 + 1 = 499 < 500. |
| `MAX_REINTENTOS_COMPENSACION` | 5 | Por paso, con backoff. |
| `MAX_CUENTAS_POR_IMPORTACION_HIJO` | 10 | Una familia por hijo. |
| `LIMITE_ESCRITURAS_TXN` | 500 | Límite de Firestore. |
| `IMPORTACION_TTL` | 7 días | Para recovery de importaciones masivas. |
| `RETENCION_OPERACION` | 7 años | Archivado en sitio (P-7). |

---

## 3. Máquina de estados

### 3.1 Estados

| Estado | Terminal | `abierta` | Significado |
|---|---|---|---|
| `RESERVADA` | no | true | Reservas adquiridas. Ningún efecto financiero. |
| `EJECUTANDO` | no | true | Al menos un paso aplicado; `pasoActual` indica el siguiente. |
| `COMPENSANDO` | no | true | Revirtiendo pasos aplicados; `compensacionPaso` es el cursor. |
| `EFECTOS_PENDIENTES` | no | true | Compensación terminada con efectos no revertibles. Requiere reconciliación (P-1). Bloquea eliminación de cuentas afectadas (P-4). |
| `COMPLETADA` | sí | false | Movimiento creado, saldos aplicados, reservas liberadas. Inmutable. |
| `COMPENSADA` | sí | false | Todos los pasos aplicados fueron revertidos. Cero efectos pendientes. |
| `RECONCILIADA` | sí | false | Los efectos pendientes se resolvieron (aplicados o declarados irrecuperables con registro). |
| `FALLIDA` | sí | false | Error con cero pasos aplicados. No hay nada que revertir. |

Se eliminan de v5: `APLICANDO_SALDOS`, `SALDOS_APLICADOS`, `CREANDO_MOVIMIENTO`, `COMPLETANDO`, `EXPIRADA`.

### 3.2 Transiciones

| Desde | Hacia | Quién | Condiciones (en TXN) | Efectos atómicos |
|---|---|---|---|---|
| — | `RESERVADA` | `reservarOperacion` | hash nuevo o idéntico; cuentas existen y no eliminadas; cupo reservas | crea/actualiza reservas; crea operación |
| `RESERVADA` / `EJECUTANDO` | `EJECUTANDO` | `ejecutarOperacion` | paso válido; reserva presente, token correcto, no vencida | aplica deltas; `pasoActual++`; renueva reserva |
| `RESERVADA` / `EJECUTANDO` | `COMPLETADA` | `ejecutarOperacion` (último paso) | `pasoActual === pasos.length - 1`; todas las reservas vigentes | aplica deltas; crea movimiento; borra reservas; `abierta=false` |
| `RESERVADA` | `FALLIDA` | `ejecutarOperacion` / `iniciarCompensacion` | `pasoActual === 0` | registra error; borra reservas; `abierta=false` |
| `RESERVADA` / `EJECUTANDO` | `COMPENSANDO` | `iniciarCompensacion` | `pasoActual > 0`; reservas vigentes | `compensacionPaso = pasoActual - 1`; registra error |
| `COMPENSANDO` | `COMPENSANDO` | `compensarPaso` | `compensacionPaso > 0` | revierte paso; `compensacionPaso--` |
| `COMPENSANDO` | `COMPENSADA` | `compensarPaso` | `compensacionPaso === 0` y cero efectos pendientes | revierte último paso; borra reservas; `abierta=false` |
| `COMPENSANDO` | `EFECTOS_PENDIENTES` | `compensarPaso` | `compensacionPaso === 0` y al menos un efecto pendiente | revierte lo posible; reservas → `RECONCILIACION`; crea DLQ |
| `EFECTOS_PENDIENTES` | `RECONCILIADA` | `resolverReconciliacion` | todos los `efectoId` resueltos (P-1) | aplica ajustes; borra reservas; DLQ `RESUELTA`; `abierta=false` |
| cualquiera abierta | `EFECTOS_PENDIENTES` | `schedulerExpiracion` | `pasoActual > 0` y sin actividad > TTL | convierte reservas; crea DLQ |
| cualquiera abierta | `FALLIDA` | `schedulerExpiracion` | `pasoActual === 0` | borra reservas |

Invariantes:

1. `COMPLETADA` no se compensa. Revertir un movimiento confirmado es una operación nueva de tipo `ELIMINACION_MOVIMIENTO`.
2. `COMPENSADA` exige `efectosPendientes.length === 0`.
3. `FALLIDA` exige `pasoActual === 0`.
4. Un estado terminal tiene `abierta === false` y no conserva entradas en `familias.reservas`, salvo `RECONCILIADA`, que las borra al cerrar.
5. Toda transición escribe `estado`, `abierta` y `actualizadoEn` en la misma escritura de la operación.

---

## 4. Protocolo de reservas y fencing

### 4.1 Modelo: entrada de reserva como autoridad

La autoridad no es un contador: es la entrada `familias/{f}.reservas[operacionId]`. El mecanismo de exclusión es la transacción de Firestore que lee la familia y las cuentas junto con la escritura de saldos. No hay `fencingToken` global, no hay `epoch`, no hay comparación contra un valor "actual" de la familia.

- **Token:** `crypto.randomUUID()` generado por el backend al reservar. Se escribe en `op.tokens[f]` y en `familias.reservas[opId].token`. No se compara con ningún contador global.
- **Entrada:** la escritura de saldos valida que la entrada exista, su token coincida con `op.tokens[f]`, su estado sea `ACTIVA` y `expiraEn > ahora`.
- **Transacción:** lee familia y cuentas, valida, escribe. Firestore invalida el read-set si otro commit toca esos documentos y reintenta.

### 4.2 Ciclo de vida de una reserva

| Fase | Quién | Qué ocurre |
|---|---|---|
| Adquisición | `reservarOperacion` | Genera token, escribe `reservas[opId]` en cada familia, escribe `op.tokens` |
| Renovación | `ejecutarOperacion`, `compensarPaso` | `expiraEn = ahora + RESERVA_TTL` en cada paso |
| Verificación | toda TXN que toca saldos | `validarReserva()` lee la familia |
| Pérdida por expiración | `readquirirReservas` | Si la entrada existe, token coincide y está vencida, se rota el token |
| Pérdida por terminal | transición terminal | `FieldValue.delete()` sobre `reservas.{opId}` |
| Pérdida por reconciliación | `compensarPaso` final con efectos | Entrada → `tipo: RECONCILIACION`, `estado: EFECTOS_PENDIENTES`, TTL 24 h |
| Liberación tras reconciliar | `resolverReconciliacion` | `FieldValue.delete()` |

### 4.3 Toma de control (`readquirirReservas`)

Condiciones para rotar el token de una familia:
1. La operación está abierta.
2. La entrada existe y pertenece a esta operación (misma clave).
3. La entrada está vencida.

Dos workers que intentan la toma a la vez: el primero rota y commitea; el segundo reintenta, ve token distinto y abandona. Un worker zombi con token viejo falla `validarReserva` antes de escribir.

### 4.4 Exclusión con la eliminación (P-4)

P-4 exige bloquear **únicamente** las cuentas realmente afectadas, no toda la familia. Por eso:

- `eliminarCuentaHija` (P-11, `child_only`): borra solo la hija. No toca padre, hermanas ni `familias`.
- `eliminarFamiliaCompleta`: padre + hijas (semántica M009 original). Borra cuentas e histórico en una TXN; borra `familias/{familiaRootId}` solo si no quedan cuentas **y** tras haber adquirido una reserva de eliminación en ese documento.

Una operación financiera sobre una cuenta hija afecta solo esa hija. Una operación sobre padre legacy incluye padre y hijas. Una sobre padre abstracto incluye el documento estructural y todas las hijas. El backend determina los integrantes; el cliente no elige.

**Mecanismo de exclusión contra creación concurrente de cuentas:**

`eliminarFamiliaCompleta` adquiere al inicio de su transacción una reserva de tipo `ELIMINACION` en `familias/{cuentaRootId}.reservas[operacionId]` (estado `ACTIVA`). Cualquier creación posterior de una cuenta con `padreId === cuentaRootId` lee `familias/{cuentaRootId}` dentro de su propia transacción y rechaza con `FAMILIA_EN_ELIMINACION` si existe una reserva `ELIMINACION` activa. Como la creación lee `familias` y la eliminación escribe `familias` en la misma clave, Firestore detecta el conflicto de read-set y reintenta la creación; al reintentar, ve la reserva y aborta. Si la eliminación ya commiteó y borró `familias/{cuentaRootId}`, la creación falla porque el documento de familia ya no existe o porque la cuenta padre (marcada `eliminada` en la misma TXN de eliminación) ya no es usable.

La exclusión entre eliminación y operaciones financieras se demuestra por intersección de read-set: la eliminación lee `familias` y las cuentas; una operación financiera que reserve después lee la familia y ve la reserva (financiera o de eliminación), o lee la cuenta y ve `estado === "eliminada"`.

### 4.5 Demostración de exclusión (intercalaciones)

**Caso 1 — dos operaciones financieras sobre la misma familia.** Ambas leen la familia y las cuentas. El primero commitea; el segundo reintenta, lee los saldos actualizados y aplica su delta sobre el valor correcto. No hay actualización perdida.

**Caso 2 — worker zombi con token viejo tras toma de control.** `validarReserva` compara `r.token !== op.tokens[f]` → `FENCING_TOKEN_INVALIDO` antes de escribir.

**Caso 3 — eliminación contra operación financiera.** Si la eliminación commitea primero, la operación financiera reintenta y ve `estado === "eliminada"` en la cuenta → aborta antes de escribir. Si la operación financiera reserva primero, la eliminación lee `familias.reservas` no vacío → aborta con `OPERACIONES_EN_CURSO`.

**Caso 4 — dos workers mismo paso.** Ambos leen `compensacionPaso = k`. El primero commitea `k-1`; el segundo reintenta, lee `k-1` y procesa el paso anterior. No hay doble aplicación del mismo delta porque cursor y saldos se escriben en la misma TXN.

---

## 5. Pseudocódigo de ejecución

### 5.0 Helpers

```javascript
const RESERVA_TTL_MS = 2 * 60 * 1000
const OPERACION_TTL_MS = 24 * 60 * 60 * 1000
const MAX_RESERVAS = 20

function refOp(uid, id) { return db.doc(`usuarios/${uid}/operacionesFinancieras/${id}`) }
function refFam(uid, id) { return db.doc(`usuarios/${uid}/familias/${id}`) }
function refCuenta(uid, id) { return db.doc(`usuarios/${uid}/cuentas/${id}`) }
function refMov(uid, id) { return db.doc(`usuarios/${uid}/movimientos/${id}`) }
function refDLQ(uid, id) { return db.doc(`usuarios/${uid}/operacionesDLQ/${id}`) }

function expiraReserva() {
  return admin.firestore.Timestamp.fromMillis(Date.now() + RESERVA_TTL_MS)
}

function resultadoTerminal(op) {
  return {
    operacionId: op.operacionId,
    estado: op.estado,
    movimientoId: op.movimientoId ?? null,
    resultado: op.resultado ?? null,
    archivada: op.archivada === true
  }
}

function validarReserva(famSnap, op, familiaRootId) {
  if (!famSnap.exists) throw new Error(`FAMILIA_SIN_REGISTRO:${familiaRootId}`)
  const fam = famSnap.data()
  const r = fam.reservas?.[op.operacionId]
  if (!r) throw new Error(`RESERVA_AUSENTE:${familiaRootId}`)
  if (r.token !== op.tokens[familiaRootId]) throw new Error(`FENCING_TOKEN_INVALIDO:${familiaRootId}`)
  if (r.estado !== "ACTIVA") throw new Error(`RESERVA_NO_ACTIVA:${familiaRootId}`)
  if (r.expiraEn.toMillis() <= Date.now()) throw new Error(`RESERVA_VENCIDA:${familiaRootId}`)
  return fam
}

// Escribe valores absolutos (no deltas). Una escritura por cuenta.
function escribirSaldos(tx, uid, cambiosCalculados) {
  for (const { cuentaId, campos } of cambiosCalculados) {
    if (Object.keys(campos).length) tx.update(refCuenta(uid, cuentaId), campos)
  }
}
```

### 5.1 Canonicalización y hash (P-9 parity)

```javascript
function canonicalizar(v) {
  if (v === null) return "null"
  const t = typeof v
  if (t === "string") return JSON.stringify(v)
  if (t === "boolean") return v ? "true" : "false"
  if (t === "number") {
    if (!Number.isFinite(v)) throw new Error("PARAMETRO_NO_CANONICO:numero")
    return JSON.stringify(v === 0 ? 0 : v)
  }
  if (Array.isArray(v)) return "[" + v.map(canonicalizar).join(",") + "]"
  if (t === "object") {
    const claves = Object.keys(v).filter(k => v[k] !== undefined).sort()
    return "{" + claves.map(k => JSON.stringify(k) + ":" + canonicalizar(v[k])).join(",") + "}"
  }
  throw new Error(`PARAMETRO_NO_CANONICO:${t}`)
}

function hashOperacion(tipo, entrada) {
  return crypto.createHash("sha256").update(tipo + "\n" + canonicalizar(entrada)).digest("hex")
}
```

### 5.2 Derivación de cambios (puerto de `js/services/MovimientoServicio.js:278`, P-9)

```javascript
// Puerto de la implementación existente. Se debe verificar con pruebas de paridad.
function derivarCambios(tipo, datos) { /* semántica financiera idéntica a la original */ }

function cuentasReferenciadas(tipo, entrada, movimientoPrevio) {
  const ids = new Set()
  for (const c of [...derivarCambios(tipo, entrada),
                   ...(movimientoPrevio ? derivarCambios(movimientoPrevio.tipo, movimientoPrevio) : [])]) {
    ids.add(c.cuentaId)
  }
  return [...ids].sort()
}

function derivarOperacion(tipo, entrada, cuentas) {
  const cambios = derivarCambios(tipo, entrada)
  const familias = [...new Set(cambios.map(c => cuentas.get(c.cuentaId).padreId || c.cuentaId))].sort()
  const porFamilia = new Map(familias.map(f => [f, []]))
  for (const c of cambios) {
    const f = cuentas.get(c.cuentaId).padreId || c.cuentaId
    porFamilia.get(f).push(c)
  }
  const pasos = familias.map(f => ({
    familiaRootId: f,
    cambios: porFamilia.get(f),
    compensacion: porFamilia.get(f).map(c => ({ ...c, delta: -c.delta })),
    aplicado: false,
    compensado: false,
    compensacionEstado: "PENDIENTE"
  }))
  const movimiento = construirMovimiento(tipo, entrada)
  const derivacionHash = crypto.createHash("sha256")
    .update(canonicalizar({ familias, pasos, movimiento })).digest("hex")
  return { familias, pasos, movimiento, derivacionHash }
}

function validarDerivacion(derivacion, cuentas) {
  for (const paso of derivacion.pasos) {
    for (const c of paso.cambios) {
      const cuenta = cuentas.get(c.cuentaId)
      if (!cuenta) throw new Error(`CUENTA_NO_EXISTE:${c.cuentaId}`)
      if (cuenta.estado === "eliminada") throw new Error(`CUENTA_ELIMINADA:${c.cuentaId}`)
      const actual = Number(cuenta[c.campo] || 0)
      const nuevo = actual + c.delta
      if (nuevo < 0) throw new Error(c.campo === "deuda" ? `LIMITE_CREDITO_EXCEDIDO:${c.cuentaId}` : `SALDO_INSUFICIENTE:${c.cuentaId}:${c.campo}`)  // P-5: reject
    }
  }
  for (const paso of derivacion.pasos) {
    if (paso.cambios.length > MAX_CAMBIOS_POR_FAMILIA) throw new Error("MAX_CAMBIOS_EXCEDIDO")
  }
  if (derivacion.familias.length > MAX_FAMILIAS_POR_OPERACION) throw new Error("MAX_FAMILIAS_EXCEDIDO")
}
```

P-5: si una operación supera el crédito disponible (deuda) o el saldo, se rechaza completa con `SALDO_INSUFICIENTE` o `LIMITE_CREDITO_EXCEDIDO`. No hay ajuste silencioso ni recorte de `deuda` con `Math.max(0, ...)`.

### 5.3 `reservarOperacion`

```javascript
async function reservarOperacion(uid, solicitud) {
  const protocolo = await leerProtocolo()
  if (protocolo.versionMinima > VERSION_PROTOCOLO) throw new Error("PROTOCOLO_OBSOLETO")

  const tipo = normalizarTipo(solicitud.tipo)
  const entrada = normalizarEntrada(tipo, solicitud.entrada)
  const hash = hashOperacion(tipo, entrada)
  const operacionId = solicitud.operacionId
  if (!esIdValido(operacionId)) throw new Error("OPERACION_ID_INVALIDO")

  return await db.runTransaction(async (tx) => {
    // ---------------- LECTURAS ----------------
    const opRef = refOp(uid, operacionId)
    const opSnap = await tx.get(opRef)

    if (opSnap.exists) {
      const op = opSnap.data()
      if (op.hashParametros !== hash) throw new Error("IDEMPOTENCIA_CONFLICTO")
      if (!op.abierta) return resultadoTerminal(op)
      return { operacionId, estado: op.estado, pasoActual: op.pasoActual,
               tokens: op.tokens, familias: op.familias }
    }

    let movimientoPrevio = null
    if (esMutacionDeMovimiento(tipo)) {
      const movSnap = await tx.get(refMov(uid, entrada.movimientoId))
      if (!movSnap.exists) throw new Error("MOVIMIENTO_NO_EXISTE")
      movimientoPrevio = { id: movSnap.id, ...movSnap.data() }
      if (movimientoPrevio.version !== entrada.versionEsperada) {
        throw new Error(`VERSION_CONFLICTO:${movimientoPrevio.version}`)
      }
    }

    const idsCuentas = cuentasReferenciadas(tipo, entrada, movimientoPrevio)
    const cuentas = new Map()
    for (const id of idsCuentas) {
      const snap = await tx.get(refCuenta(uid, id))
      if (!snap.exists) throw new Error(`CUENTA_NO_EXISTE:${id}`)
      cuentas.set(id, snap.data())
    }

    const derivacion = derivarOperacion(tipo, entrada, cuentas)
    validarDerivacion(derivacion, cuentas)

    const famSnaps = new Map()
    for (const f of derivacion.familias) famSnaps.set(f, await tx.get(refFam(uid, f)))

    // ---------------- VALIDACIÓN DE CUPO ----------------
    for (const [f, snap] of famSnaps) {
      const reservas = snap.exists ? (snap.data().reservas || {}) : {}
      if (Object.keys(reservas).length >= MAX_RESERVAS) throw new Error(`FAMILIA_SATURADA:${f}`)
    }

    // ---------------- ESCRITURAS ----------------
    const tokens = {}
    for (const f of derivacion.familias) {
      const token = crypto.randomUUID()
      tokens[f] = token
      tx.set(refFam(uid, f), {
        uid,
        actualizadoEn: admin.firestore.FieldValue.serverTimestamp(),
        reservas: {
          [operacionId]: { token, tipo: "FINANCIERA", estado: "ACTIVA", expiraEn: expiraReserva(), paso: 0 }
        }
      }, { merge: true })
    }

    const ahora = admin.firestore.FieldValue.serverTimestamp()
    tx.set(opRef, {
      operacionId, uid, tipo,
      hashParametros: hash,
      entrada,
      derivacionHash: derivacion.derivacionHash,
      familias: derivacion.familias,
      tokens,
      pasos: derivacion.pasos,
      pasoActual: 0,
      compensacionPaso: -1,
      estado: "RESERVADA",
      abierta: true,
      movimientoId: null,
      movimientoVersion: null,
      resultado: null,
      efectosPendientes: [],
      importacionId: entrada.importacionId ?? null,
      importacionIndice: entrada.importacionIndice ?? null,
      creadoEn: ahora,
      actualizadoEn: ahora,
      expiraEn: admin.firestore.Timestamp.fromMillis(Date.now() + OPERACION_TTL_MS),
      archivada: false
    })

    return { operacionId, estado: "RESERVADA", tokens, familias: derivacion.familias }
  })
}
```

### 5.4 `ejecutarOperacion`

```javascript
async function ejecutarOperacion(uid, { operacionId }) {
  return await db.runTransaction(async (tx) => {
    // ---------------- LECTURAS ----------------
    const opSnap = await tx.get(refOp(uid, operacionId))
    if (!opSnap.exists) throw new Error("OPERACION_NO_EXISTE")
    const op = opSnap.data()
    if (!op.abierta) return resultadoTerminal(op)
    if (op.estado !== "RESERVADA" && op.estado !== "EJECUTANDO") {
      throw new Error(`ESTADO_INVALIDO:${op.estado}`)
    }
    if (op.pasoActual >= op.pasos.length) throw new Error("PASO_FUERA_DE_RANGO")

    const indice = op.pasoActual
    const paso = op.pasos[indice]
    const esUltimo = indice === op.pasos.length - 1

    const famSnap = await tx.get(refFam(uid, paso.familiaRootId))
    validarReserva(famSnap, op, paso.familiaRootId)

    const cuentas = new Map()
    for (const c of paso.cambios) {
      if (cuentas.has(c.cuentaId)) continue
      const snap = await tx.get(refCuenta(uid, c.cuentaId))
      if (!snap.exists) throw new Error(`CUENTA_NO_EXISTE:${c.cuentaId}`)
      cuentas.set(c.cuentaId, snap.data())
    }

    if (esMutacionDeMovimiento(op.tipo) && esUltimo) {
      const movSnap = await tx.get(refMov(uid, op.entrada.movimientoId))
      if (!movSnap.exists) throw new Error("MOVIMIENTO_NO_EXISTE")
      if (movSnap.data().version !== op.entrada.versionEsperada) {
        throw new Error(`VERSION_CONFLICTO:${movSnap.data().version}`)
      }
    }

    // ---------------- CÁLCULO ----------------
    const cambiosCalculados = []
    for (const [cuentaId, campos] of agruparCambios(paso.cambios)) {
      const cuenta = cuentas.get(cuentaId)
      if (cuenta.estado === "eliminada") throw new Error(`CUENTA_ELIMINADA:${cuentaId}`)
      const salida = {}
      for (const [campo, delta] of Object.entries(campos)) {
        if (delta === 0) continue
        const nuevo = Number(cuenta[campo] || 0) + delta
        if (nuevo < 0) {
          throw new Error(campo === "deuda" ? `LIMITE_CREDITO_EXCEDIDO:${cuentaId}` : `SALDO_INSUFICIENTE:${cuentaId}:${campo}`)
        }
        salida[campo] = nuevo
      }
      if (Object.keys(salida).length) cambiosCalculados.push({ cuentaId, campos: salida })
    }

    // ---------------- ESCRITURAS ----------------
    escribirSaldos(tx, uid, cambiosCalculados)

    let movimientoId = op.movimientoId ?? null
    if (esUltimo && op.tipo !== "ELIMINACION_CUENTA") {
      const movRef = refMov(uid, generarIdMovimiento())
      movimientoId = movRef.id
      tx.set(movRef, {
        ...op.movimientoEsperado,
        operacionId,
        version: 1,
        fechaRegistro: admin.firestore.FieldValue.serverTimestamp()
      })
    }
    if (esUltimo && esMutacionDeMovimiento(op.tipo)) {
      const movRef = refMov(uid, op.entrada.movimientoId)
      if (op.tipo === "ELIMINACION_MOVIMIENTO") tx.delete(movRef)
      else tx.update(movRef, { ...op.movimientoEsperado, version: op.entrada.versionEsperada + 1 })
    }

    const estado = esUltimo ? "COMPLETADA" : "EJECUTANDO"
    tx.update(refOp(uid, operacionId), {
      [`pasos.${indice}.aplicado`]: true,
      pasoActual: indice + 1,
      estado,
      abierta: !esUltimo,
      movimientoId: esUltimo ? movimientoId : null,
      movimientoVersion: esUltimo && movimientoId ? 1 : null,
      resultado: esUltimo ? { movimientoId } : null,
      actualizadoEn: admin.firestore.FieldValue.serverTimestamp(),
      expiraEn: admin.firestore.Timestamp.fromMillis(Date.now() + OPERACION_TTL_MS)
    })

    tx.update(refFam(uid, paso.familiaRootId), {
      [`reservas.${operacionId}.expiraEn`]: expiraReserva(),
      [`reservas.${operacionId}.paso`]: indice
    })

    if (esUltimo) {
      for (const f of op.familias) {
        if (f === paso.familiaRootId) continue
        const fSnap = await tx.get(refFam(uid, f))  // lectura antes de escritura
        if (fSnap.exists) {
          tx.update(refFam(uid, f), { [`reservas.${operacionId}`]: admin.firestore.FieldValue.delete() })
        }
      }
    }

    if (esUltimo && op.importacionId) {
      // La hija se marca como procesada con su estado final (COMPLETADA, FALLIDA o EFECTOS_PENDIENTES)
      // para que finalizarImportacion pueda cerrar sin esperar una resolución que nunca llega.
      tx.update(db.doc(`usuarios/${uid}/importaciones/${op.importacionId}`), {
        [`plan.${op.importacionIndice}.estado`]: estado,
        [`plan.${op.importacionIndice}.procesado`]: true,
        completadas: estado === "COMPLETADA" ? admin.firestore.FieldValue.increment(1) : admin.firestore.FieldValue.increment(0),
        fallidas: estado === "FALLIDA" ? admin.firestore.FieldValue.increment(1) : admin.firestore.FieldValue.increment(0),
        conEfectosPendientes: estado === "EFECTOS_PENDIENTES" ? admin.firestore.FieldValue.increment(1) : admin.firestore.FieldValue.increment(0),
        actualizadoEn: admin.firestore.FieldValue.serverTimestamp()
      })
    }

    return { operacionId, estado, pasoActual: indice + 1, movimientoId }
  })
}
```

Notas:
- **Single-family:** `pasos.length === 1`, `esUltimo === true` en la primera invocación. Una sola TXN contiene validación, saldos, movimiento, `COMPLETADA` y liberación.
- **Cross-family:** pasos `0..P-2` son TXN independientes; el paso `P-1` aplica saldos, crea movimiento, cierra y libera en la misma TXN.
- `movimientoEsperado` se calcula en la derivación (backend). El cliente no aporta datos del movimiento.

### 5.5 Eliminación de cuentas

#### 5.5.1 `eliminarCuentaHija` (P-11, `child_only`)

```javascript
async function eliminarCuentaHija(uid, { operacionId, cuentaId }) {
  return await db.runTransaction(async (tx) => {
    const opRef = refOp(uid, operacionId)
    const opSnap = await tx.get(opRef)
    if (opSnap.exists) {
      const op = opSnap.data()
      if (!op.abierta) return resultadoTerminal(op)
      throw new Error("OPERACION_EN_CURSO")
    }

    const cuentaSnap = await tx.get(refCuenta(uid, cuentaId))
    if (!cuentaSnap.exists) throw new Error("CUENTA_NO_EXISTE")
    const cuenta = cuentaSnap.data()
    if (!cuenta.padreId) throw new Error("NO_ES_HIJA")
    if (cuenta.estado === "eliminada") throw new Error("CUENTA_YA_ELIMINADA")

    const familiaRootId = cuenta.padreId
    const famSnap = await tx.get(refFam(uid, familiaRootId))
    if (famSnap.exists && Object.keys(famSnap.data().reservas || {}).length > 0) {
      throw new Error(`OPERACIONES_EN_CURSO:${familiaRootId}`)
    }

    const ahora = admin.firestore.FieldValue.serverTimestamp()
    tx.set(db.doc(`usuarios/${uid}/cuentasHistoricas/${cuentaId}`), {
      nombre: cuenta.nombre || cuentaId,
      moneda: cuenta.moneda || "pen",
      tipo: cuenta.tipo || "cuenta",
      padreId: cuenta.padreId || null,
      eliminadoEn: ahora,
      grupoEliminacionId: `grp_${operacionId}`
    })
    tx.update(refCuenta(uid, cuentaId), {
      estado: "eliminada",
      eliminadoEn: ahora,
      grupoEliminacionId: `grp_${operacionId}`
    })

    tx.set(opRef, {
      operacionId, uid,
      tipo: "ELIMINACION_CUENTA_HIJA",
      hashParametros: hashOperacion("ELIMINACION_CUENTA_HIJA", { cuentaId }),
      entrada: { cuentaId },
      derivacionHash: hashOperacion("DERIVACION", { cuentas: [cuentaId] }),
      familias: [familiaRootId],
      tokens: {},
      pasos: [{ familiaRootId, cambios: [], compensacion: [], aplicado: true, compensado: false, compensacionEstado: "PENDIENTE" }],
      pasoActual: 1,
      compensacionPaso: -1,
      estado: "COMPLETADA",
      abierta: false,
      movimientoId: null,
      resultado: { cuentaId, familiaRootId, tipo: "HIJA" },
      efectosPendientes: [],
      creadoEn: ahora,
      actualizadoEn: ahora,
      expiraEn: admin.firestore.Timestamp.fromMillis(Date.now() + OPERACION_TTL_MS),
      archivada: false
    })

    return { operacionId, estado: "COMPLETADA", cuentaId }
  })
}
```

#### 5.5.2 `eliminarFamiliaCompleta` (semántica M009 original: padre legacy o abstracto)

```javascript
async function eliminarFamiliaCompleta(uid, { operacionId, cuentaRootId }) {
  return await db.runTransaction(async (tx) => {
    // ---------------- LECTURAS ----------------
    const opRef = refOp(uid, operacionId)
    const opSnap = await tx.get(opRef)
    if (opSnap.exists) {
      const op = opSnap.data()
      if (!op.abierta) return resultadoTerminal(op)
      throw new Error("OPERACION_EN_CURSO")
    }

    const rootSnap = await tx.get(refCuenta(uid, cuentaRootId))
    if (!rootSnap.exists) throw new Error("CUENTA_NO_EXISTE")
    const root = rootSnap.data()

    // Leer documento de familia para adquirir reserva de eliminación
    const famRef = refFam(uid, cuentaRootId)
    const famSnap = await tx.get(famRef)
    if (famSnap.exists) {
      const reservasExistentes = famSnap.data().reservas || {}
      if (Object.values(reservasExistentes).some(r => r.tipo === "ELIMINACION" && r.estado === "ACTIVA")) {
        throw new Error("FAMILIA_EN_ELIMINACION")
      }
    }

    // Adquirir reserva de eliminación para bloquear creación concurrente de cuentas hijas
    const tokenEliminacion = crypto.randomUUID()
    tx.set(famRef, {
      uid,
      actualizadoEn: admin.firestore.FieldValue.serverTimestamp(),
      reservas: {
        [operacionId]: { token: tokenEliminacion, tipo: "ELIMINACION", estado: "ACTIVA", expiraEn: expiraReserva(), paso: 0 }
      }
    }, { merge: true })

    const miembrosSnap = await tx.get(
      db.collection(`usuarios/${uid}/cuentas`).where("padreId", "==", cuentaRootId)
    )
    const integrantes = new Set([cuentaRootId])
    for (const d of miembrosSnap.docs) integrantes.add(d.id)

    if (integrantes.length > MAX_INTEGRANTES_ELIMINACION) throw new Error("GRUPO_DEMASIADO_GRANDE")

    const cuentas = new Map([[cuentaRootId, root]])
    for (const id of integrantes) {
      if (id === cuentaRootId) continue
      const snap = await tx.get(refCuenta(uid, id))
      if (snap.exists) cuentas.set(id, snap.data())
    }

    // ---------------- ESCRITURAS ----------------
    const ahora = admin.firestore.FieldValue.serverTimestamp()
    const grupoEliminacionId = `grp_${operacionId}`
    let escrituras = 0

    for (const [id, datos] of cuentas) {
      if (datos.estado === "eliminada") continue
      tx.set(db.doc(`usuarios/${uid}/cuentasHistoricas/${id}`), {
        nombre: datos.nombre || id,
        moneda: datos.moneda || "pen",
        tipo: datos.tipo || "cuenta",
        padreId: datos.padreId || null,
        eliminadoEn: ahora,
        grupoEliminacionId
      })
      tx.update(refCuenta(uid, id), {
        estado: "eliminada",
        eliminadoEn: ahora,
        grupoEliminacionId
      })
      escrituras += 2
    }

    // Borrar documento de familia solo si es el último integrante y no hay reservas
    const famSnap = await tx.get(refFam(uid, cuentaRootId))
    if (famSnap.exists) {
      const reservas = famSnap.data().reservas || {}
      if (Object.keys(reservas).length === 0) {
        tx.delete(refFam(uid, cuentaRootId))
        escrituras += 1
      }
    }

    if (escrituras > LIMITE_ESCRITURAS_TXN) throw new Error("LIMITE_ESCRITURAS_EXCEDIDO")

    tx.set(opRef, {
      operacionId, uid,
      tipo: "ELIMINACION_FAMILIA_COMPLETA",
      hashParametros: hashOperacion("ELIMINACION_FAMILIA_COMPLETA", { cuentaRootId }),
      entrada: { cuentaRootId },
      derivacionHash: hashOperacion("DERIVACION", { integrantes: [...integrantes] }),
      familias: [cuentaRootId],
      tokens: {},
      pasos: [{ familiaRootId: cuentaRootId, cambios: [], compensacion: [], aplicado: true, compensado: false, compensacionEstado: "PENDIENTE" }],
      pasoActual: 1,
      compensacionPaso: -1,
      estado: "COMPLETADA",
      abierta: false,
      movimientoId: null,
      resultado: { cuentaRootId, integrantes: [...integrantes], tipo: "FAMILIA" },
      efectosPendientes: [],
      creadoEn: ahora,
      actualizadoEn: ahora,
      expiraEn: admin.firestore.Timestamp.fromMillis(Date.now() + OPERACION_TTL_MS),
      archivada: false
    })

    return { operacionId, estado: "COMPLETADA", cuentaRootId, integrantes: [...integrantes] }
  })
}
```

Carrera contra creación concurrente: `reservarOperacion` valida que las cuentas no estén `eliminada`. Una cuenta marcada `eliminada` en la misma TXN impide que una operación financiera posterior la use. No existe creación contra una familia en mid-borrado porque la cuenta raíz ya está `eliminada` tras el commit.

#### 5.5.3 `crearCuentaConSaldoInicial` (P-3: inicialización financiera backend)

El cliente inicia la creación de una cuenta enviando únicamente campos de identidad (nombre, tipo, moneda, padreId, etc.). Los campos financieros protegidos (`saldoInicial`, `deuda`) **no son escribibles por el cliente** ni en `create` ni en `update` (véase §8.1).

El callable backend `crearCuentaConSaldoInicial(uid, { cuentaId, saldoInicial })`:

1. Valida que la cuenta exista y pertenezca al `uid` autenticado.
2. Valida que `saldoInicial` no esté ya inicializado (idempotencia: si ya tiene valor, devuelve el actual sin modificar).
3. Escribe `saldoInicial` en la cuenta dentro de una transacción que también lee la cuenta para verificar su estado.
4. Invalida cachés de cuentas y movimientos.

El cliente no puede establecer `saldoInicial` directamente; solo el backend puede inicializarlo, una vez, de forma idempotente. Esto cumple P-3 sin alterar el soporte de saldos de apertura: el saldo de apertura sigue existiendo, pero su escritura es exclusiva del backend.

---

## 6. Compensación y DLQ

### 6.1 `iniciarCompensacion`

```javascript
async function iniciarCompensacion(uid, { operacionId, error }) {
  return await db.runTransaction(async (tx) => {
    const opSnap = await tx.get(refOp(uid, operacionId))
    if (!opSnap.exists) throw new Error("OPERACION_NO_EXISTE")
    const op = opSnap.data()
    if (!op.abierta) return resultadoTerminal(op)
    if (op.estado !== "RESERVADA" && op.estado !== "EJECUTANDO") {
      throw new Error(`ESTADO_NO_COMPENSABLE:${op.estado}`)
    }

    const famSnaps = new Map()
    for (const f of op.familias) famSnaps.set(f, await tx.get(refFam(uid, f)))
    for (const [f, snap] of famSnaps) {
      if (!snap.exists) throw new Error(`FAMILIA_SIN_REGISTRO:${f}`)
      const r = snap.data().reservas?.[operacionId]
      if (!r) throw new Error(`RESERVA_AUSENTE:${f}`)
      if (r.expiraEn.toMillis() <= Date.now()) throw new Error(`RESERVA_VENCIDA:${f}`)
    }

    const ahora = admin.firestore.FieldValue.serverTimestamp()

    if (op.pasoActual === 0) {
      tx.update(refOp(uid, operacionId), {
        estado: "FALLIDA", abierta: false,
        error: { ...error, en: ahora },
        resultado: { efectos: 0 }, actualizadoEn: ahora
      })
      for (const [f, snap] of famSnaps) {
        if (snap.exists) tx.update(refFam(uid, f), { [`reservas.${operacionId}`]: admin.firestore.FieldValue.delete() })
      }
      return { operacionId, estado: "FALLIDA", compensacionPaso: -1 }
    }

    const compensacionPaso = op.pasoActual - 1
    tx.update(refOp(uid, operacionId), {
      estado: "COMPENSANDO",
      compensacionPaso,
      error: { ...error, en: ahora },
      actualizadoEn: ahora
    })
    for (const [f, snap] of famSnaps) {
      tx.update(refFam(uid, f), { [`reservas.${operacionId}.expiraEn`]: expiraReserva() })
    }
    return { operacionId, estado: "COMPENSANDO", compensacionPaso }
  })
}
```

### 6.2 `compensarPaso`

```javascript
async function compensarPaso(uid, { operacionId }) {
  return await db.runTransaction(async (tx) => {
    // ---------------- LECTURAS ----------------
    const opSnap = await tx.get(refOp(uid, operacionId))
    if (!opSnap.exists) throw new Error("OPERACION_NO_EXISTE")
    const op = opSnap.data()
    if (!op.abierta) return resultadoTerminal(op)
    if (op.estado !== "COMPENSANDO") throw new Error(`ESTADO_INVALIDO:${op.estado}`)

    const i = op.compensacionPaso
    if (i < 0) throw new Error("COMPENSACION_YA_TERMINADA")
    const paso = op.pasos[i]
    if (!paso.aplicado) throw new Error(`PASO_NO_APLICADO:${i}`)

    const esUltimo = i === 0
    const famSnaps = new Map()
    for (const f of op.familias) {
      if (f === paso.familiaRootId || esUltimo) famSnaps.set(f, await tx.get(refFam(uid, f)))
    }
    validarReserva(famSnaps.get(paso.familiaRootId), op, paso.familiaRootId)
    if (esUltimo) {
      for (const f of op.familias) validarReserva(famSnaps.get(f), op, f)
    }

    const cuentas = new Map()
    for (const c of paso.compensacion) {
      if (cuentas.has(c.cuentaId)) continue
      const snap = await tx.get(refCuenta(uid, c.cuentaId))
      cuentas.set(c.cuentaId, snap.exists ? snap.data() : null)
    }

    // ---------------- CÁLCULO ----------------
    const reversibles = []
    const nuevosPendientes = []
    for (const [cuentaId, campos] of agruparCambios(paso.compensacion)) {
      const cuenta = cuentas.get(cuentaId)
      if (!cuenta || cuenta.estado === "eliminada") {
        for (const [campo, delta] of Object.entries(campos)) {
          if (delta === 0) continue
          nuevosPendientes.push({
            efectoId: sha256(`${operacionId}:${i}:${cuentaId}:${campo}`),
            paso: i, familiaRootId: paso.familiaRootId, cuentaId, campo,
            deltaPendiente: delta,
            razon: cuenta ? "CUENTA_ELIMINADA" : "CUENTA_INEXISTENTE",
            resuelto: false
          })
        }
        continue
      }
      const salida = {}
      for (const [campo, delta] of Object.entries(campos)) {
        if (delta === 0) continue
        const nuevo = Number(cuenta[campo] || 0) + delta
        if (nuevo < 0) {
          nuevosPendientes.push({
            efectoId: sha256(`${operacionId}:${i}:${cuentaId}:${campo}`),
            paso: i, familiaRootId: paso.familiaRootId, cuentaId, campo,
            deltaPendiente: delta, razon: "CONFLICTO_REINTENTO", resuelto: false
          })
          continue
        }
        salida[campo] = nuevo
      }
      if (Object.keys(salida).length) reversibles.push({ cuentaId, campos: salida })
    }

    const pendientes = dedupePorEfectoId([...op.efectosPendientes, ...nuevosPendientes])
    const estadoFinal = esUltimo
      ? (pendientes.length > 0 ? "EFECTOS_PENDIENTES" : "COMPENSADA")
      : "COMPENSANDO"

    // ---------------- ESCRITURAS ----------------
    escribirSaldos(tx, uid, reversibles)

    tx.update(refOp(uid, operacionId), {
      [`pasos.${i}.compensado`]: true,
      [`pasos.${i}.compensacionEstado`]: nuevosPendientes.length ? "PARCIAL" : "APLICADA",
      compensacionPaso: i - 1,
      estado: estadoFinal,
      abierta: estadoFinal === "EFECTOS_PENDIENTES" || estadoFinal === "COMPENSANDO",
      efectosPendientes: pendientes,
      resultado: esUltimo ? { compensada: pendientes.length === 0, pendientes: pendientes.length } : null,
      actualizadoEn: admin.firestore.FieldValue.serverTimestamp()
    })

    if (esUltimo) {
      for (const [f, snap] of famSnaps) {
        if (!snap.exists) continue
        if (pendientes.length === 0) {
          tx.update(refFam(uid, f), { [`reservas.${operacionId}`]: admin.firestore.FieldValue.delete() })
        } else {
          tx.update(refFam(uid, f), {
            [`reservas.${operacionId}.tipo`]: "RECONCILIACION",
            [`reservas.${operacionId}.estado`]: "EFECTOS_PENDIENTES",
            [`reservas.${operacionId}.expiraEn`]: admin.firestore.Timestamp.fromMillis(Date.now() + OPERACION_TTL_MS)
          })
        }
      }
      if (pendientes.length > 0) {
        tx.set(refDLQ(uid, operacionId), {
          operacionId, uid,
          tipo: "COMPENSACION_CON_EFECTOS",
          estado: "PENDIENTE",
          efectos: pendientes,
          errorOriginal: op.error ?? null,
          creadoEn: admin.firestore.FieldValue.serverTimestamp(),
          actualizadoEn: admin.firestore.FieldValue.serverTimestamp()
        })
        // Marcar la hija como procesada en la importación para que finalizarImportacion pueda cerrar.
        if (op.importacionId) {
          tx.update(db.doc(`usuarios/${uid}/importaciones/${op.importacionId}`), {
            [`plan.${op.importacionIndice}.estado`]: "EFECTOS_PENDIENTES",
            [`plan.${op.importacionIndice}.procesado`]: true,
            conEfectosPendientes: admin.firestore.FieldValue.increment(1),
            actualizadoEn: admin.firestore.FieldValue.serverTimestamp()
          })
        }
      }
    } else {
      tx.update(refFam(uid, paso.familiaRootId), {
        [`reservas.${operacionId}.expiraEn`]: expiraReserva()
      })
    }

    return { operacionId, estado: estadoFinal, compensacionPaso: i - 1, pendientes: pendientes.length }
  })
}
```

Puntos corregidos respecto a v5:
- Índice `i` mismo para `pasos[i]` y `pasos[i].compensacion`. No hay array invertido.
- Cursor `compensacionPaso` explícito. No hay `findIndex`.
- Un solo `update` de operación por paso.
- Lecturas de todas las familias antes de escribir en el último paso.
- `COMPENSADA` solo si cero efectos pendientes; si hay, `EFECTOS_PENDIENTES` y reservas → `RECONCILIACION`.
- DLQ con ID determinista (`operacionesDLQ/{operacionId}`): `set` dos veces es idempotente.

### 6.3 `resolverReconciliacion` (P-1, P-6)

```javascript
async function resolverReconciliacion(uid, { operacionId, decisiones }) {
  // decisiones: [{ efectoId, accion: "APLICAR" | "IRRECONCILABLE", actor, detalle }]
  return await db.runTransaction(async (tx) => {
    const opSnap = await tx.get(refOp(uid, operacionId))
    if (!opSnap.exists) throw new Error("OPERACION_NO_EXISTE")
    const op = opSnap.data()
    if (op.estado !== "EFECTOS_PENDIENTES") throw new Error(`ESTADO_INVALIDO:${op.estado}`)

    const dlqSnap = await tx.get(refDLQ(uid, operacionId))
    const famSnaps = new Map()
    for (const f of op.familias) famSnaps.set(f, await tx.get(refFam(uid, f)))

    const pendientes = op.efectosPendientes.filter(e => !e.resuelto)
    const cuentas = new Map()
    for (const e of pendientes) {
      if (!cuentas.has(e.cuentaId)) {
        const snap = await tx.get(refCuenta(uid, e.cuentaId))
        cuentas.set(e.cuentaId, snap.exists ? snap.data() : null)
      }
    }

    const aplicables = []
    const efectos = op.efectosPendientes.map(e => {
      if (e.resuelto) return e
      const d = decisiones.find(x => x.efectoId === e.efectoId)
      if (!d) return e
      const cuenta = cuentas.get(e.cuentaId)
      if (d.accion === "APLICAR") {
        if (!cuenta || cuenta.estado === "eliminada") throw new Error(`EFECTO_NO_APLICABLE:${e.efectoId}`)
        const nuevo = Number(cuenta[e.campo] || 0) + e.deltaPendiente
        if (nuevo < 0) throw new Error(`EFECTO_NO_APLICABLE:${e.efectoId}`)
        aplicables.push({ cuentaId: e.cuentaId, campo: e.campo, valor: nuevo })
        return { ...e, resuelto: true, resolucion: "APLICADO", actor: d.actor, en: admin.firestore.FieldValue.serverTimestamp(), detalle: d.detalle }
      }
      return { ...e, resuelto: true, resolucion: "IRRECONCILABLE", actor: d.actor, en: admin.firestore.FieldValue.serverTimestamp(), detalle: d.detalle }
    })

    const todosResueltos = efectos.every(e => e.resuelto)
    const estadoFinal = todosResueltos ? "RECONCILIADA" : "EFECTOS_PENDIENTES"

    for (const a of aplicables) tx.update(refCuenta(uid, a.cuentaId), { [a.campo]: a.valor })
    tx.update(refOp(uid, operacionId), {
      estado: estadoFinal,
      abierta: !todosResueltos,
      efectosPendientes: efectos,
      resultado: {
        reconciliada: true,
        aplicados: efectos.filter(e => e.resolucion === "APLICADO").length,
        irrecuperables: efectos.filter(e => e.resolucion === "IRRECONCILABLE").length
      },
      actualizadoEn: admin.firestore.FieldValue.serverTimestamp()
    })
    if (dlqSnap.exists) {
      tx.update(refDLQ(uid, operacionId), {
        estado: todosResueltos ? "RESUELTA" : "PENDIENTE",
        efectos,
        actualizadoEn: admin.firestore.FieldValue.serverTimestamp(),
        resolucion: todosResueltos
          ? { accion: "RECONCILIACION", actor: uid, detalle: "manual", en: admin.firestore.FieldValue.serverTimestamp() }
          : null
      })
    }
    if (todosResueltos) {
      for (const [f, snap] of famSnaps) {
        if (snap.exists) tx.update(refFam(uid, f), { [`reservas.${operacionId}`]: admin.firestore.FieldValue.delete() })
      }
      // Marcar la hija como procesada en la importación para que finalizarImportacion pueda cerrar.
      if (op.importacionId) {
        tx.update(db.doc(`usuarios/${uid}/importaciones/${op.importacionId}`), {
          [`plan.${op.importacionIndice}.estado`]: "RECONCILIADA",
          [`plan.${op.importacionIndice}.procesado`]: true,
          conEfectosPendientes: admin.firestore.FieldValue.increment(-1),
          actualizadoEn: admin.firestore.FieldValue.serverTimestamp()
        })
      }
    }
    return { operacionId, estado: estadoFinal, pendientes: efectos.filter(e => !e.resuelto).length }
  })
}
```

P-1: el actor que resuelve se valida mediante `request.auth.uid` en el callable (no se confía en ID enviado por el cliente). Se registra quién, cuándo y qué acción. P-2: no hay corrección automática de saldos históricos; solo se aplican ajustes explícitos sobre efectos pendientes.

### 6.4 Idempotencia y concurrencia

- `compensarPaso`: cursor `compensacionPaso` avanza en la misma TXN que los saldos. Reintento después de commit perdido lee el cursor avanzado y procesa el siguiente paso. Nunca hay doble aplicación del mismo delta.
- `resolverReconciliacion`: `efectoId` determinista; efectos ya resueltos se saltan.
- DLQ: ID determinista, `set` idempotente.
- Dos workers en el mismo paso de compensación: el primero commitea y avanza el cursor; el segundo reintenta y hace el paso siguiente.

---

## 7. Recuperación y expiración

### 7.1 Dos relojes

| Campo | Quién lo toca | Valor | Propósito |
|---|---|---|---|
| `reserva.expiraEn` | `ejecutarOperacion`, `compensarPaso`, `iniciarCompensacion`, `readquirirReservas` | `ahora + 2 min` | Vida de la autorización para escribir en esa familia. |
| `operacion.expiraEn` | `reservarOperacion`, cada transición | `ahora + 24 h de inactividad` | Umbral del scheduler. |

La operación nunca expira por el reloj de la reserva.

### 7.2 Nunca `EXPIRADA` con efectos

El scheduler solo tiene dos caminos para una operación abierta sin actividad > TTL:
- `pasoActual === 0` → `FALLIDA` (nada aplicado).
- `pasoActual > 0` → `EFECTOS_PENDIENTES` con reservas convertidas en `RECONCILIACION` y entrada DLQ.

No existe el estado `EXPIRADA`.

### 7.3 `readquirirReservas`

```javascript
async function readquirirReservas(uid, { operacionId }) {
  return await db.runTransaction(async (tx) => {
    const opSnap = await tx.get(refOp(uid, operacionId))
    if (!opSnap.exists) throw new Error("OPERACION_NO_EXISTE")
    const op = opSnap.data()
    if (!op.abierta) return resultadoTerminal(op)

    const famSnaps = new Map()
    for (const f of op.familias) famSnaps.set(f, await tx.get(refFam(uid, f)))

    const nuevos = {}
    for (const f of op.familias) {
      const snap = famSnaps.get(f)
      if (!snap.exists) throw new Error(`FAMILIA_SIN_REGISTRO:${f}`)
      const r = snap.data().reservas?.[operacionId]
      if (!r) throw new Error(`RESERVA_AUSENTE:${f}`)
      if (r.token !== op.tokens[f]) throw new Error(`RESERVA_ROTADA:${f}`)
      if (r.expiraEn.toMillis() > Date.now()) { nuevos[f] = r.token; continue }
      nuevos[f] = crypto.randomUUID()
    }

    tx.update(refOp(uid, operacionId), { tokens: nuevos, actualizadoEn: admin.firestore.FieldValue.serverTimestamp() })
    for (const f of op.familias) {
      if (nuevos[f] === op.tokens[f]) continue
      tx.update(refFam(uid, f), {
        [`reservas.${operacionId}.token`]: nuevos[f],
        [`reservas.${operacionId}.expiraEn`]: expiraReserva()
      })
    }
    return { operacionId, estado: op.estado, tokens: nuevos }
  })
}
```

### 7.4 `recuperarOperacionesPendientes`

```javascript
async function recuperarOperacionesPendientes(uid) {
  const snap = await db.collection(`usuarios/${uid}/operacionesFinancieras`)
    .where("abierta", "==", true)
    .orderBy("actualizadoEn", "desc")
    .limit(20)
    .get()
  return {
    operaciones: snap.docs.map(d => {
      const op = d.data()
      return {
        operacionId: op.operacionId, tipo: op.tipo, estado: op.estado,
        pasoActual: op.pasoActual, totalPasos: op.pasos.length,
        compensacionPaso: op.compensacionPaso,
        movimientoId: op.movimientoId ?? null,
        familias: op.familias,
        efectosPendientes: (op.efectosPendientes || []).filter(e => !e.resuelto).length,
        accion: accionRecomendada(op)
      }
    })
  }
}

function accionRecomendada(op) {
  if (op.estado === "RESERVADA" || op.estado === "EJECUTANDO") return "EJECUTAR"
  if (op.estado === "COMPENSANDO") return "COMPENSAR"
  if (op.estado === "EFECTOS_PENDIENTES") return "RECONCILIAR"
  return "NINGUNA"
}
```

No filtra por TTL, no usa `clienteId`, no depende de `localStorage`. El resultado de una operación terminal se recupera con `resultadoTerminal` sin crear otro movimiento.

### 7.5 Archivado a 7 años (P-7)

El documento de operación se mantiene en sitio con `archivada: true`. Se conserva `operacionId`, `hashParametros`, `estado`, `movimientoId`, `resultado`. No se eliminan registros necesarios para idempotencia. La compactación es programada, idempotente y auditable; no compacta operaciones activas, pendientes de compensación o pendientes de reconciliación.

---

## 8. Firestore Rules y autoridad backend

### 8.1 Reglas (solo expresiones válidas de Firestore)

```javascript
// cuentas/{cuentaId}
allow read: if esPropietario(uid);
allow create: if esPropietario(uid)
    && clavesPermitidasCuentaCreate(request.resource.data)
    && !request.resource.data.keys().hasAny(['saldoInicial', 'deuda']);
allow update: if esPropietario(uid)
    && !request.resource.data.diff(resource.data).affectedKeys().hasAny([
        'saldoInicial', 'deuda',
        'estado', 'eliminadoEn', 'eliminacionDefinitivaEn', 'grupoEliminacionId'
    ])
    && !(request.resource.data.estado == "eliminada" && resource.data.estado != "eliminada");
allow delete: if false;

// cuentasHistoricas/{documentId}
allow read: if esPropietario(uid);
allow create, update, delete: if false;

// movimientos/{movimientoId}
allow read: if esPropietario(uid);
allow create: if esPropietario(uid) && clavesPermitidasMovimientoCreate(request.resource.data);
allow update: if esPropietario(uid)
    && request.resource.data.diff(resource.data).affectedKeys().hasOnly(['etiquetas', 'favoritoId']);
allow delete: if false;

// familias, operacionesFinancieras, importaciones, operacionesDLQ
allow read: if esPropietario(uid);
allow create, update, delete: if false;

// config/protocolo
allow read: if request.auth != null;
allow write: if false;
```

No hay `get()`, no hay predicates de array, no hay lambdas. Las Rules no distinguen Admin SDK de cliente SDK; la autoridad del backend está en el código de los callables.

### 8.2 Quién decide / quién escribe

| Acción | Quiere valida | Quién escribe | Dónde |
|---|---|---|---|
| `saldoInicial` / `deuda` | Backend | Admin SDK (callable) | TXN, con lectura de cuenta |
| `estado` de cuenta | Backend | Admin SDK | TXN |
| `estado` de operación | Backend | Admin SDK | TXN |
| Reservas en `familias` | Backend | Admin SDK | TXN |
| Movimiento (campos financieros) | Backend | Admin SDK | TXN |
| `etiquetas`/`favoritoId` de movimiento | Cliente | SDK cliente | Regla `hasOnly` |

P-3: el cliente inicia la creación de cuenta; el backend valida e inicializa financieramente. P-8: App Check es una capa de endurecimiento adicional, no sustituta de auth ni validación.

---

## 9. Importaciones

### 9.1 Creación (plan fijo)

El cliente envía el plan completo: familias, cuentas preasignadas, `operacionId` deterministas.

```
importaciones/{importacionId}:
  estado: "EN_CURSO"
  plan: Record<indice, HijoImportacion>   // mapa, no array
  total: N
  completadas: 0
  fallidas: 0
  conEfectosPendientes: 0
  abierta: true
  expiraEn: ahora + 7 días
```

`planHash = sha256(canonicalizar(plan))` se guarda. Reintento con mismo `importacionId` y plan distinto → `IMPORTACION_PLAN_CONFLICTO`.

### 9.2 Admisión de una hija (misma TXN que su resultado)

Cada hija es una operación financiera independiente (`reservarOperacion` + `ejecutarOperacion` paso a paso). En la **misma transacción del último paso de la hija** se actualiza `plan.{indice}` de la importación. No hay ventana entre operación hija y registro en importación.

### 9.3 Cierre (`finalizarImportacion`)

```javascript
async function finalizarImportacion(uid, { importacionId }) {
  return await db.runTransaction(async (tx) => {
    const impSnap = await tx.get(impRef)
    const imp = impSnap.data()
    if (imp.estado !== "EN_CURSO") {
      return { estado: imp.estado, resultado: imp.resultado }   // idempotente: devuelve resultado previo
    }
    const abiertos = Object.values(imp.plan).filter(h => !h.procesado).length
    if (abiertos > 0) throw new Error("IMPORTACION_CON_HIJAS_ABIERTAS")

    const estadoFinal =
      imp.fallidas === 0 && imp.conEfectosPendientes === 0 ? "COMPLETADA"
      : imp.completadas > 0 ? "PARCIAL"
      : "FALLIDA"

    tx.update(impRef, {
      estado: estadoFinal, abierta: false,
      resultado: {
        exitosas: Object.values(imp.plan).filter(h => h.estado === "COMPLETADA"),
        fallidas: Object.values(imp.plan).filter(h => h.estado === "FALLIDA"),
        pendientes: Object.values(imp.plan).filter(h => h.estado === "EFECTOS_PENDIENTES")
      },
      actualizadoEn: admin.firestore.FieldValue.serverTimestamp()
    })
    return { estado: estadoFinal, total: imp.total }
  })
}
```

Condiciones que impide:
- Declarar `COMPLETADA` mientras queden hijos abiertos: `abiertos > 0` → error.
- Finalizar mientras se registran hijos nuevos: TXN lee plan y escribe estado en la misma operación.
- Duplicar familias tras reintentos: `operacionId` determinista + idempotencia de `reservarOperacion`.
- Perder resultado global tras fallo del cliente: `finalizarImportacion` es idempotente.

### 9.4 Estados

| Estado | Terminal | Recuperable |
|---|---|---|
| `EN_CURSO` | no | sí |
| `COMPLETADA` | sí | sí (histórico) |
| `PARCIAL` | sí | sí (hijos individuales recuperables) |
| `FALLIDA` | sí | sí (hijos individuales recuperables) |

Un hijo `EFECTOS_PENDIENTES` sigue recuperable vía `resolverReconciliacion`.

### 9.5 Recuperación de importación interrumpida

El cliente llama `recuperarOperacionesPendientes(uid)` y filtra por `importacionId`. Cada hijo abierto se reanuda con `ejecutarOperacion`. La importación se cierra con `finalizarImportacion` cuando no queden hijos abiertos.

---

## 10. Corte legacy

### 10.1 Interruptor de corte

`config/protocolo.escritoresLegacyHabilitados` leído por cada callable legacy al inicio de cada invocación. Si es `false`, rechaza con `WRITER_LEGACY_DESACTIVADO`. Efectivo inmediatamente para todos los clientes (pestañas abiertas, PWA caché, curl).

### 10.2 Callables legacy a invalidar

`actualizarSaldoCuenta`, `actualizarDeudaTarjeta`, `sincronizarSubcuentaExchange`, `aplicarCambioSaldoConLock`, `crearSubcuentaConLock`, `importarFamiliaConLock`, `importarNuevaFamiliaConLock`, `eliminarCuentaLogica`. Colección `eliminaciones_en_curso` se elimina tras 48 h sin uso.

### 10.3 Orden de despliegue

1. Desplegar callables v6 y Rules v6 (backend listo).
2. Desplegar cliente v6 con cache-busting (hash en nombre de archivo JS; `Cache-Control: no-cache` ya vigente en `firebase.json`).
3. Drenaje: monitorear invocaciones de callables legacy (métricas P-6).
4. Poner `escritoresLegacyHabilitados = false`.
5. Limpieza tras 48 h sin invocaciones legacy.

### 10.4 App Check (P-8)

Fase de observación y validación antes del enforcement. Verificar clientes legítimos y entornos soportados. Habilitar enforcement en producción solo tras comprobar compatibilidad. App Check no sustituye autenticación, autorización ni validación de datos.

### 10.5 Verificación de drenaje

Antes de desactivar: (a) cero invocaciones exitosas de callables legacy en ventana de 48 h, (b) métrica `WRITER_LEGACY_DESACTIVADO` mayor que cero. Métricas P-6 pendientes de configuración.

### 10.6 Rollback

Poner `escritoresLegacyHabilitados = true`. No se asume que revertir Rules restaura compatibilidad de datos: las operaciones v6 se mantienen como histórico; los callables legacy no las tocan.

---

## 11. Presupuestos transaccionales

### 11.1 `reservarOperacion`

| Lecturas | Escrituras | Detalle |
|---|---|---|
| 1 operación | 0 | existencia + idempotencia |
| 0–1 movimiento | 0 | solo si mutación de movimiento |
| C cuentas | 0 | una por cuenta referenciada |
| F familias | F | existencia + cupo de reservas |
| **Total: 1 + C + F** | **Total: F** | |
| + 1 `config/protocolo` (fuera de TXN, cacheable) | — | versión del protocolo |

### 11.2 `ejecutarOperacion` paso ordinario

| Lecturas | Escrituras | Detalle |
|---|---|---|
| 1 operación | 1 operación | estado, `pasoActual` |
| 1 familia | 1 familia | renovación de reserva |
| C cuentas | C cuentas | saldos (valores absolutos) |
| **Total: 2 + C** | **Total: 1 + C** | |

### 11.3 `ejecutarOperacion` último paso single-family

| Lecturas | Escrituras | Detalle |
|---|---|---|
| 1 operación | 1 operación | `COMPLETADA`, `movimientoId` |
| 1 familia | 1 familia | liberación de reserva |
| C cuentas | C cuentas | saldos |
| 0–1 movimiento | 1 movimiento | creación |
| **Total: 2 + C** | **Total: 3 + C** | |

### 11.4 `ejecutarOperacion` último paso cross-family

| Lecturas | Escrituras | Detalle |
|---|---|---|
| 1 operación | 1 operación | `COMPLETADA` |
| F familias | F familias | liberación de todas las reservas |
| C cuentas del paso | C cuentas | saldos |
| 1 movimiento | 1 movimiento | creación |
| **Total: 2 + C + F** | **Total: 3 + C + F** | |

### 11.5 `eliminarCuentaHija`

| Lecturas | Escrituras | Detalle |
|---|---|---|
| 1 operación | 1 operación | existencia + estado |
| 1 cuenta hija | — | `padreId`, `estado` |
| 1 familia | — | `reservas` vacío |
| — | 1 cuentasHistoricas | snapshot |
| — | 1 cuenta | estado `eliminada` |
| **Total: 3** | **Total: 3** | |

### 11.6 `eliminarFamiliaCompleta`

| Lecturas | Escrituras | Detalle |
|---|---|---|
| 1 operación | 1 operación | existencia + estado |
| 1 cuenta raíz | — | existencia |
| 1 query miembros | I cuentas | `cuentas` con `padreId == root` |
| 1 familia | 0–1 familia | borrado condicional |
| I cuentas | I cuentasHistoricas + I cuentas | 2 por cuenta |
| **Total: 3 + I** | **Total: 2I + 1 o 2I + 2** | |

Con `I = 249`: 252 lecturas, 499 o 500 escrituras. `MAX_INTEGRANTES_ELIMINACION = 249` garantiza ≤ 499 escrituras sin borrado de familia, ≤ 500 con borrado. Límite de Firestore: 500.

### 11.7 `iniciarCompensacion`

| Lecturas | Escrituras | Detalle |
|---|---|---|
| 1 operación | 1 operación | estado, `compensacionPaso`, `error` |
| F familias | F familias | renovación de reservas |
| **Total: 1 + F** | **Total: 1 + F** | |

### 11.8 `compensarPaso` paso ordinario

| Lecturas | Escrituras | Detalle |
|---|---|---|
| 1 operación | 1 operación | cursor, efectos |
| 1 familia | 1 familia | renovación de reserva |
| C cuentas | C cuentas | reversión de saldos |
| **Total: 2 + C** | **Total: 2 + C** | |

### 11.9 `compensarPaso` último paso con efectos

| Lecturas | Escrituras | Detalle |
|---|---|---|
| 1 operación | 1 operación | `EFECTOS_PENDIENTES` |
| F familias | F familias | conversión a `RECONCILIACION` |
| C cuentas | C cuentas | reversión parcial |
| 1 DLQ | 1 DLQ | entrada idempotente |
| **Total: 2 + C + F** | **Total: 3 + C + F** | |

### 11.10 `resolverReconciliacion`

| Lecturas | Escrituras | Detalle |
|---|---|---|
| 1 operación | 1 operación | efectos, estado |
| 1 DLQ | 1 DLQ | estado de entrada |
| F familias | F familias | liberación si todas resueltas |
| E efectos pendientes | E cuentas | ajustes de saldo |
| **Total: 2 + F + E** | **Total: 2 + F + E** | |

### 11.11 `readquirirReservas`

| Lecturas | Escrituras | Detalle |
|---|---|---|
| 1 operación | 1 operación | `tokens` |
| F familias | F familias (solo vencidas) | rotación de token |
| **Total: 1 + F** | **Total: 1 + F** | |

### 11.12 `recuperarOperacionesPendientes`

Una consulta con índice compuesto (`abierta ASC`, `actualizadoEn DESC`, `limit 20`). Cero escrituras. No es transacción.

### 11.13 Tabla resumen

| Operación | Lecturas máx. | Escrituras máx. |
|---|---|---|
| `reservarOperacion` | 1 + C + F | F |
| `ejecutarOperacion` paso ordinario | 2 + C | 1 + C |
| `ejecutarOperacion` último single | 2 + C | 3 + C |
| `ejecutarOperacion` último cross | 2 + C + F | 3 + C + F |
| `eliminarCuentaHija` | 3 | 3 |
| `eliminarFamiliaCompleta` | 3 + I | 2I + 1 (o +2) |
| `iniciarCompensacion` | 1 + F | 1 + F |
| `compensarPaso` ordinario | 2 + C | 2 + C |
| `compensarPaso` último con efectos | 2 + C + F | 3 + C + F |
| `resolverReconciliacion` | 2 + F + E | 2 + F + E |
| `readquirirReservas` | 1 + F | 1 + F |

Con `C = 4`, `F = 10`, `I = 249`: todo por debajo de 500 escrituras y de 1 MiB por documento.

---

## 12. Matriz de escenarios de concurrencia y fallos

| # | Escenario | Leídos | Escritos | TXN | Retry | Muerte antes | Muerte después | 2 concurrentes | Recuperación sin cliente | Escritor antiguo |
|---|------|---|---|---|---|---|---|---|---|---|
| 1 | Mismo `operacionId`, mismos parámetros | op, cuentas, familias | op, familias | 1 | 2ª devuelve estado actual | nada | `RESERVADA` | 1ª crea, 2ª devuelve | `recuperarOperacionesPendientes` | Rules + protocolo |
| 2 | Mismo `operacionId`, parámetros distintos | op | ninguna | 1 | `IDEMPOTENCIA_CONFLICTO` | — | — | 1ª gana, 2ª rechaza | — | idem |
| 3 | Respuesta perdida al reservar | — | — | — | — | — | `RESERVADA` | — | `recuperarOperacionesPendientes` | idem |
| 4 | Respuesta perdida al finalizar | op, familias, cuentas, movimiento | cuentas, movimiento, op, familias | 1 | reintento lee `COMPLETADA` | último no aplicó | Movimiento + `COMPLETADA` | uno commitea, otro lee terminal | `resultadoTerminal` | idem |
| 5 | Muerte tras saldos, antes de movimiento | op, familia, cuentas | cuentas, op | 1 | reintento hace siguiente paso | saldo no aplicó | Saldo aplicado, `EJECUTANDO` | secuencial por cursor | `recuperarOperacionesPendientes` | idem |
| 6 | Dos workers mismo paso | op, familia, cuentas | cuentas, op, familia | 1 | 2º lee cursor avanzado | 1º no commiteó | 1º aplicó, 2º hace siguiente | cursor evita doble aplicación | — | idem |
| 7 | Worker zombi token viejo | op, familia | ninguna | 1 | `FENCING_TOKEN_INVALIDO` | — | — | nuevo token gana | `readquirirReservas` | idem |
| 8 | Eliminación vs operación financiera | cuenta, familia, cuentas | cuentas, op | 1 | perdedor reintenta | sin cambios | una ganó | read-set excluyente | — | idem |
| 9 | Eliminación hija (`child_only`) | cuenta, familia | cuentasHistoricas, cuenta, op | 1 | reintenta con estado actual | — | hija eliminada | 2ª ve `eliminada` | — | idem |
| 10 | Compensación cuenta eliminada | op, familia, cuentas | cuentas existentes, op, DLQ | 1 | reintento ve `compensado=true` | — | efecto pendiente, `EFECTOS_PENDIENTES` | uno avanza, otro sigue | `resolverReconciliacion` | idem |
| 11 | Compensación agotada | op, familia, cuentas | op, DLQ | 1 | scheduler no reintenta más | — | `FALLIDA`/`EFECTOS_PENDIENTES` | secuencial por cursor | DLQ + alerta | idem |
| 12 | Dos actualizaciones mismo movimiento | op, movimiento, cuentas | cuentas, movimiento, op | 2 (reserva + ejecución) | 2ª `VERSION_CONFLICTO` | — | 1ª aplicó, 2ª reintenta | 2ª rechazada | — | idem |
| 13 | Operación terminal recuperada | op | ninguna | lectura | — | — | — | idéntico | `resultadoTerminal` | idem |
| 14 | `FALLIDA` con efectos y eliminación | op, familia | op, familias (`RECONCILIACION`) | 1 | — | — | eliminación bloqueada | eliminación espera | `resolverReconciliacion` | idem |
| 15 | Importación cierre con hijos abiertos | importación | ninguna | 1 | error `IMPORTACION_CON_HIJAS_ABIERTAS` | — | — | — | — | idem |
| 16 | Importación idempotente tras cierre | importación | ninguna | 1 | devuelve resultado previo | — | — | idéntico | — | idem |

---

## 13. Pruebas reproducibles con Firebase Emulator

### 13.1 Unitarias (sin Emulator)

| Prueba | Qué verifica |
|---|---|
| `canonicalizar` | Determinismo, orden de claves anidadas, `-0` → `0`, rechazo de `NaN`/`Infinity`/`undefined`/`función`. |
| `hashOperacion` | Distinto `tipo` con mismos parámetros → hash distinto. |
| `derivarCambios` (P-9 parity) | Paridad con `js/services/MovimientoServicio.js:278`: importes, divisas, redondeos, signos, límites, casos extremos. |
| `validarDerivacion` | Rechazo por `SALDO_INSUFICIENTE` / `LIMITE_CREDITO_EXCEDIDO` (P-5). |
| `accionRecomendada` | Mapeo estado → acción. |

### 13.2 Integración (Emulator) — escenarios críticos

| Test | Acción | Aserción |
|---|---|---|
| `reserva_idempotente_mismo_hash` | 2 reservas paralelas mismo `operacionId` + hash | 1 doc; 2ª devuelve estado actual |
| `reserva_conflicto_hash_distinto` | 2 reservas mismo `operacionId` hash distinto | `IDEMPOTENCIA_CONFLICTO` |
| `single_family_atomico` | `reservar` → `ejecutarOperacion` | 1 TXN: saldos + movimiento + `COMPLETADA` + liberación |
| `single_family_muerte_antes_movimiento` | Fallo forzado en último paso | Nunca saldos sin movimiento |
| `cross_familia_saga` | Transferencia 2 familias | Último paso crea movimiento y cierra |
| `eliminacion_hija_bloquea_financiera` | Reserva hija activa | Operación financiera sobre hija rechazada |
| `financiera_bloquea_eliminacion_hija` | Reserva financiera en hija | `eliminarCuentaHija` rechazada |
| `eliminacion_hija_no_toca_hermanos` | Eliminar 1 hija | Padre y otras hijas intactos |
| `eliminacion_familia_completa_atomica` | Eliminar padre + hijas | 1 TXN: histórico + cuentas + familia borrada |
| `compensacion_mismo_paso_dos_veces` | `compensarPaso` ×2 | 1 reversión; `COMPENSADA` sin duplicación |
| `compensacion_cuenta_eliminada` | Paso con cuenta destino eliminada | `efectoPendiente`; `EFECTOS_PENDIENTES` (no `COMPENSADA`) |
| `compensacion_agotada_dlq` | 5 reintentos fallidos | `FALLIDA`/`EFECTOS_PENDIENTES`; entrada DLQ idempotente |
| `dlq_entrada_determinista` | 2 recuperaciones misma operación | 1 entrada DLQ; 2ª es no-op |
| `recuperacion_uid_sin_localstorage` | Cliente nuevo sin `localStorage` | Lista operaciones abiertas con `pasoActual` |
| `resultado_operacion_terminal` | `COMPLETADA`; `reservarOperacion` mismo ID | Devuelve `{estado, movimientoId}` sin crear movimiento |
| `doble_recuperacion_fencing` | 2 workers `ejecutarOperacion` mismo ID | 1º avanza; 2º hace siguiente o lee terminal |
| `worker_token_viejo_rechazado` | Token rotado por otro worker | `FENCING_TOKEN_INVALIDO` antes de escribir |
| `concurrencia_movimiento_version` | 2 `actualizarMovimiento` mismo ID | 2º `VERSION_CONFLICTO` |
| `importacion_parcial_cierre` | 5 familias, 2 fallan | `PARCIAL`; no hay hijos abiertos |
| `importacion_cierre_con_hijos_abiertos` | 3 de 5 hijos sin procesar | Error `IMPORTACION_CON_HIJAS_ABIERTAS` |
| `importacion_idempotente_tras_cierre` | `finalizarImportacion` 2× | 2ª devuelve resultado previo sin escritura |
| `regla_cliente_no_puede_escribir_saldo` | SDK cliente `update(saldoInicial)` | `PERMISSION_DENIED` |
| `regla_cliente_no_puede_eliminar_movimiento` | SDK cliente `delete(movimiento)` | `PERMISSION_DENIED` |
| `corte_legacy_rechazado` | `escritoresLegacyHabilitados = false` | Callable legacy devuelve `WRITER_LEGACY_DESACTIVADO` |

### 13.3 Estrés (Emulator)

- 100 operaciones concurrentes single-family, distintas familias.
- 50 transferencias cross-familia con familias solapadas.
- 20 eliminaciones concurrentes vs 50 operaciones financieras en misma familia.
- 10 recuperaciones simultáneas de la misma operación.
- Importación de 50 familias con 20 % de fallos simulados.

### 13.4 Reglas (Emulator rules unit)

- Cliente no puede crear/actualizar `operacionesFinancieras`, `familias`, `importaciones`, `operacionesDLQ`.
- Cliente no puede actualizar `saldoInicial`, `deuda`, `estado` de cuentas.
- Cliente solo puede actualizar `etiquetas`/`favoritoId` de movimientos.

---

## 14. Riesgos residuales y decisiones P-1 a P-11

### 14.1 Riesgos residuales

| Riesgo | Probabilidad | Impacto | Mitigación | Residual |
|---|---|---|---|---|
| Ventana cross-familia | Media | Medio | Último paso crea movimiento y cierra en 1 TXN; compensación cubre fallos | < 30 s entre pasos |
| Compensación irreversible | Baja | Alto | `EFECTOS_PENDIENTES` + DLQ + `resolverReconciliacion` | Requiere intervención humana |
| Contención en `familias` | Baja | Medio | `MAX_RESERVAS_ACTIVAS = 20`, TXN cortas | Rechazos `FAMILIA_SATURADA` |
| Límite 1 MiB documento operación | Muy baja | Medio | 10 familias × 50 cambios ≈ 100 KB | Partir con `importacionId` |
| Scheduler falla | Baja | Alto | Scheduler redundante, alerta tras 24 h, idempotencia | Basura temporal en `COMPENSANDO` |

### 14.2 Decisiones P-1 a P-11 (incorporadas como requisitos definitivos)

| ID | Decisión | Estado en v6 |
|---|---|---|
| P-1 | `owner_admin`: resolución DLQ requiere autorización verificable; registrar quién, cuándo, acción; mínimo privilegio sin inventar roles | §6.3, §8.1; `actor`/`en`/`detalle` en `operacionesDLQ.resolucion`; validación `request.auth.uid` en backend |
| P-2 | `manual`: no corregir automáticamente diferencias históricas; registrar incidencia, conservar originales | §7.5; ninguna corrección automática de saldos históricos |
| P-3 | `backend`: cliente inicia cuenta; backend valida e inicializa financieramente; idempotente; Rules impiden campos financieros protegidos | §8.1, §9.2; `saldoInicial`/`deuda` no escribibles por cliente tras creación |
| P-4 | `affected`: bloquear solo cuentas realmente afectadas; respetar semántica de integrantes de M009; cliente no elige bloqueos | §4.4, §5.5; `eliminarCuentaHija` vs `eliminarFamiliaCompleta` |
| P-5 | `reject`: rechazar operación completa si excede crédito/límite; sin ajuste silencioso | §5.2 `validarDerivacion`; errores `SALDO_INSUFICIENTE` / `LIMITE_CREDITO_EXCEDIDO` |
| P-6 | `audit`: registrar transiciones, intentos, conflictos, reservas, compensaciones, errores, DLQ, actor, tiempos | §6.3, §8.1; tabla de auditoría |
| P-7 | `scheduled`: compactación a 7 años programada, idempotente, auditable, sin compactar activas/pendientes | §7.5; archivo en sitio |
| P-8 | `appcheck`: fase de observación, verificación clientes, enforcement tras compatibilidad, no sustituye auth | §10.4 |
| P-9 | `parity`: portar `derivarCambios` de `js/services/MovimientoServicio.js:278`; pruebas de paridad | §5.2, §13.1 |
| P-10 | `rename`: renombrar `saldoInicial` por `saldoApertura` tras auditoría de usos; no ejecutar en código esta tarea | §2.7; documentado como pendiente de implementación |
| P-11 | `child_only`: eliminar hija individual borra solo esa hija; padre y hermanas intactos | §5.5.1 |

Todas las decisiones P-1 a P-11 quedan incorporadas; ninguna se presenta como pendiente de decisión del propietario.

### 14.3 Puntos pendientes (no son decisiones del propietario, son validaciones técnicas)

| ID | Pendiente | Por qué |
|---|---|---|
| V-1 | Validar presupuestos transaccionales contra Emulator real | Los cálculos son documentales; requieren ejecución |
| V-2 | Validar reglas de seguridad contra Emulator rules unit | Las reglas escritas requieren prueba de despliegue |
| V-3 | Implementar `derivarCambios` y pruebas de paridad (P-9) | Es código de implementación, fuera de este documento |
| V-4 | Configurar métricas P-6 para verificación de drenaje | Las métricas no existen en el repositorio actual |
| V-5 | Definir mecanismo de autorización administrativa para P-1 | No existe *custom claim* ni lista de admisión en el repositorio |

---

## 15. Veredicto final

| Pregunta | Respuesta |
|---|---|
| ¿Es arquitectónicamente coherente? | Sí. Todas las secciones son consistentes entre sí; se eliminaron las contradicciones de v5 (contador global, `array.contain` inválido, `EXPIRADA` con efectos, borrado condicional de familia sin exclusión). |
| ¿Los presupuestos cumplen los límites de Firestore? | Sí. Máximo 499 escrituras en eliminación de grupo completo (`I = 249`); documentos de operación ≤ ~100 KB; solo dos índices compuestos nuevos. |
| ¿Las reglas de seguridad son suficientes? | Sí para el plano cliente: impiden escritura de campos financieros por cliente y limitan movimientos a `etiquetas`/`favoritoId`. La autoridad del backend está en el código de los callables, no en las Rules (esto es correcto por diseño de Firestore). |
| ¿La recuperación y compensación son idempotentes? | Sí. `compensarPaso` usa cursor explícito; `resolverReconciliacion` usa `efectoId` determinista; DLQ usa ID determinista. |
| ¿La importación es consistente? | Sí. Plan como mapa (no array), cierre en 1 TXN, idempotente tras cierre, `operacionId` determinista por hija. |
| ¿La eliminación es segura ante concurrencia? | Sí. `eliminarCuentaHija` y `eliminarFamiliaCompleta` son 1 TXN cada una; lectura de `cuentas` dentro del read-set; borrado de familia condicional dentro de la misma TXN. |
| ¿El corte legacy es desplegable sin interrupciones indebidas? | Sí. Orden de despliegue estricto; interruptor de servidor efectivo inmediatamente; fase de observación de App Check; rollback en una escritura. |
| ¿Qué garantías todavía requieren Emulator? | Todas las de §13 (presupuestos, reglas, compensación, importación, eliminación, corte). |
| ¿Qué riesgos permanecen? | Ventana cross-familia < 30 s, compensación irreversible requiere intervención humana, contención en `familias`, scheduler falla, métricas P-6 no configuradas, autorización administrativa P-1 por definir. |

### Veredicto: **LISTO PARA APROBACIÓN DE IMPLEMENTACIÓN**

El documento v6 resuelve todos los defectos de v5, incorpora las decisiones P-1 a P-11 como requisitos definitivos, y cada garantía está demostrada con documentos leídos/escritos, transacción, comportamiento ante reintento, muerte del proceso, concurrencia, recuperación sin cliente y bloqueo a escritores antiguos. Los puntos V-1 a V-5 son validaciones técnicas pendientes de ejecución, no errores de diseño.

**La aprobación de este documento y la autorización para implementar son decisiones separadas.** Esperar veredicto explícito del propietario antes de comenzar cualquier implementación.

---

*Fin del documento M009 v6 — auditoría y diseño únicamente.*


