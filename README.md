
Galeri Pribadi (Super Cepat & Ringan)
Project galeri foto pribadi untuk menyimpan dan melihat foto dari HP tanpa framework berat di frontend dan tanpa database.

Fitur Utama
Thumbnail WebP otomatis lewat sharp (auto-rotate EXIF, cache di disk).
Zero-dependency frontend: HTML/CSS Grid murni + native lazy loading + lightbox dengan dukungan swipe HP.
Navigasi folder & pencarian cepat langsung dari struktur folder photos/.
Opsional kunci PIN lewat variabel GALLERY_PIN di .env.
Aman untuk GitHub: .gitignore sudah mengecualikan isi photos/, thumbs/, dan .env agar foto pribadi tidak ikut ter-push.
Cara Menjalankan (Lokal / Node.js)
Salin .env.example menjadi .env (isi GALLERY_PIN jika mau dikunci).
Instal dependensi:
npm install
Taruh foto dari HP ke folder photos/ (atau sinkronkan otomatis pakai Syncthing).
Jalankan server:
npm start
Buka http://localhost:3000 di browser.
Cara Menjalankan (Docker)
docker compose up -d --build
Push ke Repo GitHub Kamu
git init
git add .
git commit -m "feat: galeri foto pribadi ringan"
git branch -M main
git remote add origin <URL_REPO_GITHUB_KAMU>
git push -u origin main
