/*
 * 공기순환기 시험 컨트롤러 - Windows 오프라인 데스크톱 앱 (Electron)
 *
 * - 웹앱 정적 파일 전체(index.html, PNG, manifest.json, sw.js)을 exe 안에 번들(asar)한다.
 * - 인터넷 없이 동작하도록 127.0.0.1 의 고정 포트에서 로컬 정적 서버로 띄운다.
 *   (고정 포트라야 localStorage 설정이 재실행 후에도 같은 origin으로 유지된다.
 *    포트가 이미 사용 중이면 가까운 다른 포트로 넘어간다.)
 * - Web Bluetooth: Electron에서 navigator.bluetooth.requestDevice 를 쓰려면
 *   webContents 의 "select-bluetooth-device" 이벤트를 직접 처리해야 한다.
 *   여기서는 발견된 기기 목록을 작은 선택 창(chooser.html)으로 보여 주고,
 *   사용자가 고른 기기의 deviceId를 Chromium에 돌려준다.
 * - 내장 번들이 이미 오프라인이므로 sw.js 요청에는 캐시를 하지 않는 빈 워커를 돌려준다.
 *   (이전 빌드의 서비스 워커 캐시가 새 index.html을 가리는 충돌 방지)
 */
const { app, BrowserWindow, Menu, ipcMain, shell } = require("electron/main");
const path = require("node:path");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");

const APP_ROOT = path.join(__dirname, "app");
const PREFERRED_PORT = 47821;
const BLUETOOTH_PICK_TIMEOUT_MS = 120000;
const SMOKE_TEST = process.argv.includes("--smoke-test");

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8"
};

let mainWindow = null;
let chooserWindow = null;
let server = null;
let serverPort = 0;
let baseUrl = "";
let btPending = null; // { callback, devices: Map, finished, timer }
let smokeResult = null;

/* ---------- 설정 경로 고정(한글 앱 이름과 무관하게 ASCII 경로 사용) ---------- */
app.setPath("userData", path.join(app.getPath("appData"), "seobun-air-controller"));

/* ============================================================
   로컬 정적 서버 (127.0.0.1)
   ============================================================ */
function sendStatus(res, code, text) {
  res.writeHead(code, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
  res.end(text);
}

function handleRequest(req, res) {
  if (req.method !== "GET" && req.method !== "HEAD") return sendStatus(res, 405, "Method Not Allowed");

  let pathname = "/";
  try {
    pathname = decodeURIComponent(new URL(req.url, "http://127.0.0.1").pathname);
  } catch (e) {
    return sendStatus(res, 400, "Bad Request");
  }

  // 번들 앱은 자체가 오프라인 원본이므로 서비스 워커 캐시를 사용하지 않는다.
  // sw.js 요청에는 아무 일도 하지 않는 빈 워커를 돌려줘서, 이전 빌드의 캐시가
  // 새 index.html을 가리는 충돌을 막는다(등록은 성공하므로 콘솔 오류도 없다).
  if (pathname === "/sw.js" || pathname.endsWith("/sw.js")) {
    const body = "/* service worker intentionally empty in offline desktop bundle: assets come from the local bundle, no cache */\n";
    res.writeHead(200, {
      "Content-Type": "text/javascript; charset=utf-8",
      "Content-Length": Buffer.byteLength(body),
      "Cache-Control": "no-store"
    });
    return res.end(req.method === "HEAD" ? undefined : body);
  }

  if (pathname === "/" || pathname === "") pathname = "/index.html";
  const relative = pathname.replace(/^\/+/, "");
  const rootWithSep = APP_ROOT.endsWith(path.sep) ? APP_ROOT : APP_ROOT + path.sep;
  let filePath = path.resolve(APP_ROOT, relative);
  if (filePath !== APP_ROOT && !filePath.startsWith(rootWithSep)) {
    return sendStatus(res, 403, "Forbidden");
  }
  if (pathname.endsWith("/")) filePath = path.join(filePath, "index.html");

  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) return sendStatus(res, 404, "Not Found");
    const ext = path.extname(filePath).toLowerCase();
    const noStore = ext === ".html" || ext === ".js" || ext === ".mjs" || ext === ".json";
    res.writeHead(200, {
      "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
      "Content-Length": stat.size,
      "Cache-Control": noStore ? "no-store" : "public, max-age=3600"
    });
    if (req.method === "HEAD") return res.end();
    const stream = fs.createReadStream(filePath);
    stream.on("error", () => { try { res.destroy(); } catch (e) {} });
    stream.pipe(res);
  });
}

