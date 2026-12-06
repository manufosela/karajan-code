// KJC-TSK-1626 (asked by the maintainer on 2026-11-14): the cast legend in English and Spanish.
// legend.js holds the English cards; here, their Spanish, card by card and mark by mark in the
// same order. Pure: legend-panel.js asks for the cards in the language picked.
import { CARDS, KINDS } from './legend.js';

export const LANGS = ['en', 'es'];

const KINDS_ES = { agent: 'Agente', crew: 'Tripulación', piece: 'Pieza del método', tool: 'Herramienta', thing: 'En la nave' };
const LABELS = {
  en: { title: 'The cast', close: 'Close', does: 'Does', when: 'Comes out', calledBy: 'Called by', marks: 'Its marks' },
  es: { title: 'El reparto', close: 'Cerrar', does: 'Qué hace', when: 'Cuándo sale', calledBy: 'Quién lo llama', marks: 'Sus marcas' },
};

const COLOUR = ['Figura y color', 'Cabeza cuadrada y dos piernas, nunca el robot de Karajan; todo el cuerpo del color de su IA: Claude naranja, Codex lila, agy menta, Gemini azul, Aider amarillo, Copilot morado, Kimi rosa, OpenCode cian, Qwen lima; cualquier otra, gris.'];
const BACKPACK = ['Mochila', 'Del color de la persona para la que trabaja y con su emblema: todos los robots de una persona llevan la misma.'];
const LAPTOP = ['Portátil', 'Abierto y encendido en el color de su IA mientras teclea.'];

