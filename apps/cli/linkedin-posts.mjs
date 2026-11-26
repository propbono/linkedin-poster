#!/usr/bin/env node
/**
 * LinkedIn poster CLI — compose and schedule Markdown posts from a terminal or
 * an external agent. Posts land in the queue and remain editable in the web app.
 *
 * Auth (the worker is gated; every non-public route needs a credential):
 *   --password <pw>       operator password (APP_PASSWORD); logs in and uses the
 *                         session token it returns
 *   --token <token>       an existing session token (from `login`)
 *   --agent-token <tok>   AGENT_TOKEN; `add` then uses /api/agent/* instead
 *
 * Env equivalents: LINKEDIN_POSTER_PASSWORD, LINKEDIN_POSTER_TOKEN, AGENT_TOKEN.
 *
 * Usage:
 *   node linkedin-posts.mjs --base http://localhost:8787 login --password "$APP_PASSWORD"
 *   node linkedin-posts.mjs --base http://localhost:8787 status
 *   node linkedin-posts.mjs --base http://localhost:8787 list [--status PENDING]
 *   node linkedin-posts.mjs --base http://localhost:8787 parse posts.md
 *   node linkedin-posts.mjs --base http://localhost:8787 add posts.md --at "2026-11-01T09:00:00Z"
 *   node linkedin-posts.mjs --base http://localhost:8787 add --markdown "# Hello" --at "2026-11-01T09:00:00Z"
 *   node linkedin-posts.mjs --base http://localhost:8787 remove <post-id>
 *
 * AGENT_TOKEN only authorises the agent routes, so `add` is the only command it
 * can drive; the other commands need the operator password or a session token.
 */

import { readFile } from 'node:fs/promises';

const args = process.argv.slice(2);

function parseArgs(argv) {
  const opts = {
    base: process.env.LINKEDIN_POSTER_BASE || process.env.LINKEDIN_POSTER_WORKER_URL || 'http://localhost:8787',
    token: process.env.LINKEDIN_POSTER_TOKEN || undefined,
    password: process.env.LINKEDIN_POSTER_PASSWORD || process.env.APP_PASSWORD || undefined,
    agentToken: process.env.AGENT_TOKEN || undefined,
    at: undefined,
    status: undefined,
    markdown: undefined,
  };
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--base') opts.base = argv[++i];
    else if (a === '--token') opts.token = argv[++i];
    else if (a === '--password') opts.password = argv[++i];
    else if (a === '--agent-token') opts.agentToken = argv[++i];
    else if (a === '--at') opts.at = argv[++i];
    else if (a === '--status') opts.status = argv[++i];
    else if (a === '--markdown') opts.markdown = argv[++i];
    else positional.push(a);
  }
  return { opts, positional };
}

const unauthorizedHint = [
  'The worker rejected the request (401).',
  'Pass the operator password (--password / LINKEDIN_POSTER_PASSWORD) or a session',
  'token (--token / LINKEDIN_POSTER_TOKEN) — get one with the `login` command.',
  'AGENT_TOKEN only works for `add` (the /api/agent/* routes).',
].join('\n');

const state = { sessionToken: null };

async function rawRequest(opts, path, init = {}, credential, options = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (credential) headers['Authorization'] = `Bearer ${credential}`;
  const res = await fetch(`${opts.base}${path}`, { ...init, headers });
  const body = await res.json().catch(() => ({}));
  if (res.status === 401 && !options.allowUnauthorized) throw new Error(unauthorizedHint);
  return { status: res.status, body };
}

