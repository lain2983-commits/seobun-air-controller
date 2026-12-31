/*
 * verify-apk.mjs
 *
 * 빌드된 debug APK를 풀어서
 *  - assets/public 안에 웹앱 전체 파일(index.html, 도우미 스크립트, PNG, manifest, sw.js)이 들어 있는지
 *  - APK 안의 index.html이 www/index.html과 바이트 단위로 같은지(기능 표식 포함)
 *  - AndroidManifest(바이너리)에 BLE 권한과 usesCleartextTraffic이 들어갔는지
 * 를 확인한다. (aapt2 dump 결과는 워크플로 로그에서도 따로 출력한다.)
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkMarkers } from "../feature-markers.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const apk = process.argv[2] || join(here, "dist", "seobun-air-controller-debug.apk");
if (!existsSync(apk)) throw new Error("APK가 없습니다: " + apk);

const sha = (buf) => createHash("sha256").update(buf).digest("hex");
const tmp = mkdtempSync(join(tmpdir(), "apk-verify-"));

function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...opts });
}

/* 1) APK zip 목록 */
const listing = run("unzip", ["-Z1", apk]).split(/\r?\n/).filter(Boolean);
const expected = [
  "index.html",
  "manifest.json",
  "sw.js",
  "web-bluetooth-shim.js",
  "vendor/capacitor.js",
  "vendor/capacitor-bluetooth-le.js",
  "icon-192.png",
  "icon-512.png",
  "seobun-bg.png",
  "seobun-blade-1.png",
  "seobun-blade-2.png",
  "seobun-o-spin.png"
];
const missing = expected.filter((f) => !listing.includes("assets/public/" + f));
if (missing.length) throw new Error("APK assets/public 누락: " + missing.join(", "));
console.log("APK assets/public 파일", expected.length, "개 확인");

/* 2) index.html / sw.js 해시 비교 */
run("unzip", ["-q", apk, "assets/public/*", "-d", tmp]);
const apkIndexPath = join(tmp, "assets", "public", "index.html");
const apkIndex = readFileSync(apkIndexPath);
const wwwIndex = readFileSync(join(here, "www", "index.html"));
if (sha(apkIndex) !== sha(wwwIndex)) throw new Error("APK index.html이 www/index.html과 다릅니다.");
checkMarkers(apkIndex.toString("utf8"), "APK index.html");
console.log("APK index.html == www/index.html (sha256 " + sha(apkIndex).slice(0, 12) + ") · 기능 표식 확인");

const apkSw = readFileSync(join(tmp, "assets", "public", "sw.js"), "utf8");
if (!/const CACHE_NAME = "seobun-apk-[0-9a-f]{10}";/.test(apkSw)) throw new Error("APK sw.js에 빌드별 캐시 이름이 없습니다.");
console.log("APK sw.js 빌드별 캐시 이름:", /const CACHE_NAME = "([^"]+)";/.exec(apkSw)[1]);

/* 3) 매니페스트 바이너리 문자열 확인 (aapt2로 xmltree 덤프) */
const androidHome = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
if (androidHome) {
  const buildTools = join(androidHome, "build-tools");
  let aapt2 = null;
  try {
    const versions = run("ls", [buildTools]).split(/\r?\n/).filter(Boolean).sort();
    for (const v of versions.reverse()) {
      const p = join(buildTools, v, "aapt2");
      if (existsSync(p)) { aapt2 = p; break; }
    }
  } catch (e) {}
  if (aapt2) {
    const tree = run(aapt2, ["dump", "xmltree", "--file", "AndroidManifest.xml", apk]);
    const musts = [
      "android.permission.BLUETOOTH_SCAN",
      "android.permission.BLUETOOTH_CONNECT",
      "android.permission.BLUETOOTH",
      "android.permission.ACCESS_FINE_LOCATION",
      "usesCleartextTraffic"
    ];
    const absent = musts.filter((m) => !tree.includes(m));
    if (absent.length) throw new Error("AndroidManifest.xml에 빠진 항목: " + absent.join(", "));
    const srcManifest = readFileSync(join(here, "android", "app", "src", "main", "AndroidManifest.xml"), "utf8");
    if (!srcManifest.includes('usesPermissionFlags="neverForLocation"')) throw new Error("BLUETOOTH_SCAN neverForLocation 누락");
    if (!srcManifest.includes('android:maxSdkVersion="30"')) throw new Error("구버전 위치/블루투스 권한 maxSdkVersion 누락");
    console.log("AndroidManifest.xml 권한/설정 확인:", musts.join(", "), "+ neverForLocation");
  }
}

rmSync(tmp, { recursive: true, force: true });

