const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("zenoa", {
  onOverlayState: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on("zenoa:overlay-state", listener);
    return () => ipcRenderer.removeListener("zenoa:overlay-state", listener);
  },
  onSettingsUpdated: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on("zenoa:settings-updated", listener);
    return () => ipcRenderer.removeListener("zenoa:settings-updated", listener);
  },
  onModelDownloadProgress: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on("zenoa:model-download-progress", listener);
    return () => ipcRenderer.removeListener("zenoa:model-download-progress", listener);
  },
  onDevModelsUpdated: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on("zenoa:dev-models-updated", listener);
    return () => ipcRenderer.removeListener("zenoa:dev-models-updated", listener);
  },
  getSettingsPayload: () => ipcRenderer.invoke("zenoa:get-settings-payload"),
  saveSettings: (payload) => ipcRenderer.invoke("zenoa:save-settings", payload),
  copyOverlayText: () => ipcRenderer.invoke("zenoa:copy-overlay-text"),
  toggleDictation: () => ipcRenderer.invoke("zenoa:toggle-dictation"),
  setOverlayViewMode: (mode) => ipcRenderer.invoke("zenoa:set-overlay-view-mode", mode),
  openSettings: () => ipcRenderer.invoke("zenoa:open-settings"),
  openOverlay: () => ipcRenderer.invoke("zenoa:open-overlay"),
  openOutputFolder: () => ipcRenderer.invoke("zenoa:open-output-folder"),
  downloadModel: (modelId) => ipcRenderer.invoke("zenoa:download-model", modelId),
  closeSettings: () => ipcRenderer.invoke("zenoa:close-settings"),
  hideOverlay: () => ipcRenderer.invoke("zenoa:hide-overlay")
});