/** id: [name, does, when, calledBy, [[mark, means], …]] */
const ES = {
  host: ['Anfitrión', 'Tu propia sesión de IA (Claude Code y similares): trabaja el carril y llama a los demás.', 'Mientras tu sesión trabaja en ese carril; sale por la puerta cuando la sesión acaba.', 'Tú, al abrir una sesión. Antes de una card va al atril a por sus skills.', [
    ['Tamaño', 'Más grande que todos los demás.'], COLOUR, ['Holograma sobre la cabeza', 'Tu emblema (o tu inicial), girando despacio: de quién es el anfitrión.'],
    ['Placa del pecho', 'Tu emblema otra vez, en tu color.'], BACKPACK, ['Rótulo', 'El login de su dueño. «waits for you» en ámbar, «waits for a process» en azul, «resting» en gris (abierta, sin nada que hacer), «done» en verde (sin trabajo pendiente).'],
    ['Mano levantada y «!» ámbar', 'Te espera a ti: se gira hacia ti, levanta la mano y el «!» late.'],
    ['Reloj de arena azul', 'Espera a un proceso (CI, un job, una tarea en segundo plano); el reloj gira.'],
    ['Check verde', 'Ya no le queda trabajo: no espera nada.']]],
  teammate: ['Anfitrión de un compañero', 'El anfitrión de otra persona del mismo repositorio, en directo desde su board.', 'Mientras su sesión trabaja; está en el carril de su card.', 'Tu compañero. Su board solo comparte rol, carril, card, modelo y avatar.', [
    ['Mochila y holograma', 'En su color y con su emblema, nunca los tuyos.'], ['Rótulo', 'Su login de GitHub.']]],
  coder: ['Coder', 'Escribe el código de una card con contexto limpio y el modelo que pide su nivel.', 'Entra por la cabina, va a su mesa y sale por la cabina al terminar.', 'Karajan, cuando el anfitrión lanza kj code.', [
    COLOUR, BACKPACK, LAPTOP]],
  reviewer: ['Revisor', 'Revisa el diff exacto de una card: una IA distinta de la que lo escribió.', 'Entra por la cabina, se sienta en su puesto del carril mientras revisa y sale por la cabina.', 'Karajan, cuando el anfitrión lanza kj review.', [
    COLOUR, BACKPACK, LAPTOP]],
  solomon: ['Solomon', 'Arbitra: una tercera IA decide cuando el coder y el revisor no se ponen de acuerdo.', 'Solo cuando las iteraciones de revisión acaban sin acuerdo; entra por la cabina y sale por ella cuando dictamina.', 'Karajan (kj solomon), nunca el coder ni el revisor.', [
    ['Túnica y corona', 'El rey Salomón, el juez.'], COLOUR, BACKPACK]],
  subagent: ['Subagente', 'Un ayudante que el anfitrión abre para un encargo: una búsqueda, una revisión, un plan.', 'Brota de su anfitrión y forma en filas a su lado, hacia el centro del taller, hasta acabar el encargo.', 'El anfitrión, con su herramienta Agent.', [
    ['Tamaño', 'Pequeño: trabaja para el anfitrión.'], BACKPACK]],
  wardrobe: ['Lo que lleva un agente', 'Dice de un vistazo con qué modelo y esfuerzo trabaja un agente.', 'En todo agente cuyo modelo conoce el board.', 'El modelo y el esfuerzo con que se lanzó.', [
    ['Birrete', 'Fable.'], ['Gafas redondas', 'Opus.'], ['Auriculares (la banda oscura sobre la cabeza)', 'Sonnet.'], ['Gorra', 'Haiku.'],
    ['Complexión', 'Su esfuerzo: fuerte en high o más, tal cual en medium, delgado en low.']]],
  conductor: ['Karajan', 'Dirige el método: lanza a los agentes y reacciona a lo que decide el método.', 'Siempre, en su fila detrás de los talleres, entre su equipo y los puestos.', 'Un veredicto de revisión, un commit en los gates o un sello del Ledger lo giran hacia ese carril.', [
    ['Verde, con batuta', 'Agita la batuta cuando el trabajo pasa y levanta la mano cuando no.']]],
  rag: ['kaRAGan', 'La memoria: responde preguntas sobre el código desde el índice del proyecto.', 'Lleva la respuesta al carril que preguntó; durante una reindexación teclea allí.', 'kj rag query y kj rag index.', [['Ámbar', 'Su color, también el de su portátil.']]],
  watch: ['kaWATCHan', 'El vigilante de los repositorios y guardián del contador de versión.', 'Tras una release va al contador y pone la versión nueva.', 'Una release.', [['Azul', 'Su color.']]],
  'wall-drone': ['Dron del muro', 'Lleva las tarjetas entre el muro de tareas y los carriles: una nueva o terminada al muro, una empezada a su carril.', 'Descansa en su plataforma encima del muro; vuela cada recado a la vista, uno detrás de otro.', 'Una tarjeta creada, empezada o terminada.', [
    ['Cabeza de Karajan', 'Al estilo de Karajan: su cabeza, ribetes verdes, rotores protegidos y una pinza para las tarjetas.']]],
  plumber: ['Fontanero', 'Arregla el pipeline de un carril: trabaja en su cinta mientras su CI está fallado.', 'Cuando falla el pipeline de un carril; vuelve a la cabina en cuanto corre o pasa de nuevo.', 'El pipeline de la PR abierta del carril.', [
    ['Gris', 'Un robot gris sin más: no es una IA ni trabaja para nadie en concreto.'], ['Peto y casco', 'Peto azul y casco amarillo: el operario de la nave.'],
    ['Llave de tubo', 'En la mano derecha; la mueve mientras trabaja en la cinta.']]],
  coffee: ['Carrito de café', 'Lleva una taza de café al anfitrión que espera, y se la recoge de la mesa cuando vuelve a trabajar.', 'Cuando un anfitrión lleva dos minutos esperando, a ti o a un proceso: un solo carrito los sirve de uno en uno, primero la espera más larga.', 'La espera del anfitrión, cuando dura y cuando acaba.', [
    ['Pajarita y paño', 'Pajarita negra y un paño blanco sobre el brazo: el camarero de la nave.'],
    ['Taza en la mano', 'Un anfitrión con taza está esperando.'],
    ['Taza en la mesa', 'El anfitrión ha vuelto a trabajar y la ha dejado ahí, hasta que el carrito viene a recogerla.']]],
  // KJC-TSK-1869: el semáforo está en cada bloque, no en un poste.
  tdd: ['TDD','Primero el test que falla, y la suite nunca en rojo.', 'En cada bloque: su propio semáforo muestra los tests de ese carril.', 'El método, en cada cambio.', [['Semáforo en cada bloque', 'Ámbar mientras corren los tests de ese carril; después, verde si pasan o rojo si fallan; apagado en reposo.']]],
  sentinel: ['Sentinel', 'Revisa cada llamada a herramienta del anfitrión contra el método y para las que lo rompen.', 'Desde el mirador, lanza desde los ojos un rayo dorado de vigilancia al anfitrión cuya llamada revisa; su luz parpadea en cada llamada que deja pasar.', 'Cada llamada a herramienta. Mientras responde a una denegación, su rayo se vuelve rojo.', [['Gabardina y lupa', 'Karajan de detective: vigila cada movimiento.']]], // KJC-TSK-1873
  review: ['Revisión IA', 'Otra IA revisa el diff exacto; su veredicto queda atado a él.', 'Va a un carril solo para sellar un veredicto y vuelve a su puesto. Con varias a la vez, un fantasma transparente guarda su puesto.', 'kj review, antes de cada commit.', [['Juez con mazo', 'Karajan de juez, con toga y chorrera: su veredicto queda atado al diff.']]],
  gates: ['Gates', 'Solo dejan entrar un commit con el veredicto de otra IA; main solo avanza por PR.', 'En su puesto; el borde trasero del taller del carril se enciende con cada commit, y ella se enciende (dorado) o destella en rojo en su puesto.', 'Cada commit y cada push.', [['Portero con barrera', 'Karajan de portero: ningún commit entra sin veredicto.']]],
  sonar: ['SonarQube', 'Análisis estático y una barrera de calidad sobre el código que cambias.', 'En cada bloque: una luz junto al semáforo de TDD muestra el análisis de ese carril.', 'El método, antes de un commit.', [['Luz en cada bloque', 'Azul y parpadeando mientras analiza; después, verde si pasa la barrera o roja si no; apagada en reposo.']]], // KJC-TSK-1875
  ledger: ['Ledger', 'Sella cada comando, veredicto y excepción en una cadena de hashes: el pasado no se reescribe sin que se vea.', 'En el mirador; con cada sello del trabajo de un carril lanza un rayo ámbar a su bloque, que acaba en verde o en rojo.', 'Cada evento sellado.', [['Contable con libro', 'Karajan de contable, con visera: sella cada apunte en su libro.']]], // KJC-TSK-1873, KJC-TSK-1874
  steward: ['Steward', 'Vuelve a verificar las garantías según su calendario; la evidencia caducada deja de contar.', 'En el mirador; cuando comprueba el trabajo de un carril lanza un rayo morado a su bloque, que acaba en verde o en rojo.', 'Su calendario.', [['Mayordomo con bandeja', 'Karajan de mayordomo: mantiene la casa en orden según su calendario.']]], // KJC-TSK-1873, KJC-TSK-1874
  atril: ['atril', 'El atril: skills, comandos y subagentes, cargados cuando una tarea los necesita.', 'Siempre, junto a kaRAGan. Un anfitrión lee en él antes de empezar una card.', 'kj hu start, cuando una card trae skills.', []],
  wall: ['Tablero de tareas', 'Las cards del proyecto en tres columnas: por hacer, en curso, hechas.', 'Siempre, en la fila de Karajan, después de los puestos.', 'El board; el dron del muro clava y recoge sus cards.', []],
  release: ['Listo para release', 'Una mesa con las cards hechas desde la última release, y el contador con esa release.', 'Siempre; la pila crece con cada card hecha.', 'Las cards hechas. Una release la vacía.', []],
  drone: ['Dron de la release', 'Levanta la pila de «Ready to release» y se la lleva volando.', 'Cuando se publica una release.', 'Una release.', []],
  mailbox: ['Buzón', 'Guarda lo que los agentes te han dejado por hacer (handoffs).', 'Siempre, al final de la fila de Karajan.', 'Los agentes, con kj handoff add.', [['Brillo ámbar, parpadeando', 'Algo te espera.']]],
  'block-drone': ['Dron de bloques', 'Lleva un taller de la nave al almacén, o lo trae de vuelta.', 'Siempre, en su plataforma en el suelo junto al almacén; sale volando a llevar un taller por encima y vuelve a su plataforma.', 'Un carril que se guarda en el almacén o que vuelve de él.', []],
};

/** The legend's cards in `lang` (English when there is no other). */
export function cardsIn(lang) {
  if (lang === 'es') {
    return CARDS.map((card) => {
      const [name, does, when, calledBy, marks] = ES[card.id];
      return { ...card, name, does, when, calledBy, marks: marks.map(([mark, means]) => ({ mark, means })) };
    });
  }
  return CARDS;
}

export const kindsIn = (lang) => (lang === 'es' ? KINDS_ES : KINDS);
export const labelsIn = (lang) => LABELS[lang] ?? LABELS.en;

/** The language to show: the one `chosen` before, else Spanish for a Spanish `browser`, else English. */
export function langOf(chosen, browser) {
  if (LANGS.includes(chosen)) return chosen;
  return String(browser ?? '').startsWith('es') ? 'es' : 'en';
}
