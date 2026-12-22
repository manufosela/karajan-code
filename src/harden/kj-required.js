/**
 * HU-5961, HU-5992: the date from which kj is mandatory. The generated pre-commit and
 * kj review --verify-pr both read it here, so a commit and a merge change on the same day.
 */
export const KJ_REQUIRED_FROM = "2027-01-11";

// The hook of a non-JS repo never names npm (native-hooks), so the notice points at the install page.
export const KJ_INSTALL = "install it: karajancode.com/docs/getting-started/installation";
