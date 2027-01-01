# Primeros pasos con Karajan Code

## Requisitos previos

- Node.js ≥ 22.22 (Karajan v3.0.0 elimina soporte de Node 20 — ver CHANGELOG para notas de migración)
- Git
- Al menos una CLI de IA instalada: `claude`, `codex`, `gemini`, `aider` u `opencode`
- (Opcional) Docker para SonarQube local
- RTK + Squeezr (eficiencia de tokens) — `kj init` los instala automáticamente. Para no usarlos, `--no-rtk` / `--no-squeezr`.
- QMD (wiki semántica por proyecto) — `kj init` registra `docs/`, `.reviews/` y `.karajan/plans/` como colecciones indexadas, y `kj qmd query "..."` consulta contra el proyecto activo. El índice RAG sirve al **agente**; QMD te sirve a **ti**. Para no usarlo, `--no-qmd`.

### Scanners opcionales — `kj audit` + `kj webperf`

El pipeline de audit de Karajan corre scanners deterministas en paralelo y mete sus hallazgos en el prompt del LLM. **Ninguno es obligatorio** — Karajan se salta los que no estén instalados, con un hint amigable. Instala los que correspondan al tipo de proyecto que auditas.

| Tool | Instalación | Usado por | Te da |
|------|-------------|-----------|-------|
| **SonarQube** | `docker compose -f ~/sonarqube/docker-compose.yml up -d` | `kj audit`, `kj review` | Code quality + security rules con line-precision; `kj audit` cruza los hallazgos del LLM con los rule IDs de Sonar |
| **OSV-Scanner** | `go install github.com/google/osv-scanner/v2/cmd/osv-scanner@latest` | `kj audit` | Cobertura CVE de dependencias más amplia que `npm audit` (GitHub Advisory DB + GLSA + Go vuln DB + otros). Sin cuenta, sin upload |
| **Semgrep** | `pipx install semgrep` (o `brew install semgrep`) | `kj audit` | SAST: XSS, SQLi, taint flow, secrets hardcodeados, anti-patrones específicos por lenguaje. Equivalente a `snyk code` pero gratis para OSS. `--config auto` trae 2 000+ reglas |
| **Lighthouse** | `npm install -g lighthouse` | `kj webperf`, `kj audit` (cuando hay scan) | Core Web Vitals (LCP, CLS, INP) + audits de oportunidades (render-blocking, CSS sin uso, formato de imagen, font-display) para proyectos frontend. `kj webperf` escribe el resultado en `~/.karajan/webperf/<slug>/last.json` y `kj audit` lo lee automáticamente |

Saltar cualquiera por ejecución con el flag `--no-*` correspondiente (`--no-sonar`, `--no-osv`, `--no-semgrep`).

### Instalación en un comando con `kj install-tools` (v2.18+)

No hace falta copiar los comandos de arriba a mano. Después de `npm install -g @karajan-family/code`:

```bash
kj doctor                 # Muestra qué falta y el comando de instalación para TU sistema
kj install-tools          # Interactivo — instala cada herramienta usando el gestor de paquetes que ya tienes
kj install-tools --yes    # No interactivo (CI / automatización)
kj install-tools --dry-run                       # Solo planifica, imprime qué haría
kj install-tools --only semgrep,osv-scanner      # Subset
```

Comportamiento por herramienta:

- **Semgrep**: usa `pipx install semgrep` si pipx está disponible, cae a `brew install semgrep`, luego `pip install semgrep`.
- **OSV-Scanner**: usa `go install github.com/google/osv-scanner/v2/cmd/osv-scanner@latest` si Go está disponible, cae a `brew install osv-scanner`.
- **Lighthouse**: `npm install -g lighthouse`. **Solo se sugiere en proyectos frontend / fullstack** — proyectos backend-only no ven ruido de lighthouse. Usa `--only lighthouse` para forzar.
- **Docker**: nunca se auto-instala (depende de plataforma). Imprime URL de docs y, en macOS, el hint `brew install --cask docker`.
- **Sonar**: necesita Docker. Si hay un `docker-compose.yml` en el cwd, sugiere `docker compose up -d`; si no, un `docker run` puntual con la imagen oficial de SonarQube.

