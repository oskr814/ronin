// What a preview's data (#1586) needs of a MySQL or a MariaDB: how its
// client is called, how a piece runs whole or not at all, and how what it
// printed is read. database.ts picks it by the image of the service.

// As their images take them, with either prefix: root when its password is
// known, the application's user otherwise. Run by the container's sh. The
// client is `mariadb` alone in the newer images of MariaDB. In utf8mb4, or an
// old client writes the accents wrong.
export const MYSQL = [
  'u=root; p="${MYSQL_ROOT_PASSWORD:-${MARIADB_ROOT_PASSWORD:-}}"; own="${MYSQL_USER:-${MARIADB_USER:-}}";',
  'if [ -z "$p" ] && [ -z "${MYSQL_ALLOW_EMPTY_PASSWORD:-${MARIADB_ALLOW_EMPTY_ROOT_PASSWORD:-}}" ] && [ -n "$own" ];',
  'then u="$own"; p="${MYSQL_PASSWORD:-${MARIADB_PASSWORD:-}}"; fi;',
  'set -- -u "$u" --default-character-set=utf8mb4 "--database=${MYSQL_DATABASE:-${MARIADB_DATABASE:-}}";',
  'MYSQL_PWD="$p" exec "$(command -v mysql || command -v mariadb)" "$@"',
].join(' ');

// Each row as it is, for JSON; and each statement with how many rows it touched.
export const MYSQL_ROWS = `${MYSQL} -N -B --raw`;
// `-n`: what it prints and its error come in order.
export const MYSQL_PIECE = `${MYSQL} -B -n -vv`;

const TEXT_OR_COMMENT = `'(?:[^'\\\\]|\\\\[\\s\\S]|'')*'|"(?:[^"\\\\]|\\\\[\\s\\S]|"")*"|\`[^\`]*\`|--[^\\n]*|#[^\\n]*|/\\*[\\s\\S]*?\\*/`;
const TURN = new RegExp(`${TEXT_OR_COMMENT}|(:'n'|:n\\b)`, 'g');

// `:n`, as psql does it: its client has no variables. Not inside a text.
export const withTurn = (sql: string, n: number): string =>
  sql.replace(TURN, (found: string, turn?: string) => (turn === undefined ? found : turn === ':n' ? String(n) : `'${n}'`));

// The client stops at the first error, and closing without the COMMIT undoes
// the rest. What goes before is on the same line: the error says which one of
// the piece it is.
export const mysqlPiece = (sql: string, n?: number): string =>
  `SET SESSION innodb_lock_wait_timeout = 60; START TRANSACTION; ${n === undefined ? sql : withTurn(sql, n)}\n;\nCOMMIT;\n`;

// The error alone: the client prints the statements too, and «Bye» at the end.
export const mysqlError = (output: string): string => (output.match(/^ERROR \d+[\s\S]*?(?=\n+-{14}\n|\n+Bye\s*$|$(?![\s\S]))/m)?.[0] ?? output).trim();

const RESULT = /^-{14}\n([\s\S]*?)\n-{14}\n\nQuery OK, (\d+) rows? affected[^\n]*(?:\nRows matched: (\d+))?/gm;
const COMMENTS = /^(?:\s+|--[^\n]*(?:\n|$)|#[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*/;

// Every INSERT, UPDATE and DELETE of it found no row. An UPDATE that leaves a
// row as it was did find it. Not when it says that it may already exist.
export function mysqlChangedNothing(sql: string, output: string): boolean {
  if (/\bon\s+duplicate\s+key\b|\binsert\s+ignore\b|\bnot\s+exists\b/i.test(sql)) return false;

  const counts = [...output.matchAll(RESULT)]
    .filter(([, statement]) => /^(insert|replace|update|delete|with)\b/i.test(statement!.replace(COMMENTS, '')))
    .map(([, , affected, matched]) => Number(matched ?? affected));

  return counts.length > 0 && counts.every((n) => n === 0);
}
