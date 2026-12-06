// KJC-TSK-1616 (asked by the maintainer on 2026-11-14): the cast legend, one card per character of
// the factory, as collectable cards: what it does, when it comes out, who calls it and what its
// marks mean. Pure: legend-panel.js draws the cards.

/** The kinds of card, as each one's frame tells them. */
export const KINDS = { agent: 'Agent', crew: 'Crew', piece: 'Method piece', tool: 'Tool', thing: 'In the hall' };

/** KJC-TSK-1617: the cards in one section per kind that has any, in the order of KINDS. */
export const legendSections = (cards, kinds = KINDS) => Object.entries(kinds)
  .map(([kind, title]) => ({ kind, title, cards: cards.filter((card) => card.kind === kind) }))
  .filter((section) => section.cards.length);

// KJC-TSK-1814: an agent is a figure of its own, never Karajan's robot, painted whole in its AI's colour.
const COLOUR = { mark: 'Figure and colour', means: 'Square head and two legs, never Karajan\'s robot; its whole body in its AI\'s colour: Claude orange, Codex lilac, agy mint, Gemini blue, Aider yellow, Copilot purple, Kimi pink, OpenCode cyan, Qwen lime, any other grey.' };
const BACKPACK = { mark: 'Backpack', means: 'In the colour of the person it works for, with their emblem: every robot of one person carries the same.' };
const LAPTOP = { mark: 'Laptop', means: 'Open and lit in its AI\'s colour while it types.' };

