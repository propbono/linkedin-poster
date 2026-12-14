/**
 * Documentation page: how CLI users and external AI agents compose and schedule
 * posts via the HTTP API and the CLI. Every endpoint, field, and command shown
 * here is verified against the actual worker/CLI source — no invented routes.
 *
 * This file is only the route shell: the content strings live in `docs/content.ts`,
 * the presentational primitives in `docs/primitives.tsx`, and one component per
 * reference section in `docs/sections/`.
 */

import {
  ApiReferenceSection,
  AuthenticationSection,
  CliReferenceSection,
  MarkdownFormatSection,
  QuickstartSection,
  WorkedExampleSection,
} from './docs/sections';

export function Docs() {
  return (
    <div className="docs">
      <h1>API &amp; CLI reference</h1>
      <p className="hint">
        This page documents the worker HTTP API and the CLI exactly as implemented. Local worker
        default: <code>http://localhost:8787</code>. The web app proxies <code>/api</code> to the
        worker in dev.
      </p>

      <QuickstartSection />
      <MarkdownFormatSection />
      <ApiReferenceSection />
      <CliReferenceSection />
      <AuthenticationSection />
      <WorkedExampleSection />
    </div>
  );
}
