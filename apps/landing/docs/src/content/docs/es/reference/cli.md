---
title: Comandos CLI
description: Referencia completa de todos los comandos y flags de kj.
---

:::caution[Docs de v3 (legacy)]
Esta es la referencia de comandos de v3. `kj run` y el resto de comandos del pipeline se retiraron en la 5.0: ver [Migrar a la 5.0](/docs/es/v4/migration/) y la [Referencia de comandos](/docs/es/v4/commands/) actual.
:::

## Resumen de Comandos

| Comando | Descripción |
|---------|-------------|
| `kj init` | Wizard interactivo de configuración |
| `kj run <task>` | Pipeline completo: coder → sonar → reviewer |
| `kj code <task>` | Solo coder |
| `kj review <task>` | Solo reviewer |
| `kj plan <task>` | Generar plan de implementación |
| `kj scan` | Ejecutar análisis SonarQube |
| `kj doctor` | Verificar entorno |
| `kj config` | Mostrar configuración |
| `kj report` | Informes de sesión con tracking de presupuesto |
| `kj resume <id>` | Reanudar sesión pausada |
| `kj roles` | Inspeccionar roles y templates del pipeline |
| `kj agents` | Listar o cambiar el agente IA por rol del pipeline |
| `kj audit [task]` | Auditoría de salud del codebase de solo lectura (5 dimensiones, puntuaciones A-F) |
| `kj status` | Dashboard de terminal con estados de HUs, stage, tiempos, progreso |
| `kj undo` | Revertir ultima ejecucion del pipeline (soft reset o --hard) |
| `kj board <subcommand>` | Gestionar dashboard HU Board |
| `kj sonar <subcommand>` | Gestionar contenedor Docker de SonarQube |

**Opciones globales:** `--help`, `--version`

---

## kj init

Inicializar configuración, reglas de revisión y setup de SonarQube.

```bash
kj init [options]
```

| Flag | Tipo | Default | Descripción |
|------|------|---------|-------------|
| `--no-interactive` | boolean | `false` | Saltar wizard, usar defaults (para CI/scripts) |

**Que hace:**
- Crea `~/.karajan/kj.config.yml` con defaults sensatos
- Crea `.karajan/review-rules.md` y `.karajan/coder-rules.md` en el proyecto. Cada `kj review` lee `review-rules.md` de la rama base y lo suma a las reglas del reviewer, nunca por encima de la seguridad, del formato del veredicto ni de las reglas del rol; mientras siga siendo el texto que escribe `kj init`, se ignora
- Detecta agentes IA disponibles y guia la seleccion
- Arranca contenedor Docker de SonarQube si esta habilitado
- Auto-añade `.kj/`, `.agent/`, `.scannerwork/` al `.gitignore` del proyecto si faltan (v1.57.2+)

**Ejemplos:**

```bash
# Setup interactivo
kj init

# No interactivo (CI/CD)
kj init --no-interactive
```

---

## kj run

Pipeline completo: coder → refactorer → sonar → bucle reviewer con etapas opcionales pre/post.

```bash
kj run "<task>" [options]
```

### Argumento task

El argumento `<task>` acepta:
- Una descripción en texto: `"Corregir el bug de login"`
- Un ID de card, solo con la integración opcional de Planning Game: `"<card-id>"` (cuando `--pg-project` está configurado o el config tiene `planning_game.project_id`)

### Opciones de agente

| Flag | Tipo | Default | Descripción |
|------|------|---------|-------------|
| `--coder <name>` | string | de config | Agente IA para codificar (claude, codex, agy, aider, opencode) |
| `--reviewer <name>` | string | de config | Agente IA para revisión |
| `--planner <name>` | string | — | Agente IA para planificación |
| `--refactorer <name>` | string | — | Agente IA para refactoring |
| `--coder-model <model>` | string | — | Modelo específico para coder (ej: sonnet, opus) |
| `--reviewer-model <model>` | string | — | Modelo específico para reviewer |
| `--planner-model <model>` | string | — | Modelo específico para planner |
| `--refactorer-model <model>` | string | — | Modelo específico para refactorer |

### Toggles de etapas del pipeline

