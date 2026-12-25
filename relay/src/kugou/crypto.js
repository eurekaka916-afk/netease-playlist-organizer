// 酷狗音乐纯 JS 签名、零填充 BigInt RSA 加密与 Cookie 解析工具。
import { bytesToHex, md5Hex, toBytes } from "../hash.js";
import { MAX_COOKIE_CHARS, parseCookieString } from "../netease/cookies.js";

export { md5Hex };

export const KG_APPID = 1005;
export const KG_QR_APPID = 1001;
export const KG_SRCAPPID = 2919;
export const KG_CLIENTVER = 20489;

const WEB_SALT = "NVPh5oo715z5DIWAeQlhMDsWXXQV4hwt";
const ANDROID_SALT = "OIlwieks28dk2k092lksi2UIkp";

// 对应 proto_ref/kg/crypto.js 中 publicRasKey 的 1024-bit 模数（已与 OpenSSL RSA_NO_PADDING 对拍验证）
export const KG_RSA_MOD_HEX =
  "c8006ed03842d2628209bd314984ca5ed6cfe06e30c95f9d4704d9c49791d7a935ba950ecb0bc8ebf5f5994f0bac927a" +
  "7eb151b3c1de343303fa539c83136eccfd7d7e511e2dbce18eaa9f784c9b50d443e75865979e0a5e216e46c684066a8d" +
  "6b998580bbaa22d73f5790286bb14742e83244e44db6d707ffe162c5c7002d45";
export const KG_RSA_E = 65537n;

/** 酷狗 Web 端请求 signature 签名（按 key=value 字典序排列）。 */
export function signatureWebParams(params, data = "") {
  const ps = Object.keys(params)
    .filter((k) => params[k] !== undefined && params[k] !== null)
    .map((k) => `${k}=${params[k]}`)
    .sort()
    .join("");
  return md5Hex(`${WEB_SALT}${ps}${data || ""}${WEB_SALT}`);
}

/** 酷狗 Android 端请求 signature 签名（按 key 字典序排列，对象值 JSON 序列化）。 */
export function signatureAndroidParams(params, data = "") {
  const ps = Object.keys(params)
    .filter((k) => params[k] !== undefined && params[k] !== null)
    .sort()
    .map((k) => {
      const v = params[k];
      return `${k}=${typeof v === "object" ? JSON.stringify(v) : v}`;
    })
    .join("");
  return md5Hex(`${ANDROID_SALT}${ps}${data || ""}${ANDROID_SALT}`);
}

/** 酷狗右侧零填充裸 RSA-1024 加密（用于 /v3/get_my_info 等接口的 p 字段），返回 256 位小写十六进制。 */
export function kugouRsaEncrypt(data) {
  const raw = typeof data === "object" && !(data instanceof Uint8Array) ? toBytes(JSON.stringify(data)) : toBytes(data);
  const keyBytes = 128;
  if (raw.length > keyBytes) {
    throw new Error("RSA 待加密数据长度超过 128 字节上限");
  }
  const padded = new Uint8Array(keyBytes);
  padded.set(raw);

  const mod = BigInt(`0x${KG_RSA_MOD_HEX}`);
  let base = BigInt(`0x${bytesToHex(padded)}`) % mod;
  let result = 1n;
  let exp = KG_RSA_E;
  while (exp > 0n) {
    if (exp & 1n) result = (result * base) % mod;
    base = (base * base) % mod;
    exp >>= 1n;
  }
  return result.toString(16).padStart(256, "0");
}

/**
 * 解析酷狗音乐登录 Cookie 字符串。
 * 支持顶层 `userid`/`KugooID` + `token`/`t`，也兼容浏览器 `Kugoo=KugooID=...&t=...` 复合项。
 */
export function parseKugouCookie(raw) {
  if (typeof raw !== "string" || !raw.trim() || raw.length > MAX_COOKIE_CHARS) return null;
  const c = parseCookieString(raw);
  let sub = null;
  if (c.Kugoo && c.Kugoo.includes("=")) {
    sub = new URLSearchParams(c.Kugoo);
  }
  const rawUid =
    c.userid ||
    c.KugooID ||
    c.kugooid ||
    (sub && (sub.get("KugooID") || sub.get("userid"))) ||
    "";
  const strUserid = String(rawUid).trim();
  if (!/^[1-9]\d{0,19}$/.test(strUserid)) return null;

  const token = String(
    c.token || c.t || (sub && (sub.get("token") || sub.get("t"))) || "",
  ).trim();
  if (!token) return null;

  const mid = String(c.mid || c.kg_mid || "").trim();
  const dfid = String(c.dfid || c.kg_dfid || "-").trim() || "-";
  const asNum = Number(strUserid);
  const userid = Number.isSafeInteger(asNum) ? asNum : strUserid;

  return {
    raw: c,
    userid,
    str_userid: strUserid,
    token,
    mid,
    dfid,
  };
}

export function serializeKugouCookie(cookie) {
  const parts = [`userid=${cookie.str_userid}`, `token=${cookie.token}`];
  if (cookie.mid) parts.push(`mid=${cookie.mid}`);
  if (cookie.dfid && cookie.dfid !== "-") parts.push(`dfid=${cookie.dfid}`);
  return parts.join("; ");
}
