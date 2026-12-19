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

  // 0. Khusus TikTok: gunakan TikWM dulu karena super cepat (< 1 detik)
  if (endpoint === 'tiktok') {
    try {
      const fastTikTok = await fetchTikWmFallback(targetUrl);
      res.setHeader('Cache-Control', 's-maxage=180, stale-while-revalidate=60');
      return res.status(200).json(fastTikTok);
    } catch {
      // Lanjut ke VPS API jika TikWM gagal
    }
  }

  // 1. Khusus YouTube: gunakan Jagoan Project API agar tidak perlu ganti cookies.txt terus
  const jagoanKey = process.env.JAGOAN_API_KEY;
  if (endpoint === 'youtube-download' && jagoanKey) {
    try {
      const apiUrl = `https://api.jagoanproject.com/api/downloader/${endpoint}?url=${encodeURIComponent(targetUrl)}`;
      const response = await fetch(apiUrl, {
        headers: {
          'Authorization': `Bearer ${jagoanKey}`,
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'
        },
        signal: AbortSignal.timeout(15000)
      });
      const rawText = await response.text();
      const data = JSON.parse(rawText);
      if (response.ok && data && data.status !== false) {
        res.setHeader('Cache-Control', 's-maxage=180, stale-while-revalidate=60');
        return res.status(response.status).json(data);
      }
      return res.status(response.status).json(data);
    } catch {
      return res.status(502).json({
        status: false,
        message: 'Server API Jagoan Project untuk YouTube sedang gangguan. Silakan coba lagi sebentar.'
      });
    }
  }

  const vpsApiUrl = process.env.VPS_API_URL || 'http://172.93.101.78:20141';
  const vpsApiKey = process.env.VPS_API_KEY || 'zhaf_internal_website';

  try {
    const vpsRes = await fetch(`${vpsApiUrl}/api/downloader/${endpoint}?url=${encodeURIComponent(targetUrl)}`, {
      headers: { 'Authorization': `Bearer ${vpsApiKey}` },
      signal: AbortSignal.timeout(20000)
    });
    const rawText = await vpsRes.text();
    let data;
    try {
      data = JSON.parse(rawText);
    } catch {
      return res.status(502).json({
        status: false,
        message: `Server API VPS sedang gangguan (${vpsRes.status}). Silakan coba lagi sebentar.`
      });
    }
    if (vpsRes.ok && data && data.status !== false) {
      res.setHeader('Cache-Control', 's-maxage=180, stale-while-revalidate=60');
    }
    return res.status(vpsRes.status).json(data);
  } catch (error) {
    return res.status(502).json({
      status: false,
      message: error.name === 'TimeoutError' ? 'Permintaan ke server API melebihi batas waktu.' : 'Gagal menghubungi server API VPS.'
    });
  }
};
