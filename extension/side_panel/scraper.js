// Scraper engine: fetches chapter pages, optionally converts images to PNG,
// packs chapter-sorted CBZ archives (with smart batching for ReadMe uploads),
// and handles loose-folder downloads via chrome.downloads.

(() => {
  function sleep(ms, signal) {
    if (ms <= 0) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, ms);
      if (signal) {
        if (signal.aborted) {
          clearTimeout(timer);
          reject(new DOMException('Aborted', 'AbortError'));
          return;
        }
        signal.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            reject(new DOMException('Aborted', 'AbortError'));
          },
          { once: true }
        );
      }
    });
  }

  function sanitizePathSegment(name, fallback = 'item') {
    const cleaned = String(name || '')
      .replace(/[<>:"/\\|?*\x00-\x1F]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/\.+$/, '');
    return (cleaned || fallback).slice(0, 120);
  }

  function pad(num, width = 3) {
    return String(num).padStart(width, '0');
  }

  function extFromBlobAndUrl(blob, url) {
    const type = (blob?.type || '').toLowerCase();
    if (type.includes('png')) return 'png';
    if (type.includes('webp')) return 'webp';
    if (type.includes('gif')) return 'gif';
    if (type.includes('jpeg') || type.includes('jpg')) return 'jpg';

    try {
      const pathname = new URL(url).pathname.toLowerCase();
      const m = pathname.match(/\.(png|jpe?g|webp|gif)$/);
      if (m) return m[1] === 'jpeg' ? 'jpg' : m[1];
    } catch {
      // ignore
    }
    return 'jpg';
  }

  async function convertBlobToPng(blob) {
    if ((blob.type || '').toLowerCase() === 'image/png') {
      return blob;
    }
    const bitmap = await createImageBitmap(blob);
    try {
      if (typeof OffscreenCanvas !== 'undefined') {
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const ctx = canvas.getContext('2d');
        ctx.drawImage(bitmap, 0, 0);
        return await canvas.convertToBlob({ type: 'image/png' });
      }
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(bitmap, 0, 0);
      return await new Promise((resolve, reject) => {
        canvas.toBlob((out) => {
          if (out) resolve(out);
          else reject(new Error('Canvas PNG encoding failed.'));
        }, 'image/png');
      });
    } finally {
      bitmap.close();
    }
  }

  async function fetchImageBlob(url, signal, retries = 3) {
    let lastErr;
    for (let attempt = 1; attempt <= retries; attempt++) {
      try {
        const res = await fetch(url, {
          credentials: 'include',
          signal,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const blob = await res.blob();
        if (!blob || blob.size < 256) {
          throw new Error('Image response was empty or too small');
        }
        return blob;
      } catch (err) {
        if (err?.name === 'AbortError') throw err;
        lastErr = err;
        if (attempt < retries) {
          await sleep(400 * attempt, signal);
        }
      }
    }
    throw lastErr || new Error(`Failed to fetch image: ${url}`);
  }

  async function fetchCoverAsDataUrl(coverUrl, signal) {
    if (!coverUrl) return '';
    try {
      const blob = await fetchImageBlob(coverUrl, signal, 2);
      // Resize cover if > 300 KB so ReadMe accepts it under MAX_COVER_BYTES (350 KB)
      if (blob.size <= 300 * 1024) {
        return await blobToDataUrl(blob);
      }
      const bitmap = await createImageBitmap(blob);
      try {
        const maxW = 500;
        const scale = Math.min(1, maxW / bitmap.width);
        const w = Math.max(1, Math.round(bitmap.width * scale));
        const h = Math.max(1, Math.round(bitmap.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(bitmap, 0, 0, w, h);
        return canvas.toDataURL('image/jpeg', 0.82);
      } finally {
        bitmap.close();
      }
    } catch {
      return '';
    }
  }

  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('Failed to read blob as data URL'));
      reader.readAsDataURL(blob);
    });
  }

  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const dataUrl = String(reader.result || '');
        const idx = dataUrl.indexOf(',');
        resolve(idx >= 0 ? dataUrl.slice(idx + 1) : dataUrl);
      };
      reader.onerror = () => reject(new Error('Failed to encode blob as base64'));
      reader.readAsDataURL(blob);
    });
  }

  async function triggerDownloadBlob(blob, filename) {
    const objectUrl = URL.createObjectURL(blob);
    try {
      const res = await chrome.runtime.sendMessage({
        type: 'DOWNLOAD_FILE',
        url: objectUrl,
        filename,
        conflictAction: 'uniquify',
        saveAs: false,
      });
      if (!res?.ok) {
        throw new Error(res?.error || 'Download failed.');
      }
    } finally {
      // Give Chrome a moment to start reading the blob URL before revoking
      setTimeout(() => URL.revokeObjectURL(objectUrl), 15000);
    }
  }

  async function scrapeChapterPages({
    parser,
    chapter,
    convertToPng,
    signal,
    onPageProgress,
  }) {
    const imageUrls = await parser.fetchChapterImages(chapter.url, signal);
    const pages = [];
    let totalBytes = 0;

    for (let i = 0; i < imageUrls.length; i++) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      onPageProgress?.(i + 1, imageUrls.length);

      let blob = await fetchImageBlob(imageUrls[i], signal, 3);
      let ext = extFromBlobAndUrl(blob, imageUrls[i]);

      if (convertToPng && ext !== 'png') {
        blob = await convertBlobToPng(blob);
        ext = 'png';
      }

      totalBytes += blob.size;
      pages.push({
        name: `${pad(i + 1, 3)}.${ext}`,
        blob,
      });
    }

    return {
      folderName: sanitizePathSegment(chapter.title, 'Chapter'),
      pages,
      totalBytes,
    };
  }

  async function packChaptersToCbzBlob(scrapedChapters) {
    const zip = new window.JSZip();
    for (const ch of scrapedChapters) {
      const folder = zip.folder(ch.folderName);
      for (const page of ch.pages) {
        folder.file(page.name, page.blob, { compression: 'STORE' });
      }
    }
    return zip.generateAsync({ type: 'blob', compression: 'STORE' });
  }

  async function uploadBatchToReadMe({
    readMeUrl,
    bookId,
    fileName,
    cbzBlob,
    meta,
  }) {
    const fileBase64 = await blobToBase64(cbzBlob);
    const res = await chrome.runtime.sendMessage({
      type: 'README_BRIDGE_REQUEST',
      baseUrl: readMeUrl,
      action: 'UPLOAD_BATCH',
      payload: {
        bookId: bookId || '',
        fileName,
        mimeType: 'application/zip',
        fileBase64,
        meta,
      },
    });
    if (!res?.ok) {
      throw new Error(res?.error || 'Failed to upload batch to ReadMe.');
    }
    return res.data || {};
  }

  /**
   * Main workflow runner for:
   * - mode === 'upload': scrapes chapters, packs into <= maxBatchBytes CBZ batches, uploads directly to ReadMe tab
   * - mode === 'cbz': scrapes chapters, packs into CBZ archive(s) (split if > 150 MB), downloads locally
   * - mode === 'pngs': scrapes chapters, converts every page to PNG, downloads into <series>/<chapter>/001.png
   */
  function normalizeTitleKey(title) {
    return String(title || '')
      .toLowerCase()
      .replace(/[^a-z0-9. ]/g, ' ')
      .replace(/(^|\s)0+(\d)/g, '$1$2')
      .replace(/\s+/g, ' ')
      .trim();
  }

  async function runScrapeJob({
    mode,
    parser,
    chapters: rawChapters,
    meta,
    options,
    signal,
    onProgress,
    onChapterState,
    onLog,
  }) {
    // Deduplicate selected chapters by exact normalized title (1-to-1)
    const seenTitleKeys = new Set();
    const chapters = [];
    let dupesSkipped = 0;
    for (const ch of rawChapters || []) {
      const key = normalizeTitleKey(ch.title) || ch.url;
      if (seenTitleKeys.has(key)) {
        dupesSkipped++;
        continue;
      }
      seenTitleKeys.add(key);
      chapters.push(ch);
    }
    if (dupesSkipped > 0) {
      onLog?.(`Skipped ${dupesSkipped} duplicate chapter(s) from selection.`, 'warn');
    }

    const totalChapters = chapters.length;
    if (totalChapters === 0) {
      throw new Error('No chapters selected.');
    }

    const convertToPng = mode === 'pngs' ? true : Boolean(options.convertToPng);
    const delayMs = Math.max(0, Number(options.delayMs) || 0);
    const maxBatchBytes = Math.max(4, Number(options.maxBatchMb) || 14) * 1024 * 1024;
    const seriesFolder = sanitizePathSegment(meta.filename || meta.title, 'manga');

    let targetBookId = options.targetBookId || '';
    let coverDataUrl = '';
    if (mode === 'upload' && !targetBookId && meta.coverUrl) {
      onLog?.('Fetching cover thumbnail for ReadMe...', 'info');
      coverDataUrl = await fetchCoverAsDataUrl(meta.coverUrl, signal);
    }

    let batchChapters = [];
    let batchBytes = 0;
    let batchNumber = 0;
    let completedChapters = 0;
    let failedChapters = 0;

    const flushUploadBatch = async () => {
      if (batchChapters.length === 0) return;
      batchNumber++;
      const label = `Batch ${batchNumber} (${batchChapters.length} ch, ${(batchBytes / (1024 * 1024)).toFixed(1)} MB)`;
      onProgress?.({
        percent: Math.round((completedChapters / totalChapters) * 100),
        message: `Packing & uploading ${label} to ReadMe...`,
      });
      onLog?.(`Uploading ${label} to ReadMe...`, 'info');

      const cbzBlob = await packChaptersToCbzBlob(batchChapters);
      const fileName = `${seriesFolder}_batch_${pad(batchNumber, 3)}.cbz`;

      const result = await uploadBatchToReadMe({
        readMeUrl: options.readMeUrl,
        bookId: targetBookId,
        fileName,
        cbzBlob,
        meta: {
          title: meta.title,
          author: meta.author,
          synopsis: meta.synopsis,
          contentType: meta.contentType === 'auto' ? 'manga' : meta.contentType,
          status: 'plan_to_read',
          tags: meta.tags,
          coverDataUrl: batchNumber === 1 ? coverDataUrl : undefined,
        },
      });

      if (result.bookId && !targetBookId) {
        targetBookId = result.bookId;
      }

      onLog?.(
        `Uploaded ${label} -> +${result.addedCount ?? batchChapters.length} added, ${result.skippedCount ?? 0} skipped (total: ${result.totalChapters ?? '?'}).`,
        'success'
      );
      batchChapters = [];
      batchBytes = 0;
    };

    const flushCbzDownload = async (isFinal = false) => {
      if (batchChapters.length === 0) return;
      batchNumber++;
      const suffix = !isFinal || batchNumber > 1 ? `_part${pad(batchNumber, 2)}` : '';
      const fileName = `${seriesFolder}${suffix}.cbz`;
      onProgress?.({
        percent: Math.round((completedChapters / totalChapters) * 100),
        message: `Packing ${fileName}...`,
      });
      const cbzBlob = await packChaptersToCbzBlob(batchChapters);
      await triggerDownloadBlob(cbzBlob, fileName);
      onLog?.(`Downloaded ${fileName} (${batchChapters.length} chapters).`, 'success');
      batchChapters = [];
      batchBytes = 0;
    };

    const localMaxCbzBytes = 150 * 1024 * 1024;

    for (let idx = 0; idx < totalChapters; idx++) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

      const chapter = chapters[idx];
      onChapterState?.(chapter.url, 'scraping', 'Scraping...');
      onProgress?.({
        percent: Math.round((idx / totalChapters) * 100),
        message: `Chapter ${idx + 1}/${totalChapters}: ${chapter.title}`,
      });

      try {
        const scraped = await scrapeChapterPages({
          parser,
          chapter,
          convertToPng,
          signal,
          onPageProgress: (pageIdx, pageTotal) => {
            const chFrac = (idx + pageIdx / Math.max(1, pageTotal)) / totalChapters;
            onProgress?.({
              percent: Math.min(99, Math.round(chFrac * 100)),
              message: `Ch ${idx + 1}/${totalChapters} (${chapter.title}) — Page ${pageIdx}/${pageTotal}`,
            });
          },
        });

        if (mode === 'pngs') {
          for (const page of scraped.pages) {
            if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
            const relPath = `${seriesFolder}/${scraped.folderName}/${page.name}`;
            await triggerDownloadBlob(page.blob, relPath);
          }
          onLog?.(`Saved ${scraped.pages.length} PNGs for "${chapter.title}".`, 'success');
        } else if (mode === 'upload') {
          // Flush current batch BEFORE adding this chapter if adding it would exceed maxBatchBytes
          if (batchChapters.length > 0 && batchBytes + scraped.totalBytes > maxBatchBytes) {
            await flushUploadBatch();
          }
          batchChapters.push(scraped);
          batchBytes += scraped.totalBytes;
          // If this single chapter alone >= maxBatchBytes, flush immediately
          if (batchBytes >= maxBatchBytes) {
            await flushUploadBatch();
          }
        } else if (mode === 'cbz') {
          if (batchChapters.length > 0 && batchBytes + scraped.totalBytes > localMaxCbzBytes) {
            await flushCbzDownload(false);
          }
          batchChapters.push(scraped);
          batchBytes += scraped.totalBytes;
        }

        completedChapters++;
        onChapterState?.(chapter.url, 'done', `${scraped.pages.length}p`);
      } catch (err) {
        if (err?.name === 'AbortError') {
          onChapterState?.(chapter.url, 'idle', 'Stopped');
          throw err;
        }
        failedChapters++;
        onChapterState?.(chapter.url, 'error', 'Failed');
        onLog?.(`Error on "${chapter.title}": ${err?.message || err}`, 'error');
      }

      if (idx < totalChapters - 1 && delayMs > 0) {
        await sleep(delayMs, signal);
      }
    }

    // Flush any remaining chapters in the last batch
    if (mode === 'upload') {
      await flushUploadBatch();
    } else if (mode === 'cbz') {
      await flushCbzDownload(true);
    }

    onProgress?.({
      percent: 100,
      message: `Done! ${completedChapters}/${totalChapters} chapters processed${failedChapters ? ` (${failedChapters} failed)` : ''}.`,
    });

    return {
      completedChapters,
      failedChapters,
      bookId: targetBookId,
    };
  }

  window.ReadMeScraper = {
    runScrapeJob,
    sanitizePathSegment,
  };
})();
