import { createContext, useContext } from 'react';

// What's in a request's page does on the page around it: open what's folded,
// a run in Corridas, or an image in the lightbox.
export type Section = 'chat' | 'repro' | 'tech' | 'gh' | 'his' | 'runs' | 'data';

export interface Actions {
  show(section: Section): void;
  run(runId: string): void;
  zoom(file: string): void;
}
export const ActionsContext = createContext<Actions>({ show() {}, run() {}, zoom() {} });
export const useActions = () => useContext(ActionsContext);
