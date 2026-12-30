import { describe, it, expect } from 'vitest';
import { config } from '@platform/config/config.js';
import { bigRequestMail, closedMail, doneMail, interviewMail, prototypeMail, replyMail, teamPrMail, teamRequestMail } from '../mail.js';
import type { PortalUser } from '@domains/access/types.js';
import type { PortalRequest } from '../requests.js';

const user: PortalUser = {
  id: 'u1',
  email: 'mf@x.com',
  name: 'María Fernández',
  grants: [],
  disabled: false,
  sessionVersion: 1,
  createdAt: '',
  createdBy: 'oskr814',
};
const request = (over: Partial<PortalRequest> = {}): PortalRequest => ({
  number: 31,
  userId: 'u1',
  repo: 'northwind/shoppingcart',
  app: 'backoffice',
  title: 'Abrir la ficha del cliente',
  status: 'asking',
  questions: 1,
  messages: [
    { id: 1, from: 'person', text: 'Quiero <b>abrir</b> la ficha', images: ['1-1.png'], at: '2026-10-17T10:00:00Z' },
    { id: 2, from: 'ronin', text: '¿En las tres pantallas?', images: [], at: '2026-10-17T10:02:00Z' },
  ],
  createdAt: '',
  updatedAt: '',
  ...over,
});
const LINK = `${config.dashboard.url}/pedidos/31`;