function listenOn(port) {
  return new Promise((resolve, reject) => {
    const srv = http.createServer(handleRequest);
    srv.once("error", (err) => {
      if (err && err.code === "EADDRINUSE" && port > 0 && port < PREFERRED_PORT + 20) {
        resolve(listenOn(port + 1));
      } else {
        reject(err);
      }
    });
    srv.once("listening", () => resolve({ srv, port: srv.address().port }));
    srv.listen(port, "127.0.0.1");
  });
}

async function startServer() {
  const result = await listenOn(PREFERRED_PORT);
  server = result.srv;
  serverPort = result.port;
  baseUrl = `http://127.0.0.1:${serverPort}`;
  return baseUrl;
}

/* ============================================================
   Web Bluetooth 기기 선택 (select-bluetooth-device)
   ============================================================ */
function btDevicesArray() {
  if (!btPending) return [];
  return Array.from(btPending.devices.values()).sort((a, b) => {
    const an = (a.name || "\uffff").toLowerCase();
    const bn = (b.name || "\uffff").toLowerCase();
    return an < bn ? -1 : an > bn ? 1 : 0;
  });
}

function pushBluetoothDevices() {
  if (!chooserWindow || chooserWindow.isDestroyed()) return;
  const wc = chooserWindow.webContents;
  if (wc.isDestroyed() || wc.isLoading()) return;
  try { wc.send("bt-devices", btDevicesArray()); } catch (e) {}
}

function closeBluetoothChooser() {
  const w = chooserWindow;
  chooserWindow = null;
  if (w && !w.isDestroyed()) {
    try { w.close(); } catch (e) {}
  }
}

function finishBluetoothSelection(deviceId) {
  if (!btPending || btPending.finished) return;
  btPending.finished = true;
  clearTimeout(btPending.timer);
  const callback = btPending.callback;
  btPending = null;
  closeBluetoothChooser();
  try { callback(deviceId ? String(deviceId) : ""); } catch (e) { console.error("bluetooth callback error", e); }
}