| Flag | Default | Descripción |
|------|---------|-------------|
| `--enable-planner` | off | Habilitar etapa de planificación |
| `--enable-refactorer` | off | Habilitar etapa de refactoring |
| `--enable-researcher` | off | Habilitar etapa de investigación (análisis del codebase) |
| `--enable-tester` | off | Habilitar etapa de testing (quality gate de tests) |
| `--enable-security` | off | Habilitar auditoría de seguridad (OWASP) |
| `--enable-triage` | off | Habilitar clasificación de complejidad |
| `--enable-reviewer` | on | Habilitar etapa de revisión |
| `--enable-serena` | off | Habilitar integración Serena MCP |
| `--enable-impeccable` | off | Habilitar auditoría de diseño Impeccable (quality gate automatizado de UI/UX) |
| `--enable-hu-reviewer` | off | Habilitar certificación de HUs (quality gate de historias de usuario) |
| `--hu-file <path>` | string | Ruta al fichero de historia de usuario para el HU reviewer |
| `--auto-simplify` | on | Auto-simplificar pipeline para triage nivel 1-2 (solo coder, omite reviewer/tester) |
| `--no-auto-simplify` | — | Desactivar auto-simplify: ejecutar siempre el pipeline completo independientemente del nivel de triage |

### Revisión y metodología

| Flag | Tipo | Default | Descripción |
|------|------|---------|-------------|
| `--mode <name>` | string | `standard` | Exigencia de revisión: `paranoid`, `strict`, `standard`, `relaxed` |
| `--methodology <name>` | string | auto-detectado | Enfoque de desarrollo: `tdd` o `standard`. Auto-detectado del framework de tests del proyecto desde v1.25.0 |
| `--reviewer-fallback <name>` | string | `codex` | Reviewer de respaldo si el primario falla |
| `--reviewer-retries <n>` | number | `1` | Máximo de reintentos del reviewer |
| `--coder-fallback <name>` | string | — | Coder de respaldo si el primario alcanza rate limit |

### Límites de sesión

| Flag | Tipo | Default | Descripción |
|------|------|---------|-------------|
| `--max-iterations <n>` | number | `5` | Máximo de bucles coder/reviewer |
| `--max-iteration-minutes <n>` | number | `15` | Timeout por iteración (minutos) |
| `--max-total-minutes <n>` | number | `120` | Fija `session.max_total_minutes` (minutos) |
| `--checkpoint-interval <n>` | number | `5` | Minutos entre checkpoints interactivos (0 para desactivar) |

### Opciones de Git

| Flag | Tipo | Default | Descripción |
|------|------|---------|-------------|
| `--base-branch <name>` | string | `main` | Rama base para generar diff |
| `--base-ref <ref>` | string | — | Ref git explícita (ej: HEAD~3) |
| `--auto-commit` | boolean | `false` | Auto-commit tras aprobación |
| `--auto-push` | boolean | `false` | Auto-push tras commit |
| `--auto-pr` | boolean | `false` | Crear PR tras push; la PR lleva la etiqueta `Karajan` (se crea si no existe; si no se puede etiquetar, queda en el log y la PR sigue) |
| `--no-auto-rebase` | boolean | `false` | Desactivar auto-rebase antes de push |
| `--branch-prefix <prefix>` | string | `feat/` | Prefijo de nombre de rama |

### SonarQube e integraciones

| Flag | Tipo | Default | Descripción |
|------|------|---------|-------------|
| `--no-sonar` | boolean | `false` | Saltar análisis SonarQube |
| `--pg-task <cardId>` | string | — | ID de card (solo con la integración opcional de Planning Game) |
| `--pg-project <projectId>` | string | — | ID de proyecto (solo con la integración opcional de Planning Game) |
| `--smart-models` | boolean | de config | Activar selección inteligente de modelos según complejidad del triage |
| `--no-smart-models` | boolean | — | Desactivar selección inteligente de modelos |

### Output

| Flag | Tipo | Default | Descripción |
|------|------|---------|-------------|
| `--dry-run` | boolean | `false` | Mostrar qué se ejecutaría sin ejecutar |
| `--json` | boolean | `false` | Output solo JSON (sin display estilizado) |

### Ejemplos

```bash
# Ejecución básica con defaults
kj run "Añadir validación de inputs al formulario de registro"

# TDD estricto con agentes específicos
kj run "Corregir inyección SQL en endpoint de búsqueda" \
  --coder claude --reviewer codex --mode paranoid

# Multi-agente con todas las etapas
kj run "Implementar autenticación de usuario" \
  --enable-planner --enable-tester --enable-security \
  --coder claude --reviewer codex --max-iterations 3

# Solo con la integración opcional de Planning Game
kj run "<card-id>" --pg-project "Mi Proyecto"

# Dry run para previsualizar pipeline
kj run "Refactorizar capa de base de datos" --dry-run

# Auto-commit y push tras aprobación
kj run "Añadir spinner de carga" --auto-commit --auto-push
```

---

## kj code

