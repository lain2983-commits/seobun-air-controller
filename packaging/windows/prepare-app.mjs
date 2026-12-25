/*
 * prepare-app.mjs
 *
 * 저장소 루트의 웹앱 정적 파일 전체를 packaging/windows/app 으로 복사한다.
 * (수정 없이 원본 그대로. exe 안에는 이 폴더가 asar로 통째로 들어간다.)
 */
import {
  copyFileSync,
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

const here = dirname(fileURLToPath(import.meta.url)); // packaging/windows
const repoRoot = resolve(here, "..", "..");
const appDir = join(here, "app");

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

rmSync(appDir, { recursive: true, force: true });
mkdirSync(appDir, { recursive: true });

const rootFiles = readdirSync(repoRoot, { withFileTypes: true })
  .filter((d) => d.isFile())
  .map((d) => d.name);
const targets = rootFiles.filter(
  (name) => name === "index.html" || name === "manifest.json" || name === "sw.js" || /\.png$/i.test(name)
);

const hashes = {};
for (const f of targets) {
  copyFileSync(join(repoRoot, f), join(appDir, f));
  hashes[f] = sha256(readFileSync(join(appDir, f)));
}

const html = readFileSync(join(appDir, "index.html"), "utf8");
const count = checkMarkers(html, "Windows 번들 index.html");

writeFileSync(
  join(appDir, "build-info.json"),
  JSON.stringify({ platform: "windows", sourceHashes: hashes }, null, 2),
  "utf8"
);

console.log("Windows 번들 app 준비 완료");
console.log("  파일:", targets.join(", "));
console.log("  index.html sha256:", hashes["index.html"]);
console.log("  기능 표식", count, "개 확인 (원본과 동일, 수정 없음)");
