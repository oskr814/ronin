// What a connection's credential is sealed for (platform/crypto/sealed.ts).
export const CONNECTION_CREDENTIAL_PURPOSE = 'connection-credential';

// A person's own account in an integration, connected in «Mis cuentas» (#617).
export const PERSON_ACCOUNT_PURPOSE = 'person-account';

// A variable of a preview (domains/runtime/preview-vars.ts), for its PR and
// its name: moved to another row, it doesn't open.
export const previewVarPurpose = (repo: string, pr: number, name: string) => `preview-var:${repo}#${pr}:${name}`;

// The credential of a workspace's tool (platform/tools/), for that one alone.
export const workspaceToolPurpose = (id: string) => `workspace-tool:${id}`;

// The key the browser's notices are signed with (#1197).
export const PUSH_KEY_PURPOSE = 'push-key';
