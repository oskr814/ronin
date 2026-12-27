// What was agreed with who asked: the summary its answers left (the older
// requests have it in the message that showed it), or, without one, the
// answers given. The team and who asked read the same.

interface Summary {
  decisions: Array<{ topic: string; decision: string }>;
  out: string[];
  team: string[];
}

interface Said {
  understood?: Summary;
  answers?: Array<{ question: string; answer: string; unsure?: boolean }>;
}

export const summaryRows = (u: Summary): Array<[string, string]> => [
  ...u.decisions.map((x): [string, string] => [x.topic, x.decision]),
  ...(u.team.length ? [['Lo decide el equipo', u.team.join(' · ')] as [string, string]] : []),
  ...(u.out.length ? [['Queda fuera', u.out.join(' · ')] as [string, string]] : []),
];

export function agreed(d: { messages: Said[]; interview?: { understood?: Summary | null } | null }): Array<[string, string]> {
  const summary = d.interview?.understood ?? d.messages.filter((m) => m.understood).at(-1)?.understood;
  if (summary) return summaryRows(summary);

  return d.messages.flatMap((m) => (m.answers ?? []).map((a): [string, string] => [a.question, a.unsure ? 'Lo decide el equipo' : a.answer]));
}
