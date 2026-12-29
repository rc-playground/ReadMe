import crypto from 'node:crypto';
import path from 'node:path';
import JSZip from 'jszip';
import { XMLParser } from 'fast-xml-parser';
import * as cheerio from 'cheerio';

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  textNodeName: '#text',
  trimValues: true,
});

const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif']);
const TEXT_EXTS = new Set(['.txt', '.md', '.html', '.xhtml', '.htm']);
export const SUPPORTED_UPLOAD_EXTS = new Set([
  '.epub',
  '.txt',
  '.md',
  '.html',
  '.xhtml',
  '.htm',
  '.zip',
  '.cbz',
]);

const MAX_COVER_BYTES = 350 * 1024;
// Chapters live in Google Drive (not limited by Firestore's 1 MiB doc cap)
const MAX_DRIVE_CHAPTER_BYTES = 45 * 1024 * 1024;

function sha256(input) {
  return crypto.createHash('sha256').update(input).digest('hex');
}

function mimeFromExt(filename) {
  const ext = path.extname(filename).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  return 'image/jpeg';
}

function naturalSort(a, b) {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

/**
 * Lightweight zero-dependency PNG/JPEG/WebP dimension reader for Manga vs. Webtoon auto-detection.
 */
function getImageDimensions(buf) {
  if (!buf || buf.length < 24) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A, IHDR width at 16..19, height at 20..23
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    if (width > 0 && height > 0) return { width, height };
  }

  // WebP: RIFF....WEBP
  if (
    buf.toString('ascii', 0, 4) === 'RIFF' &&
    buf.toString('ascii', 8, 12) === 'WEBP' &&
    buf.length >= 30
  ) {
    const chunk = buf.toString('ascii', 12, 16);
    if (chunk === 'VP8X') {
      const width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
      const height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
      return { width, height };
    }
    if (chunk === 'VP8 ' && buf[23] === 0x9d && buf[24] === 0x01 && buf[25] === 0x2a) {
      const width = buf.readUInt16LE(26) & 0x3fff;
      const height = buf.readUInt16LE(28) & 0x3fff;
      return { width, height };
    }
    if (chunk === 'VP8L' && buf[20] === 0x2f) {
      const bits = buf.readUInt32LE(21);
      const width = (bits & 0x3fff) + 1;
      const height = ((bits >> 14) & 0x3fff) + 1;
      return { width, height };
    }
  }

  // JPEG: FF D8
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < buf.length) {
      if (buf[offset] !== 0xff) {
        offset++;
        continue;
      }
      const marker = buf[offset + 1];
      offset += 2;
      if (marker === 0xd8 || marker === 0xd9 || marker === 0x01) continue;
      if (offset + 2 > buf.length) break;
      const segLen = buf.readUInt16BE(offset);
      if (
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)
      ) {
        if (offset + 7 <= buf.length) {
          const height = buf.readUInt16BE(offset + 3);
          const width = buf.readUInt16BE(offset + 5);
          if (width > 0 && height > 0) return { width, height };
        }
        break;
      }
      offset += segLen;
    }
  }

  return null;
}

function detectImageFormatType(sampleBuffers) {
  const ratios = [];
  for (const buf of sampleBuffers.slice(0, 8)) {
    const dim = getImageDimensions(buf);
    if (dim && dim.width > 0) {
      ratios.push(dim.height / dim.width);
    }
  }
  if (ratios.length === 0) return 'manga';
  const avgRatio = ratios.reduce((a, b) => a + b, 0) / ratios.length;
  // Standard manga pages are ~1.4-1.55 aspect ratio; webtoon vertical strips are >= 1.85
  return avgRatio >= 1.85 ? 'webtoon' : 'manga';
}

