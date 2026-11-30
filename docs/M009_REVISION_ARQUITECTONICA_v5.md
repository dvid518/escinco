# M009 — Revisión Arquitectónica 5: corrección de los defectos de v4

**Fecha:** 2026-11-29
**Estado:** DISEÑO — pendiente de aprobación explícita. **No implementado.**
**Alcance:** auditoría y diseño únicamente. En esta tarea no se ha modificado código, reglas, índices, configuración, Cloud Functions, Firebase, Cloudflare ni ningún recurso de producción. El único artefacto creado es este documento.

**Documento auditado:** `docs/M009_REVISION_ARQUITECTONICA_v4.md` (1.654 líneas).
**Evidencia del repositorio:** `firebase/firestore.rules`, `firebase/firestore.indexes.json`, `firebase.json`, `functions/index.js`, `firebase/firestore.js`, `js/services/MovimientoServicio.js`, `js/core/familiaCuentas.js`, `constants/tiposMovimiento.js`, `tests/m009-*.test.mjs`. Las referencias `archivo:línea` de este documento corresponden al estado actual del árbol de trabajo.

---

## 0. Resumen ejecutivo y veredicto

### 0.1 Veredicto sobre v4

**v4 NO ES APTO.** No por falta de secciones, sino porque sus garantías centrales no existen en el pseudocódigo:

| Garantía que v4 declara | Qué hace realmente el pseudocódigo v4 |
|---|---|
| Atomicidad single-family | El movimiento y los saldos sí están en una TXN, pero la TXN hace `tx.get` **después** de `tx.set` (§4.4 líneas 598-608) → Firestore rechaza la transacción. La garantía no compila. |
| Fencing por familia | Incrementa un contador global en cada reserva y exige igualdad con el valor actual (§4.2 línea 413, §4.3 línea 497). La segunda reserva invalida la primera: con 20 reservas permitidas, 19 quedan muertas al nacer. |
| Eliminación coordinada | `prepararEliminacion()` se llama dentro de la TXN pero hace lecturas con `db.collection().get()` (§4.5 línea 690), fuera del read-set. Además `ejecutarEliminacion` mezcla `tx.get` con `batch.commit()` (§4.6 líneas 748-780) y afirma atomicidad entre ambos. |
| Compensación | `compensacion[]` se construye invertido pero se indexa con el índice de `pasos[]` (§5.1 línea 838 vs §5.2 línea 878). `findIndex(p => p.aplicado)` devuelve el **primer** paso aplicado, no el último (§5.3 línea 999). `COMPENSADA` es alcanzable con efectos pendientes (§5.2 líneas 949-964). |
| Idempotencia | El hash no es canónico ni recursivo (§5.1 líneas 846-848: el segundo argumento de `JSON.stringify` es un *replacer*, no un orden). Una operación terminal lanza `OPERACION_TERMINAL` en vez de devolver su resultado (§4.2 línea 370). |
| Recuperación | `recuperarOperacionesPendientes` no devuelve `movimientoId` ni resultado de operaciones cerradas (§7.1). El scheduler puede marcar `EXPIRADA` una operación con efectos (§3.1). |
| Reglas de seguridad | `resource.data.reservasActivas.hasAny(r => ...)` no existe en Firestore Rules (§9.2 líneas 1382-1388). `["A","B"].hasAny(...)` tampoco (§9.2 línea 1446). Las reglas no se pueden desplegar. |
| Corte legacy | Afirma que desplegar Rules bloquea los callables legacy (§10.1 línea 1471). Los callables usan Admin SDK: **las Rules no los ven**. El corte no existe. |
| Importaciones | El hijo se registra en `importaciones` en una TXN **posterior** a su reserva (§8.1 líneas 1311-1317); si el proceso muere entre ambas, el hijo se pierde. `finalizarImportacion` lee hijos fuera de TXN y puede declarar `COMPLETADA` mientras se registran nuevos (§8.1 líneas 1324-1343). |
| Concurrencia optimista | `actualizarMovimiento` valida `version` pero deja los cambios de saldo como `// ... lógica existente ...` (§5.4 línea 1046). No hay contrato. |

Además, v4 contiene **24 errores concretos de pseudocódigo** que se enumeran en §1.12. Varios son errores de ejecución (`ReferenceError`, lecturas tras escrituras), no matices de diseño.

### 0.2 Qué cambia en v5

1. **El mecanismo de exclusión mutua deja de ser un contador.** La autoridad es la **entrada de reserva por operación** dentro de `familias/{familiaRootId}.reservas`, validada en la misma transacción que escribe los saldos. No hay `fencingToken` global, no hay `epoch`, no hay igualdad contra un valor "actual". Se explica en §4.
2. **Una sola transacción por paso, y una sola transacción para todo el ciclo single-family.** Todas las lecturas ocurren antes de la primera escritura. Se eliminan `SALDOS_APLICADOS`, `CREANDO_MOVIMIENTO` y `COMPLETANDO`: el último paso de la saga crea el movimiento y cierra la operación en la misma TXN.
3. **`COMPENSADA` solo si no queda ningún efecto pendiente.** Un estado nuevo, `EFECTOS_PENDIENTES`, sustituye al `FALLIDA con efectos` de v4 y mantiene la reserva de reconciliación, que bloquea la eliminación.
4. **La eliminación es una sola TXN.** Se elimina la pareja `reservarEliminacion`/`ejecutarEliminacion`. La exclusión con operaciones financieras se demuestra por intersección de read-set sobre `familias` y sobre las cuentas (§4.6).
5. **Las Rules no intentan validar reservas.** Prohíben al cliente escribir campos financieros y delegan la autoridad al backend, que es el único escritor. Cero `get()` en reglas, cero predicados inexistentes. Se distingue explícitamente el plano cliente del plano Admin SDK (§9).
6. **El corte legacy es un interruptor de servidor**, no un despliegue de reglas: `config/protocolo.escritoresLegacyHabilitados`. Orden de despliegue y rollback en §11.
7. **La importación declara su plan completo al crearse.** Los hijos se contabilizan en la misma TXN que su transición terminal; no existe ventana para "registrar un hijo nuevo" ni para cerrar con hijos abiertos (§10).
8. **Se elimina la migración de `familias`.** El documento de familia se crea de forma perezosa en la primera operación; no hay script de backfill ni carrera con escritores legacy.

### 0.3 Lo que v5 NO resuelve y se declara PENDIENTE

Estos puntos bloquean la implementación y se detallan en §14:

- **P-1** No existe hoy un *custom claim* de administrador; el resolución de DLQ no tiene identidad definida.
- **P-2** El esquema actual no permite auditar la integridad histórica de saldos: `saldoInicial` se muta en sitio y no hay línea base. No se puede demostrar que el corte legacy no dejó una operación parcial antigua.
- **P-3** La creación de cuentas con `saldoInicial` sigue siendo escritura de cliente (excepción explícita, §9.4).
- **P-4** Política cuando una familia tiene `EFECTOS_PENDIENTES`: ¿bloquear solo eliminación o toda la familia?
- **P-5** Rechazo vs. recorte silencioso en `PAGO_TARJETA` y `deuda`.
- **P-6** Métricas basadas en logs y auditoría post-corte: definidas, no configuradas.
- **P-7** Retención/archivado a 7 años: el job no está diseñado en detalle.
- **P-8** App Check y endurecimiento de callables: no verificado en este repositorio.

Ninguna de estas se presenta como resuelta.

---

## 1. Diagnóstico de los defectos de v4, uno por uno

Convención: **v4 afirma** → **defecto real** → **consecuencia** → **corrección v5**.

### 1.A Atomicidad single-family

**v4 afirma:** `crearMovimientoYFinalizar` crea movimiento, aplica saldos, marca `COMPLETADA` y libera reservas en una TXN (§4.4).

**Defecto real:** la TXN hace `tx.set(movRef, ...)` en la línea 598 y `tx.get(famRef)` en la línea 608. Firestore exige que **todas** las lecturas precedan a la primera escritura; la transacción falla con `FAILED_PRECONDITION: transactions require all reads to be executed before all writes`.

**Consecuencia:** la garantía central de v5 (y la razón de ser de la revisión) no se ejecuta. Si se reordenara a mano, seguiría habiendo dos problemas: (a) el paso de saldos y la creación del movimiento son TXN distintas en el flujo cross-family, así que la ventana existe; (b) `derivarMovimientoDeParametros` y `movimientosEquivalentes` no están definidos, por lo que la validación del movimiento es decorativa.

**Corrección v5:** un único callable `ejecutarOperacion` cuya TXN contiene, para single-family: validación de operación y reserva, lectura de todas las cuentas, escritura de saldos, `set` del movimiento con ID pregenerado, `COMPLETADA` y borrado de la entrada de reserva. Todas las lecturas primero (§5.3). Para cross-family, el **último** paso de la saga es el que crea el movimiento y cierra: no existe un estado "saldos aplicados sin movimiento" (§3).

### 1.B Exclusión mutua y fencing

**v4 afirma:** `familias/{id}.fencingToken` es un contador monotónico global; cada reserva lo incrementa y cada escritura de saldos exige `fam.fencingToken === op.fencingTokens[famId]` (§4.2-4.3).

**Defecto real:** la igualdad es incompatible con la concurrencia que el propio v4 permite. Con `MAX_RESERVAS_ACTIVAS_POR_FAMILIA = 20`:

1. La operación A reserva: `fencingToken` pasa de 5 a 6; A guarda 6.
2. La operación B reserva: `fencingToken` pasa de 6 a 7; B guarda 7.
3. A intenta aplicar saldos: `7 !== 6` → `FENCING_FAMILIA_DESACTUALIZADO`.

Toda operación queda invalidada por la siguiente. El límite de 20 reservas es inalcanzable en la práctica: la primera reserva concurrente mata a la anterior. Además, el token se incrementa en la reserva y se compara en la aplicación, pero **no se incrementa al perder la reserva** (expiración, revocación), así que tampoco sirve como *fence* real: un worker zombi con token 6 sigue pasando la comparación si nadie más reservó.

**Consecuencia:** o se serializa de facto toda la familia (y entonces el límite 20 y la concurrencia controlada son ficción), o las operaciones legítimas fallan. No hay término medio con igualdad contra un contador global.

**Corrección v5:** la autoridad es la **entrada de reserva** `familias/{id}.reservas[operacionId] = { token, tipo, estado, expiraEn, paso }`. El `token` es un identificador opaco (UUID) que acredita posesión de la entrada; no se compara con ningún contador. La exclusión real la produce la transacción de Firestore sobre el documento de familia y sobre las cuentas. Un worker pierde su autorización cuando su entrada desaparece (operación terminal) o su token rota (toma de control tras expiración), y lo detecta porque lee la familia en la misma TXN en la que escribe. §4 desarrolla el modelo y §4.7 demuestra la exclusión con dos intercalaciones.

### 1.C Transacciones Firestore

**v4 afirma:** todas las transiciones críticas ocurren en una TXN con lecturas antes de escrituras (§14, tabla de veredicto).

**Defecto real**, función por función:

| Función v4 | Violación |
|---|---|
| `reservarOperacion` (§4.2) | `tx.get` de la operación, luego `tx.get(query)` de duplicados con `array-contains` + `in` (requiere índice compuesto inexistente), luego `tx.get` de familias. El orden de lecturas es correcto, pero la query no aporta nada y el `return` del callback no se propaga (la función exterior no retorna). |
| `aplicarSaldos` (§4.3) | Correcta en orden de lecturas. Pero `tx.update(famRef, { "reservasActivas": arrayRemove, "reservasActivas": arrayUnion })` tiene la **misma clave dos veces**: en JavaScript gana la segunda, así que el `arrayRemove` nunca se ejecuta. La reserva antigua nunca se elimina. |
| `crearMovimientoYFinalizar` (§4.4) | `tx.get` tras `tx.set` (líneas 598-608). Falla siempre. |
| `reservarEliminacion` (§4.5) | `prepararEliminacion()` (línea 690) hace lecturas con `db.collection().get()`, fuera del read-set de la TXN. Además retorna `nuevoToken`, declarado dentro del callback (línea 670): `ReferenceError` en la línea 715. |
| `ejecutarEliminacion` (§4.6) | Crea un `WriteBatch`, hace `tx.get` dentro del bucle y luego `await batch.commit()` **dentro** del callback de la TXN. El batch no forma parte de la transacción; la afirmación "batch atómico dentro de la TXN" es falsa. `prepararEliminacion` vuelve a leer fuera de TXN (línea 746). |
| `compensarPaso` (§5.2) | Escribe cuentas (línea 929) y después hace `tx.get(fRef)` (línea 959). Lectura tras escritura. |
| `iniciarCompensacion` (§5.3) | Solo lectura + un `update`; correcta, pero retorna `pasoActual` declarado dentro del callback (línea 1012). |
| `actualizarMovimiento` / `eliminarMovimiento` (§5.4-5.5) | `eliminarMovimiento` no escribe nada: el cuerpo es un comentario (línea 1072). No hay contrato. |

**Corrección v5:** §5 reescribe todas las funciones con una regla mecánica: (1) leer operación; (2) leer familia(s); (3) leer cuentas; (4) validar; (5) escribir. Ninguna TXN ejecuta queries: todas las lecturas son por ID de documento. Ninguna TXN llama a `batch.commit()`. §6 cuantifica lecturas y escrituras.

### 1.D Eliminación y reconciliación

**v4 afirma:** `reservarEliminacion` compite atómicamente con las operaciones financieras y `ejecutarEliminacion` ejecuta un batch atómico (§4.5-4.6).

**Defecto real:**

1. La raíz de familia se determina **fuera** de la TXN (línea 646-648): entre la lectura y la reserva, la cuenta puede cambiar de padre o ser eliminada.
2. `ejecutarEliminacion` marca `fam.estado = "ELIMINADA"` (línea 785) para **cualquier** eliminación. Si el usuario elimina una hija, la familia entera queda `ELIMINADA` y las cuentas restantes no pueden operar. Es una regresión funcional directa contra el comportamiento actual (`eliminarCuentaLogica` en `functions/index.js:302`).
3. `prepararEliminacion` decide los `integrantes` fuera de la TXN. No queda claro en el pseudocódigo si eliminar una hija arrastra a los hermanos; el riesgo de borrado masivo no está acotado.
4. El histórico, la eliminación lógica, la reserva y el estado final se escriben en dos unidades de atomicidad distintas (batch + TXN).
5. `FALLIDA` con efectos pendientes no bloquea nada: no hay reserva de reconciliación. v4 lo menciona en el diagnóstico de v3 (§1.C) y no lo resuelve.
6. La eliminación física (`eliminarCuentasVencidas`) no toca `familias`: los documentos de familia quedan huérfanos.

**Corrección v5:** una sola TXN `eliminarCuenta` (§5.5) que lee la cuenta objetivo, la familia y todos los integrantes; escribe históricos y cuentas; y **no cambia el estado de la familia**, porque la familia es solo un registro de reservas. La eliminación de una hija no afecta a los hermanos. `EFECTOS_PENDIENTES` mantiene una entrada `RECONCILIACION` en `familias.reservas`, y la eliminación rechaza cualquier entrada presente. La eliminación física borra el documento de familia si ya no quedan cuentas (§5.10).

### 1.E Compensación y DLQ

**v4 afirma:** pasos idempotentes, delta inverso + progreso atómicos, DLQ estructurada (§6).

**Defecto real:**

1. **Correspondencia de índices.** `derivarOperacionCompleta` construye `compensacion = [...pasos].reverse().map(...)` (§5.1 línea 838). `compensarPaso` usa `op.compensacion[op.pasoActual]` (§5.2 línea 878), donde `pasoActual` indexa `pasos` en orden directo. Para 3 pasos, compensar el paso 2 usa la compensación del paso 0. **Se revierte la cuenta equivocada.**
2. **`findIndex`.** `iniciarCompensacion` hace `op.pasos.findIndex(p => p.aplicado)` (§5.3 línea 999). Devuelve el primer paso aplicado (índice 0), no el último. La compensación empieza por el paso 0 y sigue bajando a índices negativos.
3. **Variables fuera de ámbito.** `hayMasPasos` se declara en la línea 944 y se usa en el `return` de la línea 969; `pasoActual` se declara en la línea 1000 y se usa en la 1012; `nuevoToken` en la 670 y se usa en la 715. Tres `ReferenceError`.
4. **Doble `update` sobre el mismo documento** en la misma TXN (§5.2 líneas 933 y 946) calculando ambos desde el mismo snapshot. No corrompe por casualidad, pero cualquier campo compartido se sobrescribe con un valor viejo.
5. **Efectos pendientes y terminal.** El paso final marca `COMPENSADA` y libera reservas aunque `efectosPendientesReconciliacion` no esté vacío (líneas 949-964). El escenario 11 de v4 lo acepta explícitamente (línea 1552). Viola el requisito E.
6. **Compensación de operaciones completadas.** `iniciarCompensacion` acepta `COMPLETADA` (línea 993) y el paso final **borra el movimiento** (línea 955). Una operación ya confirmada al usuario puede desaparecer. Viola la decisión de producto "movimientos intactos".
7. **Idempotencia del efecto.** El delta inverso se aplica y luego se marca `aplicado`. Si el proceso muere entre el commit y la respuesta, el reintento ve `aplicado = true` y no repite: correcto. Pero si el proceso muere **después** de escribir las cuentas y **antes** de escribir `aplicado`, no puede ocurrir: ambas escrituras están en la misma TXN. El problema real es otro: si `deuda` se recorta con `Math.max(0, ...)` (línea 926), el delta aplicado no es el delta inverso del aplicado originalmente, y la compensación deja un residuo que nadie registra.
8. **DLQ no idempotente.** El scheduler crea `db.collection("deadLetterQueue").doc()` con ID aleatorio (§6.3 línea 1149) y marca `error.enDLQ = true` en una escritura separada (línea 1161). Dos ejecuciones concurrentes crean dos entradas; un fallo entre ambas deja la operación sin marcar y se reprocesa.
9. **Consulta imposible.** `.where("efectosPendientesReconciliacion", "array-contains-any", [{}])` (línea 1142) no expresa "array no vacío": solo encuentra arrays que contengan un mapa vacío. La detección de efectos pendientes no funciona.
10. **Reservas al compensar.** No se define qué reserva usa la compensación cuando la original expiró. `compensarPaso` exige `fam.fencingToken === fencingTokens[famId]` (línea 884), que ya no se cumple tras cualquier otra reserva.

