// 手机端自定义分类规则编辑器：点选语种、曲风、情绪、场景胶囊配置分类，并显式指定「默认归类（兜底）」。
import { h, clear, toast } from "./dom.js";
import { openDrawer } from "./drawer.js";

const SOFT_PALETTE = ["#ec4141", "#f59e0b", "#0ea5e9", "#10b981", "#6366f1", "#ec4899", "#8b5cf6", "#f97316"];
const EXCLUDED_RULE_TAGS = new Set(["变灰不可播", "VIP曲目", "多歌单重复曲"]);

function cloneBuckets(buckets) {
  return (buckets || []).map((b, idx) => {
    const r = (b && b.rules) || {};
    return {
      id: b.id || `custom_${idx + 1}`,
      name: b.short_name || b.name || `分类 ${idx + 1}`,
      color: b.color || SOFT_PALETTE[idx % SOFT_PALETTE.length],
      description: b.description || "",
      rules: {
        languages: Array.isArray(r.languages) ? r.languages.slice() : [],
        genres: Array.isArray(r.genres) ? r.genres.slice() : [],
        moods: Array.isArray(r.moods) ? r.moods.slice() : [],
        tags: Array.isArray(r.tags) ? r.tags.slice() : [],
        keywords: Array.isArray(r.keywords) ? r.keywords.slice() : [],
        fallback: Boolean(r.fallback),
      },
    };
  });
}

function summarizeBucketRules(b) {
  const r = b.rules || {};
  if (r.fallback) return "默认归类：其余未命中上方规则的歌曲都归入这里";
  const parts = [];
  if (r.languages && r.languages.length) parts.push(`语种：${r.languages.join("/")}`);
  if (r.genres && r.genres.length) parts.push(`曲风：${r.genres.join("/")}`);
  if (r.moods && r.moods.length) parts.push(`情绪：${r.moods.join("/")}`);
  if (r.tags && r.tags.length) parts.push(`场景：${r.tags.join("/")}`);
  if (r.keywords && r.keywords.length) parts.push(`词：${r.keywords.join("/")}`);
  return parts.length ? parts.join(" · ") : "尚未勾选匹配条件（点开设置）";
}

