// 豆包视频地址解密（纯 JS 实现）
// 参考开源项目 doubao-nomark 的 video_crypto.py 逻辑：
// main_url 可能是 明文 https 地址 / Base64 包裹的地址 / qAAB 开头的 AES-128-CBC 加密令牌
(function (global) {
  'use strict';

  function hexToBytes(hex) {
    var out = new Uint8Array(hex.length / 2);
    for (var i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
    return out;
  }

  var QAAB_SALT = hexToBytes(
    '4dd4c2e6b83162090e52b3c7a6733ba4' +
    '1cb2462b829ab58a196b39db57177524' +
    'f49baf7f08e8d68d26a72e37c1a95a2f' +
    '1f05a51892aef2949732b62a38aadd58'
  );

  // ---------- GF(2^8) / S-box ----------
  function gfMul(a, b) {
    var p = 0;
    for (var i = 0; i < 8; i++) {
      if (b & 1) p ^= a;
      var hi = a & 0x80;
      a = (a << 1) & 0xff;
      if (hi) a ^= 0x1b;
      b >>= 1;
    }
    return p;
  }

  function gfInv(a) {
    if (a === 0) return 0;
    var r = 1, base = a, e = 254;
    while (e) {
      if (e & 1) r = gfMul(r, base);
      base = gfMul(base, base);
      e >>= 1;
    }
    return r;
  }

  function rotl8(x, s) {
    return ((x << s) | (x >> (8 - s))) & 0xff;
  }

  var SBOX = new Uint8Array(256);
  var INV_SBOX = new Uint8Array(256);
  (function () {
    for (var i = 0; i < 256; i++) {
      var inv = gfInv(i);
      SBOX[i] = (inv ^ rotl8(inv, 1) ^ rotl8(inv, 2) ^ rotl8(inv, 3) ^ rotl8(inv, 4) ^ 0x63) & 0xff;
    }
    for (var j = 0; j < 256; j++) INV_SBOX[SBOX[j]] = j;
  })();

  var RCON = [0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1b, 0x36];

  function expandKey(key) {
    var w = new Uint8Array(176);
    w.set(key, 0);
    for (var i = 4; i < 44; i++) {
      var t0 = w[(i - 1) * 4];
      var t1 = w[(i - 1) * 4 + 1];
      var t2 = w[(i - 1) * 4 + 2];
      var t3 = w[(i - 1) * 4 + 3];
      if (i % 4 === 0) {
        var tmp = t0;
        t0 = SBOX[t1] ^ RCON[i / 4 - 1];
        t1 = SBOX[t2];
        t2 = SBOX[t3];
        t3 = SBOX[tmp];
      }
      var p = (i - 4) * 4;
      w[i * 4] = w[p] ^ t0;
      w[i * 4 + 1] = w[p + 1] ^ t1;
      w[i * 4 + 2] = w[p + 2] ^ t2;
      w[i * 4 + 3] = w[p + 3] ^ t3;
    }
    return w;
  }

  function addRoundKey(s, w, round) {
    var off = round * 16;
    for (var i = 0; i < 16; i++) s[i] ^= w[off + i];
  }

  function invShiftRows(s) {
    var t = s[13]; s[13] = s[9]; s[9] = s[5]; s[5] = s[1]; s[1] = t;
    t = s[2]; s[2] = s[10]; s[10] = t;
    t = s[6]; s[6] = s[14]; s[14] = t;
    t = s[3]; s[3] = s[7]; s[7] = s[11]; s[11] = s[15]; s[15] = t;
  }

  function invSubBytes(s) {
    for (var i = 0; i < 16; i++) s[i] = INV_SBOX[s[i]];
  }

  function invMixColumns(s) {
    for (var c = 0; c < 4; c++) {
      var i = c * 4;
      var a0 = s[i], a1 = s[i + 1], a2 = s[i + 2], a3 = s[i + 3];
      s[i] = gfMul(a0, 14) ^ gfMul(a1, 11) ^ gfMul(a2, 13) ^ gfMul(a3, 9);
      s[i + 1] = gfMul(a0, 9) ^ gfMul(a1, 14) ^ gfMul(a2, 11) ^ gfMul(a3, 13);
      s[i + 2] = gfMul(a0, 13) ^ gfMul(a1, 9) ^ gfMul(a2, 14) ^ gfMul(a3, 11);
      s[i + 3] = gfMul(a0, 11) ^ gfMul(a1, 13) ^ gfMul(a2, 9) ^ gfMul(a3, 14);
    }
  }

  function decryptBlock(block, w) {
    var s = new Uint8Array(16);
    s.set(block, 0);
    addRoundKey(s, w, 10);
    for (var round = 9; round >= 1; round--) {
      invShiftRows(s);
      invSubBytes(s);
      addRoundKey(s, w, round);
      invMixColumns(s);
    }
    invShiftRows(s);
    invSubBytes(s);
    addRoundKey(s, w, 0);
    return s;
  }

  function aesCbcDecrypt(cipher, key, iv) {
    if (!cipher || !cipher.length || cipher.length % 16 !== 0) return null;
    var w = expandKey(key);
    var out = new Uint8Array(cipher.length);
    var prev = new Uint8Array(iv);
    for (var off = 0; off < cipher.length; off += 16) {
      var block = cipher.subarray(off, off + 16);
      var dec = decryptBlock(block, w);
      for (var i = 0; i < 16; i++) out[off + i] = dec[i] ^ prev[i];
      prev = block;
    }
    return out;
  }

  // ---------- base64 loose decode ----------
  function decodeBase64Loose(value) {
    var text = String(value || '').trim();
    if (!text) return null;
    var variants = [
      text,
      text.replace(/[$@#]/g, function (m) { return m === '$' ? '_' : m === '@' ? '/' : '.'; }),
      text.replace(/[$@#]/g, function (m) { return m === '$' ? '+' : m === '@' ? '/' : '='; })
    ];
    var seen = {};
    for (var vi = 0; vi < variants.length; vi++) {
      var candidate = variants[vi];
      if (!candidate || seen[candidate]) continue;
      seen[candidate] = true;
      var normalized = candidate.replace(/-/g, '+').replace(/_/g, '/');
      var pad = (4 - (normalized.length % 4)) % 4;
      for (var k = 0; k < pad; k++) normalized += '=';
      if (!/^[A-Za-z0-9+/]*={0,2}$/.test(normalized)) continue;
      try {
        var bin = atob(normalized);
        var arr = new Uint8Array(bin.length);
        for (var i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
        return arr;
      } catch (e) {
        // 换下一种映射
      }
    }
    return null;
  }

  function isHttpUrl(value) {
    return /^https?:\/\/[^\s]+$/i.test(value || '');
  }

  function bytesToUrl(value) {
    if (!value || !value.length) return '';
    for (var i = 0; i < value.length; i++) {
      var b = value[i];
      if (!(b === 9 || b === 10 || b === 13 || (b >= 32 && b <= 126))) return '';
    }
    var s = '';
    for (var j = 0; j < value.length; j++) s += String.fromCharCode(value[j]);
    s = s.trim();
    return isHttpUrl(s) ? s : '';
  }

  function stripPkcs7(value) {
    if (!value || !value.length) return value;
    var pad = value[value.length - 1];
    if (pad < 1 || pad > 16 || pad > value.length) return value;
    for (var i = value.length - pad; i < value.length; i++) {
      if (value[i] !== pad) return value;
    }
    return value.subarray(0, value.length - pad);
  }

  function sha512(bytes) {
    return global.crypto.subtle.digest('SHA-512', bytes).then(function (buf) {
      return new Uint8Array(buf);
    });
  }

  function decodeQaabToken(token, keySeed) {
    var data = decodeBase64Loose(token);
    var seed = decodeBase64Loose(keySeed);
    if (!data || !seed) return Promise.resolve('');

    var seed32 = seed.length > 32 ? seed.subarray(0, 32) : seed;
    return sha512(seed32).then(function (firstDigest) {
      var input = new Uint8Array(firstDigest.length + QAAB_SALT.length);
      input.set(firstDigest, 0);
      input.set(QAAB_SALT, firstDigest.length);
      return sha512(input);
    }).then(function (material) {
      var key = material.subarray(0, 16);
      var iv = material.subarray(16, 32);
      var attempts = [];
      if (data[0] === 0xa8 && data[1] === 0x00 && data[2] === 0x01 && data[3] === 0x00) {
        attempts.push([data.subarray(4), key, iv]);
        attempts.push([data.subarray(4), iv, key]);
        if (data.length > 36) {
          attempts.push([data.subarray(36), key, data.subarray(20, 36)]);
          attempts.push([data.subarray(36), key, iv]);
        }
      } else {
        attempts.push([data, key, iv]);
      }
      for (var i = 0; i < attempts.length; i++) {
        var payload = attempts[i][0];
        if (!payload || !payload.length || payload.length % 16 !== 0) continue;
        var plain = aesCbcDecrypt(payload, attempts[i][1], attempts[i][2]);
        if (!plain) continue;
        var url = bytesToUrl(plain) || bytesToUrl(stripPkcs7(plain));
        if (url) return url;
      }
      return '';
    });
  }

  function decodeMainUrl(token, keySeed) {
    token = String(token || '').trim();
    if (isHttpUrl(token)) return Promise.resolve(token);
    var decoded = decodeBase64Loose(token);
    if (decoded) {
      var plain = bytesToUrl(decoded);
      if (plain) return Promise.resolve(plain);
    }
    if (token.indexOf('qAAB') === 0 && keySeed) {
      return decodeQaabToken(token, keySeed);
    }
    return Promise.resolve('');
  }

  global.DoubaoVideoCrypto = {
    decodeMainUrl: decodeMainUrl,
    decodeQaabToken: decodeQaabToken,
    decodeBase64Loose: decodeBase64Loose,
    aesCbcDecrypt: aesCbcDecrypt,
    SBOX: SBOX
  };
})(typeof self !== 'undefined' ? self : globalThis);
