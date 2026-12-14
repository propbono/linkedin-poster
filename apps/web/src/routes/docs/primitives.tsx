export function Section(props: { id?: string; title: string; children: React.ReactNode }) {
  return (
    <section className="card" id={props.id}>
      <h2>{props.title}</h2>
      {props.children}
    </section>
  );
}

export function Code(props: { children: string }) {
  return (
    <pre>
      <code>{props.children}</code>
    </pre>
  );
}

export function P(props: { className?: string; children: React.ReactNode }) {
  return <p className={props.className}>{props.children}</p>;
}

export function H3(props: { children: React.ReactNode }) {
  return <h3>{props.children}</h3>;
}
