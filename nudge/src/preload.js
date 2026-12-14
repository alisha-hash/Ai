// The only bridge between the panel and the main process. No Node access in the page.
const { contextBridge, ipcRenderer } = require("electron")

contextBridge.exposeInMainWorld("nudge", {
  getState: () => ipcRenderer.invoke("get-state"),
  makePlan: (text) => ipcRenderer.invoke("make-plan", text),
  toggleDone: (id) => ipcRenderer.invoke("toggle-done", id),
  snooze: (id, minutes) => ipcRenderer.invoke("snooze", id, minutes),
  updateSettings: (patch) => ipcRenderer.invoke("update-settings", patch),
  hide: () => ipcRenderer.invoke("hide"),
  onState: (callback) => ipcRenderer.on("state", (_e, state) => callback(state)),
})
