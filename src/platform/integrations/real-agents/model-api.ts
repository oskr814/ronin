import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

// The models' API, made up (#1490): what the real `claude` and `codex` talk
// to in real-agents.pg.test.ts, as if it were a gateway, without an account
// or its quota. Anthropic's Messages and OpenAI's Responses, streamed.
//
// Its model does what the last message says:
//   «Corre: <command>»   it calls the agent's shell with it, once
//   anything else        it answers
// and it always answers «Vi: » with every `dato-<word>` in the request, so
// a test knows what reached the model: a tool's result, an earlier turn.

export interface Asked {
  path: string;
  auth: string;
  // The names of the tools it was offered.
  tools: string[];
  body: any;
}

export interface ModelApi {
  url: string;
  // The calls that asked for an answer, in order.
  asked: Asked[];
  // Turns every call down, as a gateway whose key has no budget left.
  spent: boolean;
  close: () => Promise<void>;
}

const RUN = /^Corre: (.+)$/m;

export const seenIn = (body: unknown): string => `Vi: ${[...new Set(JSON.stringify(body).match(/dato-[a-z]+/g) ?? [])].join(', ') || 'nada'}`;

const textOf = (content: unknown): string =>
  typeof content === 'string' ? content : Array.isArray(content) ? content.map((c: any) => (typeof c?.text === 'string' ? c.text : '')).join('\n') : '';

function stream(res: ServerResponse, events: Array<{ type: string; [key: string]: unknown }>): void {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const event of events) res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  res.end();
}

// ---------- Anthropic's

function claudeCommand(body: any): string | null {
  const last = (body.messages ?? []).filter((m: any) => m.role === 'user').at(-1);
  if (Array.isArray(last?.content) && last.content.some((c: any) => c.type === 'tool_result')) return null;

  return RUN.exec(textOf(last?.content))?.[1] ?? null;
}

function answerClaude(res: ServerResponse, body: any, n: number): void {
  const command = claudeCommand(body);
  const usage = { input_tokens: 100, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 10 };
  const block = command ? { type: 'tool_use', id: `toolu_${n}`, name: 'Bash', input: {} } : { type: 'text', text: '' };
  const delta = command
    ? { type: 'input_json_delta', partial_json: JSON.stringify({ command, description: 'Lo que pide la prueba' }) }
    : { type: 'text_delta', text: seenIn(body.messages) };
  const message = { id: `msg_${n}`, type: 'message', role: 'assistant', model: body.model, stop_sequence: null };

  if (!body.stream) {
    const content = command ? { ...block, input: { command } } : { type: 'text', text: seenIn(body.messages) };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ...message, content: [content], stop_reason: command ? 'tool_use' : 'end_turn', usage }));
    return;
  }

  stream(res, [
    { type: 'message_start', message: { ...message, content: [], stop_reason: null, usage } },
    { type: 'content_block_start', index: 0, content_block: block },
    { type: 'content_block_delta', index: 0, delta },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: command ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 10 } },
    { type: 'message_stop' },
  ]);
}

// ---------- OpenAI's

// codex names its shell by version and by model, each with its arguments.
function codexCall(tools: string[], command: string): { name: string; arguments: string } {
  if (tools.includes('exec_command')) return { name: 'exec_command', arguments: JSON.stringify({ cmd: command }) };
  if (tools.includes('shell_command')) return { name: 'shell_command', arguments: JSON.stringify({ command }) };
  if (tools.includes('shell')) return { name: 'shell', arguments: JSON.stringify({ command: ['bash', '-lc', command] }) };

  throw new Error(`codex no ofrece una consola conocida: ${tools.join(', ')}`);
}

function codexCommand(body: any): string | null {
  const last = (body.input ?? []).at(-1);

  return last?.role === 'user' ? (RUN.exec(textOf(last.content))?.[1] ?? null) : null;
}

function answerCodex(res: ServerResponse, body: any, tools: string[], n: number): void {
  const command = codexCommand(body);
  const text = seenIn(body.input);
  const item = command
    ? { type: 'function_call', id: `fc_${n}`, call_id: `call_${n}`, ...codexCall(tools, command) }
    : { type: 'message', id: `msg_${n}`, role: 'assistant', content: [{ type: 'output_text', text, annotations: [] }] };
  const response = { id: `resp_${n}`, object: 'response', model: body.model };
  const usage = {
    input_tokens: 100,
    input_tokens_details: { cached_tokens: 0 },
    output_tokens: 10,
    output_tokens_details: { reasoning_tokens: 0 },
    total_tokens: 110,
  };

  stream(res, [
    { type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
    { type: 'response.output_item.added', output_index: 0, item: command ? { ...item, arguments: '' } : { ...item, content: [] } },
    ...(command ? [] : [{ type: 'response.output_text.delta', item_id: `msg_${n}`, output_index: 0, content_index: 0, delta: text }]),
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response: { ...response, status: 'completed', output: [item], usage } },
  ]);
}

// ---------- the server

async function bodyOf(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);

  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
}

export async function startModelApi(): Promise<ModelApi> {
  const api: ModelApi = { url: '', asked: [], spent: false, close: async () => {} };

  const answer = async (req: IncomingMessage, res: ServerResponse) => {
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.method !== 'POST') return json(path === '/v1/models' ? 200 : 404, { data: [] });

    const body = await bodyOf(req);
    if (path === '/v1/messages/count_tokens') return json(200, { input_tokens: 100 });
    if (path !== '/v1/messages' && path !== '/v1/responses') return json(404, { error: { message: `no hay ${path}` } });

    const tools = (body.tools ?? []).map((t: any) => String(t.name ?? t.type));
    api.asked.push({ path, auth: String(req.headers.authorization ?? ''), tools, body });
    // As LiteLLM says it.
    if (api.spent) {
      const error = { type: 'budget_exceeded', message: 'Budget has been exceeded! Current cost: 50.1, Max budget: 50.0', code: '400' };
      return json(400, { type: 'error', error });
    }

    const n = api.asked.length;

    return path === '/v1/messages' ? answerClaude(res, body, n) : answerCodex(res, body, tools, n);
  };
  const server = createServer((req, res) => {
    answer(req, res).catch((error: Error) => {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: error.message } }));
    });
  });
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));

  api.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  api.close = () =>
    new Promise((closed) => {
      server.close(() => closed());
      server.closeAllConnections();
    });

  return api;
}
