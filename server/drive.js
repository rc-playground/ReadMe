/**
 * Google Drive v3 REST storage client for ReadMe.
 * Uses the user's forwarded OAuth access token (never stored on disk).
 */

export const DRIVE_ROOT_FOLDER_ID = '1JaEQVlnvRR0lIse9gD93GJFCm9GiR0zI';
export const DRIVE_LIBRARY_FILE_ID = '1hvD3CULBgSLV_1Y1gfR7pgHBVg71p40o';

export const DRIVE_CATEGORY_FOLDERS = {
  Novels: '1GYQxLzRkZHNrUpzRLNBvAvTlfjhaEASS',
  Manga: '1_0_-CKQH7sPbuokhj2aY645lPzDmWM_R',
  Webtoon: '1rOgJy2mWDDB83UgV-wuuJcENbZVnw6Lf',
};

export const FOLDER_MIME = 'application/vnd.google-apps.folder';

export function categoryForContentType(contentType) {
  if (contentType === 'manga') return 'Manga';
  if (contentType === 'webtoon') return 'Webtoon';
  return 'Novels';
}

export function sanitizeFolderName(name) {
  return (
    String(name || 'Untitled')
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120) || 'Untitled'
  );
}

export class DriveAuthError extends Error {
  constructor(message = 'Google Drive session expired. Please reconnect Google Drive.') {
    super(message);
    this.name = 'DriveAuthError';
    this.status = 401;
  }
}

async function driveFetch(token, url, init = {}) {
  const headers = new Headers(init.headers || {});
  headers.set('Authorization', `Bearer ${token}`);
  const res = await fetch(url, { ...init, headers });
  if (res.status === 401) {
    throw new DriveAuthError();
  }
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Google Drive API error (${res.status}): ${text.slice(0, 300)}`);
  }
  return res;
}

export async function listFolderChildren(token, folderId) {
  const files = [];
  let pageToken = '';
  const q = `'${folderId}' in parents and trashed = false`;

  do {
    const params = new URLSearchParams({
      q,
      fields: 'nextPageToken, files(id, name, mimeType, size, md5Checksum, modifiedTime, parents)',
      pageSize: '200',
      orderBy: 'modifiedTime desc',
    });
    if (pageToken) params.set('pageToken', pageToken);

    const res = await driveFetch(
      token,
      `https://www.googleapis.com/drive/v3/files?${params.toString()}`
    );
    const data = await res.json();
    if (Array.isArray(data.files)) files.push(...data.files);
    pageToken = data.nextPageToken || '';
  } while (pageToken);

  return files;
}

export async function findChildrenByName(token, parentId, name, mimeType = null) {
  const escaped = name.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  let q = `'${parentId}' in parents and name = '${escaped}' and trashed = false`;
  if (mimeType) q += ` and mimeType = '${mimeType}'`;

  const params = new URLSearchParams({
    q,
    fields: 'files(id, name, mimeType, md5Checksum, modifiedTime)',
    pageSize: '50',
    orderBy: 'modifiedTime desc',
  });
  const res = await driveFetch(
    token,
    `https://www.googleapis.com/drive/v3/files?${params.toString()}`
  );
  const data = await res.json();
  return data.files || [];
}

export async function trashDriveFile(token, fileId) {
  await driveFetch(
    token,
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trashed: true }),
    }
  );
}

/**
 * Removes duplicate non-folder files in a folder (matching by exact name or identical md5Checksum),
 * keeping the most recently modified copy and trashing duplicates.
 */
export async function dedupeFolderFiles(token, folderId) {
  const children = await listFolderChildren(token, folderId);
  const seenNames = new Set();
  const seenMd5 = new Set();
  const duplicateIds = [];

  // children are already ordered by modifiedTime desc, so first seen is newest
  for (const file of children) {
    if (file.mimeType === FOLDER_MIME) continue;
    const normName = String(file.name || '').trim().toLowerCase();
    const md5 = file.md5Checksum || '';

    if (seenNames.has(normName) || (md5 && seenMd5.has(md5))) {
      duplicateIds.push(file.id);
    } else {
      seenNames.add(normName);
      if (md5) seenMd5.add(md5);
    }
  }

  if (duplicateIds.length > 0) {
    await mapWithConcurrency(duplicateIds, 6, async (id) => {
      await trashDriveFile(token, id);
    });
  }

  return duplicateIds.length;
}

