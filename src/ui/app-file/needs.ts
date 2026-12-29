// Which apps go together (#1586): one brings the ones it needs, and the ones
// those need.

export interface Needing {
  name: string;
  needs?: string[];
}

// The chosen ones with all they need, in the order of the file.
export function withNeeds(apps: Needing[], chosen: string[]): string[] {
  const all = new Set<string>();
  const add = (name: string) => {
    if (all.has(name)) return;

    all.add(name);
    apps.find((app) => app.name === name)?.needs?.forEach(add);
  };
  chosen.forEach(add);

  return apps.map((app) => app.name).filter((name) => all.has(name));
}

// Who, of the ones that come up, needs this one.
export const neededBy = (apps: Needing[], up: string[], name: string): string[] =>
  apps.filter((app) => app.name !== name && up.includes(app.name) && app.needs?.includes(name)).map((app) => app.name);
