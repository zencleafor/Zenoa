const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("overlayWhisperApi", {
  whisperStreamListDevices: () => ipcRenderer.invoke("overlay:whisper-stream-list-devices"),
  whisperStreamStart: (payload) => ipcRenderer.invoke("overlay:whisper-stream-start", payload),
  whisperStreamPull: () => ipcRenderer.invoke("overlay:whisper-stream-pull"),
  whisperStreamStop: () => ipcRenderer.invoke("overlay:whisper-stream-stop"),
  whispercppTranscribeWav: (wavBytes) => ipcRenderer.invoke("overlay:whispercpp-transcribe-wav", wavBytes)
});
