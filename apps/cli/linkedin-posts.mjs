#!/usr/bin/env node
/**
 * LinkedIn poster CLI — compose and schedule Markdown posts from a terminal or
 * an external agent. Posts land in the queue and remain editable in the web app.
 *
 * Usage:
 *   node linkedin-posts.mjs --base http://localhost:8787 list [--status PENDING]
 *   node linkedin-posts.mjs --base http://localhost:8787 status
 *   node linkedin-posts.mjs --base http://localhost:8787 parse posts.md
 *   node linkedin-posts.mjs --base http://localhost:8787 add posts.md --at "2026-11-01T09:00:00Z"
 *   node linkedin-posts.mjs --base http://localhost:8787 add --markdown "# Hello" --at "2026-11-01T09:00:00Z"
 *   node linkedin-posts.mjs --base http://localhost:8787 remove <post-id>
 *
 * Options:
 *   --base <url>      Worker base URL (default http://localhost:8787)
 *   --token <token>   AGENT_TOKEN bearer value, if the worker has one set
 */

import { readFile } from 'node:fs/promises';

const args = process.argv.slice(2);

function parseArgs(argv) {
  const opts = { base: 'http://localhost:8787', token: undefined, at: undefined, status: undefined, markdown: undefined };
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--base') opts.base = argv[++i];
    else if (a === '--token') opts.token = argv[++i];
    else if (a === '--at') opts.at = argv[++i];
    else if (a === '--status') opts.status = argv[++i];
    else if (a === '--markdown') opts.markdown = argv[++i];
    else positional.push(a);
  }
  return { opts, positional };
}

function headers(opts) {
  const h = { 'Content-Type': 'application/json' };
  if (opts.token) h['Authorization'] = `Bearer ${opts.token}`;
  return h;
}

async function api(opts, path, init = {}) {
  const res = await fetch(`${opts.base}${path}`, { ...init, headers: { ...headers(opts), ...(init.headers || {}) } });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}

async function main() {
  const { opts, positional } = parseArgs(args);
  const command = positional[0];
  if (!command) {
    console.log('Usage: linkedin-posts --base <url> <list|status|parse|add|remove> ...');
    process.exit(1);
  }

  switch (command) {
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
      let payload;
      if (file && file !== '--markdown') {
        const content = await readFile(file, 'utf8');
        payload = { content, default_scheduled_at: opts.at ?? null };
        const { status, body } = await api(opts, '/api/posts/upload', { method: 'POST', body: JSON.stringify(payload) });
        console.log(JSON.stringify({ status, ...body }, null, 2));
      } else if (opts.markdown) {
        if (!opts.at) { console.error('--at is required for --markdown posts'); process.exit(1); }
        payload = { posts: [{ markdown: opts.markdown, scheduled_at: opts.at }] };
        const { status, body } = await api(opts, '/api/posts', { method: 'POST', body: JSON.stringify(payload) });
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