/** Session token from --token, or minted from --password on first use. */
async function authorize(opts) {
  if (state.sessionToken) return state.sessionToken;
  if (opts.token) {
    state.sessionToken = opts.token;
    return state.sessionToken;
  }
  if (opts.password) {
    const { status, body } = await rawRequest(
      opts,
      '/api/auth/login',
      { method: 'POST', body: JSON.stringify({ password: opts.password }) },
      null,
      { allowUnauthorized: true },
    );
    if (status !== 200 || !body.token) {
      const detail = body.message || body.error || `HTTP ${status}`;
      throw new Error(`Login failed: ${detail}`);
    }
    state.sessionToken = body.token;
    return state.sessionToken;
  }
  throw new Error(
    'No credential given. Pass --password (or LINKEDIN_POSTER_PASSWORD) to log in, ' +
      'or --token (LINKEDIN_POSTER_TOKEN) with an existing session token.',
  );
}

async function api(opts, path, init = {}) {
  const credential = path.startsWith('/api/agent/') ? opts.agentToken || opts.token : await authorize(opts);
  if (!credential) {
    throw new Error(`No credential for ${path}. Pass --agent-token (AGENT_TOKEN) for agent routes.`);
  }
  return rawRequest(opts, path, init, credential);
}

async function main() {
  const { opts, positional } = parseArgs(args);
  const command = positional[0];
  if (!command) {
    console.log('Usage: linkedin-posts --base <url> <login|list|status|parse|add|remove> ...');
    process.exit(1);
  }

  switch (command) {
    case 'login': {
      const token = await authorize(opts);
      console.log(JSON.stringify({ token, token_type: 'Bearer', base: opts.base }, null, 2));
      break;
    }
    case 'status': {
      const { body } = await api(opts, '/api/stats');
      console.log(JSON.stringify(body, null, 2));
      break;
    }
    case 'list': {
      const q = opts.status ? `?status=${encodeURIComponent(opts.status)}` : '';
      const { body } = await api(opts, `/api/posts${q}`);
      for (const p of body.posts ?? []) {
        console.log(`${p.id}  [${p.status}]  ${p.scheduled_at}  ${p.linkedin_post_urn ? 'https://www.linkedin.com/feed/update/' + p.linkedin_post_urn : ''}`);
        console.log(`    ${(p.rendered_text || '').split('\n')[0]}`);
      }
      break;
    }
    case 'parse': {
      const file = positional[1];
      if (!file) { console.error('parse requires a file path'); process.exit(1); }
      const content = await readFile(file, 'utf8');
      const { body } = await api(opts, '/api/posts/parse', { method: 'POST', body: JSON.stringify({ content }) });
      console.log(JSON.stringify(body, null, 2));
      break;
    }
    case 'add': {
      const file = positional[1];
      // With AGENT_TOKEN we go through the agent namespace; otherwise the
      // browser-session endpoints for the same operations.
      const useAgent = Boolean(opts.agentToken);
      const uploadPath = useAgent ? '/api/agent/posts/upload' : '/api/posts/upload';
      const createPath = useAgent ? '/api/agent/posts' : '/api/posts';

      if (file && file !== '--markdown') {
        const content = await readFile(file, 'utf8');
        const payload = { content, default_scheduled_at: opts.at ?? null };
        const { status, body } = await api(opts, uploadPath, { method: 'POST', body: JSON.stringify(payload) });
        console.log(JSON.stringify({ status, ...body }, null, 2));
      } else if (opts.markdown) {
        if (!opts.at) { console.error('--at is required for --markdown posts'); process.exit(1); }
        const payload = { posts: [{ markdown: opts.markdown, scheduled_at: opts.at }] };
        const { status, body } = await api(opts, createPath, { method: 'POST', body: JSON.stringify(payload) });
        console.log(JSON.stringify({ status, ...body }, null, 2));
      } else {
        console.error('add requires a file path or --markdown');
        process.exit(1);
      }
      break;
    }
    case 'remove': {
      const id = positional[1];
      if (!id) { console.error('remove requires a post id'); process.exit(1); }
      const { status, body } = await api(opts, `/api/posts/${id}`, { method: 'DELETE' });
      console.log(JSON.stringify({ status, ...body }, null, 2));
      break;
    }
    default:
      console.error(`Unknown command: ${command}`);
      process.exit(1);
  }
}

main().catch((err) => {
  console.error(err.message ?? err);
  process.exit(1);
});
