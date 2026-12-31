// How long a turn has gone without a word from the model (#1661). When
// codex's connection goes quiet it waits 300 s before trying again, and its
// first retry isn't announced: without this, the chat looks like ronin is
// the one that's slow. Counted here, from what codex says as the turn goes.

const MINUTE = 60_000;
// When it's said, since the last word: then every five minutes.
const SAID_AT = [1, 2, 5, 10];
const THEN_EVERY = 5;

// What isn't the model's doing: the person's own message, given back.
const ECHO = 'userMessage';
// What the model does itself. Anything else that starts (a command, a
// tool, a patch) runs here, and until it ends nobody waits for the model.
const MODELS_OWN = new Set(['reasoning', 'agentMessage', 'plan', 'webSearch']);

// The model's service has no room (`server_overloaded`): it turns the
// request down and says when to come back, some five minutes later.
const FULL = new Set(['serverOverloaded', 'policyCapacityUnavailable']);
export const isFull = (error: any): boolean => FULL.has(error?.codexErrorInfo);
// The connection itself; without a reason, it's what codex means too.
const CONNECTION = ['httpConnectionFailed', 'responseStreamConnectionFailed', 'responseStreamDisconnected'];

export const fullText = (who: string) => `${capital(who)} está saturado y rechazó el pedido varias veces. Prueba más tarde, con otro modelo o con otro agente.`;

function nextAfter(minutes: number): number {
  return SAID_AT.find((at) => at > minutes) ?? (Math.floor(minutes / THEN_EVERY) + 1) * THEN_EVERY;
}

export class ModelSilence {
  private since = Date.now();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private told = false;
  // Its last retry was because the service is full: the wait says so too.
  private full = false;
  private readonly running = new Set<string>();

  constructor(
    // Who is waited for, as the chat names it: «OpenAI», «el gateway».
    private readonly who: string,
    private readonly say: (line: string) => void,
  ) {
    this.wait(0);
  }

  // A notice of codex's during the turn.
  notice(method: string, params: any): void {
    const item = params?.item;
    if (method === 'error' && params?.willRetry === true) return this.retrying(params.error);
    if (!method.startsWith('item/') || item?.type === ECHO) return;

    this.heard();
    if (method === 'item/started' && !MODELS_OWN.has(item?.type)) this.running.add(String(item?.id));
    if (method === 'item/completed') this.running.delete(String(item?.id));
    if (this.running.size) this.clear();
  }

  end(): void {
    this.clear();
  }

  private heard(): void {
    const minutes = this.minutes();
    if (this.told) this.say(minutes ? `${capital(this.who)} respondió después de ${minutes} min` : `${capital(this.who)} volvió a responder`);
    this.told = false;
    this.full = false;
    this.since = Date.now();
    this.wait(0);
  }

  // «Reconnecting... 2/5»: which try it's on.
  private retrying(error: any): void {
    const [, at, of] = /(\d+)\/(\d+)/.exec(String(error?.message ?? '')) ?? [];
    this.told = true;
    this.full = isFull(error);
    this.say(`${this.why(error?.codexErrorInfo)}: Codex reintenta${at ? ` (${at} de ${of})` : ''}`);
  }

  private why(info: unknown): string {
    if (this.full) return `${capital(this.who)} está saturado`;
    const connection = !info || info === 'other' || (typeof info === 'object' && CONNECTION.some((kind) => kind in info));

    return connection ? `Se cortó la conexión con ${this.who}` : `${capital(this.who)} devolvió un error`;
  }

  private wait(said: number): void {
    this.clear();
    const next = nextAfter(said);
    this.timer = setTimeout(
      () => {
        this.told = true;
        this.say(this.full ? `${capital(this.who)} está saturado: sin respuesta hace ${next} min` : `Sin respuesta de ${this.who} hace ${next} min`);
        this.wait(next);
      },
      Math.max(0, this.since + next * MINUTE - Date.now()),
    );
    this.timer.unref();
  }

  private minutes(): number {
    return Math.floor((Date.now() - this.since) / MINUTE);
  }

  private clear(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}

const capital = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
