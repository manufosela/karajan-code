---
title: Patrones de coordinación
description: Qué patrones de coordinación de agentes forman parte de cada card, cuáles lanzas tú o tu agente, cuáles no usa kj y por qué.
---

Hay varias formas conocidas de hacer que agentes de IA trabajen juntos. Esta página dice cuáles usa kj, quién lanza cada una y por qué deja fuera las demás. Los nombres son los genéricos.

Una **card** es una tarea de tu tablero, y su **ciclo** es la cadena de pasos que la lleva desde los tests hasta la pull request. Tú o tu agente ponéis en marcha el ciclo con `kj test --card <id> --cycle`. A partir de ahí, cada paso lanza el siguiente.

## Parte de cada card

### Orquestación predefinida y trabajo secuencial

El orden de los pasos está escrito de antemano y se ejecutan uno detrás de otro. En el ciclo, el código lee el resultado de cada paso y elige el siguiente: tests, código, revisión, commit y pull request, con la vuelta atrás cuando algo falla. `kj hu events --card <id> --follow` muestra cada paso según ocurre. Sin `--cycle`, cada comando hace su paso y se para.

### Generador y crítico

Un agente hace el trabajo y otro busca lo que está mal. `kj code --card <id>` hace que el coder escriba el cambio, y `kj review --staged` hace que otra IA revise el diff preparado exacto. Cuando el revisor es la misma IA que el coder, kj lo dice y marca el veredicto.

### Refinamiento iterativo con límite

El trabajo vuelve atrás con los hallazgos hasta que se aprueba, con un límite. Una revisión rechazada pasa a `kj code --card <id> --retry`, o a `kj test --card <id> --retry` cuando el hallazgo está en los tests. Tras 3 rechazos en la rama desde su última aprobación o decisión, Solomon, el árbitro, decide con `kj solomon`.

### Router (enrutador)

Una regla envía cada tarea al modelo que le corresponde. El nivel de la card (trivial, standard o deep), que se pone con `kj hu add --tier <level>`, elige el modelo del coder en `kj code --card <id>`: trivial y standard tienen cada uno su modelo, y deep empieza con el modelo por defecto del agente del coder. Un reintento después de un rechazo va al modelo más capaz. Si has elegido un modelo para el coder, se usa el tuyo.

### Estado compartido (blackboard)

Los agentes no hablan entre sí: cada uno lee lo que los demás han dejado escrito. La card está en tu tablero. El contrato de tests, los veredictos de las revisiones y los eventos de la card son ficheros dentro de `.karajan/`, y cada paso lee los que necesita. `kj hu events --card <id>` imprime los eventos.

### Guardarraíl

Una comprobación ajena al modelo detiene lo que no está permitido. En Claude Code, el [Sentinel](/docs/es/guides/sentinel/) comprueba las acciones del agente antes de que se ejecuten. Con cualquier agente, los [gates de git](/docs/es/v4/gates/) que instala `kj harden` comprueban cada commit: si `kj review --check` no encuentra un veredicto aprobado para el diff preparado, el commit no entra.

### Una persona en el proceso (human in the loop)

Algunas decisiones son de una persona. El ciclo se para y la espera cuando, por ejemplo, Solomon pide revisión humana o el revisor repite un hallazgo en el que Solomon ya le dio la razón. Termina en la pull request y no la mergea. Fuera del ciclo, hay dos actos que se rechazan si los intenta un agente: sellar los ficheros del supervisor con `kj harden --commit` y aprobar una [release](/docs/es/guides/coordinated-release/) con `kj release approve <issue>`.

### Debate, en un caso

Dos agentes defienden posturas opuestas y un tercero decide. Solo ocurre cuando hay una disputa: el coder no está de acuerdo con un hallazgo de la revisión o con un test, y da sus razones en vez de cambiar ficheros. El ciclo lanza entonces `kj solomon --cycle`, y Solomon decide.

## A petición, o usados en parte

El ciclo de la card no lanza ninguno de estos patrones. El que ocurre por sí solo es el último, la transferencia a un agente de reserva.

### Planificador y ejecutor

