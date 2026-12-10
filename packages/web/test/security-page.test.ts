import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('lists the security contact and expiry in security.txt', () => {
  const securityTxt = readFileSync(new URL('../public/.well-known/security.txt', import.meta.url), 'utf8');

  expect(securityTxt.match(/^Contact:/gm)).toHaveLength(1);
  expect(securityTxt).toMatch(/^Contact: mailto:security@wyreup\.com$/m);
  expect(securityTxt.match(/^Expires: .*$/gm)).toHaveLength(1);
  expect(securityTxt).toMatch(/^Expires: \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/m);
});

it('has a security page with the reporting contact', () => {
  const page = readFileSync(new URL('../src/pages/security.astro', import.meta.url), 'utf8');

  expect(page).toContain('<h1>Security</h1>');
  expect(page).toContain('href="mailto:security@wyreup.com">security@wyreup.com</a> to report a security issue.');
});
