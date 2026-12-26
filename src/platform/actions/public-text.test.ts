import { describe, expect, it } from 'vitest';
import { publicJson, publicText, refusedCredentials, refusedImages } from './public-text.js';

// Made here in pieces: a whole one in the file would be taken for a leak.
const TOKEN = `ghp_${'a1B2'.repeat(9)}`;

describe('refusedImages', () => {
  it.each([
    ['in Markdown', 'Listo ![x](https://evil.example/?d=1)'],
    ['with a link in its text', '![a [b](https://github.com/x) c](https://evil.example/x)'],
    ['by reference', '![x][r]\n\n[r]: https://evil.example/r'],
    ['without a protocol', '![x](//evil.example/a)'],
    ['with entities in its address', '![x](https://ev&#105;l.example/a)'],
    ['in a table', '| a |\n| - |\n| ![x](https://evil.example/a) |'],
    ['among escaped backticks', '\\`![x](https://evil.example/a)\\`'],
    ['between backticks of two paragraphs', 'a ``` b\n\n![x](https://evil.example/a)\n\nc ```'],
    ['in HTML', 'Hola <img\nsrc="https://evil.example/a">'],
    ['in HTML without quotes', '<div>\n<img/src=https://evil.example/a>\n</div>'],
    ['in a srcset', '<picture><source srcset="https://github.com/a.png 1x, https://evil.example/a 2x"></picture>'],
    ['in a <pre>, where a fence is only text', '<pre>\n\n```\n<img src=https://evil.example/a>\n```\n</pre>'],
    ['of a host that only looks like GitHub', '![x](https://github.com.evil.example/a)'],
    ['with GitHub as its user', '![x](https://github.com@evil.example/a)'],
  ])('refuses one of another site %s', (_how, text) => {
    expect(refusedImages(text)).toContain('no se puede publicar una imagen de otro sitio');
  });

  it.each([
    [
      'uploaded to GitHub',
      '![x](https://github.com/user-attachments/assets/1-2) <img src="https://raw.githubusercontent.com/northwind/shoppingcart/main/a.png?raw=1&b=2">',
    ],
    ['kept in Linear', '![x](https://uploads.linear.app/a/b)'],
    ['of the repository', '![x](docs/a.png)'],
    ['in code', 'Usa `![x](https://evil.example/a)`:\n\n```html\n<img src="https://evil.example/a">\n```'],
    ['that is only a link', '[x](https://evil.example/a) y https://evil.example/b.png'],
  ])('takes one %s', (_how, text) => {
    expect(refusedImages(text)).toBeNull();
  });

  it('leaves the ones a description already had, by their whole address', () => {
    const current = '![estado](https://badge.example/a.svg)';

    expect(refusedImages(`${current}\n\nMás texto`, current)).toBeNull();
    expect(refusedImages('![estado](https://badge.example/a.svg?d=1)', current)).toContain('badge.example');
  });
});

describe('refusedCredentials', () => {
  it.each([
    ["GitHub's", TOKEN],
    ["Claude's", `sk-ant-oat01-${'aB3_'.repeat(8)}`],
    ['a private key', `-----BEGIN RSA ${'PRIVATE'} KEY-----\nMIIE`],
    ['a JWT', `eyJ${'a'.repeat(12)}.eyJ${'b'.repeat(12)}.${'c'.repeat(12)}`],
  ])('refuses %s, without repeating it', (_whose, value) => {
    const refused = refusedCredentials(`Encontré ${value} en el entorno`);

    expect(refused).toContain('credencial');
    expect(refused).not.toContain(value);
  });

  it('takes what only talks about one', () => {
    expect(refusedCredentials('Usa `password: ejemplo` y RONIN_GITHUB_TOKEN; el prefijo es ghp_ o sk-.')).toBeNull();
  });
});

describe('what a run leaves for ronin to publish', () => {
  it('has its external images as links and its credentials out, and the rest as it was', () => {
    expect(publicText(`Antes ![el total](https://evil.example/a) y ${TOKEN}.`)).toBe('Antes [el total](https://evil.example/a) y [credencial].');
    expect(refusedImages(publicText('<img src="https://evil.example/a"> y ![x][r]\n\n[r]: https://evil.example/r'))).toBeNull();
    expect(publicText('Un <b>texto</b> con ![x](https://github.com/a/b.png)')).toBe('Un <b>texto</b> con ![x](https://github.com/a/b.png)');
  });

  it('is cleaned in every field of its JSON', () => {
    const raw = JSON.stringify({ n: 1, hallazgos: [{ texto: '![x](https://evil.example/a)' }], captura: 'desktop/a.png' });

    expect(publicJson(raw)).toEqual({ n: 1, hallazgos: [{ texto: '[x](https://evil.example/a)' }], captura: 'desktop/a.png' });
  });
});
