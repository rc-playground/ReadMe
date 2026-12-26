// Scraper engine:
// - Images (Manga / Manhwa): fetches pages, optional PNG conversion, packs CBZ batches or loose PNG folders
// - Text (Web Novels / Ebooks): fetches chapter prose, packs standards-compliant EPUB 3.0/2.0 archives
// - Direct Upload: batches CBZ or EPUB archives straight to your signed-in ReadMe tab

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

  function normalizeTitleKey(title) {
    return String(title || '')
      .toLowerCase()
      .replace(/[^a-z0-9. ]/g, ' ')
      .replace(/(^|\s)0+(\d)/g, '$1$2')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function pad(num, width = 3) {
    return String(num).padStart(width, '0');
  }

  function escapeXml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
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

  function mimeFromExt(ext) {
    if (ext === 'png') return 'image/png';
    if (ext === 'webp') return 'image/webp';
    if (ext === 'gif') return 'image/gif';
    return 'image/jpeg';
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

  async function fetchCoverResources(coverUrl, signal) {
    if (!coverUrl) return { coverBlob: null, coverExt: 'jpg', coverDataUrl: '' };
    try {
      const blob = await fetchImageBlob(coverUrl, signal, 2);
      const ext = extFromBlobAndUrl(blob, coverUrl);
      let coverDataUrl = '';
      if (blob.size <= 300 * 1024) {
        coverDataUrl = await blobToDataUrl(blob);
      } else {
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
          coverDataUrl = canvas.toDataURL('image/jpeg', 0.82);
        } finally {
          bitmap.close();
        }
      }
      return { coverBlob: blob, coverExt: ext, coverDataUrl };
    } catch {
      return { coverBlob: null, coverExt: 'jpg', coverDataUrl: '' };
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
      setTimeout(() => URL.revokeObjectURL(objectUrl), 15000);
    }
  }

  // =========================================================================
  // Image Scraping & CBZ Packing
  // =========================================================================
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

  // =========================================================================
  // Text Scraping & EPUB 3.0 / 2.0 Packing
  // =========================================================================
  async function scrapeChapterTextWithRetries({ parser, chapter, signal, retries = 3 }) {
    let lastErr;
    for (let attempt = 1; attempt <= retries; attempt++) {
      try {
        const res = await parser.fetchChapterText(chapter.url, signal);
        const textBytes = res.paragraphs.reduce((acc, p) => acc + p.length * 2, 0);
        return {
          title: chapter.title,
          paragraphs: res.paragraphs,
          wordCount: res.wordCount,
          totalBytes: textBytes,
        };
      } catch (err) {
        if (err?.name === 'AbortError') throw err;
        lastErr = err;
        if (attempt < retries) {
          await sleep(500 * attempt, signal);
        }
      }
    }
    throw lastErr || new Error(`Failed to scrape text for "${chapter.title}"`);
  }

  async function packChaptersToEpubBlob({ scrapedChapters, meta, coverBlob, coverExt }) {
    const zip = new window.JSZip();
    const bookUid = `urn:uuid:readme-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const modifiedIso = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
    const title = meta.title || 'Untitled Web Novel';
    const author = meta.author || 'Unknown Author';
    const language = meta.language || 'en';
    const synopsis = meta.synopsis || '';
    const tags = Array.isArray(meta.tags) ? meta.tags : [];

    // 1. mimetype MUST be first & uncompressed per EPUB spec
    zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });

    // 2. META-INF/container.xml
    zip.file(
      'META-INF/container.xml',
      `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`
    );

    // 3. OEBPS/style.css
    zip.file(
      'OEBPS/style.css',
      `body { font-family: Georgia, "Times New Roman", serif; line-height: 1.65; margin: 1.2em; }
h1 { font-size: 1.4em; margin-bottom: 1em; text-align: center; }
p { margin: 0 0 0.9em 0; text-indent: 0; }`
    );

    const manifestItems = [
      `<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>`,
      `<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>`,
      `<item id="style" href="style.css" media-type="text/css"/>`,
    ];
    const spineItems = [];
    const navLinks = [];
    const ncxPoints = [];

    // 4. Optional Cover Image
    let coverMetaTag = '';
    if (coverBlob) {
      const safeExt = coverExt || 'jpg';
      const coverHref = `cover.${safeExt}`;
      const coverMime = mimeFromExt(safeExt);
      zip.file(`OEBPS/${coverHref}`, coverBlob, { compression: 'STORE' });
      manifestItems.push(
        `<item id="cover-image" href="${coverHref}" media-type="${coverMime}" properties="cover-image"/>`
      );
      coverMetaTag = `    <meta name="cover" content="cover-image"/>\n`;
    }

    // 5. Chapter XHTML files
    scrapedChapters.forEach((ch, idx) => {
      const chId = `ch-${pad(idx + 1, 4)}`;
      const href = `${chId}.xhtml`;
      const escapedTitle = escapeXml(ch.title);
      const bodyHtml = ch.paragraphs
        .map((p) => `  <p>${escapeXml(p)}</p>`)
        .join('\n');

      const xhtml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="${escapeXml(language)}" lang="${escapeXml(language)}">
<head>
  <meta charset="UTF-8"/>
  <title>${escapedTitle}</title>
  <link rel="stylesheet" type="text/css" href="style.css"/>
</head>
<body>
  <h1>${escapedTitle}</h1>
${bodyHtml}
</body>
</html>`;

      zip.file(`OEBPS/${href}`, xhtml);
      manifestItems.push(`<item id="${chId}" href="${href}" media-type="application/xhtml+xml"/>`);
      spineItems.push(`<itemref idref="${chId}"/>`);
      navLinks.push(`      <li><a href="${href}">${escapedTitle}</a></li>`);
      ncxPoints.push(`    <navPoint id="navPoint-${idx + 1}" playOrder="${idx + 1}">
      <navLabel><text>${escapedTitle}</text></navLabel>
      <content src="${href}"/>
    </navPoint>`);
    });

    // 6. OEBPS/nav.xhtml (EPUB 3 TOC)
    zip.file(
      'OEBPS/nav.xhtml',
      `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${escapeXml(language)}" lang="${escapeXml(language)}">
<head>
  <meta charset="UTF-8"/>
  <title>Table of Contents</title>
</head>
<body>
  <nav epub:type="toc" id="toc">
    <h1>Table of Contents</h1>
    <ol>
${navLinks.join('\n')}
    </ol>
  </nav>
</body>
</html>`
    );

    // 7. OEBPS/toc.ncx (EPUB 2 TOC)
    zip.file(
      'OEBPS/toc.ncx',
      `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head>
    <meta name="dtb:uid" content="${escapeXml(bookUid)}"/>
    <meta name="dtb:depth" content="1"/>
    <meta name="dtb:totalPageCount" content="0"/>
    <meta name="dtb:maxPageNumber" content="0"/>
  </head>
  <docTitle><text>${escapeXml(title)}</text></docTitle>
  <navMap>
${ncxPoints.join('\n')}
  </navMap>
</ncx>`
    );

    // 8. OEBPS/content.opf
    const subjectTags = tags
      .map((t) => `    <dc:subject>${escapeXml(t)}</dc:subject>`)
      .join('\n');
    const descTag = synopsis
      ? `    <dc:description>${escapeXml(synopsis)}</dc:description>\n`
      : '';

    zip.file(
      'OEBPS/content.opf',
      `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="pub-id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="pub-id">${escapeXml(bookUid)}</dc:identifier>
    <dc:title>${escapeXml(title)}</dc:title>
    <dc:creator>${escapeXml(author)}</dc:creator>
    <dc:language>${escapeXml(language)}</dc:language>
${descTag}${subjectTags ? subjectTags + '\n' : ''}    <meta property="dcterms:modified">${modifiedIso}</meta>
${coverMetaTag}  </metadata>
  <manifest>
    ${manifestItems.join('\n    ')}
  </manifest>
  <spine toc="ncx">
    ${spineItems.join('\n    ')}
  </spine>
</package>`
    );

    return zip.generateAsync({
      type: 'blob',
      mimeType: 'application/epub+zip',
      compression: 'DEFLATE',
      compressionOptions: { level: 6 },
    });
  }

  // =========================================================================
  // ReadMe Upload Helper
  // =========================================================================
  async function uploadBatchToReadMe({
    readMeUrl,
    bookId,
    fileName,
    mimeType,
    archiveBlob,
    meta,
  }) {
    const fileBase64 = await blobToBase64(archiveBlob);
    const res = await chrome.runtime.sendMessage({
      type: 'README_BRIDGE_REQUEST',
      baseUrl: readMeUrl,
      action: 'UPLOAD_BATCH',
      payload: {
        bookId: bookId || '',
        fileName,
        mimeType,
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
   * Main workflow runner:
   * - Images: mode 'upload' (CBZ batches to ReadMe), 'cbz' (local CBZ), 'pngs' (loose PNG folders)
   * - Text:   mode 'upload' (EPUB batches to ReadMe), 'epub' (local EPUB download)
   */
  async function runScrapeJob({
    mode,
    mediaType,
    parser,
    chapters: rawChapters,
    meta,
    options,
    signal,
    onProgress,
    onChapterState,
    onLog,
  }) {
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

    const effectiveMediaType =
      mode === 'epub' ? 'text' : mediaType || parser?.mediaType || 'images';
    const convertToPng = mode === 'pngs' ? true : Boolean(options.convertToPng);
    const delayMs = Math.max(0, Number(options.delayMs) || 0);
    const maxBatchBytes = Math.max(4, Number(options.maxBatchMb) || 14) * 1024 * 1024;
    const seriesFolder = sanitizePathSegment(meta.filename || meta.title, 'series');

    let targetBookId = options.targetBookId || '';
    let coverBlob = null;
    let coverExt = 'jpg';
    let coverDataUrl = '';

    if (meta.coverUrl && (mode === 'epub' || (mode === 'upload' && !targetBookId))) {
      onLog?.('Fetching cover image...', 'info');
      const cov = await fetchCoverResources(meta.coverUrl, signal);
      coverBlob = cov.coverBlob;
      coverExt = cov.coverExt;
      coverDataUrl = cov.coverDataUrl;
    }

    let batchChapters = [];
    let batchBytes = 0;
    let batchNumber = 0;
    let completedChapters = 0;
    let failedChapters = 0;

    const flushUploadBatch = async () => {
      if (batchChapters.length === 0) return;
      batchNumber++;
      const isText = effectiveMediaType === 'text';
      const label = `Batch ${batchNumber} (${batchChapters.length} ch${isText ? ', EPUB' : `, ${(batchBytes / (1024 * 1024)).toFixed(1)} MB CBZ`})`;

      onProgress?.({
        percent: Math.round((completedChapters / totalChapters) * 100),
        message: `Packing & uploading ${label} to ReadMe...`,
      });
      onLog?.(`Uploading ${label} to ReadMe...`, 'info');

      const archiveBlob = isText
        ? await packChaptersToEpubBlob({
            scrapedChapters: batchChapters,
            meta,
            coverBlob: batchNumber === 1 ? coverBlob : null,
            coverExt,
          })
        : await packChaptersToCbzBlob(batchChapters);

      const ext = isText ? 'epub' : 'cbz';
      const mimeType = isText ? 'application/epub+zip' : 'application/zip';
      const fileName = `${seriesFolder}_batch_${pad(batchNumber, 3)}.${ext}`;

      const resolvedContentType = isText
        ? meta.contentType === 'ebook'
          ? 'ebook'
          : 'webnovel'
        : meta.contentType === 'webtoon'
          ? 'webtoon'
          : 'manga';

      const result = await uploadBatchToReadMe({
        readMeUrl: options.readMeUrl,
        bookId: targetBookId,
        fileName,
        mimeType,
        archiveBlob,
        meta: {
          title: meta.title,
          author: meta.author,
          synopsis: meta.synopsis,
          contentType: resolvedContentType,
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

    const flushEpubDownload = async () => {
      if (batchChapters.length === 0) return;
      const fileName = `${seriesFolder}.epub`;
      onProgress?.({
        percent: 98,
        message: `Packing ${fileName} (${batchChapters.length} chapters)...`,
      });
      const epubBlob = await packChaptersToEpubBlob({
        scrapedChapters: batchChapters,
        meta,
        coverBlob,
        coverExt,
      });
      await triggerDownloadBlob(epubBlob, fileName);
      onLog?.(`Downloaded ${fileName} (${batchChapters.length} chapters).`, 'success');
      batchChapters = [];
      batchBytes = 0;
    };

    const localMaxCbzBytes = 150 * 1024 * 1024;
    const textBatchChapterLimit = 100;

    for (let idx = 0; idx < totalChapters; idx++) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

      const chapter = chapters[idx];
      onChapterState?.(chapter.url, 'scraping', 'Scraping...');
      onProgress?.({
        percent: Math.round((idx / totalChapters) * 100),
        message: `Chapter ${idx + 1}/${totalChapters}: ${chapter.title}`,
      });

      try {
        if (effectiveMediaType === 'text') {
          const scrapedText = await scrapeChapterTextWithRetries({
            parser,
            chapter,
            signal,
          });

          if (mode === 'upload') {
            if (
              batchChapters.length > 0 &&
              (batchChapters.length >= textBatchChapterLimit ||
                batchBytes + scrapedText.totalBytes > maxBatchBytes)
            ) {
              await flushUploadBatch();
            }
            batchChapters.push(scrapedText);
            batchBytes += scrapedText.totalBytes;
          } else {
            batchChapters.push(scrapedText);
            batchBytes += scrapedText.totalBytes;
          }

          completedChapters++;
          onChapterState?.(chapter.url, 'done', `${scrapedText.wordCount}w`);
        } else {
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
            if (batchChapters.length > 0 && batchBytes + scraped.totalBytes > maxBatchBytes) {
              await flushUploadBatch();
            }
            batchChapters.push(scraped);
            batchBytes += scraped.totalBytes;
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
        }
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

    if (mode === 'upload') {
      await flushUploadBatch();
    } else if (mode === 'cbz') {
      await flushCbzDownload(true);
    } else if (mode === 'epub') {
      await flushEpubDownload();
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
    packChaptersToEpubBlob,
    sanitizePathSegment,
  };
})();