`kj doctor` lista cada herramienta faltante con el comando de install elegido para tu sistema y termina con un recordatorio `Tip: run kj install-tools …`, así que el flujo típico es:

```bash
kj doctor              # ver qué falta
kj install-tools       # arreglarlo
kj doctor              # confirmar limpio
```

## Instalación

```bash
npm install -g @karajan-family/code
```

> El paquete se publicó como `karajan-code` antes de entrar en el scope `@karajan-family`. El nombre antiguo instala las mismas versiones y seguirá funcionando; las instalaciones nuevas deben usar el nombre con scope.

Verifica:
```bash
kj --version    # 5.62.2
kj doctor       # Comprobar entorno
```

> **npm 12 o posterior:** npm solo ejecuta el script de instalación de una dependencia si `allowScripts` lo cubre. Las bases de datos de kj no necesitan compilación nativa (usan `node:sqlite`), pero `node-pty`, el módulo opcional de la terminal del HU Board, puede quedar sin compilar; todo lo demás funciona. `kj doctor` lo detecta e imprime el comando exacto para tu instalación: aprobar y recompilar dentro de la carpeta del paquete de kj (`npm install-scripts approve node-pty`, y luego `npm rebuild node-pty`). Reinstalar no sirve, porque el script se vuelve a bloquear.

## Primera ejecución

### Opción A: Zero config (lo más simple)

```bash
mkdir mi-proyecto && cd mi-proyecto
git init -b main
kj bootstrap
```

`kj bootstrap` pone el repositorio nuevo bajo el método sin preguntar nada: la configuración, el método en los ficheros de reglas de tu agente (`AGENTS.md`, `CLAUDE.md`), los gates (hooks de git, el Sentinel y el gate de review), el índice RAG y un primer commit con los ficheros que ha generado kj. Si un paso te necesita, se para y dice cuál.

En una carpeta que ya tiene tu código, haz antes el commit del proyecto en git: si aún no hay ninguno, kj se para e imprime el comando.

Después abre Claude Code en la carpeta y pídele el cambio. Trabaja la tarjeta con estos comandos en su propia sesión, donde los hooks del Sentinel registran lo que hace (Claude Code es el anfitrión que los ejecuta) y la review comprueba ese registro.

```bash
kj hu add "Construye una API REST para una lista de tareas con Express y tests Vitest"
git switch -c feat/HU-0001-api-tareas
kj code --card HU-0001
kj rag query "¿qué toca la API de la lista de tareas?"
git status --short                 # los ficheros que ha escrito el coder
git add <fichero> <fichero>        # prepara (stage) los cambios que quieres, por nombre
git diff --cached --stat           # el diff exacto que juzgará la review
kj review --staged
git commit -m "feat: añade la API REST de la lista de tareas"
```

`kj hu add` imprime el id de la tarjeta: `✓ HU created: HU-0001 (pending, …)`. La primera tarjeta de un proyecto nuevo es `HU-0001`; si ha impreso otro id, usa ese donde los comandos dicen `HU-0001`, también en el nombre de la rama.

Karajan no escribe el código por sí mismo; gobierna cómo se escribe:
1. `kj hu add` pone la tarjeta en el tablero antes de empezar (`kj board start` la muestra). La rama lleva su id: la review solo acepta trabajo en una rama que nombre una tarjeta viva.
2. `kj code --card HU-0001` hace que el coder escriba el cambio, test first, con lo que el RAG sabe de la tarjeta; o lo escribe tu agente. No prepara ni commitea nada: el cambio se queda en el árbol de trabajo.
3. `kj rag query`: antes de la review, tu agente pregunta al RAG qué toca el cambio y dónde más vive ese concepto. La review comprueba que su sesión lo hizo.
4. `git add` por nombre y luego `git diff --cached --stat`: eliges qué se revisa. `kj review --staged` solo lee el diff preparado (staged); una edición sin preparar no se revisa.
5. `kj review --staged` pasa SonarQube por el código cambiado (con Docker en marcha, kj lo arranca) y luego pide a otra IA un veredicto ligado al diff exacto. Solo un diff aprobado se commitea: el gate de pre-commit comprueba el veredicto, y un diff que cambia después de su review necesita otra.

