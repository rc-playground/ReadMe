import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import multer from 'multer';
import { initializeApp, getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import {
  parseUploadedFiles,
  normalizeChapterTitle,
  naturalSort,
  SUPPORTED_UPLOAD_EXTS,
} from './server/parsers.js';
import {
  DRIVE_ROOT_FOLDER_ID,
  DRIVE_LIBRARY_FILE_ID,
  DRIVE_CATEGORY_FOLDERS,
  FOLDER_MIME,
  DriveAuthError,
  categoryForContentType,
  listFolderChildren,
  findChildrenByName,
  ensureSubfolder,
  upsertFileByName,
  upsertJsonFile,
  dedupeFolderFiles,
  downloadFileBuffer,
  downloadFileJson,
  moveFileToFolder,
  mapWithConcurrency,
} from './server/drive.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ALLOWED_EMAIL = 'sharamsha2002@gmail.com';
const VALID_CONTENT_TYPES = ['webnovel', 'ebook', 'manga', 'webtoon'];
const VALID_STATUSES = ['reading', 'plan_to_read', 'completed', 'on_hold', 'dropped'];

// Bundle up to 100 text chapters per Drive chunk file (400 chapters = 4 files, ~4s total import)
const TEXT_CHAPTERS_PER_CHUNK = 100;
const LIBRARY_INDEX_FILENAME = 'library.json';

const firebaseConfigPath = path.join(__dirname, 'firebase-applet-config.json');
const firebaseConfig = JSON.parse(fs.readFileSync(firebaseConfigPath, 'utf8'));

const adminApp = getApps().length
  ? getApps()[0]
  : initializeApp({ projectId: firebaseConfig.projectId });

const adminAuth = getAuth(adminApp);

const app = express();
app.use(express.json({ limit: '5mb' }));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 80 * 1024 * 1024, // 80 MB per file
    files: 500,
  },
});

// In-memory LRU cache for Drive JSON files (library.json, toc.json, chunk-*.json, search-index.json)
const driveJsonCache = new Map();
const CACHE_TTL_MS = 5 * 60 * 1000;
const CACHE_MAX = 40;

function getCachedJson(key) {
  const entry = driveJsonCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    driveJsonCache.delete(key);
    return null;
  }
  return entry.data;
}

function setCachedJson(key, data) {
  // Never cache large image-chapter payloads in RAM (prevents Cloud Run OOM on multi-batch manga uploads)
  if (data && typeof data === 'object' && data.chapterType === 'images') {
    return;
  }
  if (driveJsonCache.size >= CACHE_MAX) {
    const oldestKey = driveJsonCache.keys().next().value;
    if (oldestKey) driveJsonCache.delete(oldestKey);
  }
  driveJsonCache.set(key, { data, expiresAt: Date.now() + CACHE_TTL_MS });
}

function invalidateCache(key) {
  if (key) driveJsonCache.delete(key);
}

// Track library.json file ID in memory (seeded with existing shared Drive library.json)
let cachedLibraryFileId = DRIVE_LIBRARY_FILE_ID;

function defaultPreferences(ownerId) {
  return {
    ownerId,
    theme: 'fenrir',
    fontFamily: 'sans',
    fontSize: 17,
    lineHeight: 1.75,
    paragraphSpacing: 1.25,
    maxWidth: 1040,
    textAlign: 'left',
    mangaWidth: 840,
    mangaContinuousScroll: true,
    mangaPageGap: 0,
    mangaBrightness: 100,
    totalChaptersRead: 0,
    totalWordsRead: 0,
    readingStreakDays: 0,
    lastReadDate: '',
    updatedAt: new Date().toISOString(),
  };
}

async function loadLibraryState(driveToken, ownerId, { bypassCache = false } = {}) {
  if (!bypassCache) {
    const cached = getCachedJson('__library__');
    if (cached) return cached;
  }

  let fileId = cachedLibraryFileId;
  if (!fileId && driveToken) {
    const matches = await findChildrenByName(driveToken, DRIVE_ROOT_FOLDER_ID, LIBRARY_INDEX_FILENAME);
    if (matches.length > 0) {
      fileId = matches[0].id;
      cachedLibraryFileId = fileId;
    }
  }

  if (fileId) {
    try {
      const data = await downloadFileJson(driveToken, fileId);
      const state = {
        version: 1,
        books: Array.isArray(data?.books) ? data.books : [],
        bookmarks: Array.isArray(data?.bookmarks) ? data.bookmarks : [],
        preferences: {
          ...defaultPreferences(ownerId),
          ...(data?.preferences || {}),
          ownerId,
        },
        updatedAt: data?.updatedAt || new Date().toISOString(),
      };
      setCachedJson('__library__', state);
      return state;
    } catch (err) {
      if (err instanceof DriveAuthError || err?.status === 401) throw err;
      console.warn('Could not load library.json from Drive:', err.message);
    }
  }

  const fresh = {
    version: 1,
    books: [],
    bookmarks: [],
    preferences: defaultPreferences(ownerId),
    updatedAt: new Date().toISOString(),
  };
  setCachedJson('__library__', fresh);
  return fresh;
}

async function saveLibraryState(driveToken, state) {
  const next = {
    ...state,
    version: 1,
    updatedAt: new Date().toISOString(),
  };
  const uploaded = await upsertJsonFile(
    driveToken,
    DRIVE_ROOT_FOLDER_ID,
    LIBRARY_INDEX_FILENAME,
    next,
    cachedLibraryFileId
  );
  if (uploaded?.id) {
    cachedLibraryFileId = uploaded.id;
  }
  setCachedJson('__library__', next);
  return next;
}

