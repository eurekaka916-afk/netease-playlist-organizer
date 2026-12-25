// 手机端「AI 复核」抽屉：
// 1) 正面表达已自动分类结果，只挑缺少官方依据的少数歌曲，避免制造焦虑；
// 2) 免 Key 极简行格式（每行一首，单批最高 200 首，1~2 次复制即可完成）；
// 3) 可选折叠区：填自己的 API Key（仅存本机）一键全自动跑完。
import { h, clear, copyText, toast } from "./dom.js";
import { openDrawer } from "./drawer.js";

const API_PRESETS = [
  { id: "deepseek", name: "DeepSeek", url: "https://api.deepseek.com/chat/completions", model: "deepseek-chat" },
  { id: "qwen", name: "通义千问", url: "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions", model: "qwen-turbo" },
  { id: "custom", name: "自定义", url: "", model: "" },
];

/**
 * 统计真正未命中官方二级细分曲风（或手动解锁/草稿）、值得交给 AI 复核的歌曲。
 * 与首页「已细分 X / Y 首」使用完全一致的 subgenres 口径，确保两边数字严丝合缝。
 */
export function getPendingAiItems(ctx, { bucketId = "all" } = {}) {
  return ctx.items.filter((it) => {
    if (it.locked) return false;
    const src = it.source || "";
    if (src === "agent" || src === "llm" || src.startsWith("llm:")) return false;
    if (bucketId !== "all" && it.bucket_id !== bucketId) return false;
    if (src === "unlocked" || src === "manual_draft") return true;
    return !(it.subgenres && it.subgenres.length);
  });
}

/**
 * 解析 AI 返回结果：
 * 同时支持极简行格式（`123456,国语,深情伤感,流行` 或 `|` / 制表符分隔）以及 JSON 数组格式，
 * 自动剥离 <think> 思考段、Markdown 代码块和前后说明文字。
 */
export function parseAiResponse(raw) {
  let text = String(raw || "").trim();
  if (!text) return [];
  text = text.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  const fenced = text.match(/```(?:json|csv|txt|text)?\s*([\s\S]*?)```/i);
  if (fenced) text = fenced[1].trim();

  // 1) 优先尝试 JSON 数组/对象
  const tryJson = (s) => {
    try {
      return JSON.parse(s);
    } catch {
      return null;
    }
  };
  let parsed = null;
  if (text.startsWith("[") || text.startsWith("{")) {
    parsed = tryJson(text);
  } else {
    const arrStart = text.indexOf("[");
    const arrEnd = text.lastIndexOf("]");
    if (arrStart >= 0 && arrEnd > arrStart && text.slice(arrStart, arrEnd + 1).includes("{")) {
      parsed = tryJson(text.slice(arrStart, arrEnd + 1));
    }
  }
  if (parsed) {
    if (Array.isArray(parsed)) return parsed;
    if (Array.isArray(parsed.items)) return parsed.items;
    if (Array.isArray(parsed.songs)) return parsed.songs;
    if (Array.isArray(parsed.results)) return parsed.results;
  }

  // 2) 极简每行一首格式：id,语种,情绪,曲风（可选第5列大类）
  const rows = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim().replace(/^[-*•\d.]+\s+/, "");
    if (!line) continue;
    const parts = line.split(/[,，|\t]+/).map((p) => p.trim()).filter(Boolean);
    if (parts.length < 4) continue;
    const rawIdTok = parts[0];
    const idVal = /^\d{1,16}$/.test(rawIdTok) ? Number(rawIdTok) : /^(?:qq|kugou):[A-Za-z0-9_]+$/i.test(rawIdTok) ? rawIdTok : null;
    if (idVal === null || (typeof idVal === "number" && idVal <= 0)) continue;
    rows.push({
      id: idVal,
      language: parts[1],
      mood: parts[2],
      genre: parts[3],
      bucket: parts[4] || "",
    });
  }
  if (rows.length) return rows;
  throw new Error("没认出有效的分类结果，请把 AI 回复的整段内容粘贴进来。");
}

