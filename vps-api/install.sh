#!/bin/bash
set -e

echo "=== Install yt-dlp & Node.js untuk Zhafdor API ==="

# 1. Update & install dependencies
apt-get update -y
apt-get install -y curl python3

# 2. Install yt-dlp versi terbaru
curl -L https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /usr/local/bin/yt-dlp
chmod a+rx /usr/local/bin/yt-dlp

# 3. Install PM2 agar API jalan terus di background
npm install -g pm2 || true

# 4. Jalankan server API
pm2 delete zhafdor-api 2>/dev/null || true
pm2 start server.js --name zhafdor-api
pm2 save

echo "=== Selesai! API berjalan di port 3001 ==="
