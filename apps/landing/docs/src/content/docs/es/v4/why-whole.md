---
title: Por qué Karajan se instala entero
description: Qué instala Karajan en tu máquina, para qué sirve cada pieza y por qué hay una sola instalación para todos.
---

Karajan tiene una sola instalación, y ofrece las mismas herramientas a todo el mundo: nadie elige piezas de un menú. Esta página cuenta qué se instala, para qué sirve cada cosa, qué te pide la contraseña y por qué la instalación es entera a propósito.

Aun así, hay cosas que cambian lo que acaba en cada máquina:

- **El proyecto.** Lighthouse solo se ofrece en proyectos frontend o fullstack.
- **La plataforma.** El `sonar-scanner` nativo solo se pide en ARM64, y en macOS y Windows Docker lo instalas tú.
- **Lo que eliges.** Una herramienta que rechazas en su pregunta, o un paso que te saltas con una opción como `kj init --no-ollama`, se queda fuera.
- **El binario solo CLI.** `--standalone` instala un único binario para máquinas donde no quieres Node, como explica la [página de instalación](/docs/es/v4/install/).

`kj doctor` revisa cada herramienta de la lista de abajo y, si falta alguna, dice cómo instalarla.

## Qué se instala

`kj install-tools` recorre esta lista, en este orden. Antes de cada instalación que hace por sí mismo, pregunta: con git, los CLI de agente, Semgrep, OSV-Scanner, Lighthouse, Docker y SonarQube enseña antes el comando exacto, y con RTK, Squeezr y QMD no enseña ninguno. Con `--yes` responde que sí a las preguntas de las herramientas que corresponden a tu proyecto y tu plataforma; no instala lo que kj te deja a ti, como Docker en macOS y Windows. Sin terminal toma la respuesta por defecto.

| Pieza | Para qué sirve |
|---|---|
| git | Karajan trabaja sobre repositorios git, y sus controles son hooks de git. |
| Los CLI de agente: Claude Code (`claude`) y Codex (`codex`) | El panel por defecto: claude escribe el código y codex lo revisa. Antigravity (`agy`) está soportado, pero no se instala por defecto. |
| Semgrep (`semgrep`) | Encuentra patrones de código inseguros o erróneos, sin usar ningún modelo. |
| OSV-Scanner (`osv-scanner`) | Comprueba tus dependencias contra la base de datos de vulnerabilidades conocidas. |
| Lighthouse (`lighthouse`) | Mide el rendimiento y la accesibilidad de una página web. Solo se ofrece cuando kj detecta un proyecto frontend o fullstack; `kj install-tools --only lighthouse` lo instala de todos modos. |
| Docker (`docker`) | Ejecuta SonarQube y Ollama en contenedores. |
| SonarQube (`sonar`) | Análisis estático del código: bugs, código difícil de mantener y el quality gate. Corre en Docker. |
| RTK (`rtk`) | Acorta la salida de los comandos de terminal antes de que la lea el agente. |
| Squeezr (`squeezr`) | Comprime el contexto que el agente manda al modelo. |
| QMD (`qmd`) | Búsqueda local en documentación, notas y decisiones pasadas. |

Con la instalación llegan otras piezas que no están en esa lista:

