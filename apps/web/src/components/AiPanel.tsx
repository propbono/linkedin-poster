import { useState } from 'react';
import type { AIAction } from '@linkedin-poster/render';
import { runAi } from '../api';

interface Props {
  markdown: string;
  onResult: (markdown: string) => void;
}

const ACTIONS: { key: AIAction; label: string }[] = [
  { key: 'draft', label: 'Draft from notes' },
  { key: 'rewrite', label: 'Rewrite' },
  { key: 'shorten', label: 'Shorten' },
  { key: 'tone', label: 'Change tone' },
  { key: 'hook', label: 'Add hook' },
];

export function AiPanel({ markdown, onResult }: Props) {
  const [notes, setNotes] = useState('');
  const [tone, setTone] = useState('professional');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(action: AIAction) {
    setBusy(true);
    setError(null);
    try {
      const res = await runAi({ action, markdown, notes, tone });
      onResult(res.markdown);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card">
      <h2>AI assistant</h2>
      <div className="field">
        <label>Notes (for draft-from-notes)</label>
        <textarea
          rows={2}
          placeholder="Bullet points or a topic…"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
        />
      </div>
      <div className="field">
        <label>Tone</label>
        <input
          type="text"
          value={tone}
          onChange={(e) => setTone(e.target.value)}
          placeholder="professional, casual, bold…"
        />
      </div>
      <div className="ai-grid">
        {ACTIONS.map((a) => (
          <button key={a.key} disabled={busy} onClick={() => run(a.key)}>
            {a.label}
          </button>
        ))}
      </div>
      {busy && <p className="hint">Working…</p>}
      {error && <p className="error-text">{error}</p>}
    </div>
  );
}