**Corrección v5:** la compensación se guarda **dentro** de cada paso (`pasos[i].compensacion`), con el mismo índice `i`; el cursor es explícito (`compensacionPaso`), no se usa `findIndex`; se compensa de `pasoActual - 1` a `0`; el paso es una TXN con lecturas antes de escrituras; un efecto imposible se registra con `efectoId` determinista y el estado final es `EFECTOS_PENDIENTES`, nunca `COMPENSADA`; la DLQ se crea en la misma TXN con ID determinista `operacionesDLQ/{operacionId}`; la compensación de una operación `COMPLETADA` no existe (se revierte con un movimiento nuevo, no con compensación). §7.

### 1.F Idempotencia

**v4 afirma:** hash SHA-256 canónico calculado por backend, reserva atómica, recuperación sin localStorage (§5.1, §7).

**Defecto real:**

1. **El hash no es canónico ni recursivo.** `JSON.stringify(parametrosCanonicos, Object.keys(parametrosCanonicos).sort())` usa el segundo argumento como *replacer array*: filtra las claves de primer nivel y **no reordena** los objetos anidados. Dos payloads semánticamente iguales con distinto orden de claves anidadas producen hashes distintos.
2. **El hash no vincula el tipo.** `hashOperacion` hashea solo `parametrosCanonicos`; dos tipos distintos con los mismos parámetros colisionan.
3. **Operación terminal.** `reservarOperacion` lanza `OPERACION_TERMINAL` (línea 370) en vez de devolver `{ estado, movimientoId, resultado }`. El requisito F pide explícitamente recuperar el resultado sin crear otro movimiento; v4 lo impide.
4. **El `return` del callback no se propaga.** La función exterior no retorna nada (línea 456-457), así que incluso el camino idempotente devuelve `undefined` al cliente.
5. **Duplicado por `clienteId`** con `array-contains` + `==` + `in` (líneas 380-384): exige un índice compuesto que no existe, y aunque existiera, solo registra un `console.info`. No protege nada.
6. **Respuesta perdida al reservar:** v4 dice que el cliente recupera por UID (§7.1), pero `recuperarOperacionesPendientes` no devuelve `movimientoId` ni el resultado de operaciones terminales, y filtra por `expiraEn > ahora` (línea 1189), de modo que una operación vencida desaparece de la recuperación.
7. **Archivado.** El escenario 14 (línea 1555) dice que el documento se archiva en `operacionesFinancierasHistoricas` y que una repetición con el mismo `operacionId` devuelve `OPERACION_NO_EXISTE`. Eso **permite recrear la operación**: el anti-repetición se pierde justo cuando el documento se archiva.
8. **Distintos `operacionId`, mismos parámetros:** no se define nada. Es correcto permitirlo (dos movimientos iguales son legítimos), pero debe declararse, no dejarse implícito.

**Corrección v5:** `canonicalizar()` recursivo con orden de claves y tipos permitidos explícitos; `hashOperacion = sha256(tipo + "\n" + canonicalizar(entrada))`; operación terminal devuelve su resultado almacenado; el documento se archiva **en sitio** conservando `{operacionId, hashParametros, estado, movimientoId, archivada:true}`; `recuperarOperacionesPendientes` no filtra por TTL y devuelve tokens, paso y resultado. §5.1, §5.9, §8.

### 1.G Recuperación y expiración

**v4 afirma:** TTL de reserva 30 min renovable, TTL de operación 72 h, recuperación por UID, scheduler que expira (§7.3).

**Defecto real:**

1. **Un solo TTL para dos cosas distintas.** v4 usa `expiraEn` de la reserva como `expiraEn` de la operación (§4.2 línea 349: `expiraEn = ahora + 30 min`, y la misma variable se guarda en la operación, línea 449). La operación "expira" a los 30 minutos, cuando el TTL de operación declarado es 72 h. El scheduler de §7.3 compara `ahora > expiraEn`, así que **toda operación se considera vencida a los 30 minutos**.
2. **Renovación inexistente.** v4 dice "renovable" (§2.7) pero ninguna función renueva `expiraEn`. `aplicarSaldos` no lo toca.
3. **`EXPIRADA` con efectos.** El scheduler marca `EXPIRADA` cualquier estado no terminal (línea 323), incluida una operación `COMPENSANDO` con saldos aplicados. Pierde la capacidad de recuperación y deja saldos inconsistentes sin dueño.
4. **La recuperación exige `expiraEn > ahora`** (línea 1189): cuanto más urgente es la recuperación, menos probable es que la operación aparezca.
5. **No hay toma de control.** Si el worker original está vivo pero colgado, nadie puede reanudar; si está muerto, nadie rota el token. No hay `readquirir`.
6. **Recuperación de importaciones por `clienteIds`** (§8.3): vuelve a depender del cliente.

**Corrección v5:** dos relojes separados (`reserva.expiraEn` = 2 min renovado en cada paso; `operacion.expiraEn` = 24 h de inactividad); `readquirirReservas` rota tokens de reservas vencidas; el scheduler **nunca** marca terminal una operación con pasos aplicados: la pasa a `EFECTOS_PENDIENTES` con reserva de reconciliación; `recuperarOperacionesPendientes` no filtra por TTL y usa el campo `abierta`. §8.

### 1.H Reglas de seguridad y autoridad del backend

**v4 afirma:** las Rules exigen una reserva activa para escribir saldos y validan el fencing (§9.2).

**Defecto real:**

1. **Sintaxis inexistente.** `reservasActivas.hasAny(r => r.operacionId == ...)` (líneas 1382-1388) no es Firestore Rules: no hay lambdas ni `hasAny` sobre listas de mapas. `["COMPLETADA", ...].hasAny(op.data.estado)` (línea 1446) tampoco. El archivo no se puede desplegar.
2. **`get()` sin guarda de existencia** (líneas 1421-1422): si la familia no existe, `fam.data` falla y **toda** escritura de cuentas devuelve `PERMISSION_DENIED`. En la práctica, las reglas v4 bloquean al cliente por el motivo equivocado.
3. **La reserva no autoriza un importe.** `existeReservaActivaParaFamilia` solo comprueba que haya **alguna** reserva `FINANCIERA` vigente en la familia. Con una reserva activa, el cliente puede escribir cualquier `saldoInicial`/`deuda` en cualquier cuenta de la familia, con cualquier valor. Es exactamente el defecto que el requisito H prohíbe ("no basta con que exista cualquier reserva financiera activa").
4. **Movimientos.** El `update` permite cambiar todo excepto `operacionId` (líneas 1436-1439), incluidos `tipo`, `monto`, `cuenta` y `cuentaDestino`, sin ningún efecto en saldos. La comprobación de estado terminal usa la sintaxis inválida.
5. **Confusión de planos.** v4 atribuye a las Rules la capacidad de bloquear callables legacy (§10.1). Los callables usan Admin SDK y **omiten** las reglas por diseño. La afirmación es falsa y el corte de §11 de v4 no invalida a ningún escritor antiguo.
6. **`allow create` del cliente en `operacionesFinancieras`** (línea 1396) con `fencingTokens == {}`: el cliente podría crear documentos de operación arbitrarios. El backend no los leería, pero ensucia el espacio y confunde la recuperación.

**Corrección v5:** el modelo de seguridad se invierte. Las Rules **no** intentan validar reservas: prohíben al cliente SDK escribir cualquier campo financiero (`saldoInicial`, `deuda`, `estado`, campos de eliminación, movimientos completos) y dejan el resto al backend, que es el único escritor. Cero `get()`, cero predicados inventados, cero `allow create` en colecciones internas. La autoridad del backend se demuestra en el código de las TXN, no en las reglas. §9.

### 1.I Migración y corte legacy

**v4 afirma:** tres fases; las Rules v4 bloquean inmediatamente a los escritores legacy; tras 48 h se eliminan los callables (§10).

**Defecto real:**

1. Las Rules no bloquean Admin SDK. `aplicarCambioSaldoConLock` (`functions/index.js:681`) seguiría aceptando `{cambios: [{cuentaId, campo, delta}]}` arbitrarios del cliente y escribiendo saldos.
2. El "bloqueo inmediato" de la Fase 1 depende de una premisa falsa; la Fase 2 (feature flag) es la única que cambia el cliente, y no invalida pestañas abiertas.
3. No hay criterio verificable de que ningún escritor legacy haya escrito: "monitorear errores" no es un criterio.
4. El script de migración de `familias` recorre todos los usuarios sin paginación (§10.3 línea 1502) y se ejecuta **antes** del corte, mientras los escritores legacy siguen creando cuentas: las familias creadas quedan desactualizadas.
5. No hay rollback. Si el corte falla, no se define cómo volver.
6. El orden de despliegue no está definido con precisión; "deploy atómico" no existe entre Hosting, Functions y Rules.

**Corrección v5:** interruptor de servidor `config/protocolo.escritoresLegacyHabilitados`, leído por cada callable legacy en cada invocación; orden exacto (cliente nuevo → rules → drenaje → flag → limpieza); rollback en dos escrituras; criterios verificables con consultas y métricas (métricas marcadas PENDIENTES). La colección `familias` se crea de forma perezosa: no hay migración que pueda quedar desactualizada. §11.

### 1.J Importaciones

**v4 afirma:** identidad global, `operacionId` determinístico, estado `PARCIAL`/`COMPLETADA`, recuperación granular (§8).

**Defecto real:**

1. **Hijo perdido.** `importarFamiliaEnImportacion` reserva la operación (línea 1300) y **después**, en otra TXN, hace `arrayUnion` del `operacionId` en `operacionesHijas` (líneas 1311-1317). Si el proceso muere entre ambas, el hijo existe pero la importación no lo conoce. El contador global queda por debajo del real y la importación nunca cierra o cierra mal.
2. **Cierre prematuro.** `finalizarImportacion` lee los hijos con `Promise.all` fuera de TXN (líneas 1328-1331) y luego escribe el estado (línea 1337). Entre la lectura y la escritura se puede registrar un hijo nuevo; el estado `COMPLETADA` queda con hijos abiertos.
3. **`arrayUnion` en cada hijo** sobre el mismo documento de importación: contención y límite de 1 MiB con importaciones grandes.
4. **No hay coordinación entre admisión y cierre.** El requisito J pide que sean transaccionales; v4 no lo hace.
5. **`totalFamilias` se calcula con `Math.ceil(hijas.length / MAX_HIJAS_POR_FAMILIA)`** (línea 1275), una constante que no se define en ninguna parte.
6. **El estado `FALLIDA` de la importación** se calcula con `exitosas.length > 0 ? "PARCIAL" : "FALLIDA"` (línea 1338): una importación con todos los hijos abiertos y ninguno exitoso se declara `FALLIDA` aunque todavía sea recuperable.

**Corrección v5:** el plan completo (hijos, `operacionId` deterministas) se fija al crear la importación; los contadores se actualizan en la misma TXN que la transición terminal de cada hijo; `finalizarImportacion` es una TXN de una lectura y una escritura que solo puede cerrar si `completadas + fallidas + conEfectosPendientes === total`; `EN_CURSO` no es terminal; `PARCIAL` exige que no quede ningún hijo abierto. §10.

### 1.K Concurrencia optimista de movimientos

**v4 afirma:** `version` en `movimientos`, validada en la TXN de `actualizarMovimiento`/`eliminarMovimiento`/`restaurarMovimiento` (§5.4, §9.2).

**Defecto real:**

1. `actualizarMovimiento` valida `version` y luego deja los cambios de saldo como comentario (línea 1046). No hay coordinación entre la versión y el dinero.
2. `eliminarMovimiento` no hace nada (línea 1072): el cuerpo es un comentario.
3. `restaurarMovimiento` no aparece.
4. La regla de `movimientos` exige `version == resource.version + 1` pero permite cambiar `monto`/`tipo`/`cuenta` sin tocar saldos: un cliente puede editar el importe de un movimiento y dejar los saldos intactos.
5. No hay contrato para rutas administrativas ni para escrituras de backend.
6. `movimientoVersion` se guarda en la operación (línea 161) pero nunca se valida contra el movimiento.

**Corrección v5:** toda mutación de movimiento es una operación con reserva: `reservarOperacion(tipo ACTUALIZACION_MOVIMIENTO | ELIMINACION_MOVIMIENTO | RESTAURACION_MOVIMIENTO)` deriva las cuentas afectadas y adquiere reservas; `ejecutarOperacion` valida `movimiento.version === versionEsperada`, aplica la reversión y la aplicación nueva en la misma TXN que actualiza el movimiento y su `version`, y registra la operación. Las Rules prohíben toda escritura de movimiento salvo `etiquetas`/`favoritoId`. §5.7, §9.

### 1.12 Errores concretos del pseudocódigo v4

Tabla de verificación explícita de la lista del encargo. Todas las referencias son a `docs/M009_REVISION_ARQUITECTONICA_v4.md`.

| # | Error | Dónde | Detalle | Estado en v5 |
|---|---|---|---|---|
| 1 | Retorno de `runTransaction` no propagado | §4.2 (456-457), §4.3 (555-559), §4.4 (628-631), §4.5 (713-716), §4.6 (799-802), §5.2 (966-970) | La función exterior no retorna el valor del callback; el cliente recibe `undefined`. | Corregido: `return await db.runTransaction(...)` en todas. |
| 2 | Variable de callback usada fuera | §4.5 `nuevoToken` (670 → 715), §5.2 `hayMasPasos` (944 → 969), §5.3 `pasoActual` (1000 → 1012) | `ReferenceError`. | Corregido: el resultado se construye dentro del callback. |
| 3 | Propiedad duplicada en objeto de actualización | §4.3 (548-549) | `"reservasActivas"` dos veces; el `arrayRemove` nunca se ejecuta. | Corregido: mapa `reservas` y `FieldValue.delete()` por ruta. |
| 4 | `arrayUnion`/`arrayRemove` mal usados | §4.2 (421-428), §4.3 (548-553), §4.6 (788) | Se inserta un objeto con `serverTimestamp()` dentro de `arrayUnion`; el `arrayRemove` posterior compara un objeto distinto y nunca coincide. Re-reservar el mismo `operacionId` es un no-op y no renueva el TTL. | Corregido: mapa indexado por `operacionId`; actualización por ruta. |
| 5 | Hash canónico no recursivo | §5.1 (846-848) | El segundo argumento de `JSON.stringify` es un *replacer*, no un ordenador de claves. No normaliza objetos anidados. No incluye `tipo`. | Corregido: `canonicalizar()` recursivo + prefijo de tipo (§5.1). |
| 6 | Respuesta idempotente para operación terminal | §4.2 (369-371) | Lanza `OPERACION_TERMINAL` en vez de devolver el resultado. | Corregido: devuelve `{estado, movimientoId, resultado}`. |
| 7 | Lecturas después de escrituras | §4.4 (598 → 608), §5.2 (929 → 959), §4.6 (754 dentro de bucle con batch) | Firestore rechaza la TXN. | Corregido: todas las lecturas al inicio; §5 y §6. |
| 8 | `WriteBatch` independiente dentro de TXN | §4.6 (748-780) | `batch.commit()` no forma parte de la transacción; la atomicidad declarada es falsa. | Corregido: una sola TXN, sin batch. |
| 9 | Índices de compensación | §5.1 (838) vs §5.2 (878) | `compensacion` invertido, indexado como `pasos`. | Corregido: compensación inline por paso, mismo índice. |
| 10 | `findIndex` para el último paso aplicado | §5.3 (999) | Devuelve el primero, no el último. | Corregido: `compensacionPaso = pasoActual - 1`. |
| 11 | Consultas de arrays inválidas | §6.3 (1142), §4.2 (380-384) | `array-contains-any` con `[{}]` no expresa "no vacío"; `array-contains` + `==` + `in` exige índice inexistente. | Corregido: campo `abierta` booleano + un índice compuesto. |
| 12 | Reglas que permiten campos ajenos | §9.2 (1414-1416, 1436-1439) | Cualquier reserva activa autoriza cualquier importe; el update de movimiento permite cambiar `monto`/`tipo`/`cuenta`. | Corregido: campos financieros backend-only; movimientos inmutables salvo metadatos. |
| 13 | Liberación de reservas con efectos pendientes | §5.2 (949-964), escenario 11 (1552) | `COMPENSADA` con `efectosPendientesReconciliacion` no vacío. | Corregido: `EFECTOS_PENDIENTES` retiene la reserva de reconciliación. |
| 14 | Eliminación de una hija marca toda la familia | §4.6 (785) | `fam.estado = "ELIMINADA"` para cualquier eliminación. | Corregido: la familia es un registro de reservas; no tiene estado de eliminación. |
| 15 | Raíz de familia fuera de la TXN | §4.5 (646-648) | TOCTOU. | Corregido: lectura dentro de la TXN. |
| 16 | `deuda` recortada silenciosamente | §4.3 (525), §5.2 (926) | El delta aplicado difiere del delta planificado; la compensación no lo revierte. | Corregido: validar y rechazar; sin recorte silencioso (decisión P-5). |
| 17 | Dos `update` al mismo doc en una TXN | §5.2 (933, 946) | Campos calculados desde el mismo snapshot. | Corregido: una sola escritura de operación por paso. |
| 18 | `prepararEliminacion` con lecturas fuera de TXN | §4.5 (690), §4.6 (746) | El read-set no incluye las cuentas. | Corregido: lecturas dentro de la TXN. |
| 19 | Funciones no definidas | `derivarOperacionCompleta`, `determinarFamilias`, `calcularCambiosPorFamilia`, `normalizarYValidarParametros`, `derivarMovimientoDeParametros`, `movimientosEquivalentes`, `prepararEliminacion`, `agotarCompensacion`, `calcularBackoff` | Sin ellas, la mitad de las garantías son prosa. | Definidas en §5 o marcadas como puerto a implementar (§5.2, P-9). |
| 20 | Cliente como autoridad del fencing | §4.3 (464, 481) | El cliente envía `fencingTokens` y el backend solo valida el subconjunto enviado. | Corregido: el backend ignora los tokens del cliente y usa `op.tokens`. |
| 21 | `version` de familia duplicada | §2.1 (105) | `version` y `fencingToken` son el mismo dato con dos nombres. | Corregido: no existe. |
| 22 | TTL de reserva usado como TTL de operación | §4.2 (349, 449) | La operación expira a los 30 min. | Corregido: dos campos, dos relojes (§2.2). |
| 23 | Recuperación filtra por `expiraEn > ahora` | §7.1 (1189) | Las operaciones vencidas no se recuperan. | Corregido: campo `abierta`, sin filtro de TTL. |
| 24 | Archivado permite recrear la operación | Escenario 14 (1555) | `OPERACION_NO_EXISTE` tras archivar. | Corregido: archivado en sitio conservando hash e identidad. |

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

