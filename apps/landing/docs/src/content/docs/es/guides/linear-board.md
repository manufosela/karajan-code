---
title: "Linear como board de kj"
description: Usar un equipo de Linear como el board con el que gobierna kj en lugar del HU Board local, cómo se activa, cómo entra cada persona y qué pedirle a tu agente.
---

kj guarda cada trabajo como una card. Por defecto las cards viven en el HU Board de tu máquina; con el backend de Linear viven en tu equipo de Linear, así que todo el equipo ve las mismas cards y kj gobierna con ellas.

## Qué es

Con `backend: linear`, cada card de kj es una issue de un equipo de Linear que lleva una etiqueta, `kj:hu` por defecto. Para ti y para tu agente no cambia nada más:

- `kj hu add`, `kj hu move`, `kj hu list` y `kj hu take` funcionan igual que con el board local, ahora sobre issues de Linear.
- El id de la card es el identificador de Linear, por ejemplo `ENG-123`, y la rama lo lleva como siempre.
- El [Sentinel](/docs/es/guides/sentinel/) busca la card en Linear antes de dejar que el agente edite código.

## Activarlo en un repo

Ejecuta `kj hu backend linear --team ENG` en el repo, con la clave de tu equipo en lugar de `ENG`, o `kj init`, que ahora pregunta qué board usar (local, github o linear) al activar el HU Board. Los dos escriben `.karajan/board.yml`; sin `--team` el fichero dice `team: TEAM`, así que pon ahí la clave de tu equipo antes de commitearlo:

```yaml
backend: linear
linear:
  team: ENG            # la clave del equipo: los ids son tipo ENG-123
  label: kj:hu         # opcional, es el valor por defecto
  states: { pending: Todo, running: In Progress, done: Done, failed: Canceled, skipped: Backlog }
  users: { <identidad de kj>: <email de linear> }   # opcional
```

- `team` es la clave del equipo de Linear; `states` dice qué estado de Linear corresponde a cada estado de kj; `users` asocia una identidad de kj con el email de esa persona en Linear, para que kj pueda asignarle la issue.
- El fichero va al repo por pull request, como cualquier otro cambio. Nunca lleva credenciales: kj rechaza una clave que lo parezca.

## Una vez por equipo: la app OAuth

kj no trae ningún client id propio. El admin del equipo registra una app OAuth de Linear, una sola vez:

1. En Linear, abre los ajustes del workspace, luego la sección API, y crea una aplicación OAuth nueva.
2. Pon como URL de callback (redirect) exactamente `http://localhost:41917/callback`. kj escucha ahí durante `kj login linear`.
3. Es un cliente público: kj entra con PKCE y nunca envía un client secret, así que nadie del equipo necesita el secret.
4. Comparte el client id de la app con el equipo **en privado**, en un gestor de contraseñas o un canal privado. Nunca lo pongas en el repo, en una issue, en una pull request, en una wiki ni en una web pública.

## Cada persona: entrar una vez

1. Dale a kj el client id del equipo, de una de estas formas:
   - exporta `LINEAR_CLIENT_ID=<client id>` en tu shell;
   - o ejecuta `kj login linear --client-id <client id>`, que lo guarda para las siguientes veces;
   - o responde a la pregunta que hacen `kj hu backend linear` y `kj init` en la terminal.
2. Ejecuta `kj login linear`. Abre Linear en tu navegador, aceptas, y kj guarda el token en `linear-credentials.json` del home de Karajan (permisos 0600). El token se renueva solo.
3. Para salir, ejecuta `kj logout linear`.

El token nunca va a un yml, al repo ni a la web. Para CI, o si prefieres una clave, `LINEAR_API_KEY` sigue valiendo, y manda cuando están las dos.

`kj login linear` abre tu propio navegador, así que lo tecleas tú en tu terminal: este paso no lo puede hacer tu agente por ti.

## Qué pedirle a tu agente

| Tú dices | Tu agente ejecuta |
|---|---|
| «Usa Linear como board de kj para este repo, equipo ENG.» | `kj hu backend linear --team ENG`, y abre la pull request con `.karajan/board.yml`. |
| «Crea la card de esta tarea.» | `kj hu add` |
| «Coge ENG-123.» | `kj hu take ENG-123`, que la pasa a running. |
| «¿Qué cards hay en curso?» | `kj hu list` |

## Conviene saber

- kj solo toca las issues que llevan la etiqueta configurada: se niega a mover o asignar cualquier otra.
- Linear tiene un solo responsable por issue, así que si dos personas cogen la misma card a la vez, gana la última escritura y a la otra se le dice quién la tiene.
- Una issue recién creada puede tardar un momento en salir en `kj hu list`: la búsqueda de Linear va un poco por detrás.
- Una card movida a mano a un estado que no está en `states` se lee por el tipo de ese estado, así que `kj hu list` no la pierde.

Vuelve al [board](/docs/es/pieces/board/) o a la [referencia de comandos](/docs/es/v4/commands/).
