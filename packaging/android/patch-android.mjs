/*
 * patch-android.mjs
 *
 * `npx cap add android` 가 만든 Capacitor Android 프로젝트에 다음을 반영한다.
 *  1) AndroidManifest.xml: BLE 권한(BLUETOOTH_SCAN/CONNECT, 구버전 BLUETOOTH/위치) +
 *     usesCleartextTraffic=true (로컬/HTTP 통신 대비)
 *  2) 앱 이름(한글) 문자열
 *  3) 런처 아이콘(저장소 icon-512.png 기반) + 스플래시 배경(#0A0A0B)
 *  4) ic_launcher_background 색상(#0A0A0B)
 */
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync, copyFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const androidDir = join(here, "android");
const appMain = join(androidDir, "app", "src", "main");
const resDir = join(appMain, "res");
const manifestPath = join(appMain, "AndroidManifest.xml");
const stringsPath = join(resDir, "values", "strings.xml");
const bgColorPath = join(resDir, "values", "ic_launcher_background.xml");

if (!existsSync(manifestPath)) throw new Error("AndroidManifest.xml이 없습니다. 먼저 `npx cap add android`를 실행하세요.");

const APP_NAME = "공기순환기 시험 컨트롤러";
const DARK = [0x0a, 0x0a, 0x0b];

/* ---------- 1) AndroidManifest.xml ---------- */
let manifest = readFileSync(manifestPath, "utf8");

if (!manifest.includes('xmlns:tools=')) {
  manifest = manifest.replace(
    /<manifest(\s+xmlns:android="[^"]+")/,
    '<manifest$1 xmlns:tools="http://schemas.android.com/tools"'
  );
}

if (!manifest.includes("android.intent.action.TTS_SERVICE")) {
  /* v23: Android 11+ TTS 엔진 조회(package visibility) — 한국어 음성 안내용 TextToSpeech */
  manifest = manifest.replace(
    /<application\b/,
    '<queries>\n        <intent>\n            <action android:name="android.intent.action.TTS_SERVICE" />\n        </intent>\n    </queries>\n\n    <application'
  );
}

if (!manifest.includes('android:usesCleartextTraffic=')) {
  manifest = manifest.replace(/<application\b/, '<application\n        android:usesCleartextTraffic="true"');
}

if (!manifest.includes("android.permission.BLUETOOTH_SCAN")) {
  const perms = `
    <!-- Bluetooth Low Energy (웹앱의 Web Bluetooth 호출을 @capacitor-community/bluetooth-le로 연결) -->
    <uses-permission android:name="android.permission.BLUETOOTH" android:maxSdkVersion="30" tools:node="replace" />
    <uses-permission android:name="android.permission.BLUETOOTH_ADMIN" android:maxSdkVersion="30" tools:node="replace" />
    <uses-permission android:name="android.permission.ACCESS_COARSE_LOCATION" android:maxSdkVersion="30" tools:node="replace" />
    <uses-permission android:name="android.permission.ACCESS_FINE_LOCATION" android:maxSdkVersion="30" tools:node="replace" />
    <uses-permission android:name="android.permission.BLUETOOTH_SCAN" android:usesPermissionFlags="neverForLocation" tools:targetApi="s" tools:node="replace" />
    <uses-permission android:name="android.permission.BLUETOOTH_CONNECT" tools:targetApi="s" tools:node="replace" />
    <uses-feature android:name="android.hardware.bluetooth_le" android:required="false" />
`;
  manifest = manifest.replace(/<\/manifest>\s*$/, perms + "</manifest>\n");
}
writeFileSync(manifestPath, manifest, "utf8");
console.log("AndroidManifest.xml 패치 완료 (BLE 권한, usesCleartextTraffic)");

