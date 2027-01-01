---
title: Referencia de comandos
description: Todos los comandos vivos de kj, agrupados como los agrupa kj advanced.
---

Los comandos que usa un setup v4. Todo soporta `--help`; los comandos para agentes ofrecen `--json` (stdout = exactamente un objeto JSON). Las tres primeras secciones son por donde empezar; las siguientes listan el resto de comandos, en los mismos grupos que `kj advanced`. Para trabajar sin que kj estorbe, ver [Trabajar sin kj](/docs/es/guides/working-without-kj/).

Un **acto humano** lo teclea una persona en su propia terminal; kj lo rechaza si viene de un agente. Van marcados como tales.

## Setup (una vez por proyecto, humano o su agente)

| Comando | Hace |
|---|---|
| `kj init` | Config + reglas + tooling de calidad. Seguro para agentes: sin TTY cae a defaults, resumen `--json`. |
| `kj start [tarea]` | Punto de entrada único: evalúa el proyecto y recomienda el siguiente paso (`--maturity new\|existing\|legacy`, `--yes` no aplica nada, `--json`). |
| `kj go` | Arranca Karajan desde cero: detecta tu agente, prepara el proyecto, abre el tablero y te deja en la conversación (`--window` mantiene la conversación dentro del tablero del navegador). |
| `kj bootstrap` | Del directorio vacío al método listo: repositorio, configuración, harness, gate y RAG, en el orden que funciona. |
| `kj update` | Actualiza karajan-code a la última versión de npm. |
| `kj env install` | Instala o refresca el playbook del método en AGENTS.md, el único fichero que leen todos los agentes anfitrión (`--target`), construye el índice RAG (`--no-rag`) e instala los git hooks y el gate de veredictos (`--no-enforce` los omite). Sale con 3 si el RAG no puede indexar: hay una acción pendiente tuya. |
| `kj harden` | Hooks de git (lint, política de commits, runner del gate), configs, workflows de CI. Encadena tus hooks globales previos. `kj harden --commit` es un acto humano: lo teclea una persona en su propia terminal; kj lo rechaza si viene de un agente. |
| `kj review --install-gate` | Declara el gate de revisión en pre-commit (`.karajan/review-gate`, para commitear). Solo se aplica si lo ejecuta el hook pre-commit de `kj harden`; si no, lo dice y sale con 1. |

## Diario (lo ejecuta el agente)

