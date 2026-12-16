---
title: Los gates
description: Gates deterministas en git hacen el falso verde estructuralmente imposible.
---

Todo lo demás en Karajan son consejos a una IA. Los gates no: corren en git, son deterministas, y ningún modelo, por listo que sea, puede convencerlos. Esta es la lección sobre la que se construyó la v4: una demo real produjo una vez un run marcado "approved" con cero pasadas del reviewer. El arreglo no fue un prompt mejor; fue mover la garantía a git.

## En la práctica, desde tu agente

No tocas nada de esto. Le pides a Claude Code, Codex, Antigravity o el asistente de VS Code que construya algo. Antes de que su commit pueda entrar, una IA **distinta** revisa el cambio exacto, y ves el veredicto ahí mismo en la sesión:

```
✓ APPROVED by codex (diff 82a5504c1e9f) [root]
```

Ante un rechazo, tu agente lo corrige y se vuelve a revisar; el commit solo entra cuando una IA distinta ha aprobado **esos bytes exactos**. Abre el [HU-Board](/docs/es/guides/hu-board/): la vista **Governance** enseña la policy, el acta de decisiones y su ancla, y `kj stage` enseña cada veredicto de review en cuanto llega. No instalas nada ni escribes nada, la garantía simplemente se sostiene mientras trabajas.

## Bajo el capó, pruébalo tú mismo

¿Quieres ver el mecanismo? Cada comando corre en tu máquina, nada sale de ella:

```sh
kj review --install-gate      # escribe el marcador .karajan/review-gate; commitéalo y el equipo lo hereda
# …prepara un cambio (stage)…
kj review --staged            # una IA DISTINTA revisa el diff exacto y registra el veredicto
ls .karajan/reviews/          # un <sha256>.json por diff revisado, el propio almacén de veredictos
kj review --check             # ¿hay veredicto approved para lo que está staged ahora? (exit 0/1)
git commit -m "feat: …"       # el hook pre-commit corre --check por ti; sin veredicto, no hay commit
```

Abre un veredicto para ver qué se decidió, y contra qué bytes exactos:

```sh
cat .karajan/reviews/<hash>.json   # { verdict, reviewer, diffHash, summary, confidence }
```

Cada decisión, cada deny, cada excepción, el propio allow del commit, se sella en el acta encadenada por hash, donde editar el pasado rompe la cadena:

```sh
kj policy report              # un informe legible; una cadena manipulada sale con exit 1
```

Las reglas que hay detrás de esas decisiones, las excepciones y la propia cadena se explican en [Gobernanza](/docs/es/v4/governance/).

## El gate de revisión (pre-commit)

Con `.karajan/review-gate` commiteado (lo escribe `kj review --install-gate`; el gate actúa cuando el marcador está en HEAD, así que todo el equipo lo hereda):

1. Tu agente prepara un diff y ejecuta `kj review --staged` → SonarQube escanea primero los ficheros cambiados (pre-gate determinista: los findings BLOCKER/CRITICAL rechazan en el acto, sin gastar un token del reviewer), después una IA **distinta de él** revisa y registra el veredicto en `.karajan/reviews/<sha256-del-diff>.json`, estampado con el workspace desde el que corrió (`[root]` o `[worktree:<nombre>]`).
2. `git commit` dispara el pre-commit → `kj review --check` verifica que existe un veredicto **approved** para los bytes staged **exactos**.
3. Sin veredicto, veredicto caducado o rechazado → el commit no entra. Corregir, re-revisar, reintentar.

¿Rechazado pero el agente discrepa? `kj solomon` trae una tercera IA a arbitrar; un fallo approve registra un veredicto que abre el gate, auditable, con el conflicto completo adjunto. Los hallazgos de seguridad quedan fuera: sin arbitraje y sin anulación, siempre.

## Los otros gates

- **Rama primero**: el hook pre-commit rechaza los commits directos en la rama base, sin escape (ADR 0015); la rama base solo avanza por PR.
- **Garantía de board**, `kj env install` verifica que existe vía de acceso operativa al board declarado del proyecto (Linear, el recomendado; el HU Board de kj cuando no hay Linear; u otro board vía MCP/token de API) y bloquea con los pasos exactos cuando no la hay. No existe `none`: Karajan no funciona sin board.
- **Política de commits**: cabecera de 100 caracteres como máximo y sin atribución a IA, siempre; también la cabecera Conventional Commits, salvo que la convención del proyecto sea `free` o su propio commitlint (`kj gates value commit-convention`).
- **Guards personales encadenados**, si tu máquina tenía hooks globales de git antes de Karajan, los hooks generados también los llaman. Activar Karajan añade protecciones; jamás quita las tuyas en silencio.
## Opt-outs honestos

Cada gate es visible y reversible desde tu propia terminal: commitea el borrado del marcador, quita `core.hooksPath` o no instales el gate. Borrar el marcador sin commitearlo no cambia nada, y a una sesión de agente se le deniega todo esto. La promesa de Karajan no es que no puedas desactivarlo; es que **puedes verificar, en el repo, que nada saltó la revisión mientras estuvo activo**. La confianza pasa a ser una pregunta de `git log`.
