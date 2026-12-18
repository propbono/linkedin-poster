import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from '@tanstack/react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { renderMarkdown, LINKEDIN_MAX_CHARS, LINKEDIN_MAX_COMMENT_CHARS } from '@linkedin-poster/render';
import {
  usePost,
  useSettings,
  useAuthStatus,
  createPosts,
  updatePost,
  parseMarkdownFile,
  toLocalInput,
  fromLocalInput,
  nextSlotISO,
  type ParseDraft,
} from '../api';
import { Preview } from '../components/Preview';
import { AiPanel } from '../components/AiPanel';

interface DraftState {
  draft: ParseDraft;
  scheduleLocal: string;
}

export function Compose() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const params = useParams({ strict: false }) as { postId?: string };
  const postId = params.postId;
  const editing = !!postId;

  const postQuery = usePost(postId);
  const settingsQuery = useSettings();
  const authQuery = useAuthStatus();

  const [markdown, setMarkdown] = useState('');
  const [firstComment, setFirstComment] = useState('');
  const [scheduleLocal, setScheduleLocal] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<DraftState[]>([]);
  const [uploadWarnings, setUploadWarnings] = useState<string[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const initializedSchedule = useRef(false);

  // Prefill when editing an existing post.
  useEffect(() => {
    if (editing && postQuery.data) {
      setMarkdown(postQuery.data.markdown);
      setFirstComment(postQuery.data.first_comment ?? '');
      setScheduleLocal(toLocalInput(postQuery.data.scheduled_at));
      initializedSchedule.current = true;
    }
  }, [editing, postQuery.data]);

  // Default schedule = first preferred slot for a new post.
  useEffect(() => {
    if (!editing && !initializedSchedule.current && settingsQuery.data) {
      const slot = settingsQuery.data.preferred_time_slots[0] ?? '09:00';
      setScheduleLocal(toLocalInput(nextSlotISO(slot)));
      initializedSchedule.current = true;
    }
  }, [editing, settingsQuery.data]);

  const rendered = useMemo(() => renderMarkdown(markdown), [markdown]);
  const overLimit = rendered.char_count > LINKEDIN_MAX_CHARS;
  // The comment preview runs through the same renderer as the body (and the
  // worker renders it with that same function), so preview == posted payload.
  const renderedComment = useMemo(() => renderMarkdown(firstComment), [firstComment]);
  const commentOverLimit = renderedComment.char_count > LINKEDIN_MAX_COMMENT_CHARS;
  const firstCommentOrNull = firstComment.trim() === '' ? null : firstComment;
  const tooManyImages = rendered.images.length > 1;
  const postBodyHasImage = useMemo(
    () => renderMarkdown(postQuery.data?.markdown ?? '').images.length > 0,
    [postQuery.data?.markdown],
  );

  const saveMutation = useMutation({
    mutationFn: async () => {
      const scheduled_at = fromLocalInput(scheduleLocal);
      if (!scheduled_at) throw new Error('Pick a valid schedule time');
      if (editing) {
        const patch: { markdown: string; scheduled_at: string; first_comment?: string | null; image_url?: string | null } = {
          markdown,
          scheduled_at,
          first_comment: firstCommentOrNull,
        };
        if (!postBodyHasImage) {
          patch.image_url = postQuery.data?.image_url ?? null;
        } else if (rendered.images.length === 0) {
          patch.image_url = null;
        }
        await updatePost(postId!, patch);
      } else {
        await createPosts([{ markdown, scheduled_at, first_comment: firstCommentOrNull }]);
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['posts'] });
      queryClient.invalidateQueries({ queryKey: ['stats'] });
      navigate({ to: '/' });
    },
    onError: (err) => setError((err as Error).message),
  });

  async function handleFile(file: File) {
    setError(null);
    setUploadWarnings([]);
    try {
      const content = await file.text();
      const parsed = await parseMarkdownFile(content);
      setUploadWarnings(parsed.warnings);
      setDrafts(
        parsed.posts.map((d) => ({
          draft: d,
          scheduleLocal: d.scheduled_at ? toLocalInput(d.scheduled_at) : scheduleLocal,
        })),
      );
    } catch (err) {
      setError((err as Error).message);
    }
  }

  const createDraftsMutation = useMutation({
    mutationFn: async () => {
      const posts = drafts
        .map((d) => ({
          markdown: d.draft.markdown,
          scheduled_at: fromLocalInput(d.scheduleLocal),
          first_comment: d.draft.first_comment ?? null,
          image_url: d.draft.frontmatter_image ?? undefined,
        }))
        .filter((p) => p.scheduled_at !== '');
      if (posts.length === 0) throw new Error('At least one draft needs a schedule time');
      return createPosts(posts);
    },
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['posts'] });
      queryClient.invalidateQueries({ queryKey: ['stats'] });
      const n = res.posts.length;
      const errCount = res.errors?.length ?? 0;
      if (errCount > 0) setNotice(`Scheduled ${n} post(s); ${errCount} skipped with errors.`);
      else setNotice(`Scheduled ${n} post(s).`);
      setDrafts([]);
      if (fileInputRef.current) fileInputRef.current.value = '';
    },
    onError: (err) => setError((err as Error).message),
  });

  return (
    <div>
      <h1>{editing ? 'Edit post' : 'Compose a post'}</h1>

      {editing && postQuery.isLoading && <p className="hint">Loading…</p>}
      {editing && postQuery.data?.status === 'POSTED' && (
        <p className="error-text">This post has already been published and cannot be edited.</p>
      )}

      <div className="split">
        <div className="card">
          <h2>Markdown</h2>
          <div className="field">
            <textarea
              className="editor"
              value={markdown}
              onChange={(e) => setMarkdown(e.target.value)}
              placeholder={
                '# A post title\n\nWrite your post here. **Bold** becomes plain text, - lists become • bullets, and [links](https://example.com) become URLs.\n\nAttach one image with ![screenshot](https://example.com/image.png) — it is uploaded to LinkedIn, and a post shows either an image or a link card (the image wins).\n\n#hashtag @mention'
              }
            />
            <div className={`char-count ${overLimit ? 'over' : ''}`}>
              {rendered.char_count} / {LINKEDIN_MAX_CHARS} characters
            </div>
          </div>

          <div className="field">
            <label>Schedule (your local time)</label>
            <input
              type="datetime-local"
              value={scheduleLocal}
              onChange={(e) => setScheduleLocal(e.target.value)}
            />
          </div>

          <div className="field">
            <label>First comment (optional)</label>
            <textarea
              className="editor comment-editor"
              value={firstComment}
              onChange={(e) => setFirstComment(e.target.value)}
              placeholder={
                'Posted as one comment right after the post goes live — the usual place for a link, since links in the post body can reduce reach. Rendered with the same rules as the post body.'
              }
            />
            <div className={`char-count ${commentOverLimit ? 'over' : ''}`}>
              {renderedComment.char_count} / {LINKEDIN_MAX_COMMENT_CHARS} comment characters
            </div>
            {firstComment.trim() !== '' && !renderedComment.text && (
              <div className="hint">(renders to nothing — no comment will be posted)</div>
            )}
          </div>

          {settingsQuery.data && settingsQuery.data.preferred_time_slots.length > 0 && (
            <div className="field">
              <label>Preferred slots</label>
              <div className="slots">
                {settingsQuery.data.preferred_time_slots.map((slot) => (
                  <button
                    key={slot}
                    className="slot-btn"
                    type="button"
                    onClick={() => setScheduleLocal(toLocalInput(nextSlotISO(slot)))}
                  >
                    {slot}
                  </button>
                ))}
              </div>
            </div>
          )}

          {error && <p className="error-text">{error}</p>}
          {notice && <p className="hint">{notice}</p>}

          <button
            className="primary"
            disabled={
              saveMutation.isPending || overLimit || commentOverLimit || tooManyImages || markdown.trim() === ''
            }
            onClick={() => saveMutation.mutate()}
          >
            {saveMutation.isPending ? 'Saving…' : editing ? 'Update post' : 'Schedule post'}
          </button>
          {overLimit && (
            <p className="error-text" style={{ marginTop: 8 }}>
              Post is over the {LINKEDIN_MAX_CHARS}-character limit (a safety margin under
              LinkedIn's 3,000).
            </p>
          )}
          {commentOverLimit && (
            <p className="error-text" style={{ marginTop: 8 }}>
              First comment is over the LinkedIn {LINKEDIN_MAX_COMMENT_CHARS}-character limit.
            </p>
          )}
          {tooManyImages && (
            <p className="error-text" style={{ marginTop: 8 }}>
              {rendered.images.length} image references found — LinkedIn takes one image per post.
              Remove all but one.
            </p>
          )}
        </div>

        <div className="card">
          <h2>LinkedIn preview</h2>
          <Preview
            markdown={markdown}
            imageUrl={editing ? postQuery.data?.image_url : undefined}
            authorName={authQuery.data?.name ?? null}
            scheduledAt={fromLocalInput(scheduleLocal) || null}
            firstComment={renderedComment.text || null}
          />
        </div>
      </div>

      <AiPanel markdown={markdown} onResult={setMarkdown} />

      <div className="card">
        <h2>Upload a Markdown file</h2>
        <p className="hint">
          One file can hold multiple posts separated by <code>---</code>. Each post may have its
          own <code>scheduled_at</code> in YAML frontmatter.
        </p>
        <input
          ref={fileInputRef}
          type="file"
          accept=".md,.markdown,.txt,text/markdown,text/plain"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) handleFile(f);
          }}
        />
        {uploadWarnings.length > 0 && (
          <p className="hint" style={{ marginTop: 8 }}>
            {uploadWarnings.join(' ')}
          </p>
        )}
        {drafts.length > 0 && (
          <div style={{ marginTop: 16 }}>
            {drafts.map((d, i) => (
              <div className="draft-item" key={i}>
                <div className="preview" style={{ minHeight: 0, maxHeight: 200 }}>
                  {d.draft.rendered_text || '(empty)'}
                </div>
                <div className="char-count">
                  {d.draft.char_count} / {LINKEDIN_MAX_CHARS}{' '}
                  {d.draft.too_long ? '— over limit' : ''}
                </div>
                {d.draft.first_comment_text && (
                  <div className="preview comment-preview">{d.draft.first_comment_text}</div>
                )}
                {d.draft.first_comment_too_long && (
                  <div className="error-text">
                    First comment is over the {LINKEDIN_MAX_COMMENT_CHARS}-character limit.
                  </div>
                )}
                {d.draft.image_url && (
                  <div className="draft-attachment">
                    Image: <code>{d.draft.image_url}</code>
                  </div>
                )}
                {d.draft.dropped_link_url && (
                  <div className="draft-attachment">
                    Link card dropped (image wins): <code>{d.draft.dropped_link_url}</code>
                  </div>
                )}
                {d.draft.image_error && <div className="error-text">{d.draft.image_error}</div>}
                <div className="field" style={{ marginTop: 8 }}>
                  <label>Schedule post #{i + 1}</label>
                  <input
                    type="datetime-local"
                    value={d.scheduleLocal}
                    onChange={(e) =>
                      setDrafts((prev) =>
                        prev.map((x, xi) =>
                          xi === i ? { ...x, scheduleLocal: e.target.value } : x,
                        ),
                      )
                    }
                  />
                </div>
              </div>
            ))}
            <button
              className="primary"
              disabled={createDraftsMutation.isPending}
              onClick={() => createDraftsMutation.mutate()}
            >
              {createDraftsMutation.isPending ? 'Scheduling…' : 'Schedule all drafts'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
