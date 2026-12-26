import type { ContentType } from '../types';

interface BookCoverProps {
  title: string;
  author?: string;
  coverDataUrl?: string;
  contentType?: ContentType;
  className?: string;
}

const GRADIENTS = [
  'from-[#2a1f4d] via-[#1b1630] to-[#111118]',
  'from-[#1e2f4d] via-[#152035] to-[#0f131c]',
  'from-[#3d1e32] via-[#261522] to-[#130f14]',
  'from-[#1c3833] via-[#132421] to-[#0e1414]',
  'from-[#3c2d1c] via-[#241c14] to-[#13110e]',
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

  const grad = GRADIENTS[hashTitle(title || 'Book') % GRADIENTS.length];

  return (
    <div
      className={`w-full h-full bg-gradient-to-br ${grad} p-4 flex flex-col justify-between select-none ${className}`}
    >
      <div className="flex items-center justify-between">
        <span className="text-[10px] uppercase tracking-widest font-semibold text-white/50">
          {contentType === 'manga'
            ? 'Manga'
            : contentType === 'webtoon'
              ? 'Webtoon'
              : contentType === 'ebook'
                ? 'Ebook'
                : 'Novel'}
        </span>
        <span className="w-5 h-0.5 rounded-full bg-[#8b6cff]/60" />
      </div>
      <div>
        <p className="text-sm font-bold text-white/95 leading-snug line-clamp-4">{title}</p>
        {author && (
          <p className="mt-1.5 text-[11px] text-white/55 truncate">{author}</p>
        )}
      </div>
    </div>
  );
}