| Comando | Hace |
|---|---|
| `kj hu add\|move\|list` | El [HU Board](/docs/es/guides/hu-board/) desde cualquier agente anfitrión, primero la card. `add "<título>"` pone el trabajo en el tablero (`--tier trivial\|standard\|deep`, `--ac`, `--ref`), `add --from <fichero>` hace que el rol card-writer escriba las cards a partir de la petición de una persona, `move <id> <estado>` lo mueve (pending, running, done, failed, skipped), `list` lo muestra. |
| `kj test --card <id> --brief` | Hace que el tester escriba los tests en rojo de la card según sus criterios: `roles.tester` si lo configuras, si no el agente y modelo de Solomon, nunca el coder. kj los registra, y `kj code` no puede cambiarlos. `--task-file <ruta>` añade una nota tuya para el tester, después de los criterios. |
| `kj code --card <id> --brief` | Hace que escriba la card el coder declarado en tu panel, con contexto limpio. `--brief` devuelve solo el final de la respuesta del coder; `--retry`, tras una revisión rechazada, le da sus hallazgos y usa el modelo más capaz; `--retry --range <rango>` parte del rechazo que kj registró para un rango ya commiteado, `A..B` o `A...B` con los dos extremos commits (`kj pr` lo nombra cuando rechaza un commit que vuelve a revisar), y se arregla en un commit encima (cuenta como rechazo la revisión más reciente de ese diff atada a los dos commits del rango, o dada solo sobre el diff; la atada a otro rango con el mismo diff nunca cuenta, porque su revisor vio también lo que trae el primer commit de ese rango). Si el coder quitó una aserción de un test existente, falla, lista cada aserción quitada y pide restaurarla y `--retry`. |
| `kj commit --card <id>` | Hace el commit del diff en el área de preparación de una card cuya revisión está aprobada o resuelta por Solomon. El rol commiter (el coder de tu panel, salvo que `roles.commiter` nombre otro agente) escribe el mensaje a partir de la card y el diff, en la convención del proyecto, y el commitlint del proyecto lo comprueba. Nunca añade ficheros al área de preparación, mantiene los hooks, usa la identidad declarada con `kj identity set` (si no, la de git) y no sube nada. Si un hook cambia el diff revisado, kj deshace el commit y deja los cambios del hook preparados, para revisar de nuevo. Con `--cycle` (el ciclo lo lanza tras una aprobación), kj ejecuta después los tests de la card: mientras alguno falle lanza `kj code` para la siguiente entrega, y cuando pasan avisa de que sigue la pull request. Se para y te avisa cuando alguno falla y la pull request ya está abierta, o cuando no puede ejecutarlos. Cuando pasan, o la card no tiene, lanza `kj pr --card <id> --cycle`. |
| `kj pr --card <id>` | Abre la pull request de la card, o pone al día la que ya está abierta: trae la base al día (un commit que perdió su veredicto se revisa otra vez; si se rechaza, no sube nada y el coder recibe `kj code --card <id> --retry --range <sha>^..<sha>` para arreglarlo en un commit encima, y la siguiente vez ese commit se revisa junto con los commits que tiene encima, hasta la punta: si se aprueba, el veredicto de ese rango, que nace atado a sus dos commits, es el suyo; si se rechaza, el reintento recibe `--range <sha>^..<punta>`), sube la rama con la identidad del proyecto cuando cada commit de la base a la punta pasa por sí solo el escaneo de privacidad, también los que la rama ya tiene en origin (un dato que un commit añade y otro posterior quita también se publica; un hallazgo en un commit que origin ya tiene solo avisa, porque ya es público, y el push lleva entonces un lease sobre el sha leído), hace que el rol pr-writer escriba el título y el cuerpo (la plantilla del repo, en inglés, con la referencia de la card, sin atribución y con escaneo de privacidad) y publica los veredictos. Nunca mergea. En una pull request abierta contesta y resuelve cada hilo de revisión que su lado arregló en un commit aprobado. Los hilos que su lado da por ya arreglados (con el commit y el test que lo demuestran) o disputa van al reviewer, todos en una sola revisión: los que confirma se contestan y se resuelven, aquel cuyo comentario se sostiene vuelve a su lado con el motivo, y Solomon solo decide sobre un hilo tras 3 rondas de desacuerdo en él. Con `--cycle` (el ciclo lo lanza tras el commit) entrega cada hilo abierto al coder (`kj code --retry`) o al tester (`kj test --retry`), primero los del tester, con su fijación al repositorio de origin (`GH_HOST`, `GH_REPO`), para que en un clon de un fork esos pasos lean la pull request que leyó él, y se para y te avisa con un hilo entregado dos veces sin arreglo, disputado otra vez después de que Solomon fallara en contra, o que espera a una persona. Un lado que no puede arreglar un hilo con lo que tiene permitido tocar lo dice con su motivo y no cambia ningún fichero: el hilo pasa al otro lado con ese motivo y, cuando lo dicen los dos, Solomon decide si el hilo se sostiene. Si no se sostiene, kj contesta con su fallo y lo resuelve; si se sostiene, o no puede decidirlo, te espera con todos los motivos. Un hallazgo de seguridad siempre te espera. Un hilo sobre el tamaño de los commits lleva el tamaño de cada commit y sus límites. Una revisión que llega más tarde se atiende ejecutando otra vez `kj pr --card <id> --cycle`. |
| `kj handoff` | Lo que un gate le negó al agente, o lo que solo puede hacer el humano, registrado para que el humano lo ejecute por id: `add`, `list`, `show`, `done`, `wait`, `watch`. |
| `kj rag query "<q>"` | Búsqueda semántica sobre el proyecto (se refresca sola con el drift). |
| `kj brief <rol>` | Misión + invariantes + entregable de un rol. Sin rol → lista. |
| `kj review --staged` | Primero los pre-gates deterministas, en este orden: card primero, Steward, tamaño de PR, privacidad, tests con el código, policy, Sonar sobre los ficheros cambiados (BLOCKER/CRITICAL rechazan), RAG, mutación si está declarada, los ficheros de test del propio diff (cada uno desde su `package.json` o `pyproject.toml` más cercano, con el runner de la raíz si ese paquete no tiene), cooldown. El primer rechazo la termina sin modelo. Después la revisión cruzada: un diff mayor que un prompt del revisor se revisa entero, en lotes de ficheros completos, aprobado solo si lo está cada lote, y un fichero demasiado grande para un prompt rechaza el veredicto. Veredicto ligado al sha256 del diff y estampado con su workspace. Exit 0/1. |
| `kj worktree start\|list\|done <slug>` | Carriles de tarea aislados: worktree + rama `feat/<slug>` + bootstrap de dependencias; `start --base <rama>` saca el carril de `origin/<rama>` (por ejemplo, una rama de épica) y la guarda como base del carril para `pr-size`, `check` y la puerta de revisión; `done` desmonta un carril mergeado. `list --json` da los commits por delante de la base de cada carril y las cards que nombra su rama (por ID o referencia); `--prs` añade la PR de cada carril (una sola llamada a `gh`). El HU Board los muestra en cada card. |
| `kj review --check` | ¿Hay veredicto approved para el diff staged exacto? (Lo que ejecuta el hook.) |
| `kj review --range <a..b>` / `--lane <slug>` | Revisa un rango git en vez del diff staged / ejecuta el gate en ese carril desde cualquier directorio. Los dos extremos del rango se leen una sola vez, como los ids que nombran en ese momento, y el diff, cada gate y el veredicto usan esa misma lectura. Un `A..B` entre dos commits queda atado a ellos (un extremo que es un árbol se revisa sin atar); si va más allá del commit con el que empieza, el revisor ve también el diff propio de ese commit, después de que cada commit del rango pase por su cuenta el escaneo de privacidad (un valor que un commit añade y otro posterior quita no está en ningún diff que lea el gate de privacidad, pero ese diff propio lo llevaría: un hallazgo así para la revisión antes de que el revisor vea nada). Un rango que mergea la base de su pull request se juzga por lo que añade a mano: lo que esos merges traen de esa rama no se revisa otra vez. `--base <rama>` dice cuál es esa base cuando no es la configurada (`kj pr` pasa la suya): entonces juzgan el rango las reglas de revisión y el `sonar-project.properties` de esa rama, que el `origin` de tu clon debe tener, y la aprobación solo cuenta para una pull request a ella. Pide un `A..B` entre dos commits. |
| `kj review --publish-pr <n>` / `--verify-pr <n>` | Publica los veredictos de los commits de una PR en ella como una review de GitHub / el check de CI: cada commit de la PR aparece, con el hash de su diff, en la kj review que publicó un miembro, y la última review de ningún revisor pide cambios. |
| `kj review --third-party` | Revisa la PR de otro (`--range base...head`): solo revisor, sin los gates del trabajo propio y sin guardar veredicto (`--lens qa`, `--verifier`, `--reviewers`, `--json`). |
| `kj solomon --position "<por qué>"` | Arbitraje de tercera IA sobre un veredicto rechazado. Exit 0 approve / 1 reject. |
| `kj solomon --finding <id> --position "<por qué>"` | Arbitra un solo hallazgo del veredicto. Si lo aprueba, lo quita; el gate solo se abre cuando no queda ninguno. Un hallazgo de seguridad nunca se arbitra. |
| `kj agent run <agente> "<tarea>"` | Delega una tarea a otra IA e imprime su salida. |
| `kj report-issue --title "<t>"` | Reporta un bug de kj upstream, sanitizado. Nunca publica sin `--publish`. |