async function loadBookToc(driveToken, book) {
  if (!book?.driveTocFileId) return [];
  const cached = getCachedJson(`toc:${book.driveTocFileId}`);
  if (cached) return cached;

  const data = await downloadFileJson(driveToken, book.driveTocFileId);
  const chapters = Array.isArray(data) ? data : [];
  setCachedJson(`toc:${book.driveTocFileId}`, chapters);
  return chapters;
}

function makeId(prefix) {
  return `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
}

// Allows ANY signed-in Firebase user to read library & chapters
async function requireAuth(req, res, next) {
  try {
    const authHeader = req.headers.authorization || '';
    if (!authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    const idToken = authHeader.slice(7).trim();
    const decoded = await adminAuth.verifyIdToken(idToken);
    const email = (decoded.email || '').toLowerCase();
    const isOwner = email === ALLOWED_EMAIL && decoded.email_verified === true;

    req.user = {
      uid: decoded.uid,
      email: decoded.email || '',
      isOwner,
    };
    return next();
  } catch (err) {
    console.error('Auth verification error:', err);
    return res.status(401).json({ error: 'Invalid or expired authentication token.' });
  }
}

// Restricts uploads, sync, metadata edits, and deletes strictly to the owner
function requireOwner(req, res, next) {
  return requireAuth(req, res, () => {
    if (!req.user?.isOwner) {
      return res.status(403).json({
        error: 'Only the library owner can upload, edit, or manage books.',
      });
    }
    return next();
  });
}

function getOptionalDriveToken(req) {
  return String(req.headers['x-drive-token'] || '').trim() || null;
}

function getDriveToken(req) {
  const token = String(req.headers['x-drive-token'] || '').trim();
  if (!token) {
    throw new DriveAuthError('Google Drive authorization required. Please connect Google Drive.');
  }
  return token;
}

function handleApiError(res, err, fallbackMsg) {
  if (err instanceof DriveAuthError || err?.status === 401) {
    return res.status(401).json({ error: err.message, code: 'DRIVE_AUTH_REQUIRED' });
  }
  console.error(fallbackMsg, err);
  return res.status(400).json({ error: err?.message || fallbackMsg });
}

function padNum(n) {
  return String(n).padStart(4, '0');
}

function isSupportedDriveFile(file) {
  if (!file || file.mimeType === FOLDER_MIME) return false;
  const ext = path.extname(file.name || '').toLowerCase();
  return SUPPORTED_UPLOAD_EXTS.has(ext);
}

/**
 * Uploads prepared chapters to Drive efficiently:
 * - Text chapters: 100 per chunk-XXXX-YYYY.json file
 * - Image chapters: 1 per ch-XXXX.json file
 */
async function uploadChaptersToDrive(driveToken, chaptersFolderId, preparedChapters, now) {
  const textChapters = preparedChapters.filter((c) => c.chapterType !== 'images');
  const imageChapters = preparedChapters.filter((c) => c.chapterType === 'images');
  const driveFileByChapterNum = new Map();

  const textChunks = [];
  for (let i = 0; i < textChapters.length; i += TEXT_CHAPTERS_PER_CHUNK) {
    textChunks.push(textChapters.slice(i, i + TEXT_CHAPTERS_PER_CHUNK));
  }

  await mapWithConcurrency(textChunks, 4, async (slice) => {
    const firstNum = slice[0].chapterNumber;
    const lastNum = slice[slice.length - 1].chapterNumber;
    const filename = `chunk-${padNum(firstNum)}-${padNum(lastNum)}.json`;
    const chaptersMap = {};
    for (const ch of slice) {
      chaptersMap[String(ch.chapterNumber)] = {
        chapterNumber: ch.chapterNumber,
        title: ch.title,
        chapterType: ch.chapterType,
        content: ch.content || '',
        pages: [],
        wordCount: ch.wordCount || 0,
        readTimeMinutes: ch.readTimeMinutes || 1,
        contentHash: ch.contentHash,
        addedAt: now,
      };
    }
    const payload = {
      format: 'chunk-v1',
      firstChapter: firstNum,
      lastChapter: lastNum,
      chapters: chaptersMap,
    };
    const uploaded = await upsertJsonFile(driveToken, chaptersFolderId, filename, payload);
    setCachedJson(`file:${uploaded.id}`, payload);
    for (const ch of slice) {
      driveFileByChapterNum.set(ch.chapterNumber, uploaded.id);
    }
  });

  await mapWithConcurrency(imageChapters, 4, async (ch) => {
    const filename = `ch-${padNum(ch.chapterNumber)}.json`;
    const payload = {
      chapterNumber: ch.chapterNumber,
      title: ch.title,
      chapterType: 'images',
      content: '',
      pages: ch.pages || [],
      wordCount: 0,
      readTimeMinutes: ch.readTimeMinutes || 1,
      contentHash: ch.contentHash,
      addedAt: now,
    };
    const uploaded = await upsertJsonFile(driveToken, chaptersFolderId, filename, payload);
    driveFileByChapterNum.set(ch.chapterNumber, uploaded.id);
  });

  return driveFileByChapterNum;
}

/**
 * Stores a newly parsed book completely in Google Drive (source/, cover, chapters/, toc.json,
 * search-index.json, metadata.json) and registers it in ReadMe/library.json (0 Firestore calls!).
 */
async function persistNewBookToDrive({
  driveToken,
  ownerId,
  libraryState,
  parsed,
  sourceFiles,
  existingDriveSourceIds = [],
  existingSeriesFolderId = null,
  overrides = {},
}) {
  const now = new Date().toISOString();
  const title = String(overrides.title || parsed.title || 'Untitled Book').trim().slice(0, 280);
  const author = String(overrides.author || parsed.author || 'Unknown Author').trim().slice(0, 180);
  const synopsis = String(overrides.synopsis ?? parsed.synopsis ?? '').trim().slice(0, 4800);
  const contentType = VALID_CONTENT_TYPES.includes(overrides.contentType)
    ? overrides.contentType
    : parsed.contentType;
  const status = VALID_STATUSES.includes(overrides.status) ? overrides.status : 'plan_to_read';
  const tags = Array.isArray(overrides.tags) ? overrides.tags.slice(0, 20) : parsed.tags || [];
  const coverDataUrl =
    typeof overrides.coverDataUrl === 'string' && overrides.coverDataUrl.length <= 450000
      ? overrides.coverDataUrl
      : parsed.coverDataUrl || '';

  const driveCategory = categoryForContentType(contentType);
  const categoryFolderId = DRIVE_CATEGORY_FOLDERS[driveCategory];

  const seriesFolder = existingSeriesFolderId
    ? { id: existingSeriesFolderId }
    : await ensureSubfolder(driveToken, categoryFolderId, title);
  const sourceFolder = await ensureSubfolder(driveToken, seriesFolder.id, 'source');
  const chaptersFolder = await ensureSubfolder(driveToken, seriesFolder.id, 'chapters');

  const processedSourceIds = [...existingDriveSourceIds];
  for (const sf of sourceFiles || []) {
    const uploaded = await upsertFileByName(driveToken, {
      parentId: sourceFolder.id,
      name: sf.originalname,
      mimeType: sf.mimetype || 'application/octet-stream',
      body: sf.buffer,
    });
    if (uploaded?.id) processedSourceIds.push(uploaded.id);
  }

  if (parsed.coverBuffer && parsed.coverBuffer.length > 0) {
    const ext = parsed.coverMime?.includes('png')
      ? 'png'
      : parsed.coverMime?.includes('webp')
        ? 'webp'
        : 'jpg';
    await upsertFileByName(driveToken, {
      parentId: seriesFolder.id,
      name: `cover.${ext}`,
      mimeType: parsed.coverMime || 'image/jpeg',
      body: parsed.coverBuffer,
    });
  }

  const bookId = makeId('book');
  const seenTitles = new Set();
  const seenHashes = new Set();
  const uniqueParsedChapters = [];
  for (const ch of parsed.chapters) {
    const normTitle = normalizeChapterTitle(ch.title);
    if ((ch.contentHash && seenHashes.has(ch.contentHash)) || (normTitle && seenTitles.has(normTitle))) {
      continue;
    }
    if (ch.contentHash) seenHashes.add(ch.contentHash);
    if (normTitle) seenTitles.add(normTitle);
    uniqueParsedChapters.push(ch);
  }

  const preparedChapters = uniqueParsedChapters.map((ch, idx) => ({
    id: makeId('ch'),
    chapterNumber: idx + 1,
    ...ch,
  }));

  const driveFileByChapterNum = await uploadChaptersToDrive(
    driveToken,
    chaptersFolder.id,
    preparedChapters,
    now
  );

  // Write toc.json (single fast file for all chapter metadata)
  const tocEntries = preparedChapters.map((ch) => ({
    id: ch.id,
    ownerId,
    bookId,
    chapterNumber: ch.chapterNumber,
    title: ch.title,
    chapterType: ch.chapterType,
    driveFileId: driveFileByChapterNum.get(ch.chapterNumber) || '',
    content: '',
    pages: [],
    pageCount: ch.pages?.length || 0,
    wordCount: ch.wordCount || 0,
    readTimeMinutes: ch.readTimeMinutes || 1,
    contentHash: ch.contentHash,
    addedAt: now,
  }));

  const tocFile = await upsertJsonFile(driveToken, seriesFolder.id, 'toc.json', tocEntries);
  setCachedJson(`toc:${tocFile.id}`, tocEntries);

  // Write search-index.json
  const searchIndex = preparedChapters
    .filter((ch) => ch.chapterType === 'text')
    .map((ch) => ({
      chapterId: ch.id,
      chapterNumber: ch.chapterNumber,
      title: ch.title,
      text: ch.content || '',
    }));

  const searchIndexFile = await upsertJsonFile(
    driveToken,
    seriesFolder.id,
    'search-index.json',
    searchIndex
  );
  setCachedJson(`file:${searchIndexFile.id}`, searchIndex);

  const totalWords = preparedChapters.reduce((sum, c) => sum + (c.wordCount || 0), 0);

  const metadataFile = await upsertJsonFile(driveToken, seriesFolder.id, 'metadata.json', {
    title,
    author,
    synopsis,
    contentType,
    driveCategory,
    tags,
    chapterCount: preparedChapters.length,
    totalWords,
    updatedAt: now,
  });

  await dedupeFolderFiles(driveToken, sourceFolder.id);

  const bookData = {
    id: bookId,
    ownerId,
    title,
    author,
    synopsis,
    contentType,
    status,
    tags,
    coverDataUrl,
    chapterCount: preparedChapters.length,
    currentChapterNumber: 0,
    currentChapterId: '',
    totalWords,
    driveFolderId: seriesFolder.id,
    driveCategory,
    driveTocFileId: tocFile.id,
    driveSearchIndexFileId: searchIndexFile.id,
    driveMetadataFileId: metadataFile.id,
    processedSourceIds: Array.from(new Set(processedSourceIds)),
    createdAt: now,
    updatedAt: now,
    lastReadAt: '',
  };

  libraryState.books.push(bookData);
  await saveLibraryState(driveToken, libraryState);

  return bookData;
}

/**
 * Appends ONLY new chapters to an existing book in Google Drive, deduplicates source files,
 * and preserves reading progress, status, and bookmarks.
 */
async function appendChaptersToBook({
  driveToken,
  ownerId,
  libraryState,
  book,
  parsed,
  sourceFiles = [],
  additionalSourceIds = [],
}) {
  const rawExistingToc = await loadBookToc(driveToken, book);

  // Deduplicate existing TOC entries as well so only one version per title/contentHash ever remains
  const existingToc = [];
  const existingHashes = new Set();
  const existingTitles = new Set();
  let maxChapterNumber = 0;

  for (const ch of rawExistingToc) {
    const normTitle = normalizeChapterTitle(ch.title);
    if ((ch.contentHash && existingHashes.has(ch.contentHash)) || (normTitle && existingTitles.has(normTitle))) {
      continue;
    }
    if (ch.contentHash) existingHashes.add(ch.contentHash);
    if (normTitle) existingTitles.add(normTitle);
    existingToc.push(ch);
    if (typeof ch.chapterNumber === 'number' && ch.chapterNumber > maxChapterNumber) {
      maxChapterNumber = ch.chapterNumber;
    }
  }
  const existingDuplicatesRemoved = rawExistingToc.length - existingToc.length;

  const newChapters = [];
  let skippedCount = 0;

  for (const ch of parsed.chapters) {
    const normTitle = normalizeChapterTitle(ch.title);
    if ((ch.contentHash && existingHashes.has(ch.contentHash)) || (normTitle && existingTitles.has(normTitle))) {
      skippedCount++;
      continue;
    }
    if (ch.contentHash) existingHashes.add(ch.contentHash);
    if (normTitle) existingTitles.add(normTitle);
    newChapters.push(ch);
  }

  const now = new Date().toISOString();
  const driveCategory = book.driveCategory || categoryForContentType(book.contentType);
  const categoryFolderId = DRIVE_CATEGORY_FOLDERS[driveCategory] || DRIVE_CATEGORY_FOLDERS.Novels;
  const seriesFolderId =
    book.driveFolderId || (await ensureSubfolder(driveToken, categoryFolderId, book.title)).id;
  const sourceFolder = await ensureSubfolder(driveToken, seriesFolderId, 'source');
  const chaptersFolder = await ensureSubfolder(driveToken, seriesFolderId, 'chapters');

  const processedSourceIds = new Set([
    ...(book.processedSourceIds || []),
    ...additionalSourceIds,
  ]);
  for (const sf of sourceFiles) {
    const uploaded = await upsertFileByName(driveToken, {
      parentId: sourceFolder.id,
      name: sf.originalname,
      mimeType: sf.mimetype || 'application/octet-stream',
      body: sf.buffer,
    });
    if (uploaded?.id) processedSourceIds.add(uploaded.id);
  }

  await dedupeFolderFiles(driveToken, sourceFolder.id);

  const preparedNew = newChapters.map((ch, idx) => ({
    id: makeId('ch'),
    chapterNumber: maxChapterNumber + idx + 1,
    ...ch,
  }));

  let driveFileByChapterNum = new Map();
  if (preparedNew.length > 0) {
    driveFileByChapterNum = await uploadChaptersToDrive(
      driveToken,
      chaptersFolder.id,
      preparedNew,
      now
    );
  }

  const newTocEntries = preparedNew.map((ch) => ({
    id: ch.id,
    ownerId,
    bookId: book.id,
    chapterNumber: ch.chapterNumber,
    title: ch.title,
    chapterType: ch.chapterType,
    driveFileId: driveFileByChapterNum.get(ch.chapterNumber) || '',
    content: '',
    pages: [],
    pageCount: ch.pages?.length || 0,
    wordCount: ch.wordCount || 0,
    readTimeMinutes: ch.readTimeMinutes || 1,
    contentHash: ch.contentHash,
    addedAt: now,
  }));

  let mergedToc = [...existingToc, ...newTocEntries];
  // For image-based books (manga/webtoon), keep chapters naturally ordered by exact title
  // so retried failed chapters slot cleanly into their proper reading order
  const allImages = mergedToc.length > 0 && mergedToc.every((c) => c.chapterType === 'images');
  if (allImages) {
    mergedToc = [...mergedToc]
      .sort((a, b) => naturalSort(a.title || '', b.title || ''))
      .map((ch, idx) => ({
        ...ch,
        chapterNumber: idx + 1,
      }));
  }

  let tocFileId = book.driveTocFileId || '';
  if (newTocEntries.length > 0 || existingDuplicatesRemoved > 0 || !tocFileId) {
    const tocFile = await upsertJsonFile(
      driveToken,
      seriesFolderId,
      'toc.json',
      mergedToc,
      tocFileId || null
    );
    tocFileId = tocFile.id;
    setCachedJson(`toc:${tocFileId}`, mergedToc);
  }

  let searchIndexFileId = book.driveSearchIndexFileId || '';
  const newTextEntries = preparedNew
    .filter((ch) => ch.chapterType === 'text')
    .map((ch) => ({
      chapterId: ch.id,
      chapterNumber: ch.chapterNumber,
      title: ch.title,
      text: ch.content || '',
    }));

  if (newTextEntries.length > 0) {
    let existingIndex = [];
    if (searchIndexFileId) {
      try {
        existingIndex = await downloadFileJson(driveToken, searchIndexFileId);
        if (!Array.isArray(existingIndex)) existingIndex = [];
      } catch {
        existingIndex = [];
      }
    }
    const mergedIndex = [...existingIndex, ...newTextEntries];
    const updatedIdx = await upsertJsonFile(
      driveToken,
      seriesFolderId,
      'search-index.json',
      mergedIndex,
      searchIndexFileId || null
    );
    searchIndexFileId = updatedIdx.id;
    setCachedJson(`file:${searchIndexFileId}`, mergedIndex);
  }

  const totalChapters = mergedToc.length;
  const addedWords = preparedNew.reduce((sum, c) => sum + (c.wordCount || 0), 0);

  let metadataFileId = book.driveMetadataFileId || '';
  if (preparedNew.length > 0 || existingDuplicatesRemoved > 0) {
    const metaFile = await upsertJsonFile(
      driveToken,
      seriesFolderId,
      'metadata.json',
      {
        title: book.title,
        author: book.author,
        synopsis: book.synopsis,
        contentType: book.contentType,
        driveCategory,
        tags: book.tags || [],
        chapterCount: totalChapters,
        totalWords: (book.totalWords || 0) + addedWords,
        updatedAt: now,
      },
      metadataFileId || null
    );
    metadataFileId = metaFile.id;
  }

  book.chapterCount = totalChapters;
  book.totalWords = (book.totalWords || 0) + addedWords;
  book.driveFolderId = seriesFolderId;
  book.driveCategory = driveCategory;
  book.driveTocFileId = tocFileId;
  book.driveSearchIndexFileId = searchIndexFileId;
  book.driveMetadataFileId = metadataFileId;
  book.processedSourceIds = Array.from(processedSourceIds);
  if (preparedNew.length > 0) book.updatedAt = now;

  await saveLibraryState(driveToken, libraryState);

  return {
    addedCount: preparedNew.length,
    skippedCount,
    totalChapters,
  };
}

// ---------- API Routes ----------

app.get('/api/health', (_req, res) => {
  res.json({ ok: true });
});

// Load library catalog (any signed-in user can read without Drive OAuth!)
app.get('/api/library', requireAuth, async (req, res) => {
  try {
    const driveToken = getOptionalDriveToken(req);
    const state = await loadLibraryState(driveToken, req.user.uid);
    res.json({
      books: state.books,
      bookmarks: req.user.isOwner ? state.bookmarks : [],
      preferences: req.user.isOwner ? state.preferences : defaultPreferences(req.user.uid),
      isOwner: req.user.isOwner,
    });
  } catch (err) {
    handleApiError(res, err, 'Failed to load library.');
  }
});

// Update book metadata or reading progress (owner only)
app.patch('/api/books/:bookId', requireOwner, async (req, res) => {
  try {
    const driveToken = getDriveToken(req);
    const { bookId } = req.params;
    const state = await loadLibraryState(driveToken, req.user.uid);
    const book = state.books.find((b) => b.id === bookId);
    if (!book) return res.status(404).json({ error: 'Book not found.' });

    const allowed = [
      'title',
      'author',
      'synopsis',
      'contentType',
      'status',
      'tags',
      'coverDataUrl',
      'currentChapterNumber',
      'currentChapterId',
      'lastReadAt',
    ];
    for (const key of allowed) {
      if (key in req.body) {
        book[key] = req.body[key];
      }
    }
    book.updatedAt = new Date().toISOString();

    await saveLibraryState(driveToken, state);
    res.json(book);
  } catch (err) {
    handleApiError(res, err, 'Failed to update book.');
  }
});

// Load chapter list (TOC) for a book from Drive toc.json (any signed-in user, no Drive OAuth needed!)
app.get('/api/books/:bookId/chapters', requireAuth, async (req, res) => {
  try {
    const driveToken = getOptionalDriveToken(req);
    const { bookId } = req.params;
    const state = await loadLibraryState(driveToken, req.user.uid);
    const book = state.books.find((b) => b.id === bookId);
    if (!book) return res.status(404).json({ error: 'Book not found.' });

    const chapters = await loadBookToc(driveToken, book);
    res.json({ chapters });
  } catch (err) {
    handleApiError(res, err, 'Failed to load chapters.');
  }
});

// Update reader preferences & stats in library.json (owner only)
app.put('/api/preferences', requireOwner, async (req, res) => {
  try {
    const driveToken = getDriveToken(req);
    const state = await loadLibraryState(driveToken, req.user.uid);
    state.preferences = {
      ...defaultPreferences(req.user.uid),
      ...state.preferences,
      ...req.body,
      ownerId: req.user.uid,
      updatedAt: new Date().toISOString(),
    };
    await saveLibraryState(driveToken, state);
    res.json(state.preferences);
  } catch (err) {
    handleApiError(res, err, 'Failed to save preferences.');
  }
});

// Upsert bookmark in library.json (owner only)
app.put('/api/bookmarks/:bookmarkId', requireOwner, async (req, res) => {
  try {
    const driveToken = getDriveToken(req);
    const { bookmarkId } = req.params;
    const state = await loadLibraryState(driveToken, req.user.uid);
    const now = new Date().toISOString();

    const idx = state.bookmarks.findIndex((b) => b.id === bookmarkId);
    const existing = idx >= 0 ? state.bookmarks[idx] : null;
    const nextBookmark = {
      id: bookmarkId,
      ownerId: req.user.uid,
      bookId: String(req.body.bookId || existing?.bookId || ''),
      chapterId: String(req.body.chapterId || existing?.chapterId || ''),
      chapterNumber: Number(req.body.chapterNumber ?? existing?.chapterNumber ?? 1),
      chapterTitle: String(req.body.chapterTitle || existing?.chapterTitle || '').slice(0, 300),
      excerpt: String(req.body.excerpt ?? existing?.excerpt ?? '').slice(0, 1000),
      note: String(req.body.note ?? existing?.note ?? '').slice(0, 4000),
      createdAt: existing?.createdAt || now,
      updatedAt: now,
    };

    if (idx >= 0) {
      state.bookmarks[idx] = nextBookmark;
    } else {
      state.bookmarks.unshift(nextBookmark);
    }

    await saveLibraryState(driveToken, state);
    res.json(nextBookmark);
  } catch (err) {
    handleApiError(res, err, 'Failed to save bookmark.');
  }
});

// Delete bookmark from library.json (owner only)
app.delete('/api/bookmarks/:bookmarkId', requireOwner, async (req, res) => {
  try {
    const driveToken = getDriveToken(req);
    const { bookmarkId } = req.params;
    const state = await loadLibraryState(driveToken, req.user.uid);
    state.bookmarks = state.bookmarks.filter((b) => b.id !== bookmarkId);
    await saveLibraryState(driveToken, state);
    res.json({ deleted: true });
  } catch (err) {
    handleApiError(res, err, 'Failed to delete bookmark.');
  }
});

// Preview parsed book metadata & chapter list before importing (owner only)
app.post('/api/books/preview', requireOwner, upload.array('files', 500), async (req, res) => {
  try {
    const parsed = await parseUploadedFiles(req.files);
    res.json({
      title: parsed.title,
      author: parsed.author,
      synopsis: parsed.synopsis,
      contentType: parsed.contentType,
      tags: parsed.tags,
      coverDataUrl: parsed.coverDataUrl,
      chapterCount: parsed.chapters.length,
      totalWords: parsed.chapters.reduce((sum, c) => sum + (c.wordCount || 0), 0),
      sampleChapters: parsed.chapters.slice(0, 15).map((c, idx) => ({
        chapterNumber: idx + 1,
        title: c.title,
        wordCount: c.wordCount,
        readTimeMinutes: c.readTimeMinutes,
        chapterType: c.chapterType,
      })),
    });
  } catch (err) {
    handleApiError(res, err, 'Failed to parse uploaded file(s).');
  }
});

// Import a book -> saves to Google Drive + library.json (owner only)
app.post('/api/books/import', requireOwner, upload.array('files', 500), async (req, res) => {
  try {
    const driveToken = getDriveToken(req);
    const parsed = await parseUploadedFiles(req.files);
    const state = await loadLibraryState(driveToken, req.user.uid);

    const targetTitle = String(req.body.title || parsed.title || 'Untitled Book').trim();
    const normTargetTitle = normalizeChapterTitle(targetTitle);

    const existingBook = state.books.find(
      (b) => normalizeChapterTitle(b.title) === normTargetTitle
    );

    if (existingBook) {
      const appendRes = await appendChaptersToBook({
        driveToken,
        ownerId: req.user.uid,
        libraryState: state,
        book: existingBook,
        parsed,
        sourceFiles: req.body.skipSourceBackup === 'true' ? [] : req.files,
      });
      return res.status(200).json({
        ...existingBook,
        alreadyExisted: true,
        ...appendRes,
      });
    }

    let tags = parsed.tags || [];
    if (typeof req.body.tags === 'string') {
      tags = req.body.tags
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean)
        .slice(0, 20);
    }

    const created = await persistNewBookToDrive({
      driveToken,
      ownerId: req.user.uid,
      libraryState: state,
      parsed,
      sourceFiles: req.body.skipSourceBackup === 'true' ? [] : req.files,
      overrides: {
        title: req.body.title,
        author: req.body.author,
        synopsis: req.body.synopsis,
        contentType: req.body.contentType,
        status: req.body.status,
        tags,
        coverDataUrl: req.body.coverDataUrl,
      },
    });

    res.status(201).json(created);
  } catch (err) {
    handleApiError(res, err, 'Failed to import book.');
  }
});

// Append only NEW chapters to an existing ongoing book (owner only)
app.post('/api/books/:bookId/append', requireOwner, upload.array('files', 500), async (req, res) => {
  try {
    const driveToken = getDriveToken(req);
    const { bookId } = req.params;
    const state = await loadLibraryState(driveToken, req.user.uid);
    const book = state.books.find((b) => b.id === bookId);
    if (!book) return res.status(404).json({ error: 'Book not found.' });

    const parsed = await parseUploadedFiles(req.files);
    const result = await appendChaptersToBook({
      driveToken,
      ownerId: req.user.uid,
      libraryState: state,
      book,
      parsed,
      sourceFiles: req.body.skipSourceBackup === 'true' ? [] : req.files,
    });

    res.json(result);
  } catch (err) {
    handleApiError(res, err, 'Failed to append new chapters.');
  }
});

// Fetch chapter content directly from Drive chunk file (any signed-in user, no Drive OAuth needed!)
app.get('/api/chapters/:chapterId/content', requireAuth, async (req, res) => {
  try {
    const driveFileId = String(req.query.driveFileId || '').trim();
    const chapterNumber = String(req.query.chapterNumber || '').trim();
    if (!driveFileId) {
      return res.status(400).json({ error: 'Missing driveFileId.' });
    }

    let data = getCachedJson(`file:${driveFileId}`);
    if (!data) {
      const driveToken = getOptionalDriveToken(req);
      data = await downloadFileJson(driveToken, driveFileId);
      setCachedJson(`file:${driveFileId}`, data);
    }

    if (data?.format === 'chunk-v1' && data.chapters) {
      const entry = data.chapters[chapterNumber];
      return res.json({
        content: entry?.content || '',
        pages: entry?.pages || [],
      });
    }

    return res.json({
      content: data?.content || '',
      pages: data?.pages || [],
    });
  } catch (err) {
    handleApiError(res, err, 'Failed to load chapter content.');
  }
});

// Fast in-book full-text search using per-book search-index.json (any signed-in user, no Drive OAuth needed!)
app.get('/api/books/:bookId/search', requireAuth, async (req, res) => {
  try {
    const driveToken = getOptionalDriveToken(req);
    const { bookId } = req.params;
    const queryStr = String(req.query.q || '').trim();
    if (queryStr.length < 2) return res.json({ matches: [] });

    const state = await loadLibraryState(driveToken, req.user.uid);
    const book = state.books.find((b) => b.id === bookId);
    if (!book || !book.driveSearchIndexFileId) return res.json({ matches: [] });

    let indexEntries = getCachedJson(`file:${book.driveSearchIndexFileId}`);
    if (!indexEntries) {
      indexEntries = await downloadFileJson(driveToken, book.driveSearchIndexFileId);
      setCachedJson(`file:${book.driveSearchIndexFileId}`, indexEntries);
    }

    const needle = queryStr.toLowerCase();
    const matches = [];
    if (Array.isArray(indexEntries)) {
      for (const entry of indexEntries) {
        const text = entry.text || '';
        const idx = text.toLowerCase().indexOf(needle);
        if (idx !== -1) {
          const start = Math.max(0, idx - 80);
          const end = Math.min(text.length, idx + needle.length + 100);
          const snippet =
            (start > 0 ? '…' : '') +
            text.slice(start, end).replace(/\s+/g, ' ').trim() +
            (end < text.length ? '…' : '');
          matches.push({
            chapterId: entry.chapterId,
            chapterNumber: entry.chapterNumber,
            title: entry.title,
            snippet,
          });
        }
      }
    }

    matches.sort((a, b) => a.chapterNumber - b.chapterNumber);
    res.json({ matches: matches.slice(0, 50) });
  } catch (err) {
    handleApiError(res, err, 'Failed to search chapters.');
  }
});

// Two-way Google Drive Sync + automatic duplicate file cleanup
app.post('/api/drive/sync', requireOwner, async (req, res) => {
  try {
    const driveToken = getDriveToken(req);
    const state = await loadLibraryState(driveToken, req.user.uid, { bypassCache: true });

    const booksByDriveFolder = new Map();
    const booksByNormTitle = new Map();
    const allProcessedSourceIds = new Set();

    for (const book of state.books) {
      if (book.driveFolderId) booksByDriveFolder.set(book.driveFolderId, book);
      if (book.title) booksByNormTitle.set(normalizeChapterTitle(book.title), book);
      (book.processedSourceIds || []).forEach((id) => allProcessedSourceIds.add(id));
    }

    let importedBooks = 0;
    let updatedBooks = 0;
    let newChapters = 0;
    let movedFiles = 0;
    let duplicatesRemoved = 0;

    duplicatesRemoved += await dedupeFolderFiles(driveToken, DRIVE_ROOT_FOLDER_ID);

    // 1. Root ReadMe folder loose files
    const rootChildren = await listFolderChildren(driveToken, DRIVE_ROOT_FOLDER_ID);
    for (const file of rootChildren) {
      if (!isSupportedDriveFile(file) || allProcessedSourceIds.has(file.id)) continue;

      const buf = await downloadFileBuffer(driveToken, file.id);
      const parsed = await parseUploadedFiles([{ originalname: file.name, buffer: buf }]);
      const category = categoryForContentType(parsed.contentType);
      const catFolderId = DRIVE_CATEGORY_FOLDERS[category];

      const existing = booksByNormTitle.get(normalizeChapterTitle(parsed.title));
      if (existing) {
        const seriesFolderId =
          existing.driveFolderId ||
          (await ensureSubfolder(driveToken, catFolderId, existing.title)).id;
        const sourceFolder = await ensureSubfolder(driveToken, seriesFolderId, 'source');
        await moveFileToFolder(driveToken, file.id, DRIVE_ROOT_FOLDER_ID, sourceFolder.id);
        movedFiles++;
        duplicatesRemoved += await dedupeFolderFiles(driveToken, sourceFolder.id);

        const resAppend = await appendChaptersToBook({
          driveToken,
          ownerId: req.user.uid,
          libraryState: state,
          book: existing,
          parsed,
          additionalSourceIds: [file.id],
        });
        updatedBooks++;
        newChapters += resAppend.addedCount;
      } else {
        const seriesFolder = await ensureSubfolder(driveToken, catFolderId, parsed.title);
        const sourceFolder = await ensureSubfolder(driveToken, seriesFolder.id, 'source');
        await moveFileToFolder(driveToken, file.id, DRIVE_ROOT_FOLDER_ID, sourceFolder.id);
        movedFiles++;

        const created = await persistNewBookToDrive({
          driveToken,
          ownerId: req.user.uid,
          libraryState: state,
          parsed,
          sourceFiles: [],
          existingDriveSourceIds: [file.id],
          existingSeriesFolderId: seriesFolder.id,
        });
        booksByDriveFolder.set(seriesFolder.id, created);
        booksByNormTitle.set(normalizeChapterTitle(created.title), created);
        importedBooks++;
        newChapters += created.chapterCount;
      }
      allProcessedSourceIds.add(file.id);
    }

    // 2. Category folders: Novels, Manga, Webtoon
    for (const [categoryName, catFolderId] of Object.entries(DRIVE_CATEGORY_FOLDERS)) {
      duplicatesRemoved += await dedupeFolderFiles(driveToken, catFolderId);
      const defaultTypeForCategory =
        categoryName === 'Manga' ? 'manga' : categoryName === 'Webtoon' ? 'webtoon' : null;

      const children = await listFolderChildren(driveToken, catFolderId);

      // Loose files directly inside category
      for (const file of children) {
        if (!isSupportedDriveFile(file) || allProcessedSourceIds.has(file.id)) continue;

        const buf = await downloadFileBuffer(driveToken, file.id);
        const parsed = await parseUploadedFiles([{ originalname: file.name, buffer: buf }]);
        const contentType = defaultTypeForCategory || parsed.contentType;

        const existing = booksByNormTitle.get(normalizeChapterTitle(parsed.title));
        if (existing) {
          const seriesFolderId =
            existing.driveFolderId ||
            (await ensureSubfolder(driveToken, catFolderId, existing.title)).id;
          const sourceFolder = await ensureSubfolder(driveToken, seriesFolderId, 'source');
          await moveFileToFolder(driveToken, file.id, catFolderId, sourceFolder.id);
          movedFiles++;
          duplicatesRemoved += await dedupeFolderFiles(driveToken, sourceFolder.id);

          const resAppend = await appendChaptersToBook({
            driveToken,
            ownerId: req.user.uid,
            libraryState: state,
            book: existing,
            parsed,
            additionalSourceIds: [file.id],
          });
          updatedBooks++;
          newChapters += resAppend.addedCount;
        } else {
          const seriesFolder = await ensureSubfolder(driveToken, catFolderId, parsed.title);
          const sourceFolder = await ensureSubfolder(driveToken, seriesFolder.id, 'source');
          await moveFileToFolder(driveToken, file.id, catFolderId, sourceFolder.id);
          movedFiles++;

          const created = await persistNewBookToDrive({
            driveToken,
            ownerId: req.user.uid,
            libraryState: state,
            parsed,
            sourceFiles: [],
            existingDriveSourceIds: [file.id],
            existingSeriesFolderId: seriesFolder.id,
            overrides: { contentType },
          });
          booksByDriveFolder.set(seriesFolder.id, created);
          booksByNormTitle.set(normalizeChapterTitle(created.title), created);
          importedBooks++;
          newChapters += created.chapterCount;
        }
        allProcessedSourceIds.add(file.id);
      }

      // Existing series subfolders
      const subfolders = children.filter((c) => c.mimeType === FOLDER_MIME);
      for (const folder of subfolders) {
        duplicatesRemoved += await dedupeFolderFiles(driveToken, folder.id);
        const folderChildren = await listFolderChildren(driveToken, folder.id);
        const sourceSubfolder = folderChildren.find(
          (c) => c.mimeType === FOLDER_MIME && c.name === 'source'
        );
        const chaptersSubfolder = folderChildren.find(
          (c) => c.mimeType === FOLDER_MIME && c.name === 'chapters'
        );

        if (sourceSubfolder) {
          duplicatesRemoved += await dedupeFolderFiles(driveToken, sourceSubfolder.id);
        }
        if (chaptersSubfolder) {
          duplicatesRemoved += await dedupeFolderFiles(driveToken, chaptersSubfolder.id);
        }

        const candidateFiles = folderChildren.filter((c) => isSupportedDriveFile(c));
        if (sourceSubfolder) {
          const sourceChildren = await listFolderChildren(driveToken, sourceSubfolder.id);
          candidateFiles.push(...sourceChildren.filter((c) => isSupportedDriveFile(c)));
        }

        const existing =
          booksByDriveFolder.get(folder.id) ||
          booksByNormTitle.get(normalizeChapterTitle(folder.name));

        const unprocessed = candidateFiles.filter((f) => {
          if (existing) {
            return !(existing.processedSourceIds || []).includes(f.id);
          }
          return !allProcessedSourceIds.has(f.id);
        });

        if (unprocessed.length === 0) continue;

        for (const file of unprocessed) {
          const buf = await downloadFileBuffer(driveToken, file.id);
          const parsed = await parseUploadedFiles([{ originalname: file.name, buffer: buf }]);
          const contentType = defaultTypeForCategory || parsed.contentType;

          const isInRootOfSeries = folderChildren.some((c) => c.id === file.id);
          if (isInRootOfSeries) {
            const targetSource =
              sourceSubfolder || (await ensureSubfolder(driveToken, folder.id, 'source'));
            await moveFileToFolder(driveToken, file.id, folder.id, targetSource.id);
            movedFiles++;
            duplicatesRemoved += await dedupeFolderFiles(driveToken, targetSource.id);
          }

          const currentBook =
            booksByDriveFolder.get(folder.id) ||
            booksByNormTitle.get(normalizeChapterTitle(folder.name));

          if (currentBook) {
            const resAppend = await appendChaptersToBook({
              driveToken,
              ownerId: req.user.uid,
              libraryState: state,
              book: currentBook,
              parsed,
              additionalSourceIds: [file.id],
            });
            updatedBooks++;
            newChapters += resAppend.addedCount;
          } else {
            const created = await persistNewBookToDrive({
              driveToken,
              ownerId: req.user.uid,
              libraryState: state,
              parsed,
              sourceFiles: [],
              existingDriveSourceIds: [file.id],
              existingSeriesFolderId: folder.id,
              overrides: { title: folder.name || parsed.title, contentType },
            });
            booksByDriveFolder.set(folder.id, created);
            booksByNormTitle.set(normalizeChapterTitle(created.title), created);
            importedBooks++;
            newChapters += created.chapterCount;
          }
          allProcessedSourceIds.add(file.id);
        }
      }
    }

    res.json({
      importedBooks,
      updatedBooks,
      newChapters,
      movedFiles,
      duplicatesRemoved,
      books: state.books,
    });
  } catch (err) {
    handleApiError(res, err, 'Failed to sync from Google Drive.');
  }
});

// Remove a book ONLY from the website library (library.json) — leaves Drive folder untouched
app.delete('/api/books/:bookId', requireOwner, async (req, res) => {
  try {
    const driveToken = getDriveToken(req);
    const { bookId } = req.params;
    const state = await loadLibraryState(driveToken, req.user.uid);
    const book = state.books.find((b) => b.id === bookId);
    if (!book) return res.status(404).json({ error: 'Book not found.' });

    if (book.driveTocFileId) invalidateCache(`toc:${book.driveTocFileId}`);
    state.books = state.books.filter((b) => b.id !== bookId);
    state.bookmarks = state.bookmarks.filter((bm) => bm.bookId !== bookId);
    await saveLibraryState(driveToken, state);

    res.json({ deleted: true });
  } catch (err) {
    handleApiError(res, err, 'Failed to remove book.');
  }
});

// Serve Vite production bundle
const distDir = path.join(__dirname, 'dist');
if (fs.existsSync(distDir)) {
  app.use(express.static(distDir));
  app.get('*', (req, res) => {
    if (req.path.startsWith('/api/')) {
      return res.status(404).json({ error: 'API route not found.' });
    }
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

const port = Number(process.env.PORT) || 8080;
const host = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';

app.listen(port, host, () => {
  console.log(`ReadMe server listening at http://localhost:${port}`);
});