/* ---------- 2) strings.xml ---------- */
function xmlEscape(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
if (existsSync(stringsPath)) {
  let strings = readFileSync(stringsPath, "utf8");
  strings = strings.replace(/<string name="app_name">[^<]*<\/string>/, `<string name="app_name">${xmlEscape(APP_NAME)}</string>`);
  strings = strings.replace(/<string name="title_activity_main">[^<]*<\/string>/, `<string name="title_activity_main">${xmlEscape(APP_NAME)}</string>`);
  writeFileSync(stringsPath, strings, "utf8");
  console.log("strings.xml 앱 이름 반영:", APP_NAME);
}

/* ---------- 3) 런처 아이콘 ---------- */
const iconSrc = join(here, "res-src");
if (existsSync(iconSrc)) {
  for (const d of readdirSync(iconSrc)) {
    const srcDir = join(iconSrc, d);
    const dstDir = join(resDir, d);
    if (!statSync(srcDir).isDirectory() || !existsSync(dstDir)) continue;
    for (const f of readdirSync(srcDir)) {
      copyFileSync(join(srcDir, f), join(dstDir, f));
    }
  }
  console.log("런처 아이콘(res-src → res/mipmap-*) 적용 완료");
} else {
  console.warn("res-src 폴더가 없어 기본 아이콘을 유지합니다.");
}

/* ---------- 4) ic_launcher_background 색 ---------- */
if (existsSync(bgColorPath)) {
  writeFileSync(
    bgColorPath,
    `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">#0A0A0B</color>\n</resources>\n`,
    "utf8"
  );
}

/* ---------- 5) 스플래시 배경을 앱 배경색(#0A0A0B) 단색으로 ---------- */
const crcTable = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}
function solidPng(width, height, rgb) {
  const stride = width * 3 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const row = y * stride;
    raw[row] = 0; // filter: none
    for (let x = 0; x < width; x++) {
      raw[row + 1 + x * 3] = rgb[0];
      raw[row + 2 + x * 3] = rgb[1];
      raw[row + 3 + x * 3] = rgb[2];
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw, { level: 9 })),
    pngChunk("IEND", Buffer.alloc(0))
  ]);
}

function walk(dir, out) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}
let splashCount = 0;
for (const file of walk(resDir, [])) {
  const base = file.split(/[\\/]/).pop();
  if (base !== "splash.png") continue;
  const buf = readFileSync(file);
  if (buf.length < 24 || buf.readUInt32BE(0) !== 0x89504e47) continue;
  const w = buf.readUInt32BE(16);
  const h = buf.readUInt32BE(20);
  writeFileSync(file, solidPng(w, h, DARK));
  splashCount++;
}
console.log("스플래시 배경 단색 처리:", splashCount, "개");

/* ---------- 6) MainActivity: 화면 자동 꺼짐 방지(상시 켜짐) ----------
 * v22: 앱 화면이 항상 켜져 있도록 WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON을
 * onCreate에서 무조건 적용한다. ON/OFF 버튼이나 설정은 만들지 않는다. */
