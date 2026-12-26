export type Tracker = 'linear' | 'jira';

export interface Person {
  id: string;
  name: string;
}

// Where someone can say who they are (`key`, a workspace's slug): its Linear
// team, or its JIRA project. Its people are read apart, each workspace's.
export interface TrackerPlace {
  key: string;
  name: string;
  repos: string[];
  team: string;
  workspace?: string | null;
  // The Atlassian team chosen for the JIRA project.
  group?: string;
  // Its people come in a list; if not, they're searched by name.
  listed: boolean;
}

// Who the person said they are, by workspace.
export type WhoTheyAre = Record<string, { id: string; name?: string }>;