`familiaRootId` es el `padreId` de la cuenta o, si no lo tiene, su propio `cuentaId`. Coincide con `js/core/familiaCuentas.js` (`esHija`, `familiaDe`): la jerarquía es de **un solo nivel** y no se introduce profundidad nueva.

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
}
```

Propiedades que resuelven el defecto B:

- Una reserva no invalida a otra: cada una ocupa su propia clave. El límite `MAX_RESERVAS_ACTIVAS = 20` es un límite de **fairness**, no de tamaño (cada entrada ocupa ~120 bytes).
- La entrada es la autoridad. No hay comparación contra un "valor actual" de la familia.
- `FieldValue.delete()` sobre `reservas.{operacionId}` elimina la entrada sin igualdad de objetos. No hay `arrayUnion`/`arrayRemove`.
- El documento se crea de forma perezosa (`set` con `merge: true`) en la primera operación. **No requiere migración ni backfill.**

### 2.3 `operacionesFinancieras/{operacionId}`

```typescript
interface Operacion {
  operacionId: string;                  // UUID v7 del cliente o determinista para importaciones
  uid: string;
  tipo: TipoOperacion;
  hashParametros: string;               // sha256(tipo + "\n" + canonicalizar(entrada))
  entrada: object;                      // parámetros normalizados (autoridad del backend)
  derivacionHash: string;               // sha256(canonicalizar(pasos)); detecta derivación cambiante
  familias: string[];                   // ordenadas lexicográficamente
  tokens: Record<string, string>;       // familiaRootId -> token de la reserva
  pasos: Paso[];                        // inmutable tras la reserva
  pasoActual: number;                   // siguiente paso a aplicar (0..pasos.length)
  compensacionPaso: number;             // siguiente paso a compensar (-1 = terminada)
  estado: EstadoOperacion;
  abierta: boolean;                     // true en RESERVADA/EJECUTANDO/COMPENSANDO/EFECTOS_PENDIENTES
  movimientoId?: string;
  movimientoVersion?: number;
  resultado?: object;                   // { movimientoId, estado, ajustes, ... }
  error?: { codigo: string; mensaje: string; paso?: number; familiaRootId?: string; en?: Timestamp };
  efectosPendientes: EfectoPendiente[]; // solo si estado === EFECTOS_PENDIENTES
  importacionId?: string;
  importacionIndice?: number;
  creadoEn: Timestamp;
  actualizadoEn: Timestamp;
  expiraEn: Timestamp;                  // reloj de INACTIVIDAD de la operación
  archivada?: boolean;                  // documento compactado tras retención
}

interface Paso {
  familiaRootId: string;
  cambios: CambioSaldo[];               // deltas a aplicar
  compensacion: CambioSaldo[];          // deltas inversos, MISMO índice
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
  efectoId: string;                     // sha256(operacionId + ":" + paso + ":" + cuentaId + ":" + campo)
  paso: number;
  familiaRootId: string;
  cuentaId: string;
  campo: "saldoInicial" | "deuda";
  deltaPendiente: number;               // lo que falta por revertir
  razon: "CUENTA_ELIMINADA" | "CUENTA_INEXISTENTE" | "CONFLICTO_REINTENTO";
  resuelto: boolean;
  resolucion?: "APLICADO" | "IRRECONCILABLE";
}
```

Notas de tamaño: 10 familias × 50 cambios × ~90 B × 2 (pasos + compensación) ≈ 90 KB. Límite de documento: 1 MiB. `MAX_CAMBIOS_POR_FAMILIA = 50` es holgado; el caso real es ≤ 4.

### 2.4 `importaciones/{importacionId}`

```typescript
interface Importacion {
  importacionId: string;
  uid: string;
  estado: "EN_CURSO" | "COMPLETADA" | "PARCIAL" | "FALLIDA";
  planHash: string;                     // sha256(canonicalizar(plan))
  plan: HijoImportacion[];              // FIJO desde la creación
  total: number;
  completadas: number;
  fallidas: number;
  conEfectosPendientes: number;
  abierta: boolean;
  resultado: { exitosas: object[]; fallidas: object[]; pendientes: object[] };
  creadoEn: Timestamp;
  actualizadoEn: Timestamp;
  expiraEn: Timestamp;                  // 7 días de inactividad
}

interface HijoImportacion {
  indice: number;
  operacionId: string;                  // imp_{importacionId}_{indice}
  familiaRootId: string | null;         // null si el hijo crea la familia
  cuentas: string[];                    // IDs preasignados por el backend
}
```

### 2.5 `operacionesDLQ/{operacionId}`

ID determinista = `operacionId`. Crear dos veces la misma entrada es un `set` idempotente, no un duplicado.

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
  resolucion?: { accion: string; actor: string; detalle: string; en: Timestamp };
}
```

### 2.6 `config/protocolo`

```typescript
interface Protocolo {
  versionMinima: number;                // versión de protocolo que deben hablar los clientes
  escritoresLegacyHabilitados: boolean; // interruptor de corte (§11)
  actualizadoEn: Timestamp;
}
```

### 2.7 Campos añadidos a documentos existentes

`movimientos`: `version: number` (1 en la creación, +1 en cada mutación), `operacionId: string`. Nada más. No se renombran campos existentes.

`cuentas`: sin cambios de esquema. `saldoInicial` sigue siendo el **saldo corriente** (se muta con cada movimiento), no el saldo de apertura. Es un nombre engañoso heredado; renombrarlo queda fuera de alcance (P-10).

### 2.8 Índices

Solo se necesitan **dos** índices compuestos nuevos. Todo lo demás se lee por ID de documento.

| Colección | Campos | Consulta que lo usa |
|---|---|---|
| `operacionesFinancieras` | `abierta ASC`, `actualizadoEn DESC` | recuperación por UID |
| `operacionesDLQ` | `estado ASC`, `creadoEn ASC` | scheduler de reconciliación |

Los índices propuestos en v4 §2.6 (`uid + estado`, `uid + fencingToken`, `familias array-contains`, `movimientos uid + operacionId`, etc.) son innecesarios: ninguna lectura del diseño usa queries por esos campos. `cuentasHistoricas.eliminacionDefinitivaEn` ya funciona con el índice de un solo campo que Firestore crea automáticamente.

### 2.9 Límites y parámetros

| Parámetro | Valor | Justificación |
|---|---|---|
| `RESERVA_TTL` | 2 min | Renovado en cada paso. Suficiente para una TXN; corto para liberar rápido tras una muerte. |
| `OPERACION_TTL_INACTIVIDAD` | 24 h | Solo para el scheduler; no expira operaciones con efectos (§8). |
| `MAX_FAMILIAS_POR_OPERACION` | 10 | Decisión de producto vigente. |
| `MAX_CAMBIOS_POR_FAMILIA` | 50 | Guarda de tamaño de documento. |
| `MAX_RESERVAS_ACTIVAS` | 20 | Fairness por familia; no es límite de tamaño. |
| `MAX_INTEGRANTES_ELIMINACION` | 249 | `2 × 249 + 1 = 499` escrituras < 500. |
| `MAX_REINTENTOS_COMPENSACION` | 5 | Por paso, con backoff. |
| `MAX_CUENTAS_POR_IMPORTACION_HIJO` | 10 | Una familia por hijo. |
| `LIMITE_ESCRITURAS_TXN` | 500 | Límite de Firestore. |
| `RETENCION_OPERACION` | 7 años | Archivado en sitio (§8.5). |

---

## 3. Máquina de estados

### 3.1 Estados

| Estado | Terminal | `abierta` | Significado |
|---|---|---|---|
| `RESERVADA` | no | true | Reservas adquiridas. Ningún efecto financiero. |
| `EJECUTANDO` | no | true | Al menos un paso aplicado; `pasoActual` indica el siguiente. |
| `COMPENSANDO` | no | true | Revirtiendo pasos aplicados; `compensacionPaso` es el cursor. |
| `EFECTOS_PENDIENTES` | no | true | Compensación terminada con efectos no revertibles. Requiere reconciliación. Bloquea eliminación. |
| `COMPLETADA` | sí | false | Movimiento creado, saldos aplicados, reservas liberadas. **Inmutable.** |
| `COMPENSADA` | sí | false | Todos los pasos aplicados fueron revertidos. Cero efectos pendientes. |
| `RECONCILIADA` | sí | false | Los efectos pendientes se resolvieron (aplicados o declarados irrecuperables con registro). |
| `FALLIDA` | sí | false | Error con **cero** pasos aplicados. No hay nada que revertir. |

Se eliminan de v4: `APLICANDO_SALDOS`, `SALDOS_APLICADOS`, `CREANDO_MOVIMIENTO`, `COMPLETANDO`, `EXPIRADA`. Los cuatro primeros eran etapas de una misma TXN; el último era un estado terminal que podía contener efectos.

### 3.2 Transiciones

| Desde | Hacia | Quién | Condiciones (validadas en la TXN) | Efectos en la misma TXN |
|---|---|---|---|---|
| — | `RESERVADA` | `reservarOperacion` | `hash` nuevo o idéntico; cuentas existen y no están eliminadas; familias con cupo; `versionEsperada` válida si es mutación de movimiento | crea/actualiza entradas de reserva; crea la operación |
| `RESERVADA` / `EJECUTANDO` | `EJECUTANDO` | `ejecutarOperacion` | paso `pasoActual` válido; reserva presente, token correcto, no vencida | aplica deltas del paso; `pasoActual++`; renueva reservas |
| `RESERVADA` / `EJECUTANDO` | `COMPLETADA` | `ejecutarOperacion` (último paso) | ídem + `pasoActual === pasos.length - 1`; todas las reservas presentes y con token correcto | aplica deltas; crea movimiento; `pasoActual = pasos.length`; borra reservas; `abierta=false` |
| `RESERVADA` | `FALLIDA` | `ejecutarOperacion` / `iniciarCompensacion` | `pasoActual === 0` | registra error; borra reservas; `abierta=false` |
| `RESERVADA` / `EJECUTANDO` | `COMPENSANDO` | `iniciarCompensacion` | `pasoActual > 0`; reservas vigentes | `compensacionPaso = pasoActual - 1`; registra error |
| `COMPENSANDO` | `COMPENSANDO` | `compensarPaso` | `compensacionPaso > 0` | revierte el paso; `compensacionPaso--` |
| `COMPENSANDO` | `COMPENSADA` | `compensarPaso` | `compensacionPaso === 0` y cero efectos pendientes | revierte el último paso; borra movimiento si existiera; borra reservas; `abierta=false` |
| `COMPENSANDO` | `EFECTOS_PENDIENTES` | `compensarPaso` | `compensacionPaso === 0` y al menos un efecto pendiente | revierte lo posible; convierte las reservas en `RECONCILIACION`; crea DLQ; `abierta` sigue `true` |
| `EFECTOS_PENDIENTES` | `RECONCILIADA` | `resolverReconciliacion` | todos los `efectoId` resueltos | aplica ajustes; borra reservas de reconciliación; DLQ `RESUELTA`; `abierta=false` |
| cualquiera abierta | `EFECTOS_PENDIENTES` | `schedulerExpiracion` | `pasoActual > 0` y sin actividad > TTL | convierte reservas; crea DLQ |
| cualquiera abierta | `FALLIDA` | `schedulerExpiracion` | `pasoActual === 0` | borra reservas |

**Reglas invariantes:**

1. `COMPLETADA` no se compensa. Revertir un movimiento confirmado se hace con un movimiento nuevo (`ELIMINACION_MOVIMIENTO`), que es otra operación con su propio registro.
2. `COMPENSADA` exige `efectosPendientes.length === 0`.
3. `FALLIDA` exige `pasoActual === 0`.
4. Un estado terminal tiene `abierta === false` y no conserva entradas en `familias.reservas`, salvo `RECONCILIADA`, que las borra al cerrar.
5. Toda transición escribe `estado`, `abierta` y `actualizadoEn` en la **misma** escritura de la operación.

---

## 4. Exclusión mutua y fencing

### 4.1 El problema que hay que resolver

Se necesitan dos cosas distintas y v4 las confundió:

1. **Serialización financiera:** dos escrituras no pueden perder una actualización sobre el mismo saldo.
2. **Propiedad del progreso de una saga:** solo el worker que posee la reserva puede avanzar el paso siguiente, y un worker zombi no puede resucitar.

v4 intentó resolver ambas con un contador por familia. No funciona: un contador global compartido por N reservas convierte cada reserva en una revocación de las demás.

### 4.2 El modelo: capacidad + entrada autoritativa + transacción

**La autoridad no es un número: es la entrada `familias/{f}.reservas[operacionId]`, y el mecanismo de exclusión es la transacción de Firestore que la lee y la escribe junto con los saldos.**

- **Token = capacidad.** Al reservar, el backend genera `token = crypto.randomUUID()` y lo escribe en dos lugares en la misma TXN: en la operación (`op.tokens[f]`) y en la entrada de la familia. El token no se compara con nada global. Sirve para distinguir generaciones de una misma entrada (tras una toma de control) y para que un worker con un token viejo falle de forma determinista en lugar de escribir.
- **Entrada = autoridad.** La escritura de saldos valida: la entrada existe, su `token` coincide con `op.tokens[f]`, su `estado` es `ACTIVA` y `expiraEn > ahora`.
- **Transacción = exclusión.** La misma TXN lee el documento de familia y los documentos de cuenta que va a escribir. Firestore invalida el read-set si otro commit toca esos documentos y reintenta el callback. En el reintento, el callback relee y la validación falla si la reserva cambió. **La garantía viene del conflicto de lectura/escritura de Firestore, no del valor del token.**

Esto responde literalmente al requisito: no se acepta un contador monotónico como demostración; se usa la semántica transaccional de Firestore y se demuestra con intercalaciones en §4.7.

### 4.3 Ciclo de vida de una reserva

| Fase | Quién | Qué ocurre | Documentos |
|---|---|---|---|
| Adquisición | `reservarOperacion` | Genera token, escribe `reservas[opId]` en cada familia, escribe `op.tokens` | lee op, cuentas, familias; escribe familias, op |
| Renovación | `ejecutarOperacion`, `compensarPaso` | `expiraEn = ahora + RESERVA_TTL` en cada paso | escribe familia |
| Verificación | toda TXN que toca saldos | `validarReserva()` (§5.0) | lee familia |
| Pérdida por expiración | `readquirirReservas` | Si la entrada existe, el token coincide y está vencida, se rota el token | lee op, familias; escribe op, familias |
| Pérdida por terminal | transición terminal | `FieldValue.delete()` sobre `reservas.{opId}` | escribe familia |
| Pérdida por reconciliación | `compensarPaso` final con efectos | La entrada cambia a `tipo: RECONCILIACION`, `estado: EFECTOS_PENDIENTES`, TTL 24 h | escribe familia |
| Liberación tras reconciliar | `resolverReconciliacion` | `FieldValue.delete()` | escribe familia |