function cleanText(raw) {
  return raw
    .replace(/\u00a0/g, ' ')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function countWords(text) {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

function estimateReadTime(wordCount, isImage = false, pageCount = 0) {
  if (isImage) {
    return Math.max(1, Math.round(pageCount * 0.4));
  }
  return Math.max(1, Math.round(wordCount / 230));
}

function normalizeChapterTitle(title) {
  return String(title || '')
    .toLowerCase()
    .replace(/(\d+)\.(\d+)/g, '$1.$2')
    .replace(/[^a-z0-9. ]/g, ' ')
    .replace(/(^|\s)0+(\d)/g, '$1$2')
    .replace(/\s+/g, ' ')
    .trim();
}

function makeContentHash(title, content) {
  const normTitle = normalizeChapterTitle(title);
  const normalizedContent = String(content || '').replace(/\s+/g, ' ').trim();
  return sha256(`${normTitle}::${sha256(normalizedContent)}`);
}

function makeImageContentHash(pages) {
  const hash = crypto.createHash('sha256');
  hash.update(`images:${pages.length}:`);
  for (const page of pages) {
    hash.update(String(page.length));
    hash.update(':');
    hash.update(page);
    hash.update('|');
  }
  return hash.digest('hex');
}

function extractTextFromHtml(html) {
  const $ = cheerio.load(html);
  $('script, style, nav, svg, noscript, iframe, head').remove();

  const heading =
    $('h1').first().text().trim() ||
    $('h2').first().text().trim() ||
    $('h3').first().text().trim() ||
    '';

  const blocks = [];
  const body = $('body').length ? $('body') : $.root();
  body.find('br').replaceWith('\n');

  const blockEls = body.find('p, h1, h2, h3, h4, blockquote, li, pre');
  if (blockEls.length > 0) {
    blockEls.each((_, el) => {
      if ($(el).find('p, blockquote, li').length > 0) return;
      const text = cleanText($(el).text());
      if (text) blocks.push(text);
    });
  } else {
    body.find('div').each((_, el) => {
      if ($(el).children('div, p').length > 0) return;
      const text = cleanText($(el).text());
      if (text) blocks.push(text);
    });
  }

  let content = blocks.join('\n\n');
  if (!content) {
    content = cleanText(body.text());
  }

  return { heading: cleanText(heading), content: cleanText(content) };
}

function toArray(val) {
  if (!val) return [];
  return Array.isArray(val) ? val : [val];
}

function extractTextValue(node) {
  if (!node) return '';
  if (typeof node === 'string') return node.trim();
  if (typeof node === 'number') return String(node);
  if (typeof node === 'object' && '#text' in node) return String(node['#text']).trim();
  return '';
}

function resolveZipPath(baseDir, href) {
  const cleanHref = decodeURIComponent(String(href || '').split('#')[0]);
  if (!baseDir || baseDir === '.') return cleanHref.replace(/^\/+/, '');
  return path.posix.normalize(path.posix.join(baseDir, cleanHref)).replace(/^\/+/, '');
}

async function parseEpubBuffer(buffer, originalName) {
  const zip = await JSZip.loadAsync(buffer);
  const fallbackTitle = path.basename(originalName, path.extname(originalName)).replace(/[_-]+/g, ' ').trim();

  let opfPath = '';
  const containerFile = zip.file('META-INF/container.xml');
  if (containerFile) {
    const containerXml = await containerFile.async('string');
    const containerObj = xmlParser.parse(containerXml);
    const rootfiles = toArray(containerObj?.container?.rootfiles?.rootfile);
    opfPath = rootfiles[0]?.['@_full-path'] || '';
  }

  if (!opfPath) {
    const opfEntry = Object.keys(zip.files).find((f) => f.toLowerCase().endsWith('.opf'));
    if (!opfEntry) throw new Error('Invalid EPUB: could not locate .opf package file.');
    opfPath = opfEntry;
  }

  const opfFile = zip.file(opfPath);
  if (!opfFile) throw new Error(`Invalid EPUB: missing ${opfPath}`);

  const opfDir = path.posix.dirname(opfPath);
  const opfXml = await opfFile.async('string');
  const opfObj = xmlParser.parse(opfXml);
  const pkg = opfObj.package || opfObj['opf:package'] || {};
  const metadata = pkg.metadata || pkg['opf:metadata'] || {};
  const manifestItems = toArray(pkg.manifest?.item || pkg['opf:manifest']?.['opf:item']);
  const spineItems = toArray(pkg.spine?.itemref || pkg['opf:spine']?.['opf:itemref']);

  const manifestById = new Map();
  for (const item of manifestItems) {
    if (item?.['@_id']) {
      manifestById.set(item['@_id'], {
        id: item['@_id'],
        href: item['@_href'] || '',
        mediaType: item['@_media-type'] || '',
        properties: item['@_properties'] || '',
      });
    }
  }

  const titleNodes = toArray(metadata['dc:title'] || metadata.title);
  const title = extractTextValue(titleNodes[0]) || fallbackTitle || 'Untitled Book';

  const creatorNodes = toArray(metadata['dc:creator'] || metadata.creator);
  const author = extractTextValue(creatorNodes[0]) || 'Unknown Author';

  const descNodes = toArray(metadata['dc:description'] || metadata.description);
  const rawDesc = extractTextValue(descNodes[0]);
  const synopsis = rawDesc ? cleanText(cheerio.load(rawDesc).text()).slice(0, 4800) : '';

  const subjectNodes = toArray(metadata['dc:subject'] || metadata.subject);
  const tags = Array.from(
    new Set(
      subjectNodes
        .flatMap((n) => extractTextValue(n).split(/[,;|]+/))
        .map((t) => t.trim())
        .filter(Boolean)
    )
  ).slice(0, 12);

  let coverDataUrl = '';
  let coverBuffer = null;
  let coverMime = 'image/jpeg';

  let coverItem = manifestItems.find((it) => String(it['@_properties'] || '').includes('cover-image'));
  if (!coverItem) {
    const metas = toArray(metadata.meta);
    const coverMeta = metas.find((m) => m?.['@_name'] === 'cover');
    if (coverMeta?.['@_content']) {
      const found = manifestById.get(coverMeta['@_content']);
      if (found && found.mediaType.startsWith('image/')) {
        coverItem = { '@_href': found.href, '@_media-type': found.mediaType };
      }
    }
  }
  if (!coverItem) {
    coverItem = manifestItems.find(
      (it) =>
        String(it['@_media-type'] || '').startsWith('image/') &&
        (String(it['@_id'] || '').toLowerCase().includes('cover') ||
          String(it['@_href'] || '').toLowerCase().includes('cover'))
    );
  }
  if (coverItem?.['@_href']) {
    const coverPath = resolveZipPath(opfDir, coverItem['@_href']);
    const coverZipEntry = zip.file(coverPath);
    if (coverZipEntry) {
      coverBuffer = await coverZipEntry.async('nodebuffer');
      coverMime = coverItem['@_media-type'] || mimeFromExt(coverPath);
      if (coverBuffer.length <= MAX_COVER_BYTES) {
        coverDataUrl = `data:${coverMime};base64,${coverBuffer.toString('base64')}`;
      }
    }
  }

  // Parse TOC
  const tocTitlesByPath = new Map();
  const navItem = manifestItems.find((it) => String(it['@_properties'] || '').includes('nav'));
  if (navItem?.['@_href']) {
    const navPath = resolveZipPath(opfDir, navItem['@_href']);
    const navDir = path.posix.dirname(navPath);
    const navFile = zip.file(navPath);
    if (navFile) {
      const navHtml = await navFile.async('string');
      const $nav = cheerio.load(navHtml);
      $nav('nav a[href], ol a[href]').each((_, a) => {
        const href = $nav(a).attr('href');
        const label = cleanText($nav(a).text());
        if (href && label) {
          const resolved = resolveZipPath(navDir, href);
          if (!tocTitlesByPath.has(resolved)) {
            tocTitlesByPath.set(resolved, label);
          }
        }
      });
    }
  }

  const ncxItem = manifestItems.find(
    (it) => it['@_media-type'] === 'application/x-dtbncx+xml' || String(it['@_href'] || '').endsWith('.ncx')
  );
  if (ncxItem?.['@_href']) {
    const ncxPath = resolveZipPath(opfDir, ncxItem['@_href']);
    const ncxDir = path.posix.dirname(ncxPath);
    const ncxFile = zip.file(ncxPath);
    if (ncxFile) {
      const ncxXml = await ncxFile.async('string');
      const ncxObj = xmlParser.parse(ncxXml);
      const walkNavPoints = (points) => {
        for (const pt of toArray(points)) {
          const label = extractTextValue(pt?.navLabel?.text);
          const src = pt?.content?.['@_src'];
          if (label && src) {
            const resolved = resolveZipPath(ncxDir, src);
            if (!tocTitlesByPath.has(resolved)) {
              tocTitlesByPath.set(resolved, cleanText(label));
            }
          }
          if (pt?.navPoint) walkNavPoints(pt.navPoint);
        }
      };
      walkNavPoints(ncxObj?.ncx?.navMap?.navPoint);
    }
  }

  const chapters = [];
  for (const itemref of spineItems) {
    const idref = itemref?.['@_idref'];
    if (!idref) continue;
    const item = manifestById.get(idref);
    if (!item || !item.href) continue;
    if (String(item.properties).includes('nav')) continue;

    const fullPath = resolveZipPath(opfDir, item.href);
    const entry = zip.file(fullPath);
    if (!entry) continue;

    const html = await entry.async('string');
    const { heading, content } = extractTextFromHtml(html);
    if (!content || content.length < 20) continue;

    const tocTitle = tocTitlesByPath.get(fullPath) || '';
    const chapterTitle = (tocTitle || heading || `Chapter ${chapters.length + 1}`).slice(0, 280);
    const truncatedContent = content.slice(0, MAX_DRIVE_CHAPTER_BYTES);
    const wordCount = countWords(truncatedContent);

    chapters.push({
      title: chapterTitle,
      chapterType: 'text',
      content: truncatedContent,
      pages: [],
      wordCount,
      readTimeMinutes: estimateReadTime(wordCount, false),
      contentHash: makeContentHash(chapterTitle, truncatedContent),
    });
  }

  if (chapters.length === 0) {
    throw new Error('No readable chapters were found inside this EPUB.');
  }

  const contentType = chapters.length >= 40 ? 'webnovel' : 'ebook';

  return {
    title: title.slice(0, 280),
    author: author.slice(0, 180),
    synopsis,
    contentType,
    tags,
    coverDataUrl,
    coverBuffer,
    coverMime,
    chapters,
  };
}

function splitTextIntoChapters(rawText, fallbackTitle) {
  const cleaned = cleanText(rawText);
  if (!cleaned) return [];

  const lines = cleaned.split('\n');
  const chapterHeadingRegex =
    /^(?:#{1,3}\s+)?(?:(?:chapter|ch\.?|episode|ep\.?|part|vol\.?\s*\d+\s*[-:]?\s*ch(?:apter)?\.?)\s*[\dIVXLC]+|prologue|epilogue|interlude|side\s+story|afterword)\b.*$/i;

  const headingIndices = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line.length > 0 && line.length <= 140 && chapterHeadingRegex.test(line)) {
      headingIndices.push(i);
    }
  }

  if (headingIndices.length >= 2) {
    const chapters = [];
    for (let idx = 0; idx < headingIndices.length; idx++) {
      const start = headingIndices[idx];
      const end = idx + 1 < headingIndices.length ? headingIndices[idx + 1] : lines.length;
      const title = lines[start].replace(/^#{1,3}\s+/, '').trim().slice(0, 280);
      const body = cleanText(lines.slice(start + 1, end).join('\n'));
      if (!body || body.length < 10) continue;
      const truncated = body.slice(0, MAX_DRIVE_CHAPTER_BYTES);
      const wordCount = countWords(truncated);
      chapters.push({
        title,
        chapterType: 'text',
        content: truncated,
        pages: [],
        wordCount,
        readTimeMinutes: estimateReadTime(wordCount, false),
        contentHash: makeContentHash(title, truncated),
      });
    }
    if (chapters.length > 0) return chapters;
  }

  const truncated = cleaned.slice(0, MAX_DRIVE_CHAPTER_BYTES);
  const wordCount = countWords(truncated);
  return [
    {
      title: fallbackTitle || 'Chapter 1',
      chapterType: 'text',
      content: truncated,
      pages: [],
      wordCount,
      readTimeMinutes: estimateReadTime(wordCount, false),
      contentHash: makeContentHash(fallbackTitle || 'Chapter 1', truncated),
    },
  ];
}

async function parseZipOrCbzBuffer(buffer, originalName) {
  const zip = await JSZip.loadAsync(buffer);
  const baseTitle = path.basename(originalName, path.extname(originalName)).replace(/[_-]+/g, ' ').trim();

  const entries = Object.values(zip.files).filter(
    (f) => !f.dir && !f.name.startsWith('__MACOSX/') && !path.basename(f.name).startsWith('.')
  );

  const imageEntries = entries.filter((f) => IMAGE_EXTS.has(path.extname(f.name).toLowerCase()));
  const textEntries = entries.filter((f) => TEXT_EXTS.has(path.extname(f.name).toLowerCase()));

  // Manga or Webtoon archive
  if (originalName.toLowerCase().endsWith('.cbz') || (imageEntries.length > 0 && imageEntries.length >= textEntries.length)) {
    imageEntries.sort((a, b) => naturalSort(a.name, b.name));

    const groups = new Map();
    for (const img of imageEntries) {
      const dir = path.posix.dirname(img.name);
      const key = dir === '.' ? baseTitle || 'Chapter 1' : path.posix.basename(dir);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(img);
    }

    let coverDataUrl = '';
    let coverBuffer = null;
    let coverMime = 'image/jpeg';
    const sampleBuffers = [];
    const chapters = [];
    const sortedGroupNames = Array.from(groups.keys()).sort(naturalSort);

    for (const groupName of sortedGroupNames) {
      const files = groups.get(groupName);
      let currentPages = [];
      let currentBytes = 0;
      let partIndex = 1;

      const flushChapter = (isMultiPart) => {
        if (currentPages.length === 0) return;
        const chTitle = isMultiPart ? `${groupName} (Part ${partIndex})` : groupName;
        chapters.push({
          title: chTitle.slice(0, 280),
          chapterType: 'images',
          content: '',
          pages: currentPages,
          wordCount: 0,
          readTimeMinutes: estimateReadTime(0, true, currentPages.length),
          contentHash: makeImageContentHash(currentPages),
        });
        partIndex++;
        currentPages = [];
        currentBytes = 0;
      };

      for (const file of files) {
        const buf = await file.async('nodebuffer');
        if (sampleBuffers.length < 8) sampleBuffers.push(buf);
        const mime = mimeFromExt(file.name);
        const dataUrl = `data:${mime};base64,${buf.toString('base64')}`;
        if (!coverBuffer) {
          coverBuffer = buf;
          coverMime = mime;
        }
        if (!coverDataUrl && buf.length <= MAX_COVER_BYTES) {
          coverDataUrl = dataUrl;
        }
        if (currentPages.length > 0 && currentBytes + dataUrl.length > MAX_DRIVE_CHAPTER_BYTES) {
          flushChapter(true);
        }
        if (dataUrl.length <= MAX_DRIVE_CHAPTER_BYTES) {
          currentPages.push(dataUrl);
          currentBytes += dataUrl.length;
        }
      }
      flushChapter(partIndex > 1);
    }

    if (chapters.length === 0) {
      throw new Error('No supported manga/webtoon images found in this archive.');
    }

    const detectedType = detectImageFormatType(sampleBuffers);

    return {
      title: baseTitle || (detectedType === 'webtoon' ? 'Untitled Webtoon' : 'Untitled Manga'),
      author: 'Unknown Author',
      synopsis: '',
      contentType: detectedType,
      tags: [detectedType === 'webtoon' ? 'Webtoon' : 'Manga'],
      coverDataUrl,
      coverBuffer,
      coverMime,
      chapters,
    };
  }

  // Text / HTML ZIP archive
  if (textEntries.length > 0) {
    textEntries.sort((a, b) => naturalSort(a.name, b.name));
    const chapters = [];

    for (const entry of textEntries) {
      const raw = await entry.async('string');
      const ext = path.extname(entry.name).toLowerCase();
      const fileLabel = path.basename(entry.name, ext).replace(/[_-]+/g, ' ').trim();

      if (ext === '.html' || ext === '.xhtml' || ext === '.htm') {
        const { heading, content } = extractTextFromHtml(raw);
        if (!content || content.length < 10) continue;
        const title = (heading || fileLabel || `Chapter ${chapters.length + 1}`).slice(0, 280);
        const truncated = content.slice(0, MAX_DRIVE_CHAPTER_BYTES);
        const wordCount = countWords(truncated);
        chapters.push({
          title,
          chapterType: 'text',
          content: truncated,
          pages: [],
          wordCount,
          readTimeMinutes: estimateReadTime(wordCount, false),
          contentHash: makeContentHash(title, truncated),
        });
      } else {
        const split = splitTextIntoChapters(raw, fileLabel);
        chapters.push(...split);
      }
    }

    if (chapters.length === 0) {
      throw new Error('No readable text files found in this archive.');
    }

    return {
      title: baseTitle || 'Untitled Web Novel',
      author: 'Unknown Author',
      synopsis: '',
      contentType: 'webnovel',
      tags: [],
      coverDataUrl: '',
      coverBuffer: null,
      coverMime: 'image/jpeg',
      chapters,
    };
  }

  throw new Error('Unsupported archive: expected .txt, .md, .html, or manga/webtoon images inside.');
}

export async function parseUploadedFiles(files) {
  if (!files || files.length === 0) {
    throw new Error('No files were uploaded.');
  }

  if (files.length === 1) {
    const file = files[0];
    const ext = path.extname(file.originalname).toLowerCase();

    if (ext === '.epub') {
      return parseEpubBuffer(file.buffer, file.originalname);
    }
    if (ext === '.zip' || ext === '.cbz') {
      return parseZipOrCbzBuffer(file.buffer, file.originalname);
    }
    if (ext === '.txt' || ext === '.md') {
      const baseTitle = path.basename(file.originalname, ext).replace(/[_-]+/g, ' ').trim();
      const chapters = splitTextIntoChapters(file.buffer.toString('utf8'), baseTitle);
      if (chapters.length === 0) throw new Error('The uploaded text file is empty.');
      return {
        title: baseTitle || 'Untitled Novel',
        author: 'Unknown Author',
        synopsis: '',
        contentType: 'webnovel',
        tags: [],
        coverDataUrl: '',
        coverBuffer: null,
        coverMime: 'image/jpeg',
        chapters,
      };
    }
    if (ext === '.html' || ext === '.xhtml' || ext === '.htm') {
      const baseTitle = path.basename(file.originalname, ext).replace(/[_-]+/g, ' ').trim();
      const { heading, content } = extractTextFromHtml(file.buffer.toString('utf8'));
      if (!content) throw new Error('The uploaded HTML file has no readable text.');
      const wordCount = countWords(content);
      return {
        title: baseTitle || heading || 'Untitled Novel',
        author: 'Unknown Author',
        synopsis: '',
        contentType: 'webnovel',
        tags: [],
        coverDataUrl: '',
        coverBuffer: null,
        coverMime: 'image/jpeg',
        chapters: [
          {
            title: (heading || baseTitle || 'Chapter 1').slice(0, 280),
            chapterType: 'text',
            content: content.slice(0, MAX_DRIVE_CHAPTER_BYTES),
            pages: [],
            wordCount,
            readTimeMinutes: estimateReadTime(wordCount, false),
            contentHash: makeContentHash(heading || baseTitle, content),
          },
        ],
      };
    }
    if (!IMAGE_EXTS.has(ext)) {
      throw new Error(
        `Unsupported file format "${ext}". Please upload EPUB, TXT, MD, HTML, ZIP, CBZ, or Manga images (JPG, PNG, WebP).`
      );
    }
  }

  const sorted = [...files].sort((a, b) => naturalSort(a.originalname, b.originalname));

  if (sorted.every((f) => IMAGE_EXTS.has(path.extname(f.originalname).toLowerCase()))) {
    const pages = [];
    let coverDataUrl = '';
    let coverBuffer = null;
    let coverMime = 'image/jpeg';
    let totalBytes = 0;
    const sampleBuffers = [];

    for (const img of sorted) {
      if (sampleBuffers.length < 8) sampleBuffers.push(img.buffer);
      const mime = mimeFromExt(img.originalname);
      const dataUrl = `data:${mime};base64,${img.buffer.toString('base64')}`;
      if (!coverBuffer) {
        coverBuffer = img.buffer;
        coverMime = mime;
      }
      if (!coverDataUrl && img.buffer.length <= MAX_COVER_BYTES) {
        coverDataUrl = dataUrl;
      }
      if (totalBytes + dataUrl.length <= MAX_DRIVE_CHAPTER_BYTES) {
        pages.push(dataUrl);
        totalBytes += dataUrl.length;
      }
    }

    const detectedType = detectImageFormatType(sampleBuffers);

    return {
      title: detectedType === 'webtoon' ? 'Uploaded Webtoon' : 'Uploaded Manga',
      author: 'Unknown Author',
      synopsis: '',
      contentType: detectedType,
      tags: [detectedType === 'webtoon' ? 'Webtoon' : 'Manga'],
      coverDataUrl,
      coverBuffer,
      coverMime,
      chapters: [
        {
          title: 'Chapter 1',
          chapterType: 'images',
          content: '',
          pages,
          wordCount: 0,
          readTimeMinutes: estimateReadTime(0, true, pages.length),
          contentHash: makeImageContentHash(pages),
        },
      ],
    };
  }

  const mergedChapters = [];
  let meta = null;
  for (const file of sorted) {
    const parsed = await parseUploadedFiles([file]);
    if (!meta) meta = parsed;
    mergedChapters.push(...parsed.chapters);
  }

  return {
    title: meta?.title || 'Uploaded Collection',
    author: meta?.author || 'Unknown Author',
    synopsis: meta?.synopsis || '',
    contentType: meta?.contentType || 'webnovel',
    tags: meta?.tags || [],
    coverDataUrl: meta?.coverDataUrl || '',
    coverBuffer: meta?.coverBuffer || null,
    coverMime: meta?.coverMime || 'image/jpeg',
    chapters: mergedChapters,
  };
}

export { normalizeChapterTitle, naturalSort };
