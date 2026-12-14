import { Section, Code, P, H3 } from '../primitives';
import {
  cliHelp,
  cliStatus,
  cliList,
  cliParse,
  cliAddFile,
  cliAddMarkdown,
  cliRemove,
  cliCommands,
  cliFlags,
} from '../content';

export function CliReferenceSection() {
  return (
      <Section title="4. CLI reference">
        <P>
          Zero-dependency Node CLI at <code>apps/cli/linkedin-posts.mjs</code>. Run it as{' '}
          <code>node apps/cli/linkedin-posts.mjs …</code>. Exit code 0 on success, 1 on usage or
          network errors.
        </P>
        <Code>{cliHelp}</Code>

        <table>
          <thead>
            <tr>
              <th>Command</th>
              <th>Purpose</th>
              <th>Underlying endpoint</th>
            </tr>
          </thead>
          <tbody>
            {cliCommands.map((c) => (
              <tr key={c.command}>
                <td><code>{c.command}</code></td>
                <td>{c.purpose}</td>
                <td><code>{c.endpoint}</code></td>
              </tr>
            ))}
          </tbody>
        </table>

        <H3>Flags</H3>
        <table>
          <thead>
            <tr>
              <th>Flag</th>
              <th>Meaning</th>
              <th>Default</th>
            </tr>
          </thead>
          <tbody>
            {cliFlags.map(([flag, meaning, def]) => (
              <tr key={flag}>
                <td><code>{flag}</code></td>
                <td>{meaning}</td>
                <td><code>{def}</code></td>
              </tr>
            ))}
          </tbody>
        </table>

        <H3>Examples</H3>
        <P><code>status</code></P>
        <Code>{cliStatus}</Code>
        <P><code>list</code></P>
        <Code>{cliList}</Code>
        <P><code>parse</code></P>
        <Code>{cliParse}</Code>
        <P><code>add</code> (file mode)</P>
        <Code>{cliAddFile}</Code>
        <P><code>add</code> (inline Markdown mode)</P>
        <Code>{cliAddMarkdown}</Code>
        <P><code>remove</code></P>
        <Code>{cliRemove}</Code>
      </Section>
  );
}