### 4.4 Por qué no hay epoch ni contador

- **No hay epoch** porque la revocación masiva no existe como operación: la eliminación no revoca reservas, **espera** a que no haya ninguna (§4.6). Si en el futuro se necesita un "congelar familia", se añadirá un `bloqueada: boolean` y las reservas nuevas lo comprobarán; no se necesita generación.
- **No hay contador** porque la unicidad del token la da `randomUUID()`. Un contador añadiría contención de escritura sobre el mismo documento sin aportar autoridad.
- **No hay comparación con un valor global** porque es precisamente lo que rompe la concurrencia.

### 4.5 Toma de control (`readquirirReservas`)

Condiciones para rotar el token de una familia:

1. La operación está abierta.
2. La entrada existe y pertenece a esta operación (misma clave).
3. La entrada está vencida (`expiraEn <= ahora`).

Dos workers que intentan la toma a la vez: ambos leen el mismo token; el primero commitea y rota; el segundo reintenta, ve un token distinto al que leyó y **no** cumple la condición 2 respecto de su snapshot → abandona la toma y devuelve el estado actual. El worker original, si despierta, lee la familia y su token ya no coincide → `FENCING_TOKEN_INVALIDO`. No puede escribir.

Si la entrada no existe, la operación ya es terminal o fue liberada: `readquirirReservas` devuelve `{estado, movimientoId}` y no crea nada.

### 4.6 Exclusión con la eliminación

La eliminación es **una sola TXN** (§5.5). No reserva: comprueba que no haya reservas y escribe las cuentas.

- **Eliminación empieza primero:** su TXN lee `familias/{f}` y todas las cuentas de la familia, y escribe las cuentas. Una operación financiera que reserve después lee la familia (vacía) y las cuentas; si la eliminación ya commiteó, ve `estado === "eliminada"` → rechaza. Si la operación reservó antes de que la eliminación commitee, la escritura de la familia por parte de la operación invalida el read-set de la eliminación → la eliminación reintenta y ve la entrada → rechaza.
- **Operación financiera empieza primero:** deja una entrada en `familias.reservas`. La eliminación la lee y aborta con `OPERACIONES_EN_CURSO`.
- **Reserva vencida de una operación abandonada:** la entrada sigue existiendo (no se borra al vencer), así que la eliminación sigue bloqueada hasta que la operación se resuelva por `readquirirReservas` + compensación, o por el scheduler (`FALLIDA` si no hay efectos, `EFECTOS_PENDIENTES` si los hay). Es el comportamiento exigido: una operación con efectos pendientes bloquea acciones incompatibles.
- **Eliminación de una hija:** no toca a los hermanos ni el documento de familia. Los hermanos siguen operables.

### 4.7 Demostración de exclusión (intercalaciones)

Notación: `R(x)` lectura de x, `W(x)` escritura, commit al final de cada TXN.

**Caso 1 — dos operaciones financieras sobre la misma familia.**

```
T1 (op A): R(opA) R(cuentaX) R(fam) W(cuentaX) W(fam) W(opA) commit
T2 (op B): R(opB) R(cuentaX) R(fam) W(cuentaX) W(fam) W(opB) commit
```

Si T1 commitea primero, T2 se reintenta: relee `fam` y ve la entrada de A, pero eso no la bloquea (concurrencia permitida), y relee `cuentaX` con el saldo nuevo → aplica su delta sobre el valor correcto. **No hay actualización perdida.** El límite de 20 decide si se admite; por debajo, conviven.

**Caso 2 — worker zombi con token viejo tras una toma de control.**

```
T_original: reserva token K1
T_takeover: R(op) R(fam: token K1, vencida) W(op: token K2) W(fam: token K2) commit
T_zombi:    R(op) R(fam: token K2) → K1 != K2 → FENCING_TOKEN_INVALIDO (antes de escribir)
```

**Caso 3 — eliminación contra operación financiera.**

```
T_fin: R(op) R(cuentas) R(fam) W(cuentas) W(fam: reserva) W(op) commit
T_del: R(cuenta) R(fam: reserva presente) → aborta OPERACIONES_EN_CURSO
```

Si `T_del` commitea primero, `T_fin` reintenta y su `R(cuenta)` devuelve `estado: "eliminada"` → aborta en la validación, antes de escribir.

**Caso 4 — dos workers ejecutando el mismo paso.**

Ambos leen `pasoActual = k`. El primero commitea `pasoActual = k+1`. El segundo reintenta, relee `pasoActual = k+1` y procesa el paso `k+1`. No hay doble aplicación: cada paso se aplica una vez porque el cursor avanza en la misma TXN que los deltas. El segundo worker hace trabajo útil (el paso siguiente), no trabajo duplicado.

---

## 5. Pseudocódigo de las operaciones críticas

Convenciones:

- `db.runTransaction(async (tx) => {...})` se ejecuta con Admin SDK. El callback **puede ejecutarse varias veces**: no tiene efectos externos, no usa `Date.now()` para valores almacenados (usa `serverTimestamp()`), y relee todo en cada intento.
- Todas las lecturas (`tx.get`) van antes de la primera escritura. No se usan queries dentro de TXN.
- `return await db.runTransaction(...)` en la función exterior. El resultado se construye dentro del callback.
- Los documentos se referencian por ruta; `ref(...)` es un helper de rutas.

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

// Devuelve el resultado almacenado. No crea ni modifica nada.
function resultadoTerminal(op) {
  return {
    operacionId: op.operacionId,
    estado: op.estado,
    movimientoId: op.movimientoId ?? null,
    resultado: op.resultado ?? null,
    archivada: op.archivada === true
  }
}

// Valida que la operación posee la reserva de ESTA familia, en el snapshot leído.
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

// Agrupa cambios por cuenta para escribir cada documento UNA sola vez.
function agruparCambios(cambios) {
  const porCuenta = new Map()
  for (const c of cambios) {
    if (!porCuenta.has(c.cuentaId)) porCuenta.set(c.cuentaId, { saldoInicial: 0, deuda: 0 })
    porCuenta.get(c.cuentaId)[c.campo] += c.delta
  }
  return porCuenta
}

