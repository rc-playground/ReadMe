import type { ContentType } from '../types';
import { CONTENT_TYPE_LABELS } from '../types';

interface BookCoverProps {
  title: string;
  author?: string;
  coverDataUrl?: string;
  contentType?: ContentType;
  className?: string;
}

const SURFACE_TONES = [
  'bg-zinc-900',
  'bg-stone-900',
  'bg-neutral-900',
  'bg-slate-900',
];

function hashTitle(str: string): number {
  let h = 0;
  for (let i = 0; i < str.length; i++) {
    h = (h * 31 + str.charCodeAt(i)) | 0;
  }
  return Math.abs(h);
}

export function BookCover({
  title,
  author,
  coverDataUrl,
  contentType,
  className = '',
}: BookCoverProps) {
  if (coverDataUrl) {
    return (
      <img
        src={coverDataUrl}
        alt={title}
        className={`object-cover w-full h-full ${className}`}
        loading="lazy"
      />
    );
  }

  const tone = SURFACE_TONES[hashTitle(title || 'Book') % SURFACE_TONES.length];

  return (
    <div
      className={`w-full h-full ${tone} p-3.5 flex flex-col justify-between select-none text-zinc-100 ${className}`}
    >
      <span className="text-[11px] font-medium text-zinc-400">
        {contentType ? CONTENT_TYPE_LABELS[contentType] : 'Book'}
      </span>
      <div>
        <p className="text-sm font-semibold text-zinc-50 leading-snug line-clamp-4">{title}</p>
        {author && <p className="mt-1.5 text-xs text-zinc-400 truncate">{author}</p>}
      </div>
    </div>
  );
}
