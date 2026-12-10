const POLL_MS = 7000;
const META = new Set(["ts", "timestamp", "time", "localTime", "rssi", "station", "stationName", "station_id", "version", "level", "id", "stt"]);
const KNOWN = {
  uSv: { name: "Suất liều", short: "Suất liều", unit: "µSv/h", dec: 6, lim: null },
  cps: { name: "Tốc độ đếm", short: "Tốc độ đếm", unit: "CPS", dec: 6, lim: null },
  counts: { name: "Số đếm", short: "Số đếm", unit: "xung", dec: 0, lim: null },
  temperature: { name: "Nhiệt độ", short: "Nhiệt độ", unit: "°C", dec: 1, lim: null, zeroAsEmpty: true },
  humidity: { name: "Độ ẩm", short: "Độ ẩm", unit: "%RH", dec: 1, lim: null, zeroAsEmpty: true }
};

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
const css = getComputedStyle(document.documentElement);
const c = (v) => css.getPropertyValue(v).trim();
const isNum = (v) => v !== null && v !== undefined && v !== "" && typeof v !== "boolean" && Number.isFinite(Number(v));

let fields = [], records = [], logs = [], seen = new Set(), limits = {};
let activeKey = "", activeApi = $("apiURL").value.trim(), timer = null, busy = false, lastConn = "", wasOver = false, lastNewAt = 0;

const chart = window.Chart ? new Chart($("chart"), {
  type: "line",
  data: {
    labels: [],
    datasets: [
      { data: [], borderColor: c("--ok"), borderWidth: 2, tension: 0, pointRadius: 3, spanGaps: false },
      { data: [], borderColor: c("--warn"), borderWidth: 1.5, borderDash: [6, 4], pointRadius: 0 }
    ]
  },
  options: {
    responsive: true,
    maintainAspectRatio: false,
    animation: false,
    plugins: { legend: { display: false } },
    scales: {
      x: { ticks: { color: c("--muted"), maxTicksLimit: 8 }, grid: { color: c("--ctrl") } },
      y: { beginAtZero: true, grace: "15%", afterFit: (a) => { a.width = 48; }, ticks: { color: c("--muted") }, grid: { color: c("--ctrl") } }
    }
  }
}) : null;

setInterval(() => { $("sysClock").textContent = new Date().toLocaleTimeString("vi-VN"); }, 1000);
const setBadge = (id, text, cls = "") => { $(id).textContent = text; $(id).className = `badge ${cls}`.trim(); };
const isOver = (k, v) => Number.isFinite(limits[k]) && Number.isFinite(v) && v >= limits[k];

function addLog(msg, cls = "") {
  const text = `[${new Date().toLocaleTimeString("vi-VN")}] ${msg}`;
  logs.unshift({ text, cls });
  if (logs.length > 200) logs.pop();
  const li = document.createElement("li");
  li.className = cls;
  li.textContent = text;
  $("eventLog").prepend(li);
  if ($("eventLog").children.length > 60) $("eventLog").lastChild.remove();
}

function buildUI() {
  fields.forEach((f) => { if (limits[f.key] === undefined && f.lim !== null) limits[f.key] = f.lim; });
  $("metrics").innerHTML = fields.map((f) =>
    `<div id="card_${esc(f.key)}" class="card"><div class="label">${esc(f.name)}</div><div class="val"><span id="val_${esc(f.key)}">--</span> <small>${esc(f.unit)}</small></div></div>`
  ).join("") + `<div class="card"><div class="label">Giờ trạm</div><div class="val" id="vTime">--:--:--</div></div>`;
  $("thead").innerHTML = `<tr><th class="tc">STT</th><th class="tc">Giờ trạm</th>${fields.map((f) => `<th>${esc(f.short)}</th>`).join("")}</tr>`;
  $("chartTabs").innerHTML = fields.map((f) => `<button type="button" class="tab" data-k="${esc(f.key)}">${esc(f.short)}</button>`).join("");
  if (!fields.some((f) => f.key === activeKey) && fields.length) activeKey = fields[0].key;
  pickField(activeKey, false);
}

function pickField(k, redraw = true) {
  const f = fields.find((x) => x.key === k);
  if (!f) return;
  activeKey = k;
  $("chartTabs").querySelectorAll(".tab").forEach((b) => b.classList.toggle("active", b.dataset.k === k));
  $("limitLabel").textContent = `Ngưỡng (${f.unit || f.short}):`;
  $("limitInput").step = String(10 ** -Math.min(f.dec, 2));
  $("limitInput").value = Number.isFinite(limits[k]) ? limits[k] : "";
  if (redraw) render();
}

