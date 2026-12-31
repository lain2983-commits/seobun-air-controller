/*
 * 기존 웹앱(index.html)의 핵심 기능이 번들 안에 그대로 들어 있는지 확인하는 표식 목록.
 * prepare 단계(빌드 전)와 APK 검증 단계(빌드 후)에서 함께 사용한다.
 */
export const REQUIRED_MARKERS = [
  ["탭: 메인화면(룸 컨트롤러)", 'id="tabRc"'],
  ["탭: 풍량 설정", 'id="tabVsp"'],
  ["탭: 댐퍼 설정", 'id="tabDc"'],
  ["탭: 조건 설정(데이터 설정)", 'id="tabSet"'],
  ["v20 탭: 장비 설정", 'id="tabCfg"'],
  ["v21 탭 이름 메인화면", "<span>메인화면</span>"],
  ["v21 탭 이름 조건 설정", "<span>조건 설정</span>"],
  ["v21 탭 이름 장비 설정", "<span>장비 설정</span>"],
  ["v21 원형 CO2 게이지", 'id="gauge"'],
  ["v21 4센서 상태 색 강조", ".s4-card[data-st=\"condense\"]"],
  ["v21 4센서 값 색상", ".s4-col:first-child .s4-val b"],
  ["v21 아이콘 토글 타일", "function itileBtn(o)"],
  ["v21 폴백 잠금 해제", "function clearFallbackSim()"],
  ["v21 제어 데이터 원래대로 통합", 'id="jsonRevert"'],
  ["v20 설정 탭 패널", 'id="panel-cfg"'],
  ["v20 점검 설정 영역(설정 탭)", 'id="checkBody"'],
  ["v20 장비 상세 설정", 'id="devDetails"'],
  ["v20 메인 블루투스 아이콘 연결/해제", "function btToggleFlow()"],
  ["v20 결로 2단계(유입/차단) 토글", "function tapCondMode()"],
  ["v20 결로 유입/차단 라벨", "COND_VARIANT_JSON"],
  ["v20 AI 결로 조합 한글(하나라도/모두/평균)", '["OR", "하나라도"]'],
  ["제어 데이터(JSON) 표시창", 'id="jsonBox"'],
  ["제어 데이터 전송 버튼", 'id="jsonSend"'],
  ["레시피 전송 버튼", 'id="recipeSend"'],
  ["블루투스 연결 흐름", "function btConnectFlow()"],
  ["Web Bluetooth 기기 요청", "navigator.bluetooth.requestDevice"],
  ["특성 쓰기(응답 없음)", "writeValueWithoutResponse"],
  ["DC 댐퍼 6채널 루프", "for (let i = 0; i < 6; i++)"],
  ["AC 댐퍼 2채널 루프", "for (let i = 0; i < 2; i++)"],
  ["VSP 8모드 정의", 'const VSP_MODES = ["자동", "전열", "바이패스", "청정", "취침", "AI모드", "결로모드", "건조모드"]'],
  ["되돌리기 스택", "const undoStack = [];"],
  ["레시피 1(건조)", "dry_ea3"],
  ["레시피 2(냉방)", "c2_ea3"],
  ["v20 점검 알람 바로 제어", 'qb.id = "checkAlarmQuickBtn"'],
  ["dry_config.h 젖음 기준", 'code: "DRY_WET_LEVEL"'],
  ["dry_config.h k-NN k", 'code: "KNN_K"'],
  ["점검 알람 정지 함수", "function setCheckAlarm(on)"],
  ["AI 함수 폴백", "function aiFallbackActive()"],
  ["AI 상태 시뮬레이션", "AI 상태 시뮬레이션"],
  ["AI 상태 시뮬레이션 세그", '"yellow s4", true));'],
  ["오류시 안전규칙(JSON)", '"오류시_안전규칙": {'],
  ["v14 댐퍼 LED 바 8칸", 'id="dmLeds"'],
  ["v15 방식 분리 키", 'function variantModeKey(mode, variant)'],
  ["v15 방식별 FAN 읽기", 'function getFanByVariant(mode, variant, side)'],
  ["v15 방식별 FAN 저장", 'function setFanByVariant(mode, variant, side, on)'],
  ["v15 방식별 DC 댐퍼 읽기", 'function getPosByVariant(mode, variant, i)'],
  ["v15 방식별 DC 댐퍼 저장", 'function setPosByVariant(mode, variant, i, p)'],
  ["v15 방식별 AC 댐퍼 읽기", 'function getAcPosByVariant(mode, variant, i)'],
  ["v15 방식별 AC 댐퍼 저장", 'function setAcPosByVariant(mode, variant, i, p)'],
  ["v15 방식별 JSON 키", 'function variantJsonKey(mode, variant)'],
  ["v14 댐퍼 LED 바 라벨", '"dm-led-lbl"'],
  ["v14 댐퍼 LED 바 세로 막대", '"dm-led-dot"'],
  ["댐퍼 LED 점등 함수", "function renderDamperLeds()"],
  ["3웨이 댐퍼 전열 상태", 'return "heat"'],
  ["v13 측정 주기 설정", 'code: "DRY_MEASURE_INTERVAL_SEC"'],
  ["v13 끄기 직전 저장 주기 설정", 'code: "DRY_PREOFF_LOG_INTERVAL_SEC"'],
  ["v13 학습 기록 초기화 버튼", 'kb.id = "knnClearBtn"'],
  ["v14 공통 숫자 카드", "function nvCard(def)"],
  ["v14 데이터 설정 급기 FAN", 'id="setFanSA"'],
  ["v14 데이터 설정 배기 FAN", 'id="setFanEA"'],
  ["v13 건조중 예외규칙(JSON)", '"건조중_예외규칙": {'],
  ["v13 운전여부 코드(JSON)", '"운전여부_코드": {'],
  ["서비스 워커 등록", 'navigator.serviceWorker.register("./sw.js")'],
  ["v19 4센서 결로 스트립", 'id="s4Strip"'],
  ["v19 4센서 평가", "function s4Eval()"],
  ["v19 AI 결로 감시 규칙", "function aiCondState(ev)"],
  ["v19 4센서 실시간 수신", 'id="btRxSensors"'],
  ["v19 BLE 4센서 파싱", "function btParseSensor(o)"],
  ["v19 4센서 기준 JSON", '"결로감시_4센서": buildS4Config()'],
  ["v19 AI 결로 JSON", '"AI_결로모드"']
];

export function checkMarkers(html, label) {
  const missing = [];
  for (const [name, marker] of REQUIRED_MARKERS) {
    if (!html.includes(marker)) missing.push(`${name} (${marker})`);
  }
  if (missing.length) {
    throw new Error(`${label}에서 기능 표식을 찾지 못했습니다:\n - ` + missing.join("\n - "));
  }
  return REQUIRED_MARKERS.length;
}
