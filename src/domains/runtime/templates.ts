import type { AppDefinition, TemplateContext } from './types.js';

// The templates of a manifest (`{{port.web}}`, `{{compose}}`), rendered with
// the ports ronin gave the app: see TemplateContext.

const TEMPLATE_RE = /\{\{\s*([\w.-]+)\s*\}\}/g;

function templateKeys(template: string): string[] {
  return [...template.matchAll(TEMPLATE_RE)].map((m) => m[1]);
}

// Whether a step uses the app's compose stack (`{{compose}}`): Docker,
// which only ronin has.
export function usesCompose(template: string): boolean {
  return templateKeys(template).includes('compose');
}

// Names of the `{{port.<name>}}` (and `{{public.port.<name>}}`,
// `{{local.port.<name>}}`) a template uses, so the caller can reserve those
// ports before rendering it.
export function namedPortsIn(template: string): string[] {
  return templateKeys(template).flatMap((key) => {
    const bare = key.replace(/^(public|local)\./, '');
    return bare.startsWith('port.') ? [bare.slice(5)] : [];
  });
}

function portOf(key: string[], ctx: TemplateContext): number | undefined {
  const [head, ...rest] = key;
  if (head === 'port' && rest.length === 1) return ctx.port[rest[0]];
  if (head === 'ports' && rest.length === 2) return ctx.ports[rest[0]]?.[rest[1]];
  return undefined;
}

export function publicUrl(port: number, ctx: Pick<TemplateContext, 'publicHost' | 'publicScheme' | 'publicPorts'>): string {
  return ctx.publicHost ? `${ctx.publicScheme ?? 'https'}://${ctx.publicHost}:${ctx.publicPorts?.[String(port)] ?? port}` : `http://127.0.0.1:${port}`;
}

// The ports a template exposes through `{{public.…}}` — what a preview has
// to publish on the tailnet for the app to work from another machine.
export function publicPortsIn(template: string, ctx: TemplateContext): number[] {
  return templateKeys(template).flatMap((key) => {
    const [head, ...rest] = key.split('.');
    if (head !== 'public') return [];
    const port = portOf(rest, ctx);
    return port === undefined ? [] : [port];
  });
}

// A loopback URL to one of the app's ports, written as a template:
// `http://127.0.0.1:{{ports.web.80}}`, `http://localhost:{{port.api}}`.
const LOOPBACK_URL_RE = /https?:\/\/(?:127\.0\.0\.1|localhost):\{\{\s*(ports?\.[\w.-]+)\s*\}\}/g;

// What a preview does to the env of a `start` step: a loopback URL there is
// one the process hands to a browser (an SPA's API URL), and a browser on
// another machine can't reach this host's 127.0.0.1 — so it becomes the
// port's public URL, without the manifest having to say so. Only `start`
// env: `run`/`wait` steps talk to the app from this host, before anything is
// published.
export function publicizeTemplate(template: string): string {
  return template.replace(LOOPBACK_URL_RE, (_, key: string) => `{{public.${key}}}`);
}

// The app's `compose.env`, as its templates are rendered: a loopback URL in
// it is the browser's too. For a container, its own 127.0.0.1 has none of
// the app's ports.
export function composeEnvTemplates(app: Pick<AppDefinition, 'compose'>): Record<string, Record<string, string>> {
  return Object.fromEntries(
    Object.entries(app.compose?.env ?? {}).map(([service, env]) => [
      service,
      Object.fromEntries(Object.entries(env).map(([name, value]) => [name, publicizeTemplate(value)])),
    ]),
  );
}

export function renderTemplate(template: string, ctx: TemplateContext): string {
  return template.replace(TEMPLATE_RE, (_, key: string) => {
    const [head, ...rest] = key.split('.');
    let value: unknown;
    if (head === 'compose' && rest.length === 0) value = ctx.compose;
    else if (head === 'dir' && rest.length === 0) value = ctx.dir;
    else if (head === 'publicHost' && rest.length === 0) value = ctx.publicHost ?? '127.0.0.1';
    else if (head === 'public') {
      const port = portOf(rest, ctx);
      value = port === undefined ? undefined : publicUrl(port, ctx);
    } else if (head === 'local') value = portOf(rest, ctx);
    else value = portOf([head, ...rest], ctx);
    if (value === undefined) throw new Error(`variable de plantilla desconocida: {{${key}}}`);
    return String(value);
  });
}
