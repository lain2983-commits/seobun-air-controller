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
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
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
console.log("APK 검증 통과");