| Pieza | Para qué sirve |
|---|---|
| Node.js | kj funciona con Node 22.12 o posterior. `install.sh` usa el tuyo si funciona. Si en la máquina no hay ninguno que funcione, descarga el Node LTS oficial, comprueba su checksum y lo deja en `~/.karajan/node`, sin tocar nada del sistema. |
| Ollama y su modelo de embeddings (`nomic-embed-text`) | Convierte el código en vectores para que el RAG del código pueda buscar por significado. `kj init` lo arranca en un contenedor de Docker (`kj-ollama`) y descarga el modelo. `kj init --no-ollama` se lo salta. |
| El embedder ONNX integrado | Si Ollama o Docker no pueden funcionar en la máquina y no has elegido embedder, `kj env install` indexa el RAG con un embedder que corre dentro de kj, en la CPU. La elección queda guardada en la configuración del proyecto. |
| PostgreSQL | La base de datos de SonarQube. La configuración de Docker que trae Karajan (`templates/docker-compose.sonar.yml`) la levanta junto a SonarQube. |
| El `sonar-scanner` nativo | Solo se pide en ARM64. La imagen del scanner solo existe para amd64, y en ARM64 Docker la ejecuta emulada, donde puede fallar o quedarse sin memoria. Con Homebrew, kj ofrece `brew install sonar-scanner`; sin él, te da la página de descarga. |

## Qué te pide la contraseña

Algunos pasos necesitan `sudo`. kj los ejecuta en tu propia terminal, así que `sudo` te pide la contraseña a ti y kj nunca la ve. Cuando un paso te necesita, kj se para con el código de salida 3 y te enseña los comandos exactos.

- **git en Linux** con apt o dnf (`sudo apt-get install -y git`). Con brew, scoop o choco no hace falta `sudo`.
- **Docker en Linux**, con el paquete de la distribución o con el script oficial de get.docker.com, que se descarga a un fichero y se ejecuta con `sudo`. En este paso y en el de git con `sudo`, la respuesta por defecto es que no. En macOS y Windows kj no instala Docker: te manda a su documentación.
- **Semgrep en Linux** sin pipx: kj instala antes pipx con apt o dnf, y eso necesita `sudo`.
- **SonarQube en Linux** necesita `vm.max_map_count` a 262144 o más. Si está por debajo, se arregla con `sudo sysctl -w vm.max_map_count=262144`.

El Node de `~/.karajan/node` no necesita `sudo`.

## Por qué importan los tokens

Karajan está pensado para suscripciones, como los planes de Claude y de Codex. Cada tarea pone a trabajar a varios agentes (el coder, el revisor, el tester y otros) con tu propio plan. Cada token que gastan cuenta para los límites de ese plan.

Por eso la instalación incluye las herramientas que gastan menos tokens. RTK acorta la salida de los comandos antes de que la lea el agente. Squeezr comprime el contexto que el agente manda al modelo.

## Por qué las herramientas de búsqueda y de calidad

El RAG del código indexa tu proyecto. El agente le pregunta en vez de leer un fichero tras otro, y la respuesta sale de tu código, no de una suposición. QMD hace lo mismo con tu documentación, tus notas y tus decisiones pasadas.

SonarQube, Semgrep y OSV-Scanner encuentran problemas sin gastar tokens: son programas, no modelos. SonarQube se ejecuta antes de la revisión de la IA, así que el revisor no gasta su turno en lo que ya encontró un escáner.

## Por qué la revisión y la KX

La revisión la hace una IA distinta de la que escribió el código. Un modelo no aprueba su propio trabajo. Con un solo agente instalado, kj sigue adelante, lo dice y marca el veredicto como la misma IA.

Una revisión aprobada significa lo mismo en cada máquina de un equipo cuando todas tienen la instalación entera, y por eso la instalación es entera. Si cada persona eligiera sus piezas, una aprobación en una máquina podría llegar sin un escáner que otra sí ejecuta, o con otro RAG.

Además hay un único Karajan que probar, documentar y mantener, no un menú de piezas opcionales donde cada combinación se comporta a su manera.

A esto lo llamamos la KX, la experiencia Karajan. No es una función nueva: es el nombre de lo que la instalación entera ya hace.

## Propón una herramienta mejor

Si crees que otra herramienta hace mejor alguno de estos trabajos, abre una Discussion de GitHub en [manufosela/karajan-code](https://github.com/manufosela/karajan-code/discussions). Di qué pieza sustituye y qué mejora. Si el cambio se acepta, se aplica a todo el mundo, porque la instalación es una sola para todos.
