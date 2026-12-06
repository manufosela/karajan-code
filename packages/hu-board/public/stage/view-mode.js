// KJC-TSK-1892 (the maintainer, 2026-12-06): "show the side list in the centre, so no animation
// runs (it takes a lot of CPU) and I can stay on the page watching for notices". Pure: main.js
// draws the button and starts, or not, the 3D stage.

/** The name of the local storage item that holds the choice (a name, not a secret). */
export const VIEW_ITEM = 'kj-stage-view';

const VIEWS = new Set(['list', 'factory']);

const remembered = (storage) => { try { return storage().getItem(VIEW_ITEM); } catch { return null; } };

/**
 * `list` or `factory`: a valid view in the address wins; then the map of every factory (`map=1`) is the factory,
 * 3D by nature, so its link opens it with the list remembered (codex on HU-5483); then the remembered list, else the factory.
 */
export function viewOf(search, storage) {
  const params = new URLSearchParams(search);
  const asked = params.get('view');
  if (VIEWS.has(asked)) return asked;
  if (params.get('map') === '1') return 'factory';
  return remembered(storage) === 'list' ? 'list' : 'factory';
}

/** The list is remembered, the factory (the default) is forgotten; never throws. */
export function rememberView(storage, view) {
  try {
    if (view === 'list') storage().setItem(VIEW_ITEM, 'list');
    else storage().removeItem(VIEW_ITEM);
  } catch { /* the choice lasts this visit */ }
}

/**
 * KJC-TSK-1892: how often the projects panel asks for its summary. The list is there to watch the notices,
 * so it asks every 5 s (a light request); the factory keeps KJC-TSK-1652's 30 s pace.
 */
export const panelEvery = (view) => (view === 'list' ? 5_000 : 30_000);

/**
 * KJC-TSK-1892: the tab's title with the notices waiting for the person, summed over the panel's `entries`
 * (a missing `waiting` counts as 0). Nothing waiting leaves the title as it is.
 */
export function noticeTitle(base, entries) {
  const waiting = entries.reduce((sum, entry) => sum + (entry.waiting ?? 0), 0);
  return waiting > 0 ? `(${waiting}) ${base}` : base;
}

/** The other view, named for the header button. */
export const viewSwitch = (view) => (view === 'list' ? { next: 'factory', label: 'Factory' } : { next: 'list', label: 'List' });

/** The query string with the view set and every other parameter kept in place. */
export function viewHref(search, next) {
  const params = new URLSearchParams(search);
  params.set('view', next);
  return `?${params}`;
}

/**
 * A link that opens a factory (path with query): it always carries `view=factory`, from the list or the map,
 * so the remembered list does not bring the page back to the list (codex on #5486). The list stays remembered.
 * When the current address (`search`) carries the board's `token` (as `token.js` reads it, given only in the
 * address over the LAN), the link carries it too, or the next page answers 401 (codex on #5486). Nothing else is copied.
 */
export function factoryHref(href, search) {
  const at = href.indexOf('?');
  const path = at === -1 ? href : href.slice(0, at);
  const params = new URLSearchParams(at === -1 ? '' : href.slice(at));
  params.set('view', 'factory');
  const token = new URLSearchParams(search).get('token');
  if (token) params.set('token', token);
  return `${path}?${params}`;
}