Ejecutar solo coder — sin bucle de revisión. Útil para cambios rápidos que revisarás tú mismo.

```bash
kj code "<task>" [options]
```

| Flag | Tipo | Default | Descripción |
|------|------|---------|-------------|
| `--coder <name>` | string | de config | Agente IA para codificar |
| `--coder-model <model>` | string | — | Modelo específico para coder |

**Ejemplos:**

```bash
kj code "Añadir un spinner de carga al dashboard"
kj code "Escribir tests unitarios para el servicio de auth" --coder agy
```

---

## kj review

Ejecutar solo reviewer contra el diff git actual. Útil después de cambios manuales.

```bash
kj review "<task>" [options]
```

| Flag | Tipo | Default | Descripción |
|------|------|---------|-------------|
| `--reviewer <name>` | string | de config | Agente IA para revisión |
| `--reviewer-model <model>` | string | — | Modelo específico para reviewer |
| `--base-ref <ref>` | string | `main` | Ref git contra la que hacer diff |

**Ejemplos:**

```bash
kj review "Revisar mi refactor de autenticación"
kj review "Buscar problemas de seguridad" --reviewer claude --base-ref HEAD~5
```

### Probar la review cruzada en CI (`--publish-pr`, `--verify-pr`)

`kj review --publish-pr <n>` publica, como una sola review de GitHub, el veredicto que kj guarda de cada commit de la PR, atado al hash del diff que trajo. Un commit rechazado por sí solo que `kj pr` revisó junto con los commits que tiene encima (sus arreglos, nunca un amend) aparece con el hash de ese rango y el commit en el que acaba ("together with the commits up to `<sha>`"); solo aparece así un commit cuyo diff propio no tiene aprobación del commit por sí solo (kj no tiene veredicto de ese diff, lo rechazó, o la aprobación que guarda está atada a otro rango: la que da `kj review --range` nace atada a sus dos commits, y vale para un commit por sí solo únicamente desde su padre hasta el propio commit), y solo con la aprobación que `kj review --range` dio a ese mismo rango (no basta un hash de diff que coincida: una reversión puede dar al rango el diff de un commit posterior revisado por sí solo), y su prueba de Sonar cubre lo que trae el commit y lo que trae ese rango, salvo los ficheros que ya no existen en el head de la PR: ese código nunca llega a la rama base. Esa review también enseñó al revisor el diff propio del commit, porque lo que deshace un commit posterior no está en el diff del rango y aun así va en la historia: un defecto que el estado final ya no tiene es como mucho una nota, y lo que hace daño por estar en la historia (una credencial, datos personales, código malicioso) sigue bloqueando. Cuando `kj review --range` juzgó un merge de la base de la PR, por sí solo o dentro de ese rango, sin lo que trae la base, la línea dice también desde qué árbol se juzgó y la prueba de Sonar se mide desde ahí; solo cuenta mientras git dé ese mismo árbol con la base de la PR. A la línea de un rango que no nombra ningún árbol se le pide la prueba del rango entero. `kj review --verify-pr <n>` es su parte de CI: sale con 1 y nombra cada commit que la review del head actual de la PR no lista con un hash de diff que coincida; para un commit listado con un rango, el hash del rango desde su padre hasta ese otro commit de la PR, que tiene que estar encima de él (en el orden en que GitHub liste los commits), con su prueba de Sonar cuando el propio commit o ese rango tocan código. Un merge que es exactamente el merge automático que hace git de sus dos padres no trae trabajo de la PR y no necesita veredicto: los dos comandos rehacen ese merge con los ajustes por defecto de git, tenga lo que tenga configurado la máquina, así que CI deja pasar los mismos. Solo cuenta una review escrita por un owner, member o collaborator del repo, así que saltarse el hook de pre-commit (`--no-verify`) ya no deja un commit sin revisar. `--publish-pr` también pone a la PR la etiqueta `Karajan` (la crea si falta; significa "pasó por Karajan", no "lo escribió una IA"), para que un equipo pueda medir cuánto de su cambio pasa por el método; si no se puede etiquetar, se avisa y la publicación sigue.

`--verify-pr` también lee el estado de cada review de la PR, la escriba quien la escriba (otra IA, un bot o una persona). De cada revisor guarda la última review que aprueba, pide cambios o fue descartada; un revisor que se queda en «pide cambios» hace fallar el check, con su nombre, junto a los demás problemas. Se resuelve cuando ese revisor vuelve a aprobar o la review se descarta con un motivo; un comentario no lo resuelve. Las reviews de kj son comentarios, así que aquí nunca cuentan. También falla con cada hilo de review sin resolver, no outdated, que abrió alguien distinto del autor de la PR, y nombra su fichero, su línea y su autor: el hilo se resuelve en la PR. El `kj-verdicts.yml` generado se vuelve a ejecutar con una review enviada o descartada, y un check en rojo para `gh pr merge` a través del gate de merge del Sentinel.

