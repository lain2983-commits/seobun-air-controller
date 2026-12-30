/*
 * web-bluetooth-shim.js
 *
 * Capacitor Android WebView에는 브라우저의 Web Bluetooth(navigator.bluetooth)가 없습니다.
 * 이 스크립트는 기존 웹앱(index.html)이 쓰는 Web Bluetooth API 부분만
 * @capacitor-community/bluetooth-le 플러그인 위에 그대로 올려 줍니다.
 * (requestDevice, device.name, gatt.connect/disconnect/connected,
 *  addEventListener("gattserverdisconnected"), getPrimaryServices,
 *  getCharacteristics, characteristic.properties, writeValue, writeValueWithoutResponse)
 *
 * 실제 Web Bluetooth가 있는 환경(데스크톱 브라우저)에서는 아무것도 하지 않습니다.
 */
(function () {
  "use strict";

  if (typeof navigator === "undefined") return;
  if (navigator.bluetooth) return; // 실제 Web Bluetooth가 이미 있으면 그대로 사용

  function getBleClient() {
    var umd = window.capacitorCommunityBluetoothLe;
    if (umd && umd.BleClient) return umd.BleClient;
    throw new Error("Bluetooth LE plugin is not loaded");
  }

  function normalizeUuid(uuid) {
    var s = String(uuid || "").toLowerCase();
    if (s.length === 4) s = "0000" + s + "-0000-1000-8000-00805f9b34fb";
    if (s.length === 8) s = s + "-0000-1000-8000-00805f9b34fb";
    return s;
  }

  function toDataView(value) {
    if (value instanceof DataView) return value;
    if (value instanceof ArrayBuffer) return new DataView(value);
    if (ArrayBuffer.isView(value)) return new DataView(value.buffer, value.byteOffset, value.byteLength);
    if (Array.isArray(value)) return new DataView(new Uint8Array(value).buffer);
    throw new TypeError("Invalid data for Bluetooth write");
  }

  /* 플러그인 초기화(권한 요청 포함)는 한 번만 수행 */
  var initPromise = null;
  function ensureInitialized() {
    if (!initPromise) {
      initPromise = Promise.resolve()
        .then(function () {
          return getBleClient().initialize({ androidNeverForLocation: true });
        })
        .catch(function (err) {
          initPromise = null;
          throw err;
        });
    }
    return initPromise;
  }

  function ensureEnabled() {
    return getBleClient()
      .isEnabled()
      .then(function (enabled) {
        if (enabled) return true;
        // 블루투스 꺼짐 → 시스템 켜기 확인창
        return getBleClient()
          .requestEnable()
          .then(function () { return getBleClient().isEnabled(); });
      })
      .then(function (enabled) {
        if (!enabled) throw new Error("Bluetooth is turned off");
        return true;
      });
  }

  /* ---------- Characteristic ---------- */
  function WebBluetoothCharacteristic(deviceId, serviceUuid, info) {
    var p = info.properties || {};
    this._deviceId = deviceId;
    this._serviceUuid = normalizeUuid(serviceUuid);
    this.uuid = normalizeUuid(info.uuid);
    this.service = null;
    this.value = null;
    this._listeners = Object.create(null);
    this.properties = {
      broadcast: !!p.broadcast,
      read: !!p.read,
      writeWithoutResponse: !!p.writeWithoutResponse,
      write: !!p.write,
      notify: !!p.notify,
      indicate: !!p.indicate,
      authenticatedSignedWrites: !!p.authenticatedSignedWrites,
      reliableWrite: !!p.reliableWrite,
      writableAuxiliaries: !!p.writableAuxiliaries,
      extendedProperties: !!p.extendedProperties
    };
  }

  WebBluetoothCharacteristic.prototype.writeValue = function (value) {
    var dv = toDataView(value);
    this.value = dv;
    return getBleClient().write(this._deviceId, this._serviceUuid, this.uuid, dv);
  };

  WebBluetoothCharacteristic.prototype.writeValueWithResponse = function (value) {
    return this.writeValue(value);
  };

  WebBluetoothCharacteristic.prototype.writeValueWithoutResponse = function (value) {
    var dv = toDataView(value);
    this.value = dv;
    return getBleClient().writeWithoutResponse(this._deviceId, this._serviceUuid, this.uuid, dv);
  };

  WebBluetoothCharacteristic.prototype.addEventListener = function (type, listener) {
    if (typeof listener !== "function") return;
    if (!this._listeners[type]) this._listeners[type] = [];
    if (this._listeners[type].indexOf(listener) === -1) this._listeners[type].push(listener);
  };

  WebBluetoothCharacteristic.prototype.removeEventListener = function (type, listener) {
    var arr = this._listeners[type];
    if (!arr) return;
    var idx = arr.indexOf(listener);
    if (idx !== -1) arr.splice(idx, 1);
  };

  WebBluetoothCharacteristic.prototype.dispatchEvent = function (event) {
    var arr = this._listeners[event && event.type];
    if (arr) {
      arr.slice().forEach(function (fn) {
        try { fn.call(this, event); } catch (e) {}
      }, this);
    }
    var handler = this["on" + (event && event.type)];
    if (typeof handler === "function") {
      try { handler.call(this, event); } catch (e) {}
    }
    return true;
  };

  WebBluetoothCharacteristic.prototype.startNotifications = function () {
    var self = this;
    return getBleClient().startNotifications(this._deviceId, this._serviceUuid, this.uuid, function (dataView) {
      var evt = { type: "characteristicvaluechanged", target: self };
      self.value = dataView;
      self.dispatchEvent(evt);
    });
  };

  WebBluetoothCharacteristic.prototype.stopNotifications = function () {
    return getBleClient().stopNotifications(this._deviceId, this._serviceUuid, this.uuid);
  };

  /* ---------- Service ---------- */
  function WebBluetoothService(deviceId, info) {
    this._deviceId = deviceId;
    this.uuid = normalizeUuid(info.uuid);
    this.isPrimary = true;
    this.device = null;
    var self = this;
    this._characteristics = (info.characteristics || []).map(function (c) {
      var ch = new WebBluetoothCharacteristic(deviceId, info.uuid, c);
      ch.service = self;
      return ch;
    });
  }

  WebBluetoothService.prototype.getCharacteristics = function () {
    return Promise.resolve(this._characteristics.slice());
  };

  WebBluetoothService.prototype.getCharacteristic = function (uuid) {
    var target = normalizeUuid(uuid);
    for (var i = 0; i < this._characteristics.length; i++) {
      if (this._characteristics[i].uuid === target) return Promise.resolve(this._characteristics[i]);
    }
    return Promise.reject(new Error("Characteristic not found: " + uuid));
  };

  /* ---------- GATT server ---------- */
  function WebBluetoothServer(device) {
    this.device = device;
    this.connected = true;
  }

  WebBluetoothServer.prototype.getPrimaryServices = function (serviceUuid) {
    var device = this.device;
    return getBleClient()
      .getServices(device.id)
      .then(function (services) {
        var list = (services || []).map(function (s) {
          var svc = new WebBluetoothService(device.id, s);
          svc.device = device;
          return svc;
        });
        if (serviceUuid) {
          var target = normalizeUuid(serviceUuid);
          list = list.filter(function (s) { return s.uuid === target; });
        }
        return list;
      });
  };

  WebBluetoothServer.prototype.getPrimaryService = function (serviceUuid) {
    return this.getPrimaryServices(serviceUuid).then(function (list) {
      if (!list.length) throw new Error("Service not found: " + serviceUuid);
      return list[0];
    });
  };

  WebBluetoothServer.prototype.disconnect = function () {
    if (this.device && this.device.gatt) this.device.gatt.disconnect();
  };

  /* ---------- GATT ---------- */
  function WebBluetoothGATT(device) {
    this._device = device;
    this._connected = false;
  }

  Object.defineProperty(WebBluetoothGATT.prototype, "connected", {
    get: function () { return this._connected; }
  });

  WebBluetoothGATT.prototype.connect = function () {
    var self = this;
    var device = this._device;
    return ensureInitialized()
      .then(function () { return ensureEnabled(); })
      .then(function () {
        return getBleClient().connect(
          device.id,
          function () {
            var wasConnected = self._connected;
            self._connected = false;
            if (wasConnected) device._dispatch("gattserverdisconnected");
          },
          { timeout: 15000 }
        );
      })
      .then(function () {
        self._connected = true;
        return new WebBluetoothServer(device);
      });
  };

  WebBluetoothGATT.prototype.disconnect = function () {
    var self = this;
    var device = this._device;
    if (!this._connected) {
      device._dispatch("gattserverdisconnected");
      return;
    }
    this._connected = false;
    getBleClient()
      .disconnect(device.id)
      .catch(function () {})
      .then(function () {
        device._dispatch("gattserverdisconnected");
      });
  };

  /* ---------- Device ---------- */
  function WebBluetoothDevice(info) {
    this.id = info.deviceId;
    this.name = info.name || "";
    this.uuids = Array.isArray(info.uuids) ? info.uuids.slice() : [];
    this._listeners = Object.create(null);
    this.gatt = new WebBluetoothGATT(this);
  }

  WebBluetoothDevice.prototype.addEventListener = function (type, listener) {
    if (typeof listener !== "function") return;
    if (!this._listeners[type]) this._listeners[type] = [];
    if (this._listeners[type].indexOf(listener) === -1) this._listeners[type].push(listener);
  };

  WebBluetoothDevice.prototype.removeEventListener = function (type, listener) {
    var arr = this._listeners[type];
    if (!arr) return;
    var idx = arr.indexOf(listener);
    if (idx !== -1) arr.splice(idx, 1);
  };

  WebBluetoothDevice.prototype.dispatchEvent = function (event) {
    var arr = this._listeners[event && event.type];
    if (arr) {
      arr.slice().forEach(function (fn) {
        try { fn.call(this, event); } catch (e) {}
      }, this);
    }
    var handler = this["on" + (event && event.type)];
    if (typeof handler === "function") {
      try { handler.call(this, event); } catch (e) {}
    }
    return true;
  };

  WebBluetoothDevice.prototype._dispatch = function (type) {
    return this.dispatchEvent({ type: type, target: this });
  };

  /* ---------- 기기 선택 창 (이름 있는 기기만 기본 표시) ----------
   * 플러그인 기본 requestDevice 창은 이름 없는 주변 기기를 전부 "Unknown"으로 보여 준다.
   * requestLEScan으로 직접 검색해 앱 안 선택 창을 띄우고, 이름이 있는 기기만 기본으로 보여 준다.
   * 이름 없는 기기는 아래 '이름 없는 기기 표시' 체크박스(기본 OFF)를 켤 때만 보인다. */
  var BT_PICKER_STYLE_ID = "sb-bt-picker-style";
  function injectBtPickerStyle() {
    if (document.getElementById(BT_PICKER_STYLE_ID)) return;
    var st = document.createElement("style");
    st.id = BT_PICKER_STYLE_ID;
    st.textContent = [
      ".sb-btp-back { position: fixed; inset: 0; z-index: 2147483000; background: rgba(0, 0, 0, .72); display: flex; align-items: center; justify-content: center; padding: 16px; }",
      ".sb-btp { width: 100%; max-width: 420px; max-height: 80vh; display: flex; flex-direction: column; background: #121214; color: #F4F4F5; border: 1px solid #27272A; border-radius: 18px; box-shadow: 0 20px 50px rgba(0, 0, 0, .7); font-family: Pretendard, -apple-system, BlinkMacSystemFont, sans-serif; overflow: hidden; }",
      ".sb-btp-head { padding: 16px 18px 8px; }",
      ".sb-btp-title { font-size: 16px; font-weight: 800; letter-spacing: -0.01em; }",
      ".sb-btp-sub { margin-top: 4px; font-size: 12px; font-weight: 600; color: #A1A1AA; }",
      ".sb-btp-list { flex: 1 1 auto; overflow-y: auto; padding: 4px 10px 8px; min-height: 96px; }",
      ".sb-btp-item { display: flex; align-items: center; justify-content: space-between; gap: 10px; width: 100%; min-height: 48px; padding: 0 10px; margin: 4px 0; border-radius: 12px; border: 1px solid #27272A; background: #18181B; color: #F4F4F5; font-family: inherit; font-size: 14px; font-weight: 700; text-align: left; cursor: pointer; }",
      ".sb-btp-item:active { background: #232327; }",
      ".sb-btp-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }",
      ".sb-btp-item.unnamed .sb-btp-name { color: #A1A1AA; font-weight: 600; }",
      ".sb-btp-meta { flex-shrink: 0; font-size: 11px; font-weight: 600; color: #71717A; }",
      ".sb-btp-empty { padding: 18px 10px; text-align: center; font-size: 13px; font-weight: 600; color: #71717A; line-height: 1.5; }",
      ".sb-btp-foot { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 10px 14px 14px; border-top: 1px solid #27272A; }",
      ".sb-btp-toggle { display: inline-flex; align-items: center; gap: 6px; min-height: 32px; font-size: 12px; font-weight: 700; color: #A1A1AA; cursor: pointer; -webkit-user-select: none; user-select: none; }",
      ".sb-btp-toggle input { width: 16px; height: 16px; margin: 0; accent-color: #38BDF8; }",
      ".sb-btp-btn { min-height: 40px; padding: 0 14px; border-radius: 999px; border: 1px solid #34343A; background: #18181B; color: #F4F4F5; font-family: inherit; font-size: 13px; font-weight: 800; cursor: pointer; }"
    ].join("\n");
    (document.head || document.documentElement).appendChild(st);
  }

  function btScanAndPickDevice(scanServices) {
    var client = getBleClient();
    /* 구버전 플러그인 호환: requestLEScan이 없으면 플러그인 기본 창을 쓴다. */
    if (typeof client.requestLEScan !== "function") {
      return client.requestDevice({
        services: scanServices,
        allowDuplicates: false,
        scanTimeout: 15000
      });
    }
    return new Promise(function (resolve, reject) {
      var devices = {};       /* deviceId → { device, localName, rssi } */
      var deviceCount = 0;
      var scanning = false;
      var finished = false;
      var showUnnamed = false;   /* 기본 OFF */
      var timer = null;

      injectBtPickerStyle();
      var back = document.createElement("div");
      back.className = "sb-btp-back";
      back.setAttribute("role", "dialog");
      back.setAttribute("aria-modal", "true");
      back.setAttribute("aria-label", "블루투스 기기 선택");
      var box = document.createElement("div");
      box.className = "sb-btp";
      var head = document.createElement("div");
      head.className = "sb-btp-head";
      var title = document.createElement("div");
      title.className = "sb-btp-title";
      title.textContent = "블루투스 기기 선택";
      var sub = document.createElement("div");
      sub.className = "sb-btp-sub";
      sub.textContent = "검색 중…";
      head.appendChild(title);
      head.appendChild(sub);
      var list = document.createElement("div");
      list.className = "sb-btp-list";
      var foot = document.createElement("div");
      foot.className = "sb-btp-foot";
      var toggle = document.createElement("label");
      toggle.className = "sb-btp-toggle";
      var cb = document.createElement("input");
      cb.type = "checkbox";
      cb.id = "sbBtpShowUnnamed";
      cb.checked = false;
      var cbt = document.createElement("span");
      cbt.textContent = "이름 없는 기기 표시";
      toggle.appendChild(cb);
      toggle.appendChild(cbt);
      var cancel = document.createElement("button");
      cancel.type = "button";
      cancel.className = "sb-btp-btn";
      cancel.textContent = "취소";
      foot.appendChild(toggle);
      foot.appendChild(cancel);
      box.appendChild(head);
      box.appendChild(list);
      box.appendChild(foot);
      back.appendChild(box);
      (document.body || document.documentElement).appendChild(back);

      function recName(r) {
        var n = r.localName || (r.device && r.device.name) || "";
        return String(n).trim();
      }
      function stopScan() {
        if (!scanning) return Promise.resolve();
        scanning = false;
        return Promise.resolve()
          .then(function () { return client.stopLEScan(); })
          .catch(function () {});
      }
      function cleanup() {
        clearTimeout(timer);
        timer = null;
        try { stopScan(); } catch (e) {}
        if (back.parentNode) back.parentNode.removeChild(back);
      }
      function fail(err) {
        if (finished) return;
        finished = true;
        cleanup();
        reject(err instanceof Error ? err : new Error(String(err || "Bluetooth scan failed")));
      }
      function choose(r) {
        if (finished) return;
        finished = true;
        cleanup();
        var d = r.device || {};
        resolve({
          deviceId: d.deviceId,
          name: recName(r) || d.name || "",
          uuids: Array.isArray(d.uuids) ? d.uuids.slice() : (Array.isArray(r.uuids) ? r.uuids.slice() : [])
        });
      }
      function render() {
        var named = [];
        var unnamed = [];
        for (var k in devices) {
          if (recName(devices[k])) named.push(devices[k]);
          else unnamed.push(devices[k]);
        }
        var byRssi = function (a, b) { return (b.rssi || -999) - (a.rssi || -999); };
        named.sort(byRssi);
        unnamed.sort(byRssi);
        var show = showUnnamed ? named.concat(unnamed) : named;
        sub.textContent = (scanning ? "검색 중… " : "검색 완료 ") + "이름 있는 기기 " + named.length + "개" +
          (showUnnamed ? " / 이름 없는 기기 " + unnamed.length + "개" : "");
        while (list.firstChild) list.removeChild(list.firstChild);
        if (!show.length) {
          var em = document.createElement("div");
          em.className = "sb-btp-empty";
          if (scanning) em.textContent = "주변 기기를 찾는 중입니다…";
          else if (unnamed.length) em.textContent = "이름 있는 기기를 찾지 못했습니다. 필요하면 아래 '이름 없는 기기 표시'를 켜 보세요.";
          else em.textContent = "주변에 블루투스 기기가 없습니다.";
          list.appendChild(em);
          return;
        }
        show.forEach(function (r) {
          var nm = recName(r);
          var it = document.createElement("button");
          it.type = "button";
          it.className = "sb-btp-item" + (nm ? "" : " unnamed");
          it.dataset.deviceId = (r.device && r.device.deviceId) || "";
          it.dataset.named = nm ? "1" : "0";
          var left = document.createElement("span");
          left.className = "sb-btp-name";
          left.textContent = nm || ("(이름 없음) " + ((r.device && r.device.deviceId) || ""));
          var meta = document.createElement("span");
          meta.className = "sb-btp-meta";
          meta.textContent = (typeof r.rssi === "number" && r.rssi < 0) ? (r.rssi + " dBm") : "";
          it.appendChild(left);
          it.appendChild(meta);
          it.addEventListener("click", function () { choose(r); });
          list.appendChild(it);
        });
      }
      cb.addEventListener("change", function () {
        showUnnamed = !!cb.checked;
        render();
      });
      cancel.addEventListener("click", function () {
        if (finished) return;
        finished = true;
        cleanup();
        reject(new Error("User cancelled"));
      });

      Promise.resolve()
        .then(function () {
          return client.requestLEScan({ services: scanServices, allowDuplicates: false }, function (res) {
            if (finished || !res) return;
            var d = res.device || {};
            var id = d.deviceId || res.deviceId;
            if (!id) return;
            if (!devices[id]) deviceCount++;
            devices[id] = { device: d, localName: res.localName || "", rssi: res.rssi, uuids: res.uuids };
            render();
          });
        })
        .then(function () {
          if (finished) { try { client.stopLEScan(); } catch (e) {} return; }
          scanning = true;
          render();
          timer = setTimeout(function () {
            stopScan().then(function () { render(); });
          }, 15000);
        })
        .catch(function (err) { fail(err); });
    });
  }

  /* ---------- navigator.bluetooth ---------- */
  var bluetooth = {
    requestDevice: function (options) {
      options = options || {};
      var optionalServices = (options.optionalServices || []).map(normalizeUuid);
      var acceptAllDevices = options.acceptAllDevices === true;
      var filters = Array.isArray(options.filters) ? options.filters : [];

      // 필터가 없으면 모든 BLE 기기를 검색 대상으로 한다.
      var scanServices = [];
      if (!acceptAllDevices && filters.length) {
        filters.forEach(function (f) {
          (f.services || []).forEach(function (s) { scanServices.push(normalizeUuid(s)); });
        });
      }

      return ensureInitialized()
        .then(function () { return ensureEnabled(); })
        .then(function () {
          return btScanAndPickDevice(scanServices, optionalServices);
        })
        .then(function (device) {
          if (!device || !device.deviceId) throw new Error("No device selected.");
          return new WebBluetoothDevice(device);
        });
    },

    getAvailability: function () {
      return Promise.resolve(true);
    },

    getDevices: function () {
      return Promise.resolve([]);
    },

    addEventListener: function () {},
    removeEventListener: function () {},
    dispatchEvent: function () { return true; }
  };

  try {
    Object.defineProperty(navigator, "bluetooth", {
      value: bluetooth,
      configurable: true,
      enumerable: true,
      writable: false
    });
  } catch (e) {
    try { navigator.bluetooth = bluetooth; } catch (e2) {}
  }
})();
