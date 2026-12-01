# Security Policy

## Supported Versions

| Version | Supported                                                         |
| ------- | ----------------------------------------------------------------- |
| 5.x     | :white_check_mark: (the latest published minor gets the fixes)    |
| < 5.0   | :x:                                                               |

## Reporting a Vulnerability

If you discover a security vulnerability in karajan-code, please report it responsibly.

**Do NOT open a public GitHub issue for security vulnerabilities.**

### How to Report

1. Open a private report via [GitHub Security Advisories](https://github.com/manufosela/karajan-code/security/advisories/new) (Security → Report a vulnerability)
2. Include:
   - Description of the vulnerability
   - Steps to reproduce
   - Potential impact
   - Suggested fix (if any)

If that form is not available, open an issue that only asks for a private contact, with no detail of the vulnerability.

### What to Expect

- **Acknowledgment** within 48 hours
- **Assessment** within 7 days
- **Fix or mitigation** within 30 days for confirmed vulnerabilities
- Credit in the release notes (unless you prefer anonymity)

### Scope

The following are in scope:
- Command injection via task descriptions or config values
- Arbitrary file read/write outside the project directory
- Credential leakage (API keys, tokens) in logs or reports
- MCP server vulnerabilities (unauthorized tool execution)
- Agents started by kj running with more access than declared
- A repository's configuration making kj run commands
- The services kj starts (HU Board, Docker) reachable from outside the machine
- Forged or bypassed review verdicts

The following are out of scope:
- Vulnerabilities in third-party AI CLIs (claude, codex, gemini, aider)
- Vulnerabilities inside the SonarQube image (report to SonarSource; how kj starts it is in scope)
- Denial of service via resource exhaustion (long-running tasks)

What the verdict check proves: a member's account published a verdict for the exact diff of each commit. It does not prove who wrote it: whoever has the author's account can write that review. Where the repo has the Codex GitHub App, its own comment on the PR is the independent trace the check reads beside it. That comment never blocks by itself: what Codex found blocks through its open review threads.

---

# Política de Seguridad

## Versiones Soportadas

| Versión | Soportada                                                                    |
| ------- | ---------------------------------------------------------------------------- |
| 5.x     | :white_check_mark: (la última minor publicada recibe las correcciones)       |
| < 5.0   | :x:                                                                          |

## Reportar una Vulnerabilidad

Si descubres una vulnerabilidad de seguridad en karajan-code, repórtala de forma responsable.

**NO abras un issue público en GitHub para vulnerabilidades de seguridad.**

### Cómo Reportar

1. Abre un reporte privado vía [GitHub Security Advisories](https://github.com/manufosela/karajan-code/security/advisories/new) (Security → Report a vulnerability)
2. Incluye:
   - Descripción de la vulnerabilidad
   - Pasos para reproducirla
   - Impacto potencial
   - Solución sugerida (si la tienes)

Si ese formulario no está disponible, abre un issue que solo pida un contacto privado, sin ningún detalle de la vulnerabilidad.

### Qué Esperar

- **Confirmación** en 48 horas
- **Evaluación** en 7 días
- **Corrección o mitigación** en 30 días para vulnerabilidades confirmadas
- Crédito en las release notes (salvo que prefieras anonimato)

### Alcance

Dentro del alcance:
- Inyección de comandos vía descripciones de tareas o valores de configuración
- Lectura/escritura arbitraria de ficheros fuera del directorio del proyecto
- Fuga de credenciales (API keys, tokens) en logs o informes
- Vulnerabilidades del servidor MCP (ejecución no autorizada de herramientas)
- Agentes lanzados por kj que se ejecutan con más acceso del declarado
- Configuración de un repositorio que hace que kj ejecute comandos
- Servicios que arranca kj (HU Board, Docker) accesibles desde fuera de la máquina
- Veredictos de review falsificados o eludidos

Fuera del alcance:
- Vulnerabilidades en CLIs de IA de terceros (claude, codex, gemini, aider)
- Vulnerabilidades dentro de la imagen de SonarQube (reportar a SonarSource; cómo la arranca kj está dentro del alcance)
- Denegación de servicio por agotamiento de recursos (tareas de larga duración)

Qué prueba el check de veredictos: que la cuenta de un miembro publicó un veredicto para el diff exacto de cada commit. No prueba quién lo escribió: quien tenga la cuenta del autor puede escribir esa review. Donde el repo tiene la GitHub App de Codex, su propio comentario en la PR es la huella independiente que el check lee al lado. Ese comentario nunca bloquea por sí solo: lo que Codex encontró bloquea a través de sus hilos de review abiertos.
