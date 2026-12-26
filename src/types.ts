export type ContentType = 'webnovel' | 'ebook' | 'manga' | 'webtoon';

export type ReadingStatus = 'reading' | 'plan_to_read' | 'completed' | 'on_hold' | 'dropped';

export type ReaderThemeId = 'fenrir' | 'oled' | 'slate' | 'sepia' | 'light';

export type ReaderFontFamily = 'sans' | 'serif' | 'literata' | 'mono';

export interface Book {
  id: string;
  ownerId: string;
  title: string;
  author: string;
  synopsis: string;
  contentType: ContentType;
  status: ReadingStatus;
  tags: string[];
  coverDataUrl: string;
  chapterCount: number;
  currentChapterNumber: number;
  currentChapterId: string;
  totalWords: number;
  driveFolderId?: string;
  driveCategory?: 'Novels' | 'Manga' | 'Webtoon' | '';
  driveSearchIndexFileId?: string;
  driveMetadataFileId?: string;
  processedSourceIds?: string[];
  createdAt: string;
  updatedAt: string;
  lastReadAt: string;
}

export interface Chapter {
  id: string;
  ownerId: string;
  bookId: string;
  chapterNumber: number;
  title: string;
  chapterType: 'text' | 'images';
  driveFileId?: string;
  content: string;
  pages: string[];
  pageCount?: number;
  wordCount: number;
  readTimeMinutes: number;
  contentHash: string;
  addedAt: string;
}

export interface Bookmark {
  id: string;
  ownerId: string;
  bookId: string;
  chapterId: string;
  chapterNumber: number;
  chapterTitle: string;
  excerpt: string;
  note: string;
  createdAt: string;
  updatedAt: string;
}

export interface ReaderPreferences {
  ownerId: string;
  theme: ReaderThemeId;
  fontFamily: ReaderFontFamily;
  fontSize: number;
  lineHeight: number;
  paragraphSpacing: number;
  maxWidth: number;
  textAlign: 'left' | 'justify';
  totalChaptersRead: number;
  totalWordsRead: number;
  readingStreakDays: number;
  lastReadDate: string;
  updatedAt: string;
}

export interface UploadPreview {
  title: string;
  author: string;
  synopsis: string;
  contentType: ContentType;
  tags: string[];
  coverDataUrl: string;
  chapterCount: number;
  totalWords: number;
  sampleChapters: {
    chapterNumber: number;
    title: string;
    wordCount: number;
    readTimeMinutes: number;
    chapterType: 'text' | 'images';
  }[];
}

export interface SearchMatch {
  chapterId: string;
  chapterNumber: number;
  title: string;
  snippet: string;
}

export interface DriveSyncResult {
  importedBooks: number;
  updatedBooks: number;
  newChapters: number;
  movedFiles: number;
}

export const DEFAULT_PREFERENCES: Omit<ReaderPreferences, 'ownerId' | 'updatedAt'> = {
  theme: 'fenrir',
  fontFamily: 'sans',
  fontSize: 17,
  lineHeight: 1.75,
  paragraphSpacing: 1.25,
  maxWidth: 780,
  textAlign: 'left',
  totalChaptersRead: 0,
  totalWordsRead: 0,
  readingStreakDays: 0,
  lastReadDate: '',
};

export const STATUS_LABELS: Record<ReadingStatus, string> = {
  reading: 'Reading',
  plan_to_read: 'Plan to Read',
  completed: 'Completed',
  on_hold: 'On Hold',
  dropped: 'Dropped',
};

export const CONTENT_TYPE_LABELS: Record<ContentType, string> = {
  webnovel: 'Web Novel',
  ebook: 'Ebook',
  manga: 'Manga',
  webtoon: 'Webtoon',
};

export function driveCategoryLabel(contentType: ContentType): 'Novels' | 'Manga' | 'Webtoon' {
  if (contentType === 'manga') return 'Manga';
  if (contentType === 'webtoon') return 'Webtoon';
  return 'Novels';
}

export const READER_THEMES: Record<
  ReaderThemeId,
  {
    name: string;
    bg: string;
    surface: string;
    text: string;
    muted: string;
    border: string;
    swatch: string;
  }
> = {
  fenrir: {
    name: 'Fenrir Dark',
    bg: '#121212',
    surface: '#19191d',
    text: '#e8e8ec',
    muted: '#8d8d99',
    border: '#26262e',
    swatch: '#121212',
  },
  oled: {
    name: 'OLED Black',
    bg: '#000000',
    surface: '#111114',
    text: '#e4e4e7',
    muted: '#7c7c88',
    border: '#202028',
    swatch: '#000000',
  },
  slate: {
    name: 'Slate Night',
    bg: '#141821',
    surface: '#1b2130',
    text: '#e2e8f0',
    muted: '#94a3b8',
    border: '#273145',
    swatch: '#141821',
  },
  sepia: {
    name: 'Warm Sepia',
    bg: '#f4ecd8',
    surface: '#ebe0c6',
    text: '#3b2f21',
    muted: '#7a6852',
    border: '#dcd0b3',
    swatch: '#f4ecd8',
  },
  light: {
    name: 'Clean Light',
    bg: '#fafafa',
    surface: '#ffffff',
    text: '#18181b',
    muted: '#71717a',
    border: '#e4e4e7',
    swatch: '#fafafa',
  },
};

export function formatShortDate(iso: string): string {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    return d.toLocaleDateString('en-GB', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  } catch {
    return '';
  }
}
