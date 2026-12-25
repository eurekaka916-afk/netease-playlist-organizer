// 路由表：只开放契约里的接口，其它一律 404。
// limit 为限速类别；auth 为 true 时要求 X-Auth-Cookie 或 X-NE-Cookie；body 为 true 时读取并校验 JSON 请求体。
import * as pub from "./public.js";
import * as auth from "./auth.js";
import * as user from "./user.js";

export const ROUTES = [
  { method: "GET", path: "/v1/ping", limit: "read", handler: pub.ping },
  { method: "GET", path: "/v1/playlist", limit: "read", handler: pub.getPlaylist },
  { method: "GET", path: "/v1/wiki", limit: "wiki", handler: pub.getWiki },
  { method: "GET", path: "/v1/resolve", limit: "read", handler: pub.resolveShareUrl },
  { method: "GET", path: "/v1/search", limit: "read", handler: pub.searchTrack },

  { method: "POST", path: "/v1/auth/qr/create", limit: "login", body: true, handler: auth.qrCreate },
  { method: "GET", path: "/v1/auth/qr/check", limit: "read", handler: auth.qrCheck },
  { method: "POST", path: "/v1/auth/cookie", limit: "login", body: true, handler: auth.cookieLogin },

  { method: "GET", path: "/v1/me", limit: "read", auth: true, handler: user.me },
  { method: "GET", path: "/v1/me/playlists", limit: "read", auth: true, handler: user.myPlaylists },
  { method: "GET", path: "/v1/playlist/tracks", limit: "read", auth: true, handler: user.playlistTracks },
  { method: "POST", path: "/v1/playlist/create", limit: "write", auth: true, body: true, handler: user.createPlaylist },
  { method: "POST", path: "/v1/playlist/add", limit: "write", auth: true, body: true, handler: user.addTracks },
  { method: "POST", path: "/v1/playlist/remove", limit: "write", auth: true, body: true, handler: user.removeTracks },
];