export function openBucketEditorDrawer(ctx, { onSaved } = {}) {
  const { VALID } = ctx.E.engine;
  const ruleTags = (VALID.sceneTags || []).filter((t) => !EXCLUDED_RULE_TAGS.has(t));
  const d = openDrawer({ title: "自定义分类规则", tall: true });

  const curTpl = ctx.template();
  let schemeName = curTpl.isCustom ? curTpl.name : `${curTpl.name.replace(/（默认）$/, "")}（自定义）`;
  let baseTemplateId = curTpl.isCustom ? curTpl.baseTemplateId || ctx.templates[0].id : curTpl.id;
  let drafts = cloneBuckets(ctx.buckets());

  // 确保初始状态有且只有 1 个默认归类
  if (!drafts.some((b) => b.rules.fallback) && drafts.length) {
    drafts[drafts.length - 1].rules.fallback = true;
  }
  let expandedIdx = 0;

  const listWrap = h("div.be-list");
  const nameInput = h("input.field", {
    type: "text",
    value: schemeName,
    maxlength: "32",
    placeholder: "例如：我的日常 6 分法",
    "aria-label": "分类方案名称",
    oninput: (e) => {
      schemeName = e.target.value;
    },
  });

  const presetSel = h(
    "select.field.field-compact",
    {
      "aria-label": "从预设模板载入规则",
      onchange: (e) => {
        const picked = ctx.templates.find((t) => t.id === e.target.value);
        if (!picked) return;
        baseTemplateId = picked.id;
        drafts = cloneBuckets(picked.buckets);
        if (!drafts.some((b) => b.rules.fallback) && drafts.length) {
          drafts[drafts.length - 1].rules.fallback = true;
        }
        schemeName = `${picked.name.replace(/（默认）$/, "")}（自定义）`;
        nameInput.value = schemeName;
        expandedIdx = 0;
        renderRows();
        toast(`已载入「${picked.name}」作为编辑底板`);
      },
    },
    ctx.templates.map((t) => h("option", { value: t.id, selected: t.id === baseTemplateId }, `底板：${t.name}`)),
  );

  function setFallbackIndex(idx) {
    drafts.forEach((b, i) => {
      b.rules.fallback = i === idx;
    });
    renderRows();
  }

  function moveBucket(idx, delta) {
    const next = idx + delta;
    if (next < 0 || next >= drafts.length) return;
    const tmp = drafts[idx];
    drafts[idx] = drafts[next];
    drafts[next] = tmp;
    expandedIdx = next;
    renderRows();
  }

  function removeBucket(idx) {
    if (drafts.length <= 2) {
      toast("至少保留 2 个分类才有拆分意义", { kind: "warn" });
      return;
    }
    const wasFallback = drafts[idx].rules.fallback;
    drafts.splice(idx, 1);
    if (wasFallback && drafts.length) {
      drafts[drafts.length - 1].rules.fallback = true;
    }
    if (expandedIdx >= drafts.length) expandedIdx = drafts.length - 1;
    renderRows();
  }

  function addBucket() {
    if (drafts.length >= 12) {
      toast("最多添加 12 个分类，太多会导致主页歌单过于零碎", { kind: "warn" });
      return;
    }
    const idx = drafts.length;
    const item = {
      id: `custom_${Date.now().toString(36)}_${idx + 1}`,
      name: `新分类 ${idx + 1}`,
      color: SOFT_PALETTE[idx % SOFT_PALETTE.length],
      description: "",
      rules: { languages: [], genres: [], moods: [], tags: [], keywords: [], fallback: false },
    };
    // 插在默认归类桶前面，保持默认归类在末尾最直观
    const fbIdx = drafts.findIndex((b) => b.rules.fallback);
    if (fbIdx >= 0) {
      drafts.splice(fbIdx, 0, item);
      expandedIdx = fbIdx;
    } else {
      drafts.push(item);
      expandedIdx = drafts.length - 1;
    }
    renderRows();
  }

  function renderChipPicker(title, note, options, selectedList, onToggle) {
    return h(
      "div.be-dim",
      h("div.be-dim-head", h("span.be-dim-title", title), note ? h("span.muted.tiny", note) : null),
      h(
        "div.be-chips",
        options.map((val) => {
          const on = selectedList.includes(val);
          return h(
            "button.be-chip",
            {
              type: "button",
              class: on ? "is-on" : "",
              "aria-pressed": String(on),
              onclick: () => onToggle(val),
            },
            val,
          );
        }),
      ),
    );
  }

  function renderRows() {
    clear(listWrap);
    drafts.forEach((b, idx) => {
      const open = idx === expandedIdx;
      const isFb = Boolean(b.rules.fallback);

      const headRow = h(
        "div.be-card-head",
        h(
          "button.be-card-toggle",
          {
            type: "button",
            "aria-expanded": String(open),
            onclick: () => {
              expandedIdx = open ? -1 : idx;
              renderRows();
            },
          },
          h("span.be-dot", { style: `background:${b.color}` }),
          h(
            "span.be-head-main",
            h(
              "span.be-head-title",
              h("span.be-name-text", `${idx + 1}. ${b.name || `分类 ${idx + 1}`}`),
              isFb ? h("span.pill.pill-brand", "默认归类") : null,
            ),
            h("span.be-head-sub", summarizeBucketRules(b)),
          ),
          h("span.be-chevron", { "aria-hidden": "true" }, open ? "▴" : "▾"),
        ),
      );

      const card = h("div.be-card", { class: `${open ? "is-open" : ""} ${isFb ? "is-fallback" : ""}`.trim() }, headRow);

      if (open) {
        const toggleInArray = (arr, val) => {
          const pos = arr.indexOf(val);
          if (pos >= 0) arr.splice(pos, 1);
          else arr.push(val);
          renderRows();
        };

        const bNameInput = h("input.field", {
          type: "text",
          value: b.name,
          maxlength: "24",
          placeholder: "输入分类歌单名",
          "aria-label": "分类名称",
          oninput: (e) => {
            b.name = e.target.value;
            const titleEl = headRow.querySelector(".be-name-text");
            if (titleEl) titleEl.textContent = `${idx + 1}. ${b.name || `分类 ${idx + 1}`}`;
          },
        });

        const kwInput = h("input.field", {
          type: "text",
          value: (b.rules.keywords || []).join("，"),
          placeholder: "可选：歌名或歌手关键词，多个用逗号隔开（如 周杰伦，原神）",
          "aria-label": "关键词或歌手匹配",
          oninput: (e) => {
            b.rules.keywords = e.target.value
              .split(/[,，]/)
              .map((s) => s.trim())
              .filter(Boolean);
            const subEl = headRow.querySelector(".be-head-sub");
            if (subEl) subEl.textContent = summarizeBucketRules(b);
          },
        });

        const fbSwitchId = `be-fb-${idx}`;
        const fbRow = h(
          "label.switch-row.be-fb-row",
          { for: fbSwitchId },
          h(
            "span.switch-text",
            h("span.switch-label", "设为默认归类（兜底）"),
            h("span.switch-help", "不符合其他分类条件的歌，最后都会自动放进这个分类"),
          ),
          h("input.switch", {
            type: "checkbox",
            id: fbSwitchId,
            checked: isFb,
            disabled: isFb, // 始终保持有 1 个默认归类；想换别的直接去打开另一个分类的开关即可
            onchange: (e) => {
              if (e.target.checked) setFallbackIndex(idx);
            },
          }),
        );

        const orderBar = h(
          "div.be-order-bar",
          h("button.btn.btn-small", { type: "button", disabled: idx === 0, onclick: () => moveBucket(idx, -1) }, "上移优先级"),
          h("button.btn.btn-small", { type: "button", disabled: idx === drafts.length - 1, onclick: () => moveBucket(idx, 1) }, "下移优先级"),
          h("button.btn.btn-small.be-del-btn", { type: "button", onclick: () => removeBucket(idx) }, "删除分类"),
        );

        const bodyChildren = [
          h("label.form-row", h("span.form-label", "分类名"), bNameInput),
          fbRow,
        ];

        if (isFb) {
          bodyChildren.push(
            h(
              "div.notice.notice-info",
              "当前分类是「默认归类（兜底）」，无需勾选下方条件。如果想让其他分类来兜底，打开那个分类里的「设为默认归类」开关即可。",
            ),
          );
        } else {
          const onlyLangAndMood =
            b.rules.languages.length > 0 &&
            b.rules.moods.length > 0 &&
            !b.rules.genres.length &&
            !b.rules.tags.length &&
            !b.rules.keywords.length;
          bodyChildren.push(
            h(
              "p.hint.be-rule-hint",
              onlyLangAndMood
                ? "当前同时勾选了语种和情绪，需「语种 + 情绪」同时满足才会归入此分类。"
                : "点选下方任意标签，命中其中一项即归入此分类（仅勾选语种+情绪时为同时满足）。",
            ),
            renderChipPicker("语种", "", VALID.languages, b.rules.languages, (v) => toggleInArray(b.rules.languages, v)),
            renderChipPicker("曲风", "", VALID.genres, b.rules.genres, (v) => toggleInArray(b.rules.genres, v)),
            renderChipPicker("情绪", "", VALID.moods, b.rules.moods, (v) => toggleInArray(b.rules.moods, v)),
            renderChipPicker("场景", "", ruleTags, b.rules.tags, (v) => toggleInArray(b.rules.tags, v)),
            h("div.be-dim", h("div.be-dim-head", h("span.be-dim-title", "歌手 / 歌名关键词")), kwInput),
          );
        }

        bodyChildren.push(orderBar);
        card.append(h("div.be-card-body", ...bodyChildren));
      }

      listWrap.append(card);
    });
  }

  renderRows();

  d.body.append(
    h(
      "div.notice.notice-info",
      "系统按从上到下的顺序依次匹配；一首歌如果前面的分类都没命中，会自动放进标有「默认归类」的分类里。",
    ),
    h(
      "div.be-top-controls",
      h("div.be-scheme-row", h("span.form-label", "方案名"), nameInput),
      h("div.be-preset-row", presetSel, h("button.btn.btn-small", { type: "button", id: "be-add-bucket-btn", onclick: addBucket }, "+ 新增分类")),
    ),
    listWrap,
  );

  const cancelBtn = h("button.btn.btn-block", { type: "button", onclick: () => d.close() }, "取消");
  const saveBtn = h(
    "button.btn.btn-primary.btn-block",
    {
      type: "button",
      id: "be-save-btn",
      onclick: async () => {
        const emptyRuleBucket = drafts.find(
          (b) =>
            !b.rules.fallback &&
            !b.rules.languages.length &&
            !b.rules.genres.length &&
            !b.rules.moods.length &&
            !b.rules.tags.length &&
            !b.rules.keywords.length,
        );
        if (emptyRuleBucket) {
          toast(`「${emptyRuleBucket.name}」还没勾选任何匹配条件，请补充条件或将其设为默认归类`, { kind: "warn", ms: 4500 });
          expandedIdx = drafts.indexOf(emptyRuleBucket);
          renderRows();
          return;
        }
        saveBtn.disabled = true;
        try {
          const saved = await ctx.saveCustomBuckets({
            name: nameInput.value.trim() || `自定义 ${drafts.length} 分法`,
            baseTemplateId,
            buckets: drafts,
          });
          toast(`已应用「${saved.name}」并重新归类`);
          d.close();
          if (onSaved) onSaved(saved);
        } finally {
          saveBtn.disabled = false;
        }
      },
    },
    "保存并重新分类",
  );
  d.setFooter(cancelBtn, saveBtn);
  return d;
}