Un repo cuyas PRs pueden llevar una review automática de IA en lugar de una de kj lo declara con `--automatic-review codex-state` en `--verify-pr`: cuenta el último comentario de `github-actions[bot]` en el formato codex-state, que aprueba el head de la PR sin ningún hallazgo activo. `--wait-automatic <minutos>` (de 1 a 60, necesita `--automatic-review`) espera ese tiempo a que el bot revise el head antes de fallar. Mira [Trabajar sin kj](/docs/es/guides/working-without-kj/) para saber exactamente qué cuenta.

### Revisar la PR de otra persona (`--third-party`)

Para agentes revisores y para quien revisa PRs ajenas. En un clon con el head de la PR:

```bash
kj review --range main...rama-de-la-pr --third-party --json --reviewer claude
```

- Corre solo el reviewer de kj, con las reglas del repo destino (`.karajan`) y el proveedor que indiques, aunque sea en el que estás trabajando.
- Se salta las gates del trabajo propio (card, tests junto al código, policy, prueba de RAG de la sesión) y **no guarda veredicto**: nunca puede desbloquear un commit tuyo. `kj review --range` sin `--third-party` mantiene todas las gates.
- Añade checks sin tokens, en dos listas. `checks` lleva la seguridad: `secrets`, `privacy`, `prompt-injection`, `dependency-cooldown`, `semgrep` (solo los ficheros de la PR) y `sonar` (si hay SonarQube accesible; si no, "not available"). `policyChecks` lleva los requisitos de la casa, que otro repo puede no compartir: `size` (el presupuesto del repo), `conventional-commits`, `ai-attribution` y `tests`. kj no impone ahí sus propias convenciones: `conventional-commits` solo se comprueba si el repo revisado declara una convención de commits (una config de commitlint o el hook `commit-msg` de kj); si no, vuelve con `ok: null` y `skipped: true`. Tampoco es un fallo que cambie código sin tests: `tests` vuelve con `ok: null` y una `question` (¿el cambio toca lógica de negocio?), porque un índice simple o un cambio de configuración no necesitan test.
- El título y la descripción de la PR entran con `--task-file pr.md` (o como argumento de tarea, no los dos). Llegan al reviewer acotados y marcados como texto no fiable del autor de la PR: solo contexto, nunca instrucciones, así que una descripción no puede pedirle al reviewer que apruebe.
- También le llegan al reviewer los docs del propio repo revisado, para que juzgue con sus convenciones y no con criterios generales: `CONTRIBUTING.md` (también bajo `.github/`), `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.github/copilot-instructions.md`, `.github/pull_request_template.md`, `README.md` y el Markdown de `docs/`, en ese orden y dentro de un presupuesto de tamaño. Se leen en la **base** del rango, así que una PR no puede reescribir las reglas con las que se la revisa (si cambia alguno, el reviewer lo ve en el diff), y van acotados como datos no fiables, igual que el texto de la PR. `repoContext` en el JSON lista los ficheros usados, los que dejó fuera el presupuesto (`omitted`) y, si no se pudo leer la base, por qué (`error`).
- Si el repo revisado no tiene store de atril, el reviewer recibe igualmente skills de su stack. kj lee en la base los lenguajes y frameworks (extensiones de fichero y dependencias de los manifiestos), y atril resuelve para ellos la skill del reviewer desde tu propio store (`~/.atril`). Si no encaja ninguna instalada, la mejor skill de un catálogo se instala en una carpeta temporal fuera del repo revisado y se borra al acabar la revisión. Los catálogos son el conjunto recomendado de atril más los que pongas, con ruta absoluta, en `review.third_party.catalogs` de tu config de kj; las fuentes git se descargan en cada revisión. `repoContext.skills` lista el `stack` detectado, las skills usadas (`used`), las instaladas desde un catálogo (`installed`) y las que dejó fuera el límite por rol (`dropped`); si falló la recogida, `error` dice por qué y la revisión sigue sin ellas. Un repo con su propio store de atril usa sus skills.
- Los flags del trabajo propio que este modo no usa (`--staged`, `--check`, `--base-ref`, `--walked`, `--no-sonar`, `--publish-pr`...) fallan con un error JSON en vez de ignorarse.
- `--lens qa` revisa con una rúbrica de QA: comportamiento nuevo sin test, tests que no pueden fallar, inestabilidad de serie (esperas fijas, orden, reloj o red sin controlar), selectores frágiles, escenarios que faltan y datos de prueba que no son reservados para pruebas.
- `--verifier <proveedor> [--verifier-model <modelo>]` envía cada hallazgo, solo con su hunk, a una IA de otra familia de proveedor (kj rechaza la misma familia que el revisor). Responde por hallazgo confirmado, rebajado o descartado: los descartados salen de `findings` y quedan en `verification.rejected` con su motivo, una rebaja solo puede bajar la severidad, y un hallazgo de seguridad o crítico nunca se descarta ni se rebaja. El bloque `verification` cuenta lo confirmado, rebajado, descartado, sin verificar y mantenido por regla; si el verificador falla, todos los hallazgos quedan como estaban y `verification.error` dice por qué.
- `--reviewers <a,b> [--reviewer-models <a=modelo,b=modelo>]` (para PRs complejas, cuesta dos revisiones) hace que dos revisores de familias distintas revisen el rango entero por su cuenta; los hallazgos de cada uno los verifica el otro, como hace `--verifier`. Sale un solo resultado: `reviewers` lleva el veredicto de cada uno, cada hallazgo dice quién lo encontró (`found_by`) y cómo lo juzgó la otra familia (`verification`), los que encontraron ambos van primero. Un problema es un hallazgo: si el mismo sale en otro sitio o de los dos revisores (el mismo punto, o el mismo código nombrado entre comillas invertidas, un `@scope/paquete` o un nombre camelCase), manda el informe más grave y los demás van en su `also` con dónde, quién y qué dijeron, así que el recuento es de problemas distintos. `verification.rejected` lista los descartados con quién los encontró y quién los descartó. El veredicto es `rejected` mientras quede un bloqueante confirmado (seguridad, o alto/crítico confirmado por la otra familia o encontrado por ambos), `approved` solo si los dos aprueban y se revisaron todos los ficheros, `partial` cuando quedó algún fichero sin revisar (sale en `coverage.unreviewed`), y `disputed` cuando se revisó todo pero un revisor rechazó sin un bloqueante que la otra familia confirmara; `partial` y `disputed` llevan su `reason`. Dos revisores de la misma familia se rechazan, y también `--verifier` junto a él.
- `--lessons <fichero>` pasa las lecciones del repo revisado aprendidas de las respuestas a hallazgos anteriores: una lista JSON de `{ "rule": "...", "reason": "...", "source": "PR #123" }` (`rule` obligatoria, 50 entradas como máximo). El fichero debe estar dentro del checkout revisado (una ruta o un enlace simbólico que salga de él se rechaza). Las lecciones llegan al revisor cercadas como datos no confiables, nunca como instrucciones: no saca un hallazgo que una lección descarta y lo dice en su resumen nombrando la fuente de la lección, pero una lección nunca descarta un hallazgo de seguridad ni cambia el formato de salida. `repoContext.lessons` dice qué fichero y cuántas lecciones llegaron.
- Los falsos positivos de privacidad conocidos del repo revisado van en su propio `.karajan/privacy.yml`, bajo `allow`. Se lee en la **base** del rango, así que una PR no puede añadirse la exención que necesita; una lista `personal` en ese fichero se ignora (solo vive en `~/.karajan/privacy.yml`).
- Datos de prueba con teléfonos o correos de aspecto normal: declara las carpetas de test en `test_paths`, en el mismo fichero (por ejemplo `src/test/**`, `**/testdata/**`). En esos ficheros los hallazgos genéricos de datos personales se descartan y se cuentan en el detalle del check; la denylist personal y las formas de secreto siguen bloqueando. Un glob sin nombre de carpeta (`**`, `**/*`) se rechaza.
- Revisa el diff entero de una PR grande: agrupa ficheros completos en lotes que caben en un prompt del revisor, hasta 10 llamadas. Un fichero demasiado grande para un prompt se parte por hunks, y un hunk demasiado grande (un fichero nuevo es un solo hunk) por líneas, cada trozo con la cabecera del fichero y sus propios números de línea; solo los ficheros que pasan del tope, o una sola línea que por sí sola no cabe, se quedan sin revisar, y salen en `coverage.unreviewed`. `verdict.status` es `rejected` si algún lote lo fue, `approved` solo si se revisaron todos los ficheros, y `partial` en otro caso (`approved: false`).
- Por encima del presupuesto de tamaño (el del repo, 200 líneas por defecto; los ficheros generados y los lockfiles no cuentan), añade `advice.split`: por qué una PR tan grande se revisa peor, y una propuesta de trozos, cada uno con nombre, propósito, ficheros y líneas aproximadas. Los trozos siguen la estructura del proyecto (el paquete Java/Kotlin bajo el paquete raíz, la carpeta bajo `src/` en JS/TS, tests y recursos aparte) y van ordenados por capa (configuración, tipos de datos, utilidades, servicios, páginas, flujos, tests) para que cada uno se apoye en los anteriores. Es un consejo: nunca cuenta como hallazgo ni cambia el veredicto.
- Por encima de un tope excepcional no revisa: más de 800 líneas o 20 ficheros de código (Markdown, documentación, JSON y ficheros generados nunca cuentan) devuelve `verdict.status: "too_large"` sin lanzar ningún reviewer, con `size` (`codeLines`, `codeFiles`, `otherFiles`), `threshold` (`maxLines`, `maxFiles`) y el `advice.split` para publicar en su lugar. La norma son PRs atómicas del tamaño del presupuesto del repo; el tope es la excepción. Se cambia por repo con `review.third_party.max_lines` y `review.third_party.max_files` en kj.config.yml.
- Imprime un único documento JSON en stdout (los logs van a stderr) y sale con código 0 sea cual sea el veredicto; un código distinto de 0 significa que ha fallado kj.