function buildCompactPrompt(ctx, batch) {
  const { VALID } = ctx.E.engine;
  const lines = batch.map((it) => `${it.id},${it.name},${it.artists || "未知"}`);
  return [
    "请给下面每首网易云歌曲判断语种、情绪、曲风。只按「歌ID,语种,情绪,曲风」每行输出一首，不要表头、不要解释、不要编号。",
    `语种只能选：${VALID.languages.join("/")}`,
    `情绪只能选：${VALID.moods.join("/")}`,
    `曲风只能选：${VALID.genres.join("/")}`,
    "示例：123456,国语,深情伤感,流行",
    "",
    ...lines,
  ].join("\n");
}

function applyParsedRows(ctx, rows) {
  const { VALID } = ctx.E.engine;
  const validLangs = new Set(VALID.languages);
  const validMoods = new Set(VALID.moods);
  const validGenres = new Set(VALID.genres);
  const clf = ctx.E.engine.createClassifier(ctx.bucketsConfig());
  const buckets = ctx.buckets();

  const resolveBucketId = (rawBucket) => {
    if (!rawBucket) return "";
    const s = String(rawBucket).trim();
    const hit = buckets.find((b) => b.id === s || b.name === s || b.short_name === s);
    return hit ? hit.id : "";
  };

  const updatedIds = [];
  const nextCls = { ...ctx.cls };
  const now = Math.floor(Date.now() / 1000);

  for (const row of rows) {
    const rawId = row && (row.id ?? row.song_id);
    if (rawId === undefined || rawId === null || rawId === "") continue;
    const key = String(rawId).trim();
    if (!ctx.songById.has(key)) continue;
    const prev = nextCls[key] || {};
    if (prev.locked) continue;
    const song = ctx.songById.get(key);
    const item = ctx.itemById.get(key) || {};
    const language = validLangs.has(row.language) ? row.language : item.language || prev.language || "国语";
    const mood = validMoods.has(row.mood) ? row.mood : item.mood || prev.mood || "温暖抒情";
    const genre = validGenres.has(row.genre) ? row.genre : item.genre || prev.genre || "流行";
    let bucketId = resolveBucketId(row.bucket_id || row.bucket);
    if (!bucketId) {
      const [mapped] = clf.mapToBucket(song, language, genre, mood, prev.tags || item.tags || []);
      bucketId = mapped || prev.bucket_id || "unclassified";
    }
    nextCls[key] = {
      ...prev,
      bucket_id: bucketId,
      language,
      mood,
      genre,
      locked: false,
      source: "agent",
      confidence: "high",
      reason: `AI 复核 · ${language} · ${mood} · ${genre}`,
      updated_at: now,
    };
    updatedIds.push(key);
  }
  return { nextCls, updatedIds };
}