$("chartTabs").onclick = (e) => { const b = e.target.closest("[data-k]"); if (b) pickField(b.dataset.k); };

function render() {
  $("countInfo").textContent = `Tổng mẫu: ${records.length}`;
  const f = fields.find((x) => x.key === activeKey);
  if (!records.length || !f) return;

  const last = records.at(-1);
  $("vTime").textContent = last.time;
  let anyOver = false;

  fields.forEach((x) => {
    const v = last.vals[x.key], over = isOver(x.key, v);
    anyOver ||= over;
    if ($("val_" + x.key)) {
      $("val_" + x.key).textContent = Number.isFinite(v) ? v.toFixed(x.dec) : "--";
      $("card_" + x.key).classList.toggle("alert", over);
    }
  });
  $("alarmBadge").hidden = false;
  setBadge("alarmBadge", anyOver ? "Vượt ngưỡng" : "Chỉ số an toàn", anyOver ? "warn" : "ok");

  const arr = records.map((r) => r.vals[f.key]).filter(Number.isFinite);
  const u = f.unit ? ` (${f.unit})` : "";
  [["maxLabel", "Cực đại"], ["meanLabel", "Trung bình"], ["minLabel", "Cực tiểu"]].forEach(([id, t]) => $(id).textContent = t + u);
  if (arr.length) {
    const mean = arr.reduce((a, b) => a + b, 0) / arr.length;
    const std = Math.sqrt(arr.reduce((a, b) => a + (b - mean) ** 2, 0) / arr.length);
    const se = f.key === "counts" ? Math.sqrt(mean / arr.length) : std / Math.sqrt(arr.length); //tuong thich mo rong//
    const statDec = Math.max(f.dec, 1);
    const rel = mean > 0 ? ((se / mean) * 100).toFixed(1) : "0.0";
    $("vMax").textContent = Math.max(...arr).toFixed(f.dec);
    $("vMean").textContent = `${mean.toFixed(statDec)} ± ${se.toFixed(statDec)} (${rel}%)`;
    $("vMin").textContent = Math.min(...arr).toFixed(f.dec);
  } else {
    $("vMax").textContent = "--";
    $("vMean").textContent = "--";
    $("vMin").textContent = "--";
  }

  $("tbody").innerHTML = records.slice(-10).reverse().map((r) => {
    const rowOver = fields.some((x) => isOver(x.key, r.vals[x.key])) ? " over" : "";
    return `<tr><td class="tc${rowOver}">${r.stt}</td><td class="tc${rowOver}">${esc(r.time)}</td>` +
      fields.map((x) => `<td${isOver(x.key, r.vals[x.key]) ? ' class="over"' : ""}>${Number.isFinite(r.vals[x.key]) ? r.vals[x.key].toFixed(x.dec) : "--"}</td>`).join("") + `</tr>`;
  }).join("");

  if (chart) {
    const slice = records.slice(-30), lim = limits[f.key], labels = [], vals = [];
    slice.forEach((r, i) => {
      if (i > 0 && r.tsg - slice[i - 1].tsg > (POLL_MS / 1000) * 2.5) {
        labels.push("Mất mẫu");
        vals.push(null);
      }
      labels.push(r.time);
      vals.push(Number.isFinite(r.vals[f.key]) ? r.vals[f.key] : null);
    });
    chart.data.labels = labels;
    chart.data.datasets[0].data = vals;
    chart.data.datasets[1].data = labels.map(() => (Number.isFinite(lim) ? lim : null));
    chart.update();
  }
}

