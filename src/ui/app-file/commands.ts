import type { Command } from './types.js';

// A list of commands as the form shows it: each one runs along with the one
// before, or after it. The names of the groups are only the file's.
export type ListedCommand = Command & { along: boolean };

export function listed(commands: Command[] = []): ListedCommand[] {
  return commands.map((command, i) => ({ ...command, along: i > 0 && Boolean(command.group) && command.group === commands[i - 1]!.group }));
}

// Back to the file's: whoever starts a group keeps its name if nobody took
// it before, or gets a new one.
export function grouped(list: ListedCommand[]): Command[] {
  const names = new Set(list.flatMap((c) => (c.group ? [c.group] : [])));
  const used = new Set<string>();
  const newName = () => {
    let n = 1;
    while (names.has(`grupo-${n}`) || used.has(`grupo-${n}`)) n++;

    return `grupo-${n}`;
  };
  let group: string | undefined;

  return list.map(({ along, run, data, group: own }, i) => {
    const follows = along && i > 0;
    if (!follows) {
      group = undefined;
      if (list[i + 1]?.along) {
        group = own && !used.has(own) ? own : newName();
        used.add(group);
      }
    }

    return { run, ...(group ? { group } : {}), ...(data ? { data: true } : {}) };
  });
}

// What runs, in order: each step has the commands that go at the same time.
export function stagesOf(commands: Command[] = []): Command[][] {
  const stages: Command[][] = [];
  for (const command of listed(commands)) {
    const { along, ...own } = command;
    if (along) stages.at(-1)!.push(own);
    else stages.push([own]);
  }

  return stages;
}
