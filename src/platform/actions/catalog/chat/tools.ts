import { z } from 'zod';

// Connecting a tool of the workspace from the chat (#1670): the agent says
// which one and where it is, and an administrator types its credential on the
// card. The schema is strict and has no place for it.

const line = (max: number) => z.string().trim().min(1).max(max);

export const TOOL_CHAT_ACTIONS = {
  'tool.connect': {
    summary:
      'Pide conectar una herramienta al workspace (Sentry, SonarQube, Grafana, Tsuga, Jenkins u otra API), para consultarla después con `ronin-act tool`. Queda una tarjeta con un campo enmascarado, donde un administrador escribe la credencial: nunca la ves, y no la pidas en un mensaje. Solo cuando la persona pide conectarla.',
    input: z
      .object({
        kind: z.enum(['sentry', 'sonarqube', 'grafana', 'tsuga', 'jenkins', 'api']).describe('"api": cualquier otra, con name, purpose y paths'),
        url: line(500)
          .optional()
          .describe(
            'La dirección del servidor, la que dio la persona. De Sentry y de Tsuga, solo si no es https://sentry.io o https://api.tsuga.com; la de SonarQube Cloud es https://sonarcloud.io',
          ),
        user: line(200).optional().describe('El usuario, si la persona lo dijo: en Jenkins, o con auth "basic". Sin él, lo pide la tarjeta'),
        name: line(60).optional().describe('De "api": cómo se llama'),
        purpose: line(500).optional().describe('De "api": para qué sirve, en una línea. Es lo que se lee después para saber cuándo usarla'),
        paths: z
          .array(line(300))
          .min(1)
          .max(50)
          .optional()
          .describe('De "api": las rutas que se podrán leer, las menos posibles. `*` es una parte cualquiera y `**`, todo lo que siga'),
        auth: z.enum(['bearer', 'basic', 'header']).optional().describe('De "api": con un token (por defecto), con usuario y token, o con un encabezado'),
        header: line(80).optional().describe('Con auth "header": cómo se llama el encabezado'),
        resource: line(500)
          .optional()
          .describe(
            'Lo del repositorio en ella, solo si la persona lo dijo: el proyecto de Sentry (organización/proyecto), la clave del proyecto de SonarQube, el servicio de Tsuga o el job de Jenkins. La carpeta de Grafana se elige después, en su página',
          ),
        repo: line(200).optional().describe('De qué repositorio es `resource` (dueño/nombre), si no es el de esta conversación'),
      })
      .strict(),
  },
} as const;

export const TOOL_CHAT_ACTION_OF = {
  'tool.connect': { action: 'tool-connect', card: true },
} as const;
