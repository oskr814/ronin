import { describe, expect, it } from 'vitest';
import { grouped, listed, stagesOf } from '../commands.js';

describe('the commands of an app file', () => {
  it('go one after another, but the ones of a group at the same time', () => {
    const commands = [{ run: 'migrar' }, { run: 'a', group: 'seeds' }, { run: 'b', group: 'seeds' }, { run: 'c', group: 'otros' }];

    const stages = stagesOf(commands);

    expect(stages.map((stage) => stage.map((c) => c.run))).toEqual([['migrar'], ['a', 'b'], ['c']]);
  });

  it('come back the same after going through the form', () => {
    const commands = [
      { run: 'migrar', data: true },
      { run: 'a', group: 'seeds' },
      { run: 'b', group: 'seeds' },
    ];

    const back = grouped(listed(commands));

    expect(back).toEqual(commands);
  });

  it('get a group nobody has when two that had none go together', () => {
    const list = listed([{ run: 'a' }, { run: 'b' }, { run: 'c', group: 'grupo-1' }, { run: 'd', group: 'grupo-1' }]);
    list[1]!.along = true;

    const back = grouped(list);

    expect(back.map((c) => c.group)).toEqual(['grupo-2', 'grupo-2', 'grupo-1', 'grupo-1']);
  });

  it('lose the group when they stop going together, and split it without repeating its name', () => {
    const list = listed(['a', 'b', 'c', 'd'].map((run) => ({ run, group: 'seeds' })));
    list[2]!.along = false;
    const pair = listed(['a', 'b'].map((run) => ({ run, group: 'seeds' })));
    pair[1]!.along = false;

    const split = grouped(list);
    const alone = grouped(pair);

    expect(split.map((c) => c.group)).toEqual(['seeds', 'seeds', 'grupo-1', 'grupo-1']);
    expect(alone).toEqual([{ run: 'a' }, { run: 'b' }]);
  });
});