const javaDir = join(appMain, "java");
const javaFiles = existsSync(javaDir) ? walk(javaDir, []) : [];
const mainActivityPath = javaFiles.find((f) => f.endsWith("MainActivity.java"));
if (!mainActivityPath) throw new Error("MainActivity.java를 찾지 못했습니다: " + javaDir);
let mainActivity = readFileSync(mainActivityPath, "utf8");
if (!mainActivity.includes("FLAG_KEEP_SCREEN_ON")) {
  if (!mainActivity.includes("import android.os.Bundle;")) {
    mainActivity = mainActivity.replace(
      /(package [^\n]+\n)/,
      "$1\nimport android.os.Bundle;\nimport android.view.WindowManager;\n"
    );
  }
  const KEEP_SCREEN_ON =
    "    @Override\n" +
    "    public void onCreate(Bundle savedInstanceState) {\n" +
    "        super.onCreate(savedInstanceState);\n" +
    "        /* v22: 화면 자동 꺼짐 방지 — 항상 켜짐, ON/OFF 버튼 없음 */\n" +
    "        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);\n" +
    "    }\n";
  if (/public class MainActivity extends BridgeActivity\s*\{\s*\}/.test(mainActivity)) {
    mainActivity = mainActivity.replace(
      /public class MainActivity extends BridgeActivity\s*\{\s*\}/,
      "public class MainActivity extends BridgeActivity {\n" + KEEP_SCREEN_ON + "}"
    );
  } else {
    const close = mainActivity.lastIndexOf("}");
    mainActivity = mainActivity.slice(0, close) + "\n" + KEEP_SCREEN_ON + mainActivity.slice(close);
  }
  writeFileSync(mainActivityPath, mainActivity, "utf8");
  console.log("MainActivity.java 화면 상시 켜짐(FLAG_KEEP_SCREEN_ON) 적용");
} else {
  console.log("MainActivity.java 화면 상시 켜짐 이미 적용됨");
}
/* ---------- 7) MainActivity: v23 한국어 TTS 브리지 (window.AndroidTTS) ----------
 * v22의 화면 상시 켜짐(FLAG_KEEP_SCREEN_ON)을 유지하면서, ko-KR TextToSpeech를 초기화하고
 * addJavascriptInterface로 window.AndroidTTS.speak(text)를 노출한다. onDestroy에서 tts.shutdown(). */
if (!mainActivity.includes("AndroidTTS") || !mainActivity.includes("TextToSpeech")) {
  const pkgMatch = /^package\s+([A-Za-z0-9_.]+)\s*;/m.exec(mainActivity);
  const pkg = pkgMatch ? pkgMatch[1] : "com.seobun.aircontroller";
  const canonical = `package ${pkg};

import android.os.Bundle;
import android.speech.tts.TextToSpeech;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import com.getcapacitor.BridgeActivity;

import java.util.Locale;

public class MainActivity extends BridgeActivity {
    private TextToSpeech tts;
    private boolean ttsReady = false;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        /* v22: 화면 자동 꺼짐 방지 — 항상 켜짐, ON/OFF 버튼 없음 */
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        /* v23: 한국어 음성 안내 — Android 네이티브 TextToSpeech 브리지 (window.AndroidTTS.speak) */
        tts = new TextToSpeech(getApplicationContext(), new TextToSpeech.OnInitListener() {
            @Override
            public void onInit(int status) {
                if (status == TextToSpeech.SUCCESS && tts != null) {
                    tts.setLanguage(Locale.KOREA);
                    ttsReady = true;
                }
            }
        });
        try {
            WebView webView = getBridge().getWebView();
            if (webView != null) {
                webView.addJavascriptInterface(new TtsBridge(), "AndroidTTS");
            }
        } catch (Exception e) {
            // 브리지가 아직 없으면 웹의 speechSynthesis 폴백을 그대로 쓴다
        }
    }

    public class TtsBridge {
        @JavascriptInterface
        public void speak(String text) {
            if (!ttsReady || tts == null || text == null) return;
            final String msg = String.valueOf(text);
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (ttsReady && tts != null) {
                        tts.speak(msg, TextToSpeech.QUEUE_FLUSH, null, "seobun-v23-tts");
                    }
                }
            });
        }

        @JavascriptInterface
        public boolean isReady() {
            return ttsReady;
        }
    }

    @Override
    public void onDestroy() {
        if (tts != null) {
            try {
                tts.stop();
                tts.shutdown();
            } catch (Exception e) {
            }
            tts = null;
        }
        ttsReady = false;
        super.onDestroy();
    }
}
`;
  writeFileSync(mainActivityPath, canonical, "utf8");
  console.log("MainActivity.java v23 TTS 브리지(AndroidTTS) 적용");
} else {
  console.log("MainActivity.java v23 TTS 브리지 이미 적용됨");
}
console.log("Android 프로젝트 패치 완료");
