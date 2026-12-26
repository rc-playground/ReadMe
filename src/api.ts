import { auth } from './firebase';
import type { Book, ContentType, ReadingStatus, SearchMatch, UploadPreview } from './types';

export interface UploadProgressState {
  phase: 'uploading' | 'updating';
  percent: number;
  loadedBytes: number;
  totalBytes: number;
}

interface UploadOptions {
  onProgress?: (progress: UploadProgressState) => void;
  signal?: AbortSignal;
}

async function getAuthToken(): Promise<string> {
  const user = auth.currentUser;
  if (!user) throw new Error('You must be signed in.');
  return user.getIdToken();
}

async function authHeaders(): Promise<HeadersInit> {
  const token = await getAuthToken();
  return {
    Authorization: `Bearer ${token}`,
  };
}

async function postFormWithProgress<T>(
  url: string,
  form: FormData,
  totalBytesEstimate: number,
  options?: UploadOptions
): Promise<T> {
  const token = await getAuthToken();

  return new Promise<T>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    xhr.setRequestHeader('Authorization', `Bearer ${token}`);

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
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(data as T);
      } else {
        const msg =
          typeof data.error === 'string' && data.error
            ? data.error
            : `Request failed (${xhr.status}).`;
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

  return postFormWithProgress<Book>(
    '/api/books/import',
    form,
    sumFileBytes(files),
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

  return postFormWithProgress<{ addedCount: number; skippedCount: number; totalChapters: number }>(
    `/api/books/${encodeURIComponent(bookId)}/append`,
    form,
    sumFileBytes(files),
    options
  );
}

export async function searchBookChapters(bookId: string, q: string): Promise<SearchMatch[]> {
  const res = await fetch(
    `/api/books/${encodeURIComponent(bookId)}/search?q=${encodeURIComponent(q)}`,
    {
      headers: await authHeaders(),
    }
  );
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Search failed.');
  return data.matches || [];
}

export async function deleteBookById(bookId: string): Promise<void> {
  const res = await fetch(`/api/books/${encodeURIComponent(bookId)}`, {
    method: 'DELETE',
    headers: await authHeaders(),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Failed to delete book.');
}
