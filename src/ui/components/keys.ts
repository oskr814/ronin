// The key that goes with Enter to send, as the person's keyboard says it.
// Both work everywhere: only its name changes.
const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

export const MOD = mac ? '⌘' : 'Ctrl';