export async function ensureSubfolder(token, parentId, name) {
  const safeName = sanitizeFolderName(name);
  const existing = await findChildrenByName(token, parentId, safeName, FOLDER_MIME);
  if (existing.length > 0) {
    return existing[0];
  }

  const res = await driveFetch(token, 'https://www.googleapis.com/drive/v3/files?fields=id,name', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: safeName,
      mimeType: FOLDER_MIME,
      parents: [parentId],
    }),
  });
  return res.json();
}

export async function uploadFileMultipart(
  token,
  { parentId, name, mimeType, body, existingFileId = null }
) {
  const boundary = `readme_boundary_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  const metadata = existingFileId ? { name } : { name, parents: [parentId] };

  const bodyBuf = Buffer.isBuffer(body)
    ? body
    : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8');

  const preamble = Buffer.from(
    `--${boundary}\r\n` +
      `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
      `${JSON.stringify(metadata)}\r\n` +
      `--${boundary}\r\n` +
      `Content-Type: ${mimeType}\r\n\r\n`,
    'utf8'
  );
  const epilogue = Buffer.from(`\r\n--${boundary}--`, 'utf8');
  const multipartBody = Buffer.concat([preamble, bodyBuf, epilogue]);

  const url = existingFileId
    ? `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(existingFileId)}?uploadType=multipart&fields=id,name,md5Checksum,modifiedTime`
    : `https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,md5Checksum,modifiedTime`;

  const res = await driveFetch(token, url, {
    method: existingFileId ? 'PATCH' : 'POST',
    headers: {
      'Content-Type': `multipart/related; boundary=${boundary}`,
    },
    body: multipartBody,
  });
  return res.json();
}

/**
 * Upserts a file by exact name in parentId: updates the newest existing copy in-place
 * and automatically trashes any duplicate copies with the same name.
 */
export async function upsertFileByName(token, { parentId, name, mimeType, body, existingFileId = null }) {
  let targetId = existingFileId;
  const matches = await findChildrenByName(token, parentId, name);
  if (!targetId && matches.length > 0) {
    targetId = matches[0].id;
  }

  // Trash any duplicate copies with the same name
  const dupes = matches.filter((m) => m.id !== targetId);
  if (dupes.length > 0) {
    await mapWithConcurrency(dupes, 6, async (d) => {
      await trashDriveFile(token, d.id);
    });
  }

  return uploadFileMultipart(token, {
    parentId,
    name,
    mimeType,
    body,
    existingFileId: targetId,
  });
}

export async function upsertJsonFile(token, parentId, name, jsonObj, existingFileId = null) {
  return upsertFileByName(token, {
    parentId,
    name,
    mimeType: 'application/json',
    body: JSON.stringify(jsonObj),
    existingFileId,
  });
}

export async function downloadFileBuffer(token, fileId) {
  if (!token) {
    const publicUrl = `https://drive.google.com/uc?export=download&confirm=t&id=${encodeURIComponent(fileId)}`;
    const res = await fetch(publicUrl, { redirect: 'follow' });
    if (!res.ok) {
      throw new Error(`Public Google Drive download failed (${res.status}). Make sure the ReadMe folder is shared as "Anyone with the link can view".`);
    }
    const arr = await res.arrayBuffer();
    return Buffer.from(arr);
  }
  const res = await driveFetch(
    token,
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`
  );
  const arr = await res.arrayBuffer();
  return Buffer.from(arr);
}

export async function downloadFileJson(token, fileId) {
  const buf = await downloadFileBuffer(token, fileId);
  return JSON.parse(buf.toString('utf8'));
}

export async function moveFileToFolder(token, fileId, fromParentId, toParentId) {
  const params = new URLSearchParams({
    addParents: toParentId,
    removeParents: fromParentId,
    fields: 'id, name, parents',
  });
  const res = await driveFetch(
    token,
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?${params.toString()}`,
    { method: 'PATCH' }
  );
  return res.json();
}

export async function mapWithConcurrency(items, concurrency, worker) {
  const results = new Array(items.length);
  let nextIdx = 0;

  async function run() {
    while (nextIdx < items.length) {
      const idx = nextIdx++;
      results[idx] = await worker(items[idx], idx);
    }
  }

  const runners = Array.from({ length: Math.min(concurrency, items.length) }, () => run());
  await Promise.all(runners);
  return results;
}