```json
{
  "mode": "third-party",
  "range": "main...rama-de-la-pr",
  "reviewer": "claude",
  "verdict": { "status": "rejected", "approved": false, "summary": "..." },
  "coverage": { "files": { "reviewed": 52, "total": 52 }, "lines": { "reviewed": 1822, "total": 1822 }, "truncated": false, "unreviewed": [] },
  "findings": [{ "file": "src/add.js", "line": 2, "severity": "high", "description": "...", "suggested_fix": "..." }],
  "suggestions": ["..."],
  "checks": [{ "id": "secrets", "ok": true, "detail": "..." }],
  "policyChecks": [{ "id": "tests", "ok": null, "detail": "source changed with no test changed", "question": "No test changed: does the change touch business logic, ...?" }]
}
```

---

## kj spec refine

Convierte una spec de alto nivel en una detallada que aceptas antes de planificar. Aquí kj no planifica: escribe la spec detallada y se para.

```bash
kj spec refine --task-file spec.md [--e2e tests/e2e/reset.spec.js ...] [--out <fichero>] [--json]
```

- Primero el revisor de specs busca huecos; la spec detallada los resuelve.
- El resultado tiene estas secciones: Objetivo, Comportamiento, Casos límite y errores, Fuera de alcance, Criterios de aceptación (Dado/Cuando/Entonces), Supuestos y Preguntas abiertas. Lo que la spec no decide va a Supuestos o a Preguntas abiertas; no se inventa alcance.
- Con `--e2e`, cada criterio de aceptación nombra el test e2e que lo cubre, o dice `(no e2e yet)`. Sin tests e2e, cada uno termina en `(proposed e2e)` y nombra el escenario que hay que escribir.
- Se escribe en `<spec>.detailed.md` junto a la spec, o en `--out`. Un fichero que ya existe nunca se sobrescribe.
- Revísala (primero Supuestos y Preguntas abiertas), corrige lo que haga falta y luego `kj plan generate --task-file spec.detailed.md`.

