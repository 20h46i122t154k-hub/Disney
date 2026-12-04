(function (global) {
  "use strict";

  const DisneyApp = (global.DisneyApp = global.DisneyApp || {});
  const Planner = DisneyApp.Planner;

  const STORAGE_KEY = "disney_route_planner_v1";

  const DEFAULT_PARK_PREFS = {
    tdl: {
      crowdRate: 58,
      startMin: 9 * 60,
      endMin: 21 * 60,
      fromNow: false,
      style: "balanced",
      useDPA: true,
      usePP: true,
      includeLunch: true,
      includeDinner: true,
      includeSnack: false,
      preferredLunchId: "auto",
      preferredDinnerId: "auto",
      selectedParadeIds: ["tdl_harmony", "tdl_electrical"],
      mustRideIds: ["tdl_beauty", "tdl_pooh"],
      completedIds: []
    },
    tds: {
      crowdRate: 62,
      startMin: 9 * 60,
      endMin: 21 * 60,
      fromNow: false,
      style: "balanced",
      useDPA: true,
      usePP: true,
      includeLunch: true,
      includeDinner: true,
      includeSnack: false,
      preferredLunchId: "auto",
      preferredDinnerId: "auto",
      selectedParadeIds: ["tds_harbor_greeting", "tds_believe"],
      mustRideIds: ["tds_frozen", "tds_soaring"],
      completedIds: []
    }
  };

  function clone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function loadSavedState() {
    try {
      const raw = global.localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      return JSON.parse(raw);
    } catch (_) {
      return null;
    }
  }

  const saved = loadSavedState();
  const state = {
    parkId: (saved && saved.parkId && DisneyApp.PARKS[saved.parkId]) ? saved.parkId : "tdl",
    autoRefresh: saved && typeof saved.autoRefresh === "boolean" ? saved.autoRefresh : true,
    prefsByPark: {
      tdl: Object.assign(clone(DEFAULT_PARK_PREFS.tdl), (saved && saved.prefsByPark && saved.prefsByPark.tdl) || {}),
      tds: Object.assign(clone(DEFAULT_PARK_PREFS.tds), (saved && saved.prefsByPark && saved.prefsByPark.tds) || {})
    },
    liveMode: "connecting", // "live" | "sim" | "closed" | "connecting"
    liveSource: "",
    lastUpdatedText: "",
    estimatedCrowdRate: null,
    liveStateByPark: { tdl: {}, tds: {} },
    countdownSec: 60,
    refreshIntervalSec: 60,
    currentPlan: null,
    lastDiffMessages: [],
    tpEntityIds: null
  };

  function saveState() {
    try {
      global.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          parkId: state.parkId,
          autoRefresh: state.autoRefresh,
          prefsByPark: state.prefsByPark
        })
      );
    } catch (_) {
      // Ignore storage quota errors
    }
  }

  function getPrefs() {
    return state.prefsByPark[state.parkId];
  }

  function getPark() {
    return DisneyApp.PARKS[state.parkId];
  }

  function getNowMinutes() {
    const d = new Date();
    return d.getHours() * 60 + d.getMinutes();
  }

  function formatClockNow() {
    const d = new Date();
    return (
      String(d.getHours()).padStart(2, "0") +
      ":" +
      String(d.getMinutes()).padStart(2, "0") +
      ":" +
      String(d.getSeconds()).padStart(2, "0")
    );
  }

  function el(id) {
    return document.getElementById(id);
  }

  function showToast(msg) {
    const t = el("toastMessage");
    if (!t) return;
    t.textContent = msg;
    t.classList.add("show");
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => {
      t.classList.remove("show");
    }, 2600);
  }

  function populateTimeSelects() {
    const startSel = el("startTimeSelect");
    const endSel = el("endTimeSelect");
    startSel.innerHTML = "";
    endSel.innerHTML = "";

    for (let m = 8 * 60 + 30; m <= 21 * 60 + 30; m += 30) {
      const label = Planner.formatTime(m);
      if (m <= 18 * 60) {
        const opt1 = document.createElement("option");
        opt1.value = String(m);
        opt1.textContent = label;
        startSel.appendChild(opt1);
      }
      if (m >= 12 * 60) {
        const opt2 = document.createElement("option");
        opt2.value = String(m);
        opt2.textContent = label;
        endSel.appendChild(opt2);
      }
    }
  }

  function syncControlsFromPrefs() {
    const prefs = getPrefs();
    const park = getPark();

    el("btnParkTdl").classList.toggle("active", state.parkId === "tdl");
    el("btnParkTds").classList.toggle("active", state.parkId === "tds");
    el("autoRefreshToggle").checked = state.autoRefresh;

    el("crowdSlider").value = String(prefs.crowdRate);
    updateCrowdDisplay(prefs.crowdRate);

    el("startTimeSelect").value = String(prefs.startMin);
    el("endTimeSelect").value = String(prefs.endMin);
    el("fromNowToggle").checked = Boolean(prefs.fromNow);

    const styleButtons = el("styleCards").querySelectorAll(".style-btn");
    styleButtons.forEach((btn) => {
      btn.classList.toggle("active", btn.getAttribute("data-style") === prefs.style);
    });

    el("useDpaToggle").checked = Boolean(prefs.useDPA);
    el("usePpToggle").checked = Boolean(prefs.usePP);
    el("includeLunchToggle").checked = Boolean(prefs.includeLunch);
    el("includeDinnerToggle").checked = Boolean(prefs.includeDinner);
    el("includeSnackToggle").checked = Boolean(prefs.includeSnack);

    // Populate restaurant selectors
    const lunchSel = el("lunchPrefSelect");
    const dinnerSel = el("dinnerPrefSelect");
    lunchSel.innerHTML = '<option value="auto">おまかせ（混雑回避・モバイルオーダー優先）</option>';
    dinnerSel.innerHTML = '<option value="auto">おまかせ（混雑回避・動線優先）</option>';

    for (const r of park.restaurants) {
      if (r.meals.includes("lunch")) {
        const opt = document.createElement("option");
        opt.value = r.id;
        opt.textContent = `${r.name}${r.mobileOrder ? " [MO]" : ""}`;
        lunchSel.appendChild(opt);
      }
      if (r.meals.includes("dinner")) {
        const opt = document.createElement("option");
        opt.value = r.id;
        opt.textContent = `${r.name}${r.mobileOrder ? " [MO]" : ""}`;
        dinnerSel.appendChild(opt);
      }
    }
    lunchSel.value = prefs.preferredLunchId || "auto";
    dinnerSel.value = prefs.preferredDinnerId || "auto";
    lunchSel.disabled = !prefs.includeLunch;
    dinnerSel.disabled = !prefs.includeDinner;

    // Render parades list
    const paradesEl = el("paradesList");
    paradesEl.innerHTML = "";
    const selectedSet = new Set(prefs.selectedParadeIds || []);
    for (const p of park.parades) {
      const checked = selectedSet.has(p.id);
      const card = document.createElement("label");
      card.className = "parade-check-card" + (checked ? " checked" : "");
      const holdEst = Math.max(15, Math.min(55, Math.round(p.baseHoldMin * (0.65 + (prefs.crowdRate / 100) * 0.8))));
      card.innerHTML = `
        <input type="checkbox" data-parade-id="${p.id}" ${checked ? "checked" : ""} />
        <div>
          <div style="font-weight:700;">${p.name}</div>
          <div class="parade-meta">${Planner.formatTime(p.startMin)}〜（${p.durationMin}分）｜場所取り目安 約${holdEst}分前</div>
        </div>
      `;
      paradesEl.appendChild(card);
    }

    // Render must-ride chips
    const chipsEl = el("mustRideChips");
    chipsEl.innerHTML = "";
    const mustSet = new Set(prefs.mustRideIds || []);
    for (const attr of park.attractions) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "ride-chip" + (mustSet.has(attr.id) ? " selected" : "");
      btn.setAttribute("data-ride-id", attr.id);
      btn.textContent = (mustSet.has(attr.id) ? "★ " : "") + attr.name;
      chipsEl.appendChild(btn);
    }
  }

  function updateCrowdDisplay(rate) {
    const level = DisneyApp.getCrowdLevel(rate);
    el("crowdValueLabel").textContent = `${Math.round(rate)}%`;
    const badge = el("crowdLevelBadge");
    badge.textContent = level.label;
    badge.className = `crowd-badge ${level.badgeClass}`;
    el("crowdLevelDesc").textContent = level.desc;
  }

  function renderPlanAndVisuals(trackDiff) {
    const prefs = getPrefs();
    const prevPlan = state.currentPlan;
    const nowMin = getNowMinutes();

    const plan = Planner.generatePlan({
      parkId: state.parkId,
      crowdRate: prefs.crowdRate,
      startMin: prefs.startMin,
      endMin: prefs.endMin,
      fromNow: prefs.fromNow,
      nowMin: nowMin,
      style: prefs.style,
      useDPA: prefs.useDPA,
      usePP: prefs.usePP,
      selectedParadeIds: prefs.selectedParadeIds,
      includeLunch: prefs.includeLunch,
      includeDinner: prefs.includeDinner,
      includeSnack: prefs.includeSnack,
      preferredLunchId: prefs.preferredLunchId,
      preferredDinnerId: prefs.preferredDinnerId,
      mustRideIds: prefs.mustRideIds,
      completedIds: prefs.completedIds,
      liveState: state.liveStateByPark[state.parkId] || {}
    });

    state.currentPlan = plan;

    if (trackDiff && prevPlan) {
      const diffs = Planner.diffPlans(prevPlan, plan);
      if (diffs.length > 0) {
        state.lastDiffMessages = diffs;
      }
    }

    renderKPIs(plan);
    renderDiffBanner();
    renderTimeline(plan);
    renderMap(plan);
    renderHourlyChart(plan);
    renderLiveBoard();
  }

  function renderKPIs(plan) {
    if (!plan) return;
    el("kpiRides").textContent = `${plan.summary.rideCount}件`;
    el("kpiWait").textContent = `${plan.summary.totalWaitMin}分`;
    el("kpiSaved").textContent = `-${plan.summary.savedWaitMin}分`;
    el("kpiWalk").textContent = `${plan.summary.walkKm.toFixed(1)}km`;

    const modeText = prefsFromNowLabel(plan);
    el("timelineSubtitle").textContent = modeText;
  }

  function prefsFromNowLabel(plan) {
    const prefs = getPrefs();
    const startLabel = Planner.formatTime(plan.effectiveStart);
    const endLabel = Planner.formatTime(plan.endMin);
    return `${startLabel}〜${endLabel}｜${prefs.fromNow ? "現在時刻ベースで最適化" : "1日フルプラン最適化"}`;
  }

  function renderDiffBanner() {
    const banner = el("diffBanner");
    const list = el("diffList");
    if (!state.lastDiffMessages || state.lastDiffMessages.length === 0) {
      banner.style.display = "none";
      return;
    }
    list.innerHTML = "";
    for (const msg of state.lastDiffMessages) {
      const li = document.createElement("li");
      li.textContent = msg;
      list.appendChild(li);
    }
    banner.style.display = "block";
  }

  function renderTimeline(plan) {
    const container = el("timelineContainer");
    container.innerHTML = "";

    if (!plan || !plan.timeline || plan.timeline.length === 0) {
      container.innerHTML = '<div class="empty-state">この時間帯・条件で組み込める予定がありません。滞在時間を広げてみてください。</div>';
      return;
    }

    const prefs = getPrefs();
    const completedSet = new Set(prefs.completedIds || []);

    plan.timeline.forEach((item, idx) => {
      if (idx > 0 && item.walkMinFromPrev > 0) {
        const conn = document.createElement("div");
        conn.className = "walk-connector";
        conn.innerHTML = `<span class="walk-line"></span><span>🚶 エリア移動 約${item.walkMinFromPrev}分</span>`;
        container.appendChild(conn);
      }

      const area = DisneyApp.getArea(state.parkId, item.areaId);
      const areaName = area ? area.short : "";
      const isDone = completedSet.has(item.id);

      const card = document.createElement("article");
      card.className = `tl-card type-${item.type}` + (isDone ? " completed" : "");

      const badges = [];
      if (item.type === "ride") {
        if (item.passUsed === "DPA") {
          badges.push(`<span class="badge badge-dpa">⚡ DPA推奨 (通常${item.standbyWaitMin}分→約10分)</span>`);
        } else if (item.passUsed === "PP") {
          badges.push(`<span class="badge badge-pp">🎟️ プライオリティパス推奨 (通常${item.standbyWaitMin}分→約10分)</span>`);
        } else {
          badges.push(`<span class="badge badge-wait">予想待ち ${item.waitMin}分</span>`);
        }
        if (item.mustRide) {
          badges.push('<span class="badge badge-must">★ 乗りたい</span>');
        }
        if (item.liveDelta > 0) {
          badges.push(`<span class="badge badge-delta-up">▲+${item.liveDelta}分</span>`);
        } else if (item.liveDelta < 0) {
          badges.push(`<span class="badge badge-delta-down">▼${item.liveDelta}分</span>`);
        }
      } else if (item.type === "meal") {
        badges.push(`<span class="badge badge-wait">待ち目安 ${item.waitMin}分・食事${item.durationMin}分</span>`);
        if (item.mobileOrder) {
          badges.push('<span class="badge badge-mo">📱 モバイルオーダー対応</span>');
        }
        if (item.priceLabel) {
          badges.push(`<span class="badge badge-wait">${item.priceLabel}</span>`);
        }
      } else if (item.type === "parade") {
        badges.push(`<span class="badge badge-parade">✨ 開演 ${Planner.formatTime(item.showStartMin)}（${item.durationMin}分）</span>`);
        badges.push(`<span class="badge badge-wait">場所取り目安 ${item.waitMin}分</span>`);
      }

      const timeRange = `${Planner.formatTime(item.startMin)} - ${Planner.formatTime(item.endMin)}`;
      const icon = item.type === "ride" ? "🎢" : item.type === "meal" ? "🍽️" : "🎆";

      card.innerHTML = `
        <div class="tl-top">
          <div class="tl-time-row">
            <span class="tl-step-num">${idx + 1}</span>
            <span class="tl-time">${timeRange}</span>
            <span class="tl-area-tag">${areaName}</span>
          </div>
          <label class="done-label">
            <input type="checkbox" data-complete-id="${item.id}" ${isDone ? "checked" : ""} />
            <span>完了</span>
          </label>
        </div>
        <h3 class="tl-title">${icon} ${item.title}</h3>
        <div class="tl-badges">${badges.join("")}</div>
        <div class="tl-reason">💡 ${item.reason || item.tip || ""}</div>
      `;

      container.appendChild(card);
    });
  }

  function renderMap(plan) {
    const svg = el("parkMapSvg");
    const tooltip = el("mapTooltip");
    const park = getPark();
    svg.innerHTML = "";
    tooltip.style.display = "none";

    const ns = "http://www.w3.org/2000/svg";
    function mk(tag, attrs) {
      const node = document.createElementNS(ns, tag);
      for (const [k, v] of Object.entries(attrs || {})) {
        node.setAttribute(k, String(v));
      }
      return node;
    }

    // Soft area blobs & labels
    for (const a of park.areas) {
      svg.appendChild(
        mk("circle", {
          cx: a.x,
          cy: a.y,
          r: 10,
          fill: a.color,
          "fill-opacity": "0.14",
          stroke: a.color,
          "stroke-opacity": "0.35",
          "stroke-width": "0.4"
        })
      );
      const lbl = mk("text", {
        x: a.x,
        y: a.y + 1.2,
        "text-anchor": "middle",
        "font-size": "2.6",
        "font-weight": "700",
        fill: "#334155",
        "fill-opacity": "0.75"
      });
      lbl.textContent = a.short;
      svg.appendChild(lbl);
    }

    // Entrance badge
    svg.appendChild(
      mk("rect", {
        x: park.entrance.x - 9,
        y: park.entrance.y - 3,
        width: 18,
        height: 5.5,
        rx: 2,
        fill: "#0f172a"
      })
    );
    const entTxt = mk("text", {
      x: park.entrance.x,
      y: park.entrance.y + 0.7,
      "text-anchor": "middle",
      "font-size": "2.5",
      "font-weight": "700",
      fill: "#ffffff"
    });
    entTxt.textContent = "入園ゲート";
    svg.appendChild(entTxt);

    if (!plan || !plan.timeline.length) return;

    // Route polyline connecting entrance -> stops
    const points = [`${park.entrance.x},${park.entrance.y}`];
    for (const item of plan.timeline) {
      points.push(`${item.x},${item.y}`);
    }
    svg.appendChild(
      mk("polyline", {
        points: points.join(" "),
        fill: "none",
        stroke: "#4f46e5",
        "stroke-width": "0.7",
        "stroke-dasharray": "1.6 1.2",
        "stroke-opacity": "0.75"
      })
    );

    // Numbered pins
    plan.timeline.forEach((item, idx) => {
      const color =
        item.type === "meal" ? "#ea580c" : item.type === "parade" ? "#7c3aed" : "#2563eb";
      const g = mk("g", { style: "cursor:pointer;" });
      g.appendChild(
        mk("circle", {
          cx: item.x,
          cy: item.y,
          r: 2.8,
          fill: color,
          stroke: "#ffffff",
          "stroke-width": "0.7"
        })
      );
      const num = mk("text", {
        x: item.x,
        y: item.y + 0.9,
        "text-anchor": "middle",
        "font-size": "2.4",
        "font-weight": "800",
        fill: "#ffffff"
      });
      num.textContent = String(idx + 1);
      g.appendChild(num);

      const showTip = () => {
        const waitText = item.type === "parade" ? `場所取り${item.waitMin}分` : `待ち${item.waitMin}分`;
        tooltip.textContent = `${idx + 1}. ${Planner.formatTime(item.startMin)} ${item.title}（${waitText}）`;
        tooltip.style.display = "block";
      };
      g.addEventListener("mouseenter", showTip);
      g.addEventListener("click", showTip);
      svg.appendChild(g);
    });
  }

  function renderHourlyChart(plan) {
    const svg = el("hourlyChartSvg");
    svg.innerHTML = "";
    if (!plan || !plan.hourlyForecast) return;

    const ns = "http://www.w3.org/2000/svg";
    function mk(tag, attrs) {
      const node = document.createElementNS(ns, tag);
      for (const [k, v] of Object.entries(attrs || {})) {
        node.setAttribute(k, String(v));
      }
      return node;
    }

    const W = 360;
    const H = 140;
    const padL = 24;
    const padB = 22;
    const padT = 14;
    const chartH = H - padB - padT;
    const data = plan.hourlyForecast;
    const colW = (W - padL - 10) / data.length;

    // Horizontal grid lines
    [25, 50, 75, 100].forEach((val) => {
      const y = padT + chartH * (1 - val / 100);
      svg.appendChild(
        mk("line", {
          x1: padL,
          y1: y,
          x2: W - 6,
          y2: y,
          stroke: "#e2e8f0",
          "stroke-width": "1"
        })
      );
      const t = mk("text", {
        x: 2,
        y: y + 3,
        "font-size": "8",
        fill: "#94a3b8"
      });
      t.textContent = `${val}%`;
      svg.appendChild(t);
    });

    data.forEach((d, idx) => {
      const x = padL + idx * colW;
      if (d.hasParade) {
        svg.appendChild(
          mk("rect", {
            x: x + 1,
            y: padT,
            width: colW - 2,
            height: chartH,
            fill: "#a855f7",
            "fill-opacity": "0.13",
            rx: 3
          })
        );
      }

      const barH = Math.max(4, (d.pct / 100) * chartH);
      const barY = padT + chartH - barH;
      const barColor =
        d.pct >= 80 ? "#e11d48" : d.pct >= 60 ? "#f59e0b" : d.pct >= 40 ? "#3b82f6" : "#10b981";

      svg.appendChild(
        mk("rect", {
          x: x + 4,
          y: barY,
          width: Math.max(8, colW - 8),
          height: barH,
          fill: barColor,
          rx: 3
        })
      );

      const lbl = mk("text", {
        x: x + colW / 2,
        y: H - 6,
        "text-anchor": "middle",
        "font-size": "8.5",
        fill: "#475569"
      });
      lbl.textContent = `${d.hour}`;
      svg.appendChild(lbl);
    });

    // Current time marker
    const nowH = getNowMinutes() / 60;
    if (nowH >= 9 && nowH <= 21.5) {
      const nowX = padL + (nowH - 9) * colW + colW / 2;
      svg.appendChild(
        mk("line", {
          x1: nowX,
          y1: padT - 4,
          x2: nowX,
          y2: padT + chartH,
          stroke: "#0f172a",
          "stroke-width": "1.5",
          "stroke-dasharray": "3 2"
        })
      );
      const nowLbl = mk("text", {
        x: Math.min(W - 24, Math.max(padL + 10, nowX)),
        y: 10,
        "text-anchor": "middle",
        "font-size": "8",
        "font-weight": "700",
        fill: "#0f172a"
      });
      nowLbl.textContent = "現在";
      svg.appendChild(nowLbl);
    }
  }

  function renderLiveBoard() {
    const listEl = el("liveBoardList");
    const metaEl = el("liveBoardMeta");
    const park = getPark();
    const prefs = getPrefs();
    const liveMap = state.liveStateByPark[state.parkId] || {};
    const mustSet = new Set(prefs.mustRideIds || []);
    const nowMin = getNowMinutes();

    listEl.innerHTML = "";
    const activeParades = park.parades.filter((p) => (prefs.selectedParadeIds || []).includes(p.id));

    let downCount = 0;
    const rows = park.attractions.map((attr) => {
      const live = liveMap[attr.id];
      const pred = Planner.predictWait(attr, nowMin, prefs.crowdRate, liveMap, nowMin, activeParades);
      const isDown = live && (live.status === "DOWN" || (!live.isOpen && state.liveMode === "live"));
      if (isDown) downCount += 1;
      const waitVal = isDown ? null : live && live.isOpen ? live.waitTime : pred.wait;
      return {
        attr,
        isDown,
        waitVal,
        delta: live ? live.delta || 0 : 0
      };
    });

    rows.sort((a, b) => {
      if (a.isDown !== b.isDown) return a.isDown ? 1 : -1;
      return (b.waitVal || 0) - (a.waitVal || 0);
    });

    metaEl.textContent =
      (state.liveMode === "live" ? "ライブ実況" : "スマート予測/Sim") +
      (downCount > 0 ? `｜休止 ${downCount}件` : "");

    for (const row of rows) {
      const div = document.createElement("div");
      div.className = "live-ride-row" + (row.isDown ? " is-down" : "");
      const area = DisneyApp.getArea(state.parkId, row.attr.areaId);
      const isMust = mustSet.has(row.attr.id);

      let deltaHtml = "";
      if (row.delta > 0) {
        deltaHtml = `<span class="badge badge-delta-up">+${row.delta}</span>`;
      } else if (row.delta < 0) {
        deltaHtml = `<span class="badge badge-delta-down">${row.delta}</span>`;
      }

      const waitClass = row.isDown ? "down" : row.waitVal >= 60 ? "high" : "";
      const waitLabel = row.isDown ? "一時休止" : `${row.waitVal}分`;

      div.innerHTML = `
        <div>
          <div class="live-ride-name">${row.attr.name}</div>
          <div class="live-ride-sub">${area ? area.short : ""} ${row.attr.passType !== "NONE" ? "・" + row.attr.passType + "対象" : ""}</div>
        </div>
        <div class="live-ride-right">
          ${deltaHtml}
          <span class="wait-pill ${waitClass}">${waitLabel}</span>
          <button class="mini-btn" type="button" data-board-must="${row.attr.id}" title="乗りたいリスト切替">${isMust ? "★" : "☆"}</button>
          <button class="mini-btn" type="button" data-board-down="${row.attr.id}" title="一時休止をテスト切替">${row.isDown ? "再開" : "休止"}</button>
        </div>
      `;
      listEl.appendChild(div);
    }
  }

  function updateLiveStatusUI() {
    const pill = el("liveBadge");
    const text = el("liveStatusText");
    const countdown = el("liveCountdown");

    pill.classList.remove("sim", "closed");
    if (state.liveMode === "live") {
      text.textContent = `実況接続中 (${state.liveSource}) ${state.lastUpdatedText}`;
    } else if (state.liveMode === "closed") {
      pill.classList.add("closed");
      text.textContent = `現在閉園中（予測モード）${state.lastUpdatedText}`;
    } else if (state.liveMode === "sim") {
      pill.classList.add("sim");
      text.textContent = `変動シミュレーション稼働中 ${state.lastUpdatedText}`;
    } else {
      text.textContent = "ライブ情報取得中...";
    }

    countdown.textContent = state.autoRefresh ? `${state.countdownSec}s` : "停止";
  }

  function stepSimulationForPark(parkId, forceSpike) {
    const park = DisneyApp.PARKS[parkId];
    const prefs = state.prefsByPark[parkId];
    const prevMap = state.liveStateByPark[parkId] || {};
    const nextMap = {};
    const nowMin = getNowMinutes();
    const activeParades = park.parades.filter((p) => (prefs.selectedParadeIds || []).includes(p.id));

    for (const attr of park.attractions) {
      const prev = prevMap[attr.id];
      let base = prev && prev.waitTime
        ? prev.waitTime
        : Planner.predictWait(attr, nowMin, prefs.crowdRate, null, nowMin, activeParades).wait || attr.baseWait;

      // Small realistic jitter (-5, 0, +5)
      const steps = [-5, 0, 0, 5];
      const jitter = steps[Math.floor(Math.random() * steps.length)];
      let nextWait = Math.max(5, Math.min(180, Math.round((base + jitter) / 5) * 5));
      let status = prev ? prev.status : "OPERATING";
      let isOpen = status === "OPERATING";

      nextMap[attr.id] = {
        waitTime: nextWait,
        isOpen,
        status,
        lastUpdated: new Date().toISOString(),
        delta: prev ? nextWait - prev.waitTime : 0
      };
    }

    if (forceSpike) {
      // Pick a prominent ride currently in the timeline (or top popularity) and trigger a realistic spike or down event
      let target = null;
      if (state.currentPlan) {
        const plannedRide = state.currentPlan.timeline.find((i) => i.type === "ride" && nextMap[i.id].status === "OPERATING");
        if (plannedRide) target = plannedRide.attraction;
      }
      if (!target) target = park.attractions[0];

      const makeDown = Math.random() < 0.45;
      if (makeDown) {
        nextMap[target.id].status = "DOWN";
        nextMap[target.id].isOpen = false;
        showToast(`⚡ 突発イベント: 「${target.name}」が一時運営休止になりました`);
      } else {
        const spike = 30;
        nextMap[target.id].waitTime += spike;
        nextMap[target.id].delta = spike;
        showToast(`⚡ 突発イベント: 「${target.name}」の待ち時間が+${spike}分急増しました`);
      }
    }

    state.liveStateByPark[parkId] = nextMap;
  }

  async function fetchDirectThemeParksFallback(parkId) {
    if (!state.tpEntityIds) {
      const res = await fetch("https://api.themeparks.wiki/v1/destinations");
      if (!res.ok) throw new Error("ThemeParks destinations failed");
      const data = await res.json();
      const ids = {};
      for (const dest of data.destinations || []) {
        if ((dest.name || "").toLowerCase().includes("tokyo disney")) {
          for (const p of dest.parks || []) {
            const pn = (p.name || "").toLowerCase();
            if (pn.includes("disneyland")) ids.tdl = p.id;
            else if (pn.includes("disneysea")) ids.tds = p.id;
          }
        }
      }
      state.tpEntityIds = ids;
    }

    const entityId = state.tpEntityIds[parkId];
    if (!entityId) throw new Error("No entity ID");
    const resLive = await fetch(`https://api.themeparks.wiki/v1/entity/${entityId}/live`);
    if (!resLive.ok) throw new Error("ThemeParks live failed");
    const liveData = await resLive.json();

    const rides = [];
    for (const item of liveData.liveData || []) {
      if (item.entityType !== "ATTRACTION") continue;
      const st = item.status || "CLOSED";
      const wait = item.queue && item.queue.STANDBY && typeof item.queue.STANDBY.waitTime === "number"
        ? item.queue.STANDBY.waitTime
        : 0;
      rides.push({
        name: item.name,
        waitTime: wait,
        isOpen: st === "OPERATING",
        status: st,
        lastUpdated: item.lastUpdated || ""
      });
    }
    const openCount = rides.filter((r) => r.isOpen).length;
    return {
      ok: rides.length > 0,
      source: "ThemeParks.wiki",
      park: parkId,
      fetchedAt: new Date().toISOString(),
      isParkOpen: openCount > 0,
      openCount,
      rides,
      shows: []
    };
  }

  async function refreshLiveData(isManual) {
    const parkId = state.parkId;
    let payload = null;

    try {
      if (global.location && global.location.protocol && global.location.protocol.startsWith("http")) {
        const res = await fetch(`/api/live?park=${encodeURIComponent(parkId)}`);
        if (res.ok) {
          const json = await res.json();
          if (json && json.ok) {
            payload = json;
          }
        }
      }
      if (!payload) {
        payload = await fetchDirectThemeParksFallback(parkId);
      }
    } catch (_) {
      payload = null;
    }

    state.lastUpdatedText = formatClockNow();

    if (payload && payload.ok && payload.rides && payload.rides.length > 0) {
      const matched = Planner.matchLiveData(parkId, payload);
      const prevMap = state.liveStateByPark[parkId] || {};

      // Preserve delta vs previous poll
      for (const [id, entry] of Object.entries(matched.liveState)) {
        if (prevMap[id] && typeof prevMap[id].waitTime === "number") {
          entry.delta = entry.waitTime - prevMap[id].waitTime;
        }
      }

      if (payload.isParkOpen) {
        state.liveMode = "live";
        state.liveSource = payload.source || "Live API";
        state.liveStateByPark[parkId] = matched.liveState;
        state.estimatedCrowdRate = matched.estimatedCrowdRate;
        state.refreshIntervalSec = 60;
      } else {
        // Park is currently closed (e.g. night/off-hours): switch to simulation mode so user can plan dynamically
        state.liveMode = "sim";
        state.liveSource = "閉園時間のためシミュレート";
        stepSimulationForPark(parkId, false);
        state.estimatedCrowdRate = null;
        state.refreshIntervalSec = 15;
      }
    } else {
      // Offline / sandbox / network unavailable -> seamless simulation mode
      state.liveMode = "sim";
      state.liveSource = "Simulation";
      stepSimulationForPark(parkId, false);
      state.estimatedCrowdRate = null;
      state.refreshIntervalSec = 15;
    }

    state.countdownSec = state.refreshIntervalSec;
    updateLiveStatusUI();
    renderPlanAndVisuals(true);

    if (isManual) {
      showToast(
        state.liveMode === "live"
          ? "最新の実況待ち時間を反映しました"
          : "最新のシミュレーション変動でルートを再計算しました"
      );
    }
  }

  function copyPlanToClipboard() {
    const plan = state.currentPlan;
    if (!plan || !plan.timeline.length) return;
    const park = getPark();
    const lines = [
      `【${park.name} 最適ルート計画（混雑率${plan.crowdRate}%想定）】`,
      `攻略${plan.summary.rideCount}件｜待ち見込み${plan.summary.totalWaitMin}分｜パス短縮-${plan.summary.savedWaitMin}分`,
      ""
    ];
    plan.timeline.forEach((item, idx) => {
      const time = `${Planner.formatTime(item.startMin)}-${Planner.formatTime(item.endMin)}`;
      const tag = item.passUsed ? `[${item.passUsed}] ` : item.mobileOrder ? "[MO] " : "";
      lines.push(`${idx + 1}. ${time} ${tag}${item.title}`);
    });
    const text = lines.join("\n");

    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(
        () => showToast("プランをクリップボードにコピーしました"),
        () => fallbackCopy(text)
      );
    } else {
      fallbackCopy(text);
    }
  }

  function fallbackCopy(text) {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand("copy");
      showToast("プランをクリップボードにコピーしました");
    } catch (_) {
      showToast("コピーに失敗しました");
    }
    document.body.removeChild(ta);
  }

  function bindEvents() {
    el("btnParkTdl").addEventListener("click", () => switchPark("tdl"));
    el("btnParkTds").addEventListener("click", () => switchPark("tds"));

    el("autoRefreshToggle").addEventListener("change", (e) => {
      state.autoRefresh = Boolean(e.target.checked);
      saveState();
      updateLiveStatusUI();
    });

    el("btnRefreshNow").addEventListener("click", () => refreshLiveData(true));

    el("btnSimulateSpike").addEventListener("click", () => {
      stepSimulationForPark(state.parkId, true);
      state.liveMode = "sim";
      state.lastUpdatedText = formatClockNow();
      updateLiveStatusUI();
      renderPlanAndVisuals(true);
    });

    el("crowdSlider").addEventListener("input", (e) => {
      const val = Number(e.target.value);
      getPrefs().crowdRate = val;
      updateCrowdDisplay(val);
      saveState();
      renderPlanAndVisuals(false);
    });

    el("btnApplyLiveCrowd").addEventListener("click", () => {
      if (state.estimatedCrowdRate !== null) {
        getPrefs().crowdRate = state.estimatedCrowdRate;
        el("crowdSlider").value = String(state.estimatedCrowdRate);
        updateCrowdDisplay(state.estimatedCrowdRate);
        saveState();
        renderPlanAndVisuals(true);
        showToast(`ライブ実況から混雑率 ${state.estimatedCrowdRate}% を反映しました`);
      } else {
        // Compute estimated rate from current simulated/live state
        const park = getPark();
        const liveMap = state.liveStateByPark[state.parkId] || {};
        let ratios = [];
        for (const attr of park.attractions) {
          if (liveMap[attr.id] && liveMap[attr.id].isOpen && attr.baseWait > 0) {
            ratios.push(liveMap[attr.id].waitTime / attr.baseWait);
          }
        }
        if (ratios.length > 0) {
          const avg = ratios.reduce((a, b) => a + b, 0) / ratios.length;
          const est = Math.max(15, Math.min(98, Math.round(50 * Math.pow(avg, 0.85))));
          getPrefs().crowdRate = est;
          el("crowdSlider").value = String(est);
          updateCrowdDisplay(est);
          saveState();
          renderPlanAndVisuals(true);
          showToast(`現在の待ち時間データから混雑率 ${est}% を推定しました`);
        } else {
          showToast("先に「今すぐ更新」で待ち時間データを取得してください");
        }
      }
    });

    el("startTimeSelect").addEventListener("change", (e) => {
      const prefs = getPrefs();
      prefs.startMin = Number(e.target.value);
      if (prefs.endMin <= prefs.startMin + 60) {
        prefs.endMin = Math.min(21 * 60 + 30, prefs.startMin + 120);
        el("endTimeSelect").value = String(prefs.endMin);
      }
      saveState();
      renderPlanAndVisuals(false);
    });

    el("endTimeSelect").addEventListener("change", (e) => {
      const prefs = getPrefs();
      prefs.endMin = Number(e.target.value);
      if (prefs.endMin <= prefs.startMin + 60) {
        prefs.startMin = Math.max(8 * 60 + 30, prefs.endMin - 120);
        el("startTimeSelect").value = String(prefs.startMin);
      }
      saveState();
      renderPlanAndVisuals(false);
    });

    el("fromNowToggle").addEventListener("change", (e) => {
      getPrefs().fromNow = Boolean(e.target.checked);
      saveState();
      renderPlanAndVisuals(false);
    });

    el("btnRecalcNow").addEventListener("click", () => {
      getPrefs().fromNow = true;
      el("fromNowToggle").checked = true;
      saveState();
      renderPlanAndVisuals(true);
      showToast("現在時刻以降の残りルートを再計算しました");
    });

    el("styleCards").addEventListener("click", (e) => {
      const btn = e.target.closest(".style-btn");
      if (!btn) return;
      const style = btn.getAttribute("data-style");
      getPrefs().style = style;
      el("styleCards").querySelectorAll(".style-btn").forEach((b) => {
        b.classList.toggle("active", b === btn);
      });
      saveState();
      renderPlanAndVisuals(true);
    });

    el("useDpaToggle").addEventListener("change", (e) => {
      getPrefs().useDPA = Boolean(e.target.checked);
      saveState();
      renderPlanAndVisuals(true);
    });

    el("usePpToggle").addEventListener("change", (e) => {
      getPrefs().usePP = Boolean(e.target.checked);
      saveState();
      renderPlanAndVisuals(true);
    });

    el("includeLunchToggle").addEventListener("change", (e) => {
      const prefs = getPrefs();
      prefs.includeLunch = Boolean(e.target.checked);
      el("lunchPrefSelect").disabled = !prefs.includeLunch;
      saveState();
      renderPlanAndVisuals(true);
    });

    el("lunchPrefSelect").addEventListener("change", (e) => {
      getPrefs().preferredLunchId = e.target.value;
      saveState();
      renderPlanAndVisuals(true);
    });

    el("includeDinnerToggle").addEventListener("change", (e) => {
      const prefs = getPrefs();
      prefs.includeDinner = Boolean(e.target.checked);
      el("dinnerPrefSelect").disabled = !prefs.includeDinner;
      saveState();
      renderPlanAndVisuals(true);
    });

    el("dinnerPrefSelect").addEventListener("change", (e) => {
      getPrefs().preferredDinnerId = e.target.value;
      saveState();
      renderPlanAndVisuals(true);
    });

    el("includeSnackToggle").addEventListener("change", (e) => {
      getPrefs().includeSnack = Boolean(e.target.checked);
      saveState();
      renderPlanAndVisuals(true);
    });

    el("paradesList").addEventListener("change", (e) => {
      const cb = e.target.closest("input[data-parade-id]");
      if (!cb) return;
      const pid = cb.getAttribute("data-parade-id");
      const prefs = getPrefs();
      const set = new Set(prefs.selectedParadeIds || []);
      if (cb.checked) set.add(pid);
      else set.delete(pid);
      prefs.selectedParadeIds = Array.from(set);
      cb.closest(".parade-check-card").classList.toggle("checked", cb.checked);
      saveState();
      renderPlanAndVisuals(true);
    });

    el("mustRideChips").addEventListener("click", (e) => {
      const chip = e.target.closest("button[data-ride-id]");
      if (!chip) return;
      toggleMustRide(chip.getAttribute("data-ride-id"));
    });

    el("timelineContainer").addEventListener("change", (e) => {
      const cb = e.target.closest("input[data-complete-id]");
      if (!cb) return;
      const id = cb.getAttribute("data-complete-id");
      const prefs = getPrefs();
      const set = new Set(prefs.completedIds || []);
      if (cb.checked) set.add(id);
      else set.delete(id);
      prefs.completedIds = Array.from(set);
      saveState();
      renderPlanAndVisuals(false);
    });

    el("btnCopyPlan").addEventListener("click", copyPlanToClipboard);

    el("btnResetCompleted").addEventListener("click", () => {
      getPrefs().completedIds = [];
      saveState();
      renderPlanAndVisuals(false);
      showToast("完了チェックをリセットしました");
    });

    el("liveBoardList").addEventListener("click", (e) => {
      const mustBtn = e.target.closest("button[data-board-must]");
      if (mustBtn) {
        toggleMustRide(mustBtn.getAttribute("data-board-must"));
        return;
      }
      const downBtn = e.target.closest("button[data-board-down]");
      if (downBtn) {
        const rid = downBtn.getAttribute("data-board-down");
        const map = state.liveStateByPark[state.parkId] || {};
        if (!map[rid]) stepSimulationForPark(state.parkId, false);
        const entry = state.liveStateByPark[state.parkId][rid];
        if (entry) {
          const makeDown = entry.status !== "DOWN";
          entry.status = makeDown ? "DOWN" : "OPERATING";
          entry.isOpen = !makeDown;
          showToast(makeDown ? "一時休止としてルートを再編成しました" : "運営再開としてルートを再編成しました");
          renderPlanAndVisuals(true);
        }
      }
    });
  }

  function toggleMustRide(rideId) {
    const prefs = getPrefs();
    const set = new Set(prefs.mustRideIds || []);
    if (set.has(rideId)) set.delete(rideId);
    else set.add(rideId);
    prefs.mustRideIds = Array.from(set);
    saveState();
    syncControlsFromPrefs();
    renderPlanAndVisuals(true);
  }

  function switchPark(parkId) {
    if (state.parkId === parkId) return;
    state.parkId = parkId;
    state.currentPlan = null;
    state.lastDiffMessages = [];
    saveState();
    syncControlsFromPrefs();
    renderPlanAndVisuals(false);
    refreshLiveData(false);
  }

  function startAutoRefreshTimer() {
    setInterval(() => {
      if (!state.autoRefresh) return;
      state.countdownSec -= 1;
      if (state.countdownSec <= 0) {
        state.countdownSec = state.refreshIntervalSec;
        refreshLiveData(false);
      } else {
        updateLiveStatusUI();
      }
    }, 1000);
  }

  function registerServiceWorker() {
    if ("serviceWorker" in navigator && global.location && global.location.protocol && global.location.protocol.startsWith("http")) {
      navigator.serviceWorker.register("./sw.js").catch(() => {
        // Ignore registration errors in restricted contexts
      });
    }
  }

  function setupPwaInstall() {
    let deferredPrompt = null;
    const installBtn = el("btnInstallApp");
    const modal = el("installModal");
    const closeBtn = el("btnCloseInstallModal");
    const backdrop = el("installModalBackdrop");

    const closeModal = () => {
      modal.style.display = "none";
    };

    closeBtn.addEventListener("click", closeModal);
    backdrop.addEventListener("click", closeModal);

    global.addEventListener("beforeinstallprompt", (e) => {
      e.preventDefault();
      deferredPrompt = e;
      installBtn.textContent = "📲 アプリをインストール";
    });

    global.addEventListener("appinstalled", () => {
      deferredPrompt = null;
      installBtn.style.display = "none";
      closeModal();
      showToast("スマホアプリとしてインストールされました！");
    });

    installBtn.addEventListener("click", async () => {
      if (deferredPrompt) {
        deferredPrompt.prompt();
        try {
          await deferredPrompt.userChoice;
        } catch (_) {
          // Ignore prompt errors
        }
        deferredPrompt = null;
      } else {
        modal.style.display = "flex";
      }
    });
  }

  function setupMobileNavigation() {
    const nav = el("mobileBottomNav");
    if (!nav) return;

    const setTab = (tab) => {
      document.body.setAttribute("data-active-tab", tab);
      nav.querySelectorAll(".mbn-btn").forEach((btn) => {
        btn.classList.toggle("active", btn.getAttribute("data-tab") === tab);
      });
      if (global.innerWidth <= 900) {
        global.scrollTo({ top: 0, behavior: "smooth" });
      }
    };

    nav.addEventListener("click", (e) => {
      const btn = e.target.closest(".mbn-btn");
      if (!btn) return;
      setTab(btn.getAttribute("data-tab") || "timeline");
    });

    setTab("timeline");
  }

  function init() {
    populateTimeSelects();
    syncControlsFromPrefs();
    bindEvents();
    setupMobileNavigation();
    setupPwaInstall();
    registerServiceWorker();
    renderPlanAndVisuals(false);
    refreshLiveData(false);
    startAutoRefreshTimer();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})(window);
