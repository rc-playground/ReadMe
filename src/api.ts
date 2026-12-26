import { auth } from './firebase';
import type { Book, ContentType, ReadingStatus, SearchMatch, UploadPreview } from './types';

async function authHeaders(): Promise<HeadersInit> {
  const user = auth.currentUser;
  if (!user) throw new Error('You must be signed in.');
  const token = await user.getIdToken();
  return {
    Authorization: `Bearer ${token}`,
  };
}

export async function previewUpload(files: File[]): Promise<UploadPreview> {
  const form = new FormData();
  files.forEach((f) => form.append('files', f));

  const res = await fetch('/api/books/preview', {
    method: 'POST',
    headers: await authHeaders(),
    body: form,
  });

  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Failed to parse files.');
  return data as UploadPreview;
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
    headers: await authHeaders(),
    body: form,
  });

  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Failed to import book.');
  return data as Book;
}

export async function appendChapters(
  bookId: string,
  files: File[]
): Promise<{ addedCount: number; skippedCount: number; totalChapters: number }> {
  const form = new FormData();
  files.forEach((f) => form.append('files', f));

  const res = await fetch(`/api/books/${encodeURIComponent(bookId)}/append`, {
    method: 'POST',
    headers: await authHeaders(),
    body: form,
  });

  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Failed to append chapters.');
  return data;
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
