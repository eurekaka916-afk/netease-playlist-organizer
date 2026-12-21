// 百科响应解析（移植自 fetch_song_wiki 的解析部分，输出字段保持一致）。

const str = (v) => (typeof v === "string" ? v.trim() : "");

export function parseWikiResponse(data, fetchedAt) {
  let genres = [];
  let tags = [];
  let language = "";
  let bpm = null;
  let ost = [];

  const blocks = ((data && data.data) || {}).blocks || [];
  for (const block of blocks) {
    if (block.code !== "SONG_PLAY_ABOUT_SONG_BASIC") continue;
    for (const creative of block.creatives || []) {
      const ui = creative.uiElement || {};
      const title = str(((ui.mainTitle || {}).title));
      const ctype = str(creative.creativeType);
      const resTitles = (creative.resources || [])
        .map((r) => str((((r.uiElement || {}).mainTitle) || {}).title))
        .filter(Boolean);
      const textLinks = (ui.textLinks || []).map((tl) => str(tl.text)).filter(Boolean);
      const first = () => textLinks[0] ?? resTitles[0] ?? "";
      if (title === "曲风") {
        genres = resTitles;
      } else if (title === "推荐标签") {
        tags = resTitles;
      } else if (ctype === "language" || title === "语种") {
        language = first();
      } else if (ctype === "bpm" || title === "BPM") {
        const rawBpm = first();
        if (/^\d+$/.test(rawBpm)) bpm = parseInt(rawBpm, 10);
      } else if (title === "影视节目") {
        ost = resTitles;
      }
    }
  }

  const empty = !(genres.length || tags.length || language || bpm || ost.length);
  return { genres, tags, language, bpm, ost, empty, fetched_at: fetchedAt };
}
