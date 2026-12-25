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

  WebBluetoothCharacteristic.prototype.startNotifications = function () {
    var self = this;
    return getBleClient().startNotifications(this._deviceId, this._serviceUuid, this.uuid, function (dataView) {
      var evt = { type: "characteristicvaluechanged", target: self };
      self.value = dataView;
      if (typeof self.oncharacteristicvaluechanged === "function") {
        self.oncharacteristicvaluechanged(evt);
      }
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
          return getBleClient().requestDevice({
            services: scanServices,
            optionalServices: optionalServices,
            allowDuplicates: false,
            scanTimeout: 15000
          });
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
