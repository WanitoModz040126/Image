const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');

const app = express();
const PORT = process.env.PORT || 3000;
const MEDIA_DIR = path.join(__dirname, 'media');
const SERVER_VERSION = 'v3-fullfallback';

// Files <= 10MB: ibigay buong 200 OK (iwas sa CDN 206 caching bug)
const AUTO_FULL_THRESHOLD = 10 * 1024 * 1024;

app.set('trust proxy', 1);

if (!fs.existsSync(MEDIA_DIR)) fs.mkdirSync(MEDIA_DIR, { recursive: true });

const IMAGE_EXT = ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.svg', '.bmp'];
const VIDEO_EXT = ['.mp4', '.webm', '.mov', '.mkv', '.m4v'];
const ALL_EXT   = [...IMAGE_EXT, ...VIDEO_EXT];

const MIME = {
  '.mp4':  'video/mp4',
  '.m4v':  'video/mp4',
  '.webm': 'video/webm',
  '.mov':  'video/quicktime',
  '.mkv':  'video/x-matroska',
  '.jpg':  'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png':  'image/png',
  '.gif':  'image/gif',
  '.webp': 'image/webp',
  '.svg':  'image/svg+xml',
  '.bmp':  'image/bmp'
};

app.use((req, res, next) => {
  res.setHeader('X-Server-Version', SERVER_VERSION);
  next();
});

