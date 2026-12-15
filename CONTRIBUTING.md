# Contributing

Thanks for taking a look. This is a small, single-operator project — small,
focused changes are much easier to review than large ones.

## Getting set up

Prereqs: Node 20+, pnpm 10. No Cloudflare account or LinkedIn app is needed to
run the tests or the local UI.

```bash
pnpm install
cp apps/worker/.dev.vars.example apps/worker/.dev.vars   # only needed for `pnpm dev`
```

See the [README](README.md) for the local ports, the renderer rules and the
production runbook.

## Running the checks

Everything runs through Turborepo from the repo root:

```bash
pnpm typecheck   # all four packages (tsc --noEmit; `node --check` for the CLI)
pnpm test        # vitest suites: packages/render, apps/worker, apps/web
pnpm build       # render → dist, worker typecheck, web vite build
```

There is no separate lint step; `typecheck` plus the tests are the gate. Run all
three before opening a pull request — they are exactly what the CI gate runs
(`.github/workflows/ci.yml`, on every PR and every push to `main`; it uses no
secrets and performs no deploy). Pushing to `main` also triggers the production
deploy (`.github/workflows/deploy.yml`, which repeats the same gate first).

To run one package's tests:

```bash
pnpm --filter @linkedin-poster/render test
pnpm --filter @linkedin-poster/worker test
pnpm --filter @linkedin-poster/web test
```

The worker's HTTP tests drive the real Hono app with an in-memory fake D1
(`apps/worker/test/helpers.ts`), so they need no `wrangler` or workerd.

## Branch and pull request expectations

- Branch off the default branch (`main`); do not push to `main` directly.
- One topic per pull request, with a clear title and a short description of what
  changed and why. Conventional-commit-style titles (`fix:`, `feat:`, `docs:`)
  are welcome but not enforced.
- Keep CI green. A pull request that fails `typecheck`, `test` or `build` is not
  ready for review.
- If you change behaviour, say so in the description and add or update a test
  under the relevant package's `test/` directory.
- Additions that make the app multi-user, add engagement analytics or add
  engagement automation are out of scope — see "What this is / what it isn't" in
  the README.
- Do not commit secrets. `apps/worker/.dev.vars` is gitignored; keep it that way.

## License of contributions

This project is licensed under the **GNU Affero General Public License v3.0 or
later** (`AGPL-3.0-or-later`, see [LICENSE](LICENSE)).

By submitting a pull request you agree that your contribution is licensed under
the same AGPL-3.0-or-later terms, and that you have the right to license it that
way. No separate contributor license agreement is required.
