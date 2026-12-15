// The only bridge between the panel and the main process. No Node access in the page.
const { contextBridge, ipcRenderer } = require("electron")

contextBridge.exposeInMainWorld("cue", {
  getState: () => ipcRenderer.invoke("get-state"),
  makePlan: (text) => ipcRenderer.invoke("make-plan", text),
  toggleDone: (id) => ipcRenderer.invoke("toggle-done", id),
  snooze: (id, minutes) => ipcRenderer.invoke("snooze", id, minutes), // -> { logIndex } if a waiting reminder was put off
  dismissReminder: (id) => ipcRenderer.invoke("dismiss-reminder", id), // -> { logIndex }
  setIgnoreReason: (index, reason) => ipcRenderer.invoke("set-ignore-reason", index, reason),
  getIgnoreSummary: () => ipcRenderer.invoke("get-ignore-summary"),
  startFocus: (id) => ipcRenderer.invoke("start-focus", id), // "Start with me": 5 minutes on the first step
  extendFocus: (minutes) => ipcRenderer.invoke("extend-focus", minutes),
  endFocus: (done) => ipcRenderer.invoke("end-focus", done),
  shrinkTask: (id) => ipcRenderer.invoke("shrink-task", id), // -> { ok, proposal } or { ok: false, error }
  applyShrink: (id, proposal) => ipcRenderer.invoke("apply-shrink", id, proposal),
  updateSettings: (patch) => ipcRenderer.invoke("update-settings", patch),
  hide: () => ipcRenderer.invoke("hide"),
  onState: (callback) => ipcRenderer.on("state", (_e, state) => callback(state)),
})
