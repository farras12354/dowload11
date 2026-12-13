const http = require('http');
const { execFile } = require('child_process');
const { URL } = require('url');
const fs = require('fs');

const PORT = process.env.PORT || 3001;
const COOKIES_PATH = '/root/zhafdor-api/cookies.txt';
const KEYS_PATH = require('path').join(__dirname, 'keys.json');
const _cache = new Map();
const _rateMap = new Map();
const CACHE_TTL = 5 * 60 * 1000; // 5 menit

function loadKeys() {
  try {
    const raw = fs.readFileSync(KEYS_PATH, 'utf8');
    return JSON.parse(raw).keys || [];
  } catch {
    return [];
  }
}

function validateApiKey(req, parsedUrl) {
  const keys = loadKeys();
  if (!keys.length) return { ok: true, limit: 60 };

  const auth = req.headers.authorization || '';
  const token = auth.startsWith('Bearer ')
    ? auth.slice(7).trim()
    : (parsedUrl.searchParams.get('apikey') || '').trim();

  if (!token) {
    return { ok: false, status: 401, message: 'API Key wajib diisi (header Authorization: Bearer <key> atau ?apikey=<key>).' };
  }

  const entry = keys.find(k => k.key === token);
  if (!entry || !entry.active) {
    return { ok: false, status: 403, message: 'API Key tidak valid atau sudah dinonaktifkan.' };
  }

  if (entry.expiresAt && new Date(entry.expiresAt) < new Date()) {
    return { ok: false, status: 403, message: 'Masa aktif API Key sudah habis.' };
  }

  const now = Date.now();

  if (entry.rateLimitPerHour) {
    const hourWindow = now - 3600000;
    const hourTimestamps = (_rateMap.get(token + '_h') || []).filter(t => t > hourWindow);
    if (hourTimestamps.length >= entry.rateLimitPerHour) {
      return { ok: false, status: 429, message: `Batas kuota gratis tercapai (${entry.rateLimitPerHour} request/jam). Beli paket untuk kuota lebih besar.` };
    }
    hourTimestamps.push(now);
    _rateMap.set(token + '_h', hourTimestamps);
    return { ok: true, remaining: entry.rateLimitPerHour - hourTimestamps.length };
  }

  const limit = entry.rateLimitPerMin || 60;
  const windowStart = now - 60000;
  const timestamps = (_rateMap.get(token) || []).filter(t => t > windowStart);

  if (timestamps.length >= limit) {
    return { ok: false, status: 429, message: `Batas request tercapai (${limit} request/menit). Coba lagi sebentar.` };
  }

  timestamps.push(now);
  _rateMap.set(token, timestamps);
  return { ok: true, remaining: limit - timestamps.length };
}

function runYtDlp(targetUrl) {
  return new Promise((resolve, reject) => {
    const args = ['-J', '--no-warnings', '--no-playlist', '--socket-timeout', '5', '--no-check-certificates', '--remote-components', 'ejs:github'];
    if (fs.existsSync(COOKIES_PATH)) {
      args.push('--cookies', COOKIES_PATH);
    }
    args.push(targetUrl);

    execFile(
      'yt-dlp',
      args,
      { timeout: 25000, maxBuffer: 10 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          return reject(new Error(stderr?.trim() || err.message || 'Gagal mengambil info video.'));
        }
        try {
          resolve(JSON.parse(stdout));
        } catch {
          reject(new Error('Output yt-dlp tidak valid.'));
        }
      }
    );
  });
}

function formatResponse(info, endpoint) {
  const title = info.title || 'Video';
  const thumbnail = info.thumbnail || '';
  const author = info.uploader || info.channel || info.uploader_id || '';
  const formats = Array.isArray(info.formats) ? info.formats : [];

  // Format khusus YouTube: daftar pilihan kualitas (MP4 & Audio)
  if (endpoint === 'youtube-download') {
    const files = [];

    // Video + Audio langsung (progressive MP4)
    const videoFormats = formats
      .filter(f => f.vcodec !== 'none' && f.acodec !== 'none' && f.url && f.ext === 'mp4')
      .sort((a, b) => (b.height || 0) - (a.height || 0));

    for (const f of videoFormats) {
      const q = f.height ? `${f.height}p` : (f.format_note || 'MP4');
      if (!files.some(x => x.quality === q)) {
        files.push({
          quality: q,
          contentType: 'video/mp4',
          url: f.url
        });
      }
    }

    // Audio MP3 / M4A terbaik
    const audioFormat = formats
      .filter(f => f.vcodec === 'none' && f.acodec !== 'none' && f.url)
      .sort((a, b) => (b.abr || 0) - (a.abr || 0))[0];

    if (audioFormat) {
      files.push({
        quality: 'Audio',
        contentType: 'audio/mp4',
        url: audioFormat.url
      });
    }

    return {
      status: true,
      data: { title, thumbnail, author, files }
    };
  }

  // Format umum (TikTok, Instagram, Twitter, Facebook, Threads, Pinterest)
  const mp4Formats = formats
    .filter(f => f.vcodec !== 'none' && f.acodec !== 'none' && f.url)
    .sort((a, b) => (b.height || 0) - (a.height || 0));

  const bestVideo = mp4Formats[0]?.url || info.url || '';
  const sdVideo = mp4Formats.length > 1 ? mp4Formats[mp4Formats.length - 1].url : '';
  const bestAudio = formats
    .filter(f => f.vcodec === 'none' && f.acodec !== 'none' && f.url)
    .sort((a, b) => (b.abr || 0) - (a.abr || 0))[0]?.url || '';

  return {
    status: true,
    data: {
      title,
      thumbnail,
      author,
      video_hd: bestVideo,
      video: bestVideo,
      video_sd: sdVideo,
      audio: bestAudio
    }
  };
}