function openBluetoothChooser() {
  if (chooserWindow && !chooserWindow.isDestroyed()) {
    pushBluetoothDevices();
    return;
  }
  chooserWindow = new BrowserWindow({
    width: 420,
    height: 500,
    minWidth: 340,
    minHeight: 360,
    parent: mainWindow || undefined,
    modal: false,
    resizable: true,
    minimizable: false,
    maximizable: false,
    title: "블루투스 기기 선택",
    backgroundColor: "#121214",
    autoHideMenuBar: true,
    show: true,
    webPreferences: {
      preload: path.join(__dirname, "chooser-preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });
  try { chooserWindow.removeMenu(); } catch (e) {}
  chooserWindow.on("closed", () => {
    chooserWindow = null;
    // 사용자가 창을 닫으면 기기 선택 취소로 처리
    if (btPending && !btPending.finished) finishBluetoothSelection("");
  });
  chooserWindow.webContents.once("did-finish-load", () => pushBluetoothDevices());
  chooserWindow.loadFile(path.join(__dirname, "chooser.html"));
}

function onSelectBluetoothDevice(event, deviceList, callback) {
  event.preventDefault();
  if (!btPending) {
    btPending = {
      callback,
      devices: new Map(),
      finished: false,
      timer: setTimeout(() => finishBluetoothSelection(""), BLUETOOTH_PICK_TIMEOUT_MS)
    };
    openBluetoothChooser();
  } else {
    btPending.callback = callback;
  }
  (deviceList || []).forEach((d) => {
    if (!d || !d.deviceId) return;
    const prev = btPending.devices.get(d.deviceId);
    const name = d.deviceName || (prev && prev.name) || "";
    btPending.devices.set(d.deviceId, { id: d.deviceId, name });
  });
  pushBluetoothDevices();
}

ipcMain.on("bt-select", (event, deviceId) => {
  if (chooserWindow && !chooserWindow.isDestroyed() && event.sender === chooserWindow.webContents) {
    finishBluetoothSelection(deviceId);
  }
});

ipcMain.on("bt-cancel", (event) => {
  if (chooserWindow && !chooserWindow.isDestroyed() && event.sender === chooserWindow.webContents) {
    finishBluetoothSelection("");
  }
});

/* ============================================================
   메인 창
   ============================================================ */
function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 900,
    minWidth: 380,
    minHeight: 560,
    title: "공기순환기 시험 컨트롤러",
    backgroundColor: "#0A0A0B",
    autoHideMenuBar: true,
    show: !SMOKE_TEST,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false
    }
  });

  const wc = mainWindow.webContents;

  // Web Bluetooth: 기기 선택은 select-bluetooth-device 핸들러(위)에서 처리
  wc.on("select-bluetooth-device", onSelectBluetoothDevice);

  // 블루투스 페어링 확인(PIN 없음 확인 단계)은 자동 확인
  if (typeof wc.session.setBluetoothPairingHandler === "function") {
    wc.session.setBluetoothPairingHandler((details, callback) => {
      if (details && (details.pairingKind === "confirm" || details.pairingKind === "confirmPin")) {
        callback({ confirmed: true });
      } else {
        callback({ confirmed: false });
      }
    });
  }

  // 이 앱은 로컬 번들 밖으로 이동하지 않는다.
  wc.on("will-navigate", (event, url) => {
    if (!url.startsWith(baseUrl + "/") && url !== baseUrl) event.preventDefault();
  });
  wc.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("http://") || url.startsWith("https://")) shell.openExternal(url).catch(() => {});
    return { action: "deny" };
  });

  // F12: 개발자 도구
  wc.on("before-input-event", (event, input) => {
    if (input.type === "keyDown" && input.key === "F12") {
      wc.toggleDevTools();
      event.preventDefault();
    }
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
    if (btPending && !btPending.finished) finishBluetoothSelection("");
    closeBluetoothChooser();
  });

  if (SMOKE_TEST) attachSmokeListeners();

  mainWindow.loadURL(`${baseUrl}/index.html`);
}

/* ============================================================
   스모크 테스트 (빌드 검증용: --smoke-test)
   ============================================================ */
function smokeOutputPath() {
  const arg = process.argv.find((a) => a.startsWith("--smoke-out="));
  if (arg) return arg.slice("--smoke-out=".length).replace(/^"|"$/g, "");
  if (process.env.SEOBUN_SMOKE_OUT) return process.env.SEOBUN_SMOKE_OUT;
  return path.join(os.tmpdir(), "seobun-air-controller-smoke.json");
}

