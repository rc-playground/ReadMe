import JSZip from 'jszip';
import type { ContentType, UploadPreview } from '../types';

export interface FileWithRelPath {
  file: File;
  relPath: string;
}

const IMAGE_EXT_RE = /\.(jpe?g|png|webp|gif)$/i;
const IGNORED_FILE_RE = /^(?:\.DS_Store|Thumbs\.db|desktop\.ini|\._.*)$/i;

export function isImageFile(file: File): boolean {
  return IMAGE_EXT_RE.test(file.name) || file.type.startsWith('image/');
}

function naturalSort(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

function sanitizeSegment(name: string, fallback: string): string {
  const cleaned = name
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\.+$/, '');
  return (cleaned || fallback).slice(0, 120);
}

/**
 * Recursively extracts files from a drag-and-drop DataTransfer (supporting folders
 * dropped from Windows Explorer / macOS Finder via webkitGetAsEntry).
 */
export async function extractDataTransferFiles(
  dataTransfer: DataTransfer
): Promise<FileWithRelPath[]> {
  const items = Array.from(dataTransfer.items || []);
  const entries = items
    .map((item) =>
      typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null
    )
    .filter((entry): entry is FileSystemEntry => Boolean(entry));

  if (entries.length === 0) {
    return Array.from(dataTransfer.files || [])
      .filter((f) => !IGNORED_FILE_RE.test(f.name))
      .map((file) => ({
        file,
        relPath: (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name,
      }));
  }

  const results: FileWithRelPath[] = [];

  async function walk(entry: FileSystemEntry, prefix: string): Promise<void> {
    if (entry.isFile) {
      const fileEntry = entry as FileSystemFileEntry;
      const file = await new Promise<File>((resolve, reject) => {
        fileEntry.file(resolve, reject);
      });
      if (!IGNORED_FILE_RE.test(file.name)) {
        const relPath = prefix ? `${prefix}/${file.name}` : file.name;
        results.push({ file, relPath });
      }
    } else if (entry.isDirectory) {
      const dirEntry = entry as FileSystemDirectoryEntry;
      const reader = dirEntry.createReader();
      const nextPrefix = prefix ? `${prefix}/${entry.name}` : entry.name;
      while (true) {
        const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => {
          reader.readEntries(resolve, reject);
        });
        if (!batch || batch.length === 0) break;
        for (const child of batch) {
          await walk(child, nextPrefix);
        }
      }
    }
  }

  for (const entry of entries) {
    await walk(entry, '');
  }
  return results;
}

export function fromFileList(list: FileList | File[]): FileWithRelPath[] {
  return Array.from(list)
    .filter((f) => !IGNORED_FILE_RE.test(f.name))
    .map((file) => ({
      file,
      relPath: (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name,
    }));
}

async function detectMangaOrWebtoon(files: File[]): Promise<ContentType> {
  const ratios: number[] = [];
  for (const file of files.slice(0, 6)) {
    try {
      const bitmap = await createImageBitmap(file);
      if (bitmap.width > 0) {
        ratios.push(bitmap.height / bitmap.width);
      }
      bitmap.close();
    } catch {
      // ignore unreadable image
    }
  }
  if (ratios.length === 0) return 'manga';
  const avg = ratios.reduce((a, b) => a + b, 0) / ratios.length;
  return avg >= 1.85 ? 'webtoon' : 'manga';
}

async function makeCoverDataUrl(file?: File): Promise<string> {
  if (!file) return '';
  try {
    const bitmap = await createImageBitmap(file);
    try {
      const maxW = 500;
      const scale = Math.min(1, maxW / bitmap.width);
      const w = Math.max(1, Math.round(bitmap.width * scale));
      const h = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) return '';
      ctx.drawImage(bitmap, 0, 0, w, h);
      return canvas.toDataURL('image/jpeg', 0.82);
    } finally {
      bitmap.close();
    }
  } catch {
    return '';
  }
}