Un agente escribe el plan y otro lo lleva a cabo. Tú o tu agente lanzáis `kj hu add --from <file>` con la petición en un fichero, y el rol card-writer escribe la card, o varias. El coder implementa cada una después, en su propio ciclo.

### Consenso

Varios agentes discuten hasta ponerse de acuerdo. Tú o tu agente lanzáis `kj notebook --card <id>` antes de los tests: el coder, el revisor y Solomon acuerdan los casos de uso, los casos límite, la seguridad y las reglas de la card. Tienen 3 rondas como máximo. Si no hay acuerdo, se para sin contrato. No se aplica a las cards triviales.

### Explorar alternativas con un juez

Varios agentes resuelven la misma tarea por separado y un juez compara los resultados. El ciclo de la card no lanza `kj tournament` en ninguno de sus modos: tú o tu agente ejecutáis cada comando.

- `kj tournament --coders <csv>` da la misma tarea a dos o más coders.
- `kj tournament --score <id>` compara sus resultados sin ningún modelo.
- `kj tournament --judge <id>` hace que una IA que no ha participado ordene a los que pasan los tests. Si declara un empate, o su ganador no es el de la puntuación, el comando se para con un error y no nombra ganador.
- `kj tournament --crown <id>` revisa el diff del ganador y lo commitea en su carril solo si se aprueba.
- `kj tournament --design --card <id>` compara dos diseños para una card, antes de escribir código. No implementa nada.

### Agente como herramienta

Un agente llama a otro para un trabajo concreto y usa su respuesta. Tú o tu agente lanzáis `kj agent run <agent> <task>`. kj lo ejecuta y devuelve la salida; quien lo ha llamado decide qué hacer con ella.

### Equipo rojo (red team)

Una parte busca cómo romper lo que ha construido la otra. kj lo usa en parte: `kj audit --security` pasa escáneres y después una IA que busca agujeros de seguridad en el código. Es de solo lectura y no ataca una aplicación en marcha. Lo lanzáis tú o tu agente; el método de kj lo pide antes de la revisión cuando una tarea toca autenticación, datos que introduce el usuario, secretos, red o dependencias.

### Trabajo en paralelo

Varios agentes trabajan a la vez. kj lo usa en parte: entre cards, no entre los pasos de una misma card. Tú o tu agente abrís un [carril](/docs/es/guides/lanes/) para cada card con `kj hu start <id>`, y cada carril tiene su carpeta y su rama. Los coders de `kj tournament` también trabajan a la vez, cada uno en su carril.

### Transferencia

Un agente pasa su trabajo a otro. kj lo usa en un caso: cuando el agente de un paso se queda sin cuota, el agente de reserva que has configurado para ese rol hace el mismo paso. kj lo hace por sí solo en pasos como `kj code`, `kj test`, `kj review` y `kj solomon`. Si no hay ninguno configurado, puede que no haya quien lo releve y que el paso falle. Ningún agente decide pasar su trabajo a otro.

## Patrones que kj no usa

- **Supervisor.** Una IA reparte el trabajo y decide quién hace qué. En kj el siguiente paso lo decide el código, así que ningún modelo puede saltarse uno.
- **Jerarquía de supervisores.** IAs supervisoras al mando de otras IAs supervisoras. El motivo es el mismo: cada nivel sería otro modelo capaz de saltarse un paso.
- **Enjambre (swarm).** Muchos agentes se organizan solos, sin un orden fijo. Nadie respondería del orden ni del resultado.
- **Subasta.** Los agentes pujan por cada tarea y se la lleva la mejor oferta. En kj, el panel de agentes lo elige una persona.
- **Votación.** Varios agentes votan y gana la mayoría. En kj, un solo hallazgo bien fundado detiene un commit; una mayoría podría dejar en minoría al único agente que vio el fallo.
- **Chat de grupo libre.** Todos los agentes hablan en una misma conversación. En kj, los turnos se escriben y van en orden; una conversación compartida llenaría el contexto de todos los agentes.
- **Bus de eventos.** Los agentes se suscriben a eventos y reaccionan a ellos. En kj, cada paso lanza el siguiente, y los eventos son un registro.
- **Map-reduce.** Un trabajo se corta en partes iguales, se hacen a la vez y se juntan al final. Una card no es un montón de partes iguales: se divide por propósito.
