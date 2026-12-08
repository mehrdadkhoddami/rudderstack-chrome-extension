export function createHistory() {
  return {
    isClosed: () => false,
    relay(tabId, message) {
      chrome.runtime.sendMessage({ ...message, tabId }).catch(() => {});
    },
    rememberAlias() {},
    recoverResult() {},
    removeTab(tabId) { chrome.storage.local.remove(RS_EVENT_STATE.keys(tabId)).catch(() => {}); },
  };
}
