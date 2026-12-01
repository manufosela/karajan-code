// KJC-TSK-1862: the projects panel filters by the Claude account its sessions run on. Pure:
// main.js draws the buttons.

/** The name of the local storage item that holds the choice (a name, not a secret). */
export const ACCOUNT_ITEM = 'kj-stage-account';

const accountsOf = (entries) => [...new Set(entries.flatMap((e) => e.accounts))].toSorted((a, b) => a.localeCompare(b));

/** All and each account offered; none when there is nothing to tell apart and nothing to undo. */
export function filterChoices(entries, chosen) {
  const live = accountsOf(entries);
  if (live.length < 2 && !chosen) return [];
  const offered = [...new Set([...live, ...(chosen ? [chosen] : [])])].toSorted((a, b) => a.localeCompare(b));
  return [null, ...offered].map((account) => ({ account, label: account ?? 'All', pressed: account === chosen }));
}

/** The projects with a session of `account`; all of them when none is chosen. */
export const byAccount = (entries, account) => (account ? entries.filter((e) => e.accounts.includes(account)) : entries);

export const rememberedAccount = (storage) => { try { return storage().getItem(ACCOUNT_ITEM) || null; } catch { return null; } };

export function rememberAccount(storage, account) {
  try {
    if (account) storage().setItem(ACCOUNT_ITEM, account);
    else storage().removeItem(ACCOUNT_ITEM);
  } catch { /* the choice lasts this visit */ }
}