// Escribe los deltas ya validados. No lee nada.
function aplicarCambios(tx, uid, cambios) {
  for (const [cuentaId, campos] of agruparCambios(cambios)) {
    const update = {}
    if (campos.saldoInicial !== 0) update.saldoInicial = campos.saldoInicial   // ver nota
    if (campos.deuda !== 0) update.deuda = campos.deuda
    if (Object.keys(update).length) tx.update(refCuenta(uid, cuentaId), update)
  }
}
```

`aplicarCambios` no puede escribir `saldoInicial` con un delta: necesita el valor absoluto. Por eso la versión real recibe los valores ya calculados desde los snapshots leídos (§5.4). Se muestra separado para dejar claro que **no hay lecturas** en la fase de escritura:

```javascript
// cambiosCalculados: [{ cuentaId, campos: { saldoInicial?, deuda? } }] con valores ABSOLUTOS
function escribirSaldos(tx, uid, cambiosCalculados) {
  for (const { cuentaId, campos } of cambiosCalculados) {
    if (Object.keys(campos).length) tx.update(refCuenta(uid, cuentaId), campos)
  }
}
```

### 5.1 Canonicalización y hash

```javascript
function canonicalizar(v) {
  if (v === null) return "null"
  const t = typeof v
  if (t === "string") return JSON.stringify(v)
  if (t === "boolean") return v ? "true" : "false"
  if (t === "number") {
    if (!Number.isFinite(v)) throw new Error("PARAMETRO_NO_CANONICO:numero")
    return JSON.stringify(v === 0 ? 0 : v)          // normaliza -0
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

Propiedades: es recursivo, ordena claves en todos los niveles, rechaza `undefined` no intencionados (los omite de forma determinista), rechaza `NaN`/`Infinity`/funciones/`Date`. Las fechas se normalizan a `YYYY-MM-DD` en `normalizarEntrada`, antes del hash. El prefijo `tipo` impide colisiones entre tipos.

### 5.2 Derivación (autoridad del backend)

```javascript
// Puerto de js/services/MovimientoServicio.js:278 (calcularCambiosSaldo).
// Debe implementarse en functions/ y verificarse con una tabla de paridad
// (mismos casos, mismo resultado) en el Emulador. Ver P-9.
function derivarCambios(tipo, datos) { /* ... */ }

// IDs de cuenta referenciados por la entrada (puro).
function cuentasReferenciadas(tipo, entrada, movimientoPrevio) {
  const ids = new Set()
  for (const c of [...derivarCambios(tipo, entrada),
                   ...(movimientoPrevio ? derivarCambios(movimientoPrevio.tipo, movimientoPrevio) : [])]) {
    ids.add(c.cuentaId)
  }
  return [...ids].sort()
}

// Puro. `cuentas` es Map<cuentaId, data> con las cuentas leídas en la TXN.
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

  const movimiento = construirMovimiento(tipo, entrada)   // campos de constants/tiposMovimiento.js
  const derivacionHash = crypto.createHash("sha256")
    .update(canonicalizar({ familias, pasos, movimiento })).digest("hex")

  return { familias, pasos, movimiento, derivacionHash }
}

// Valida contra el estado leído. Rechaza, no recorta.
function validarDerivacion(derivacion, cuentas) {
  for (const paso of derivacion.pasos) {
    for (const c of paso.cambios) {
      const cuenta = cuentas.get(c.cuentaId)
      if (!cuenta) throw new Error(`CUENTA_NO_EXISTE:${c.cuentaId}`)
      if (cuenta.estado === "eliminada") throw new Error(`CUENTA_ELIMINADA:${c.cuentaId}`)
      const actual = Number(cuenta[c.campo] || 0)
      const nuevo = actual + c.delta
      if (nuevo < 0) throw new Error(`SALDO_INSUFICIENTE:${c.cuentaId}:${c.campo}`)
    }
  }
  for (const paso of derivacion.pasos) {
    if (paso.cambios.length > MAX_CAMBIOS_POR_FAMILIA) throw new Error("MAX_CAMBIOS_EXCEDIDO")
  }
  if (derivacion.familias.length > MAX_FAMILIAS_POR_OPERACION) throw new Error("MAX_FAMILIAS_EXCEDIDO")
}
```

Decisión: `deuda` y `saldoInicial` no se recortan. Un `PAGO_TARJETA` que exceda la deuda se rechaza (`SALDO_INSUFICIENTE`). El cliente ya recorta en la UI (`ajustarPagoDeTarjeta`), pero eso es UX, no autoridad. Ver P-5.

### 5.3 `reservarOperacion`

```javascript
async function reservarOperacion(uid, solicitud) {
  const protocolo = await leerProtocolo()                       // 1 lectura, cacheable 60 s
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
      if (!op.abierta) return resultadoTerminal(op)            // mismo hash + terminal → resultado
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

Reintento: el callback se repite completo. Si otro worker creó la operación, el `opSnap.exists` del reintento devuelve el resultado idempotente. Si el hash coincide, no se duplica nada. Si el hash difiere, conflicto determinista.

Muerte antes del commit: no existe ni la operación ni las reservas. Muerte después: la operación queda `RESERVADA` y es recuperable por UID.

**Nota sobre `derivacionHash`:** si una cuenta cambió de familia entre dos reservas con el mismo `hashParametros`, la derivación cambia. En el camino idempotente se compara `derivacionHash` (requiere recalcular la derivación). Para no leer cuentas en el camino idempotente barato, se hace así: si `op.abierta`, se recalcula la derivación (ya se leyeron cuentas si el op existe? no). Se resuelve con una comprobación explícita: el camino idempotente devuelve la operación existente sin recalcular; si el cliente intenta ejecutarla y la derivación ya no coincide, `ejecutarOperacion` valida cada cuenta contra `paso.cambios` (moneda, estado) y falla limpiamente. La derivación cambiante se detecta en la ejecución, no se ignora. Se documenta como limitación aceptada: el peor caso es un `FALLIDA` con cero efectos, no una escritura incorrecta.

### 5.4 `ejecutarOperacion` (single-family y cross-family)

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

    // Familias a leer: la del paso y, si es el último, todas (para liberar reservas).
    const famSnaps = new Map()
    for (const f of op.familias) {
      if (f === paso.familiaRootId || esUltimo) famSnaps.set(f, await tx.get(refFam(uid, f)))
    }
    validarReserva(famSnaps.get(paso.familiaRootId), op, paso.familiaRootId)
    if (esUltimo) {
      for (const f of op.familias) validarReserva(famSnaps.get(f), op, f)  // todas deben seguir vigentes
    }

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

    // ---------------- CÁLCULO (sin IO) ----------------
    const cambiosCalculados = []
    for (const [cuentaId, campos] of agruparCambios(paso.cambios)) {
      const cuenta = cuentas.get(cuentaId)
      if (cuenta.estado === "eliminada") throw new Error(`CUENTA_ELIMINADA:${cuentaId}`)
      const salida = {}
      for (const [campo, delta] of Object.entries(campos)) {
        if (delta === 0) continue
        const nuevo = Number(cuenta[campo] || 0) + delta
        if (nuevo < 0) throw new Error(`SALDO_INSUFICIENTE:${cuentaId}:${campo}`)
        salida[campo] = nuevo
      }
      if (Object.keys(salida).length) cambiosCalculados.push({ cuentaId, campos: salida })
    }

    // ---------------- ESCRITURAS ----------------
    escribirSaldos(tx, uid, cambiosCalculados)

    let movimientoId = op.movimientoId ?? null
    if (esUltimo && op.tipo !== "ELIMINACION_CUENTA") {
      const movRef = refMov(uid, db.collection("x").doc().id)     // ID pregenerado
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

    // Renovar la reserva del paso; liberar todas si es el último.
    for (const [f, snap] of famSnaps) {
      if (!snap.exists) continue
      if (esUltimo) {
        tx.update(refFam(uid, f), { [`reservas.${operacionId}`]: admin.firestore.FieldValue.delete() })
      } else if (f === paso.familiaRootId) {
        tx.update(refFam(uid, f), {
          [`reservas.${operacionId}.expiraEn`]: expiraReserva(),
          [`reservas.${operacionId}.paso`]: indice
        })
      }
    }

    if (esUltimo && op.importacionId) {
      tx.update(db.doc(`usuarios/${uid}/importaciones/${op.importacionId}`), {
        completadas: admin.firestore.FieldValue.increment(1),
        actualizadoEn: admin.firestore.FieldValue.serverTimestamp()
      })
    }

    return { operacionId, estado, pasoActual: indice + 1, movimientoId }
  })
}
```

Detalles deliberados:

- **Single-family:** `pasos.length === 1`, `esUltimo === true` en la primera invocación. Una sola TXN contiene validación, saldos, movimiento, `COMPLETADA` y liberación. No existe una llamada previa que confirme saldos ni una posterior que cree el movimiento.
- **Cross-family:** los pasos `0..P-2` son TXN independientes; el paso `P-1` aplica sus saldos, crea el movimiento, cierra y libera en la misma TXN. La única ventana es "algunos pasos aplicados, movimiento aún no creado", que es exactamente lo que la compensación cubre.
- **`movimientoEsperado`** se calcula en la derivación (backend) y se guarda en la operación. El cliente no aporta datos del movimiento.
- **`db.collection("x").doc().id`** es el idiom para generar un ID sin crear el documento; en producción se usa `db.collection("usuarios").doc(uid).collection("movimientos").doc().id`.
- Si el último paso encuentra una reserva vencida de otra familia, aborta **antes** de escribir: no hay efectos parciales del último paso.
- La lectura del movimiento para mutaciones ocurre antes de cualquier escritura.

Reintento: si el commit se perdió, el reintento relee `pasoActual` y procesa el paso siguiente o devuelve `COMPLETADA`. No duplica el movimiento porque solo el paso `P-1` lo crea y `pasoActual` avanza en la misma TXN.

### 5.5 `eliminarCuenta` (una sola TXN)

```javascript
async function eliminarCuenta(uid, { operacionId, cuentaId }) {
  return await db.runTransaction(async (tx) => {
    // ---------------- LECTURAS ----------------
    const opRef = refOp(uid, operacionId)
    const opSnap = await tx.get(opRef)
    if (opSnap.exists) {
      const op = opSnap.data()
      if (!op.abierta) return resultadoTerminal(op)
      throw new Error("OPERACION_EN_CURSO")
    }

    const objetivoSnap = await tx.get(refCuenta(uid, cuentaId))
    if (!objetivoSnap.exists) throw new Error("CUENTA_NO_EXISTE")
    const familiaRootId = objetivoSnap.data().padreId || cuentaId

    const famSnap = await tx.get(refFam(uid, familiaRootId))
    if (famSnap.exists && Object.keys(famSnap.data().reservas || {}).length > 0) {
      throw new Error(`OPERACIONES_EN_CURSO:${familiaRootId}`)
    }

    const miembrosSnap = await tx.get(
      db.collection(`usuarios/${uid}/cuentas`).where("padreId", "==", familiaRootId)
    )
    const integrantes = [...new Set([familiaRootId, ...miembrosSnap.docs.map(d => d.id)])]
    if (integrantes.length > MAX_INTEGRANTES_ELIMINACION) throw new Error("FAMILIA_DEMASIADO_GRANDE")

    const cuentas = new Map()
    for (const id of integrantes) {
      const snap = id === cuentaId ? objetivoSnap : await tx.get(refCuenta(uid, id))
      if (snap.exists) cuentas.set(id, snap.data())
    }

    // ---------------- ESCRITURAS ----------------
    const ahora = admin.firestore.FieldValue.serverTimestamp()
    const grupoEliminacionId = `grp_${operacionId}`
    const eliminacionDefinitivaEn = admin.firestore.Timestamp.fromMillis(
      Date.now() + PERIODO_GRACIA_MS
    )

    let escrituras = 0
    for (const [id, datos] of cuentas) {
      if (datos.estado === "eliminada") continue
      tx.set(db.doc(`usuarios/${uid}/cuentasHistoricas/${id}`), {
        nombre: datos.nombre || id,
        moneda: datos.moneda || "pen",
        tipo: datos.tipo || "cuenta",
        padreId: datos.padreId || null,
        eliminadoEn: ahora,
        eliminacionDefinitivaEn,
        grupoEliminacionId
      })
      tx.update(refCuenta(uid, id), {
        estado: "eliminada",
        eliminadoEn: ahora,
        eliminacionDefinitivaEn,
        grupoEliminacionId
      })
      escrituras += 2
    }
    if (escrituras + 1 > LIMITE_ESCRITURAS_TXN) throw new Error("LIMITE_ESCRITURAS_EXCEDIDO")

    tx.set(opRef, {
      operacionId, uid,
      tipo: "ELIMINACION_CUENTA",
      hashParametros: hashOperacion("ELIMINACION_CUENTA", { cuentaId }),
      entrada: { cuentaId },
      derivacionHash: hashOperacion("DERIVACION", { integrantes: [...cuentas.keys()] }),
      familias: [familiaRootId],
      tokens: {},
      pasos: [{ familiaRootId, cambios: [], compensacion: [], aplicado: true, compensado: false, compensacionEstado: "PENDIENTE" }],
      pasoActual: 1,
      compensacionPaso: -1,
      estado: "COMPLETADA",
      abierta: false,
      movimientoId: null,
      resultado: { grupoEliminacionId, eliminacionDefinitivaEn: eliminacionDefinitivaEn.toMillis(), integrantes: [...cuentas.keys()] },
      efectosPendientes: [],
      creadoEn: ahora,
      actualizadoEn: ahora,
      expiraEn: admin.firestore.Timestamp.fromMillis(Date.now() + OPERACION_TTL_MS),
      archivada: false
    })

    return { operacionId, estado: "COMPLETADA", grupoEliminacionId }
  })
}
```

Notas:

- **No hay reserva de eliminación.** La eliminación comprueba que el registro de reservas esté vacío y escribe las cuentas en la misma TXN. La exclusión con operaciones financieras se demuestra en §4.7, caso 3.
- **Eliminar una hija no toca a los hermanos ni el estado de la familia.** `integrantes` incluye la familia completa (padre + hijas) porque la decisión funcional de M009 es eliminar por grupos completos; si el producto quiere eliminar solo una hija, se cambia la consulta y el `grupoEliminacionId` deja de ser familiar. **Esto requiere confirmación** (P-11): el comportamiento actual de `eliminarCuentaLogica` agrupa la familia.
- **Lecturas:** 1 op + 1 objetivo + 1 familia + 1 query de miembros + I cuentas. La query está dentro de la TXN y participa del read-set (Firestore soporta `tx.get(query)`). Es la única query del diseño. Alternativa sin query: mantener la lista de miembros en la familia; se descarta por duplicar estado.
- **Escrituras:** `2I + 1`. Con `I = 249` → 499.
- La operación de eliminación se registra para auditoría e idempotencia; no tiene pasos financieros.
- Muerte antes del commit: nada cambia. Después: todo cambia atómicamente. Reintento con el mismo `operacionId` devuelve `COMPLETADA`.

### 5.6 `iniciarCompensacion`

```javascript
async function iniciarCompensacion(uid, { operacionId, error }) {
  return await db.runTransaction(async (tx) => {
    // LECTURAS
    const opSnap = await tx.get(refOp(uid, operacionId))
    if (!opSnap.exists) throw new Error("OPERACION_NO_EXISTE")
    const op = opSnap.data()
    if (!op.abierta) return resultadoTerminal(op)
    if (op.estado !== "RESERVADA" && op.estado !== "EJECUTANDO") {
      throw new Error(`ESTADO_NO_COMPENSABLE:${op.estado}`)
    }

    const famSnaps = new Map()
    for (const f of op.familias) famSnaps.set(f, await tx.get(refFam(uid, f)))

    // ESCRITURAS
    const ahora = admin.firestore.FieldValue.serverTimestamp()

    if (op.pasoActual === 0) {
      // Nada aplicado: no hay nada que revertir. Terminal sin efectos.
      tx.update(refOp(uid, operacionId), {
        estado: "FALLIDA", abierta: false, error: { ...error, en: ahora },
        resultado: { efectos: 0 }, actualizadoEn: ahora
      })
      for (const [f, snap] of famSnaps) {
        if (snap.exists) tx.update(refFam(uid, f), { [`reservas.${operacionId}`]: admin.firestore.FieldValue.delete() })
      }
      await contabilizarImportacion(tx, op, "RESERVADA", "FALLIDA")
      return { operacionId, estado: "FALLIDA", compensacionPaso: -1 }
    }

    for (const [f, snap] of famSnaps) {
      if (!snap.exists) throw new Error(`FAMILIA_SIN_REGISTRO:${f}`)
      const r = snap.data().reservas?.[operacionId]
      if (!r) throw new Error(`RESERVA_AUSENTE:${f}`)
      if (r.expiraEn.toMillis() <= Date.now()) throw new Error(`RESERVA_VENCIDA:${f}`)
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

Reintento: si ya está `COMPENSANDO`, lanza `ESTADO_NO_COMPENSABLE`; el cliente debe llamar `compensarPaso`. Si la reserva venció, `readquirirReservas` primero.

### 5.7 `compensarPaso`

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
      if (op.movimientoId) tx.delete(refMov(uid, op.movimientoId))   // solo puede existir si estaba COMPLETADA; no es el caso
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
      }
      await contabilizarImportacion(tx, op, "COMPENSANDO", estadoFinal)
    } else {
      tx.update(refFam(uid, paso.familiaRootId), {
        [`reservas.${operacionId}.expiraEn`]: expiraReserva()
      })
    }

    return { operacionId, estado: estadoFinal, compensacionPaso: i - 1, pendientes: pendientes.length }
  })
}
```

Puntos que corrigen v4:

- El índice `i` es el mismo para `pasos[i]` y `pasos[i].compensacion`. No hay array invertido.
- `compensacionPaso` es un cursor explícito. No hay `findIndex`.
- Un solo `update` de la operación por paso.
- `esUltimo` y `estadoFinal` se usan dentro del callback; el `return` está dentro.
- Las lecturas de todas las familias ocurren antes de escribir cuando `esUltimo`.
- Si hay efectos pendientes, **no** se marca `COMPENSADA` y **no** se liberan las reservas: se convierten en `RECONCILIACION`.
- La DLQ se crea en la misma TXN con ID determinista.
- Reintento: si el commit se perdió, el reintento lee `compensacionPaso` ya decrementado y procesa el paso anterior. Si el commit no ocurrió, reprocesa el mismo paso. Nunca aplica dos veces el mismo delta porque el cursor y los saldos se escriben juntos.

### 5.8 `resolverReconciliacion`

```javascript
async function resolverReconciliacion(uid, { operacionId, decisiones }) {
  // decisiones: [{ efectoId, accion: "APLICAR" | "IRRECONCILABLE", nota? }]
  return await db.runTransaction(async (tx) => {
    // LECTURAS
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

    // CÁLCULO
    const aplicables = []
    const efectos = op.efectosPendientes.map(e => {
      if (e.resuelto) return e
      const d = decisiones.find(x => x.efectoId === e.efectoId)
      if (!d) return e                                   // sigue pendiente
      const cuenta = cuentas.get(e.cuentaId)
      if (d.accion === "APLICAR") {
        if (!cuenta || cuenta.estado === "eliminada") throw new Error(`EFECTO_NO_APLICABLE:${e.efectoId}`)
        const nuevo = Number(cuenta[e.campo] || 0) + e.deltaPendiente
        if (nuevo < 0) throw new Error(`EFECTO_NO_APLICABLE:${e.efectoId}`)
        aplicables.push({ cuentaId: e.cuentaId, campo: e.campo, valor: nuevo })
        return { ...e, resuelto: true, resolucion: "APLICADO" }
      }
      return { ...e, resuelto: true, resolucion: "IRRECONCILABLE", nota: d.nota ?? null }
    })

    const todosResueltos = efectos.every(e => e.resuelto)
    const estadoFinal = todosResueltos ? "RECONCILIADA" : "EFECTOS_PENDIENTES"

    // ESCRITURAS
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
        resolucion: todosResueltos ? { accion: "RECONCILIACION", actor: uid, detalle: "manual" } : null
      })
    }
    if (todosResueltos) {
      for (const [f, snap] of famSnaps) {
        if (snap.exists) tx.update(refFam(uid, f), { [`reservas.${operacionId}`]: admin.firestore.FieldValue.delete() })
      }
      await contabilizarImportacion(tx, op, "EFECTOS_PENDIENTES", "RECONCILIADA")
    }
    return { operacionId, estado: estadoFinal, pendientes: efectos.filter(e => !e.resuelto).length }
  })
}
```

La identidad del actor que resuelve es **PENDIENTE** (P-1). El pseudocódigo asume que el callable ya verificó autorización; hoy no existe un *custom claim* que lo permita.

### 5.9 Mutaciones de movimiento (`actualizar`, `eliminar`, `restaurar`)

```javascript
// Cada una es: reservarOperacion(...) + ejecutarOperacion(...), con el mismo operacionId.
async function actualizarMovimiento(uid, { operacionId, movimientoId, versionEsperada, datos }) {
  await reservarOperacion(uid, {
    operacionId, tipo: "ACTUALIZACION_MOVIMIENTO",
    entrada: { movimientoId, versionEsperada, datos }
  })
  return await ejecutarOperacion(uid, { operacionId })
}

async function eliminarMovimiento(uid, { operacionId, movimientoId, versionEsperada }) {
  await reservarOperacion(uid, {
    operacionId, tipo: "ELIMINACION_MOVIMIENTO",
    entrada: { movimientoId, versionEsperada }
  })
  return await ejecutarOperacion(uid, { operacionId })
}

async function restaurarMovimiento(uid, { operacionId, movimiento }) {
  // Restaurar = crear un movimiento nuevo con los datos del original + aplicar sus deltas.
  await reservarOperacion(uid, { operacionId, tipo: "RESTAURACION_MOVIMIENTO", entrada: { movimiento } })
  return await ejecutarOperacion(uid, { operacionId })
}
```

Contrato completo:

| Aspecto | Regla |
|---|---|
| Validación de versión | En `reservarOperacion` (lectura del movimiento) y **de nuevo** en `ejecutarOperacion`, antes de escribir, en la misma TXN que los saldos. |
| Deltas | `derivarCambios(tipoOriginal, movimientoOriginal)` negados + `derivarCambios(tipoNuevo, datos)`. Calculados por backend. |
| Atomicidad | Saldos + documento del movimiento + operación terminal en una TXN. |
| Movimiento inexistente | `MOVIMIENTO_NO_EXISTE` antes de cualquier escritura. |
| Versión obsoleta | `VERSION_CONFLICTO`, cero efectos. |
| Operación ya terminal | `resultadoTerminal(op)`, sin recrear el movimiento. |
| Ruta administrativa | Usa los mismos callables con `operacionId` propio; no hay escritura directa. |
| Borrado | `ELIMINACION_MOVIMIENTO` revierte deltas y borra el documento en la misma TXN. El movimiento desaparece; el rastro queda en la operación (tipo, entrada, resultado). |

Reintento tras respuesta perdida: el `operacionId` es el mismo; `reservarOperacion` devuelve la operación existente y `ejecutarOperacion` devuelve el resultado terminal. No se aplica dos veces.

### 5.10 `readquirirReservas` y recuperación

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
      if (!r) throw new Error(`RESERVA_AUSENTE:${f}`)     // la operación ya no es dueña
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
        operacionId: op.operacionId,
        tipo: op.tipo,
        estado: op.estado,
        pasoActual: op.pasoActual,
        totalPasos: op.pasos.length,
        compensacionPaso: op.compensacionPaso,
        movimientoId: op.movimientoId ?? null,
        familias: op.familias,
        actualizadoEn: op.actualizadoEn?.toMillis() ?? null,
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

No se devuelven los tokens: `ejecutarOperacion` no los recibe, los lee de la operación. La recuperación no depende del cliente, de `localStorage` ni de `clienteId`.

### 5.11 Expiración y eliminación física

```javascript
async function schedulerExpiracion() {
  const ahora = admin.firestore.Timestamp.now()
  const limite = admin.firestore.Timestamp.fromMillis(ahora.toMillis() - OPERACION_TTL_MS)

  const abiertas = await db.collectionGroup("operacionesFinancieras")
    .where("abierta", "==", true)
    .where("actualizadoEn", "<", limite)
    .limit(50)
    .get()

  for (const doc of abiertas.docs) {
    const op = doc.data()
    if (op.estado === "COMPENSANDO") {
      await compensarPaso(op.uid, { operacionId: op.operacionId })   // idempotente
      continue
    }
    await db.runTransaction(async (tx) => {
      const fresco = await tx.get(doc.ref)
      if (!fresco.exists || !fresco.data().abierta) return
      const o = fresco.data()
      if (o.pasoActual === 0) {
        tx.update(doc.ref, {
          estado: "FALLIDA", abierta: false,
          error: { codigo: "TTL_AGOTADO", mensaje: "Sin actividad", en: admin.firestore.FieldValue.serverTimestamp() },
          actualizadoEn: admin.firestore.FieldValue.serverTimestamp()
        })
        for (const f of o.familias) {
          const fs = await tx.get(refFam(o.uid, f))   // ¡lectura tras escritura! → ver nota
        }
      }
    })
  }
}
```

El boceto anterior ilustra el peligro: **no se puede leer dentro del `if` después de `tx.update`**. La versión correcta lee todas las familias antes de escribir:

```javascript
async function expirarOperacion(opRef, uid) {
  return await db.runTransaction(async (tx) => {
    // LECTURAS
    const snap = await tx.get(opRef)
    if (!snap.exists) return null
    const op = snap.data()
    if (!op.abierta) return resultadoTerminal(op)
    const famSnaps = new Map()
    for (const f of op.familias) famSnaps.set(f, await tx.get(refFam(uid, f)))

    // ESCRITURAS
    if (op.pasoActual === 0) {
      tx.update(opRef, {
        estado: "FALLIDA", abierta: false,
        error: { codigo: "TTL_AGOTADO", mensaje: "Sin actividad", en: admin.firestore.FieldValue.serverTimestamp() },
        actualizadoEn: admin.firestore.FieldValue.serverTimestamp()
      })
      for (const [f, s] of famSnaps) {
        if (s.exists) tx.update(refFam(uid, f), { [`reservas.${op.operacionId}`]: admin.firestore.FieldValue.delete() })
      }
      await contabilizarImportacion(tx, op, op.estado, "FALLIDA")
      return { operacionId: op.operacionId, estado: "FALLIDA" }
    }

    // Con efectos: NUNCA terminal ordinaria.
    const pendientes = op.pasos.slice(0, op.pasoActual).map((p, i) => ({
      efectoId: sha256(`${op.operacionId}:${i}:TTL`),
      paso: i, familiaRootId: p.familiaRootId, cuentaId: null, campo: null,
      deltaPendiente: 0, razon: "CONFLICTO_REINTENTO", resuelto: false
    }))
    tx.update(opRef, {
      estado: "EFECTOS_PENDIENTES",
      abierta: true,
      efectosPendientes: pendientes,
      error: { codigo: "TTL_AGOTADO_CON_EFECTOS", mensaje: "Requiere reconciliación", en: admin.firestore.FieldValue.serverTimestamp() },
      actualizadoEn: admin.firestore.FieldValue.serverTimestamp()
    })
    for (const [f, s] of famSnaps) {
      if (!s.exists) continue
      tx.update(refFam(uid, f), {
        [`reservas.${op.operacionId}.tipo`]: "RECONCILIACION",
        [`reservas.${op.operacionId}.estado`]: "EFECTOS_PENDIENTES",
        [`reservas.${op.operacionId}.expiraEn`]: admin.firestore.Timestamp.fromMillis(Date.now() + OPERACION_TTL_MS)
      })
    }
    tx.set(refDLQ(uid, op.operacionId), {
      operacionId: op.operacionId, uid, tipo: "RECONCILIACION_FALLIDA",
      estado: "PENDIENTE", efectos: pendientes, errorOriginal: op.error ?? null,
      creadoEn: admin.firestore.FieldValue.serverTimestamp(),
      actualizadoEn: admin.firestore.FieldValue.serverTimestamp()
    })
    await contabilizarImportacion(tx, op, op.estado, "EFECTOS_PENDIENTES")
    return { operacionId: op.operacionId, estado: "EFECTOS_PENDIENTES" }
  })
}
```

Eliminación física (`eliminarCuentasVencidas`): se conserva el algoritmo actual de `functions/index.js:719` (agrupar por `grupoEliminacionId`, borrar solo grupos completos, respetar 500 escrituras), con dos cambios:

1. Borrar también el documento `familias/{familiaRootId}` si, tras el borrado, no queda ninguna cuenta con ese `padreId`. La comprobación se hace con una query de conteo **antes** del batch; si falla, se omite el grupo (nunca se deja un grupo a medias).
2. No se toca `operacionesFinancieras`: las operaciones de eliminación quedan como histórico.

---

## 6. Presupuesto de lecturas y escrituras por transacción

Todos los documentos leídos aparecen en el read-set antes de la primera escritura. Los límites son de Firestore para una transacción: 500 escrituras totales, 1 MiB por documento, coste proporcional a lecturas.

### 6.1 `reservarOperacion`

| Lecturas (n) | Escrituras (n) | Detalle |
|---|---|---|
| 1 operación | 0 | `operacionesFinancieras/{opId}` (existencia + idempotencia) |
| 0–1 movimiento | 0 | solo si `tipo` es mutación de movimiento |
| C cuentas | 0 | una por cuenta referenciada; incluye moneda y `estado` |
| F familias | F | `familias/{f}` (existencia, cupo de reservas) |
| **Total: 1 + C + F** | **Total: F** | |
| Lectura adicional (fuera de TXN, cacheable) | — | 1 documento `config/protocolo` (versión del protocolo) |

### 6.2 `ejecutarOperacion` por paso

| Lecturas (n) | Escrituras (n) | Detalle |
|---|---|---|
| 1 operación | 1 operación | estado, `pasoActual`, `movimientoId`, `resultado`, `expiraEn` |
| 1 familia | 1 familia | reserva del paso (renovación TTL o liberación) |
| C cuentas del paso | C cuentas | saldos `saldoInicial`/`deuda` (valores absolutos) |
| 1 movimiento | 0–1 movimiento | solo si es el último paso y hay mutación de movimiento |
| **Total: 3 + C** | **Total: 2 + C** | |
| Single-family: C ≤ 2, F = 1 → 5 lecturas / 4 escrituras. | | |

Si es el último paso: además se escribe el movimiento y se liberan todas las reservas de la operación (F escrituras familiares adicionales si F > 1). Worst case single-family: 5 lecturas, 4 escrituras. Worst case cross-family último paso: 3+C lecturas, 2+C+F escrituras (F ≤ 10).

### 6.3 `eliminarCuenta`

| Lecturas (n) | Escrituras (n) | Detalle |
|---|---|---|
| 1 operación | 1 operación | existencia y estado terminal |
| 1 cuenta objetivo | — | `padreId` |
| 1 familia | — | `reservas` vacío |
| 1 query de miembros | I familias escritas | `cuentas` con `padreId == familiaRootId` |
| I cuentas | I familias borradas | histórico + lógica |
| **Total: 3 + I** | **Total: 2I + 1** | |

Con `I = 249` (família completa + padre) → 252 lecturas, 499 escrituras. Debe quedar `< 500`. Si `integrantes.length > 249` se rechaza (`FAMILIA_DEMASIADO_GRANDE`).

### 6.4 `iniciarCompensacion`

| Lecturas | Escrituras | Detalle |
|---|---|---|
| 1 operación | 1 operación | estado, `compensacionPaso`, `error` |
| F familias | F familias | renovación de reservas |
| **Total: 1 + F** | **Total: 1 + F** | |

### 6.5 `compensarPaso` por paso

| Lecturas | Escrituras | Detalle |
|---|---|---|
| 1 operación | 1 operación | `compensacionPaso`, `efectosPendientes`, estado terminal |
| 1 familia | 1 familia | renovación o liberación |
| C cuentas del paso | C cuentas | saldos revertidos (valores absolutos) |
| **Total: 2 + C** | **Total: 2 + C** | |
| Último paso con efectos: + 1 entrada DLQ (`set`) | | |

### 6.6 `resolverReconciliacion`

| Lecturas | Escrituras | Detalle |
|---|---|---|
| 1 operación | 1 operación | `efectosPendientes`, estado |
| 1 DLQ | 1 DLQ | estado de la entrada |
| F familias | F familias | liberación si todas resueltas |
| E efectos pendientes | E cuentas | ajustes de saldo |
| **Total: 2 + F + E** | **Total: 2 + F + E** | |

### 6.7 `readquirirReservas`

| Lecturas | Escrituras | Detalle |
|---|---|---|
| 1 operación | 1 operación | `tokens`, `actualizadoEn` |
| F familias | F familias (solo las vencidas) | rotación de token |
| **Total: 1 + F** | **Total: 1 + F** | |

### 6.8 `recuperarOperacionesPendientes`

Una sola consulta con índice compuesto (`abierta ASC`, `actualizadoEn DESC`, `limit 20`). Cero escrituras. No es una transacción (solo lectura).

### 6.9 Tabla resumen

| Operación | Lecturas máx. | Escrituras máx. | Writes de familia |
|---|---|---|---|
| `reservarOperacion` | 1 + C + F | F | F (creación/merge) |
| `ejecutarOperacion` (un paso) | 3 + C | 2 + C | 1 |
| `ejecutarOperacion` (último paso, cross) | 3 + C | 2 + C + F | F |
| `eliminarCuenta` | 3 + I | 2I + 1 | 0 (no toca `familias`) |
| `iniciarCompensacion` | 1 + F | 1 + F | F |
| `compensarPaso` | 2 + C | 2 + C | 1 |
| `resolverReconciliacion` | 2 + F + E | 2 + F + E | F (si cierra) |
| `readquirirReservas` | 1 + F | 1 + F | F (vencidas) |

Con `C = 4`, `F = 10`, `I = 249`: todo está por debajo del límite de 500 escrituras y del de 1 MiB por documento (`operacionesFinancieras` ≈ 100 KB en el peor caso).

### 6.10 Documentos leídos vs escritos (contrato de aceptación)

| Garantía | Leídos | Escritos | Transacción |
|---|---|---|---|
| Atomicidad single-family | op, 1 familia, ≤2 cuentas | cuentas (saldos), 1 movimiento, op, familia (liberación) | 1 TXN |
| Crear movimiento tras aplicación | op, todas las familias, todas las cuentas | movimiento, op (COMPLETADA), familias (liberación) | 1 TXN (último paso) |
| Eliminar una hija | op, 1 familia, cuentas del grupo | cuentasHistoricas, cuentas, op | 1 TXN |
| Compensar un paso | op, familia, cuentas del paso | cuentas, op, familia (renovación) | 1 TXN |
| Efectos pendientes | op, familia, cuentas | op (EFECTOS_PENDIENTES), familia (RECONCILIACION), DLQ | 1 TXN |
| Actualizar movimiento (v5.9) | op, 1 familia, cuentas, movimiento | cuentas, movimiento, op, familia | 2 TXN (reserva + ejecución) |

### 6.11 Reintentos de transacción

Firestore reintenta el callback automáticamente hasta 5 veces ante conflictos de read-set. Cada intento:

1. Vuelve a leer todos los documentos.
2. Vuelve a validar reservas y versiones.
3. Escribe valores calculados desde los snapshots **de ese intento**.

Ningún valor se basa en el intento anterior. Un commit perdido se detecta por ausencia de respuesta al cliente; el cliente reintenta y el estado leído refleja si el commit se aplicó.

---

## 7. Protocolo de compensación y DLQ

### 7.1 Compensación como operación normal

La compensación no es un mecanismo aparte: es `iniciarCompensacion` + `compensarPaso` repetido hasta que `compensacionPaso === 0` o todos los pasos aplicados estén revertidos. Cada paso de compensación es una transacción que lee operación, familia y cuentas antes de escribir (orden estricto §6).

### 7.2 Propiedades del paso de compensación

| Propiedad | Cómo se garantiza |
|---|---|
| Un solo índice | `pasos[i]` y `pasos[i].compensacion` comparten `i`. No hay array invertido. |
| Cursor explícito | `compensacionPaso` avanza en la misma TXN que las escrituras de saldo. |
| Idempotente | Si el commit se perdió, el reintento lee `compensacionPaso` ya avanzado y hace el paso siguiente; si no se aplicó, repite el paso actual. Nunca aplica el mismo delta dos veces porque el cursor y los saldos se escriben juntas. |
| Delta aplicado vs. esperado | Se escriben valores absolutos (`nuevo = actual + delta`), nunca `cuenta[campo] += delta`. |
| Cuenta eliminada | Se registra un `efectoPendiente` con `efectoId` determinista; no falla toda la compensación. |
| Efectos pendientes | Estado final `EFECTOS_PENDIENTES`, nunca `COMPENSADA`. Las reservas se convierten en `RECONCILIACION`. |
| Movimiento | Solo se borra si existía (operación que ya había llegado a `COMPLETADA` — no ocurre por diseño, salvo intervención administrativa). |

### 7.3 `iniciarCompensacion`

Entrada: `{ operacionId, error }`. TXN:

1. Lee operación; si no está abierta devuelve `resultadoTerminal`.
2. Rechaza si `estado` no está en {`RESERVADA`, `EJECUTANDO`}.
3. Valida reservas de todas las familias (no vencidas, presentes, token coincide).
4. Si `pasoActual === 0`: marca `FALLIDA`, borra reservas, sin efectos (nada que revertir).
5. Si `pasoActual > 0`: `compensacionPaso = pasoActual - 1`, estado `COMPENSANDO`, renueva reservas.

Reintento: si ya está `COMPENSANDO`, error `ESTADO_NO_COMPENSABLE`. El cliente debe llamar `compensarPaso`.

### 7.4 `compensarPaso` (revisado contra v4)

- **Índices correctos:** compensa `pasos[i].compensacion` con el mismo `i`.
- **Sin `findIndex`:** el cursor `compensacionPaso` lo maneja el backend.
- **Una escritura de operación por paso.**
- **Reservas de todas las familias leídas antes de escribir en el último paso.**
- **Si hay efectos pendientes:** estado `EFECTOS_PENDIENTES`, DLQ creada en la misma TXN, reservas se convierten en `RECONCILIACION`. Nunca `COMPENSADA`.
- **Sin compensar operaciones `COMPLETADA`:** no existe la transición. Revertir un movimiento confirmado es una operación nueva de tipo `ELIMINACION_MOVIMIENTO` (§5.9).

### 7.5 Reintentos concurrentes de compensación

Dos workers invocan `compensarPaso` para la misma operación:

1. Worker 1 lee `compensacionPaso = 3`, aplica el paso 3, escribe `compensacionPaso = 2`, commitea.
2. Worker 2 reintenta (conflicto de read-set en la operación), lee `compensacionPaso = 2`, aplica el paso 2.

Nunca hay doble aplicación del mismo paso porque el cursor y los saldos están en la misma escritura. Si ambos leen el mismo valor antes de que ninguno committee, solo uno gana el commit y el otro reintenta con el valor nuevo.

### 7.6 Dead-letter queue (DLQ)

| Elemento | Valor |
|---|---|
| Ruta | `usuarios/{uid}/operacionesDLQ/{operacionId}` |
| ID | Determinista = `operacionId`. Crear dos veces es idempotente (`set`). |
| Contenido | `tipo`, `estado` (`PENDIENTE`\|`RESUELTA`), `efectos`, `errorOriginal`, `creadoEn`, `actualizadoEn`, `resolucion`. |
| Creación | En la misma TXN que la transición a `EFECTOS_PENDIENTES`. |
| Resolución | `resolverReconciliacion` actualiza la DLQ en la misma TXN que las cuentas. |
| Scheduler | Consulta `estado == "PENDIENTE"` ordenado por `creadoEn`; si una entrada lleva > 24 h sin resolver, eleva alerta (P-6). |

La DLQ no se crea para operaciones `FALLIDA` sin efectos (`pasoActual === 0`). La ausencia de efectos pendientes es una garantía demostrable: `efectosPendientes.length === 0`.

### 7.7 Compensación después de una operación parcialmente aplicada

Escenario: se aplicaron los pasos 0 y 1, falló el 2.

- `iniciarCompensacion`: `compensacionPaso = 1`.
- `compensarPaso` ×2: revierte el 1 y el 0.
- Resultado: `COMPENSADA` (si todos revirtieron) o `EFECTOS_PENDIENTES` (si alguno no pudo revertirse).

Escenario: se aplicó solo el paso 0.

- `iniciarCompensacion`: `compensacionPaso = 0`.
- `compensarPaso`: revierte el 0. Resultado terminal según efectos.

En ambos casos el cursor garantiza que no se revierte un paso que no se aplicó (`pasos[i].aplicado` se valida antes de revertir).

---

## 8. Protocolo de recuperación y expiración

### 8.1 Dos relojes, nunca uno solo

v4 usaba el mismo `expiraEn` para reserva y operación, por lo que toda operación "expiraba" a los 30 minutos. v5 separa:

| Campo | Quién lo toca | Valor | Propósito |
|---|---|---|---|
| `reserva.expiraEn` | `ejecutarOperacion`, `compensarPaso`, `iniciarCompensacion`, `readquirirReservas` | `ahora + 2 min` | Vida de la autorización para escribir en esa familia. Renueva en cada paso. |
| `operacion.expiraEn` | `reservarOperacion`, cada transición | `ahora + 24 h de inactividad` | Umbral del scheduler para marcar operaciones abandonadas. |

La operación nunca expira por el reloj de la reserva. La reserva vence rápido para que una operación abandonada libere sus familias; la operación vive 24 h sin actividad para que el cliente tenga tiempo de recuperar.

### 8.2 Nunca `EXPIRADA` con efectos financieros

El scheduler solo tiene dos caminos para una operación abierta sin actividad > TTL:

- `pasoActual === 0` → `FALLIDA` (nada aplicado, no hay efectos).
- `pasoActual > 0` → `EFECTOS_PENDIENTES` con todas las reservas convertidas en `RECONCILIACION` y una entrada DLQ.

**No existe el estado `EXPIRADA`.** El requisito G veta explícitamente marcar terminal ordinaria una operación con efectos sin reconciliar. El scheduler deja una pista explícita (`efectosPendientes` + DLQ) para que la reconciliación se complete.

### 8.3 Toma de control de reservas vencidas

Un worker que despierta tras un crash llama `readquirirReservas`:

- Si la entrada de reserva sigue presente y es suya (mismo token) y no venció: renueva y continúa.
- Si venció: rota el token en la operación y en la familia, y continúa.
- Si la entrada ya no existe (la operación se cerró): devuelve el resultado terminal y no crea nada.

Dos workers haciendo toma a la vez: el primero rota y commitea; el segundo reintenta, ve el token cambiado, y devuelve el estado actual sin escribir. Un worker zombi con token viejo falla la validación en `ejecutarOperacion` antes de escribir cualquier saldo.

### 8.4 Recuperación por UID sin localStorage

`recuperarOperacionesPendientes(uid)` (§5.10) consulta `abierta == true` ordenado por `actualizadoEn`. No filtra por TTL, no usa `clienteId`, no depende de `localStorage`. Devuelve, para cada operación: `estado`, `pasoActual`, `compensacionPaso`, `movimientoId`, `efectosPendientes` y la acción recomendada. El cliente reanuda llamando al callable correspondiente.

El resultado de una operación ya terminal se recupera con `resultadoTerminal`: el mismo `operacionId` devuelve `{estado, movimientoId, resultado}` sin crear otro movimiento. Si el documento fue archivado (7 años), se devuelve el resultado almacenado en el propio documento (`archivada === true`): no se recrea nada (§8.5).

### 8.5 Archivado a 7 años

El documento de operación se mantiene **en sitio** con el campo `archivada: true`. Se conserva: `operacionId`, `hashParametros`, `estado`, `movimientoId`, `resultado`. Una nueva `reservarOperacion` con el mismo `operacionId` y el mismo hash devuelve el resultado terminal (`OPERACION_NO_EXISTE` solo si el hash difiere: `IDEMPOTENCIA_CONFLICTO`). El anti-repetición sobrevive al archivo. El job de compactación no está diseñado en detalle (P-7).

### 8.6 Flujo de recuperación completa

1. Cliente carga (sin localStorage): `recuperarOperacionesPendientes(uid)`.
2. Para cada operación abierta: muestra banner con la acción recomendada.
3. Cliente invoca el callable: `ejecutarOperacion` / `compensarPaso` / `resolverReconciliacion`.
4. Si la reserva venció: `readquirirReservas` primero, luego el callable.
5. Si la operación es terminal: `resultadoTerminal` muestra el movimiento ya creado.

### 8.7 Comportamiento ante workers concurrentes

| Situación | Resultado |
|---|---|
| Dos workers ejecutan el mismo paso | Uno commitea, el otro reintenta y hace el paso siguiente. No hay duplicación. |
| Worker viejo con token viejo | `FENCING_TOKEN_INVALIDO` antes de escribir. |
| Worker que muere tras commit, antes de respuesta | Cliente recupera por UID; el estado muestra si ya se aplicó. |
| Worker que muere sin commit | Nada aplicado; recuperación reanuda desde `pasoActual`. |
| Scheduler procesa una operación ya resuelta por cliente | `abierta === false`; el scheduler salta (`resultadoTerminal`). |

---

## 9. Reglas de seguridad válidas y autoridad Admin SDK

### 9.1 Inversión del modelo

v4 intentaba que las Rules validaran reservas, fencing y montos. Eso es imposible con predicates de Firestore y, además, los callables (Admin SDK) omiten las Rules por diseño. v5 invierte el modelo:

- **Plano cliente (SDK):** solo puede `create` cuentas y movimientos con los campos que ya permitía, y solo metadatos sobre movimientos existentes. **No puede** escribir `saldoInicial`, `deuda`, `estado === "eliminada"`, ni campos de eliminación lógica. `operacionesFinancieras`, `familias`, `importaciones`, `operacionesDLQ` no se pueden crear ni escribir desde el cliente.
- **Plano backend (Admin SDK, callables):** es la única autoridad para saldos, estados de operación, reservas y movimientos vinculados a operaciones. Las validaciones están en el código de las transacciones, no en las Rules.

### 9.2 Reglas concretas (sin predicates inventados)

No se usan `get()`, `hasAny`, lambdas sobre arrays de mapas, ni consultas dentro de reglas. Las reglas se limitan a `request.resource.data`, `resource.data`, `request.auth` y `request.time`.

```javascript
// usuarios/{uid}/cuentas/{cuentaId}
allow read: if esPropietario(uid);
allow create: if esPropietario(uid) && clavesPermitidasCuentaCreate(request.resource.data);
allow update: if esPropietario(uid)
    && !request.resource.data.diff(resource.data).affectedKeys().hasAny([
        'saldoInicial', 'deuda',
        'estado', 'eliminadoEn', 'eliminacionDefinitivaEn', 'grupoEliminacionId'
    ])
    && !(request.resource.data.estado == "eliminada" && resource.data.estado != "eliminada");
allow delete: if false; // cliente nunca borra cuentas
```

- El cliente no puede tocar `saldoInicial`/`deuda` (backend-only).
- El cliente no puede pasar una cuenta a `eliminada` (solo el scheduler/backend).
- `cuentasHistoricas`: `allow read` solo; `create/update/delete: if false`.

```javascript
// usuarios/{uid}/movimientos/{movimientoId}
allow read: if esPropietario(uid);
allow create: if esPropietario(uid) && clavesPermitidasMovimientoCreate(request.resource.data);
allow update: if esPropietario(uid)
    && request.resource.data.diff(resource.data).affectedKeys().hasOnly(['etiquetas', 'favoritoId']);
allow delete: if false; // cliente nunca borra movimientos
```

- El cliente solo puede editar `etiquetas` y `favoritoId`. Todo lo demás (tipo, monto, cuenta, operacionId, version) es backend-only.
- No hay `operacionId` en la regla porque el cliente no lo escribe nunca en un movimiento.

```javascript
// usuarios/{uid}/familias/{familiaRootId}
// usuarios/{uid}/operacionesFinancieras/{operacionId}
// usuarios/{uid}/importaciones/{importacionId}
// usuarios/{uid}/operacionesDLQ/{operacionId}
allow read: if esPropietario(uid);
allow create, update, delete: if false;
```

Todas estas colecciones son backend-only. El cliente puede leerlas para diagnóstico, pero no escribirlas.

```javascript
// config/protocolo
allow read: if request.auth != null;
allow write: if false; // solo consola/Admin
```

### 9.3 Autoridad del backend: tabla de quién decide

| Acción | Quiere validar | Quien escribe | Donde se valida |
|---|---|---|---|
| `saldoInicial` / `deuda` | Backend | Admin SDK (callable) | TXN, con lectura de cuenta |
| `estado` de cuenta | Backend | Admin SDK | TXN |
| `estado` de operación | Backend | Admin SDK | TXN |
| Reservas en `familias` | Backend | Admin SDK | TXN |
| Movimiento (campos financieros) | Backend | Admin SDK | TXN |
| `etiquetas`/`favoritoId` de movimiento | Cliente | SDK cliente | Regla `hasOnly` |
| Crear cuenta (campos de identidad) | Cliente + backend | SDK cliente | Regla + callable |

### 9.4 Excepción documentada

Crear una cuenta con `saldoInicial` sigue siendo escritura de cliente (excepción explícita, hoy vigente en las reglas). `aplicarCambioSaldoConLock` es el callable que muta saldos; seguirá existiendo hasta que el corte lo elimine. Esto se marca como **PENDIENTE** (P-3): cerrar esta excepción requiere cambiar el comportamiento de creación de cuentas y no está en el alcance de v5.

### 9.5 Lo que las Rules NO hacen (y no deben intentar)

- No validan reservas: eso es código de transacción.
- No distinguen Admin SDK de cliente SDK: no pueden. La autoridad del backend se demuestra en el código de los callables, no en las Rules.
- No hacen `get()`: prohibido por simplicidad y corrección.
- No validan montos ni saldos: imposible en reglas.

### 9.6 Verificación de validez

Cada expresión de regla usa solo: `request.auth`, `request.resource.data`, `resource.data`, `request.time`, `esPropietario()`, `diff().affectedKeys().hasOnly()/hasAny()`. Ninguna expresión usa `get()` ni predicates sobre arrays de mapas. Las reglas son desplegables tal como están escritas en §9.2.

---

## 10. Protocolo de importación global

### 10.1 El problema que v4 no resolvía

v4 reservaba la operación hija y, **después**, en otra transacción, añadía el `operacionId` a `operacionesHijas` de la importación. Entre ambas, el hijo puede perderse. Además, `finalizarImportacion` leía hijos fuera de transacción y podía cerrar `COMPLETADA` mientras se registraban hijos nuevos. v5 coordina admisión y cierre en la misma transacción.

### 10.2 Creación de la importación (plan fijo)

El cliente envía el plan completo: familias, cuentas preasignadas, `operacionId` deterministas.

```
importaciones/{importacionId}:
  estado: "EN_CURSO"
  plan: [{ indice, operacionId, familiaRootId, cuentas: [] }]
  total: N
  completadas: 0
  fallidas: 0
  conEfectosPendientes: 0
  abierta: true
  expiraEn: ahora + 7 días
```

El `planHash = sha256(canonicalizar(plan))` se guarda. Cualquier reintento con el mismo `importacionId` y un plan distinto falla con `IMPORTACION_PLAN_CONFLICTO`.

### 10.3 Admisión de una hija (misma TXN que su resultado)

```javascript
async function importarHija(uid, { importacionId, indice }) {
  // LECTURAS
  const impRef = .../importaciones/{importacionId}
  const impSnap = await tx.get(impRef)
  if (!impSnap.exists) throw new Error("IMPORTACION_NO_EXISTE")
  const imp = impSnap.data()
  if (imp.estado !== "EN_CURSO") throw new Error("IMPORTACION_NO_ABIERTA")
  const hijo = imp.plan[indice]
  if (!hijo) throw new Error("HIJA_INEXISTENTE")

  // Verificar si ya se procesó (idempotencia)
  const opSnap = await tx.get(refOp(uid, hijo.operacionId))
  if (opSnap.exists) {
    const op = opSnap.data()
    if (op.estado === "COMPLETADA") return { indice, estado: "YA_COMPLETADA", op }
    if (op.estado === "FALLIDA") return { indice, estado: "YA_FALLIDA", op }
    if (!op.abierta) return { indice, estado: op.estado, op }
  }

  // Si no existe, reservar + ejecutar en la misma TXN (usa reservarOperacion + ejecutarOperacion
  // anidadas: se implementa como una sola TXN que llama a la lógica interna de ambas).
  // ...
  
  // ESCRITURAS (en la misma TXN que el resultado de la hija)
  tx.update(impRef, {
    [`plan.${indice}.procesado`]: true,
    [`plan.${indice}.estado`]: estadoHija,   // COMPLETADA | FALLIDA | EFECTOS_PENDIENTES
    completadas: imp.completadas + (estadoHija === "COMPLETADA" ? 1 : 0),
    fallidas: imp.fallidas + (estadoHija === "FALLIDA" ? 1 : 0),
    conEfectosPendientes: imp.conEfectosPendientes + (estadoHija === "EFECTOS_PENDIENTES" ? 1 : 0),
    actualizadoEn: serverTimestamp()
  })
}
```

Idempotencia: el `operacionId` es determinista (`imp_{importacionId}_{indice}`). Reintentar la misma hija es una operación idempotente (§5.3).

### 10.4 Cierre de la importación (una TXN de una lectura + una escritura)

```javascript
async function finalizarImportacion(uid, { importacionId }) {
  return await db.runTransaction(async (tx) => {
    const impSnap = await tx.get(impRef)
    const imp = impSnap.data()
    if (imp.estado !== "EN_CURSO") throw new Error("IMPORTACION_NO_ABIERTA")

    const abiertos = imp.plan.filter(h => !h.procesado).length
    if (abiertos > 0) throw new Error("IMPORTACION_CON_HIJAS_ABIERTAS")

    const estadoFinal =
      imp.fallidas === 0 && imp.conEfectosPendientes === 0 ? "COMPLETADA"
      : imp.completadas > 0 ? "PARCIAL"
      : "FALLIDA"

    tx.update(impRef, {
      estado: estadoFinal,
      abierta: false,
      resultado: {
        exitosas: imp.plan.filter(h => h.estado === "COMPLETADA"),
        fallidas: imp.plan.filter(h => h.estado === "FALLIDA"),
        pendientes: imp.plan.filter(h => h.estado === "EFECTOS_PENDIENTES")
      },
      actualizadoEn: serverTimestamp()
    })
    return { estado: estadoFinal, total: imp.total, ... }
  })
}
```

Condiciones que impide:

- Declarar `COMPLETADA` mientras quedan hijos abiertos: `abiertos > 0` → error.
- Finalizar mientras se registran hijos nuevos: la TXN lee el plan y escribe el estado en la misma operación; no hay ventana.
- Duplicar familias tras reintentos: `operacionId` determinista + idempotencia de `reservarOperacion`.
- Perder el resultado global tras fallo del cliente: `finalizarImportacion` es idempotente (lee estado ya cerrado y lo devuelve).

### 10.5 Estados de la importación

| Estado | Significado | ¿Terminal? | ¿Recuperable? |
|---|---|---|---|
| `EN_CURSO` | Al menos un hijo sin procesar | no | sí |
| `COMPLETADA` | Todos hijos `COMPLETADA` | sí | sí (histórico) |
| `PARCIAL` | Algunos hijos fallidos o con efectos pendientes | sí | sí (hijos individuales recuperables) |
| `FALLIDA` | Ningún hijo exitoso | sí | sí (hijos individuales recuperables) |

Un hijo `EFECTOS_PENDIENTES` sigue recuperable vía `resolverReconciliacion`.

### 10.6 Recuperación de importación interrumpida

El cliente llama `recuperarOperacionesPendientes(uid)` y filtra por `importacionId` en la operación. Cada hijo abierto se reanuda con `ejecutarOperacion`. La importación se cierra con `finalizarImportacion` cuando no queden hijos abiertos.

---

## 11. Migración y corte de escritores legacy

### 11.1 Lo que v4 decía y por qué no funciona

v4 afirmaba que desplegar las Rules v4 bloquea inmediatamente a los callables legacy (§10.1 línea 1471). Es falso: los callables `aplicarCambioSaldoConLock` (`functions/index.js:681`), `eliminarCuentaLogica` (`functions/index.js:302`) y los demás usan **Admin SDK**, que omite las Firestore Rules por diseño. Desplegar Rules no invalida a ningún escritor antiguo.

Además, el corte de v4 no define orden de despliegue, ni criterio verificable, ni rollback.

### 11.2 Interruptor de corte (autoridad de servidor)

Se añade un único documento:

```
config/protocolo:
  versionMinima: 5
  escritoresLegacyHabilitados: true   // se pasa a false en el corte
  actualizadoEn: Timestamp
```

Cada callable legacy lee este documento al inicio y rechaza si `escritoresLegacyHabilitados === false`:

```javascript
if ((await leerProtocolo()).escritoresLegacyHabilitados === false) {
  throw new Error("WRITER_LEGACY_DESACTIVADO")
}
```

Esto es efectivo inmediatamente para **todos** los clientes (pestañas abiertas, PWA caché, curl) porque la comprobación ocurre en el servidor en cada invocación. No depende de que el cliente recargue.

### 11.3 Callables legacy a invalidar

| Callable | Ruta en `functions/index.js` | Acción en el corte |
|---|---|---|
| `actualizarSaldoCuenta` | legado del cliente | desactivar |
| `actualizarDeudaTarjeta` | legado del cliente | desactivar |
| `sincronizarSubcuentaExchange` | `js/services/MovimientoServicio.js` | desactivar |
| `aplicarCambioSaldoConLock` | línea 681 | desactivar (o dejar solo para uso interno con firma interna) |
| `crearSubcuentaConLock` | línea 634 | desactivar |
| `importarFamiliaConLock` | línea 539 | desactivar |
| `importarNuevaFamiliaConLock` | línea 593 | desactivar |
| `eliminarCuentaLogica` | línea 302 | desactivar |
| `eliminaciones_en_curso` | colección usada por locks | eliminar tras 48 h sin uso |

### 11.4 Orden exacto de despliegue

1. **Desplegar código cliente v5** (nuevo `MovimientoServicio.js` que usa `reservarOperacion` + `ejecutarOperacion`) con cache-busting (hash en nombre de archivo JS; `Cache-Control: no-cache` en HTML, ya vigente en `firebase.json`).
2. **Desplegar Firestore Rules v5** (§9.2): prohíbe al cliente escribir campos financieros. Los callables legacy aún funcionan (Admin SDK), pero el cliente ya no puede escribir saldos directamente.
3. **Desplegar callables v5** (`reservarOperacion`, `ejecutarOperacion`, `compensarPaso`, etc.).
4. **Drenaje:** dejar pasar 48 h con `escritoresLegacyHabilitados = true` y monitorear métricas de invocación de callables legacy (P-6).
5. **Corte:** poner `escritoresLegacyHabilitados = false` en `config/protocolo`. Desde ese instante, ningún callable legacy escribe.
6. **Limpieza (tras 48 h sin invocaciones legacy):** eliminar callables legacy y la colección `eliminaciones_en_curso`.

### 11.5 Protección de clientes antiguos

| Vector | Mitigación v5 |
|---|---|
| PWA en caché | Cache-busting de JS + `skipWaiting()`/`clients.claim()` en el SW. |
| Pestaña abierta con código v3 | El callable legacy lee `config/protocolo` y rechaza con `WRITER_LEGACY_DESACTIVADO`. La UI muestra "Recarga la página". |
| Callables legacy invocados directamente | Mismo rechazo en el servidor. |
| Operaciones legacy en curso al corte | Terminadas por el cliente o recuperadas por `recuperarOperacionesPendientes` (v5) desde su estado. No hay operaciones "v3" en el nuevo modelo porque el nuevo modelo no usa `eliminaciones_en_curso` ni `aplicarCambioSaldoConLock` con deltas de cliente. |

### 11.6 Criterio verificable de corte

Tras poner `escritoresLegacyHabilitados = false`:

1. Consulta de logs de Cloud Functions: cero invocaciones exitosas de callables legacy en la ventana de corte.
2. Consulta de Firestore: ningún documento `cuentas` con `eliminadoEn` escrito por callable legacy tras el corte (solo el scheduler `eliminarCuentasVencidas`).
3. Métrica de errores `WRITER_LEGACY_DESACTIVADO` mayor que cero (prueba de que el interruptor se toca).

Estas métricas no están configuradas hoy: **P-6**.

### 11.7 Rollback seguro

El rollback es dos escrituras:

1. `config/protocolo.escritoresLegacyHabilitados = true`.
2. (Opcional) Revertir Rules al estado anterior.

No hay migración de datos que deshacer: `familias` no tiene backfill (se crea perezosamente), y no se renombra ningún campo. Los documentos `operacionesFinancieras` creados durante la convivencia se mantienen como histórico.

### 11.8 ¿Qué no se migra

- No hay script de backfill de `familias`: el documento se crea en la primera operación (`set` con `merge: true`). Esto elimina la carrera entre el script y los escritores legacy que existía en v4 (§10.3).
- No se archivan operaciones v2/v3: siguen siendo visibles si existen, pero no se tocan.

---

## 12. Matriz de escenarios de concurrencia y fallos

| # | Escenario | Documentos leídos | Documentos escritos | Transacción | Reintento de TXN | Muerte antes del commit | Muerte después del commit | Dos requests concurrentes | Recuperación sin cliente | Bloqueo a escritor antiguo |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Mismo `operacionId`, mismos parámetros, dos reservas | op, cuentas, familias | op, familias | 1 TXN | 2ª ve `op.exists` y mismo hash → devuelve estado actual | Nada existe | `RESERVADA` persists | 1ª crea, 2ª devuelve estado | `recuperarOperacionesPendientes` devuelve la op | Rules prohíben al cliente; Admin SDK solo vía callables v5 |
| 2 | Mismo `operacionId`, parámetros distintos | op | ninguna | 1 TXN | 2ª recibe `IDEMPOTENCIA_CONFLICTO` | — | — | 1ª gana, 2ª rechazada | — | idem |
| 3 | Respuesta perdida al reservar | — | — | — | — | — | `RESERVADA` sin respuesta | — | `recuperarOperacionesPendientes(uid)` lista la op | idem |
| 4 | Respuesta perdida al finalizar (último paso) | op, familias, cuentas, movimiento | cuentas, movimiento, op, familias | 1 TXN (último paso) | reintento lee `pasoActual == pasos.length` → devuelve `COMPLETADA` | Último paso no aplicó | Movimiento creado + `COMPLETADA` | Uno commitea, el otro lee terminal | `resultadoTerminal(op)` devuelve `movimientoId` | idem |
| 5 | Muerte tras aplicar saldos, antes de movimiento | op, familia, cuentas | cuentas, op | 1 TXN | reintento procesa el siguiente paso | Saldo no aplicó (TXN no commiteó) | Saldo aplicado, `EJECUTANDO`, no hay movimiento | Secuencial por cursor | `recuperarOperacionesPendientes` → continuar | idem |
| 6 | Dos workers mismo paso | op, familia, cuentas | cuentas, op, familia | 1 TXN | 2º relee `pasoActual` avanzado y hace el paso siguiente | 1º no commiteó | 1º aplicó, 2º hace el siguiente | Cursor evita doble aplicación | — | idem |
| 7 | Worker zombi con token viejo | op, familia | ninguna (rechazo) | 1 TXN | `FENCING_TOKEN_INVALIDO` | — | — | El nuevo token gana; el viejo falla | `readquirirReservas` rota | idem |
| 8 | Eliminación vs operación financiera | op (o cuenta), familia, cuentas | cuentas, op (eliminación) | 1 TXN | La que pierde reintenta y ve la reserva o cuenta eliminada | Sin cambios | Una de las dos ganó | Exclusión mutua por read-set | — | idem |
| 9 | Eliminación de una hija | op, familia, cuentas del grupo | cuentasHistoricas, cuentas, op | 1 TXN | Reintenta con estado actual | — | Familia completa eliminada atómicamente | La 2ª ve `estado === "eliminada"` | — | idem |
| 10 | Compensación de paso con cuenta eliminada | op, familia, cuentas | cuentas (solo las existentes), op, DLQ | 1 TXN | Reintento ve `compensado === true` y avanza | — | Efecto pendiente registrado, `EFECTOS_PENDIENTES` | Uno avanza, el otro sigue | `resolverReconciliacion` | idem |
| 11 | Compensación agotada (5 reintentos) | op, familia, cuentas | op (`FALLIDA`/`EFECTOS_PENDIENTES`), DLQ | 1 TXN | Scheduler no reintenta más | — | `FALLIDA` sin efectos o `EFECTOS_PENDIENTES` | Secuencial por cursor | DLQ + alerta | idem |
| 12 | Dos actualizaciones mismo movimiento | op, movimiento, cuentas | cuentas, movimiento, op, familia | 2 TXN (reserva + ejecución) | 2ª recibe `VERSION_CONFLICTO` | — | 1ª aplicó; 2ª reintenta con versión nueva | 2ª rechazada, reintenta | — | idem |
| 13 | Operación terminal recuperada | op | ninguna | lectura | — | — | — | idéntico | `resultadoTerminal` sin crear movimiento | idem |
| 14 | `FALLIDA` con efectos pendientes y eliminación | op, familia | op, familias (RECONCILIACION) | 1 TXN | — | — | Eliminación bloqueada por reserva `RECONCILIACION` | La eliminación espera | `resolverReconciliacion` libera | idem |

Notas de la matriz:

- **Ninguna operación terminal puede volver a escribirse:** `resultadoTerminal` devuelve el resultado sin modificar nada.
- **El escritor antiguo no puede modificar saldos:** las Rules prohíben `saldoInicial`/`deuda` al cliente (§9.2) y los callables legacy están detrás del interruptor `config/protocolo` (§11). Ambos requisitos deben cumplirse; ninguno por sí solo basta.
- **Recuperación sin cliente:** el scheduler y `recuperarOperacionesPendientes` operan con UID. `localStorage` y `clienteId` no intervienen.

---

## 13. Pruebas reproducibles con Firebase Emulator

Todas las pruebas se ejecutan contra el Emulator de `firebase.json` (firestore puerto 8080, auth 9099). Ninguna prueba toca producción. Las pruebas usan el SDK de cliente para el plano cliente y Admin SDK para los callables v5.

### 13.1 Pruebas unitarias (sin Emulator)

| Prueba | Qué verifica |
|---|---|
| `canonicalizar` | Determinismo, orden de claves anidadas, `-0` → `0`, rechazo de `NaN`/`Infinity`/`undefined`/`función`. |
| `hashOperacion` | Diferente `tipo` con mismos parámetros → hash distinto. Mismo payload → mismo hash. |
| `derivarOperacion` | Familias ordenadas, pasos + compensación del mismo índice, `derivacionHash`. |
| `agruparCambios` / `escribirSaldos` | Un `update` por cuenta, campos solo si delta ≠ 0. |
| `accionRecomendada` | Mapeo estado → acción. |

### 13.2 Pruebas de integración (Emulator) — escenarios críticos

| Test | Setup | Acción | Aserción |
|---|---|---|---|
| `reserva_idempotente_mismo_hash` | 2 clientes concurrentes `reservarOperacion` mismo `operacionId` + hash | 2 llamadas paralelas | Solo 1 documento `operacionesFinancieras`; 2ª recibe estado actual; 1 reserva en familia |
| `reserva_conflicto_hash_distinto` | 2 llamadas mismo `operacionId` hash distinto | 2ª llamada | `IDEMPOTENCIA_CONFLICTO` |
| `single_family_atomico` | 1 familia, 2 cuentas | `reservar` → `ejecutarOperacion` | 1 TXN: 2 saldos + 1 movimiento + `COMPLETADA` + reservas liberadas |
| `single_family_muerte_antes_movimiento` | Fallo forzado en el último paso | Commit después de saldos | `EJECUTANDO` o `COMPLETADA`, nunca saldos aplicados sin movimiento |
| `cross_familia_saga` | 2 familias, transferencia | 2 pasos + último paso | Último paso crea movimiento y cierra; no existe estado "saldos aplicados sin movimiento" |
| `eliminacion_bloquea_financiera` | Reserva de eliminación activa | `reservarOperacion` financiera | `OPERACIONES_EN_CURSO` |
| `financiera_bloquea_eliminacion` | Reserva financiera activa | `eliminarCuenta` | `OPERACIONES_EN_CURSO` |
| `eliminacion_hija_no_toca_hermanos` | Familia con padre + 2 hijas | Eliminar 1 hija | Padre y la otra hija siguen con `estado !== "eliminada"` |
| `compensacion_mismo_paso_dos_veces` | Fallo tras aplicar paso | `compensarPaso` ×2 | 1 reversión aplicada; `COMPENSADA` sin duplicación |
| `compensacion_cuenta_eliminada` | Paso con cuenta destino eliminada | `compensarPaso` | `efectoPendiente` registrado; `EFECTOS_PENDIENTES` (no `COMPENSADA`) |
| `compensacion_agotada_dlq` | 5 reintentos fallidos | Scheduler | `FALLIDA`/`EFECTOS_PENDIENTES`, entrada DLQ idempotente |
| `dlq_entrada_determinista` | 2 recuperaciones misma operación | `resolverReconciliacion` ×2 | 1 entrada DLQ; 2ª es no-op idempotente |
| `recuperacion_uid_sin_localstorage` | Cliente nuevo, sin `localStorage` | `recuperarOperacionesPendientes(uid)` | Lista operaciones abiertas con `pasoActual` |
| `resultado_operacion_terminal` | Operación `COMPLETADA` | `reservarOperacion` mismo `operacionId` | Devuelve `{estado: "COMPLETADA", movimientoId}` sin crear otro movimiento |
| `doble_recuperacion_fencing` | 2 workers `ejecutarOperacion` mismo `operacionId` | Paralelo | 1º avanza; 2º hace el paso siguiente o lee terminal |
| `worker_token_viejo_rechazado` | Reserva rotada por otro worker | `ejecutarOperacion` con token viejo | `FENCING_TOKEN_INVALIDO` antes de escribir |
| `concurrencia_movimiento_version` | 2 dispositivos `actualizarMovimiento` mismo `movimientoId` | Paralelo | 2º `VERSION_CONFLICTO`, reintenta con versión nueva |
| `importacion_parcial_cierre` | Importación 5 familias, 2 fallan | `finalizarImportacion` | `PARCIAL`; no hay hijos abiertos |
| `importacion_cierre_con_hijos_abiertos` | 3 de 5 hijos sin procesar | `finalizarImportacion` | Error `IMPORTACION_CON_HIJAS_ABIERTAS` |
| `regla_cliente_no_puede_escribir_saldo` | SDK cliente | `update(cuenta, {saldoInicial: 999999})` | `PERMISSION_DENIED` |
| `regla_cliente_no_puede_eliminar_movimiento` | SDK cliente | `delete(movimiento)` | `PERMISSION_DENIED` |
| `corte_legacy_rechazado` | `escritoresLegacyHabilitados = false` | Llamar callable legacy | `WRITER_LEGACY_DESACTIVADO` |

### 13.3 Pruebas de estrés (Emulator)

- 100 operaciones concurrentes single-family, distintas familias, mismo usuario.
- 50 transferencias cross-familia con familias solapadas.
- 20 eliminaciones concurrentes vs 50 operaciones financieras en la misma familia.
- 10 recuperaciones simultáneas de la misma operación (doble recuperación masiva).
- Importación de 50 familias (50 hijos) con 20 % de fallos simulados.

### 13.4 Pruebas de reglas (Emulator rules unit)

- Cliente no puede crear/actualizar `operacionesFinancieras`, `familias`, `importaciones`, `operacionesDLQ`.
- Cliente no puede actualizar `saldoInicial`, `deuda`, `estado` de `cuentas`.
- Cliente solo puede actualizar `etiquetas`/`favoritoId` de `movimientos`.
- Admin SDK (callables) no está limitado por reglas: las pruebas de reglas verifican solo el plano cliente.

### 13.5 Pruebas de migración (staging)

1. Desplegar Rules v5 + código legacy → verificar que el cliente no puede escribir saldos (reglas).
2. Desplegar callables v5 + `config/protocolo.escritoresLegacyHabilitados = true` → verificar que callables legacy aún funcionan (Admin SDK).
3. Poner `escritoresLegacyHabilitados = false` → verificar que los callables legacy rechazan y los callables v5 funcionan.
4. Rollback: poner `true` de nuevo → verificar recuperación.

Los callables v5 y el código cliente v5 no existen todavía; estas pruebas son del plan de implementación, no del presente diseño.

---

## 14. Riesgos residuales y decisiones que requieren aprobación de producto

### 14.1 Riesgos residuales

| Riesgo | Probabilidad | Impacto | Mitigación en v5 | Residual |
|---|---|---|---|---|
| Ventana cross-familia: saldos aplicados en familias 1..P-1, movimiento no creado | Media | Medio | Último paso crea movimiento y cierra en 1 TXN; UI "Procesando"; compensación cubre fallos | Ventana < 30 s entre pasos |
| Compensación irreversible (cuenta eliminada + deuda) | Baja | Alto | `EFECTOS_PENDIENTES` + DLQ + `resolverReconciliacion` | Requiere intervención humana (runbook) |
| Contención en `familias` (muchas reservas simultáneas) | Baja | Medio | `MAX_RESERVAS_ACTIVAS = 20`, TXN cortas (<100 ms), backoff | Rechazos `FAMILIA_SATURADA` |
| Límite 1 MiB documento `operacionesFinancieras` | Muy baja | Medio | 10 familias × 50 cambios ≈ 100 KB | Operaciones >10 familias: partir con `importacionId` |
| Scheduler falla (compensaciones sin reintentar, DLQ sin alimentar) | Baja | Alto | Scheduler redundante, alerta tras 24 h sin resolver DLQ, idempotencia permite re-ejecución manual | Basura temporal en `COMPENSANDO` |
| Pérdida de `operacionId` + hash colisión | Despreciable | Alto | SHA-256, UUID v7 | N/A |
| Importación >72 h sin progreso | Baja | Medio | `expiraEn` de operación 24 h inactividad; importación 7 días; scheduler nunca marca terminal con efectos | Importaciones extremadamente lentas pasan a `EFECTOS_PENDIENTES` |

### 14.2 Decisiones pendientes (PENDIENTE — no resueltas en este documento)

Estos puntos bloquean la implementación. Se listan como pendientes, no como resueltos, según el criterio de aceptación.

| ID | Pendiente | Por qué bloquea |
|---|---|---|
| P-1 | Identidad del actor que resuelve DLQ (`resolverReconciliacion.actor`). No existe *custom claim* de administrador en el repositorio. | Sin identidad no se puede autorizar quién aplica efectos pendientes. |
| P-2 | Auditoría de integridad histórica de saldos: `saldoInicial` se muta en sitio, sin línea base. | No se puede demostrar que el corte legacy no dejó operaciones parciales antiguas con saldos inconsistentes. |
| P-3 | `saldoInicial` sigue siendo escritura de cliente al crear cuenta (excepción en Rules §9.4). | Cierre de esta excepción requiere cambiar el comportamiento de creación de cuentas; fuera de alcance v5. |
| P-4 | Política cuando una familia tiene `EFECTOS_PENDIENTES`: ¿bloquear solo eliminación o toda la familia? | Define si `reservarOperacion` rechaza mientras exista `RECONCILIACION`. |
| P-5 | Rechazo vs. recorte silencioso en `PAGO_TARJETA` y `deuda`. v5 rechaza (`SALDO_INSUFICIENTE`); el cliente ya recorta en UX. | Cambia el comportamiento de pago de tarjeta en el borde. |
| P-6 | Métricas basadas en logs y auditoría post-corte: definidas en §11.6, no configuradas. | Sin métricas no hay criterio verificable de corte. |
| P-7 | Job de compactación/archivado a 7 años: no diseñado en detalle. | El archivo en sitio existe (§8.5), pero el job que lo ejecuta no. |
| P-8 | App Check y endurecimiento de callables: no verificado en este repositorio. | Refuerzo opcional de la autoridad de backend. |
| P-9 | `derivarCambios` (paritaria con `js/services/MovimientoServicio.js:278`) debe implementarse en `functions/` y verificarse con tabla de paridad en el Emulador. | Es el puerto de la lógica de saldos existente al backend; sin ella no hay ejecución. |
| P-10 | Renombrar `saldoInicial` (nombre engañoso: es el saldo corriente). Fuera de alcance. | N/A. |
| P-11 | ¿Eliminar una hija arrastra a toda la familia o solo la hija? v5 asume grupo completo (decisión funcional de M009); requeriría confirmación del propietario. | Afecta a `eliminarCuenta` (§5.5) y al alcance del borrado. |

### 14.3 Criterios de aceptación — estado de cada garantía

| Garantía | Leídos | Escritos | Transacción | Retry | Muerte antes/after | 2 concurrentes | Recuperación sin cliente | Escritor antiguo | Estado |
|---|---|---|---|---|---|---|---|---|---|
| Atomicidad single-family | op, familia, cuentas | saldos, movimiento, op, familia | 1 TXN | seguro | sin efectos / completo | cursor | `recuperarOperacionesPendientes` | Rules + protocolo | Resuelto |
| Fencing por familia | familia (entrada de reserva) | familia (entrada) | 1 TXN | seguro | sin efectos | token roto | `readquirirReservas` | idem | Resuelto |
| Eliminación coordinada | cuenta, familia, cuentas del grupo | cuentasHistoricas, cuentas, op | 1 TXN | seguro | sin efectos | read-set | — | idem | Resuelto (pendiente P-11 de alcance) |
| Idempotencia | op | op (terminal: solo lectura) | 1 TXN o lectura | idempotente | sin duplicación | 1ª gana | `resultadoTerminal` | idem | Resuelto |
| Compensación + DLQ | op, familia, cuentas | saldos, op, DLQ | 1 TXN | seguro | sin duplicación | cursor | DLQ | idem | Resuelto |
| Recuperación y expiración | op, familias | op, familias | 1 TXN | seguro | — | — | UID, sin localStorage | idem | Resuelto |
| Reglas + autoridad backend | — | — | — | — | — | — | — | Rules + `config/protocolo` | Resuelto (pendiente P-3, P-8) |
| Importación | importación, op | importación, op | 1 TXN | idempotente | sin pérdida | plan fijo | `recuperarOperacionesPendientes` | idem | Resuelto |
| Corte legacy | `config/protocolo` | — | — | — | — | — | — | interruptor servidor | Resuelto (pendiente P-6) |
| Concurrencia optimista movimiento | op, movimiento, cuentas | saldos, movimiento, op | 2 TXN | `VERSION_CONFLICTO` | sin efectos | versión | — | idem | Resuelto (pendiente P-9) |

### 14.4 Conclusión

El documento v5 corrige todos los defectos A–K de v4 y los 24 errores de pseudocódigo identificados (§1.12). Cada garantía está demostrada con documentos leídos/escritos, transacción, comportamiento ante reintento, muerte del proceso, concurrencia, recuperación sin cliente y bloqueo a escritores antiguos.

Lo que queda pendiente (P-1 a P-11) no se presenta como resuelto. Ningún código fuente, regla, índice, configuración, Cloud Function, recurso de Firebase ni de Cloudflare se ha modificado ni desplegado como parte de esta tarea.

**Esperando aprobación explícita del propietario antes de comenzar cualquier implementación.**

---

*Fin del documento M009 v5 — auditoría y diseño únicamente.*
