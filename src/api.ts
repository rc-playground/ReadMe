import { auth, signInWithGoogle } from './firebase';
import {
  clearAccessToken,
  getAccessToken,
  getCachedAccessToken,
  isGsiClientConfigured,
} from './services/googleAuth';
import type {
  Book,
  Bookmark,
  Chapter,
  ContentType,
  DriveSyncResult,
  ReaderPreferences,
  ReadingStatus,
  SearchMatch,
  UploadPreview,
} from './types';

export interface UploadProgressState {
  phase: 'uploading' | 'updating';
  percent: number;
  loadedBytes: number;
  totalBytes: number;
}

interface UploadOptions {
  onProgress?: (progress: UploadProgressState) => void;
  signal?: AbortSignal;
  skipSourceBackup?: boolean;
}

export class DriveAuthNeededError extends Error {
  constructor(message = 'Please connect Google Drive to continue.') {
    super(message);
    this.name = 'DriveAuthNeededError';
  }
}

export async function connectGoogleDriveInteractive(): Promise<boolean> {
  if (isGsiClientConfigured()) {
    await getAccessToken({ interactive: true });
    return true;
  }
  const res = await signInWithGoogle(true);
  if (res.error) throw new Error(res.error);
  return Boolean(res.driveConnected);
}

async function authHeaders(
  includeDrive = false,
  json = false
): Promise<Record<string, string>> {
  const user = auth.currentUser;
  if (!user) throw new Error('You must be signed in.');
  const token = await user.getIdToken();
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
  };
  if (json) headers['Content-Type'] = 'application/json';

  const driveToken = getCachedAccessToken();
  if (includeDrive) {
    if (!driveToken) {
      throw new DriveAuthNeededError();
    }
    headers['X-Drive-Token'] = driveToken;
  } else if (driveToken) {
    headers['X-Drive-Token'] = driveToken;
  }

  return headers;
}

async function parseResponse<T>(res: Response, fallbackError: string): Promise<T> {
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && data?.code === 'DRIVE_AUTH_REQUIRED') {
    clearAccessToken();
    throw new DriveAuthNeededError(data.error || 'Google Drive session expired. Please reconnect.');
  }
  if (!res.ok) {
    throw new Error(data.error || fallbackError);
  }
  return data as T;
}

export async function fetchLibrary(): Promise<{
  books: Book[];
  bookmarks: Bookmark[];
  preferences: ReaderPreferences;
  isOwner: boolean;
}> {
  const res = await fetch('/api/library', {
    headers: await authHeaders(false),
  });
  return parseResponse(res, 'Failed to load library.');
}

export async function fetchBookChapters(bookId: string): Promise<Chapter[]> {
  const res = await fetch(`/api/books/${encodeURIComponent(bookId)}/chapters`, {
    headers: await authHeaders(false),
  });
  const data = await parseResponse<{ chapters: Chapter[] }>(res, 'Failed to load chapters.');
  return data.chapters || [];
}

export async function updateBookMeta(
  bookId: string,
  updates: Partial<Book>
): Promise<Book> {
  const res = await fetch(`/api/books/${encodeURIComponent(bookId)}`, {
    method: 'PATCH',
    headers: await authHeaders(true, true),
    body: JSON.stringify(updates),
  });
  return parseResponse<Book>(res, 'Failed to update book.');
}

export async function savePreferencesApi(
  updates: Partial<ReaderPreferences>
): Promise<ReaderPreferences> {
  const res = await fetch('/api/preferences', {
    method: 'PUT',
    headers: await authHeaders(true, true),
    body: JSON.stringify(updates),
  });
  return parseResponse<ReaderPreferences>(res, 'Failed to save preferences.');
}

export async function saveBookmarkApi(
  bookmarkId: string,
  payload: Omit<Bookmark, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'>
): Promise<Bookmark> {
  const res = await fetch(`/api/bookmarks/${encodeURIComponent(bookmarkId)}`, {
    method: 'PUT',
    headers: await authHeaders(true, true),
    body: JSON.stringify(payload),
  });
  return parseResponse<Bookmark>(res, 'Failed to save bookmark.');
}

export async function deleteBookmarkApi(bookmarkId: string): Promise<void> {
  const res = await fetch(`/api/bookmarks/${encodeURIComponent(bookmarkId)}`, {
    method: 'DELETE',
    headers: await authHeaders(true),
  });
  await parseResponse(res, 'Failed to delete bookmark.');
}

