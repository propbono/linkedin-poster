import { renderMarkdown, LINKEDIN_MAX_CHARS } from '@linkedin-poster/render';

export function Preview({ markdown }: { markdown: string }) {
  const rendered = renderMarkdown(markdown);
  const over = rendered.char_count > LINKEDIN_MAX_CHARS;

  return (
    <div>
      <div className={`preview ${rendered.text ? '' : 'empty'}`}>
        {rendered.text || 'Nothing to preview yet — the exact plain text LinkedIn will receive appears here.'}
      </div>
      <div className={`char-count ${over ? 'over' : ''}`}>
        {rendered.char_count} / {LINKEDIN_MAX_CHARS} characters
        {over ? ' — over the LinkedIn limit' : ''}
        {rendered.has_link_card ? ' · link card: ' + rendered.link_url : ''}
      </div>
    </div>
  );
}
