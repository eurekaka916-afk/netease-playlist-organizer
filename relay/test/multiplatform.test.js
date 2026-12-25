// 多平台单元测试：覆盖 QQ 音乐、酷狗音乐、网易云搜歌、/v1/resolve 防 SSRF 短链解析与新凭证日志脱敏。
import test from "node:test";
import assert from "node:assert/strict";
import { createHash, publicEncrypt, constants as cryptoConstants } from "node:crypto";
import { createHandler } from "../src/core.js";
import { createMemoryCache } from "../src/cache.js";
import { md5Hex, sha1Hex } from "../src/hash.js";
import { redact } from "../src/log.js";
import { hash33, parseQqCookie, zzcSign } from "../src/qqmusic/sign.js";
import {
  kugouRsaEncrypt,
  parseKugouCookie,
  signatureAndroidParams,
  signatureWebParams,
} from "../src/kugou/crypto.js";
import { decryptWeapi, jsonRes } from "./helpers.js";

const KG_PUBLIC_PEM =
  "-----BEGIN PUBLIC KEY-----\n" +
  "MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDIAG7QOELSYoIJvTFJhMpe1s/gbjDJX51HBNnEl5HXqTW6lQ7LC8jr9fWZTwusknp+sVGzwd40MwP6U5yDE27M/X1+UR4tvOGOqp94TJtQ1EPnWGWXngpeIW5GxoQGao1rmYWAu6oi1z9XkChrsUdC6DJE5E221wf/4WLFxwAtRQIDAQAB\n" +
  "-----END PUBLIC KEY-----";