function attachSmokeListeners() {
  const wc = mainWindow.webContents;
  smokeResult = { ok: false, url: "", checks: [], consoleErrors: [], pageErrors: [] };
  wc.on("console-message", (event, level, message) => {
    // Electron 35+: 단일 이벤트 객체 형태일 수 있어 둘 다 대응
    const lvl = event && event.level !== undefined ? event.level : level;
    const msg = event && event.message !== undefined ? event.message : message;
    if (lvl === "error" || lvl === 3) smokeResult.consoleErrors.push(String(msg));
  });
  wc.on("render-process-gone", (_e, details) => {
    smokeResult.pageErrors.push("render-process-gone: " + JSON.stringify(details));
    finishSmoke(false);
  });
  wc.once("did-fail-load", (_e, code, desc, url) => {
    smokeResult.pageErrors.push(`did-fail-load ${code} ${desc} ${url}`);
    finishSmoke(false);
  });
  wc.once("did-finish-load", () => {
    smokeResult.url = wc.getURL();
    setTimeout(() => {
      wc.executeJavaScript(SMOKE_SCRIPT, true)
        .then((checks) => {
          smokeResult.checks = checks;
          const failed = checks.filter((c) => !c.ok);
          smokeResult.ok = failed.length === 0 && smokeResult.pageErrors.length === 0;
          finishSmoke(smokeResult.ok);
        })
        .catch((err) => {
          smokeResult.pageErrors.push("executeJavaScript: " + (err && err.stack ? err.stack : String(err)));
          finishSmoke(false);
        });
    }, 2500);
  });
}

function finishSmoke(ok) {
  if (!smokeResult) return;
  smokeResult.ok = !!ok;
  const out = smokeOutputPath();
  try { fs.writeFileSync(out, JSON.stringify(smokeResult, null, 2), "utf8"); } catch (e) { console.error(e); }
  setTimeout(() => {
    try { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.destroy(); } catch (e) {}
    app.exit(ok ? 0 : 1);
  }, 200);
}