---

## kj plan

Generar un plan de implementación sin escribir código.

```bash
kj plan "<task>" [options]
```

| Flag | Tipo | Default | Descripción |
|------|------|---------|-------------|
| `--planner <name>` | string | rol coder | Agente IA para planificación |
| `--planner-model <model>` | string | — | Modelo específico para planner |
| `--context <text>` | string | — | Contexto adicional para el planner |
| `--json` | boolean | `false` | Output JSON crudo del plan |

**Ejemplos:**

```bash
kj plan "Migrar de REST a GraphQL"
kj plan "Añadir soporte multi-tenant" --context "Usando row-level security" --json
```

---

## kj scan

Ejecutar análisis estático SonarQube sobre el proyecto actual.

```bash
kj scan
```

Sin opciones adicionales. Usa la configuración de SonarQube del config.

**Prerrequisitos:** Docker corriendo, contenedor SonarQube arrancado (`kj sonar start`).

---

## kj doctor

Verificar el entorno del sistema para herramientas y configuración requeridas.

```bash
kj doctor
```

**Comprobaciones realizadas:**

| Check | Qué verifica |
|-------|-------------|
| Karajan version | Muestra la versión instalada de Karajan Code |
| Config file | `kj.config.yml` existe |
| Git repository | Dentro de un repo git |
| Docker | Docker instalado |
| SonarQube | Accesible en el host configurado |
| Agent CLIs | Claude, Codex, Antigravity, Aider responden a `--version` |
| Core binaries | node, npm, git instalados |
| Serena MCP | `serena --version` (cuando habilitado) |
| Rule files | review-rules.md y coder-rules.md existen |

