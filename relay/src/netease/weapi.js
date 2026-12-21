// 网易云 weapi 加密（移植自 app/providers/netease.py 的 weapi_encrypt）。
//
// 性能策略：RSA 的随机 secKey 固定为常量，并预先算好 encSecKey（服务端只是解密它），
// 因此每次请求只做两层 AES-128-CBC（WebCrypto），不做任何 RSA 大数运算。
// FIXED_ENC_SEC_KEY 由 Python 以 pow(int.from_bytes(secKey[::-1]), 65537, N) 生成，
// 并由 test/weapi.test.js 用 BigInt 重新计算校验，防止常量被误改。

export const PRESET_KEY = "0CoJUm6Qyw8W8jud";
export const IV = "0102030405060708";
export const PUBKEY_HEX =
  "00e0b509f6259df8642dbc35662901477df22677ec152b5ff68ace615bb7b725152b3ab17a" +
  "876aea8a5aa76d2e417629ec4ee341f56135fccf695280104e0312ecbda92557c93870114a" +
  "f6c9d05c4f7f0c3685b7a46bee255932575cce10b424d813cfe4875d3e82047b97ddef5274" +
  "1d546b8e289dc6935b3ece0462db0a22b8e7";
export const RSA_E = 65537n;

export const FIXED_SEC_KEY = "8djzD13Ja8T3CHIJ";
export const FIXED_ENC_SEC_KEY =
  "bf80f0fce6a27b3171326ac527ee4f0f7f666cf126d033e2414197859dfc155ecd6c58d5b58690bb" +
  "0accdd83f7aa8f98a48f9b0bfb2b86ee4a0a148e535fa6a70afb4bd45aee442ca275c465182e18f6" +
  "5e9f396bdbb9a6af9e73ea78d817869319e559ba52f73a1dbd092b00ab37d49f9dfd79fe0558e8f0" +
  "cb6c9dc527f1c274";

const encoder = new TextEncoder();
const keyCache = new Map();

function getSubtle() {
  const subtle = globalThis.crypto && globalThis.crypto.subtle;
  if (!subtle) {
    throw new Error("当前运行环境缺少 WebCrypto（crypto.subtle），请使用 Node 18+ 并通过适配器启动");
  }
  return subtle;
}

async function importAesKey(keyText) {
  let p = keyCache.get(keyText);
  if (!p) {
    p = getSubtle().importKey("raw", encoder.encode(keyText), { name: "AES-CBC" }, false, ["encrypt"]);
    keyCache.set(keyText, p);
  }
  return p;
}

function bytesToBase64(bytes) {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

/** AES-128-CBC + PKCS7，返回 Base64 字符串。WebCrypto 的 AES-CBC 默认就是 PKCS7 填充。 */
async function aesCbcEncryptB64(data, keyText) {
  const key = await importAesKey(keyText);
  const buf = await getSubtle().encrypt({ name: "AES-CBC", iv: encoder.encode(IV) }, key, data);
  return bytesToBase64(new Uint8Array(buf));
}

/**
 * 按 weapi 规范加密请求体。
 * @param {Record<string, any>} payload
 * @returns {Promise<{params:string, encSecKey:string}>}
 */
export async function weapiEncrypt(payload) {
  const raw = encoder.encode(JSON.stringify(payload));
  const first = await aesCbcEncryptB64(raw, PRESET_KEY);
  const params = await aesCbcEncryptB64(encoder.encode(first), FIXED_SEC_KEY);
  return { params, encSecKey: FIXED_ENC_SEC_KEY };
}

/** 仅供测试：现算 encSecKey，用于校验常量。 */
export function computeEncSecKey(secKey) {
  const rev = [...secKey].reverse().join("");
  let n = 0n;
  for (const ch of rev) n = (n << 8n) | BigInt(ch.charCodeAt(0));
  const mod = BigInt(`0x${PUBKEY_HEX}`);
  let result = 1n;
  let base = n % mod;
  let e = RSA_E;
  while (e > 0n) {
    if (e & 1n) result = (result * base) % mod;
    base = (base * base) % mod;
    e >>= 1n;
  }
  return result.toString(16).padStart(256, "0");
}
