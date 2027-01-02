// The notices are offered once in each browser (#1197).
const KEY = 'ronin-notices-offered';

export function wasOffered(): boolean {
  try {
    return localStorage.getItem(KEY) !== null;
  } catch {
    return true;
  }
}

export function noteOffered(): void {
  try {
    localStorage.setItem(KEY, '1');
  } catch {
    /* sin storage */
  }
}
