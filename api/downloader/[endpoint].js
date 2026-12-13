const ALLOWED_ORIGINS = [
  'https://zhaffdownloader.web.id',
  'https://www.zhaffdownloader.web.id'
];

function isOriginAllowed(origin) {
  if (!origin) return true;
  if (ALLOWED_ORIGINS.includes(origin)) return true;
  if (origin.endsWith('.vercel.app')) return true;
  if (origin.startsWith('http://localhost') || origin.startsWith('http://127.0.0.1')) return true;
  return false;
}

async function fetchTikWmFallback(targetUrl) {
  const res = await fetch(`https://www.tikwm.com/api/?url=${encodeURIComponent(targetUrl)}&hd=1`, {
    headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
    signal: AbortSignal.timeout(10000)
  });
  const json = await res.json();
  if (json.code !== 0 || !json.data) {
    throw new Error(json.msg || 'Video TikTok tidak ditemukan.');
  }
  const d = json.data;
  const isPhoto = Array.isArray(d.images) && d.images.length > 0;
  return {
    status: true,
    data: {
      title: d.title || 'Video TikTok',
      thumbnail: d.cover || d.origin_cover || '',
      author: d.author?.unique_id || d.author?.nickname || '',
      video_hd: d.hdplay || '',
      video: d.play || '',
      audio: d.music || '',
      isPhoto,
      images: isPhoto ? d.images : []
    }
  };
}

module.exports = async (req, res) => {
  const origin = req.headers.origin || '';

  if (isOriginAllowed(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin || 'https://zhaffdownloader.web.id');
  } else {
    return res.status(403).json({
      status: false,
      message: 'Akses ditolak: Permintaan lintas domain (CORS) tidak diizinkan.'
    });
  }

  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const endpoint = req.query.endpoint || req.query.slug;
  const targetUrl = req.query.url;

  if (!endpoint || !targetUrl) {
    return res.status(400).json({ status: false, message: 'Parameter endpoint dan url wajib diisi.' });
  }

  const apiKey = process.env.JAGOAN_API_KEY;

  // 1. Coba Jagoan Project dulu (timeout 7 detik agar tidak menunggu lama jika down)
  if (apiKey) {
    try {
      const apiUrl = `https://api.jagoanproject.com/api/downloader/${endpoint}?url=${encodeURIComponent(targetUrl)}`;
      const response = await fetch(apiUrl, {
        headers: {
          'Authorization': `Bearer ${apiKey}`,
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'
        },
        signal: AbortSignal.timeout(7000)
      });

      const rawText = await response.text();
      const data = JSON.parse(rawText);
      if (response.ok && data && data.status !== false) {
        return res.status(response.status).json(data);
      }
    } catch {
      // Lanjut ke fallback jika Jagoan Project timeout / 502 / 522
    }
  }

  // 2. Fallback otomatis untuk TikTok via TikWM
  if (endpoint === 'tiktok') {
    try {
      const fallbackData = await fetchTikWmFallback(targetUrl);
      return res.status(200).json(fallbackData);
    } catch (err) {
      return res.status(502).json({
        status: false,
        message: err.message || 'Gagal mengambil video TikTok.'
      });
    }
  }

  return res.status(502).json({
    status: false,
    message: 'Server API pusat (Jagoan Project) sedang gangguan. Untuk sementara TikTok tetap bisa digunakan.'
  });
};