export const CARDS = [
  {
    id: 'host', kind: 'agent', name: 'Host',
    does: 'Your own AI session (Claude Code and the like): it works the lane and calls the others.',
    when: 'While your session works in that lane; it leaves through the door when the session ends.',
    calledBy: 'You, by opening a session. Before a card it walks to atril for its skills.',
    marks: [
      { mark: 'Size', means: 'Bigger than everyone else.' },
      COLOUR,
      { mark: 'Hologram over its head', means: 'Your emblem (or your initial), turning slowly: whose host it is.' },
      { mark: 'Chest plate', means: 'Your emblem again, in your colour.' },
      BACKPACK,
      { mark: 'Label', means: 'Its owner\'s login. "waits for you" in amber, "waits for a process" in blue, "resting" in grey (open, nothing to do), "done" in green (no work left).' },
      // KJC-TSK-1653: what it waits for, seen from across the hall.
      { mark: 'Raised hand and amber "!"', means: 'It waits for you: it turns to you, its hand up, and the "!" beats.' },
      { mark: 'Blue hourglass', means: 'It waits for a process (CI, a job, a task in the background); the hourglass turns.' },
      // KJC-TSK-1811: no work left is not a wait.
      { mark: 'Green check', means: 'It has no work left: it waits for nothing.' },
    ],
  },
  {
    id: 'teammate', kind: 'agent', name: 'A teammate\'s host',
    does: 'The host of someone else in the same repository, live from their board.',
    when: 'While their session works; it stands in the lane of their card.',
    calledBy: 'Your teammate. Their board shares only role, lane, card, model and avatar.',
    marks: [{ mark: 'Backpack and hologram', means: 'In their colour and with their emblem, never yours.' }, { mark: 'Label', means: 'Their GitHub login.' }],
  },
  {
    id: 'coder', kind: 'agent', name: 'Coder',
    does: 'Writes the code of a card with a clean context and the model its level asks for.',
    when: 'It comes in by the booth, walks to its desk and leaves by the booth when it finishes.',
    calledBy: 'Karajan, when the host runs kj code.',
    marks: [COLOUR, BACKPACK, LAPTOP],
  },
  // KJC-TSK-1846: the reviewer is an agent of its own, at its seat while it reviews.
  {
    id: 'reviewer', kind: 'agent', name: 'Reviewer',
    does: 'Reviews the exact diff of a card: a different AI from the one that wrote it.',
    when: 'It comes in by the booth, sits at its seat in the lane while it reviews and leaves by the booth.',
    calledBy: 'Karajan, when the host runs kj review.',
    marks: [COLOUR, BACKPACK, LAPTOP],
  },
  {
    id: 'solomon', kind: 'agent', name: 'Solomon',
    does: 'Arbitrates: a third AI decides when the coder and the reviewer do not agree.',
    when: 'Only after the review iterations end without agreement; it comes in by the booth and leaves by it when it rules.',
    calledBy: 'Karajan (kj solomon), never the coder or the reviewer.',
    marks: [{ mark: 'Robe and crown', means: 'King Solomon, the judge.' }, COLOUR, BACKPACK],
  },
  {
    id: 'subagent', kind: 'agent', name: 'Subagent',
    does: 'A helper the host opens for one job: a search, a review, a plan.',
    when: 'It buds out of its host and stands in rows beside it, toward the middle of the workshop, until the job ends.',
    calledBy: 'The host, with its Agent tool.',
    marks: [{ mark: 'Size', means: 'Small: it works for the host.' }, BACKPACK],
  },
  {
    id: 'wardrobe', kind: 'agent', name: 'What an agent wears',
    does: 'Tells the model and the effort an agent runs with, at a glance.',
    when: 'On every agent whose model the board knows.',
    calledBy: 'The model and effort it was launched with.',
    marks: [
      { mark: 'Mortarboard', means: 'Fable.' },
      { mark: 'Round glasses', means: 'Opus.' },
      { mark: 'Headphones (the dark band over the head)', means: 'Sonnet.' },
      { mark: 'Cap', means: 'Haiku.' },
      { mark: 'Build', means: 'Its effort: strong for high or more, as drawn for medium, slim for low.' },
    ],
  },
  {
    id: 'conductor', kind: 'crew', name: 'Karajan',
    does: 'Conducts the method: it launches the agents and reacts to what the method decides.',
    when: 'Always, in its row behind the workshops, between the team and the posts.',
    calledBy: 'A review verdict, a commit at the gates or a Ledger seal turn it to that lane.',
    marks: [{ mark: 'Green, with a baton', means: 'It waves the baton when the work passes and raises its hand when it does not.' }],
  },
  {
    id: 'rag', kind: 'crew', name: 'kaRAGan',
    does: 'The memory: answers questions about the code from the project\'s index.',
    when: 'It walks the answer to the lane that asked; during a reindex it types there.',
    calledBy: 'kj rag query and kj rag index.',
    marks: [{ mark: 'Amber', means: 'Its colour, its laptop\'s too.' }],
  },
  {
    id: 'watch', kind: 'crew', name: 'kaWATCHan',
    does: 'The watchman of the repositories, and keeper of the version counter.',
    when: 'After a release it walks to the counter and sets the new version.',
    calledBy: 'A release.',
    marks: [{ mark: 'Blue', means: 'Its colour.' }],
  },
  {
    id: 'wall-drone', kind: 'thing', name: 'Wall drone',
    does: 'Carries the cards between the task wall and the lanes: a new or finished card to the wall, a started one to its lane.',
    when: 'It rests on its pad on top of the wall; it flies each errand in sight, one after another.',
    calledBy: 'A card created, started or done.',
    marks: [{ mark: 'Karajan\'s head', means: 'In Karajan\'s style: his head, green trim, guarded rotors and a gripper for the cards.' }],
  },
  // KJC-TSK-1641: the plumber who fixes a failed pipeline's belt.
  {
    id: 'plumber', kind: 'crew', name: 'Plumber',
    does: 'Fixes a lane\'s pipeline: works on its belt while its CI has failed.',
    when: 'When a lane\'s pipeline fails; it goes back to the booth once it runs or passes again.',
    calledBy: 'The pipeline of the lane\'s open pull request.',
    marks: [
      { mark: 'Gray', means: 'A plain gray robot: it is no AI and works for no one in particular.' },
      { mark: 'Overalls and hard hat', means: 'Blue overalls and a yellow hard hat: the hall\'s tradesman.' },
      { mark: 'Pipe wrench', means: 'In its right hand; it swings it while it works on the belt.' },
    ],
  },
  // KJC-TSK-1663: the coffee cart that serves a waiting host.
  {
    id: 'coffee', kind: 'crew', name: 'Coffee cart',
    does: 'Brings a cup of coffee to a host that waits, and takes it from its desk once the host works again.',
    // KJC-TSK-1813: one cart on its rounds, only for a wait that lasts.
    when: 'When a host has waited two minutes, for you or for a process: one cart serves them one at a time, the longest wait first.',
    calledBy: 'The host\'s wait, as it lasts and ends.',
    marks: [
      { mark: 'Bow tie and towel', means: 'A black bow tie and a white towel over its arm: the hall\'s waiter.' },
      { mark: 'Cup in hand', means: 'A host holding a cup waits.' },
      { mark: 'Cup on the desk', means: 'The host works again and left its cup there, until the cart comes to take it.' },
    ],
  },
  { id: 'tdd', kind: 'tool', name: 'TDD', does: 'The failing test first, and the suite never left red.', when: 'In each workshop: its own traffic light shows that lane\'s tests.', calledBy: 'The method, on every change.',
    // KJC-TSK-1869: the light is in each workshop, not on a post.
    marks: [{ mark: 'Traffic light in each workshop', means: 'Amber while that lane\'s tests run, then green when they pass or red when they fail; off at rest.' }] },
  {
    id: 'sentinel', kind: 'piece', name: 'Sentinel',
    does: 'Checks every tool call of the host against the method, and stops the ones that break it.',
    // KJC-TSK-1873: the Sentinel, the Ledger and the Steward watch from the lookout.
    when: 'From the lookout, it shines a gold watch beam from its eyes to the host whose call it checks; its light blinks on each call it lets through.',
    calledBy: 'Every tool call. While it answers a denial, its beam turns red.',
    marks: [{ mark: 'Trench coat and magnifier', means: 'Karajan as a detective: he watches every move.' }],
  },
  {
    id: 'review', kind: 'piece', name: 'AI review',
    does: 'A different AI reviews the exact diff; its verdict is bound to it.',
    when: 'It goes to a lane only to stamp a verdict, then back to its post. With several at once, a see-through ghost keeps its post.',
    calledBy: 'kj review, before every commit.',
    marks: [{ mark: 'Judge with a gavel', means: 'Karajan as a judge, in robe and jabot: his verdict is bound to the diff.' }],
  },
  { id: 'gates', kind: 'piece', name: 'Git gates', does: 'Let a commit in only with a verdict from another AI; main moves only by PR.', when: 'At its post; the back edge of the lane\'s workshop lights with each commit, and it lights (gold) or flashes red at its post.', calledBy: 'Every commit and push.', marks: [{ mark: 'Doorman with a barrier', means: 'Karajan as a doorman: no commit gets in without a verdict.' }] },
  { id: 'sonar', kind: 'tool', name: 'SonarQube', does: 'Static analysis and a quality gate on the code you change.', when: 'In each workshop: a light beside the TDD traffic light shows that lane\'s analysis.', calledBy: 'The method, before a commit.', marks: [{ mark: 'Light in each workshop', means: 'Blue and pulsing while the scan runs, then green when the gate passes or red when it fails; off at rest.' }] }, // KJC-TSK-1875
  { id: 'ledger', kind: 'piece', name: 'Ledger', does: 'Seals every command, verdict and exception in a hash chain: the past cannot be rewritten unseen.', when: 'On the lookout; with each seal on a lane\'s work it shines an amber beam to that lane\'s workshop, ending green or red.', calledBy: 'Each sealed event.', marks: [{ mark: 'Accountant with a book', means: 'Karajan as an accountant, eyeshade on: he seals every entry in his book.' }] }, // KJC-TSK-1873, KJC-TSK-1874
  { id: 'steward', kind: 'piece', name: 'Steward', does: 'Re-verifies the guarantees on a schedule; stale evidence stops counting.', when: 'On the lookout; when it checks a lane\'s work it shines a purple beam to that lane\'s workshop, ending green or red.', calledBy: 'Its schedule.', marks: [{ mark: 'Butler with a tray', means: 'Karajan as a butler: he keeps the house in order on schedule.' }] }, // KJC-TSK-1873, KJC-TSK-1874
  {
    id: 'atril', kind: 'tool', name: 'atril',
    does: 'The music stand: skills, commands and subagents, loaded when a task needs them.',
    when: 'Always, by kaRAGan. A host reads at it before starting a card.',
    calledBy: 'kj hu start, when a card brings skills.',
    marks: [],
  },
  { id: 'wall', kind: 'thing', name: 'Task wall', does: 'The project\'s cards in three columns: to do, in progress, done.', when: 'Always, in Karajan\'s row, after the posts.', calledBy: 'The board; the wall drone pins and fetches its cards.', marks: [] },
  {
    id: 'release', kind: 'thing', name: 'Ready to release',
    does: 'A table with the cards done since the last release, and the counter with that release.',
    when: 'Always; the pile grows with each card done.',
    calledBy: 'Cards done. A release empties it.',
    marks: [],
  },
  { id: 'drone', kind: 'thing', name: 'Release drone', does: 'Lifts the "Ready to release" pile and flies away with it.', when: 'When a release is published.', calledBy: 'A release.', marks: [] },
  {
    id: 'mailbox', kind: 'thing', name: 'Mailbox',
    does: 'Holds what the agents left for you to do (handoffs).',
    when: 'Always, at the end of Karajan\'s row.',
    calledBy: 'kj handoff add.',
    marks: [{ mark: 'Amber glow, blinking', means: 'Something waits for you.' }],
  },
  // KJC-TSK-1879: the block drone replaces the crane; it rests on its pad by the warehouse.
  {
    id: 'block-drone', kind: 'thing', name: 'Block drone',
    does: 'Carries a workshop from the hall to the warehouse, or back from it.',
    when: 'Always, on its pad on the floor by the warehouse; it flies out to carry a workshop over its top and flies back to its pad.',
    calledBy: 'A lane stored in the warehouse or brought back from it.',
    marks: [],
  },
];
