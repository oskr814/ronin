import type { TemplateContext } from './types.js';

// The addresses in an app's steps (`http://127.0.0.1:{{port.3000}}`), with
// the port of this host its box answers on.
export function renderTemplate(template: string, ctx: Pick<TemplateContext, 'port'>): string {
  return template.replace(/\{\{port\.([\w-]+)\}\}/g, (_, name: string) => {
    const port = ctx.port[name];
    if (port === undefined) throw new Error(`la aplicación no tiene el puerto ${name}`);

    return String(port);
  });
}

export function publicUrl(port: number, ctx: Pick<TemplateContext, 'publicHost' | 'publicScheme' | 'publicPorts'>): string {
  return ctx.publicHost ? `${ctx.publicScheme ?? 'https'}://${ctx.publicHost}:${ctx.publicPorts?.[String(port)] ?? port}` : `http://127.0.0.1:${port}`;
}