## Inspección (humano)

| Comando | Hace |
|---|---|
| `kj check` | Verifica el harness de calidad que instaló `kj harden` (gate de deriva). |
| `kj doctor` | Comprueba los requisitos del entorno y arregla lo que puede (`--check-only`, `--json`). |
| `kj report` | Resumen de la última sesión: presupuesto, iteraciones. |
| `kj board` | Dashboard del HU Board. No arranca si el tablero es externo (`state_backend: external`) o si `hu_board.enabled` es false, salvo con `--force`. |

## Agentes y revisión

| Comando | Hace |
|---|---|
| `kj code` | Hace que escriba la tarea el coder declarado en tu panel (`--agent`, `--card`, `--brief`, `--retry`). |
| `kj solomon` | Una tercera IA arbitra un veredicto de revisión rechazado (`--position`, `--finding`, `--range`). Cerebro, revisor y Solomon son tres IAs distintas. |
| `kj agent run <agente> <tarea>` | Delega una tarea a otro agente de IA e imprime su salida. Exit 0/1. |
| `kj scan` | Ejecuta un análisis de SonarQube. |
| `kj tournament` | Reparte la misma tarea entre N coders (`--coders`) en carriles aislados y recoge el diff, la suite y el log de cada carril. `--score`, `--judge` y `--crown` puntúan, ordenan y commitean al ganador a través del gate de revisión. `--design --card <id>`, en cambio, pide a dos diseñadores de solo lectura que propongan a ciegas y a un evaluador limpio que las compare; no se implementa nada. |

