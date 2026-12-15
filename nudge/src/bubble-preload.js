// Bridge for the bubble page: only the few messages the bubble needs.
// (Not named `bubble`: the bridge must not clash with the page's own names.)
const { contextBridge, ipcRenderer } = require("electron")

contextBridge.exposeInMainWorld("cueBubble", {
  dragStart: () => ipcRenderer.send("bubble:drag-start"),
  dragMove: () => ipcRenderer.send("bubble:drag-move"),
  dragEnd: () => ipcRenderer.send("bubble:drag-end"),
  open: (focusInput) => ipcRenderer.send("bubble:open", focusInput === true),
  menu: () => ipcRenderer.send("bubble:menu"),
  onFocus: (callback) => ipcRenderer.on("bubble:focus", (_e, focus) => callback(focus)),
})
