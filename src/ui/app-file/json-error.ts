// Where a text stops being JSON, as an offset: the engine's own message only
// sometimes says it, and never in a way a person can use.
const TOKEN = /\s*(?:([{}[\],:])|"(?:[^"\\\n]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/y;

type Want = 'value' | 'key' | 'colon' | 'next';

export function brokenAt(raw: string): number {
  const token = new RegExp(TOKEN);
  const open: string[] = [];
  let want: Want = 'value';
  // Just after an opening bracket: it may close right away.
  let empty = false;
  let at = 0;
  const skipSpace = (from: number) => from + /^\s*/.exec(raw.slice(from))![0].length;

  for (;;) {
    token.lastIndex = at;
    const match = token.exec(raw);
    if (!match) return skipSpace(at);

    const mark = match[1];
    const quoted = match[0].trimStart().startsWith('"');
    const closes = (mark === '}' && open.at(-1) === '{') || (mark === ']' && open.at(-1) === '[');

    if (want === 'next') {
      if (mark === ',' && open.length) want = open.at(-1) === '{' ? 'key' : 'value';
      else if (closes) open.pop();
      else return skipSpace(at);
      empty = false;
    } else if (empty && closes) {
      open.pop();
      want = 'next';
      empty = false;
    } else if (want === 'key') {
      if (!quoted) return skipSpace(at);
      want = 'colon';
      empty = false;
    } else if (want === 'colon') {
      if (mark !== ':') return skipSpace(at);
      want = 'value';
    } else if (mark === '{' || mark === '[') {
      open.push(mark);
      want = mark === '{' ? 'key' : 'value';
      empty = true;
    } else if (mark) {
      return skipSpace(at);
    } else {
      want = 'next';
      empty = false;
    }

    at = token.lastIndex;
  }
}

export const brokenLine = (raw: string) => raw.slice(0, brokenAt(raw)).split('\n').length;