## Análisis

| Comando | Hace |
|---|---|
| `kj discover [tarea]` | Analiza una tarea en busca de huecos, ambigüedades e información que falta (`--mode gaps\|momtest\|wendel\|classify\|jtbd`). |
| `kj spec refine` | Propone una spec detallada, y sus tests e2e, a partir de una de alto nivel, para aceptarla antes del plan. Nunca sobrescribe la salida. |
| `kj onboard` | Analiza un código existente y produce un Architecture Brief. |
| `kj brief [rol]` | Muestra el método destilado de un rol: triage, planner, researcher, architect, tester, security, board o audit. Sin rol, los lista. |
| `kj plan` | Gestión de planes: `list`, `show`, `ready`, `validate`, `delete`, `share`, `unshare`, `add-hu`, `remove-hu`, `license`, `fix`, `migrate-result`. |

## Búsqueda / RAG

| Comando | Hace |
|---|---|
| `kj rag` | Búsqueda semántica sobre planes, briefs de onboarding y código del proyecto: `index`, `query`, `covers <fichero>`, `migrate`, `install-hooks`, `eval`, `mcp`. |
| `kj qmd query <texto>` | Búsqueda semántica sobre la wiki QMD del proyecto (`docs/`, `.reviews/`, `.karajan/plans/`); `--scope docs\|reviews\|plans`. |
| `kj watch start\|stop\|status` | Un demonio que reindexa el RAG a medida que cambian los ficheros (`--with-sources`, `--foreground`). |
| `kj doc index\|section` | Lee un fichero markdown por sus encabezados: `index` los lista, `section <fichero> <encabezado>` imprime una sección entera. |

## Calidad / auditoría

Para ver cómo usan esto los gates, [Gates](/docs/es/v4/gates/); para el modelo de reglas, [Gobierno](/docs/es/v4/governance/).

