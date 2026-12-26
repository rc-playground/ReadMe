import { auth, signInWithGoogle } from './firebase';
import {
  clearAccessToken,
  getAccessToken,
  getCachedAccessToken,
  isGsiClientConfigured,
} from './services/googleAuth';
import type {
  Book,
  ContentType,
  DriveSyncResult,
  ReadingStatus,
  SearchMatch,
  UploadPreview,
} from './types';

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
  const res = await signInWithGoogle();
  if (res.error) throw new Error(res.error);
  return Boolean(res.driveConnected);
}

async function authHeaders(includeDrive = false): Promise<Record<string, string>> {
  const user = auth.currentUser;
  if (!user) throw new Error('You must be signed in.');
  const token = await user.getIdToken();
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
  };

  if (includeDrive) {
    const driveToken = getCachedAccessToken();
    if (!driveToken) {
      throw new DriveAuthNeededError();
    }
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

export async function previewUpload(files: File[]): Promise<UploadPreview> {
  const form = new FormData();
  files.forEach((f) => form.append('files', f));

  const res = await fetch('/api/books/preview', {
    method: 'POST',
    headers: await authHeaders(false),
    body: form,
  });

  return parseResponse<UploadPreview>(res, 'Failed to parse files.');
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
  }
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

  const res = await fetch('/api/books/import', {
    method: 'POST',
    headers: await authHeaders(true),
    body: form,
  });

  return parseResponse<Book>(res, 'Failed to import book.');
}

export async function appendChapters(
  bookId: string,
  files: File[]
): Promise<{ addedCount: number; skippedCount: number; totalChapters: number }> {
  const form = new FormData();
  files.forEach((f) => form.append('files', f));

  const res = await fetch(`/api/books/${encodeURIComponent(bookId)}/append`, {
    method: 'POST',
    headers: await authHeaders(true),
    body: form,
  });

  return parseResponse(res, 'Failed to append chapters.');
}

// Lightweight in-memory chapter content cache for instant prev/next navigation
const chapterContentCache = new Map<string, { content: string; pages: string[] }>();

export async function fetchChapterContent(
  chapterId: string,
  hasDriveFile: boolean
): Promise<{ content: string; pages: string[] }> {
  const cached = chapterContentCache.get(chapterId);
  if (cached) return cached;

  const res = await fetch(`/api/chapters/${encodeURIComponent(chapterId)}/content`, {
    headers: await authHeaders(hasDriveFile),
  });

  const data = await parseResponse<{ content: string; pages: string[] }>(
    res,
    'Failed to load chapter content.'
  );
  chapterContentCache.set(chapterId, data);
  return data;
}

export async function searchBookChapters(
  bookId: string,
  q: string,
  hasDriveSearchIndex: boolean
): Promise<SearchMatch[]> {
  const res = await fetch(
    `/api/books/${encodeURIComponent(bookId)}/search?q=${encodeURIComponent(q)}`,
    {
      headers: await authHeaders(hasDriveSearchIndex),
    }
  );
  const data = await parseResponse<{ matches: SearchMatch[] }>(res, 'Search failed.');
  return data.matches || [];
}

export async function syncFromDrive(): Promise<DriveSyncResult> {
  const res = await fetch('/api/drive/sync', {
    method: 'POST',
    headers: await authHeaders(true),
  });
  return parseResponse<DriveSyncResult>(res, 'Failed to sync from Google Drive.');
}

export async function deleteBookById(bookId: string): Promise<void> {
  const res = await fetch(`/api/books/${encodeURIComponent(bookId)}`, {
    method: 'DELETE',
    headers: await authHeaders(false),
  });
  await parseResponse(res, 'Failed to delete book.');
}