/* 4) MainActivity: 화면 상시 켜짐 (v22: FLAG_KEEP_SCREEN_ON 항상 적용) */
const cfg = JSON.parse(readFileSync(join(here, "capacitor.config.json"), "utf8"));
const pkgParts = String(cfg.appId || "com.seobun.aircontroller").split(".");
const mainActivitySrcPath = join(here, "android", "app", "src", "main", "java", ...pkgParts, "MainActivity.java");
if (!existsSync(mainActivitySrcPath)) throw new Error("MainActivity.java를 찾지 못했습니다: " + mainActivitySrcPath);
const mainActivitySrc = readFileSync(mainActivitySrcPath, "utf8");
if (!mainActivitySrc.includes("FLAG_KEEP_SCREEN_ON") || !/getWindow\(\)\.addFlags\(\s*WindowManager\.LayoutParams\.FLAG_KEEP_SCREEN_ON\s*\)/.test(mainActivitySrc)) {
  throw new Error("MainActivity.java에 화면 상시 켜짐(getWindow().addFlags(FLAG_KEEP_SCREEN_ON))이 없습니다.");
}
console.log("MainActivity.java 화면 상시 켜짐(FLAG_KEEP_SCREEN_ON) 확인");
/* v23: 한국어 TTS 브리지 (TextToSpeech + addJavascriptInterface("AndroidTTS") + onDestroy shutdown) */
if (!mainActivitySrc.includes("TextToSpeech") || !mainActivitySrc.includes("addJavascriptInterface") || !mainActivitySrc.includes("AndroidTTS") || !/"QUEUE_FLUSH"/.test(mainActivitySrc) || !/onDestroy\(\)/.test(mainActivitySrc) || !/tts\.shutdown\(\)/.test(mainActivitySrc) || !/Locale\.KOREA/.test(mainActivitySrc)) {
  throw new Error("MainActivity.java에 v23 한국어 TTS 브리지(AndroidTTS / TextToSpeech / QUEUE_FLUSH / onDestroy shutdown)가 없습니다.");
}
console.log("MainActivity.java v23 TTS 브리지(AndroidTTS, ko-KR, QUEUE_FLUSH, onDestroy shutdown) 확인");

/* APK 안 dex에서도 MainActivity의 onCreate + addFlags를 확인 (dexdump, SDK가 있을 때만) */
const dexHome = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
if (dexHome) {
  let dexdump = null;
  try {
    const buildTools = join(dexHome, "build-tools");
    const versions = run("ls", [buildTools]).split(/\r?\n/).filter(Boolean).sort();
    for (const v of versions.reverse()) {
      const p = join(buildTools, v, "dexdump");
      if (existsSync(p)) { dexdump = p; break; }
    }
  } catch (e) {}
  if (dexdump) {
    const dexTmp = mkdtempSync(join(tmpdir(), "apk-dex-"));
    try {
      run("unzip", ["-q", apk, "classes*.dex", "-d", dexTmp]);
      const dexFiles = readdirSync(dexTmp).filter((f) => /\.dex$/.test(f));
      const desc = "L" + pkgParts.join("/") + "/MainActivity;";
      let foundClass = false;
      let foundKeep = false;
      let foundTts = false;
      for (const f of dexFiles) {
        let out = "";
        try { out = run(dexdump, ["-d", join(dexTmp, f)]); } catch (e) { continue; }
        const at = out.indexOf("Class descriptor  : '" + desc + "'");
        if (at < 0) continue;
        foundClass = true;
        const rest = out.slice(at + 10);
        const next = rest.indexOf("Class descriptor  : '");
        const body = next >= 0 ? rest.slice(0, next) : rest;
        if (body.includes("'onCreate'") && body.includes("addFlags") && /0x80|128/.test(body)) foundKeep = true;
        if (body.includes("TextToSpeech") && body.includes("addJavascriptInterface") && body.includes("AndroidTTS") && body.includes("'onDestroy'")) foundTts = true;
      }
      if (!foundClass) throw new Error("APK dex에서 MainActivity 클래스를 찾지 못했습니다.");
      if (!foundKeep) throw new Error("APK dex의 MainActivity에 onCreate의 FLAG_KEEP_SCREEN_ON(0x80) addFlags가 없습니다.");
      console.log("APK dex MainActivity: onCreate + addFlags(0x80 = FLAG_KEEP_SCREEN_ON) 확인");
      if (!foundTts) throw new Error("APK dex의 MainActivity에 TTS 브리지(TextToSpeech / addJavascriptInterface / AndroidTTS / onDestroy)가 없습니다.");
      console.log("APK dex MainActivity: TextToSpeech + addJavascriptInterface(AndroidTTS) + onDestroy 확인");
    } finally {
      rmSync(dexTmp, { recursive: true, force: true });
    }
  }
}

const distDir = join(here, "dist");
void distDir;
console.log("APK 검증 통과");