async function fetchData() {
  if (busy || !activeApi) return;
  busy = true;
  const ctrl = new AbortController(), id = setTimeout(() => ctrl.abort(), 8000);
  try {
    const res = await fetch(activeApi, { cache: "no-store", signal: ctrl.signal });
    clearTimeout(id);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const raw = await res.json();

    let item = raw;
    if (Array.isArray(raw) && raw.length > 0) {
      const t0 = Number(raw[0].timestamp ?? raw[0].ts);
      const t1 = Number(raw.at(-1).timestamp ?? raw.at(-1).ts);
      item = (Number.isFinite(t0) && Number.isFinite(t1) && t0 >= t1) ? raw[0] : raw.at(-1);
    }

    const pkt = item?.data && typeof item.data === "object" ? { ...item, ...item.data } : item;
    if (!pkt || typeof pkt !== "object") throw new Error("JSON không hợp lệ");

    const st = pkt.stationName || pkt.station;
    const ver = pkt.version ? ` (v${pkt.version})` : "";
    if (st) $("stationTitle").textContent = "TRẠM " + String(st).toUpperCase() + ver;

    if (!fields.length) {
      const numKeys = Object.keys(pkt).filter((k) => !META.has(k) && typeof pkt[k] !== "object" && isNum(pkt[k]));
      const ordered = [...Object.keys(KNOWN).filter((k) => numKeys.includes(k)), ...numKeys.filter((k) => !(k in KNOWN))];
      if (!ordered.length) throw new Error("Không có trường số");
      fields = ordered.map((k) => ({ key: k, ...(KNOWN[k] || { name: k, short: k, unit: "", dec: 2, lim: null }) }));
      buildUI();
    }

    const rawTs = Number(pkt.timestamp ?? pkt.ts);
    const tsg = Number.isFinite(rawTs) ? (rawTs > 1e11 ? Math.floor(rawTs / 1000) : rawTs) : Math.floor(Date.now() / 1000);
    const tsMs = isNum(pkt.ts) ? Number(pkt.ts) : tsg * 1000;
    if (seen.has(tsg)) {
      if (timer && lastNewAt && Date.now() - lastNewAt > 15000) setBadge("connBadge", "Trực tuyến (dữ liệu lặp)", "warn");
      return render();
    }
    seen.add(tsg);
    lastNewAt = Date.now();

    if (timer) {
      setBadge("connBadge", "Trực tuyến", "ok");
      if (lastConn !== "ok") {
        addLog(records.length ? "Đã khôi phục kết nối trực tuyến với trạm" : "Kết nối trực tuyến - bắt đầu thu thập dữ liệu", "ok");
        lastConn = "ok";
      }
    }

    const d = new Date(tsg * 1000);
    const fullTime = d.toLocaleString("vi-VN"), timeStr = d.toLocaleTimeString("vi-VN");
    const stationId = pkt.station_id !== undefined && pkt.station_id !== null ? String(pkt.station_id) : "";
    const stationName = pkt.stationName !== undefined && pkt.stationName !== null ? String(pkt.stationName) : (pkt.station !== undefined && pkt.station !== null ? String(pkt.station) : "");
    const version = pkt.version !== undefined && pkt.version !== null ? String(pkt.version) : "";
    const rssi = isNum(pkt.rssi) ? Number(pkt.rssi) : "";
    const level = pkt.level !== undefined && pkt.level !== null ? String(pkt.level) : "";
    const vals = {}, overList = [];
    fields.forEach((x) => {
      let v = isNum(pkt[x.key]) ? Number(pkt[x.key]) : NaN;
      if (x.zeroAsEmpty && v === 0) v = NaN;
      vals[x.key] = v;
      if (isOver(x.key, v)) overList.push(`${x.short}=${v.toFixed(x.dec)}${x.unit}`);
    });

    const prev = records.at(-1);
    if (prev && tsg - prev.tsg > (POLL_MS / 1000) * 2.5) {
      addLog(`Gián đoạn: thiếu dữ liệu khoảng ${tsg - prev.tsg} giây trước mẫu #${records.length + 1}`, "warn");
    }
    records.push({ stt: records.length + 1, tsg, tsMs, fullTime, time: timeStr, vals, stationId, stationName, version, rssi, level });

    if (overList.length) {
      if (!wasOver) {
        addLog(`Cảnh báo vượt ngưỡng tại mẫu #${records.length} (${timeStr}): ${overList.join(", ")}`, "warn");
        wasOver = true;
      }
    } else if (wasOver) {
      addLog(`Chỉ số trở về mức an toàn tại mẫu #${records.length} (${timeStr})`, "ok");
      wasOver = false;
    }

    $("btnCSV").disabled = false;
    $("btnCLEAR").disabled = false;
    render();
  } catch (e) {
    clearTimeout(id);
    const isClientOffline = !navigator.onLine;
    const err = isClientOffline ? "Mất mạng" : "Mất kết nối tới máy chủ";
    let reason = "kiểm tra lại URL hoặc cấu hình CORS/Live Server";
    if (isClientOffline) reason = "vui lòng kiểm tra kết nối mạng ở phía bạn";
    else if (e.name === "AbortError") reason = "máy chủ phản hồi quá thời gian chờ";
    else if (e.message && e.message !== "Failed to fetch") reason = e.message;
    setBadge("connBadge", err, "err");
    if (!$("alarmBadge").hidden) {
      setBadge("alarmBadge", "Ngừng cập nhật chỉ số cho đến khi kết nối mạng trở lại");
    }
    if (lastConn !== err) {
      addLog(`${err} (${reason})`, "err");
      lastConn = err;
    }
  } finally {
    busy = false;
  }
}

