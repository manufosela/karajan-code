// HU-6078: the task types a card can have, the ones kj hu add --task-type takes. Their one home in the core:
// kj hu add checks a new card's type here, and kj reads back a card's type only when it is one of these
// (card-task-type.js). The board-github package keeps its own copy, which a test compares with kj hu add's.
export const TASK_TYPES = ["sw", "infra", "doc", "add-tests", "refactor"];
