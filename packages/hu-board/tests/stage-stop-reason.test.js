// KJC-TSK-1606 (the maintainer, 2026-11-13): a session that ends its turn to wait for something is
// not done. Its sessions close every stop with "Me paro porque…" (the user's global rule); the board
// reads that line to tell waiting for the person, waiting for a process, and nothing left to do.
import { describe, expect, it } from 'vitest';

import { stopLine, waitOf } from '../src/stop-reason.js';

describe('waitOf', () => {
  it('waits for the person when the reason asks them for something', () => {
    expect(waitOf('Me paro porque espero tu respuesta sobre el atril.')).toBe('person');
    expect(waitOf('Me paro porque necesito que apruebes el sello en tu terminal.')).toBe('person');
    expect(waitOf('Me paro porque espero tu respuesta y a que la PR termine su CI, que me avisará.')).toBe('person');
  });

  // KJC-TSK-1810 (the maintainer, 2026-11-26): "a que revises" waits for the person, not for a process.
  it('waits for the person when it waits for them to do something, in the second person', () => {
    expect(waitOf('Me paro por esperar a que revises la sesión kj-stage.')).toBe('person');
    expect(waitOf('Me paro por esperar a que compruebes el board.')).toBe('person');
    expect(waitOf('Me paro por esperar a que ejecutes el script y me digas qué sale.')).toBe('person');
    expect(waitOf('Me paro porque espero a que lo pruebes en casa.')).toBe('person');
    expect(waitOf('Me paro por esperar a que estés de vuelta.')).toBe('person');
  });

  it('the third person, or a process in the plural, is still a process', () => {
    expect(waitOf('Me paro por esperar a que pase el CI.')).toBe('process');
    expect(waitOf('Me paro por esperar a que acabe el deploy.')).toBe('process');
    expect(waitOf('Me paro por esperar a que las pruebas acaben.')).toBe('process');
    expect(waitOf('Me paro por esperar a que los tests pasen.')).toBe('process');
    expect(waitOf('Me paro por esperar a que las builds terminen.')).toBe('process');
    expect(waitOf('Me paro por esperar a que las validaciones terminen.')).toBe('process');
    expect(waitOf('Me paro por esperar a que las migraciones acaben en staging.')).toBe('process');
    expect(waitOf('Me paro por esperar a que unas tareas acaben.')).toBe('process');
    // And when the subject carries an adjective or a complement before its verb.
    expect(waitOf('Me paro por esperar a que las pruebas unitarias terminen.')).toBe('process');
    expect(waitOf('Me paro por esperar a que las pruebas de integración terminen.')).toBe('process');
  });

  it('a pronoun before the verb is still the person', () => {
    expect(waitOf('Me paro por esperar a que las revises.')).toBe('person');
    expect(waitOf('Me paro por esperar a que los firmes también.')).toBe('person');
    expect(waitOf('Me paro por esperar a que la apruebes en el móvil.')).toBe('person');
    expect(waitOf('Me paro por esperar a que las revises en la imagen del examen.')).toBe('person');
    expect(waitOf('Me paro por esperar a que los firmes, cuando acaben los tests.')).toBe('person');
    expect(waitOf('Me paro por esperar a que los firmes mientras llegan los documentos.')).toBe('person');
    expect(waitOf('Me paro por esperar a que las revises si fallan otra vez.')).toBe('person');
    expect(waitOf('Me paro por esperar a que las mires hasta que terminen.')).toBe('person');
    expect(waitOf('Me paro por esperar a que los apruebes en tu móvil y en el de Jorge cuando lleguen.')).toBe('person');
  });

  it('waits for a process when it waits for one to end', () => {
    expect(waitOf('Me paro porque espero a que la PR del atril termine su CI, que me avisará.')).toBe('process');
    expect(waitOf('Me paro por el merge, que corre en segundo plano.')).toBe('process');
  });

  // KJC-BUG-0706 (HU-5517, the maintainer, 2026-12-06: "No debe avisarme a mí con la ! porque luego no lo
  // veo y me mosquea"): naming the person only to say they are not needed asks them nothing.
  it('a clause that says the person is not needed asks them nothing', () => {
    expect(waitOf('Me paro por esperar la revisión de Codex sobre HU-5497 (me avisará). No necesito nada de ti.')).toBe('process');
    expect(waitOf('Me paro por esperar al CI, que me avisará; no te necesito.')).toBe('process');
    expect(waitOf('Me paro por esperar a que pase el CI: no tienes que hacer nada.')).toBe('process');
    expect(waitOf('Me paro por esperar el deploy, nada por tu parte.')).toBe('process');
    expect(waitOf('Me paro por esperar el deploy; no hace falta que hagas nada.')).toBe('process');
  });

  it('the rest of the line still asks the person when it does', () => {
    expect(waitOf('Me paro por esperar tu decisión. No necesito nada más.')).toBe('person');
    expect(waitOf('Me paro porque necesito que apruebes el sello; no hace falta nada más.')).toBe('person');
    expect(waitOf('Me paro por esperar tu respuesta; del CI no te necesito.')).toBe('person');
    // A connector opens another clause: only the one that says so is left out.
    expect(waitOf('Me paro porque no te necesito para el merge pero espero tu decisión.')).toBe('person');
    expect(waitOf('Me paro porque no hace falta nada para el CI y espero tu respuesta sobre el nombre.')).toBe('person');
    expect(waitOf('Me paro por esperar al CI y no te necesito.')).toBe('process');
    // Only the words that say so are left out, never what follows them in their clause.
    expect(waitOf('Me paro porque no te necesito para nada salvo para que apruebes el sello.')).toBe('person');
    expect(waitOf('Me paro porque no necesito nada de ti excepto tu respuesta sobre el nombre.')).toBe('person');
    // "excepto que" / "salvo que" + a verb in the second person asks the person, as "a que" does.
    expect(waitOf('Me paro porque no necesito nada de ti excepto que ejecutes el script.')).toBe('person');
    expect(waitOf('Me paro porque no te necesito salvo que quieras otro nombre.')).toBe('person');
    expect(waitOf('Me paro por esperar el CI, salvo que las pruebas fallen.')).toBe('process');
    // An adverb is no verb: what follows it says who acts.
    expect(waitOf('Me paro por esperar el despliegue, salvo que antes termine el CI.')).toBe('process');
    expect(waitOf('Me paro por esperar a que después acabe el deploy.')).toBe('process');
    expect(waitOf('Me paro porque no te necesito salvo que antes revises el nombre.')).toBe('person');
    // Every "que" + verb of the line counts, not only the first one.
    expect(waitOf('Me paro por el CI salvo que las pruebas fallen y espero a que revises el informe.')).toBe('person');
    expect(waitOf('Me paro por esperar, salvo que antes termine el CI, a que revises el informe.')).toBe('person');
    // "nada de ti" or "nada por tu parte" inside a clause says what it waits for, not that it needs nothing.
    expect(waitOf('Me paro porque aún no he recibido nada de ti.')).toBe('person');
    expect(waitOf('Me paro porque aún no he recibido nada por tu parte.')).toBe('person');
  });

  // KJC-BUG-0707 (HU-0115): a capitalised word after "que" is a name, not a verb in the second person:
  // the person it waits for is someone else.
  it('a proper name after "que" is someone else, not the person', () => {
    expect(waitOf('Me paro por esperar a que Mercedes confirme el cambio.')).toBe('process');
    expect(waitOf('Me paro por esperar a que Andrés revise el informe.')).toBe('process');
    expect(waitOf('Me paro por esperar a que Lucas apruebe la PR.')).toBe('process');
    expect(waitOf('Me paro por esperar a que Tomás termine el deploy.')).toBe('process');
    expect(waitOf('Me paro porque no te necesito salvo que Dolores pida otro nombre.')).toBe('process');
    expect(waitOf('Me paro por esperar, salvo que antes Matías acabe, el CI.')).toBe('process');
    // The verb in the second person still asks the person, wherever it is on the line.
    expect(waitOf('Me paro por esperar a que Mercedes confirme y a que revises el informe.')).toBe('person');
    expect(waitOf('Me paro por esperar a que lo revises con Andrés.')).toBe('person');
  });

  // KJC-TSK-1811 (the maintainer, 2026-11-27): no work left is not a wait, it is done.
  it('done when no work is left, nothing when there is no stop line', () => {
    expect(waitOf('Me paro porque no me queda trabajo en este carril.')).toBe('done');
    expect(waitOf('Me paro porque no queda trabajo pendiente.')).toBe('done');
    // KJC-BUG-0638 (the maintainer, 2026-11-18): "it has finished, shouldn't it leave?"
    expect(waitOf('Me paro por no quedar trabajo pendiente de estos encargos.')).toBe('done');
    expect(waitOf('Me paro por no quedarme nada que hacer.')).toBe('done');
    expect(waitOf('Me paro porque ya no quedan tareas.')).toBe('done');
    expect(waitOf('Me paro por no tener más trabajo.')).toBe('done');
    // Waiting for a process still says so.
    expect(waitOf('Me paro por esperar al CI de la PR en segundo plano.')).toBe('process');
    expect(waitOf('Hecho, mergeado.')).toBeNull();
    expect(waitOf(null)).toBeNull();
  });
});

describe('stopLine', () => {
  it('the last "Me paro por…" line of an answer, cut at its end', () => {
    expect(stopLine('Resumen.\n\nMe paro porque espero tu respuesta.\n')).toBe('Me paro porque espero tu respuesta.');
    expect(stopLine('Me paro por A.\nMás.\nMe paro por B.')).toBe('Me paro por B.');
    expect(stopLine('sin línea')).toBeNull();
  });
});