const server = http.createServer(async (req, res) => {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    res.writeHead(200);
    return res.end();
  }

  // Validasi API Key & Rate Limit untuk endpoint downloader
  const authCheck = validateApiKey(req, parsedUrl);
  if (!authCheck.ok) {
    res.writeHead(authCheck.status);
    return res.end(JSON.stringify({ status: false, message: authCheck.message }));
  }
  if (typeof authCheck.remaining === 'number') {
    res.setHeader('X-RateLimit-Remaining', String(authCheck.remaining));
  }

  const parsedUrl = new URL(req.url, `http://localhost:${PORT}`);

  if (parsedUrl.pathname === '/api/status') {
    res.writeHead(200);
    return res.end(JSON.stringify({ status: true, service: 'Zhafdor Downloader API', version: '1.0.0' }));
  }

  // Endpoint buat API Key baru setelah pembayaran
  if (parsedUrl.pathname === '/api/order' && req.method === 'POST') {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      try {
        const { name, plan, platform } = JSON.parse(body || '{}');
        const crypto = require('crypto');
        const newKey = 'zhaf_' + crypto.randomBytes(8).toString('hex');
        const expires = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
        const isFree = plan === 'Gratis';
        const rateLimit = plan === 'Business' ? 300 : plan === 'Pro' ? 100 : 30;

        const keys = loadKeys();
        keys.push({
          key: newKey,
          name: String(name || 'Pembeli').slice(0, 40),
          plan: String(plan || 'Starter'),
          platform: String(platform || 'all'),
          active: true,
          ...(isFree ? { rateLimitPerHour: 50 } : { rateLimitPerMin: rateLimit }),
          expiresAt: expires
        });
        fs.writeFileSync(KEYS_PATH, JSON.stringify({ keys }, null, 2));

        res.writeHead(200);
        res.end(JSON.stringify({
          status: true,
          apiKey: newKey,
          platform: platform || 'all',
          expiresAt: expires,
          rateLimitPerMin: rateLimit
        }));
      } catch (e) {
        res.writeHead(400);
        res.end(JSON.stringify({ status: false, message: 'Gagal membuat API Key.' }));
      }
    });
    return;
  }

  // Endpoint stream download (termasuk googlevideo.com dengan Content-Disposition: attachment)
  if (parsedUrl.pathname === '/api/download') {
    const fileUrl = parsedUrl.searchParams.get('url');
    let rawFilename = parsedUrl.searchParams.get('filename') || 'video.mp4';
    if (!fileUrl) {
      res.writeHead(400);
      return res.end(JSON.stringify({ status: false, message: 'Parameter url wajib diisi.' }));
    }
    if (!/\.[a-zA-Z0-9]{2,5}$/.test(rawFilename)) rawFilename += '.mp4';
    const safeAscii = rawFilename.replace(/[^a-zA-Z0-9._-]/g, '_');

    try {
      const upstream = await fetch(fileUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          'Accept': '*/*'
        },
        redirect: 'follow'
      });
      if (!upstream.ok && upstream.status >= 400) {
        res.writeHead(upstream.status);
        return res.end('Gagal mengunduh file dari server asal.');
      }
      const headers = {
        'Content-Type': upstream.headers.get('content-type') || 'video/mp4',
        'Content-Disposition': `attachment; filename="${safeAscii}"; filename*=UTF-8''${encodeURIComponent(rawFilename)}`,
        'Cache-Control': 'no-cache'
      };
      if (upstream.headers.has('content-length')) {
        headers['Content-Length'] = upstream.headers.get('content-length');
      }
      res.writeHead(200, headers);
      const { Readable } = require('stream');
      Readable.fromWeb(upstream.body).pipe(res);
      return;
    } catch (err) {
      if (!res.headersSent) {
        res.writeHead(500);
        return res.end('Gagal mengunduh file: ' + err.message);
      }
      return;
    }
  }

  const match = parsedUrl.pathname.match(/^\/api\/downloader\/([^/]+)$/);

  if (!match) {
    res.writeHead(404);
    return res.end(JSON.stringify({ status: false, message: 'Endpoint tidak ditemukan.' }));
  }

  const endpoint = match[1];
  const targetUrl = parsedUrl.searchParams.get('url');

  if (!targetUrl) {
    res.writeHead(400);
    return res.end(JSON.stringify({ status: false, message: 'Parameter url wajib diisi.' }));
  }

  const cacheKey = `${endpoint}:${targetUrl}`;
  const cached = _cache.get(cacheKey);
  if (cached && Date.now() - cached.time < CACHE_TTL) {
    res.writeHead(200);
    return res.end(JSON.stringify(cached.data));
  }

  try {
    const info = await runYtDlp(targetUrl);
    const result = formatResponse(info, endpoint);
    _cache.set(cacheKey, { data: result, time: Date.now() });
    res.writeHead(200);
    res.end(JSON.stringify(result));
  } catch (err) {
    res.writeHead(500);
    res.end(JSON.stringify({ status: false, message: err.message }));
  }
});

server.listen(PORT, () => {
  console.log(`Zhafdor VPS API berjalan di http://localhost:${PORT}`);
});
