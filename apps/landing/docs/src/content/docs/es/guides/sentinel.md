---
title: El Sentinel, gate a gate
description: Cada mensaje que imprime el Sentinel de Karajan, qué protege y a dónde va cada decisión del proyecto ahora que no hay escapes.
---

El Sentinel es el conjunto de hooks síncronos que `kj harden` instala en el harness de tu agente. Cada mensaje que imprime empieza por `karajan sentinel:` y termina con un enlace a su sección en esta página. El harness anfitrión puede envolverlo con sus propias palabras (Claude Code dice "stop says", "PreToolUse hook error"), el cuerpo es de Karajan.

Dos reglas aplican a todo lo de abajo. Primera: el Sentinel bloquea *antes* de que la acción se ejecute, no hay nada que deshacer, porque no ha pasado nada. Segunda: no hay escapes (ADR 0015). Cada mensaje nombra el remedio, y una decisión que es del proyecto tiene su cauce fuera de la sesión (ver [escapes](#escapes)).

## En la práctica, desde tu agente

Tú no ejecutas el Sentinel; él vigila la sesión de tu agente. Cuando Claude Code (o Codex, Antigravity, el asistente de VS Code) va a hacer algo que el proyecto prohíbe, commitear directo a `main`, editar un fichero del supervisor, correr un comando mutador que no se puede verificar, la acción se detiene *en el momento*, y el motivo aparece en la sesión con un enlace a la regla exacta de abajo:

```
karajan sentinel: card-first, work needs a tracked card before it starts …
  doc: https://karajancode.com/docs/es/guides/sentinel/#card-first
```

Tu agente lo lee, hace en su lugar lo sancionado (rama primero, preguntarte, usar `kj worktree`), y sigue. No configuraste nada, `kj harden` puso ahí al vigilante una vez, y él se explica cada vez que actúa.

## Bajo el capó, pruébalo tú mismo

El Sentinel es un conjunto de hooks síncronos de git/harness. Mira dónde viven, y observa uno dispararse:

```sh
cat .karajan/hooks/pre-commit          # las guardas generadas (no las edites a mano, son de kj harden)
git commit -m "wip"                    # en main → el hook pre-commit lo rechaza: no se commitea directo en main
```

Cada bloqueo se anota en `.karajan/traces/denials.jsonl` con las palabras del propio gate; solo las denegaciones de la policy se sellan además en el acta de decisiones que lee `kj policy report`.

## card-first

El trabajo necesita una card registrada antes de empezar. Editar fuentes en la rama base, o en una rama cuyo nombre no referencie ninguna card, queda bloqueado. Crea la card (`kj hu add`), muévela a running, y trabaja en una rama `feat/<CARD-ID>-descripcion`. Sin escape (ADR 0015).

## delegate

Una card planificada con nivel (`kj hu add --tier`) la escribe `kj code`, con contexto limpio y el modelo de su nivel, como hacía `kj run` antes de la 5.0: gasta menos tokens que escribirla en la conversación larga de tu agente. La primera vez en una sesión que tu agente va a escribir él el código de esa card, el Sentinel le para una vez con el comando: `kj code --card <id> --brief`, luego `kj review --staged`, y `kj code --card <id> --retry --brief` si la review la rechaza. Si tu agente vuelve a intentarlo, la escritura pasa y la decisión queda anotada en la sesión. Los tests quedan fuera, así que tu agente puede escribirlos primero. Una card planificada sin nivel nunca se para, ni el coder de `kj code`. `kj hu tier <id>` dice el nivel de una card.

## rag-first

El RAG tiene que haber respondido sobre una zona antes de que la sesión la toque (ADR 0010). Cada `kj_rag_query` / `kj rag query` de la sesión deja un registro de las fuentes que devolvió; editar una fuente que ninguna consulta devolvió (ni a ella ni a un hermano de su directorio) se bloquea indicando la consulta a hacer. Un fichero nuevo solo exige que la sesión haya consultado algo. Los tests y la documentación quedan fuera, como en card-first, y también la config JSON o TOML; YAML, shell, Terraform, un Dockerfile o un Makefile cuentan como fuente. Un fichero que el índice no puede tener, o un índice vacío, los decide el propio gate. Un fichero que el índice podría tener y no tiene lo indexa el gate en el momento (el hook corre fuera del sandbox del host, donde sí llega al embedder) y después pide la consulta; si kj no puede indexarlo, el gate dice por qué y qué comando ejecutar desde tu terminal. Sin escape (ADR 0015).

## cross-lane

Cada escritura pertenece al carril (worktree) de la ruta que toca (ADR 0034). Una sesión puede trabajar en varios carriles del mismo repo: se permite escribir en otro carril mientras ninguna otra sesión viva lo tenga, y desde ese momento la sesión lo retiene. Un carril en el que está otra sesión viva, o en el que escribió en los últimos 30 minutos, se rechaza diciendo por qué; dos sesiones nunca escriben en el mismo carril. Cada escritura se juzga con la rama, la card y el supervisor de su carril; leer es libre. No hay escape (ADR 0015): un cruce deliberado lo hace tu usuario en su propia terminal.

En Bash la guarda bloquea lo que ve con certeza: una ruta literal a un carril ocupado, esté donde esté en un comando que no solo lee. Las rutas relativas cuentan desde el directorio de la sesión: un `cd` no se sigue. Lo que no puede leer (cualquier `cd` o `pushd` en ese comando, una sustitución de comandos, una expansión de shell, una ruta entrecomillada con espacios, una redirección a una variable) se deniega mientras otra sesión viva tenga cualquier otro carril del repo, y el mensaje nombra los carriles ocupados (los dos primeros, y cuántos más). Si no hay ninguno ocupado no hay nada que proteger: pasa con un aviso, que se dice una vez por sesión y tipo y se anota en `.karajan/traces/warnings.jsonl` (ADR 0071): el tipo y un hash corto del comando, nunca su texto. Si no se pueden leer los carriles, se deniega. Donde el sandbox del anfitrión deniega `.kj/worktrees`, es el sandbox quien confina Bash y esta guarda no lo juzga. Esta guarda nunca rechaza ni avisa de un comando del que esté probado que todas sus partes solo leen, tenga quien tenga un carril: lectores simples, `cd` con destino literal, `sed -n`, bucles `for`, `$( )` que solo leen y variables como argumentos de lectores simples, con salida solo a la sesión, a `/dev/null` o a otro descriptor. En esa lista no hay ningún comando de git: git ejecuta lo que nombra su configuración.

## identity

El bloqueo de identidad (ADR 0005): `gh` y sus envoltorios por cuenta deben correr bajo la cuenta que este clon declara (`kj identity set`), y los hooks pre-commit y pre-push comprueban el email de cada commit. Nació de un incidente real, una llamada `gh` sin conmutar publicó como una cuenta de cliente en un repo público. No hay escape (ADR 0015): se cambia de cuenta, no el bloqueo. Más en [Gobernanza](/docs/es/v4/governance/#el-bloqueo-de-identidad).

## board-sync

Una card mergeada debe moverse en el tracker antes de que avance nada más: se deniegan un commit, una PR nueva u otro merge, y el turno no puede terminar. `git push` no se lee (ADR 0015). Límpialo con la llamada real al tracker (`update_card` vía MCP, o `kj hu move`). Una épica y una card partida en varias PRs las decide el gate. Sin escape (ADR 0015).

## merge

`gh pr merge` espera al CI de la PR. Antes del merge, `kj merge-gate` lee los checks de la PR, con la última ejecución de cada uno. Si alguno sigue en marcha o está en rojo, el merge se para y el mensaje dice cuál. Una PR sin ningún check también se para si el repo tiene workflows, porque su CI aún no ha arrancado. `gh pr merge --auto` pasa: ya espera GitHub a los checks.

## policy

Donde existe `.karajan/policy.yml`, se evalúa en cada comando de Bash y en cada edición de fichero (Write, Edit, MultiEdit, NotebookEdit). Un deny nombra su regla y su motivo. Las reglas etiquetadas como seguridad NO tienen escape NI arbitraje. El resto tampoco tiene escape aquí (ADR 0015): una regla que se dispara mal la corrige tu usuario en `.karajan/policy.yml`, por PR. Una excepción concedida con `kj policy grant` solo levanta la regla en el gate de commit, nunca en esta comprobación.

## rules

Las reglas que escribiste en tus MD (CLAUDE.md, AGENTS.md, tus memorias de feedback), compiladas en `.karajan/rules.yml`, se comprueban antes de cada llamada a herramienta, también las de servidores MCP (ADR 0016). Una regla es una condición sobre la llamada: qué herramienta y con qué argumentos. "Los sprints duran un día" deja de ser algo que el agente tenga que recordar: una llamada que crea un sprint de una semana se deniega antes de ejecutarse, y el mensaje nombra la regla, el MD del que sale y lo que dice. `kj rules list` enseña cada regla encontrada en tus MD, `kj rules eval` evalúa una llamada y `kj rules test` ejecuta los ejemplos de cada regla.

`kj rules coverage` cruza cada regla de tus MD con `rules.yml` y dice en qué quedó cada una: un gate determinista, uno de criterio, fuera de alcance (una regla sobre cómo piensa o responde el agente, declarada con su motivo, no tiene llamada que vigilar) o nada todavía. Una regla sin gate sale con su nombre, y también una desfasada: cuando reescribes una regla en su MD, lo que se compiló para la redacción antigua ya no corresponde a ningún texto. `--strict` sale con 1 mientras quede alguna de las dos. No hace falta acordarse de ejecutarlo: en cuanto un proyecto tiene `rules.yml`, cada arranque de sesión le dice al agente cuántas reglas siguen sin gate y cuántas están desfasadas.

Nadie escribe `rules.yml` a mano, y el agente no lo escribe en absoluto. `kj rules compile` escribe el esqueleto de la propuesta en `.karajan/rules.proposed.yml` (lo ya aprobado, más una entrada por regla sin gate, con su id y su texto literal) y le entrega a tu agente el formato, sin que kj llame a ningún modelo: el agente conoce sus propias herramientas, así que es quien puede nombrarlas. El agente da a cada entrada su tipo y su condición; `kj rules check` comprueba el resultado (cada regla es de tus MD, cita su texto literal y pasa sus propios ejemplos), y `kj rules approve` te enseña cada regla junto a aquello en lo que se compiló, y las reglas que salen, antes de instalar nada. Aprobar es un acto humano con las mismas capas que el sello del supervisor: ninguna sesión de agente lo ejecuta, y lo que queda instalado es exactamente lo que se te enseñó.

Las reglas aprobadas viven en dos ficheros, y adónde va cada una lo decide dónde está escrita, no la propuesta. Una regla escrita en un fichero del proyecto (`CLAUDE.md`, `AGENTS.md`) va a `.karajan/rules.yml`, que viaja con el repo: el equipo la hereda. Una regla escrita solo en tus ficheros privados (tu `CLAUDE.md` global, tus memorias de feedback) va a `.karajan/rules.local.yml`, que git ignora, de modo que aprobar tus propias reglas nunca publica tus propias palabras. Los dos gobiernan como un solo conjunto, y una sesión no puede escribir ninguno.

El agente que escribe la propuesta es el mismo al que las reglas van a vigilar, así que no es quien da su trabajo por bueno. Tres cosas se interponen entre una compilación floja y tu aprobación. `kj rules review` hace que una IA distinta lea la propuesta regla a regla y pregunte si cada compilación es tan fuerte como su texto; su veredicto va atado al contenido exacto de la propuesta, y sin él `kj rules approve` ni siquiera te la ofrece. Un rechazo no decide por ti: la propuesta se te ofrece igual, pero lo primero que lees son sus objeciones, y decides con ellas delante. Después, lo que lees va ordenado por lo que puede hacer daño: primero las reglas que pierden o cambian fuerza respecto a lo que tenías aprobado, luego las que quedan sin gate efectivo (las de criterio y las de fuera de alcance no bloquean nada), y por último los gates.

No hay escape. Si una regla está mal compilada, tu usuario corrige `.karajan/rules.yml`, que una sesión no puede editar. Un `rules.yml` que no se puede evaluar deniega todas las llamadas hasta que se corrige, porque unas reglas apagadas en silencio serían todas las llamadas permitidas. Sin `rules.yml`, este gate no existe.

## steward

El barrido del Steward puede declarar el estado del proyecto lo bastante malo como para bloquear el inicio de trabajo nuevo (invariantes de seguridad, main persistentemente en rojo, solo donde el proyecto lo activó). Remedia lo que nombre el informe. No hay escape (ADR 0015): si el trabajo tiene que seguir, tu usuario vuelve `method_gates.steward` a `inform`.

## claims

Con `method_gates.claims: block` (por defecto está en `off`), un dato firme que las propias salidas de este turno DESMIENTEN es una alucinación probada: en el cuerpo de una PR pasado con `--body-file` a `gh pr create` o `gh pr edit`, la PR se rechaza antes de existir, y en el mensaje final, el turno no puede terminar. Verifica el dato o márcalo como no verificado. Detalle: `kj claims check`.

## release

`kj release check` debe estar en verde antes de publicar el paquete (`npm publish`, `gh release create`), y el guard reconoce el verbo donde quiera que caigan los flags (`npm --prefix x publish` es publicar). Un despliegue no se lee (KJC-BUG-0373): desplegar reglas de base de datos o un sitio no es publicar el paquete, y bloquearlo impidió cerrar una base de datos abierta.

Como un despliegue no se lee, un check en rojo ya no bloquea el despliegue que lo repara. `remedied_by` sigue existiendo, pero solo lo usa `kj release check --for-command <cmd>`: el Sentinel solo le pregunta al check por `npm publish` y `gh release create`, que ningún remedio cubre. Un item declara su remedio así:

```yaml
release_check:
  items:
    - name: la landing desplegada muestra la versión como current
      command: curl -sf https://example.com/docs/ | grep -q 'v{version}'
      remedied_by: firebase deploy
```

Ejecutado a mano, `kj release check --for-command "firebase deploy"` levanta ese item, lo deja en rojo en el informe porque el hecho no ha cambiado, y dice qué item ha levantado. Cualquier otro rojo sigue fallando. Publicar el paquete no se exime nunca: `npm publish` y `gh release create` son irreversibles, así que ningún remedio declarado los cubre, y no hay escape (ADR 0015): primero se repara lo que el check nombra.

## commit-gate

El review corre en el hook de commit, así que una bandera que se salta el hook se salta también el veredicto, la policy y el escaneo de privacidad. `git commit --no-verify` se deniega, y con él cualquier abreviatura que git aceptaría (`--no-ver`, `-n`, un grupo de flags cortos que lo lleve). Nombrar `core.hooksPath` también se deniega, por cualquiera de las puertas que git tiene para esa llave (`-c`, `config`, `--config-env`, `GIT_CONFIG_KEY_n`, `GIT_CONFIG_PARAMETERS`), porque moverla apaga todos los hooks de golpe. Leerla incluida, o un grep o un mensaje que solo la mencione: la llave se busca en cualquier parte del comando, sin distinguir mayúsculas, porque exceptuar las lecturas invitaba a colar un cambio detrás de una. Stagearlo todo (`git add -A`, `git add .`, `git add -u`) o stagear ficheros de runtime del agente (locks de `.claude`, `.kj/`, la identidad local, el estado del Sentinel) también se deniega: se stagea por nombre.

Si el hook está roto, lo que toca es arreglarlo. No hay escape (ADR 0015): si el commit tiene que entrar igual, lo lanza tu usuario en su propia terminal. El `--no-verify` que `kj harden --commit` usa por dentro no se ve afectado, porque no pasa por una tool call.

## commit-verdict

En un repo que ha activado el gate de review (`.karajan/review-gate` commiteado), un `git commit` necesita un veredicto cruzado APPROVED para el diff exacto que está stageado. Lo comprueba el hook pre-commit, y lo comprueba también el Sentinel antes de que el comando se ejecute. Así, un repo cuyo hook no aplica el gate, o un review encadenado a `tail` que ocultó su fallo, ya no pueden dejar pasar un commit.

- Sin veredicto, o con uno REJECTED: el commit se deniega. Lanza `kj review --staged` solo (sin tuberías) y commitea cuando apruebe.
- Stagear y commitear en el mismo comando (`git add … && git commit`, `git commit -a`, `git commit <rutas>`) también se deniega: el veredicto se comprueba sobre lo que ya está stageado, y ese comando lo cambia por el camino. Stagea por nombre, revisa y luego commitea.

## supervisor

Los propios ficheros del Sentinel (`.karajan/harness`, hooks) son de solo lectura desde dentro de una sesión, un supervisor que una sesión puede editar no es un supervisor. Solo el humano lo desmonta o lo regenera (`kj harden`), fuera de la sesión. La manipulación se detecta contra lo que el propio kj instalado escribiría.

Un comando de Bash que los nombra se deniega salvo que el nombre sea solo texto: el título o la descripción entre comillas de `gh pr|issue|release create|edit|comment|review`, un mensaje de commit, o un heredoc con delimitador entrecomillado (`<<'EOF'`) que ese comando lee por stdin (`--body-file -`, `-F -`). Así una PR puede describir un sello. Lo que el Sentinel no puede probar que sea solo texto se sigue denegando: una redirección, una cadena, un heredoc sin comillas (expande `$( )`) o un heredoc que repite su delimitador antes del final.

También puede nombrarlos un comando que solo lee, y, en un repo con `.karajan/policy.yml`, la configuración de gobierno que vigila la policy (`.karajan/policy.yml`, `.karajan/rules.yml`, `.github/workflows/*.yml`): cada comando simple es un lector conocido (`cat`, `head`, `tail`, `grep`, `ls`, `wc`, `diff`, `cmp`, `stat`, `jq`, `sha1sum`, `sha256sum` o `md5sum`; nunca `git`, cuyas lecturas pueden ejecutar lo que nombra su configuración) y su salida va a la sesión, a `/dev/null` o a otro descriptor. Una redirección a un fichero, una sustitución, una variable, un heredoc o cualquier otro programa se juzga por lo que nombra, como antes.

Cuando no coinciden, kj distingue tres casos. Si el fichero es exactamente lo que escribió `kj harden` (guarda un sha256 por fichero en `.karajan/harness/installed.json`) y ningún humano lo selló, kj simplemente ha avanzado: lo regenera solo y lo dice en una línea. Si un humano lo selló, se deja como está y se avisa de que avanzarlo es cosa suya. Cualquier otra cosa se cambió después de instalarlo, y eso bloquea. Forjar el registro no sirve de nada: lo único que habilita es restaurar el fichero desde el kj instalado.

Los actos humanos (sellar con `kj harden --commit`, enrolar el móvil) los rechazan las propias órdenes cuando corren dentro de una sesión de agente: el entorno, el terminal, la ascendencia de procesos y un código que hay que teclear. El Sentinel no lee su texto, así que un título de card o un mensaje de commit que los menciona pasa; el fichero de la clave del móvil sigue vedado a la sesión.

### Un sello en una pull request

`kj harden --commit` hace un commit, y ese commit es el acto de la persona: ninguna IA lo revisa. El check `verdicts` (`kj review --verify-pr`) y `kj review --publish-pr` lo aceptan sin veredicto cuando lleva `.karajan/supervisor-provenance.json` y cada fichero que toca es uno que el sello avala, byte a byte en la cabeza de la PR:

- un sello firmado con el móvil o la passkey del padrón avala los bytes exactos de cada fichero que lista, incluido un workflow propio;
- un sello sin firma (sin padrón, o en el nivel `critical` cuando no se pidió firma) solo avala lo que kj recalcula él mismo: los hooks que el sello volvió a generar, un workflow cuyo único cambio es el pin de kj y los settings compartidos del anfitrión sin los hooks de kj.

Cualquier cosa que el sello no avale convierte ese commit en uno normal, que necesita veredicto; y en un repo con `.karajan/policy.yml`, la review de un agente sobre un diff que toca los ficheros del supervisor se rechaza. Así que un cambio propio a un workflow entra con un sello firmado (en `critical`, un sello que cambia la configuración de gobierno pide el móvil), y todo lo demás va en su propia PR. Una PR hecha solo de commits de sellado no necesita review.

`kj review --publish-pr` lee el sello del árbol de trabajo: ejecútalo desde un checkout en la cabeza de la PR. En la CI el checkout es el merge de la PR, así que el check lo ve.

El check juzga con el kj fijado en el propio `kj-verdicts.yml` de la PR, porque corre con `pull_request`; un repo que publica el propio kj juzga con el kj de su rama base.

Si aun así una PR de sellado no puede pasar, tu usuario la mergea con `gh pr merge --admin` y firma el motivo con `kj main-guard-except <pr> --why "<motivo>"`, un acto humano firmado en el móvil. La firma va a la PR como comentario y cubre su commit de cabeza, así que un push posterior la anula. La lee `kj main-guard`, la auditoría de cada push a main. `kj harden` no instala ningún workflow para esa auditoría: la excepción solo cuenta en un repo que ejecuta `kj main-guard` en los pushes a main (karajan-code lo ejecuta desde su propio `kj-main-guard.yml`).

## discard

Una sesión no descarta cambios que no hizo. `git checkout -- <ruta>`, `git checkout <ruta>`, `git checkout .`, `git checkout -f`, `git restore` (del árbol de trabajo), `git reset --hard`, `git switch --discard-changes` y cualquier `git clean` que no sea un simulacro se deniegan cuando lo que tirarían incluye un fichero que no era de la sesión. Un fichero es de la sesión si estaba limpio, o no existía, la primera vez que la sesión lo tocó. Una edición encima de tu trabajo sin commitear no lo convierte en suyo: sigue siendo tuyo. Para `git clean` el Sentinel le pregunta a git qué se iría (`git clean -n` con las mismas opciones), así que también cuentan los ignorados con `-x` y los repositorios anidados con `-ff`. `git stash drop` y `git stash clear` se deniegan siempre, porque lo guardado puede no ser de la sesión. Un descarte git metido en `$( )`, backticks, `eval`, `xargs` o `sh -c` no se puede leer, así que también se deniega: ejecútalo como comando simple.

No hay escape, porque es pérdida de datos. El remedio nunca pierde nada: `git stash push -- <ficheros>` aparta el cambio, recuperable, y la sesión te avisa. Nace de una pérdida real: un coder decidió que una línea de `.gitignore` "la habría puesto el sistema" y ejecutó `git checkout .gitignore` sobre el cambio del usuario (issue #1886).

## bash-write

Dentro del repo, los ficheros se escriben solo con las tools Edit y Write, porque es el camino que guardan todos los demás gates (card-first, rag-first, no sobrescribir un fichero entero). Un comando Bash que escribe un fichero del repo se deniega (donde `kj harden --sandbox` está activo y los comandos no pueden salir del sandbox, este gate se aparta y es el sandbox quien protege el supervisor, `kj.config.yml` y `.ragignore`): redirecciones (`>`, `>>`, `>|`, `2>`), `tee`, `sed -i`, `perl -i`, `cp`, `mv`, `install`, `ln`, `dd of=`, `truncate` y `touch`, también detrás de `env`, `sudo` o `command`. Un destino que el Sentinel no puede leer (`$VAR`, backticks) también se deniega. Un script en línea (`node -e`, `python -c`...) que nombra una API de escritura también se deniega. Fuera del repo (`/tmp`, un scratchpad, `/dev/null`) Bash sigue libre, y `git mv` renombra dentro. El límite, dicho claro: un programa que ejecutas puede escribir ficheros (un script, un build), y un hook que lee comandos no puede impedirlo; solo un sandbox puede. Este gate cierra las vías propias del shell para escribir, que es por donde un agente rodea Edit/Write. Nace de un rodeo real: bloqueado por rag-first, un coder escribió el mismo cambio con heredocs `cat >`, incluida la sobrescritura de un fichero entero (issue #1886).

## reminders

Un agente lee sus reglas al empezar y las pierde cuando el contexto se compacta. Un hook no olvida. Tras ciertas acciones, el Sentinel añade al contexto del agente la regla que toca a continuación. Nunca bloquea. Cada recordatorio sale como mucho una vez cada 25 acciones:

- tras `git add`, los límites del mensaje de commit (100 caracteres, sujeto en minúscula, sin atribución) y `commitlint`;
- tras un `gh` sin cambio de cuenta, nombrar la cuenta en el mismo comando;
- tras `gh pr create`, partir la card si no está terminada antes de mergear;
- tras sincronizar `main`, crear ya la rama siguiente.

Cada uno llega después de la acción que precede a la de la regla, no antes, porque un recordatorio antes de una herramienta tendría que aprobarla y saltarse tu pregunta de permiso.

Tras una compactación o al reanudar, el Sentinel le devuelve al agente las reglas críticas del proyecto, cortas, con el estado de su sesión: rama, card y cards mergeadas que aún no se han movido. La primera regla es que Karajan gobierna: un agente no cambia políticas, configuración de gates ni exclusiones para pasar un gate. Una sesión nueva no recibe nada extra, porque CLAUDE.md ya trae las reglas.

## governance

Karajan gobierna y se le obedece. Una sesión no edita las reglas que la gobiernan: `.karajan/policy.yml`, `.karajan/kj.config.yml`, `.karajan/rules.yml` y `.karajan/rules.local.yml` (las reglas de los MD compiladas en gates, ADR 0016 y 0017), `.karajan/security-level.json` y cualquier `.ragignore` son del humano, como los ficheros del propio supervisor, y Edit o Write sobre ellos se deniega incluso con el Sentinel apagado. Un comando de kj que cambia el gobierno no es un acto humano, así que una sesión aún puede ejecutarlo: `kj policy add --yes` escribe `policy.yml` (ADR 0012). `kj policy grant`, que registra una excepción, es un acto humano. Si un gate parece equivocado, el remedio es proponer el cambio al usuario o reportarlo con `kj report-issue`, nunca relajar la regla. Toda denegación del PreToolUse termina con la misma línea que lo dice.

## team

En un equipo donde solo algunos usan kj, el Sentinel vive con quien lo instaló. Sus hooks se escriben en `.claude/settings.local.json`, que es personal y que git ignora mediante el fichero de exclusiones del propio clon. Un compañero que usa Claude Code sin kj no queda bloqueado nunca. Si un kj anterior puso los hooks en el `.claude/settings.json` versionado, `kj harden` saca solo las entradas de kj y deja el resto. Los hooks de git de `.karajan/hooks` solo corren en un clon donde alguien ejecutó `kj harden`, y también ejecutan los hooks que el repo ya tenía en `.git/hooks`.

Lo que sí ve todo el equipo son los workflows del CI: se rechaza un commit que atribuye la autoría a una herramienta de IA, se ejecutan el lint y los tests del stack, y un cambio en los workflows o en la policy necesita el sello de alguien con kj.

## fail-closed

Si un gate falla mientras comprueba un comando (un fichero que no puede leer, un estado que no puede usar), el comando se para, con el error en el mensaje. Solo se paran así los comandos que cambian algo: Bash y las ediciones. Las herramientas de lectura siguen. Un fichero de estado con JSON válido pero de otro tipo se lee como vacío, igual que uno corrupto. Y si kj no puede responder al release check, la publicación también se para, igual que en el gate del merge.

## stop-gate

El turno no puede terminar mientras el método esté en rojo: cards mergeadas sin mover, fuentes editadas en la rama base o en una rama que no nombra ninguna card, fuentes editadas sin tocar un test, un supervisor cambiado fuera de `kj harden` o, con `method_gates.claims: block`, un dato que las propias salidas del turno desmienten. No ejecuta la suite ni mira las reviews. Tras 3 bloqueos seguidos se aparta y lo deja registrado, salvo con un supervisor cambiado, que bloquea siempre. Cada carril en el que escribió la sesión se juzga con su propia rama y su árbol, y sus violaciones nombran el carril. Resuelve las violaciones listadas. Estado: `kj sentinel status`.

## continuation

ADR 0059: con el método en verde, el turno tampoco termina mientras las cards que esta sesión creó o empezó sigan pendientes o en curso. El agente solo puede pararse diciendo por qué (`Me paro por <motivo>` o `Stopping because <motivo>`) con un motivo que kj pueda comprobar en la sesión: un encargo abierto (`kj handoff`), una pregunta para ti que cierra su mensaje, o una tarea en segundo plano que lanzó y aún no ha terminado. Un motivo como «llevamos mucho rato» retiene el turno y le nombra la siguiente card. Una card que el agente no puede hacer pasa a `failed` o `skipped`. Manda el board que kj guarda en esta máquina: una card que ya cerró, o que tiene otra persona, no retiene el turno. Tras 3 retenciones seguidas el gate se aparta y lo deja registrado. `method_gates.continuation`: `block` (por defecto), `warn` u `off`.

## handoff

Lo que solo puede hacer el usuario (un publish, un sello) se registra con `kj handoff add`, y lo vigila el agente para que el usuario no tenga que hacerlo:

- Al terminar un turno, como mucho una vez cada 30 minutos por carril, el turno se retiene una vez: el agente revisa cada encargo pendiente, cierra con `kj handoff done <id>` los que ya están hechos o ya no hacen falta, y termina su mensaje con el resto como últimas líneas, con el paso único que pide cada uno. El trabajo nunca se para por estos.
- Un encargo registrado con `--blocking` es uno sin el que el agente no puede seguir. Mientras esté pendiente, se deniega todo comando de Bash salvo `kj handoff` y toda edición de fichero (otras herramientas, como las llamadas MCP, no se paran): el agente se para y pregunta solo por ese encargo, y lo cierra cuando el usuario lo ha hecho o le dice que siga sin él.

## push-gate

El Sentinel ya no lee `git push` (ADR 0015): lo que comprobaba se impone donde el agente no llega. La rama base está protegida con los checks obligatorios del método, la card y los tests se juzgan al commitear con `kj review`, `pre-push` comprueba la identidad de cada commit que envía, y las cards pendientes de mover impiden terminar el turno (stop gate).

## attribution

La atribución a IA está prohibida por una regla determinista del proyecto, en todas partes, sin escape. Tres capas la imponen: el hook commit-msg la rechaza en los mensajes de commit; el hook pre-commit escanea las líneas AÑADIDAS del diff staged (changelog, docs, comentarios de código, *mencionar* una herramienta sigue siendo legal, atribuir no); y el Sentinel escanea cada comando `gh` que publica texto (crear/editar/comentar/revisar PR/issue/release), incluido el contenido de `--body-file`/`--notes-file`, un fichero ilegible tampoco publica. El CI re-comprueba commits, cuerpo y título del PR. Nació de una pillada real: 15 cuerpos de PR llevaron un pie de atribución porque solo se escaneaban los mensajes de commit (KJC-BUG-0164).

## security-level

ADR 0060: lo que una persona firma en el móvil depende del nivel de seguridad del proyecto, en `.karajan/security-level.json`.

- `critical`, el de por defecto. El móvil firma solo lo que cambia quién gobierna: enrolar un móvil, bajar el nivel, aflojar un gate, una concesión de policy, la excepción de main-guard y cambiar el panel. Los demás actos humanos (`kj harden --commit`, `kj rules approve`, `kj hooks set`, `kj release approve`) se confirman en tu terminal. Un sello de lo que genera kj (hooks, harness, un workflow cuyo único cambio es la versión de kj que fija) se renueva solo en `kj harden`. Un sello que gobierna (la configuración de gobierno, un borrado, cualquier otro cambio de workflow) sigue pidiendo el móvil, y también uno que el CI de la rama base juzgaría con un kj anterior a 5.27.1: el primer resello de cada repo a 5.27.1 o posterior se firma una vez.
- `max`, el modo paranoico. Todo acto humano se firma en el móvil. `kj security max` lo activa, gratis; un repo cuyo registro ya dice `max` lo mantiene.
- `normal`. Sin móvil enrolado, todo acto, también los críticos, se confirma en la terminal; con uno enrolado, el móvil sigue firmando cada acto. Bajar a él es un acto firmado.

`kj security show` dice el nivel vigente y de dónde sale.

## sandbox

`kj harden --sandbox` activa el sandbox de Claude Code en `.claude/settings.local.json` donde puede arrancar en esta máquina. Impide escribir el supervisor (hooks, harness, settings, `kj.config.yml`, `.ragignore`) y la clave del móvil de kj, y fuera del proyecto solo deja escribir el estado de kj y las cachés de paquetes. No bloquea los carriles: ahí a Bash lo contiene el guard de carriles del Sentinel, así que una sesión puede trabajar en su propio carril. `gh *`, `kj review *` y `kj worktree *` se ejecutan fuera del sandbox, pero solo como comando suelto: dentro de `&&` o `;` se quedan dentro, y entonces `kj review` no llega ni a Docker ni a un SonarQube arrancado. En macOS, tu navegador ve el servidor de desarrollo que arranca el agente (`allowLocalBinding`). En Linux, el `localhost` del sandbox es privado y un navegador de fuera recibe «conexión rechazada»: arranca el servidor desde tu terminal, o añade tú ese comando exacto a `excludedCommands`.

## Lo que el Sentinel no ve

El Sentinel lee el texto de un comando Bash, no lo que hace un script. Un script ejecutado por su ruta (`node x.mjs`, `bash x.sh`), cualquier otro intérprete y un script de npm (`npm run build`) pueden escribir ficheros, también en otro carril, sin que los vea. Los hooks de commit y de push, la CI, el sello y los veredictos siguen en pie. Solo el sandbox del host limita lo que escribe un script: actívalo con `kj harden --sandbox`, y `kj doctor` («Host sandbox») dice si está activo o por qué no puede arrancar aquí. Limita la escritura al proyecto y protege el supervisor, pero una sesión abierta en el checkout principal sigue pudiendo escribir en los carriles que cuelgan de él. Sus fricciones son las de [sandbox](#sandbox): `gh` y `kj review` solo se ejecutan fuera de él como comando suelto (unidos a otros se quedan dentro, donde `kj review` no llega ni a Docker ni a Sonar en localhost), y en Linux tu navegador no ve un servidor arrancado dentro.

## report-issue

Una issue para karajan-code sale por `kj report-issue`, nunca por `gh issue create` a mano: el comando sanitiza el informe (sin código del proyecto, rutas ni datos personales) y lo contrasta con las issues ya abiertas, para que el mismo bug no se abra seis veces. El Sentinel deniega un `gh issue create` cuyo `--repo`/`-R` nombre karajan-code y dice el comando que toca; cualquier otro repositorio pasa. Nació de una sesión real que abrió seis issues a mano con kj instalado y nunca endurecido (KJC-BUG-0252).

## escapes

Dentro de la sesión no hay ninguno (ADR 0015): ningún gate lee una bandera que el agente pueda poner. Una cosa queda fuera de esa regla. Tu usuario puede apagar el Sentinel entero arrancando el anfitrión con `KJ_SENTINEL_OFF=1` en su entorno; aun así siguen vigilados los ficheros del supervisor, la configuración de gobierno, la clave del móvil, la atribución a IA, las issues para karajan-code y descartar cambios que la sesión no hizo. Una excepción con fecha a una regla que no sea de seguridad también es tuya: `kj policy grant` es un acto humano, tecleado en tu terminal. Cada decisión que de verdad es del proyecto tiene su cauce, fuera de la sesión:

| Caso | Cauce |
| --- | --- |
| Una regla que se dispara mal | tu usuario corrige `.karajan/policy.yml` por PR |
| El bloqueo del Steward no debe parar el trabajo | tu usuario pone `method_gates.steward` en `inform` |
| Un cambio no cabe en un commit | más commits en la misma PR: el tamaño se mide por commit, no por PR |
| Un falso positivo de privacidad | la lista `allow` de `~/.karajan/privacy.yml` |
| Un cruce entre carriles, o saltarse un hook | tu usuario, en su propia terminal |
| Apagar el Sentinel entero | tu usuario arranca el anfitrión con `KJ_SENTINEL_OFF=1` |
