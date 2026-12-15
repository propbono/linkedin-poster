import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

/**
 * Migration safety guard: every file under `apps/worker/migrations/` must be
 * non-lossy. A destructive statement is allowed only when BOTH of these hold:
 *
 *   1. The file is listed in `APPROVED_DESTRUCTIVE_MIGRATIONS` below. Adding a
 *      filename there is the record of captain approval: it must be reviewed
 *      and approved by a human, and `main` is branch-protected with required
 *      review so the entry cannot land without an approved pull request.
 *   2. The file carries an explicit `-- destructive-approved: <reason>` marker
 *      comment explaining why the loss is acceptable.
 *
 * An agent can write the marker itself, so the marker alone is not enough; the
 * allowlist entry is the out-of-band approval gate. This suite runs as part of
 * `pnpm test`, so CI fails a PR that adds a destructive migration missing
 * either requirement.
 */

const MIGRATIONS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../migrations',
);

const APPROVAL_MARKER = /^[ \t]*--[ \t]*destructive-approved:[ \t]*\S+[^\r\n]*$/im;

/**
 * Captain-approved destructive migrations. Each entry is an explicit,
 * human-reviewed approval of a specific migration file. A filename may only be
 * added here via a reviewed pull request against the branch-protected `main`;
 * the entry itself is the record of captain approval.
 */
const APPROVED_DESTRUCTIVE_MIGRATIONS = new Set<string>([
  '0005_drop_oauth_states.sql',
]);

const DESTRUCTIVE_PATTERNS: Array<{ name: string; re: RegExp }> = [
  { name: 'DROP TABLE', re: /\bDROP\s+TABLE\b/i },
  { name: 'DROP COLUMN', re: /\bDROP\s+COLUMN\b/i },
  { name: 'DELETE FROM', re: /\bDELETE\s+FROM\b/i },
  { name: 'TRUNCATE', re: /\bTRUNCATE\b/i },
  // Catches `ALTER TABLE ... DROP [COLUMN] ...` as well as DROP COLUMN above.
  { name: 'ALTER ... DROP', re: /\bALTER\s+TABLE\b[^;]*\bDROP\b/i },
];

/** Strip SQL comments so explanatory prose (e.g. "no DROP TABLE") is ignored. */
export function stripSqlComments(sql: string): string {
  return sql.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ');
}

export function destructiveStatements(sql: string): string[] {
  const body = stripSqlComments(sql);
  return DESTRUCTIVE_PATTERNS.filter(({ re }) => re.test(body)).map(({ name }) => name);
}

export function hasDestructiveApproval(sql: string): boolean {
  return APPROVAL_MARKER.test(sql);
}

export function migrationViolations(files: Array<{ name: string; sql: string }>): string[] {
  const violations: string[] = [];
  for (const { name, sql } of files) {
    const destructive = destructiveStatements(sql);
    if (destructive.length === 0) continue;
    if (!APPROVED_DESTRUCTIVE_MIGRATIONS.has(name)) {
      violations.push(
        `${name}: ${destructive.join(', ')} without a captain-approved allowlist entry`,
      );
      continue;
    }
    if (!hasDestructiveApproval(sql)) {
      violations.push(
        `${name}: ${destructive.join(', ')} without a "-- destructive-approved: <reason>" comment`,
      );
    }
  }
  return violations;
}

describe('migration guard: destructive statement detection', () => {
  it.each([
    ['DROP TABLE IF EXISTS oauth_states;', 'DROP TABLE'],
    ['drop table old_posts;', 'DROP TABLE'],
    ['ALTER TABLE posts DROP COLUMN legacy;', 'DROP COLUMN'],
    ['ALTER TABLE posts DROP legacy;', 'ALTER ... DROP'],
    ['DELETE FROM posts WHERE id = 1;', 'DELETE FROM'],
    ['TRUNCATE TABLE login_attempts;', 'TRUNCATE'],
    ['alter table posts\n  drop column image_url;', 'DROP COLUMN'],
  ])('flags %j', (sql, expected) => {
    expect(destructiveStatements(sql)).toContain(expected);
  });

  it('ignores destructive keywords that only appear in comments', () => {
    const sql = [
      '-- We never DROP TABLE or DELETE FROM anything here.',
      '/* TRUNCATE is forbidden */',
      'ALTER TABLE posts ADD COLUMN note TEXT;',
    ].join('\n');
    expect(destructiveStatements(sql)).toEqual([]);
  });

  it('does not flag additive ALTER TABLE statements', () => {
    expect(destructiveStatements('ALTER TABLE posts ADD COLUMN image_url TEXT;')).toEqual([]);
    expect(destructiveStatements('CREATE TABLE IF NOT EXISTS notes (id TEXT);')).toEqual([]);
  });
});

describe('migration guard: approval marker', () => {
  it('waives a destructive statement only with an allowlist entry and a reason', () => {
    const sql = [
      '-- destructive-approved: drops an unused table after its data was migrated',
      'DROP TABLE IF EXISTS old_table;',
    ].join('\n');
    expect(migrationViolations([{ name: '0005_drop_oauth_states.sql', sql }])).toEqual([]);
  });

  it('rejects a destructive migration missing the allowlist entry even with a marker', () => {
    const sql = [
      '-- destructive-approved: drops an unused table after its data was migrated',
      'DROP TABLE IF EXISTS old_table;',
    ].join('\n');
    const violations = migrationViolations([{ name: '0006_drop_old.sql', sql }]);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain('0006_drop_old.sql');
    expect(violations[0]).toContain('allowlist');
  });

  it('rejects an allowlisted migration whose marker has no reason', () => {
    const sql = ['-- destructive-approved:', 'DROP TABLE old_table;'].join('\n');
    const violations = migrationViolations([{ name: '0005_drop_oauth_states.sql', sql }]);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain('destructive-approved');
  });

  it('rejects an unmarked destructive migration', () => {
    const violations = migrationViolations([
      { name: '0006_cleanup.sql', sql: 'DELETE FROM login_attempts;' },
    ]);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain('0006_cleanup.sql');
    expect(violations[0]).toContain('DELETE FROM');
  });
});

describe('migration guard: apps/worker/migrations', () => {
  it('contains no unapproved destructive migration', () => {
    const files = readdirSync(MIGRATIONS_DIR)
      .filter((name) => name.endsWith('.sql'))
      .sort()
      .map((name) => ({
        name,
        sql: readFileSync(path.join(MIGRATIONS_DIR, name), 'utf8'),
      }));

    expect(files.length).toBeGreaterThan(0);
    expect(migrationViolations(files)).toEqual([]);
  });

  it('grandfathers 0005_drop_oauth_states.sql with an allowlist entry and a marker', () => {
    const sql = readFileSync(path.join(MIGRATIONS_DIR, '0005_drop_oauth_states.sql'), 'utf8');
    expect(destructiveStatements(sql)).toContain('DROP TABLE');
    expect(hasDestructiveApproval(sql)).toBe(true);
    expect(migrationViolations([{ name: '0005_drop_oauth_states.sql', sql }])).toEqual([]);
  });
});