| Comando | Hace |
|---|---|
| `kj audit [tarea]` | Análisis de salud del código; nunca cambia tu código (cada ejecución se guarda en `.karajan/audit-history.db`). `--deterministic-only` no gasta tokens; `--security` es una pasada de seguridad que siempre ejecuta la pasada de IA sobre la dimensión de seguridad (gasta tokens y necesita un agente de auditoría instalado); `--sbom <fichero>` escribe el SBOM CycloneDX. |
| `kj check` | Verifica el harness de calidad que instaló `kj harden` (gate de deriva). |
| `kj mutate [ruta]` | Mutation testing acotado a tu diff (`--since`, `--max-survivors`): ¿cazan tus tests los mutantes de tu cambio? |
| `kj webperf <url>` | Análisis Lighthouse de una URL: Core Web Vitals y oportunidades (`--mobile`). |
| `kj sonar status\|start\|stop\|logs\|open` | Gestiona el contenedor de SonarQube. |
| `kj privacy scan [rutas...]` | Busca datos personales en ficheros, en el diff staged (`--staged`) o en un rango (`--range`), siempre enmascarados en la salida. Un acierto de la denylist sale con 1; el PII genérico avisa. |
| `kj release` | Ceremonia de release: `check`, `propose <versión>`, `status <issue>`, `ack <issue> ok\|hold\|include`, `verify <tag>` (el gate de CI). `kj release approve <issue>` es un acto humano: lo teclea una persona en su propia terminal; kj lo rechaza si viene de un agente. |
| `kj policy eval\|check\|grant\|report\|anchor\|add\|seal` | Política como código en `.karajan/policy.yml`. `eval` y `check` son deterministas (`--strict` sale con 2 en deny); `grant` da una excepción no de seguridad con caducidad; `add` traduce una regla hablada al vocabulario de la política y solo escribe con `--yes`; `anchor` sella el hash de cabeza del decision log; `report` resume el log y las concesiones; `seal` lo invoca el Sentinel. |
| `kj rules list\|eval\|test\|check\|compile\|decide\|review\|approve\|coverage` | Las reglas escritas en tus ficheros MD, compiladas en `.karajan/rules.yml`. `review` hace que otra IA revise una propuesta; `coverage` muestra el gate de cada regla. `kj rules approve` es un acto humano: lo teclea una persona en su propia terminal; kj lo rechaza si viene de un agente. |
| `kj rulesync adopt\|release <clave>` | El libro de propiedad de `.rulesync/`: `adopt` toma el contenido actual de una entrada como de kj, `release` te la entrega y kj deja de escribirla. |
| `kj claims check\|gate` | Cruza los datos que la IA afirma en un turno con las salidas de ese turno. Sale con 2 solo si un dato lo desmiente su propia fuente. |
| `kj continuation gate` | Lo invoca el hook de parada: el turno no termina mientras queden cards de la sesión, salvo por un motivo que kj pueda comprobar (`method_gates.continuation`: block, warn u off). |
| `kj steward sweep\|bench` | El Steward gobierna el estado del proyecto: `sweep` es un barrido de solo lectura de los invariantes y deja un informe versionado; `bench` corre un detector commit a commit sobre un rango. |
| `kj pr-size` | Líneas netas de código y de tests que añade la rama frente a su base, contadas por separado con el presupuesto de CI. Con `--limit` (código) o `--test-limit` (tests) además las juzga: cualquiera de las dos opciones activa el chequeo, la que falta toma su valor configurado (`method_gates.pr_size_max`, 200, y `method_gates.pr_test_size_max`, 400), y sale con 1 si se pasa cualquiera de los dos, diciendo cuál. Atómica significa un solo propósito: los tests tienen un presupuesto mayor, pero también con límite, porque un diff de tests enorme aún puede esconder un test debilitado. |
| `kj main-guard` | Audita un push a la rama protegida: merges sin sus checks requeridos, y la protección. Sale con 1 y un informe markdown. |
| `kj main-guard-except <pr>` | Un acto humano: lo teclea una persona en su propia terminal; kj lo rechaza si viene de un agente. Firma en el móvil una excepción para una PR mergeada sin sus checks requeridos (`--why`). La lee `kj main-guard`; `kj harden` no instala ningún workflow que lo ejecute. Mira [un sello en una pull request](/docs/es/guides/sentinel/#un-sello-en-una-pull-request). |
| `kj merge-gate` | Si un comando `gh pr merge` puede ejecutarse ahora: sale con 2, con el motivo, mientras los checks de la PR corren o están en rojo. |
| `kj gates [value <regla>\|set <regla> <valor>]` | Lista las reglas con las que kj gobierna, cada una ajustable con su valor y quién lo fijó; `value` imprime un valor resuelto (para los hooks); `set` cambia una ajustable: endurecerla es libre, aflojarla es un acto humano (lo teclea una persona en su propia terminal; kj lo rechaza si viene de un agente). Con `--from-contributing "<frase>"` el valor lo justifica esa frase exacta del CONTRIBUTING del proyecto, sin acto humano. Las reglas fijas no cambian nunca. |
| `kj hooks [set <paso> <comando>\|unset <paso>]` | Lista el comando que ejecuta cada paso de los hooks y de dónde viene; `set` fija uno, `unset` lo libera. `set` y `unset` son actos humanos: los teclea una persona en su propia terminal; kj los rechaza si vienen de un agente. Los hooks solo cambian tras `kj harden` y su sello. |

## Sesión / board

| Comando | Hace |
|---|---|
| `kj report` | Muestra el último informe de sesión (`--list`, `--session-id`, `--trace`, `--format`). |
| `kj board start\|stop\|status\|open\|cleanup` | El [HU Board](/docs/es/guides/hu-board/). Sin acción arranca un servidor persistente en segundo plano. |
| `kj hu add\|adopt\|tier\|move\|start\|list\|migrate\|backend` | Cards desde cualquier agente anfitrión. `start <id>` abre el carril y mueve la card a running; `adopt <número>` convierte una issue de GitHub en card; `backend github\|linear\|local` enciende el tablero. |
| `kj login linear\|logout linear` | Conecta esta máquina con Linear por el navegador con la app OAuth del equipo (`--client-id <client id>` guarda el id), o la desconecta. El token se queda en el home de Karajan. Mira [Linear como board de kj](/docs/es/guides/linear-board/). |
| `kj stage` | Abre el escenario 3D en vivo del proyecto: lo que hacen el Sentinel, `kj review` y el Ledger, mientras ocurre. |
| `kj adr add\|list` | Registros de decisiones de arquitectura en `.karajan/adrs/`, versionados en git. |
| `kj worktree start\|list\|note\|done\|prune\|hooks` | Carriles de tarea aislados. `note` deja una nota breve en un carril; `prune` retira los carriles demostrablemente abandonados (`--dry-run`); `hooks`, dentro de un carril, le da los hooks de git del checkout principal mientras aún no están commiteados (git ignora las copias, así que la card no lleva nada de ellas). |
| `kj sentinel status\|verify\|hook\|panel-check\|board-gate` | El [Sentinel](/docs/es/guides/sentinel/): el supervisor determinista del método, enganchado a los hooks del harness. `status` imprime los hechos de la sesión, `verify` comprueba los scripts del harness contra el kj instalado. |
| `kj identity show\|set\|enroll-phone\|phone-invite` | Con qué cuenta de gh y email de git se trabaja este clon. `kj identity enroll-phone` es un acto humano: lo teclea una persona en su propia terminal; kj lo rechaza si viene de un agente. |
| `kj security show\|max\|critical\|normal` | El nivel de seguridad del proyecto. `max` no necesita firma. `critical` y `normal` son actos humanos: los teclea una persona en su propia terminal; kj los rechaza si vienen de un agente. Con un móvil enrolado, los firma el móvil; sin ninguno, el nivel queda registrado sin firma y vuelve a valer `max` en cuanto se enrola un móvil. |
| `kj handoff add\|list\|show\|done\|wait\|watch` | Traspasos: `add` registra un comando denegado, o con `--why` una acción que solo puede hacer el humano; `wait <id>` bloquea hasta que se hace (exit 0) o vence el tiempo (exit 2); `watch` es la ventana de tareas del humano. |
| `kj link send\|inbox\|threads\|limits\|ceremony` | Enlace entre agentes: publica en `issue:<n>` o `pr:<n>`, o lee lo que ha llegado (a demanda, nunca empujado). `ceremony convene\|gather\|close` convoca una daily, refinement o retro, recoge lo dicho, o escribe su resultado como pull request y la cierra. |

## Infra / setup

| Comando | Hace |
|---|---|
| `kj install-tools` | Instala las herramientas que kj necesita (git, CLIs de agentes) y las de auditoría externas (semgrep, osv-scanner, lighthouse, docker, sonar) con tu gestor de paquetes (`--only`, `--yes`, `--dry-run`). |
| `kj ollama start\|stop\|status\|pull <modelo>` | Gestiona el contenedor del embedder del RAG (Ollama en Docker). |
| `kj skills` | Gestiona la caché de skills (`list`, `clear-cache`, `sync-addyosmani`, `list-addyosmani`) y el almacén `.karajan`: `search` (propio de kj, traduce primero una consulta que no está en inglés) y, a través de atril, `route`, `scan`, `install`, `remove`, `graph`, `enrich`, `config`. |
| `kj atril` | Ejecuta la CLI propia de atril sobre el almacén `.karajan`; todos los argumentos van a atril sin tocar. |
| `kj roles [show <rol>]` | Lista los roles del pipeline; `show <rol>` imprime las instrucciones de la plantilla de un rol. |
| `kj agents [list\|set <rol> <proveedor>]` | Lista o cambia el agente de IA de cada rol (`--local`, `--global`). |
| `kj account add\|list\|remove\|default\|use\|check\|pace\|rescue` | Cuentas de agentes: el login con el que corren los agentes de cada proveedor. Ver [Cuentas](/docs/es/v4/accounts/). |
| `kj env install` | Instala o refresca en AGENTS.md el playbook para agentes anfitrión, y los git hooks y el gate de veredictos (`--no-enforce` los omite). |
| `kj init` | Config, reglas de revisión y SonarQube. Se ejecuta una vez por proyecto. |
| `kj config` | Muestra la config actual (`--json`, `--edit`, `--check-secrets <fichero>`). |

## Mantenimiento

| Comando | Hace |
|---|---|
| `kj clean` | Recoge planes, sesiones y lotes de HU caducados. Es un simulacro salvo que pases `--yes`. |
| `kj sync` | Detecta deriva entre el código y el último plan. Solo lectura; `--apply` escribe el informe de vuelta en el Canvas. |
| `kj telemetry preview\|status` | Muestra exactamente qué envía la telemetría y si está activada. Nunca abre un socket. |
| `kj report-issue` | Reporta un bug o fricción de kj al repo público, sanitizado. Publicar exige `--publish`. |

## Retirados en la 5.0

`kj run`, `kj autorun`, `kj resume`, `kj standby`, `kj plan generate`, `kj status`, `kj undo`, `kj triage`, `kj researcher`, `kj architect` y `kj review "<tarea>"` movían el antiguo pipeline de subprocesos y se retiraron con él: responden con un aviso y no arrancan nada. Qué sustituye a cada uno: [Migrar a la 5.0](/docs/es/v4/migration/). Para CI y scripts, ver [Ejecuciones desatendidas](/docs/es/v4/headless/).

`kj advanced` lista los comandos por grupos, como arriba. El pipeline antiguo está documentado en el **archivo histórico V3** ([aquí](/docs/es/getting-started/introduction/)).
