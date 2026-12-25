/*
 * verify-exe.mjs
 *
 * electron-builder가 만든 win-unpacked/resources/app.asar 안에
 * 웹앱 정적 파일 전체가 원본과 같은 해시로 들어 있는지 확인한다.
 */
import { readFileSync, existsSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as asarNs from "@electron/asar";
const asar = asarNs.default || asarNs;

const here = dirname(fileURLToPath(import.meta.url));
const asarPath = join(here, "dist", "win-unpacked", "resources", "app.asar");
const portableExe = join(here, "dist", "seobun-air-controller-portable.exe");
const appDir = join(here, "app");

if (!existsSync(asarPath)) throw new Error("app.asar가 없습니다: " + asarPath);
if (!existsSync(portableExe)) throw new Error("portable exe가 없습니다: " + portableExe);

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const list = asar.listPackage(asarPath).map((p) => p.replace(/^[\\/]+/, "").replace(/\\/g, "/"));
const required = [
  "main.js",
  "chooser.html",
  "chooser-preload.js",
  "app/index.html",
  "app/manifest.json",
  "app/sw.js",
  "app/icon-192.png",
  "app/icon-512.png",
  "app/seobun-bg.png",
  "app/seobun-blade-1.png",
  "app/seobun-blade-2.png",
  "app/seobun-o-spin.png"
];
const missing = required.filter((f) => !list.includes(f));
if (missing.length) throw new Error("app.asar 누락: " + missing.join(", "));

for (const f of required.filter((x) => x.startsWith("app/") && !x.endsWith("build-info.json"))) {
  const inside = asar.extractFile(asarPath, f);
  const source = readFileSync(join(appDir, f.slice("app/".length)));
  if (sha256(inside) !== sha256(source)) throw new Error("app.asar 안 파일이 번들 원본과 다릅니다: " + f);
}

console.log("app.asar 파일", required.length, "개 + 해시 일치 확인");
console.log("portable exe:", portableExe, Math.round(statSync(portableExe).size / 1024 / 1024) + " MB");
console.log("EXE 번들 검증 통과");