async function postFormWithProgress<T>(
  url: string,
  form: FormData,
  totalBytesEstimate: number,
  includeDrive: boolean,
  fallbackError: string,
  options?: UploadOptions
): Promise<T> {
  const headers = await authHeaders(includeDrive);

  return new Promise<T>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    Object.entries(headers).forEach(([k, v]) => xhr.setRequestHeader(k, v));

    const emit = (state: UploadProgressState) => {
      options?.onProgress?.(state);
    };

    emit({
      phase: 'uploading',
      percent: 0,
      loadedBytes: 0,
      totalBytes: totalBytesEstimate,
    });

    xhr.upload.addEventListener('progress', (event) => {
      const total = event.lengthComputable && event.total > 0 ? event.total : totalBytesEstimate;
      const loaded = event.loaded;
      const pct = total > 0 ? Math.min(100, Math.round((loaded / total) * 100)) : 0;
      emit({
        phase: pct >= 100 ? 'updating' : 'uploading',
        percent: pct,
        loadedBytes: loaded,
        totalBytes: total,
      });
    });

    xhr.upload.addEventListener('load', () => {
      emit({
        phase: 'updating',
        percent: 100,
        loadedBytes: totalBytesEstimate,
        totalBytes: totalBytesEstimate,
      });
    });

    xhr.addEventListener('load', () => {
      let data: Record<string, unknown> = {};
      try {
        data = xhr.responseText ? JSON.parse(xhr.responseText) : {};
      } catch {
        data = {};
      }
      if (xhr.status === 401 && data?.code === 'DRIVE_AUTH_REQUIRED') {
        clearAccessToken();
        reject(
          new DriveAuthNeededError(
            typeof data.error === 'string' && data.error
              ? data.error
              : 'Google Drive session expired. Please reconnect.'
          )
        );
        return;
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(data as T);
      } else {
        const msg =
          typeof data.error === 'string' && data.error ? data.error : fallbackError;
        reject(new Error(msg));
      }
    });

    xhr.addEventListener('error', () => {
      reject(new Error('Network error while uploading.'));
    });

    xhr.addEventListener('abort', () => {
      reject(new DOMException('Upload canceled.', 'AbortError'));
    });

    if (options?.signal) {
      if (options.signal.aborted) {
        xhr.abort();
        return;
      }
      options.signal.addEventListener('abort', () => xhr.abort(), { once: true });
    }

    xhr.send(form);
  });
}

function sumFileBytes(files: File[]): number {
  return files.reduce((acc, f) => acc + (f.size || 0), 0);
}

export async function previewUpload(
  files: File[],
  options?: UploadOptions
): Promise<UploadPreview> {
  const form = new FormData();
  files.forEach((f) => form.append('files', f));
  return postFormWithProgress<UploadPreview>(
    '/api/books/preview',
    form,
    sumFileBytes(files),
    false,
    'Failed to parse files.',
    options
  );
}

export async function importBook(
  files: File[],
  meta: {
    title: string;
    author: string;
    synopsis: string;
    contentType: ContentType;
    status: ReadingStatus;
    tags: string[];
    coverDataUrl?: string;
  },
  options?: UploadOptions
): Promise<Book> {
  const form = new FormData();
  files.forEach((f) => form.append('files', f));
  form.append('title', meta.title);
  form.append('author', meta.author);
  form.append('synopsis', meta.synopsis);
  form.append('contentType', meta.contentType);
  form.append('status', meta.status);
  form.append('tags', meta.tags.join(', '));
  if (meta.coverDataUrl !== undefined) {
    form.append('coverDataUrl', meta.coverDataUrl);
  }
  if (options?.skipSourceBackup) {
    form.append('skipSourceBackup', 'true');
  }

  return postFormWithProgress<Book>(
    '/api/books/import',
    form,
    sumFileBytes(files),
    true,
    'Failed to import book.',
    options
  );
}

export async function appendChapters(
  bookId: string,
  files: File[],
  options?: UploadOptions
): Promise<{ addedCount: number; skippedCount: number; totalChapters: number }> {
  const form = new FormData();
  files.forEach((f) => form.append('files', f));
  if (options?.skipSourceBackup) {
    form.append('skipSourceBackup', 'true');
  }

  return postFormWithProgress<{ addedCount: number; skippedCount: number; totalChapters: number }>(
    `/api/books/${encodeURIComponent(bookId)}/append`,
    form,
    sumFileBytes(files),
    true,
    'Failed to append chapters.',
    options
  );
}

// Client-side chapter content cache for instant prev/next navigation
const chapterContentCache = new Map<string, { content: string; pages: string[] }>();

export async function fetchChapterContent(
  chapter: Pick<Chapter, 'id' | 'driveFileId' | 'chapterNumber'>
): Promise<{ content: string; pages: string[] }> {
  const cached = chapterContentCache.get(chapter.id);
  if (cached) return cached;

  const params = new URLSearchParams({
    driveFileId: chapter.driveFileId || '',
    chapterNumber: String(chapter.chapterNumber),
  });
  const res = await fetch(
    `/api/chapters/${encodeURIComponent(chapter.id)}/content?${params.toString()}`,
    {
      headers: await authHeaders(false),
    }
  );

  const data = await parseResponse<{ content: string; pages: string[] }>(
    res,
    'Failed to load chapter content.'
  );
  chapterContentCache.set(chapter.id, data);
  return data;
}

export async function searchBookChapters(
  bookId: string,
  q: string,
  _hasDriveSearchIndex?: boolean
): Promise<SearchMatch[]> {
  const res = await fetch(
    `/api/books/${encodeURIComponent(bookId)}/search?q=${encodeURIComponent(q)}`,
    {
      headers: await authHeaders(false),
    }
  );
  const data = await parseResponse<{ matches: SearchMatch[] }>(res, 'Search failed.');
  return data.matches || [];
}

export async function syncFromDrive(): Promise<DriveSyncResult & { books?: Book[] }> {
  const res = await fetch('/api/drive/sync', {
    method: 'POST',
    headers: await authHeaders(true),
  });
  return parseResponse(res, 'Failed to sync from Google Drive.');
}

export async function deleteBookById(bookId: string): Promise<void> {
  const res = await fetch(`/api/books/${encodeURIComponent(bookId)}`, {
    method: 'DELETE',
    headers: await authHeaders(true),
  });
  await parseResponse(res, 'Failed to delete book.');
}
