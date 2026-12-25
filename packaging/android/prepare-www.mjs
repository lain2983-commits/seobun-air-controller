/*
 * prepare-www.mjs
 *
 * 저장소 루트의 웹앱 정적 파일 전체를 packaging/android/www 로 복사한다.
 *  - index.html: 다운로드 없이 Capacitor Android WebView에서 그대로 동작하도록
 *    Capacitor core UMD, bluetooth-le 플러그인 UMD, Web Bluetooth shim 스크립트 태그만 추가
 *    (그 외 본문은 저장소 원본과 바이트 단위로 동일한지 검사).
 *  - sw.js: APK 빌드마다 캐시 이름을 새로 만들어 이전 빌드의 서비스 워커 캐시가
 *    새 index.html을 가리는 충돌을 막는다. APP_SHELL에 추가 스크립트도 넣는다.
 *  - 아이콘/배경 PNG, manifest.json: 원본 그대로 복사.
 */
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkMarkers } from "../feature-markers.mjs";

const here = dirname(fileURLToPath(import.meta.url)); // packaging/android
const repoRoot = resolve(here, "..", "..");
const www = join(here, "www");
const vendor = join(www, "vendor");

function sha256(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

rmSync(www, { recursive: true, force: true });
mkdirSync(vendor, { recursive: true });

/* 1) 루트 정적 파일 전체 복사 */
const rootFiles = readdirSync(repoRoot, { withFileTypes: true })
  .filter((d) => d.isFile())
  .map((d) => d.name);
const webFiles = rootFiles.filter(
  (name) => name === "index.html" || name === "manifest.json" || name === "sw.js" || /\.png$/i.test(name)
);
const copyTargets = ["index.html", "manifest.json", "sw.js"];
for (const f of webFiles) {
  if (!copyTargets.includes(f) && /\.png$/i.test(f)) copyTargets.push(f);
}

const sourceHashes = {};
for (const f of copyTargets) {
  copyFileSync(join(repoRoot, f), join(www, f));
  sourceHashes[f] = sha256(readFileSync(join(www, f)));
}

/* 2) Capacitor core UMD + bluetooth-le 플러그인 UMD 복사 */
const coreUmd = join(here, "node_modules", "@capacitor", "core", "dist", "capacitor.js");
const bleUmd = join(
  here,
  "node_modules",
  "@capacitor-community",
  "bluetooth-le",
  "dist",
  "plugin.js"
);
if (!existsSync(coreUmd)) throw new Error("capacitor core UMD를 찾지 못했습니다: " + coreUmd);
if (!existsSync(bleUmd)) throw new Error("bluetooth-le 플러그인 UMD를 찾지 못했습니다: " + bleUmd);
copyFileSync(coreUmd, join(vendor, "capacitor.js"));
copyFileSync(bleUmd, join(vendor, "capacitor-bluetooth-le.js"));
copyFileSync(join(here, "web-bluetooth-shim.js"), join(www, "web-bluetooth-shim.js"));

for (const extra of ["web-bluetooth-shim.js"]) {
  sourceHashes[extra] = sha256(readFileSync(join(www, extra)));
}
sourceHashes["vendor/capacitor.js"] = sha256(readFileSync(join(vendor, "capacitor.js")));
sourceHashes["vendor/capacitor-bluetooth-le.js"] = sha256(
  readFileSync(join(vendor, "capacitor-bluetooth-le.js"))
);

/* 3) index.html에 스크립트 태그 주입 (나머지는 원본 그대로) */
const originalHtml = readFileSync(join(repoRoot, "index.html"), "utf8");
checkMarkers(originalHtml, "저장소 index.html");

const anchor = '<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">';
if (!originalHtml.includes(anchor)) throw new Error("viewport meta 태그를 찾지 못했습니다.");
const injectBlock = [
  "<!-- Capacitor Android: Web Bluetooth shim (packaging/android에서 자동 삽입) -->",
  '<script src="./vendor/capacitor.js"></script>',
  '<script src="./vendor/capacitor-bluetooth-le.js"></script>',
  '<script src="./web-bluetooth-shim.js"></script>'
].join("\n");
const packagedHtml = originalHtml.replace(anchor, anchor + "\n" + injectBlock + "\n");
if (packagedHtml.replace("\n" + injectBlock + "\n", "") !== originalHtml) {
  throw new Error("index.html 주입 결과가 원본과 달라졌습니다.");
}
checkMarkers(packagedHtml, "APK용 index.html");
writeFileSync(join(www, "index.html"), packagedHtml, "utf8");

/* 4) sw.js: 빌드별 캐시 이름 + 추가 스크립트 캐시 */
const swSrc = readFileSync(join(repoRoot, "sw.js"), "utf8");
const buildId = sha256(
  Object.keys(sourceHashes)
    .sort()
    .map((k) => k + ":" + sourceHashes[k])
    .join("\n")
).slice(0, 10);
if (!/const CACHE_NAME = "[^"]+";/.test(swSrc)) throw new Error("sw.js CACHE_NAME 형식을 찾지 못했습니다.");
let swOut = swSrc.replace(/const CACHE_NAME = "[^"]+";/, `const CACHE_NAME = "seobun-apk-${buildId}";`);
if (!swOut.includes("./web-bluetooth-shim.js")) {
  swOut = swOut.replace(
    '"./seobun-o-spin.png"',
    '"./seobun-o-spin.png",\n  "./web-bluetooth-shim.js",\n  "./vendor/capacitor.js",\n  "./vendor/capacitor-bluetooth-le.js"'
  );
}
if (!swOut.includes("./web-bluetooth-shim.js")) throw new Error("sw.js APP_SHELL 수정에 실패했습니다.");
writeFileSync(join(www, "sw.js"), swOut, "utf8");

writeFileSync(
  join(www, "build-info.json"),
  JSON.stringify({ platform: "android", buildId, sourceHashes }, null, 2),
  "utf8"
);

console.log("APK용 www 준비 완료");
console.log("  buildId:", buildId);
console.log("  파일:", copyTargets.join(", "), "+ web-bluetooth-shim.js, vendor/*");
console.log("  기능 표식", checkMarkers(packagedHtml, "APK용 index.html"), "개 확인");
console.log("  index.html 원본 대비 추가분: 스크립트 태그 " + injectBlock.split("\n").length + "줄(나머지 동일)");
