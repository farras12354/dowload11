const http = require('http');
const { execFile } = require('child_process');
const { URL } = require('url');
const fs = require('fs');

const PORT = process.env.PORT || 3001;
const API_SECRET = process.env.API_SECRET || '';
const COOKIES_PATH = '/root/zhafdor-api/cookies.txt';
const _cache = new Map();
const CACHE_TTL = 5 * 60 * 1000; // 5 menit

function runYtDlp(targetUrl) {
  return new Promise((resolve, reject) => {
    const args = ['-J', '--no-warnings', '--no-playlist', '--remote-components', 'ejs:github'];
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

  // Cek secret jika disetel
  if (API_SECRET) {
    const auth = req.headers.authorization || '';
    if (auth !== `Bearer ${API_SECRET}`) {
      res.writeHead(401);
      return res.end(JSON.stringify({ status: false, message: 'Unauthorized' }));
    }
  }

  const parsedUrl = new URL(req.url, `http://localhost:${PORT}`);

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
