// ================================================================
// utils/akun.js — Pembuat password acak untuk akun anggota
// ================================================================
const crypto = require('crypto');

// Tanpa karakter yang mudah tertukar (0/O, 1/l/I) agar mudah dibaca
// saat dicetak di kartu akun.
const PASSWORD_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';

function generatePassword(length = 8) {
  let out = '';
  for (let i = 0; i < length; i++) {
    out += PASSWORD_ALPHABET[crypto.randomInt(PASSWORD_ALPHABET.length)];
  }
  return out;
}

module.exports = { generatePassword };
