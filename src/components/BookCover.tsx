import type { ContentType } from '../types';
import { CONTENT_TYPE_LABELS } from '../types';

interface BookCoverProps {
  title: string;
  author?: string;
  coverDataUrl?: string;
  contentType?: ContentType;
  className?: string;
}

const FALLBACK_ART: Record<ContentType, string> = {
  webnovel: '/art/cover-novel.jpg',
  ebook: '/art/cover-ebook.jpg',
  manga: '/art/cover-manga.jpg',
  webtoon: '/art/cover-manga.jpg',
};

export function BookCover({
  title,
  author,
  coverDataUrl,
  contentType = 'webnovel',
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

  const artSrc = FALLBACK_ART[contentType] || FALLBACK_ART.webnovel;

  return (
    <div className={`relative w-full h-full bg-zinc-900 select-none overflow-hidden ${className}`}>
      <img
        src={artSrc}
        alt=""
        aria-hidden="true"
        className="w-full h-full object-cover opacity-85"
        loading="lazy"
      />
      <div className="absolute inset-0 flex flex-col justify-between p-3 text-zinc-100">
        <span className="self-start rounded bg-zinc-950/75 px-1.5 py-0.5 text-[10px] font-medium text-zinc-200">
          {CONTENT_TYPE_LABELS[contentType]}
        </span>
        <div className="rounded-md bg-zinc-950/85 px-2.5 py-2">
          <p className="text-xs font-semibold text-zinc-50 leading-snug line-clamp-3">{title}</p>
          {author && <p className="mt-0.5 text-[11px] text-zinc-400 truncate">{author}</p>}
        </div>
      </div>
    </div>
  );
}