export function openAiRefineDrawer(ctx) {
  const d = openDrawer({ title: "AI 复核", tall: true });

  let bucketFilter = "all";
  let batchSize = 200;
  let apiRunning = false;
  let apiAbort = null;

  const bodyWrap = h("div.stack");
  d.body.append(bodyWrap);

  function render() {
    clear(bodyWrap);
    const cov = ctx.refineCoverage();
    const list = getPendingAiItems(ctx, { bucketId: bucketFilter });
    const batch = list.slice(0, batchSize);
    const totalBatches = list.length ? Math.ceil(list.length / batchSize) : 0;

    // 1) 正面信任提示（与首页「已细分 X / Y 首」完全同一口径）
    const summaryText =
      cov.pending === 0
        ? `全部 ${cov.total} 首歌都已命中官方细分曲风或完成复核，无需额外处理。`
        : `已完成自动分类（共 ${cov.total} 首，已细分 ${cov.subgenreDone} 首${cov.aiDone ? `，AI 已复核 ${cov.aiDone} 首` : ""}）。其余 ${cov.pending} 首未命中官方细分曲风，可按需交给 AI 复核。`;

    const bucketSel = h(
      "select.field.field-compact",
      {
        "aria-label": "复核范围",
        onchange: (e) => {
          bucketFilter = e.target.value;
          render();
        },
      },
      [
        h("option", { value: "all", selected: bucketFilter === "all" }, `全部未细分的歌 (${cov.pending})`),
        ...ctx.buckets().map((b) => h("option", { value: b.id, selected: bucketFilter === b.id }, `仅「${b.short_name || b.name}」`)),
      ],
    );

    const textarea = h("textarea.field.field-area", {
      rows: "4",
      placeholder: "把豆包 / DeepSeek 回复的内容整段粘贴到这里……",
      "aria-label": "AI 复核结果",
      spellcheck: "false",
    });
    const notice = h("div.notice", { role: "status" });
    notice.hidden = true;
    const showNotice = (msg, kind = "info") => {
      notice.hidden = !msg;
      notice.className = `notice notice-${kind}`;
      notice.textContent = msg;
    };

    const copyBtn = h(
      "button.btn.btn-primary.btn-block",
      {
        type: "button",
        id: "ai-copy-batch-btn",
        disabled: batch.length === 0,
        onclick: async () => {
          const ok = await copyText(buildCompactPrompt(ctx, batch));
          if (ok) {
            showNotice(`已复制 ${batch.length} 首歌（极简格式）。发给豆包或 DeepSeek，再把回复粘贴到下面就行。`, "ok");
          } else {
            showNotice("复制失败，请检查浏览器剪贴板权限。", "error");
          }
        },
      },
      batch.length
        ? totalBatches > 1
          ? `复制给 AI（本批 ${batch.length} 首，共约 ${totalBatches} 次）`
          : `一次性复制全部 ${batch.length} 首给 AI`
        : "没有需要复核的歌",
    );

    const applyBtn = h(
      "button.btn.btn-block",
      {
        type: "button",
        id: "ai-apply-btn",
        onclick: async () => {
          let rows;
          try {
            rows = parseAiResponse(textarea.value);
          } catch (err) {
            showNotice(err.message, "error");
            return;
          }
          const { nextCls, updatedIds } = applyParsedRows(ctx, rows);
          if (!updatedIds.length) {
            showNotice("没有匹配到当前歌单里的未锁定歌曲，请确认粘贴的是刚才那批歌的回复。", "warn");
            return;
          }
          ctx.cls = nextCls;
          await ctx.saveClassifications(updatedIds);
          ctx.rebuildItems();
          toast(`已复核更新 ${updatedIds.length} 首`);
          render();
        },
      },
      "应用复核结果",
    );

    // 2) 可选折叠区：自带 API Key 一键自动跑
    const savedApi = ctx.settings.aiApi || { preset: "deepseek", url: API_PRESETS[0].url, model: API_PRESETS[0].model, key: "" };
    const urlInput = h("input.field", { type: "url", value: savedApi.url || "", placeholder: "兼容 OpenAI 的接口地址", autocomplete: "off" });
    const modelInput = h("input.field", { type: "text", value: savedApi.model || "", placeholder: "模型名（如 deepseek-chat）", autocomplete: "off" });
    const keyInput = h("input.field", { type: "password", value: savedApi.key || "", placeholder: "填入你自己的 API Key（仅存本机）", autocomplete: "off" });
    const apiMsg = h("div.notice", { role: "status" });
    apiMsg.hidden = true;
    const showApiMsg = (msg, kind = "info") => {
      apiMsg.hidden = !msg;
      apiMsg.className = `notice notice-${kind}`;
      apiMsg.textContent = msg;
    };

    const presetRow = h(
      "div.seg.seg-wide",
      API_PRESETS.map((p) =>
        h(
          "button",
          {
            type: "button",
            class: savedApi.preset === p.id ? "is-on" : "",
            onclick: () => {
              if (p.url) urlInput.value = p.url;
              if (p.model) modelInput.value = p.model;
              ctx.setSetting("aiApi", { preset: p.id, url: urlInput.value.trim(), model: modelInput.value.trim(), key: keyInput.value.trim() });
              render();
            },
          },
          p.name,
        ),
      ),
    );

    const autoRunBtn = h(
      "button.btn.btn-primary.btn-block",
      {
        type: "button",
        id: "ai-auto-run-btn",
        disabled: list.length === 0 && !apiRunning,
        onclick: async () => {
          if (apiRunning) {
            if (apiAbort) apiAbort.abort();
            return;
          }
          const url = urlInput.value.trim();
          const model = modelInput.value.trim();
          const key = keyInput.value.trim();
          if (!url || !model || !key) {
            showApiMsg("请把接口地址、模型名和 API Key 填完整。", "warn");
            return;
          }
          await ctx.setSetting("aiApi", { preset: savedApi.preset || "custom", url, model, key });
          apiRunning = true;
          apiAbort = new AbortController();
          autoRunBtn.textContent = "停止自动复核";
          let totalUpdated = 0;
          const stepSize = 60;
          const totalCount = list.length;
          try {
            for (let i = 0; i < totalCount; i += stepSize) {
              if (apiAbort.signal.aborted) break;
              const chunk = list.slice(i, i + stepSize);
              showApiMsg(`正在自动复核 ${Math.min(i + chunk.length, totalCount)} / ${totalCount} 首……`, "info");
              const resp = await fetch(url, {
                method: "POST",
                headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
                body: JSON.stringify({
                  model,
                  temperature: 0.1,
                  messages: [{ role: "user", content: buildCompactPrompt(ctx, chunk) }],
                }),
                signal: apiAbort.signal,
              });
              if (!resp.ok) throw new Error(`接口返回 HTTP ${resp.status}`);
              const data = await resp.json();
              const content = data?.choices?.[0]?.message?.content || "";
              const rows = parseAiResponse(content);
              const { nextCls, updatedIds } = applyParsedRows(ctx, rows);
              if (updatedIds.length) {
                ctx.cls = nextCls;
                await ctx.saveClassifications(updatedIds);
                ctx.rebuildItems();
                totalUpdated += updatedIds.length;
              }
            }
            toast(`自动复核完成，已更新 ${totalUpdated} 首`);
          } catch (err) {
            if (err && err.name === "AbortError") {
              showApiMsg(`已停止，已完成 ${totalUpdated} 首。`, "warn");
            } else {
              showApiMsg(`自动请求失败（${(err && err.message) || "可能是接口不支持浏览器直连"}），可以先用上方的免密钥复制方式。`, "error");
            }
          } finally {
            apiRunning = false;
            apiAbort = null;
            render();
          }
        },
      },
      apiRunning ? "停止自动复核" : `一键自动复核全部 ${list.length} 首`,
    );

    const apiDetails = h(
      "details.card.card-flat.api-fold",
      h("summary.api-fold-summary", "我有 API Key，想一键全自动跑完（免复制）"),
      h(
        "div.api-fold-body",
        h("p.hint", "API Key 只保存在你的手机本地，直接发给对应模型服务商，不经过中转。"),
        presetRow,
        urlInput,
        modelInput,
        keyInput,
        apiMsg,
        autoRunBtn,
      ),
    );

    bodyWrap.append(
      h("div.notice.notice-info", summaryText),
      h(
        "div.card.card-flat",
        h("h3.section-title", "免密钥复核（发给豆包 / DeepSeek）"),
        h("div.ai-batch-row", h("span.muted", "复核范围"), bucketSel),
        h(
          "div.ai-batch-row",
          h("span.muted", "单次数量"),
          h(
            "div.seg",
            [100, 200].map((n) =>
              h("button", { type: "button", class: batchSize === n ? "is-on" : "", onclick: () => ((batchSize = n), render()) }, `${n} 首`),
            ),
          ),
        ),
        h("div.btn-row", copyBtn),
        h("div.ai-paste-block", textarea, notice, h("div.btn-row", applyBtn)),
      ),
      apiDetails,
    );
  }

  render();
  return d;
}
