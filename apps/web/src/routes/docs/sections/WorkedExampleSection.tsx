import { Section, Code, P } from '../primitives';
import {
  workedFile,
  workedSteps,
} from '../content';

export function WorkedExampleSection() {
  return (
      <Section title="6. Worked example">
        <P>
          Three posts scheduled across one week, submitted with the CLI, then verified with{' '}
          <code>list</code>.
        </P>
        <P>Save this as <code>week.md</code>:</P>
        <Code>{workedFile}</Code>
        <P>Then:</P>
        <Code>{workedSteps}</Code>
      </Section>
  );
}