const OPTIMIZE_THRESHOLD_BYTES = 350 * 1024;
const MAX_PAGE_WIDTH = 1600;

async function optimizeMangaImage(file: File): Promise<{ blob: Blob; ext: string }> {
  const origExt = (file.name.match(/\.[^.]+$/) || ['.jpg'])[0].toLowerCase();
  if (file.size <= OPTIMIZE_THRESHOLD_BYTES || origExt === '.gif') {
    return { blob: file, ext: origExt };
  }

  try {
    const bitmap = await createImageBitmap(file);
    try {
      const scale = bitmap.width > MAX_PAGE_WIDTH ? MAX_PAGE_WIDTH / bitmap.width : 1;
      const w = Math.max(1, Math.round(bitmap.width * scale));
      const h = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) return { blob: file, ext: origExt };
      ctx.drawImage(bitmap, 0, 0, w, h);

      // Prefer WebP for crisp manga line art at ~8-10x smaller file size; fallback to JPEG
      const webpBlob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, 'image/webp', 0.84)
      );
      if (webpBlob && webpBlob.type === 'image/webp' && webpBlob.size < file.size) {
        return { blob: webpBlob, ext: '.webp' };
      }

      const jpgBlob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, 'image/jpeg', 0.85)
      );
      if (jpgBlob && jpgBlob.size < file.size) {
        return { blob: jpgBlob, ext: '.jpg' };
      }
      return { blob: file, ext: origExt };
    } finally {
      bitmap.close();
    }
  } catch {
    return { blob: file, ext: origExt };
  }
}

export interface PackedMangaUpload {
  cbzBatches: File[];
  preview: UploadPreview;
  imageCount: number;
  totalBytes: number;
  summaryLabel: string;
}

/**
 * Packs loose manga images or a dropped/selected manga folder (flat or chapter-subfoldered)
 * into Cloud Run-safe <= 12 MB .cbz batches (optimizing oversized scans) and builds an instant preview.
 */