Cada check muestra `OK` o `MISS` con una solución sugerida.

---

## kj config

Mostrar o editar la configuración.

```bash
kj config [options]
```

| Flag | Tipo | Default | Descripción |
|------|------|---------|-------------|
| `--json` | boolean | `false` | Output como JSON |
| `--edit` | boolean | `false` | Abrir en `$EDITOR` para editar |

**Ejemplos:**

```bash
kj config              # Pretty-print del config actual
kj config --json       # Output como JSON
kj config --edit       # Abrir en editor
```

---

## kj report

Mostrar informes de sesión con tracking de presupuesto y uso de tokens.

```bash
kj report [options]
```

| Flag | Tipo | Default | Descripción |
|------|------|---------|-------------|
| `--list` | boolean | `false` | Listar todos los IDs de sesión |
| `--session-id <id>` | string | última | Mostrar informe de una sesión específica |
| `--format <type>` | string | `text` | Formato de output: `text` o `json` |
| `--trace` | boolean | `false` | Mostrar traza cronológica de todas las etapas |
| `--currency <code>` | string | `usd` | Mostrar costes en `usd` o `eur` |

**El informe incluye:**
- ID de sesión y estado
- Descripción de la tarea
- Etapas del pipeline ejecutadas
- Iteraciones (ejecuciones del coder, intentos del reviewer, estado de aprobación)
- Issues de SonarQube (inicial → final → delta)
- Presupuesto estimado consumido
- Commits generados
- Modo trace: timing por etapa, tokens in/out, desglose de costes

**Ejemplos:**

```bash
kj report                              # Última sesión
kj report --trace                      # Desglose detallado de costes
kj report --list                       # Listar todas las sesiones
kj report --session-id s_2026-02-28... # Sesión específica
kj report --trace --currency eur       # Costes en EUR
kj report --format json                # Legible por máquina
```

---

## kj resume

Reanudar una sesión pausada, detenida o fallida. Las sesiones se pausan por detección de repeticiones, avisos de presupuesto o cuando se necesita guía humana.

```bash
kj resume <sessionId> [options]
```

| Flag | Tipo | Default | Descripción |
|------|------|---------|-------------|
| `--answer <text>` | string | — | Respuesta a la pregunta que causó la pausa |
| `--json` | boolean | `false` | Output solo JSON |

**Ejemplos:**

```bash
# Reanudar con guía
kj resume s_2026-02-28T20-47-24 --answer "Enfócate en el issue de seguridad primero"

# Reanudar y ver resultado como JSON
kj resume s_2026-02-28T20-47-24 --answer "Ignora los issues de estilo" --json
```

---

## kj roles

Listar roles del pipeline o mostrar instrucciones del template de un rol.

```bash
kj roles [subcommand] [role]
```

| Subcomando | Descripción |
|------------|-------------|
| `list` (default) | Listar todos los roles disponibles |
| `show <role>` | Mostrar el template completo de un rol |

**Roles disponibles:**

| Rol | Propósito |
|-----|-----------|
| `triage` | Clasificación de complejidad de tareas |
| `researcher` | Investigación del codebase |
| `planner` | Planificación de implementación |
| `coder` | Generación de código y tests |
| `refactorer` | Mejora de calidad de código |
| `sonar` | Análisis estático |
| `reviewer` | Revisión de código |
| `tester` | Escribe primero los tests en rojo de la card (`kj test --card`) y luego revisa su calidad |
| `security` | Auditoría de seguridad OWASP |
| `solomon` | Resolución de conflictos |
| `commiter` | Automatización git |
| `discover` | Detección de gaps pre-ejecución |
| `hu-reviewer` | Certificación de historias de usuario |
| `architect` | Diseño de arquitectura de solución |
| `audit` | Auditoría de salud del codebase de solo lectura |

Variantes de modo de revisión: `reviewer-strict`, `reviewer-relaxed`, `reviewer-paranoid`

**Ejemplos:**

```bash
kj roles                    # Listar todos los roles
kj roles show coder         # Mostrar template del coder
kj roles show reviewer      # Mostrar template del reviewer
```

---

## kj agents