function listMedia() {
  return fs.readdirSync(MEDIA_DIR)
    .filter(f => ALL_EXT.includes(path.extname(f).toLowerCase()))
    .map(f => {
      const ext  = path.extname(f).toLowerCase();
      const stat = fs.statSync(path.join(MEDIA_DIR, f));
      return {
        name:  f,
        url:   '/media/' + encodeURIComponent(f),
        type:  VIDEO_EXT.includes(ext) ? 'video' : 'image',
        isGif: ext === '.gif',
        size:  stat.size
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

// ─────────────────────────────────────────────
// STREAM HANDLER
// Small files -> 200 OK full (isang request lang, iwas CDN 206 bug)
// Large files -> 206 Range with no-store headers
// ─────────────────────────────────────────────
function streamMedia(req, res) {
  const filename = path.basename(req.params.filename);
  const filePath = path.join(MEDIA_DIR, filename);

  if (!fs.existsSync(filePath)) {
    return res.status(404).json({ error: 'File not found' });
  }

  const stat        = fs.statSync(filePath);
  const fileSize    = stat.size;
  const ext         = path.extname(filename).toLowerCase();
  const contentType = MIME[ext] || 'application/octet-stream';

  const forceFull = req.query.full === '1';
  const useFull   = forceFull || fileSize <= AUTO_FULL_THRESHOLD;

  const noCacheHeaders = {
    'Cache-Control':     'no-store, no-cache, must-revalidate, proxy-revalidate',
    'Pragma':            'no-cache',
    'Expires':           '0',
    'Surrogate-Control': 'no-store'
  };

  // ─── FULL 200 OK (default para sa <=10MB, o kung ?full=1) ───
  if (useFull) {
    res.writeHead(200, {
      ...noCacheHeaders,
      'Content-Type':   contentType,
      'Content-Length': fileSize,
      'Accept-Ranges':  'none',
      'X-Stream-Mode':  'full'
    });

    if (req.method === 'HEAD') return res.end();

    const stream = fs.createReadStream(filePath);
    stream.on('error', () => res.destroy());
    return stream.pipe(res);
  }

  // ─── RANGE 206 (para sa malalaking file >10MB) ───
  const baseHeaders = {
    ...noCacheHeaders,
    'Content-Type':  contentType,
    'Accept-Ranges': 'bytes',
    'Vary':          'Range',
    'X-Stream-Mode': 'range'
  };

  const range = req.headers.range;

  if (!range) {
    res.writeHead(200, {
      ...baseHeaders,
      'Content-Length': fileSize
    });
    if (req.method === 'HEAD') return res.end();
    const stream = fs.createReadStream(filePath);
    stream.on('error', () => res.destroy());
    return stream.pipe(res);
  }

  const parts = range.replace(/bytes=/, '').split('-');
  let start, end;

  if (parts[0] === '') {
    const suffix = parseInt(parts[1], 10);
    if (isNaN(suffix) || suffix <= 0) {
      res.writeHead(416, { 'Content-Range': `bytes */${fileSize}`, ...baseHeaders });
      return res.end();
    }
    start = Math.max(0, fileSize - suffix);
    end   = fileSize - 1;
  } else {
    start = parseInt(parts[0], 10);
    end   = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;
  }

  if (isNaN(start) || isNaN(end) || start > end || start >= fileSize) {
    res.writeHead(416, { 'Content-Range': `bytes */${fileSize}`, ...baseHeaders });
    return res.end();
  }

  end = Math.min(end, fileSize - 1);
  const chunkSize = (end - start) + 1;

  res.writeHead(206, {
    ...baseHeaders,
    'Content-Range':  `bytes ${start}-${end}/${fileSize}`,
    'Content-Length': chunkSize
  });

  if (req.method === 'HEAD') return res.end();

  const stream = fs.createReadStream(filePath, { start, end });
  stream.on('error', () => res.destroy());
  stream.pipe(res);
}

app.get('/media/:filename',  streamMedia);
app.head('/media/:filename', streamMedia);

// ─────────────────────────────────────────────
// API
// ─────────────────────────────────────────────
app.get('/api/files', (req, res) => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    res.json(listMedia());
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ─────────────────────────────────────────────
// Upload
// ─────────────────────────────────────────────
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, MEDIA_DIR),
  filename:    (req, file, cb) => cb(null, file.originalname.replace(/[^\w.\-]/g, '_'))
});
const upload = multer({
  storage,
  limits: { fileSize: 500 * 1024 * 1024 }
});

app.post('/upload', upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Walang file' });
  const ext = path.extname(req.file.filename).toLowerCase();
  if (!ALL_EXT.includes(ext)) {
    fs.unlinkSync(req.file.path);
    return res.status(400).json({ error: 'Unsupported file type: ' + ext });
  }
  res.json({ ok: true, name: req.file.filename });
});

// ─────────────────────────────────────────────
// PREVIEW PAGE — /view/:filename
// ─────────────────────────────────────────────
app.get('/view/:filename', (req, res) => {
  const filename = path.basename(req.params.filename);
  const fullPath = path.join(MEDIA_DIR, filename);

  if (!fs.existsSync(fullPath)) {
    return res.status(404).send('File not found');
  }

  const ext     = path.extname(filename).toLowerCase();
  const isVideo = VIDEO_EXT.includes(ext);

  const baseUrl  = `${req.protocol}://${req.get('host')}`;
  const bust     = Date.now();
  const mediaUrl = `${baseUrl}/media/${encodeURIComponent(filename)}?v=${bust}`;
  const viewUrl  = `${baseUrl}/view/${encodeURIComponent(filename)}`;

  const ogMeta = isVideo ? `
    <meta property="og:type" content="video.other" />
    <meta property="og:video" content="${mediaUrl}" />
    <meta property="og:video:secure_url" content="${mediaUrl}" />
    <meta property="og:video:type" content="${MIME[ext] || 'video/mp4'}" />
    <meta name="twitter:card" content="player" />
    <meta name="twitter:player" content="${viewUrl}" />
  ` : `
    <meta property="og:type" content="website" />
    <meta property="og:image" content="${mediaUrl}" />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:image" content="${mediaUrl}" />
  `;

  const body = isVideo
    ? `<video id="vid" src="/media/${encodeURIComponent(filename)}?v=${bust}" controls autoplay muted playsinline preload="auto" webkit-playsinline></video>`
    : `<img src="/media/${encodeURIComponent(filename)}?v=${bust}" alt="${filename}" />`;

  const videoDebugScript = isVideo ? `
  <script>
  (function(){
    var video = document.getElementById('vid');
    if (!video) return;
    var fname = ${JSON.stringify(filename)};
    var box = document.createElement('div');
    box.style.cssText = 'position:fixed;left:8px;right:8px;bottom:8px;z-index:9999;background:rgba(0,0,0,.88);color:#fff;padding:10px 12px;border-radius:8px;font:12px/1.4 monospace;display:none;word-break:break-word;';
    document.body.appendChild(box);

    function show(msg){
      box.style.display = 'block';
      box.textContent = msg;
    }

    video.addEventListener('error', function(){
      var e = video.error;
      var codes = {1:'ABORTED',2:'NETWORK',3:'DECODE',4:'SRC_NOT_SUPPORTED'};
      var code = e ? e.code : '?';
      show('VIDEO ERROR code=' + code + ' (' + (codes[code] || 'UNKNOWN') + ') | msg=' + (e && e.message || '-') + ' | networkState=' + video.networkState + ' | readyState=' + video.readyState + ' | file=' + fname + ' | Kung DECODE o SRC_NOT_SUPPORTED: i-convert sa H.264 yuv420p + faststart.');
    });

    video.addEventListener('loadedmetadata', function(){
      box.style.display = 'none';
    });

    setTimeout(function(){
      if (video.readyState === 0) {
        show('STUCK readyState=0 networkState=' + video.networkState + ' | src=' + video.currentSrc + ' | file=' + fname + ' | Check CDN cache o codec.');
      }
    }, 6000);
  })();
  </script>` : '';

  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Surrogate-Control', 'no-store');

  res.send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${filename}</title>
  <meta property="og:title" content="${filename}" />
  <meta property="og:url" content="${viewUrl}" />
  ${ogMeta}
  <style>
    *{margin:0;padding:0;box-sizing:border-box}
    html,body{
      width:100%;height:100%;background:#000;
      display:flex;align-items:center;justify-content:center;
      overflow:hidden;
    }
    video,img{
      max-width:100%;max-height:100vh;
      display:block;object-fit:contain;
    }
  </style>
</head>
<body>
  ${body}
  ${videoDebugScript}
</body>
</html>`);
});

// ─────────────────────────────────────────────
// Health
// ─────────────────────────────────────────────
app.get('/health', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    ok: true,
    version: SERVER_VERSION,
    mediaCount: listMedia().length,
    autoFullThresholdMB: AUTO_FULL_THRESHOLD / 1024 / 1024,
    uptime: process.uptime()
  });
});

// ─────────────────────────────────────────────
// Gallery
// ─────────────────────────────────────────────
app.use(express.static(path.join(__dirname, 'public')));
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, () => {
  console.log(`✅ Server ${SERVER_VERSION} running on port ${PORT}`);
  console.log(`📁 Media folder: ${MEDIA_DIR}`);
  console.log(`📄 Files found: ${listMedia().length}`);
});