describe('portal mails', () => {
  it("a question carries ronin's reply and the link to answer it", () => {
    const mail = replyMail(request(), user);
    expect(mail).toMatchObject({ to: 'mf@x.com', subject: 'ronin te hizo una pregunta: Abrir la ficha del cliente' });
    expect(mail.text).toContain('¿En las tres pantallas?');
    expect(mail.text).toContain(LINK);
    expect(replyMail(request({ status: 'minor' }), user).subject).toMatch(/^ronin te respondió/);
  });

  it('an interview says how many questions ronin left and links to the form (#225)', () => {
    const asked = request({
      status: 'interviewing',
      messages: [
        { id: 1, from: 'person', text: 'Precios para mayoristas', images: [], at: '' },
        {
          id: 2,
          from: 'ronin',
          text: 'Es más que un ajuste.',
          images: [],
          questions: [
            { id: 'a', kind: 'text', text: '¿Quién?' },
            { id: 'b', kind: 'text', text: '¿Cuándo?' },
          ],
          at: '',
        },
      ],
    });
    const mail = interviewMail(asked, user);
    expect(mail.subject).toBe('ronin te dejó unas preguntas: Abrir la ficha del cliente');
    expect(mail.text).toContain('ronin te dejó 2 preguntas sobre tu pedido P-31');
    expect(mail.text).toContain('Es más que un ajuste.');
    expect(mail.text).toContain(LINK);
    expect(mail.html).toContain('Responder las preguntas');
  });

  it('a big one tells the person the team has it', () => {
    const mail = bigRequestMail(request({ status: 'big' }), user);
    expect(mail.subject).toBe('Recibimos tu pedido: Abrir la ficha del cliente');
    expect(mail.text).toMatch(/equipo de desarrollo/);
  });

  it("the team's mail has the verdict, the conversation and where the images are", () => {
    const mail = teamRequestMail(
      request({ status: 'minor', verdict: { kind: 'minor', proposal: 'Un enlace', instruction: 'x', summary: 'ClientInfoPanel.tsx', at: '' } }),
      user,
      'team@x.com',
      '/data/requests/31/img',
    );
    expect(mail).toMatchObject({ to: 'team@x.com', subject: '[ronin] Pedido P-31 (ajuste chico): Abrir la ficha del cliente' });
    for (const part of ['María Fernández <mf@x.com>', 'Propuesta: Un enlace', 'ClientInfoPanel.tsx', '¿En las tres pantallas?', '/data/requests/31/img'])
      expect(mail.text).toContain(part);
  });

  it("the team's mail has what the person decided in the interview (#225)", () => {
    const r = request({
      status: 'big',
      interview: { rounds: 1, corrections: 0, confirmed: true },
      verdict: { kind: 'big', reason: 'Regla nueva', summary: 'PriceList', at: '' },
      messages: [
        { id: 1, from: 'person', text: 'Precios', images: [], at: '2026-10-17T10:00:00Z' },
        { id: 2, from: 'person', text: '', images: [], answers: [{ id: 'q', question: '¿Quién?', answer: 'Gerencia' }], at: '2026-10-17T10:05:00Z' },
        {
          id: 3,
          from: 'ronin',
          text: 'Así lo entendí',
          images: [],
          understood: { decisions: [{ topic: 'Quién decide', decision: 'Gerencia' }], out: [], team: ['Los avisos'] },
          at: '2026-10-17T10:06:00Z',
        },
      ],
    });
    const mail = teamRequestMail(r, user, 'team@x.com', '/data');
    expect(mail.text).toContain('Lo que definió la persona (lo confirmó):\n- Quién decide: Gerencia\nPara decidir el equipo: Los avisos');
    expect(teamRequestMail(request(), user, 'team@x.com', '/data').text).not.toContain('Lo que definió');
  });

  it("the team's mail has what the answers left agreed, without asking whether it was confirmed", () => {
    const r = request({
      status: 'big',
      interview: { rounds: 1, corrections: 0, understood: { decisions: [{ topic: 'Quién decide', decision: 'Gerencia' }], out: [], team: [] } },
      messages: [{ id: 1, from: 'person', text: '', images: [], answers: [{ id: 'q', question: '¿Quién?', answer: 'Gerencia' }], at: '2026-10-17T10:05:00Z' }],
    });

    const mail = teamRequestMail(r, user, 'team@x.com', '/data');

    expect(mail.text).toContain('Lo que definió la persona:\n- Quién decide: Gerencia');
  });

  it('the prototype mail sends the person to their request, where the images are', () => {
    const mail = prototypeMail(request({ status: 'proposed' }), user);
    expect(mail.subject).toBe('Tu prototipo está listo: Abrir la ficha del cliente');
    expect(mail.text).toContain(LINK);
    expect(mail.html).not.toContain('<img');
  });

  it('an approved or turned-down prototype tells the team, with the last prototype and its diff', () => {
    const prototypes = [{ round: 1, summary: 'Hace un Link', patch: '1.diff', messageId: 3, at: '' }];
    const verdict = { kind: 'minor' as const, proposal: 'Un enlace', instruction: 'x', summary: 'ClientInfoPanel.tsx', at: '' };
    const approved = teamRequestMail(
      request({ status: 'approved', verdict, prototypes, decision: { kind: 'approved', at: '' } }),
      user,
      'team@x.com',
      '/data/requests/31',
      '+<Link>',
    );
    expect(approved.subject).toBe('[ronin] Pedido P-31 (prototipo aprobado): Abrir la ficha del cliente');
    for (const part of [
      'La persona vio el prototipo: prototipo aprobado.',
      'El prototipo 1:\nHace un Link',
      'Diff del prototipo 1:',
      '+<Link>',
      'los diffs de los prototipos',
    ])
      expect(approved.text).toContain(part);
    const rejected = teamRequestMail(
      request({
        status: 'big',
        verdict: { ...verdict, kind: 'big', reason: 'La persona no aprobó el prototipo.' },
        prototypes,
        decision: { kind: 'rejected', at: '' },
      }),
      user,
      'team@x.com',
      '/data/requests/31',
    );
    expect(rejected.subject).toContain('(prototipo no aprobado)');
    expect(bigRequestMail(request({ status: 'big', decision: { kind: 'rejected', at: '' } }), user).text).toContain('lo que conversamos sobre el prototipo');
  });

  it('tells the person when it merged, and the team when its PR waits for them', () => {
    expect(doneMail(request({ status: 'done' }), user)).toMatchObject({
      to: 'mf@x.com',
      subject: 'Listo, sale en la próxima actualización: Abrir la ficha del cliente',
    });
    const team = teamPrMail(
      request({ status: 'approved', issue: { number: 9, url: 'https://github.com/x/y/issues/9' } }),
      user,
      'team@x.com',
      'https://github.com/x/y/pull/10',
    );
    expect(team.subject).toBe('[ronin] Pull request para aprobar: pedido P-31 (Abrir la ficha del cliente)');
    for (const part of ['https://github.com/x/y/pull/10', 'Tiene el auto-merge activado', 'https://github.com/x/y/issues/9']) expect(team.text).toContain(part);
  });

  it('tells the person when the team closed its issue, solved or not for now', () => {
    expect(closedMail(request({ status: 'resolved' }), user)).toMatchObject({
      subject: 'Resuelto: Abrir la ficha del cliente',
      text: expect.stringContaining('resolvió tu pedido P-31'),
    });
    expect(closedMail(request({ status: 'declined' }), user)).toMatchObject({
      subject: 'Revisamos tu pedido: Abrir la ficha del cliente',
      text: expect.stringContaining('decidió no hacerlo por ahora'),
    });
  });

  it('escapes what people wrote in the HTML', () => {
    expect(replyMail(request({ messages: [{ id: 2, from: 'ronin', text: '<img src=x onerror=alert(1)>', images: [], at: '' }] }), user).html).not.toContain(
      '<img',
    );
  });
});

describe('where the mails of a request take the person (#1484)', () => {
  it('to the dashboard, wherever they asked it', () => {
    const inPortal = doneMail(request({ status: 'done' }), user);
    const inDashboard = prototypeMail(
      request({ inDashboard: true, prototypes: [{ round: 1, summary: '', html: '1.html', version: 1, messageId: 2, at: '' }] }),
      user,
    );

    expect(inPortal.text).toContain(`${config.dashboard.url}/pedidos/31`);
    expect(inDashboard.text).toContain(`${config.dashboard.url}/pedidos/31`);
    expect(inDashboard.text).toContain('Míralo en el tablero');
    expect(inDashboard.text).not.toContain('imágenes');
  });
});