`kj brief <rol>` indica a tu agente lo que un rol (planner, architect, tester, security) debe dejar cierto antes de empezar.

### Opción B: Setup interactivo

```bash
kj init
```

El wizard pregunta:
- Qué agentes de IA usar (detectados automáticamente)
- SonarQube sí/no
- Enforcement TDD
- HU Board sí/no
- Idioma (en/es)

Escribe `~/.karajan/kj.config.yml`. Sobrescríbelo por proyecto con `.karajan/kj.config.yml`.

`kj init` también arranca el contenedor de SonarQube si hay Docker. Con `--no-sonar` no lo arranca (CI, scripts u otro agente preparando el proyecto); `kj sonar start` lo levanta cuando lo necesites.

## Comandos habituales

```bash
kj hu add "tarea"             # Poner una tarjeta en el tablero antes del trabajo
kj hu list                    # Tarjetas del tablero
kj brief planner              # Lo que el planner debe dejar cierto
kj code --card <id>           # El coder escribe el cambio de la tarjeta
kj review --staged            # Review cruzado del diff preparado (antes, git add <fichero>)
kj audit                      # Auditar toda la base de código
kj doctor                     # Comprobar entorno
kj harden                     # Instalar el harness de calidad (hooks, config, CI, guías)
kj check                      # Verificar que el harness está presente e íntegro

# Gestión de planes (v2.5+)
kj plan list                  # Listar planes del proyecto actual
kj plan show <planId>         # Ver detalles del plan + tabla de HUs
kj plan validate <planId>     # Verificar estructura, deps, IDs
kj plan ready <planId>        # Certificar todas las HUs, marcar listo para ejecutar
kj plan add-hu <planId>       # Añadir HU (--title, --type, --deps, --scope)
kj plan remove-hu <planId> <huId>  # Eliminar HU del plan
kj plan delete <planId>       # Borrar plan del disco

# Dashboard HU Board
kj board start                # Iniciar dashboard web (puerto 4000, fallback 4001-4009)
kj board open                 # Iniciar + abrir en el navegador
kj board status               # Comprobar si está corriendo
kj board stop                 # Detener el board
```

## Harness de calidad — `kj harden` + `kj check`

`kj harden` lleva los guardrails con los que se construyó Karajan a **cualquier**
repositorio —nuevo o existente— en un solo comando. Es idempotente, consciente
del stack y nunca sobrescribe lo que tú escribiste: todo lo que gestiona vive
entre marcadores `kj:managed`, así que al reejecutarlo solo refresca sus propios
bloques.

```bash
kj harden                       # Instala el perfil standard
kj harden --profile strict      # Añade además el gate de shrink-budget
kj harden --dry-run             # Muestra qué cambiaría, sin escribir
kj harden --no-ci --no-guidelines   # Solo hooks + config
kj harden --sandbox             # Enciende también el sandbox de Bash del anfitrión
```

Qué instala (según el stack detectado):

- **El sandbox de Bash del anfitrión, solo con `--sandbox`.** Viene apagado:
  dentro de él, el agente no puede hacer push, abrir la PR con `gh` ni llegar a
  Sonar en localhost, y el Sentinel protege el harness sin él. Con `--sandbox`
  va a `.claude/settings.local.json`, solo donde puede arrancar en esta máquina (Linux: bubblewrap y socat; macOS: el
  sandbox del sistema). Las escrituras se quedan en el proyecto, más el estado
  de kj y las cachés de paquetes; el supervisor y la clave del móvil quedan
  fuera de alcance; `gh` y `kj review` corren fuera de él. Donde no arranca no se
  escribe nada y kj dice qué falta. Un `sandbox.enabled: false` que hayas puesto
  se respeta.