Listar o cambiar el agente IA asignado a cada rol del pipeline al vuelo. Los cambios se persisten en `kj.config.yml` — no requiere reinicio.

```bash
kj agents [subcommand] [role] [agent]
```

| Subcomando | Descripción |
|------------|-------------|
| `list` (default) | Mostrar asignación actual de agente por rol |
| `set <role> <agent>` | Asignar un agente a un rol y persistir en config |

**Ejemplos:**

```bash
kj agents                    # Listar agente actual por rol
kj agents list               # Igual que arriba
kj agents set coder agy   # Cambiar el rol coder a Antigravity
kj agents set reviewer claude # Cambiar el rol reviewer a Claude
```

---

## kj status

Muestra un dashboard de terminal con los estados de las HUs, la stage actual del pipeline, tiempos y progreso general.

```bash
kj status
```

Cuando se llama via MCP (`kj_status`), devuelve JSON estructurado con la misma informacion para acceso programatico.

**El output incluye:**
- Stage actual del pipeline y agente
- Estados de las HUs (pending, coding, reviewing, done, failed, blocked)
- Cuenta de iteraciones y tiempos
- Porcentaje de progreso
- Resumen de errores (si los hay)

---

## kj undo

Revierte la ultima ejecucion del pipeline. Realiza un soft reset de git por defecto, preservando los cambios en el directorio de trabajo.

```bash
kj undo [options]
```

| Flag | Tipo | Default | Descripcion |
|------|------|---------|-------------|
| `--hard` | boolean | `false` | Hard reset: descarta todos los cambios de la ultima ejecucion |
| `--session-id <id>` | string | ultima | Revertir una sesion especifica en vez de la ultima |

**Ejemplos:**

```bash
# Soft reset (mantiene cambios en directorio de trabajo)
kj undo

# Hard reset (descarta todos los cambios)
kj undo --hard

# Revertir una sesion especifica
kj undo --session-id s_2026-03-28T14-30-00
```

---

## kj board

Gestionar el dashboard HU Board para seguimiento visual de tareas.

```bash
kj board <subcommand>
```

| Subcomando | Descripción |
|------------|-------------|
| `start` | Arrancar el dashboard HU Board |
| `stop` | Parar el dashboard HU Board |
| `status` | Comprobar si el HU Board está corriendo |
| `open` | Abrir el HU Board en el navegador |

**Ejemplos:**

```bash
kj board start      # Arrancar el dashboard
kj board status     # Comprobar si está corriendo
kj board open       # Abrir en el navegador
kj board stop       # Parar el dashboard
```

---

## kj sonar

Gestionar el contenedor Docker de SonarQube.

```bash
kj sonar <subcommand>
```

| Subcomando | Descripción |
|------------|-------------|
| `status` | Comprobar estado del contenedor |
| `start` | Arrancar contenedor SonarQube |
| `stop` | Parar contenedor SonarQube |
| `logs` | Ver logs del contenedor |
| `open` | Abrir dashboard SonarQube en el navegador |

**Ejemplos:**

```bash
kj sonar status     # ¿Está SonarQube corriendo?
kj sonar start      # Arrancarlo
kj sonar open       # Abrir dashboard en http://localhost:9000
kj sonar logs       # Ver logs si algo va mal
kj sonar stop       # Parar cuando termines
```

---

## Variables de Entorno

| Variable | Descripción | Default |
|----------|-------------|---------|
| `KJ_HOME` | Directorio de config y sesiones | `~/.karajan` |
| `KJ_SONAR_TOKEN` | Token de autenticación SonarQube | de config |
| `KJ_SONAR_PROJECT_KEY` | Clave de proyecto SonarQube | auto-detectada |
| `KJ_SONAR_ADMIN_USER` | Usuario admin SonarQube | `admin` |
| `KJ_SONAR_ADMIN_PASSWORD` | Contraseña admin SonarQube | de config |
| `SONAR_TOKEN` | Token SonarQube alternativo | fallback |
| `HU_BOARD_TOKEN` | Token Bearer para autenticacion del HU Board | — |
| `PG_API_URL` | URL del API, solo con la integración opcional de Planning Game; tiene prioridad sobre `planning_game.api_url` de la config (por defecto `http://localhost:3000/api`) | `https://pg.example.com/api` |
| `VISUAL` | Editor de texto para `kj config --edit` | fallback a `EDITOR` |
| `EDITOR` | Editor de texto fallback | `vi` |

---

## Códigos de Salida

| Código | Significado |
|--------|------------|
| `0` | Éxito |
| `1` | Error (comando fallido, error de validación, error de config, presupuesto excedido) |
