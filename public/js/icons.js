// public/js/icons.js
// Render ikon sedini mungkin (file ini dimuat di akhir <body>).
// Jangan tunggu DOMContentLoaded agar ikon tidak "pop-in" setelah halaman tampil.

function renderIcons() {
  if (window.lucide) window.lucide.createIcons();
}

// Langsung render saat file ini dieksekusi (DOM statis sudah selesai di-parse).
renderIcons();

// Render ulang untuk konten yang baru ditambahkan setelah halaman siap.
document.addEventListener('DOMContentLoaded', renderIcons);
window.addEventListener('load', renderIcons);

// Fungsi global agar bisa dipanggil dari file JS lain (misal setelah load tabel)
window.refreshIcons = renderIcons;
