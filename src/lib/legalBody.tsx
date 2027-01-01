import type { ReactNode } from 'react';

const MARKDOWN_LINK = /\[([^\]]+)\]\((https:\/\/[^)\s]+)\)/g;

/** Render legal copy, turning `[label](https://…)` into real anchors. */
export function renderLegalBody(text: string): ReactNode[] {
  const paragraphs = text.split(/\n{2,}/);
  return paragraphs.map((paragraph, index) => (
    <p key={index} className={index === 0 ? 'mt-2 whitespace-pre-wrap' : 'mt-3 whitespace-pre-wrap'}>
      {renderLegalInline(paragraph)}
    </p>
  ));
}

function renderLegalInline(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let last = 0;
  let key = 0;
  MARKDOWN_LINK.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = MARKDOWN_LINK.exec(text))) {
    if (match.index > last) nodes.push(text.slice(last, match.index));
    nodes.push(
      <a
        key={`link-${key++}`}
        className="text-wire-blue hover:underline"
        href={match[2]}
        target="_blank"
        rel="noopener noreferrer"
      >
        {match[1]}
      </a>
    );
    last = match.index + match[0].length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}