export async function packMangaImagesToCbz(
  entries: FileWithRelPath[],
  maxBatchBytes = 12 * 1024 * 1024,
  onPackProgress?: (done: number, total: number) => void
): Promise<PackedMangaUpload> {
  const imageEntries = entries
    .filter((e) => isImageFile(e.file))
    .sort((a, b) => naturalSort(a.relPath, b.relPath));

  if (imageEntries.length === 0) {
    throw new Error('No supported manga images (JPG, PNG, WebP, GIF) were found.');
  }

  const splitPaths = imageEntries.map((e) => ({
    ...e,
    parts: e.relPath.replace(/\\/g, '/').split('/').filter(Boolean),
  }));

  const topFolders = new Set(
    splitPaths.map((p) => (p.parts.length >= 2 ? p.parts[0] : '')).filter(Boolean)
  );
  const seriesTitle =
    topFolders.size === 1
      ? sanitizeSegment(Array.from(topFolders)[0], 'Uploaded Manga')
      : 'Uploaded Manga';

  const groups = new Map<string, File[]>();
  for (const item of splitPaths) {
    let chapterName = 'Chapter 1';
    if (item.parts.length >= 3) {
      chapterName = sanitizeSegment(item.parts[item.parts.length - 2], 'Chapter 1');
    } else if (item.parts.length === 2) {
      chapterName = sanitizeSegment(item.parts[0], 'Chapter 1');
    }
    if (!groups.has(chapterName)) groups.set(chapterName, []);
    groups.get(chapterName)!.push(item.file);
  }

  const sortedChapterNames = Array.from(groups.keys()).sort(naturalSort);
  const allSortedImages: File[] = [];
  for (const chName of sortedChapterNames) {
    const chFiles = groups.get(chName)!.sort((a, b) => naturalSort(a.name, b.name));
    groups.set(chName, chFiles);
    allSortedImages.push(...chFiles);
  }

  const [contentType, coverDataUrl] = await Promise.all([
    detectMangaOrWebtoon(allSortedImages),
    makeCoverDataUrl(allSortedImages[0]),
  ]);

  // Optimize oversized scans & pack into <= 12 MB CBZ batches so Cloud Run never hits OOM or 32 MB limits
  const cbzBatches: File[] = [];
  let currentZip = new JSZip();
  let currentBytes = 0;
  let currentHasFiles = false;
  let batchIndex = 1;
  let optimizedTotalBytes = 0;
  let processedImages = 0;

  const flushBatch = async () => {
    if (!currentHasFiles) return;
    const blob = await currentZip.generateAsync({ type: 'blob', compression: 'STORE' });
    const safeTitle = seriesTitle.replace(/\s+/g, '_');
    const fileName =
      cbzBatches.length === 0 && sortedChapterNames.length === 1 && processedImages === allSortedImages.length
        ? `${safeTitle}.cbz`
        : `${safeTitle}_part${String(batchIndex).padStart(2, '0')}.cbz`;
    cbzBatches.push(new File([blob], fileName, { type: 'application/zip' }));
    batchIndex++;
    currentZip = new JSZip();
    currentBytes = 0;
    currentHasFiles = false;
  };

  for (const chName of sortedChapterNames) {
    const chFiles = groups.get(chName)!;
    const optimizedPages: Array<{ blob: Blob; ext: string }> = [];
    let chBytes = 0;

    for (const f of chFiles) {
      const opt = await optimizeMangaImage(f);
      optimizedPages.push(opt);
      chBytes += opt.blob.size;
      optimizedTotalBytes += opt.blob.size;
      processedImages++;
      onPackProgress?.(processedImages, allSortedImages.length);
    }

    if (chBytes > maxBatchBytes) {
      if (currentHasFiles) await flushBatch();
      let partNum = 1;
      let partBytes = 0;
      let partFolder = currentZip.folder(`${chName} (Part ${partNum})`)!;
      for (let i = 0; i < optimizedPages.length; i++) {
        const page = optimizedPages[i];
        if (partBytes > 0 && partBytes + page.blob.size > maxBatchBytes) {
          currentHasFiles = true;
          await flushBatch();
          partNum++;
          partBytes = 0;
          partFolder = currentZip.folder(`${chName} (Part ${partNum})`)!;
        }
        partFolder.file(`${String(i + 1).padStart(4, '0')}${page.ext}`, page.blob, {
          compression: 'STORE',
        });
        partBytes += page.blob.size;
        currentHasFiles = true;
      }
      await flushBatch();
      continue;
    }

    if (currentHasFiles && currentBytes + chBytes > maxBatchBytes) {
      await flushBatch();
    }

    const folder = currentZip.folder(chName)!;
    optimizedPages.forEach((page, idx) => {
      folder.file(`${String(idx + 1).padStart(4, '0')}${page.ext}`, page.blob, {
        compression: 'STORE',
      });
    });
    currentBytes += chBytes;
    currentHasFiles = true;
  }
  await flushBatch();

  const preview: UploadPreview = {
    title: seriesTitle,
    author: 'Unknown Author',
    synopsis: '',
    contentType,
    tags: [contentType === 'webtoon' ? 'Webtoon' : 'Manga'],
    coverDataUrl,
    chapterCount: sortedChapterNames.length,
    totalWords: 0,
    sampleChapters: sortedChapterNames.slice(0, 15).map((name, idx) => {
      const pagesCount = groups.get(name)?.length || 0;
      return {
        chapterNumber: idx + 1,
        title: name,
        wordCount: 0,
        readTimeMinutes: Math.max(1, Math.round(pagesCount * 0.4)),
        chapterType: 'images',
      };
    }),
  };

  return {
    cbzBatches,
    preview,
    imageCount: allSortedImages.length,
    totalBytes: optimizedTotalBytes,
    summaryLabel: `${seriesTitle} — ${allSortedImages.length} images across ${sortedChapterNames.length} chapter${sortedChapterNames.length === 1 ? '' : 's'}`,
  };
}
