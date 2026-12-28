// A state as its tracker calls it, for people: GitHub's two come in English,
// Linear's and JIRA's are the team's own names.
const GITHUB: Record<string, string> = { open: 'abierto', closed: 'cerrado' };

export const stateWord = (name: string): string => GITHUB[name] ?? name;