- **Hooks de git** bajo `.karajan/hooks/` (vía `core.hooksPath`, sin pelear con
  husky): pre-commit lint+formato, commit-msg (Conventional Commits + tope de
  100 caracteres + bloqueo de atribución a IA — POSIX puro, sin Node), pre-push
  tests + guardia de identidad, post-merge reindex. **Comandos nativos por
  lenguaje** (`go vet`/`ruff`/`npm`…), de modo que endurecer un repo Go o Python
  nunca convierte a Node en dependencia de commit. El paso de formato del
  pre-commit no escribe nada: ejecuta `format:check`; si no existe, un script
  `format` que solo comprueba, o un `prettier --write` sin nada más, convertido en
  `--check`. Cualquier otro script `format` deja fuera el paso, y `kj harden` dice
  qué script añadir. El paso de lint ejecuta primero `lint:check`; si no existe,
  a un script `lint` con un flag de corrección conocido (`--fix`, `--write`…) se
  le quita el flag cuando es un solo comando, o el paso queda fuera con una línea
  que lo dice. Un script `lint` que escribe sin ningún flag no se detecta.
- **Config**: `.editorconfig`, `commitlint.config.js` y lint/formato por lenguaje
  (`eslint` con la lista negra de APIs ES2025 obsoletas + `prettier` en JS/TS,
  `ruff.toml` en Python, `.golangci.yml` en Go). En un monorepo fullstack cada
  lenguaje recibe su config dentro de su propia carpeta.
- **Workflows de CI**: gate de atribución a IA, workflow Quality por stack y
  (en `strict`/paquetes publicables) shrink-budget + pack-smoke.
  Si tu propia CI ya ejecuta los tests, kj no añade el workflow Quality; si
  `test` lanza herramientas end to end, el workflow ejecuta `test:unit`, o ninguno.
- **Guías para agentes**: un conjunto de reglas destilado, sembrado en
  `AGENTS.md` y `CLAUDE.md` (migrando limpiamente cualquier bloque heredado).

`kj init` ejecuta el mismo motor automáticamente, así que un proyecto recién
inicializado queda endurecido de serie (desactívalo con `kj init --no-harden`).

```bash
kj check            # Exit 0 si el harness está íntegro; ≠0 + reporte si hay deriva
kj check --json     # Salida procesable, para CI
```

`kj check` detecta deriva —un hook borrado, un marker eliminado, o un lenguaje
que añadiste después de endurecer y cuya config nunca se sembró— y te dice que
reejecutes `kj harden`.

## Flujo de planificación (v5)

Tu agente planifica el trabajo y cada pieza entra en el tablero como tarjeta. Nada se ejecuta antes de que exista su tarjeta.

```bash
# Planificar con el brief del planner y poner cada pieza en el tablero
kj brief planner
kj hu add "Añadir endpoint de refresh token"
kj hu add "Refactorizar la capa de autenticación para usar JWT"

# Después, una tarjeta cada vez, en una rama desde main con su id
git switch -c feat/HU-0002-refresh-token main
kj code --card HU-0002
kj rag query "¿dónde más se emiten o se comprueban tokens?"
git status --short                 # los ficheros que ha escrito el coder
git add <fichero> <fichero>        # prepara (stage) los cambios que quieres, por nombre
git diff --cached --stat           # el diff exacto que juzgará la review
kj review --staged
git commit -m "feat: añade el endpoint de refresh token"
```

Cada `kj hu add` imprime el id de su tarjeta; `HU-0002` representa el que imprimió para la tarjeta del refresh token, así que usa el tuyo. Las tarjetas viven en el HU Board (`kj board start`); `kj hu list` las muestra con sus ids.

## Configuración

`.karajan/kj.config.yml` mínimo:

