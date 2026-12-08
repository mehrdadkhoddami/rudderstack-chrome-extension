function historyCommand(type, tabId, details = {}) {
  return chrome.runtime.sendMessage({ type, tabId, ...details }).then(response => {
    if (!response?.ok) throw new Error(response?.error || 'No response from the event store');
  });
}


function loadState(tabId, callback) {
  if (!tabId) { callback(); return; }
  const previous = getTabCache(tabId);
  chrome.storage.local.get(eventState.keys(tabId)).then(values => {
    if (!tabCache.has(tabId)) return;
    const state = eventState.hydrate(tabId, values);
    if (state.revision >= getTabCache(tabId).revision) tabCache.set(tabId, state);
    callback();
  }).catch(error => {
    previous.loaded = true;
    rsWarn('[RS Panel] Could not load history:', error);
    callback();
  });
}
function clearAllItems(tabId) {
  if (tabId) historyCommand('historyClear', tabId).catch(() => showToast('Could not clear events', 'error'));
}
function togglePin(msgId) {
  if (!currentTabId || !msgId) return;
  historyCommand('historyPin', currentTabId, { msgId })
    .catch(() => showToast('Could not update pin', 'error'));
}
function ingestLocalStorageItems(items, tabId, timestamp) {
  if (!items || typeof items !== 'object' || tabId !== currentTabId) return;
  historyCommand('historyStorageSnapshot', tabId, { data: items, timestamp })
    .catch(error => rsWarn('[RS Panel] Could not read the page queue:', error));
}
function installPanelHistory() {}
function onPanelHistoryChanged(changes) {
  const tabId = currentTabId;
  if (!tabId) return;
  const [items, sent, pinned] = eventState.keys(tabId);
  if (!changes[items] && !changes[sent] && !changes[pinned]) return;
  loadState(tabId, () => { if (tabId === currentTabId) scheduleRender(Boolean(changes[pinned])); });
}
