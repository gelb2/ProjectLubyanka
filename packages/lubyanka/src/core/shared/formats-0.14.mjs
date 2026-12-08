// What 0.14.0 through 0.14.7 wrote, frozen. None of these records carried a format stamp: the shape
// is told from the fields the records held. A function here changes only when a released version
// is found to have been read wrongly, never because the current code changed.
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const hex64 = value => typeof value === 'string' && /^[0-9a-f]{64}$/u.test(value);

// Pre-0.14.0 ledgers carry no port protocol or one below 4. They are history (the floor, rule 6).
export const legacyShapes = Object.freeze({
  ledger(value) {
    if (!isObject(value) || value.version !== 1) return undefined;
    // 0.14.x wrote 4. A 5 without a stamp is a copy made from the package's own output (status prints a ledger
    // without its stamp): it has the same fields and is read the same way.
    if (value.portProtocol === 4 || value.portProtocol === 5) return 'ledger/L4';
    if (value.portProtocol === undefined || (Number.isInteger(value.portProtocol) && value.portProtocol < 4)) return 'ledger/L0';
    return undefined;
  },
  task(value) {
    if (!isObject(value) || typeof value.root !== 'string' || typeof value.task !== 'string' ||
        typeof value.kind !== 'string' || !isObject(value.hashes)) return undefined;
    if (value.kind === 'development') return value.intakeVersion === 1 ? 'task/L2' : 'task/L1';
    return 'task/L2';
  },
  evidence: value => isObject(value) && typeof value.task === 'string' && typeof value.phase === 'string' ? 'evidence/L1' : undefined,
  'draft-recheck': value => isObject(value) && typeof value.task === 'string' && typeof value.draftHash === 'string' ? 'draft-recheck/L1' : undefined,
  report: value => isObject(value) ? 'report/L1' : undefined,
  'hook-receipt': value => isObject(value) && Object.values(value).every(hex64) ? 'hook-receipt/L1' : undefined,
  'hook-origin': value => isObject(value) && typeof value.previous === 'string' ? 'hook-origin/L1' : undefined,
  tips: value => isObject(value) && Array.isArray(value.tips) ? 'tips/L1' : undefined,
  remotes: value => isObject(value) && Object.values(value).every(url => typeof url === 'string') ? 'remotes/L1' : undefined,
  cancel: value => isObject(value) && value.status === 'cancelled' && typeof value.task === 'string' ? 'cancel/L1' : undefined,
});

// The oldest ledger shape that is continued rather than read as history.
export const floorShapes = Object.freeze(['ledger/L4']);

// Every shape above is read as it is: 0.14.7 added fields only and its readers choose by the field
// that is there. Rule 3 keeps those branches where they are until each is moved into an upgrade.
export const identityUpgrade = value => value;