```yaml
coder: claude
reviewer: codex
max_iterations: 5
max_budget_usd: 5

pipeline:
  planner: { enabled: true }
  researcher: { enabled: true }
  tester: { enabled: true }
  security: { enabled: true }
  brain: { enabled: true }    # v2 — Karajan Brain

sonarqube:
  enabled: true               # Arranca Docker automáticamente si está disponible

git:
  auto_commit: true
  auto_push: false
  auto_pr: false
```

Referencia completa: [configuration.md](../configuration.md).

## Karajan Brain (feature v2)

Habilita el orquestador IA central:

```yaml
brain:
  enabled: true
  provider: claude            # IA preferida para decisiones del Brain
```

Cuando está activado, Brain:
- Enruta la comunicación entre roles con inteligencia
- Enriquece feedback vago con rutas de ficheros y planes de acción concretos
- Comprime outputs entre roles (40-70% de ahorro de tokens)
- Verifica que el coder produjo cambios reales (no iteraciones 0-ficheros)
- Ejecuta acciones directas (npm install, actualizaciones de .gitignore)
- Consulta a Solomon (juez IA) solo en dilemas genuinos

## Dónde guarda Karajan sus datos

Todo lo que Karajan persiste entre ejecuciones vive ahora bajo una única raíz: **`~/.karajan/`**. (Hasta v2.18.x los planes y el estado de hibernación vivían bajo `~/.kj/`. A partir de v2.19 el layout queda unificado; el legacy `~/.kj/` se migra automáticamente en el siguiente comando `kj`, con backup tarball en `~/.karajan/backup/`.)

| Ruta | Qué contiene |
|------|--------------|
| `~/.karajan/plans/<slug>/` | Outputs de `kj plan` persistidos (un subdir por proyecto) |
| `~/.karajan/sessions/<id>/` | Sesiones de runs CLI activas y completadas |
| `~/.karajan/hu-stories/<id>/` | Batches de HUs generados por la auto-descomposición |
| `~/.karajan/standby/<id>.json` | Runs hibernados (recovery de cuota / rate-limit) |
| `~/.karajan/runs/<id>.json` | Registro de runs activos (sincroniza CLI ↔ HU Board) |
| `~/.karajan/worktrees/` | Worktrees git aislados |
| `~/.karajan/kj.config.yml` | Config global (sobrescrita por proyecto en `<proyecto>/.karajan/kj.config.yml`) |
| `~/.karajan/backup/` | Tarballs creados por el auto-migrator (puedes borrarlos cuando confirmes que no falta nada) |
| `<proyecto>/.kj/run.log` | Log de run en tiempo real que sigue `kj-tail` |
| `<proyecto>/.reviews/session_<id>/` | Journal por sesión (triage.md, plan.md, iterations.md, summary.md, …) |

Para sobrescribir la raíz exporta `KARAJAN_HOME=/ruta`. La variable legacy `KJ_HOME` sigue respetada pero imprime un warning de deprecación.

> **Footprint & HW**: el peso típico de `~/.karajan/` es ~40 MB tras varias semanas de uso. Para la tabla completa de tamaños (tarball npm, imágenes Docker, modelos de Ollama, caché de qmd) y los requisitos de hardware por perfil de instalación, consulta la sección [Footprint & hardware requirements en el README](../../README.md#footprint--hardware-requirements).

## Visualización del pipeline

Consulta [ARCHITECTURE.md](../ARCHITECTURE.md) para el diagrama completo de arquitectura y la documentación de componentes.

## Troubleshooting

Problemas comunes: [troubleshooting.md](../troubleshooting.md)

## Siguientes pasos

- Lee [ARCHITECTURE.md](../ARCHITECTURE.md) para entender el pipeline
- ¿Partes de una spec de alto nivel? `kj spec refine --task-file spec.md [--e2e <tests>]` propone una spec detallada para aceptarla antes de que tu agente la planifique (`kj brief planner` y luego `kj hu add`)
- Revisa [SKILLS.md](../SKILLS.md) para la integración con OpenSkills
- Navega [templates/roles/](../../templates/roles/) para ver las definiciones de roles
- Si migras desde v1: [MIGRATION-v2.md](../../MIGRATION-v2.md)
