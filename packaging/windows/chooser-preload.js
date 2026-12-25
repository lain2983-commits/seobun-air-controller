const { contextBridge, ipcRenderer } = require("electron/renderer");

contextBridge.exposeInMainWorld("btChooser", {
  onDevices: (callback) => {
    ipcRenderer.on("bt-devices", (_event, list) => callback(list));
  },
  select: (deviceId) => ipcRenderer.send("bt-select", String(deviceId || "")),
  cancel: () => ipcRenderer.send("bt-cancel")
});
