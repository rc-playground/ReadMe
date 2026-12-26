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
const MAX_COVER_BYTES = 350 * 1024;
const MAX_CHAPTER_BYTES = 750 * 1024;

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

function estimateReadTime(wordCount, isManga = false, pageCount = 0) {
  if (isManga) {
    return Math.max(1, Math.round(pageCount * 0.4));
  }
  return Math.max(1, Math.round(wordCount / 230));
}

function normalizeChapterTitle(title) {
  return String(title || '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[^a-z0-9 ]/g, '')
    .trim();
}

function makeContentHash(title, content) {
  const normTitle = normalizeChapterTitle(title);
  const sample = String(content || '').replace(/\s+/g, ' ').trim().slice(0, 3000);
  return sha256(`${normTitle}::${sample}`);
}

function extractTextFromHtml(html) {
  const $ = cheerio.load(html);
  $('script, style, nav, svg, noscript, iframe, head').remove();

  // Extract candidate heading
  const heading =
    $('h1').first().text().trim() ||
    $('h2').first().text().trim() ||
    $('h3').first().text().trim() ||
    '';

  const blocks = [];
  const body = $('body').length ? $('body') : $.root();

  // Convert <br> to newlines inside block elements
  body.find('br').replaceWith('\n');

  const blockEls = body.find('p, h1, h2, h3, h4, blockquote, li, pre');
  if (blockEls.length > 0) {
    blockEls.each((_, el) => {
      // Avoid duplicating nested blocks
      if ($(el).find('p, blockquote, li').length > 0) return;
      const text = cleanText($(el).text());
      if (text) blocks.push(text);
    });
  } else {
    // Fallback for div-based epubs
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

  // 1. Find OPF path from META-INF/container.xml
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

  // Build manifest map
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

  // Extract metadata
  const titleNodes = toArray(metadata['dc:title'] || metadata.title);
  const title = extractTextValue(titleNodes[0]) || fallbackTitle || 'Untitled Book';

  const creatorNodes = toArray(metadata['dc:creator'] || metadata.creator);
  const author = extractTextValue(creatorNodes[0]) || 'Unknown Author';

  const descNodes = toArray(metadata['dc:description'] || metadata.description);
  const rawDesc = extractTextValue(descNodes[0]);
  const synopsis = rawDesc ? cleanText(cheerio.load(rawDesc).text()).slice(0, 4800) : '';

  const subjectNodes = toArray(metadata['dc:subject'] || metadata.subject);
  const tags = subjectNodes
    .map((n) => extractTextValue(n))
    .filter(Boolean)
    .slice(0, 12);

  // Extract cover image
  let coverDataUrl = '';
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
      const coverBuf = await coverZipEntry.async('nodebuffer');
      if (coverBuf.length <= MAX_COVER_BYTES) {
        const mime = coverItem['@_media-type'] || mimeFromExt(coverPath);
        coverDataUrl = `data:${mime};base64,${coverBuf.toString('base64')}`;
      }
    }
  }

  // Parse TOC (EPUB 2 NCX or EPUB 3 Nav) to map href -> chapter title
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

  // Extract chapters from spine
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

    // Skip empty cover/title boilerplate pages
    if (!content || content.length < 20) continue;

    const tocTitle = tocTitlesByPath.get(fullPath) || '';
    const chapterTitle = (tocTitle || heading || `Chapter ${chapters.length + 1}`).slice(0, 280);
    const truncatedContent = content.slice(0, MAX_CHAPTER_BYTES);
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
      const truncated = body.slice(0, MAX_CHAPTER_BYTES);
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

  const truncated = cleaned.slice(0, MAX_CHAPTER_BYTES);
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

  // Manga / CBZ mode
  if (originalName.toLowerCase().endsWith('.cbz') || (imageEntries.length > 0 && imageEntries.length >= textEntries.length)) {
    imageEntries.sort((a, b) => naturalSort(a.name, b.name));

    // Group by parent folder
    const groups = new Map();
    for (const img of imageEntries) {
      const dir = path.posix.dirname(img.name);
      const key = dir === '.' ? baseTitle || 'Chapter 1' : path.posix.basename(dir);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(img);
    }

    let coverDataUrl = '';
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
          contentHash: makeContentHash(chTitle, currentPages[0].slice(0, 500) + `:${currentPages.length}`),
        });
        partIndex++;
        currentPages = [];
        currentBytes = 0;
      };

      for (const file of files) {
        const buf = await file.async('nodebuffer');
        const mime = mimeFromExt(file.name);
        const dataUrl = `data:${mime};base64,${buf.toString('base64')}`;
        if (!coverDataUrl && buf.length <= MAX_COVER_BYTES) {
          coverDataUrl = dataUrl;
        }
        // Keep each Firestore chapter document safely under 750KB
        if (currentPages.length > 0 && currentBytes + dataUrl.length > MAX_CHAPTER_BYTES) {
          flushChapter(true);
        }
        if (dataUrl.length <= MAX_CHAPTER_BYTES) {
          currentPages.push(dataUrl);
          currentBytes += dataUrl.length;
        }
      }
      flushChapter(partIndex > 1);
    }

    if (chapters.length === 0) {
      throw new Error('No supported manga images found in this archive (images may exceed per-page size limit).');
    }

    return {
      title: baseTitle || 'Untitled Manga',
      author: 'Unknown Author',
      synopsis: '',
      contentType: 'manga',
      tags: ['Manga'],
      coverDataUrl,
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
        const truncated = content.slice(0, MAX_CHAPTER_BYTES);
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
      chapters,
    };
  }

  throw new Error('Unsupported archive: expected .txt, .md, .html, or manga images inside.');
}

