import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseCart } from '../src/import.js';
import { receipt } from '../src/receipt.js';

const priceOf = (text) => parseCart(`Mesa;${text};1`).lines[0].price;

test('un precio con separador de miles se lee entero', () => {
  assert.equal(priceOf('1.250,00'), 125_000);
  assert.equal(priceOf('1.234.500,00'), 123_450_000);
  assert.match(receipt(parseCart('Sofá;2.400,50;1')), /Total: 2400,50 €/);
});

test('los precios que ya se leían dan lo mismo', () => {
  assert.equal(priceOf('12,50'), 1250);
  assert.equal(priceOf('8'), 800);
  assert.equal(priceOf('8.50'), 850);
});
