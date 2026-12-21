// 登录接口：扫码（页面主推）与 Cookie（自部署或进阶用户备用）。
import { RelayError, badRequest, unauthorized, upstreamError } from "../errors.js";
import { parseUnikey } from "../validate.js";
import {
  DEFAULT_COOKIES,
  collectSetCookies,
  parseCookieBlob,
  parseLoginInput,
  serializeCookie,
} from "../netease/cookies.js";
import { renderQrSvg } from "../qr.js";
import { VERIFY_CODES } from "../netease/client.js";

const NEED_VERIFY_MESSAGE =
  "网易云要求额外的安全验证，这里无法完成，请稍后再试，或换个网络再试";

function needVerify() {
  return new RelayError(403, "NEED_VERIFY", NEED_VERIFY_MESSAGE);
}

/** 合并登录响应里的 Cookie（响应头优先，其次响应体 cookie 字段），并补齐默认项。 */
function buildLoginCookie(setCookies, bodyCookie) {
  const merged = { ...parseCookieBlob(bodyCookie), ...setCookies };
  return { ...DEFAULT_COOKIES, ...merged };
}

export async function qrCreate(ctx) {
  const unikey = await ctx.ne.qrCreate();
  const qrUrl = `https://music.163.com/login?codekey=${unikey}`;
  return { unikey, qr_url: qrUrl, qr_svg: renderQrSvg(qrUrl) };
}

const QR_MESSAGES = {
  800: "二维码已过期，请重新获取",
  801: "等待扫码",
  802: "已扫码，请在手机上点击确认登录",
  803: "登录成功",
  8821: NEED_VERIFY_MESSAGE,
};

export async function qrCheck(ctx) {
  const unikey = parseUnikey(ctx.query.get("unikey"));
  const { data, setCookies } = await ctx.ne.qrCheck(unikey);
  const code = data.code;
  if (!Object.prototype.hasOwnProperty.call(QR_MESSAGES, code)) {
    throw upstreamError(`扫码状态异常（网易云返回 ${code}），请重新获取二维码`);
  }
  if (code === 803) {
    const cookie = buildLoginCookie(setCookies, data.cookie);
    if (!cookie.MUSIC_U) throw upstreamError("扫码成功了，但没有拿到登录信息，请重新生成二维码再试一次");
    if (!cookie.__csrf) {
      const extra = await ctx.ne.fetchCsrfCookies(cookie);
      if (extra.__csrf) cookie.__csrf = extra.__csrf;
    }
    let account = null;
    try {
      account = await ctx.ne.getAccount(cookie);
    } catch {
      account = null; // 二维码已被消费，宁可返回凭证，账号信息让客户端稍后用 /v1/me 补取
    }
    return { code, message: QR_MESSAGES[803], cookie: serializeCookie(cookie), account };
  }
  const out = { code, message: QR_MESSAGES[code] };
  if (code === 802) {
    out.nickname = data.nickname || "";
    out.avatar = data.avatarUrl || "";
  }
  return out;
}

export async function cookieLogin(ctx) {
  const parsed = parseLoginInput(ctx.body.raw);
  if (!parsed) {
    throw badRequest("没有找到 MUSIC_U，请确认复制的是 music.163.com 下的 MUSIC_U 或完整 Cookie");
  }
  const cookie = { ...DEFAULT_COOKIES, ...parsed };
  if (!cookie.__csrf) {
    const extra = await ctx.ne.fetchCsrfCookies(cookie);
    if (extra.__csrf) cookie.__csrf = extra.__csrf;
  }
  const account = await ctx.ne.getAccount(cookie);
  if (!account) {
    throw unauthorized("Cookie 验证失败或已过期，请在浏览器重新登录网易云后再复制 MUSIC_U");
  }
  return { cookie: serializeCookie(cookie), account };
}

// 供测试引用
export { collectSetCookies };
