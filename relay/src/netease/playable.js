// 可播状态判定（移植自 classify_track_playable）。
// 注意 Python 的真值语义：空列表/空字典/0/None 为假，JS 的空对象却为真，需单独处理。

function pyTruthy(v) {
  if (v === null || v === undefined || v === false || v === 0 || v === "") return false;
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === "object") return Object.keys(v).length > 0;
  return true;
}

function pyGet(obj, key, fallback) {
  return obj && Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : fallback;
}

/** @returns {"ok"|"vip"|"unavailable"} */
export function classifyTrackPlayable(song, priv) {
  const p = priv || {};
  const st = pyGet(p, "st", 0) ?? 0;
  const subp = pyGet(p, "subp", 1);
  const pl = pyGet(p, "pl", 0);
  const cp = pyGet(p, "cp", 0);
  const fee = pyGet(song, "fee", 0);
  const unavailable =
    st === -200 ||
    pyTruthy(song.noCopyrightRcmd) ||
    (st < 0 && subp === 0 && pl === 0 && cp === 0);
  if (unavailable) return "unavailable";
  if (fee === 1 || fee === 4) return "vip";
  return "ok";
}

export { pyGet, pyTruthy };
