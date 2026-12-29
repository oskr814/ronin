// How long a title that ronin writes may be: a spec's, a part's, an
// issue's, a pull request's. It fits in one line of a list, and it's what
// Linear takes as a project's name.
export const TITLE_MAX = 80;

export const TITLE_TOO_LONG = { message: `el título pasa de ${TITLE_MAX} caracteres: acórtalo y deja el detalle en el texto` };

// For a title that is already written and goes where a longer one is refused.
export function shortTitle(title: string): string {
  const line = title.replace(/\s+/g, ' ').trim();

  return line.length > TITLE_MAX ? `${line.slice(0, TITLE_MAX - 1).trimEnd()}…` : line;
}
