import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { openBox, requestHeaders, responseHeaders, rewriteStream, rewrites, type BoxPort } from '../box/proxy.js';

const apps: BoxPort[] = [
  { listen: 1, port: 3000, public: 'https://previews.example.ts.net:20001' },
  { listen: 2, port: 4000, public: 'https://previews.example.ts.net:20002' },
  { listen: 3, port: 80, public: 'https://previews.example.ts.net:20003' },
];
const { find, out, back } = rewrites(apps);

describe('las URL de una aplicación, hacia afuera', () => {
  it.each([
    ['http://localhost:4000/api', 'https://previews.example.ts.net:20002/api'],
    ['http://127.0.0.1:3000', 'https://previews.example.ts.net:20001'],
    ['ws://localhost:4000/ws', 'wss://previews.example.ts.net:20002/ws'],
    ['http://localhost/login', 'https://previews.example.ts.net:20003/login'],
    ['"http:\\/\\/localhost:4000\\/api"', '"https:\\/\\/previews.example.ts.net:20002\\/api"'],
    ['?next=http%3A%2F%2Flocalhost%3A3000%2Fx', '?next=https%3A%2F%2Fpreviews.example.ts.net%3A20001%2Fx'],
  ])('%s', (local, expected) => {
    expect(out(local)).toBe(expected);
  });

  it.each(['http://localhost:30001', 'http://localhost:5432', 'http://localhost.example.com', 'localhost:4000', 'http://mylocalhost:4000'])(
    '%s se queda como está',
    (text) => {
      expect(out(text)).toBe(text);
    },
  );

  it('vuelven a ser las de localhost hacia adentro', () => {
    const text = 'https://previews.example.ts.net:20001/a https%3A%2F%2Fpreviews.example.ts.net%3A20002%2Fb https://previews.example.ts.net:20009/c';

    expect(back(text)).toBe('http://localhost:3000/a http%3A%2F%2Flocalhost%3A4000%2Fb https://previews.example.ts.net:20009/c');
  });
});

describe('una respuesta por partes', () => {
  async function through(chunks: Buffer[]): Promise<Buffer[]> {
    const stream = rewriteStream(find);
    const given: Buffer[] = [];
    stream.on('data', (chunk: Buffer) => given.push(chunk));
    for (const chunk of chunks) stream.write(chunk);
    stream.end();
    await new Promise((resolve) => stream.on('end', resolve));

    return given;
  }

  it('cambia una URL cortada en cualquier punto, y no rompe los acentos', async () => {
    const text = Buffer.from('<a href="http://localhost:4000/ñandú">Añadir</a> http://localhost:30001 fin');

    for (let i = 1; i < text.length; i++) {
      const given = await through([text.subarray(0, i), text.subarray(i)]);

      expect(Buffer.concat(given).toString()).toBe('<a href="https://previews.example.ts.net:20002/ñandú">Añadir</a> http://localhost:30001 fin');
    }
  });

  it('no retiene un evento que ya está completo', async () => {
    const given = await through([Buffer.from('data: hola\n\n'), Buffer.from('data: chau\n\n')]);

    expect(given.map(String).filter(Boolean)).toEqual(['data: hola\n\n', 'data: chau\n\n']);
  });
});

describe('las cabeceras', () => {
  it('la aplicación ve una petición de localhost', () => {
    const headers = requestHeaders(
      { host: 'previews.example.ts.net:20002', origin: 'https://previews.example.ts.net:20001', 'x-forwarded-host': 'previews.example.ts.net:20002' },
      4000,
      back,
    );

    expect(headers).toEqual({ host: 'localhost:4000', origin: 'http://localhost:3000' });
  });

  it('quien abre la preview recibe las públicas', () => {
    const headers = responseHeaders(
      { location: 'http://localhost:3000/inicio', 'access-control-allow-origin': 'http://localhost:3000', 'set-cookie': ['a=1; Domain=localhost; Path=/'] },
      out,
    );

    expect(headers).toEqual({
      location: 'https://previews.example.ts.net:20001/inicio',
      'access-control-allow-origin': 'https://previews.example.ts.net:20001',
      'set-cookie': ['a=1; Path=/'],
    });
  });
});

describe('las puertas', () => {
  const open: net.Server[] = [];
  afterEach(() => open.splice(0).forEach((server) => server.close()));

  const started = async (server: net.Server): Promise<number> => {
    open.push(server);
    if (!server.listening) await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

    return (server.address() as AddressInfo).port;
  };
  const doorTo = async (port: number, publicUrl = 'http://preview.localhost:20001') => {
    const [server] = openBox({ apps: [{ listen: 0, port, public: publicUrl }], services: [] }, '127.0.0.1');
    await new Promise((resolve) => server!.once('listening', resolve));

    return started(server!);
  };

  it('un formulario llega con las URL locales, y la respuesta sale con las públicas', async () => {
    let got = '';
    const app = http.createServer((req, res) => {
      req.on('data', (chunk) => (got += chunk));
      req.on('end', () => res.setHeader('content-type', 'application/json').end(JSON.stringify({ url: `http://${req.headers.host}/listo` })));
    });
    const port = await started(app);
    const door = await doorTo(port);

    const response = await fetch(`http://127.0.0.1:${door}/`, { method: 'POST', body: new URLSearchParams({ next: 'http://preview.localhost:20001/a' }) });

    expect(await response.json()).toEqual({ url: 'http://preview.localhost:20001/listo' });
    expect(got).toBe(`next=${encodeURIComponent(`http://localhost:${port}/a`)}`);
  });

  it('un websocket pasa entero', async () => {
    const app = http.createServer();
    app.on('upgrade', (req, socket, head) => {
      socket.unshift(head);
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n${req.headers.host}|`);
      socket.pipe(socket);
    });
    const port = await started(app);
    const door = await doorTo(port);

    const said = await new Promise<string>((resolve) => {
      let text = '';
      const client = net.connect(door, '127.0.0.1', () =>
        client.write('GET /hmr HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\nhola'),
      );
      client.on('data', (chunk) => {
        text += chunk;
        if (!text.endsWith('hola')) return;
        client.destroy();
        resolve(text);
      });
    });

    expect(said).toContain(`localhost:${port}|hola`);
  });

  it('dice que la aplicación no responde', async () => {
    const door = await doorTo(1);

    const response = await fetch(`http://127.0.0.1:${door}/`);

    expect(response.status).toBe(502);
  });
});