function pyReferenceZzcSign(payload) {
  const p1 = [23, 14, 6, 36, 16, 7, 19];
  const p2 = [16, 1, 32, 12, 19, 27, 8, 5];
  const scramble = [89, 39, 179, 150, 218, 82, 58, 252, 177, 52, 186, 123, 120, 64, 242, 133, 143, 161, 121, 179];
  const hex = createHash("sha1").update(payload, "utf8").digest("hex").toUpperCase();
  const part1 = p1.map((i) => hex[i]).join("");
  const part2 = p2.map((i) => hex[i]).join("");
  const part3 = Buffer.alloc(20);
  for (let i = 0; i < 20; i++) {
    part3[i] = scramble[i] ^ parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  const b64 = part3.toString("base64").replace(/[\\/+=]/g, "");
  return `zzc${part1}${b64}${part2}`.toLowerCase();
}

function pyReferenceHash33(str, seed = 0) {
  let h = BigInt(seed);
  for (let i = 0; i < str.length; i++) {
    h = (h << 5n) + h + BigInt(str.charCodeAt(i));
  }
  return Number(h & 2147483647n);
}

function makeMultiRelay({ handlerFn, env = {}, now } = {}) {
  const calls = [];
  const logs = [];
  const logger = {
    info: (...a) => logs.push(a.join(" ")),
    error: (...a) => logs.push(a.map((x) => (x instanceof Error ? `${x.name}: ${x.message}` : String(x))).join(" ")),
  };
  const handler = createHandler({
    cache: createMemoryCache(),
    env: {
      RATE_LIMIT_READ: "100000",
      RATE_LIMIT_WIKI: "100000",
      RATE_LIMIT_WRITE: "100000",
      RATE_LIMIT_LOGIN: "100000",
      ...env,
    },
    fetchImpl: async (url, init = {}) => {
      const u = new URL(url);
      const headers = new Headers(init.headers || {});
      const rawBody = init.body !== undefined ? String(init.body) : "";
      let jsonBody = null;
      if (rawBody && (headers.get("content-type") || "").includes("application/json")) {
        try {
          jsonBody = JSON.parse(rawBody);
        } catch {
          jsonBody = null;
        }
      }
      const call = {
        url: u.href,
        host: u.hostname,
        path: u.pathname,
        query: u.searchParams,
        method: (init.method || "GET").toUpperCase(),
        redirect: init.redirect || "follow",
        headers,
        rawBody,
        jsonBody,
      };
      calls.push(call);
      if (!handlerFn) throw new Error(`未配置假上游：${call.method} ${call.url}`);
      const out = await handlerFn(call);
      return out instanceof Response ? out : jsonRes(out);
    },
    logger,
    now,
    sleep: async () => {},
    random: () => 0.25,
  });

  async function call(path, { method = "GET", headers = {}, json, origin, ip = "1.2.3.4" } = {}) {
    const h = new Headers(headers);
    if (origin) h.set("origin", origin);
    let body;
    if (json !== undefined) {
      body = JSON.stringify(json);
      h.set("content-type", "application/json");
    }
    const res = await handler(new Request(`http://relay.test${path}`, { method, headers: h, body }), { ip });
    const text = await res.text();
    return { status: res.status, headers: res.headers, json: text ? JSON.parse(text) : null, text };
  }

  return { call, calls, logs };
}

// ---------- 纯 JS 密码学原语与签名对拍 ----------

test("纯 JS md5Hex 与 sha1Hex 与 Node crypto 逐字节一致（含空串、多分组与中文）", () => {
  const samples = [
    "",
    "a",
    "abc",
    "message digest",
    "abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ!@#$%^&*()",
    "晴天 - 周杰伦 / 叶惠美 2003-07-31".repeat(5),
    "x".repeat(55),
    "x".repeat(56),
    "x".repeat(64),
    "x".repeat(129),
  ];
  for (const s of samples) {
    assert.equal(md5Hex(s), createHash("md5").update(s, "utf8").digest("hex"), `MD5 不一致: len=${s.length}`);
    assert.equal(sha1Hex(s), createHash("sha1").update(s, "utf8").digest("hex"), `SHA1 不一致: len=${s.length}`);
  }
});

test("QQ 音乐 zzcSign 与 hash33 与参考实现完全一致", () => {
  const payloads = [
    JSON.stringify({ comm: { ct: "24", cv: "4747474" }, req_0: { module: "a", method: "b", param: { q: "晴天" } } }),
    '{"hello":"world","num":123456789}',
    "长负载测试".repeat(40),
  ];
  for (const p of payloads) {
    const got = zzcSign(p);
    assert.equal(got, pyReferenceZzcSign(p));
    assert.match(got, /^zzc[a-z0-9]+$/);
  }

  const tokens = [
    ["", 0],
    ["Q_H_L_5abc123XYZ_long_musickey_token_9876543210", 5381],
    ["qrsig_very_long_string_".repeat(6), 0],
  ];
  for (const [s, seed] of tokens) {
    assert.equal(hash33(s, seed), pyReferenceHash33(s, seed));
  }
});

test("酷狗 Web/Android 签名与右侧零填充 BigInt RSA 与参考实现一致", () => {
  const webSig = signatureWebParams({ appid: 1001, clienttime: 1700000000, plat: 4 });
  const expectedWeb = createHash("md5")
    .update("NVPh5oo715z5DIWAeQlhMDsWXXQV4hwtappid=1001clienttime=1700000000plat=4NVPh5oo715z5DIWAeQlhMDsWXXQV4hwt")
    .digest("hex");
  assert.equal(webSig, expectedWeb);

  const body = JSON.stringify({ userid: 99, listid: 5 });
  const androidSig = signatureAndroidParams({ b: 2, a: 1, obj: { k: "v" } }, body);
  const expectedAndroid = createHash("md5")
    .update(`OIlwieks28dk2k092lksi2UIkpa=1b=2obj={"k":"v"}${body}OIlwieks28dk2k092lksi2UIkp`)
    .digest("hex");
  assert.equal(androidSig, expectedAndroid);

  const plainObj = { token: "tok_secret_123", clienttime: 1700000000 };
  const padded = Buffer.alloc(128);
  Buffer.from(JSON.stringify(plainObj), "utf8").copy(padded);
  const expectedRsa = publicEncrypt(
    { key: KG_PUBLIC_PEM, padding: cryptoConstants.RSA_NO_PADDING },
    padded,
  ).toString("hex");
  assert.equal(kugouRsaEncrypt(plainObj), expectedRsa);
});

test("QQ 与酷狗 Cookie 解析：支持多种字段名，缺关键字段返回 null", () => {
  const qq1 = parseQqCookie("uin=o012345678; qm_keyst=Q_H_L_secretkey; euin=ENCUIN123");
  assert.equal(qq1.str_musicid, "12345678");
  assert.equal(qq1.musicid, 12345678);
  assert.equal(qq1.musickey, "Q_H_L_secretkey");
  assert.equal(qq1.euin, "ENCUIN123");

  const qqWx = parseQqCookie("wxuin=1152921504606846977; qqmusic_key=W_X_wxsecret");
  assert.equal(qqWx.str_musicid, "1152921504606846977");
  assert.equal(qqWx.login_type, 1);
  assert.equal(parseQqCookie("uin=12345678"), null);
  assert.equal(parseQqCookie("qm_keyst=onlykey"), null);

  const kg1 = parseKugouCookie("userid=888999; token=abcdef1234567890; mid=m1");
  assert.equal(kg1.userid, 888999);
  assert.equal(kg1.token, "abcdef1234567890");
  const kg2 = parseKugouCookie("Kugoo=KugooID=777666&t=subtoken999");
  assert.equal(kg2.userid, 777666);
  assert.equal(kg2.token, "subtoken999");
  assert.equal(parseKugouCookie("userid=888999"), null);
});

test("非法 platform 参数返回 400 BAD_PLATFORM", async () => {
  const r = makeMultiRelay();
  const a = await r.call("/v1/playlist?platform=spotify&id=123");
  assert.equal(a.status, 400);
  assert.equal(a.json.error.code, "BAD_PLATFORM");

  const b = await r.call("/v1/me", { headers: { "x-platform": "unknown" } });
  assert.equal(b.status, 400);
  assert.equal(b.json.error.code, "BAD_PLATFORM");
});

// ---------- QQ 音乐全链路测试 ----------

const QQ_COOKIE = "uin=80012345; qm_keyst=Q_H_L_test_secret_key_999; euin=owCFoKCS";

test("QQ 音乐：QQ 与微信双通道扫码创建及 OAuth 换票登录", async () => {
  let ptState = 66;
  const r = makeMultiRelay({
    handlerFn: async (call) => {
      if (call.host === "ssl.ptlogin2.qq.com" && call.path === "/ptqrshow") {
        return new Response(new Uint8Array([137, 80, 78, 71]), {
          status: 200,
          headers: { "content-type": "image/png", "set-cookie": "qrsig=qrsig_abcd12345678; Path=/; Secure" },
        });
      }
      if (call.host === "ssl.ptlogin2.qq.com" && call.path === "/ptqrlogin") {
        assert.equal(call.query.get("ptqrtoken"), String(hash33("qrsig_abcd12345678", 0)));
        if (ptState === 66) return new Response("ptuiCB('66','0','','0','二维码未失效','')", { status: 200 });
        if (ptState === 67) return new Response("ptuiCB('67','0','','0','认证中','杰伦迷')", { status: 200 });
        return new Response(
          "ptuiCB('0','0','https://ssl.ptlogin2.graph.qq.com/check_sig?uin=80012345&ptsigx=SIGX999&s_url=x','0','登录成功','杰伦迷')",
          { status: 200 },
        );
      }
      if (call.host === "ssl.ptlogin2.graph.qq.com" && call.path === "/check_sig") {
        assert.equal(call.redirect, "manual");
        return new Response(null, {
          status: 302,
          headers: {
            location: "https://graph.qq.com/oauth2.0/login_jump",
            "set-cookie": "p_skey=pskey_secret_abc; Path=/",
          },
        });
      }
      if (call.host === "graph.qq.com" && call.path === "/oauth2.0/authorize") {
        assert.equal(call.redirect, "manual");
        return new Response(null, {
          status: 302,
          headers: { location: "https://y.qq.com/portal/wx_redirect.html?code=OAUTH_CODE_777&state=state" },
        });
      }
      if (call.host === "open.weixin.qq.com" && call.path === "/connect/qrconnect") {
        return new Response('<html><img src="/connect/qrcode/wx_uuid_12345678" />uuid=wx_uuid_12345678"</html>');
      }
      if (call.host === "open.weixin.qq.com" && call.path === "/connect/qrcode/wx_uuid_12345678") {
        return new Response(new Uint8Array([255, 216, 255, 224]), {
          status: 200,
          headers: { "content-type": "image/jpeg" },
        });
      }
      if (call.host === "lp.open.weixin.qq.com" && call.path === "/connect/l/qrconnect") {
        return new Response("window.wx_errcode=405;window.wx_code='WX_AUTH_CODE_888';");
      }
      if (call.host === "u.y.qq.com" && call.path === "/cgi-bin/musics.fcg") {
        assert.equal(call.query.get("sign"), zzcSign(call.rawBody));
        const req0 = call.jsonBody.req_0;
        if (req0.module === "QQConnectLogin.LoginServer" && req0.method === "QQLogin") {
          assert.equal(req0.param.code, "OAUTH_CODE_777");
          return {
            code: 0,
            req_0: {
              code: 0,
              data: { musicid: 80012345, musickey: "Q_H_L_logged_in", encryptUin: "EUIN88", nick: "杰伦迷", logo: "https://p/q.jpg" },
            },
          };
        }
        if (req0.module === "music.login.LoginServer" && req0.method === "Login") {
          assert.equal(req0.param.code, "WX_AUTH_CODE_888");
          return {
            code: 0,
            req_0: {
              code: 0,
              data: { str_musicid: "1152921504606846977", musickey: "W_X_wx_key", nick: "微信乐迷" },
            },
          };
        }
      }
      throw new Error(`未处理请求: ${call.url}`);
    },
  });

  // QQ 扫码
  const qr = await r.call("/v1/auth/qr/create?platform=qq", { method: "POST", json: { qr_type: "qq" } });
  assert.equal(qr.status, 200);
  assert.equal(qr.json.data.unikey, "qq:qrsig_abcd12345678");
  assert.match(qr.json.data.qr_image, /^data:image\/png;base64,/);

  const c801 = await r.call("/v1/auth/qr/check?platform=qq&unikey=qq:qrsig_abcd12345678");
  assert.equal(c801.json.data.code, 801);

  ptState = 67;
  const c802 = await r.call("/v1/auth/qr/check?platform=qq&unikey=qq:qrsig_abcd12345678");
  assert.equal(c802.json.data.code, 802);
  assert.equal(c802.json.data.nickname, "杰伦迷");

  ptState = 0;
  const c803 = await r.call("/v1/auth/qr/check?platform=qq&unikey=qq:qrsig_abcd12345678");
  assert.equal(c803.json.data.code, 803);
  assert.ok(c803.json.data.cookie.includes("uin=80012345"));
  assert.ok(c803.json.data.cookie.includes("qm_keyst=Q_H_L_logged_in"));
  assert.deepEqual(c803.json.data.account, {
    user_id: "80012345",
    nickname: "杰伦迷",
    avatar_url: "https://p/q.jpg",
    platform: "qq",
  });

  // 微信扫码
  const wxQr = await r.call("/v1/auth/qr/create", { method: "POST", json: { platform: "qq", qr_type: "wx" } });
  assert.equal(wxQr.json.data.unikey, "wx:wx_uuid_12345678");
  assert.match(wxQr.json.data.qr_image, /^data:image\/jpeg;base64,/);

  const wx803 = await r.call("/v1/auth/qr/check?platform=qq&unikey=wx:wx_uuid_12345678");
  assert.equal(wx803.json.data.code, 803);
  assert.equal(wx803.json.data.account.user_id, "1152921504606846977");
});

test("QQ 音乐：歌单分页拉取、自建列表（前置我喜欢）、新建/加歌/删歌、dir_201 写保护与搜歌", async () => {
  let writeCalls = 0;
  const r = makeMultiRelay({
    handlerFn: async (call) => {
      if (call.host === "c6.y.qq.com" && call.path === "/rsc/fcgi-bin/fcg_get_profile_homepage.fcg") {
        return { code: 0, data: { creator: { nick: "阿杰", headpic: "https://p/aj.jpg", encrypt_uin: "owCFoKCS" } } };
      }
      if (call.host === "c.y.qq.com" && call.path === "/splcloud/fcgi-bin/smartbox_new.fcg") {
        return {
          code: 0,
          data: {
            song: {
              count: 2,
              itemlist: [
                { id: "999", mid: "000wrong", name: "晴天", singer: "路人翻唱" },
                { id: "102065756", mid: "0039MnYb0qxYhV", name: "晴天", singer: "周杰伦" },
              ],
            },
          },
        };
      }
      if (call.host === "u.y.qq.com" && call.path === "/cgi-bin/musics.fcg") {
        assert.equal(call.query.get("sign"), zzcSign(call.rawBody));
        const { module, method, param } = call.jsonBody.req_0;
        if (module === "music.musicasset.PlaylistBaseRead" && method === "GetPlaylistByUin") {
          return {
            code: 0,
            req_0: {
              code: 0,
              data: {
                v_playlist: [
                  { dirId: 201, tid: 1111111, dirName: "我喜欢", songNum: 12 },
                  { dirId: 15, tid: 7890001, dirName: "通勤歌单", songNum: 2, dirShow: 1 },
                ],
              },
            },
          };
        }
        if (module === "music.srfDissInfo.DissInfo" && method === "CgiGetDiss") {
          if (param.song_begin === 0) {
            return {
              code: 0,
              req_0: {
                code: 0,
                data: {
                  dirinfo: { title: "华语经典", songnum: 2 },
                  total_song_num: 2,
                  hasmore: 1,
                  songlist: [
                    {
                      id: 102065756,
                      mid: "0039MnYb0qxYhV",
                      type: 0,
                      title: "晴天",
                      subtitle: "电影《不能说的秘密》插曲",
                      singer: [{ name: "周杰伦" }],
                      album: { name: "叶惠美", time_public: "2003-07-31" },
                      interval: 269,
                      genre: 1,
                      language: 0,
                      bpm: 68,
                      pay: { pay_play: 1 },
                    },
                  ],
                },
              },
            };
          }
          return {
            code: 0,
            req_0: {
              code: 0,
              data: {
                total_song_num: 2,
                hasmore: 0,
                songlist: [
                  {
                    id: 102065757,
                    mid: "004abc",
                    type: 0,
                    title: "七里香",
                    singer: [{ name: "周杰伦" }],
                    album: { name: "七里香" },
                    interval: 299,
                    pay: { pay_play: 0 },
                  },
                ],
              },
            },
          };
        }
        if (module === "music.musicasset.PlaylistBaseWrite" && method === "AddPlaylist") {
          return { code: 0, req_0: { code: 0, data: { retCode: 0, result: { tid: 7890099, dirId: 28, dirName: param.dirName } } } };
        }
        if (module === "music.musicasset.PlaylistDetailWrite") {
          writeCalls++;
          assert.ok(param.dirId === 15 || param.dirId === 28);
          return { code: 0, req_0: { code: 0, data: { retCode: 0 } } };
        }
      }
      throw new Error(`未处理 QQ 请求: ${call.url}`);
    },
  });

  const authHeaders = { "x-platform": "qq", "x-auth-cookie": QQ_COOKIE };

  // 歌单读取与曲目结构统一
  const pl = await r.call("/v1/playlist?platform=qq&id=7890001");
  assert.equal(pl.status, 200);
  assert.equal(pl.json.data.songs.length, 2);
  const s0 = pl.json.data.songs[0];
  assert.equal(s0.id, "qq:102065756");
  assert.equal(s0.raw_id, "102065756");
  assert.equal(s0.qq_mid, "0039MnYb0qxYhV");
  assert.equal(s0.platform, "qq");
  assert.deepEqual(s0.artists, ["周杰伦"]);
  assert.equal(s0.album, "叶惠美");
  assert.equal(s0.dt, 269000);
  assert.equal(s0.playable, "vip");
  assert.deepEqual(s0.native_wiki.genres, ["流行"]);
  assert.equal(s0.native_wiki.language, "国语");
  assert.equal(s0.native_wiki.bpm, 68);
  assert.equal(s0.native_wiki.ost.length, 1);

  // 我的歌单：首项固定为 qq:dir_201「我喜欢」且 specialType=5
  const myPls = await r.call("/v1/me/playlists", { headers: authHeaders });
  assert.equal(myPls.status, 200);
  assert.equal(myPls.json.data.playlists.length, 2);
  assert.equal(myPls.json.data.playlists[0].id, "qq:dir_201");
  assert.equal(myPls.json.data.playlists[0].specialType, 5);
  assert.equal(myPls.json.data.playlists[0].is_liked, true);
  assert.equal(myPls.json.data.playlists[1].id, "qq:7890001");

  // 写保护：qq:dir_201、我喜欢对应的 tid 以及非本人歌单全部拦截为 403 PROTECTED_PLAYLIST
  for (const blockedPid of ["qq:dir_201", "dir_201", "qq:1111111", "qq:9999999"]) {
    const blocked = await r.call("/v1/playlist/add", {
      method: "POST",
      headers: authHeaders,
      json: { pid: blockedPid, track_ids: ["qq:102065756"] },
    });
    assert.equal(blocked.status, 403, blockedPid);
    assert.equal(blocked.json.error.code, "PROTECTED_PLAYLIST");
  }
  assert.equal(writeCalls, 0);

  // 合法自建歌单与新建歌单立刻写入
  const addOk = await r.call("/v1/playlist/add", {
    method: "POST",
    headers: authHeaders,
    json: { pid: "qq:7890001", track_ids: ["qq:102065756", 102065757] },
  });
  assert.equal(addOk.status, 200);
  assert.deepEqual(addOk.json.data, { added: 2 });

  const created = await r.call("/v1/playlist/create", {
    method: "POST",
    headers: authHeaders,
    json: { name: "新整理歌单", privacy: true },
  });
  assert.equal(created.status, 200);
  assert.equal(created.json.data.id, "qq:7890099");

  const delOk = await r.call("/v1/playlist/remove", {
    method: "POST",
    headers: authHeaders,
    json: { pid: "qq:7890099", track_ids: ["qq:102065756"] },
  });
  assert.equal(delOk.status, 200);
  assert.deepEqual(delOk.json.data, { removed: 1 });
  assert.equal(writeCalls, 2);

  // 搜歌评分：优先匹配歌手一致的周杰伦原版而非路人翻唱
  const searchRes = await r.call("/v1/search?platform=qq&title=%E6%99%B4%E5%A4%A9&artist=%E5%91%A8%E6%9D%B0%E4%BC%A6");
  assert.equal(searchRes.status, 200);
  assert.equal(searchRes.json.data.matched, true);
  assert.equal(searchRes.json.data.track.id, "qq:102065756");
  assert.deepEqual(searchRes.json.data.track.artists, ["周杰伦"]);
});

// ---------- 酷狗音乐全链路测试 ----------

const KG_COOKIE = "userid=654321; token=kg_secret_token_abcdef123456";
const HASH_A = "B3A52A7A958BF0AED0EBFBA2E9A818B7";
const HASH_B = "C4B63B8B069CF1BFE1FCGCB3F0B929C8".replace("G", "A");

test("酷狗音乐：全部网关路由 + x-router、扫码、三种歌单读取、歌手歌名拆分、list_2 写保护与无 fileid 回查删歌", async () => {
  let qrStatus = 1;
  let deleteCalls = 0;
  let listFileCalls = 0;

  const r = makeMultiRelay({
    handlerFn: async (call) => {
      if (call.host === "www.kugou.com" && call.path === "/yy/special/single/3957557.html") {
        return new Response(
          "<html><head><title>粤语怀旧金曲_歌单-酷狗音乐</title></head><body>var gid='collection_3_1330096768_117_0';</body></html>",
        );
      }
      assert.ok(
        call.host === "gateway.kugou.com" || call.host === "login-user.kugou.com",
        `酷狗 API 域名异常，实际为 ${call.host}`,
      );
      assert.ok(call.query.get("signature"), "每个酷狗签名请求必须携带 signature");

      if (call.path === "/v2/qrcode") {
        if (call.host === "gateway.kugou.com") {
          assert.equal(call.headers.get("x-router"), "login-user.kugou.com");
        }
        return { status: 1, data: { qrcode: "kg_qr_key_12345678", qrcode_img: "iVBORw0KGgoAAAANSUhEUg==" } };
      }
      if (call.path === "/v2/get_userinfo_qrcode") {
        if (call.host === "gateway.kugou.com") {
          assert.equal(call.headers.get("x-router"), "login-user.kugou.com");
        }
        if (qrStatus === 1) return { status: 1, data: { status: 1 } };
        return {
          status: 1,
          data: { status: 4, userid: 654321, token: "kg_qr_tok_999", nickname: "酷狗乐迷", pic: "https://p/kg.jpg" },
        };
      }
      if (call.path === "/v7/get_all_list") {
        assert.equal(call.headers.get("x-router"), "cloudlist.service.kugou.com");
        return {
          status: 1,
          error_code: 0,
          data: {
            info: [
              { listid: 1, name: "我喜欢", count: 50, is_pri: 0, list_create_userid: 654321, list_create_username: "酷狗乐迷" },
              { listid: 2, name: "默认收藏", count: 10, is_pri: 0, list_create_userid: 654321 },
              { listid: 18, name: "运动燃曲", count: 2, is_pri: 1, list_create_userid: 654321, global_collection_id: "collection_1_654321_18_0" },
              { listid: 99, name: "他人歌单", count: 8, is_pri: 0, list_create_userid: 111111, source: 2 },
            ],
          },
        };
      }
      if (call.path === "/v4/get_list_all_file_v3") {
        assert.equal(call.headers.get("x-router"), "cloudlist.service.kugou.com");
        listFileCalls++;
        return {
          status: 1,
          error_code: 0,
          data: {
            count: 2,
            name: "运动燃曲",
            info: [
              {
                name: "周杰伦 - 晴天",
                hash: HASH_A.toLowerCase(),
                album_id: "960123",
                mixsongid: 88001,
                fileid: 501,
                timelen: 269000,
                publish_date: "2003-07-31",
                privilege: 8,
                pay_type: 3,
                albuminfo: { name: "叶惠美" },
              },
              {
                name: "周杰伦、费玉清 - 千里之外",
                hash: HASH_B,
                album_id: "960456",
                mixsongid: 88002,
                fileid: 502,
                timelen: 256000,
                privilege: 0,
                pay_type: 0,
              },
            ],
          },
        };
      }
      if (call.path === "/pubsongs/v3/get_list_info") {
        return { status: 1, data: [{ name: "公开精选集" }] };
      }
      if (call.path === "/pubsongs/v2/get_other_list_file_nofilt") {
        assert.equal(call.query.get("global_collection_id"), "collection_3_1330096768_117_0");
        return {
          status: 1,
          error_code: 0,
          data: {
            count: 1,
            info: [
              {
                name: "陈奕迅 - 富士山下",
                hash: HASH_A,
                album_id: "777",
                mixsongid: 666,
                timelen: 259000,
                publish_date: "2006-11-23",
                albuminfo: { name: "What's Going On...?" },
              },
            ],
          },
        };
      }
      if (call.path === "/cloudlist.service/v5/add_list") {
        return { status: 1, error_code: 0, data: { info: { listid: 33, name: call.jsonBody.name } } };
      }
      if (call.path === "/cloudlist.service/v6/add_song") {
        return { status: 1, error_code: 0, data: {} };
      }
      if (call.path === "/v4/delete_songs") {
        assert.equal(call.headers.get("x-router"), "cloudlist.service.kugou.com");
        deleteCalls++;
        assert.deepEqual(call.jsonBody.data, [{ fileid: 501 }, { fileid: 502 }]);
        return { status: 1, error_code: 0, data: {} };
      }
      if (call.path === "/v2/search/song") {
        assert.equal(call.headers.get("x-router"), "complexsearch.kugou.com");
        return {
          status: 1,
          error_code: 0,
          data: {
            lists: [
              {
                SongName: "<em>晴天</em>",
                SingerName: "周杰伦",
                FileHash: HASH_A.toLowerCase(),
                AlbumID: "960123",
                AlbumName: "叶惠美",
                MixSongID: 88001,
                Duration: 269,
              },
            ],
          },
        };
      }
      throw new Error(`未处理酷狗网关路径: ${call.path}`);
    },
  });

  // 扫码登录
  const qr = await r.call("/v1/auth/qr/create?platform=kugou", { method: "POST" });
  assert.equal(qr.status, 200);
  assert.equal(qr.json.data.unikey, "kg_qr_key_12345678");
  assert.match(qr.json.data.qr_image, /^data:image\/png;base64,/);

  assert.equal((await r.call("/v1/auth/qr/check?platform=kugou&unikey=kg_qr_key_12345678")).json.data.code, 801);
  qrStatus = 4;
  const qrDone = await r.call("/v1/auth/qr/check?platform=kugou&unikey=kg_qr_key_12345678");
  assert.equal(qrDone.json.data.code, 803);
  assert.equal(qrDone.json.data.cookie, "userid=654321; token=kg_qr_tok_999");

  const authHeaders = { "x-platform": "kugou", "x-auth-cookie": KG_COOKIE };

  // 我的歌单：list_1 / list_2 均标为 specialType=5，默认过滤订阅歌单
  const myPls = await r.call("/v1/me/playlists", { headers: authHeaders });
  assert.equal(myPls.status, 200);
  assert.equal(myPls.json.data.playlists.length, 3);
  assert.equal(myPls.json.data.playlists[0].specialType, 5);
  assert.equal(myPls.json.data.playlists[1].id, "kugou:list_2");
  assert.equal(myPls.json.data.playlists[1].specialType, 5);

  const allPls = await r.call("/v1/me/playlists?include_subscribed=1", { headers: authHeaders });
  assert.equal(allPls.json.data.playlists.length, 4);

  // 读取自建歌单与歌手-歌名拆分
  const cloudPl = await r.call("/v1/playlist?platform=kugou&id=kugou:list_18", { headers: authHeaders });
  assert.equal(cloudPl.status, 200);
  assert.equal(cloudPl.json.data.songs.length, 2);
  assert.equal(cloudPl.json.data.songs[0].id, `kugou:${HASH_A}`);
  assert.equal(cloudPl.json.data.songs[0].name, "晴天");
  assert.deepEqual(cloudPl.json.data.songs[0].artists, ["周杰伦"]);
  assert.equal(cloudPl.json.data.songs[0].kg_fileid, 501);
  assert.equal(cloudPl.json.data.songs[0].playable, "vip");
  assert.equal(cloudPl.json.data.songs[1].name, "千里之外");
  assert.deepEqual(cloudPl.json.data.songs[1].artists, ["周杰伦", "费玉清"]);

  // 读取 specialid 歌单（HTML 解析出 collection_...）
  const spPl = await r.call("/v1/playlist?platform=kugou&id=3957557");
  assert.equal(spPl.status, 200);
  assert.equal(spPl.json.data.name, "粤语怀旧金曲");
  assert.equal(spPl.json.data.songs[0].name, "富士山下");
  assert.deepEqual(spPl.json.data.songs[0].artists, ["陈奕迅"]);

  // 写保护：list_1、list_2 及订阅的 list_99 全部 403 PROTECTED_PLAYLIST
  for (const blocked of ["kugou:list_1", "kugou:list_2", "list_2", "kugou:list_99"]) {
    const res = await r.call("/v1/playlist/add", {
      method: "POST",
      headers: authHeaders,
      json: { pid: blocked, track_ids: [`kugou:${HASH_A}`] },
    });
    assert.equal(res.status, 403, blocked);
    assert.equal(res.json.error.code, "PROTECTED_PLAYLIST");
  }

  // 删歌：仅给第一首提供 kg_fileid，第二首未提供时自动拉一次 get_list_all_file_v3 补齐 fileid
  const beforeCalls = listFileCalls;
  const delRes = await r.call("/v1/playlist/remove", {
    method: "POST",
    headers: authHeaders,
    json: {
      pid: "kugou:list_18",
      track_ids: [`kugou:${HASH_A}`, HASH_B],
      tracks_meta: { [`kugou:${HASH_A}`]: { kg_fileid: 501 } },
    },
  });
  assert.equal(delRes.status, 200);
  assert.deepEqual(delRes.json.data, { removed: 2 });
  assert.equal(listFileCalls - beforeCalls, 1);
  assert.equal(deleteCalls, 1);

  // 搜歌
  const kgSearch = await r.call("/v1/search?platform=kugou&title=%E6%99%B4%E5%A4%A9&artist=%E5%91%A8%E6%9D%B0%E4%BC%A6");
  assert.equal(kgSearch.status, 200);
  assert.equal(kgSearch.json.data.matched, true);
  assert.equal(kgSearch.json.data.track.id, `kugou:${HASH_A}`);
  assert.equal(kgSearch.json.data.track.name, "晴天");
});

test("网易云 /v1/search：通过 cloudsearch 搜索并评分匹配", async () => {
  const r = makeMultiRelay({
    handlerFn: async (call) => {
      assert.equal(call.host, "music.163.com");
      assert.equal(call.path, "/weapi/cloudsearch/get/web");
      const form = Object.fromEntries(new URLSearchParams(call.rawBody));
      const payload = decryptWeapi(form.params);
      assert.equal(payload.s, "晴天 周杰伦");
      return {
        code: 200,
        result: {
          songs: [
            {
              id: 186016,
              name: "晴天",
              ar: [{ id: 6452, name: "周杰伦" }],
              al: { name: "叶惠美" },
              dt: 269000,
              fee: 1,
              privilege: { id: 186016, st: 0 },
            },
          ],
        },
      };
    },
  });

  const res = await r.call("/v1/search?title=%E6%99%B4%E5%A4%A9&artist=%E5%91%A8%E6%9D%B0%E4%BC%A6");
  assert.equal(res.status, 200);
  assert.equal(res.json.data.matched, true);
  assert.equal(res.json.data.track.id, 186016);
  assert.equal(res.json.data.track.platform, "netease");
});

// ---------- /v1/resolve 短链解析与 SSRF 防护 ----------

test("/v1/resolve：支持带分享文案的网易云、QQ、酷狗短链解析", async () => {
  const r = makeMultiRelay({
    handlerFn: async (call) => {
      assert.equal(call.redirect, "manual", "逐跳解析必须使用 redirect: manual");
      if (call.host === "163cn.tv" && call.path === "/neShort") {
        return new Response(null, {
          status: 302,
          headers: { location: "https://y.music.163.com/m/playlist?id=3778678" },
        });
      }
      if (call.host === "c6.y.qq.com" && call.path === "/base/fcgi-bin/u") {
        return new Response(null, {
          status: 302,
          headers: { location: "https://i.y.qq.com/n2/m/share/details/taoge.html?id=8877665544" },
        });
      }
      if (call.host === "t1.kugou.com" && call.path === "/kgShort") {
        return new Response(null, {
          status: 302,
          headers: {
            location:
              "https://activity.kugou.com/share/v-a00a45b0/index.html?specialid=0&global_specialid=collection_3_1330096768_117_0",
          },
        });
      }
      throw new Error(`意外的短链请求: ${call.url}`);
    },
  });

  const ne = await r.call(
    `/v1/resolve?url=${encodeURIComponent("分享歌单：https://163cn.tv/neShort （来自@网易云音乐）")}`,
  );
  assert.equal(ne.status, 200);
  assert.deepEqual(ne.json.data, {
    platform: "netease",
    id: "3778678",
    resolved_url: "https://y.music.163.com/m/playlist?id=3778678",
  });

  const qq = await r.call(`/v1/resolve?url=${encodeURIComponent("https://c6.y.qq.com/base/fcgi-bin/u?__=abc")}`);
  assert.equal(qq.status, 200);
  assert.equal(qq.json.data.platform, "qq");
  assert.equal(qq.json.data.id, "qq:8877665544");

  const kg = await r.call(`/v1/resolve?url=${encodeURIComponent("https://t1.kugou.com/kgShort")}`);
  assert.equal(kg.status, 200);
  assert.equal(kg.json.data.platform, "kugou");
  assert.equal(kg.json.data.id, "kugou:collection_3_1330096768_117_0");
});

test("/v1/resolve SSRF 防护：拦截非白名单主机、内网地址、跳板重定向与超 4 跳循环", async () => {
  const r = makeMultiRelay({
    handlerFn: async (call) => {
      if (call.host === "163cn.tv" && call.path === "/toInternal") {
        return new Response(null, {
          status: 302,
          headers: { location: "http://169.254.169.254/latest/meta-data/" },
        });
      }
      if (call.host === "163cn.tv" && call.path === "/toEvil") {
        return new Response(null, {
          status: 302,
          headers: { location: "https://music.163.com.evil.org/playlist?id=1" },
        });
      }
      if (call.host === "163cn.tv" && call.path.startsWith("/loop")) {
        const next = Number(call.path.slice(5) || "0") + 1;
        return new Response(null, {
          status: 302,
          headers: { location: `https://163cn.tv/loop${next}` },
        });
      }
      throw new Error(`SSRF 防护失效，发起了不该发生的请求: ${call.url}`);
    },
  });

  for (const unsafe of [
    "http://127.0.0.1:8787/v1/ping",
    "http://localhost/playlist?id=1",
    "http://169.254.169.254/latest/meta-data",
    "https://evil.com/playlist?id=123",
    "file:///etc/passwd",
    "https://user:pass@music.163.com/playlist?id=123",
  ]) {
    const res = await r.call(`/v1/resolve?url=${encodeURIComponent(unsafe)}`);
    assert.equal(res.status, 400, unsafe);
  }
  assert.equal(r.calls.length, 0, "首跳非白名单链接不得触发任何网络请求");

  // 中间跳重定向至内网或仿冒子域时必须在发起下一跳前阻断
  const hopInternal = await r.call(`/v1/resolve?url=${encodeURIComponent("https://163cn.tv/toInternal")}`);
  assert.equal(hopInternal.status, 400);
  assert.equal(hopInternal.json.error.code, "HOST_NOT_ALLOWED");
  assert.equal(r.calls.length, 1);

  const hopEvil = await r.call(`/v1/resolve?url=${encodeURIComponent("https://163cn.tv/toEvil")}`);
  assert.equal(hopEvil.status, 400);
  assert.equal(hopEvil.json.error.code, "HOST_NOT_ALLOWED");
  assert.equal(r.calls.length, 2);

  // 超过 4 跳重定向被阻断
  const loopRes = await r.call(`/v1/resolve?url=${encodeURIComponent("https://163cn.tv/loop0")}`);
  assert.equal(loopRes.status, 400);
  assert.equal(loopRes.json.error.code, "TOO_MANY_REDIRECTS");
  assert.equal(r.calls.length, 2 + 4);
});

// ---------- 多平台敏感字段脱敏 ----------

test("日志脱敏：完整隐藏 qm_keyst、qqmusic_key、p_skey、pt4_token、token、Kugoo 与 X-Auth-Cookie", () => {
  const rawLog = [
    "X-Auth-Cookie: uin=80012345; qm_keyst=QQSECRET_KEYST_999; qqmusic_key=QQSECRET_MKEY_888",
    "p_skey=PSKEY_SECRET_777; pt4_token=PT4_SECRET_666; qrsig=QRSIG_SECRET_555",
    '{"userid":654321,"token":"KG_TOKEN_SECRET_444"}',
    "Kugoo=KugooID=654321&KugooPwd=KGPWD_SECRET_333",
  ].join(" | ");

  const clean = redact(rawLog);
  for (const secret of [
    "QQSECRET_KEYST_999",
    "QQSECRET_MKEY_888",
    "PSKEY_SECRET_777",
    "PT4_SECRET_666",
    "QRSIG_SECRET_555",
    "KG_TOKEN_SECRET_444",
    "KGPWD_SECRET_333",
  ]) {
    assert.ok(!clean.includes(secret), `敏感凭证未脱敏: ${secret}`);
  }
});
