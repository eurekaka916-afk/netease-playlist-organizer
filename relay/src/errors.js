// 统一的业务错误类型：携带 HTTP 状态码、错误码与面向用户的中文说明。
export class RelayError extends Error {
  /**
   * @param {number} status HTTP 状态码
   * @param {string} code 机器可读错误码
   * @param {string} message 给用户看的中文说明
   * @param {Record<string,string>} [headers] 额外响应头（如 Retry-After）
   */
  constructor(status, code, message, headers) {
    super(message);
    this.name = "RelayError";
    this.status = status;
    this.code = code;
    this.headers = headers || null;
  }
}

export const badRequest = (message, code = "BAD_REQUEST") =>
  new RelayError(400, code, message);

export const unauthorized = (message = "登录已失效，请重新登录") =>
  new RelayError(401, "UNAUTHORIZED", message);

export const protectedPlaylist = (message) =>
  new RelayError(403, "PROTECTED_PLAYLIST", message);

export const upstreamError = (message = "网易云暂时没有响应，请稍后再试") =>
  new RelayError(502, "UPSTREAM_ERROR", message);

export const upstreamTimeout = (message = "网易云响应超时，请稍后再试") =>
  new RelayError(504, "UPSTREAM_TIMEOUT", message);