function resetSession(resetSchema = false) {
  records = []; seen.clear(); wasOver = false; lastNewAt = 0;
  if (resetSchema) {
    fields = []; limits = {}; activeKey = "";
    $("stationTitle").textContent = "TRẠM --";
    $("metrics").innerHTML = ""; $("thead").innerHTML = ""; $("chartTabs").innerHTML = "";
    $("limitLabel").textContent = "Ngưỡng:"; $("limitInput").value = "";
  } else {
    fields.forEach((x) => { if ($("val_" + x.key)) { $("val_" + x.key).textContent = "--"; $("card_" + x.key).classList.remove("alert"); } });
  }
  ["vMax", "vMean", "vMin", "vTime"].forEach((id) => $(id) && ($(id).textContent = id === "vTime" ? "--:--:--" : "--"));
  $("tbody").innerHTML = ""; $("countInfo").textContent = "Tổng mẫu: 0";
  $("btnCSV").disabled = true; $("btnCLEAR").disabled = true;
  if (chart) { chart.data.labels = []; chart.data.datasets.forEach((d) => d.data = []); chart.update(); }
  setBadge("connBadge", "Chờ kết nối");
  $("alarmBadge").hidden = true;
  setBadge("alarmBadge", "Chỉ số an toàn");
}

function saveFile(name, text, mime) {
  const url = URL.createObjectURL(new Blob(["\uFEFF" + text], { type: mime }));
  Object.assign(document.createElement("a"), { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

$("btnAPPLY").onclick = () => {
  if (!$("apiURL").reportValidity()) return;
  const url = $("apiURL").value.trim();
  if (url === activeApi && timer && lastConn === "ok") {
    fetchData();
    return;
  }
  if (url !== activeApi) {
    if (records.length && !confirm("Bạn đang muốn đổi sang cổng API mới? Điều đó sẽ xóa dữ liệu của phiên hiện tại. Vẫn tiếp tục?")) return;
    resetSession(true);
    addLog("Đã chuyển sang nguồn API mới");
  }
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
  activeApi = url;
  lastConn = "";
  setBadge("connBadge", "Đang kết nối...");
  addLog("Đang kết nối tới nguồn API...");
  fetchData();
  timer = setInterval(fetchData, POLL_MS);
};

$("apiURL").onkeydown = (e) => { if (e.key === "Enter") $("btnAPPLY").onclick(); };

$("btnCLEAR").onclick = () => {
  if (timer) { clearInterval(timer); timer = null; }
  lastConn = "";
  resetSession(false);
  addLog("Đã xóa dữ liệu phiên đo");
};

function timeTag() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(now.getDate())}${pad(now.getMonth() + 1)}${now.getFullYear()}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

$("btnCSV").onclick = () => {
  const cols = fields.map((x) => (x.key === "uSv" ? "uSv/h" : x.key));
  const csv = [
    ["STT", "Station_ID", "Station_Name", "Version", "Thoi_gian", "Timestamp_giay", "Timestamp_ms", ...cols, "RSSI_dBm", "Level"].join(","),
    ...records.map((r) => [
      r.stt,
      r.stationId,
      r.stationName,
      r.version,
      `"${r.fullTime}"`,
      r.tsg,
      r.tsMs,
      ...fields.map((x) => (Number.isFinite(r.vals[x.key]) ? r.vals[x.key] : "")),
      r.rssi,
      r.level
    ].join(","))
  ].join("\n");
  saveFile(`DuLieu_${timeTag()}_${records.length}.csv`, csv, "text/csv;charset=utf-8;");
  addLog(`Xuất tệp CSV (${records.length} mẫu)`);
};

$("btnEXPORTLOG").onclick = () => {
  if (!logs.length) return;
  saveFile(`NhatKy_${timeTag()}_${logs.length}.txt`, logs.slice().reverse().map((x) => x.text).join("\n"), "text/plain;charset=utf-8;");
  addLog(`Xuất tệp nhật ký (${logs.length} sự kiện)`);
};

$("limitInput").onchange = () => {
  const f = fields.find((x) => x.key === activeKey), v = parseFloat($("limitInput").value);
  if (f && Number.isFinite(v) && v >= 0) { limits[activeKey] = v; addLog(`Đặt ngưỡng ${f.short}: ${v} ${f.unit}`); }
  else delete limits[activeKey];
  render();
};

if (!chart) addLog("Không tải được thư viện đồ thị ngoại tuyến - chế độ bảng vẫn hoạt động", "warn");
addLog("Đã khởi tạo giao diện - hãy nhập URL và nhấn ÁP DỤNG");

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js");
}