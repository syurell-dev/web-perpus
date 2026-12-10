<div align="center">

# 📚 Perpustakaan SMPN 1 Taman Sidoarjo

**Aplikasi web manajemen perpustakaan sekolah — modern, cepat, dan mudah dipakai.**

[![Version](https://img.shields.io/badge/version-1.5.1-blue?style=flat-square)](https://github.com/syurell-dev/web-perpus/releases)
[![Platform](https://img.shields.io/badge/platform-Windows-0078D4?style=flat-square&logo=windows)](https://github.com/syurell-dev/web-perpus/releases)
[![Node](https://img.shields.io/badge/node-%3E%3D22-339933?style=flat-square&logo=node.js)](https://nodejs.org/)
[![License](https://img.shields.io/badge/license-Non--Commercial-red?style=flat-square)](#lisensi)

[Dokumentasi](#fitur) · [Instalasi](#instalasi) · [Cara Pakai](#cara-pakai) · [Download](https://github.com/syurell-dev/web-perpus/releases)

</div>

---

## Tentang

Aplikasi perpustakaan sekolah berbasis web yang dirancang khusus untuk **SMPN 1 Taman Sidoarjo**. Dibuat untuk mempermudah pengelolaan buku, anggota, peminjaman, dan pelaporan — semuanya dari satu dashboard.

**Tidak perlu install database server** — menggunakan SQLite yang tersimpan otomatis dalam satu file. Aplikasi ini bisa dijalankan sepenuhnya secara **offline** di satu komputer tanpa koneksi internet.

---

## Fitur

### 📊 Dashboard Interaktif
- Statistik real-time: total buku, anggota aktif, buku dipinjam, dan keterlambatan.
- Grafik peminjaman 7 hari terakhir.
- Daftar buku terpopuler & peringatan stok menipis.

### 📖 Kelola Buku
- CRUD (Tambah, Edit, Hapus) buku.
- Pencarian cepat (judul, penulis, ISBN, kode).
- Filter kategori + pagination.
- Barcode salinan fisik gabungan `BK-0001-01` (kode buku + nomor salinan), siap dicetak sebagai label.

### 👥 Kelola Anggota
- Manajemen data siswa, guru, dan staf.
- **Import CSV massal** — cocok untuk input ribuan data sekaligus.
- Filter jenis, kelas, dan status.
- Cetak kartu anggota lengkap dengan barcode.

### 🔄 Peminjaman & Pengembalian
- Multi-buku dalam 1 transaksi.
- Autocomplete pencarian anggota & buku.
- **Denda otomatis** berdasarkan hari keterlambatan (bisa diatur).
- Cetak struk/bukti peminjaman.

### 🎯 Mode Scan (Barcode Scanner)
- **Full-screen scan mode** — tanpa klik, tanpa mouse.
- Alur cerdas: scan buku dulu → scan kartu anggota → sistem otomatis mendeteksi buku mana yang **dipinjam** dan mana yang **dikembalikan**.
- Sound feedback (bunyi beep sukses/error).
- Mendukung barcode EAN-13, ISBN, dan CODE128.

### 📊 Laporan
- Filter laporan berdasarkan periode (Hari ini, 7 Hari, 30 Hari, Custom).
- Rekap transaksi, total buku, keterlambatan, dan total denda.
- Export CSV & cetak PDF (siap tanda tangan).

### ⚙️ Pengaturan
- Konfigurasi denda per hari, lama pinjam default, max buku per transaksi.
- Backup database 1-klik (aman menggunakan native SQLite API).
- Ubah identitas nama perpustakaan.

---

## Keamanan (Security)
Aplikasi ini telah melewati tahap *security hardening*:
- **Autentikasi**: Login dengan session cookie (`HttpOnly`, `SameSite=Strict`).
- **Password hashing**: Menggunakan `crypto.scrypt` dengan salt per user.
- **Rate limit**: Maksimal 5 percobaan login gagal per akun (dan 25 per IP) dalam 5 menit.
- **Akun siswa/guru**: Dibuat oleh admin dengan password acak (bukan NIS) dan wajib diganti saat login pertama. Password hanya ditampilkan sekali untuk dicetak sebagai kartu akun. Login tidak lagi membuat akun otomatis.
- **Ganti password admin**: Bisa dilakukan kapan saja lewat menu **Pengaturan → Keamanan Akun Admin** (memasukkan password lama + password baru).
- **CSRF & XSS Protection**: Verifikasi Origin + sanitasi DOM (bebas dari inline `onclick`).
- **CSV Injection**: Netralisasi sel yang diawali karakter formula (`=`, `+`, `-`, `@`).
- **Localhost only**: Server bind ke `127.0.0.1` secara default.

---

## Instalasi

### Opsi A — Portable (Recommended, Tanpa Install)

Cocok untuk yang tidak mau ribet. **Tidak perlu install Node.js.**

1. Buka halaman [**Releases**](https://github.com/syurell-dev/web-perpus/releases/latest)
2. Download file **`app-windows-v1.5.1.zip`** (Windows) atau **`app-linux-v1.5.1.zip`** (Linux).
3. Extract ke folder manapun (misal `D:\Perpus`).
4. Dobel-klik **`start.bat`**.
5. Browser otomatis terbuka di `http://localhost:3000`.
6. **Password admin awal** tertulis di file `database/password-admin-first-login.txt`. Buka file itu, catat password-nya, lalu login dan ganti saat diminta. File otomatis dihapus setelah password diganti.

### Opsi B — Development (Untuk Kontribusi)

Butuh **Node.js 22+** (wajib, karena menggunakan `better-sqlite3` v13) dan **Git**.

```bash
# Clone repo
git clone https://github.com/syurell-dev/web-perpus.git
cd web-perpus

# Install dependencies
npm install

# Jalankan development server (auto-reload)
npm run dev

# Atau buka menu interaktif: status server, backup DB, tes, audit, dll.
npm run menu
```

---

## Cara Pakai

1. **Login**: Buka `http://localhost:3000`. Jika baru pertama kali, pakai password admin dari file `database/password-admin-first-login.txt`; setelah login akan diminta mengganti password. Password bisa diganti lagi kapan saja di **Pengaturan → Keamanan Akun Admin**.
2. **Tambah Data**: Masuk ke menu **Buku** atau **Anggota** untuk menambah data satu per satu, atau gunakan tombol **Import CSV** untuk data massal. Akun login anggota (password acak) otomatis dibuat dan dapat dicetak sebagai kartu dari tombol **Akun Massal**.
3. **Peminjaman Manual**: Buka menu **Peminjaman** → klik **Peminjaman Baru** → cari anggota & buku → Simpan.
4. **Peminjaman via Scan**: Buka menu **Scan Mode** → scan semua barcode buku → scan kartu anggota → otomatis tersimpan.
5. **Pengembalian**: Cukup scan buku yang dikembalikan lalu scan kartu anggota di **Scan Mode**.
6. **Cetak Kartu**: Masuk ke menu **Pengaturan** → pilih anggota → **Cetak Kartu Anggota**.

---

## Teknologi

| Layer | Teknologi |
|-------|-----------|
| **Backend** | Node.js + Express |
| **Database** | SQLite (`better-sqlite3`) |
| **Frontend** | HTML + Tailwind CSS + Vanilla JS |
| **Icons** | Lucide Icons (Lokal/Offline) |
| **Barcode** | JsBarcode (Lokal/Offline) |

---

## Struktur Project

```text
web-perpus/
├── middleware/          # Middleware Auth (session, CSRF)
├── public/              # Frontend (HTML, CSS, JS, Vendor)
│   ├── css/             # Stylesheet (termasuk print.css)
│   ├── img/             # Logo sekolah
│   ├── js/              # Logika per halaman
│   └── vendor/          # Library offline (Lucide, JsBarcode)
├── routes/              # API endpoints
├── test/                # Unit test keamanan (Node Test Runner)
├── utils/               # Helper (CSV parser)
├── database/            # File SQLite (auto-generated)
├── db.js                # Konfigurasi database & skema
├── server.js            # Entry point Express
└── package.json
```

---

## Menjalankan Test

Aplikasi ini dilengkapi dengan *test suite* untuk memverifikasi keamanan.

```bash
npm test
```

---

## Lisensi

Proyek ini dilindungi oleh lisensi Non-Komersial. Anda bebas menggunakan dan memodifikasi untuk keperluan pribadi/sekolah, namun DILARANG menjual atau mengomersialkan aplikasi ini. Lihat file LICENSE untuk detail.

---

## Author

**Syurell Hartono**
- GitHub: [@syurell-dev](https://github.com/syurell-dev)
- Project: [web-perpus](https://github.com/syurell-dev/web-perpus)

---

<div align="center">

**⭐ Kalau project ini bermanfaat, jangan lupa kasih bintang ya! ⭐**

Dibuat untuk **SMPN 1 Taman Sidoarjo**

</div>
