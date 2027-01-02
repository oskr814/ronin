// What Ajustes says of each tool there is to connect (#1670): its fields, what
// a repository gets of it and what may be read. The rest, in platform/tools/.

export type Kind = 'sentry' | 'sonarqube' | 'grafana' | 'tsuga' | 'jenkins' | 'api';

export interface ToolText {
  name: string;
  what: string;
  url: { value: string; placeholder: string; help: string };
  user?: { help: string };
  credential: { label: string; help: string };
  // What each repository chooses of it: one, and how it's written when it can't be listed.
  resource?: { the: string; one: string; many: string; example: string };
  reads: Array<[string, string]>;
}

export const KNOWN: Record<Exclude<Kind, 'api'>, ToolText> = {
  sentry: {
    name: 'Sentry',
    what: 'Errores de la aplicación',
    url: {
      value: 'https://sentry.io',
      placeholder: 'https://sentry.io',
      help: 'Solo cambia si Sentry está en un servidor propio, o si la organización tiene su dirección.',
    },
    credential: { label: 'Token', help: 'Con permisos de lectura: event:read, project:read y org:read.' },
    resource: { the: 'El proyecto', one: 'proyecto', many: 'proyectos', example: 'northwind/web' },
    reads: [
      ['Errores y sus eventos', 'El stack trace, la versión y cuántas veces pasó. Sin los datos de la persona a la que le pasó.'],
      ['Versiones publicadas', 'Con sus commits.'],
    ],
  },
  sonarqube: {
    name: 'SonarQube',
    what: 'Calidad y seguridad del código',
    url: { value: '', placeholder: 'https://sonarqube.example.com', help: 'La del servidor propio. En SonarQube Cloud, https://sonarcloud.io.' },
    credential: { label: 'Token', help: 'Uno de usuario, que vea los proyectos. Los de análisis solo sirven para publicar resultados.' },
    resource: { the: 'El proyecto', one: 'proyecto', many: 'proyectos', example: 'northwind_shoppingcart' },
    reads: [
      ['Hallazgos del análisis', 'Errores, vulnerabilidades y puntos de seguridad, con su archivo y su línea.'],
      ['Estado del quality gate', 'Qué condición no se cumple, también en una rama o en un cambio sin mergear.'],
      ['Cobertura y duplicación', 'Del proyecto y de cada archivo.'],
    ],
  },
  grafana: {
    name: 'Grafana',
    what: 'Paneles y alertas',
    url: { value: '', placeholder: 'https://grafana.example.com', help: 'La instalación tiene que poder llegar a este servidor.' },
    credential: { label: 'Token', help: 'De una cuenta de servicio con el rol Viewer.' },
    resource: { the: 'La carpeta', one: 'carpeta', many: 'carpetas', example: 'Tienda (fe1x2k9)' },
    reads: [
      ['Paneles', 'Los datos que muestran, con su consulta guardada. El agente no escribe consultas a las fuentes de datos.'],
      ['Alertas', 'Cuáles están activas y desde cuándo.'],
    ],
  },
  tsuga: {
    name: 'Tsuga',
    what: 'Logs, trazas y métricas',
    url: { value: 'https://api.tsuga.com', placeholder: 'https://api.tsuga.com', help: 'La de su API. Normalmente no cambia.' },
    credential: { label: 'Operation API key', help: 'Con permiso de lectura en logs, traces, metrics, service, issue y documentation.' },
    resource: { the: 'El servicio', one: 'servicio', many: 'servicios', example: 'checkout' },
    reads: [
      ['Logs y trazas', 'Los del servicio. Un log puede traer datos de una persona.'],
      ['Errores', 'Las excepciones agrupadas, cuántas veces pasaron y desde cuándo.'],
      ['Métricas', 'Un número en el tiempo, del servicio.'],
    ],
  },
  jenkins: {
    name: 'Jenkins',
    what: 'Builds, sus logs y pruebas',
    url: { value: '', placeholder: 'https://jenkins.example.com', help: 'La instalación tiene que poder llegar a este servidor.' },
    user: { help: 'Conviene uno que solo lea los jobs que hacen falta.' },
    credential: { label: 'API token', help: 'Sale de la página de ese usuario en Jenkins, en Security.' },
    resource: { the: 'El job', one: 'job', many: 'jobs', example: 'tienda/main' },
    reads: [
      ['Builds y su resultado', 'Cuándo corrieron y con qué commits.'],
      ['El log de un build', 'Solo el final, que es donde suele estar el error.'],
      ['Pruebas que fallaron', 'Con su mensaje.'],
    ],
  },
};

export const KINDS = Object.keys(KNOWN) as Array<keyof typeof KNOWN>;
export const isKnown = (kind: string): kind is keyof typeof KNOWN => Object.hasOwn(KNOWN, kind);

// Said wherever a credential is typed.
export const KEPT = 'Se guarda cifrada y no se vuelve a mostrar. El agente no la recibe: pide la consulta, y vuelve solo la respuesta.';
