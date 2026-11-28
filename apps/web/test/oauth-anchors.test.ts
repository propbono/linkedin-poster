import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

function collectFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...collectFiles(full));
    else if (/\.(tsx?|jsx?)$/.test(name)) out.push(full);
  }
  return out;
}

describe('OAuth start links', () => {
  it('builds every OAuth start anchor from oauthStartUrl()', () => {
    const src = fileURLToPath(new URL('../src', import.meta.url));
    for (const file of collectFiles(src)) {
      const text = readFileSync(file, 'utf8');
      expect(text, `${file} must not use a same-origin /api/auth/login anchor`).not.toContain(
        'href="/api/auth/login"',
      );
    }
  });
});
