import { appendChapters, connectGoogleDriveInteractive, importBook } from '../api';
import { auth, isAuthorizedEmail } from '../firebase';
import { hasValidAccessToken } from './googleAuth';
import type { Book, ContentType, ReadingStatus } from '../types';

const BRIDGE_CHANNEL = 'readme-extension-bridge';

interface BridgeRequestMessage {
  channel: typeof BRIDGE_CHANNEL;
  direction: 'to-app';
  requestId: string;
  action: 'PING' | 'CONNECT_DRIVE' | 'LIST_BOOKS' | 'UPLOAD_BATCH';
  payload?: Record<string, unknown>;
}

interface ExtensionBridgeOptions {
  getBooks: () => Book[];
  onLibraryChanged: () => void | Promise<void>;
}

function base64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const binary = window.atob(base64);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function postBridgeResponse(
  requestId: string,
  ok: boolean,
  data?: Record<string, unknown>,
  error?: string
): void {
  window.postMessage(
    {
      channel: BRIDGE_CHANNEL,
      direction: 'to-extension',
      requestId,
      ok,
      data,
      error,
    },
    window.location.origin
  );
}

/**
 * Listens for same-origin postMessage requests from the ReadMe Scraper Chrome extension's
 * content script so the extension can upload chapter batches using the tab's live
 * Firebase Auth + Google Drive session without separate OAuth setup.
 */
export function registerExtensionBridge(options: ExtensionBridgeOptions): () => void {
  const handleMessage = (event: MessageEvent) => {
    if (event.source !== window) return;
    if (event.origin !== window.location.origin) return;

    const msg = event.data as BridgeRequestMessage | undefined;
    if (!msg || msg.channel !== BRIDGE_CHANNEL || msg.direction !== 'to-app') return;
    if (!msg.requestId || !msg.action) return;

    void (async () => {
      try {
        const currentUser = auth.currentUser;
        const signedIn = Boolean(currentUser);
        const isOwner = Boolean(
          currentUser && isAuthorizedEmail(currentUser.email, currentUser.emailVerified)
        );
        const driveConnected = hasValidAccessToken();

        if (msg.action === 'PING') {
          postBridgeResponse(msg.requestId, true, {
            signedIn,
            isOwner,
            driveConnected,
            email: currentUser?.email || '',
            bookCount: options.getBooks().length,
          });
          return;
        }

        if (!signedIn || !isOwner) {
          postBridgeResponse(
            msg.requestId,
            false,
            { signedIn, isOwner, driveConnected },
            'Please sign in to ReadMe with the owner account first.'
          );
          return;
        }

        if (msg.action === 'CONNECT_DRIVE') {
          const connected = await connectGoogleDriveInteractive();
          postBridgeResponse(msg.requestId, true, { driveConnected: connected });
          return;
        }

        if (msg.action === 'LIST_BOOKS') {
          const books = options.getBooks().map((b) => ({
            id: b.id,
            title: b.title,
            contentType: b.contentType,
            chapterCount: b.chapterCount,
          }));
          postBridgeResponse(msg.requestId, true, { books });
          return;
        }

        if (msg.action === 'UPLOAD_BATCH') {
          if (!driveConnected) {
            postBridgeResponse(
              msg.requestId,
              false,
              { code: 'DRIVE_AUTH_REQUIRED' },
              'Google Drive is not connected in your ReadMe tab. Click "Connect Drive" in ReadMe first.'
            );
            return;
          }

          const payload = msg.payload || {};
          const fileName = String(payload.fileName || 'chapters.cbz');
          const mimeType = String(payload.mimeType || 'application/zip');
          const fileBase64 = typeof payload.fileBase64 === 'string' ? payload.fileBase64 : '';
          if (!fileBase64) {
            postBridgeResponse(msg.requestId, false, undefined, 'Missing archive payload.');
            return;
          }

          const bytes = base64ToUint8Array(fileBase64);
          const file = new File([bytes], fileName, { type: mimeType });
          const targetBookId = typeof payload.bookId === 'string' ? payload.bookId.trim() : '';

          if (targetBookId) {
            const res = await appendChapters(targetBookId, [file]);
            await options.onLibraryChanged();
            postBridgeResponse(msg.requestId, true, {
              bookId: targetBookId,
              addedCount: res.addedCount,
              skippedCount: res.skippedCount,
              totalChapters: res.totalChapters,
            });
            return;
          }

          const metaObj = (payload.meta as Record<string, unknown>) || {};
          const rawType = String(metaObj.contentType || 'manga');
          const contentType: ContentType =
            rawType === 'webnovel' || rawType === 'ebook' || rawType === 'webtoon'
              ? rawType
              : 'manga';
          const rawStatus = String(metaObj.status || 'plan_to_read');
          const status: ReadingStatus =
            rawStatus === 'reading' ||
            rawStatus === 'completed' ||
            rawStatus === 'on_hold' ||
            rawStatus === 'dropped'
              ? rawStatus
              : 'plan_to_read';
          const tags = Array.isArray(metaObj.tags)
            ? metaObj.tags.map((t) => String(t).trim()).filter(Boolean)
            : [];

          const created = (await importBook([file], {
            title: String(metaObj.title || 'Untitled Manga').trim(),
            author: String(metaObj.author || 'Unknown Author').trim(),
            synopsis: String(metaObj.synopsis || '').trim(),
            contentType,
            status,
            tags,
            coverDataUrl:
              typeof metaObj.coverDataUrl === 'string' && metaObj.coverDataUrl
                ? metaObj.coverDataUrl
                : undefined,
          })) as Book & {
            alreadyExisted?: boolean;
            addedCount?: number;
            skippedCount?: number;
            totalChapters?: number;
          };

          await options.onLibraryChanged();
          postBridgeResponse(msg.requestId, true, {
            bookId: created.id,
            title: created.title,
            alreadyExisted: Boolean(created.alreadyExisted),
            addedCount: created.addedCount ?? created.chapterCount ?? 0,
            skippedCount: created.skippedCount ?? 0,
            totalChapters: created.totalChapters ?? created.chapterCount ?? 0,
          });
          return;
        }

        postBridgeResponse(msg.requestId, false, undefined, `Unknown bridge action: ${msg.action}`);
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Extension bridge error.';
        const code =
          err instanceof Error && err.name === 'DriveAuthNeededError'
            ? 'DRIVE_AUTH_REQUIRED'
            : undefined;
        postBridgeResponse(msg.requestId, false, code ? { code } : undefined, message);
      }
    })();
  };

  window.addEventListener('message', handleMessage);
  return () => window.removeEventListener('message', handleMessage);
}