/**
 * Parses one or more uploaded files (EPUB, TXT, MD, HTML, ZIP, CBZ) into a unified book payload.
 */
export async function parseUploadedFiles(files) {
  if (!files || files.length === 0) {
    throw new Error('No files were uploaded.');
  }

  // Single EPUB or ZIP/CBZ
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
        chapters: [
          {
            title: (heading || baseTitle || 'Chapter 1').slice(0, 280),
            chapterType: 'text',
            content: content.slice(0, MAX_CHAPTER_BYTES),
            pages: [],
            wordCount,
            readTimeMinutes: estimateReadTime(wordCount, false),
            contentHash: makeContentHash(heading || baseTitle, content),
          },
        ],
      };
    }

    throw new Error(`Unsupported file format "${ext}". Please upload EPUB, TXT, MD, HTML, ZIP, or CBZ.`);
  }

  // Multiple chapter files uploaded together
  const sorted = [...files].sort((a, b) => naturalSort(a.originalname, b.originalname));
  const firstExt = path.extname(sorted[0].originalname).toLowerCase();

  // Multiple images -> Manga chapter
  if (sorted.every((f) => IMAGE_EXTS.has(path.extname(f.originalname).toLowerCase()))) {
    const pages = [];
    let coverDataUrl = '';
    let totalBytes = 0;
    for (const img of sorted) {
      const mime = mimeFromExt(img.originalname);
      const dataUrl = `data:${mime};base64,${img.buffer.toString('base64')}`;
      if (!coverDataUrl && img.buffer.length <= MAX_COVER_BYTES) {
        coverDataUrl = dataUrl;
      }
      if (totalBytes + dataUrl.length <= MAX_CHAPTER_BYTES) {
        pages.push(dataUrl);
        totalBytes += dataUrl.length;
      }
    }
    return {
      title: 'Uploaded Manga',
      author: 'Unknown Author',
      synopsis: '',
      contentType: 'manga',
      tags: ['Manga'],
      coverDataUrl,
      chapters: [
        {
          title: 'Chapter 1',
          chapterType: 'images',
          content: '',
          pages,
          wordCount: 0,
          readTimeMinutes: estimateReadTime(0, true, pages.length),
          contentHash: makeContentHash('Chapter 1', pages[0]?.slice(0, 500) || ''),
        },
      ],
    };
  }

  // Multiple text/html/epub files -> merge chapters in order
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
    chapters: mergedChapters,
  };
}

export { normalizeChapterTitle };