const SMOKE_SCRIPT = `(async () => {
  const out = [];
  const add = (name, ok, detail) => out.push({ name: name, ok: !!ok, detail: detail === undefined ? "" : String(detail) });
  try {
    add("document.title", document.title === "공기순환기 시험 컨트롤러", document.title);
    add("Electron(navigator.bluetooth 존재)", typeof navigator.bluetooth === "object" && navigator.bluetooth !== null, String(typeof navigator.bluetooth));
    add("navigator.bluetooth.requestDevice 함수", typeof navigator.bluetooth.requestDevice === "function", String(typeof navigator.bluetooth.requestDevice));
    add("Electron 렌더러(require 없음)", typeof window.require === "undefined", String(typeof window.require));

    const tabIds = ["tabRc", "tabVsp", "tabDc", "tabSet"];
    add("하단 탭 4개 존재", tabIds.every((id) => document.getElementById(id)), tabIds.map((id) => !!document.getElementById(id)).join(","));

    const panels = { rc: "panel-rc", vsp: "panel-vsp", dc: "panel-dc", set: "panel-set" };
    let tabSwitchOk = true;
    const tabDetails = [];
    for (const id of tabIds) {
      const btn = document.getElementById(id);
      btn.click();
      const key = btn.dataset.tab;
      for (const k of Object.keys(panels)) {
        const p = document.getElementById(panels[k]);
        const shouldShow = k === key;
        if (p.hidden === shouldShow) tabSwitchOk = false; // hidden이어야 하는데 아니면 실패
      }
      if (btn.getAttribute("aria-selected") !== "true") tabSwitchOk = false;
      const p = document.getElementById(panels[key]);
      const ctrls = p.querySelectorAll("input, select, button, textarea").length;
      tabDetails.push(key + ":" + ctrls);
      if (ctrls === 0) tabSwitchOk = false;
    }
    add("탭 전환 + 패널별 컨트롤 렌더링", tabSwitchOk, tabDetails.join(" / "));

    const cfg = JSON.parse(document.getElementById("jsonBox").value);
    add("제어 데이터 JSON 생성", !!cfg && cfg["장치"] === "공기순환기 시험 컨트롤러 (ESP32)", cfg && cfg["장치"]);
    add("DC 댐퍼 6채널", Array.isArray(cfg["댐퍼"]) && cfg["댐퍼"].length === 6, cfg["댐퍼"] && cfg["댐퍼"].length);
    add("AC 댐퍼 2채널", Array.isArray(cfg["AC댐퍼"]) && cfg["AC댐퍼"].length === 2, cfg["AC댐퍼"] && cfg["AC댐퍼"].length);
    add("풍량 8모드", cfg["풍량"] && Object.keys(cfg["풍량"]).length === 8, cfg["풍량"] && Object.keys(cfg["풍량"]).join(","));
    add("DC 6채널 라벨(DC 1~6)", cfg["댐퍼"].map((r) => r["채널"]).join(",") === "DC 1,DC 2,DC 3,DC 4,DC 5,DC 6", cfg["댐퍼"].map((r) => r["채널"]).join(","));
    add("AC 라벨(AC 1~2)", cfg["AC댐퍼"].map((r) => r["채널"]).join(",") === "AC 1,AC 2", cfg["AC댐퍼"].map((r) => r["채널"]).join(","));
    add("로직 레시피 포함", cfg["로직_레시피"] && Object.keys(cfg["로직_레시피"]).length >= 2, cfg["로직_레시피"] && Object.keys(cfg["로직_레시피"]).join(","));
    add("장비 상세 설정 포함", !!cfg["장비_상세"] && Object.keys(cfg["장비_상세"]).length >= 8, cfg["장비_상세"] && Object.keys(cfg["장비_상세"]).length);
    add("JSON 텍스트 길이", document.getElementById("jsonBox").value.length > 2000, document.getElementById("jsonBox").value.length);

    add("블루투스 연결 버튼", !!document.getElementById("btBtn") && document.getElementById("btName").textContent.length > 0, document.getElementById("btName").textContent);
    add("블루투스 전송 버튼 존재", !!document.getElementById("jsonSend") && !!document.getElementById("recipeSend"), "");

    const imgs = Array.from(document.images);
    const broken = imgs.filter((im) => !im.complete || im.naturalWidth === 0).map((im) => im.getAttribute("src"));
    add("이미지 " + imgs.length + "개 로드", imgs.length >= 4 && broken.length === 0, broken.join(",") || "ok");

    let lsOk = false;
    try { localStorage.setItem("__smoke__", "1"); lsOk = localStorage.getItem("__smoke__") === "1"; localStorage.removeItem("__smoke__"); } catch (e) {}
    add("localStorage 읽기/쓰기", lsOk, "");

    const assets = ["manifest.json", "icon-192.png", "icon-512.png", "seobun-bg.png", "seobun-blade-1.png", "seobun-blade-2.png", "seobun-o-spin.png"];
    const bad = [];
    for (const a of assets) {
      try { const r = await fetch("./" + a); if (!r.ok) bad.push(a + ":" + r.status); } catch (e) { bad.push(a + ":err"); }
    }
    add("로컬 번들 자산 fetch", bad.length === 0, bad.join(",") || "ok");

    try { const r = await fetch("./sw.js"); const t = await r.text(); add("서비스 워커 캐시 충돌 방지(빈 워커)", r.status === 200 && t.includes("intentionally empty"), "status " + r.status); } catch (e) { add("서비스 워커 캐시 충돌 방지(빈 워커)", false, String(e)); }
    try { const keys = await caches.keys(); add("서비스 워커 캐시 없음", keys.length === 0, keys.join(",") || "none"); } catch (e) { add("서비스 워커 캐시 없음", false, String(e)); }
  } catch (e) {
    add("스모크 스크립트 예외", false, (e && e.stack) || String(e));
  }
  return out;
})()`;

/* ============================================================
   앱 수명 주기
   ============================================================ */
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    try {
      await startServer();
    } catch (err) {
      console.error("local server failed", err);
      app.exit(2);
      return;
    }
    createMainWindow();
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });

  app.on("before-quit", () => {
    if (btPending && !btPending.finished) {
      try { btPending.callback(""); } catch (e) {}
      btPending.finished = true;
      btPending = null;
    }
    try { if (server) server.close(); } catch (e) {}
  });
}
