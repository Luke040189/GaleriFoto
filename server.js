const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const sharp = require('sharp');

// Load .env sederhana tanpa dependency tambahan
const envPath = path.join(__dirname, '.env');
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq > 0) {
      const k = trimmed.slice(0, eq).trim();
      const v = trimmed.slice(eq + 1).trim();
      if (!(k in process.env)) process.env[k] = v;
    }
  }
}

const PORT = parseInt(process.env.PORT || '3000', 10);
const PHOTOS_DIR = path.resolve(process.env.PHOTOS_DIR || path.join(__dirname, 'photos'));
const THUMBS_DIR = path.resolve(process.env.THUMBS_DIR || path.join(__dirname, 'thumbs'));
const GALLERY_PIN = (process.env.GALLERY_PIN || '').trim();
const PUBLIC_DIR = path.join(__dirname, 'public');

fs.mkdirSync(PHOTOS_DIR, { recursive: true });
fs.mkdirSync(THUMBS_DIR, { recursive: true });

const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.avif', '.heic', '.heif', '.gif']);
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.gif': 'image/gif',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
  '.svg': 'image/svg+xml'
};

// Batasi proses sharp paralel supaya RAM tetap irit
let activeJobs = 0;
const MAX_CONCURRENT_THUMBS = 3;
const jobQueue = [];

function runWithLimit(fn) {
  return new Promise((resolve, reject) => {
    const task = () => {
      activeJobs++;
      Promise.resolve()
        .then(fn)
        .then(resolve, reject)
        .finally(() => {
          activeJobs--;
          if (jobQueue.length > 0) jobQueue.shift()();
        });
    };
    if (activeJobs < MAX_CONCURRENT_THUMBS) task();
    else jobQueue.push(task);
  });
}

function safeJoin(root, relPath) {
  const cleaned = decodeURIComponent(relPath || '').replace(/^\/+/, '');
  const resolved = path.resolve(root, cleaned);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    return null;
  }
  return resolved;
}

function parseCookies(req) {
  const list = {};
  const rc = req.headers.cookie;
  if (!rc) return list;
  rc.split(';').forEach((cookie) => {
    const parts = cookie.split('=');
    const key = parts.shift().trim();
    if (key) list[key] = decodeURIComponent(parts.join('='));
  });
  return list;
}

function expectedToken() {
  return crypto.createHash('sha256').update(`galeri:${GALLERY_PIN}`).digest('hex');
}

function isAuthorized(req) {
  if (!GALLERY_PIN) return true;
  const cookies = parseCookies(req);
  return cookies.galeri_auth === expectedToken();
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}

async function listFolder(relFolder) {
  const targetDir = safeJoin(PHOTOS_DIR, relFolder);
  if (!targetDir || !fs.existsSync(targetDir)) return null;

  const entries = await fs.promises.readdir(targetDir, { withFileTypes: true });
  const folders = [];
  const photos = [];

  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const fullPath = path.join(targetDir, entry.name);
    const relPath = path.relative(PHOTOS_DIR, fullPath).split(path.sep).join('/');

    if (entry.isDirectory()) {
      folders.push({ name: entry.name, path: relPath });
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (!IMAGE_EXTS.has(ext)) continue;
      const stat = await fs.promises.stat(fullPath);
      photos.push({
        name: entry.name,
        path: relPath,
        size: stat.size,
        mtime: stat.mtimeMs
      });
    }
  }

  folders.sort((a, b) => a.name.localeCompare(b.name));
  photos.sort((a, b) => b.mtime - a.mtime);

  return { folder: relFolder, folders, photos, pinEnabled: Boolean(GALLERY_PIN) };
}

async function getOrCreateThumb(relPath) {
  const srcPath = safeJoin(PHOTOS_DIR, relPath);
  if (!srcPath || !fs.existsSync(srcPath)) return null;

  const stat = await fs.promises.stat(srcPath);
  const hash = crypto.createHash('md5').update(`${relPath}:${stat.mtimeMs}:${stat.size}`).digest('hex');
  const thumbPath = path.join(THUMBS_DIR, `${hash}.webp`);

  if (fs.existsSync(thumbPath)) return thumbPath;

  await runWithLimit(async () => {
    if (fs.existsSync(thumbPath)) return;
    await sharp(srcPath)
      .rotate()
      .resize({ width: 480, withoutEnlargement: true })
      .webp({ quality: 78 })
      .toFile(thumbPath);
  });

  return thumbPath;
}

function serveFile(req, res, filePath, cacheSeconds = 0) {
  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const mime = MIME_TYPES[ext] || 'application/octet-stream';
    const etag = `"${stat.size}-${Math.floor(stat.mtimeMs)}"`;

    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304);
      res.end();
      return;
    }

    res.writeHead(200, {
      'Content-Type': mime,
      'Content-Length': stat.size,
      'ETag': etag,
      'Cache-Control': cacheSeconds > 0 ? `private, max-age=${cacheSeconds}` : 'no-cache'
    });
    fs.createReadStream(filePath).pipe(res);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = url.pathname;

    // Login endpoint jika GALLERY_PIN aktif
    if (pathname === '/api/auth' && req.method === 'POST') {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
        if (body.length > 1024) req.destroy();
      });
      req.on('end', () => {
        try {
          const parsed = JSON.parse(body || '{}');
          if (!GALLERY_PIN || parsed.pin === GALLERY_PIN) {
            res.writeHead(200, {
              'Content-Type': 'application/json',
              'Set-Cookie': `galeri_auth=${expectedToken()}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`
            });
            res.end(JSON.stringify({ ok: true }));
          } else {
            sendJson(res, 401, { ok: false, error: 'PIN salah' });
          }
        } catch {
          sendJson(res, 400, { ok: false, error: 'Request tidak valid' });
        }
      });
      return;
    }

    if (pathname === '/' || pathname === '/index.html') {
      serveFile(req, res, path.join(PUBLIC_DIR, 'index.html'));
      return;
    }

    if (!isAuthorized(req)) {
      sendJson(res, 401, { error: 'Unauthorized', pinRequired: true });
      return;
    }

    if (pathname === '/api/gallery') {
      const folder = url.searchParams.get('folder') || '';
      const data = await listFolder(folder);
      if (!data) {
        sendJson(res, 404, { error: 'Folder tidak ditemukan' });
        return;
      }
      sendJson(res, 200, data);
      return;
    }

    if (pathname.startsWith('/thumb/')) {
      const rel = pathname.slice('/thumb/'.length);
      const thumbPath = await getOrCreateThumb(rel);
      if (!thumbPath) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      serveFile(req, res, thumbPath, 2592000);
      return;
    }

    if (pathname.startsWith('/photo/')) {
      const rel = pathname.slice('/photo/'.length);
      const photoPath = safeJoin(PHOTOS_DIR, rel);
      if (!photoPath) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      serveFile(req, res, photoPath, 86400);
      return;
    }

    res.writeHead(404);
    res.end('Not found');
  } catch (err) {
    console.error(err);
    res.writeHead(500);
    res.end('Internal server error');
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Galeri Pribadi jalan di http://localhost:${PORT}`);
  console.log(`Folder foto: ${PHOTOS_DIR}`);
  console.log(`Cache thumbnail: ${THUMBS_DIR}`);
});
