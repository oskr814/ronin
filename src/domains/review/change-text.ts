import { fenceBlock } from '@platform/agents/prompts.js';
import type { ExternalChange } from '@platform/integrations/contract/code.js';
import { reviewCode } from './code.js';

// The PR as it is now: its branch, its reviews and its text.
export async function changeOf(prNumber: number): Promise<ExternalChange> {
  const repo = await reviewCode();

  return repo.code.getChange(repo.change(prNumber));
}

// The title and description a review is given, since its run reads nothing of
// GitHub itself. Null for a staged change that has no PR yet.
export async function aboutChange(task: { prNumber: number; staged?: boolean; onPr?: number }): Promise<string | null> {
  const number = task.staged ? task.onPr : task.prNumber;
  if (!number) return null;

  const { title, body } = await changeOf(number);

  return fenceBlock('PR', `# ${title}\n\n${body.trim() || '(sin descripción)'}`);
}
