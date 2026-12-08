export function createHistory() {
  const history = RS_EVENT_STATE;
  const tabHistory = new Map();
  const writes = new Map();
  const closingTabs = new Set();
  const validTab = tabId => Number.isInteger(tabId) && tabId >= 0;
  const log = (...args) => console.warn('[RS history]', ...args);

  function enqueue(tabId, operation) {
    const prior = writes.get(tabId) || Promise.resolve();
    const task = prior.catch(() => {}).then(operation);
    writes.set(tabId, task);
    const release = () => { if (writes.get(tabId) === task) writes.delete(tabId); };
    task.then(release, release);
    return task;
  }

  function changeHistory(tabId, change) {
    return enqueue(tabId, async () => {
      if (closingTabs.has(tabId)) return;
      let state = tabHistory.get(tabId);
      if (!state) state = history.hydrate(tabId, await chrome.storage.local.get(history.keys(tabId)));
      if (closingTabs.has(tabId)) return;
      if (change(state)) {
        state.revision++;
        try {
          await chrome.storage.local.set(history.snapshot(tabId, state));
        } catch {
          // A busy profile can reach the shared storage quota. Retry with a
          // smaller snapshot of this tab before reporting a persistence failure.
          try {
            await chrome.storage.local.set(history.snapshot(tabId, state, 64 * 1024));
          } catch (error) {
            tabHistory.delete(tabId);
            throw error;
          }
        }
      }
      tabHistory.delete(tabId);
      tabHistory.set(tabId, state);
      if (tabHistory.size > 12) tabHistory.delete(tabHistory.keys().next().value);
    });
  }

  function relay(tabId, message) {
    if (!validTab(tabId) || closingTabs.has(tabId)) return;
    changeHistory(tabId, state => {
      if (message.type === 'batchResult') return history.applyResult(state, message);
      if (message.source === 'network') {
        return history.ingestBatch(state, tabId, message.data, message.timestamp, message.requestId, message.startedAt);
      }
      return history.ingestStorage(state, tabId, message.data, message.timestamp);
    }).catch(error => log('Could not save event', error.message));
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    const isPanel = sender.url === chrome.runtime.getURL('sidepanel.html')
      || sender.url === chrome.runtime.getURL('popup.html');
    if (!isPanel || sender.id !== chrome.runtime.id || !validTab(message.tabId)) return;
    const tabId = message.tabId;
    let action;
    if (message.type === 'historyPin') {
      action = state => {
        if (!state.items.has(tabId + ':' + message.msgId)) return false;
        if (state.pinnedIds.has(message.msgId)) state.pinnedIds.delete(message.msgId);
        else state.pinnedIds.add(message.msgId);
        return true;
      };
    } else if (message.type === 'historyClear') {
      const clearedAt = Date.now();
      const queued = chrome.tabs.sendMessage(tabId, { type: 'getItems' }).catch(() => null);
      let queuedIds = [];
      enqueue(tabId, async () => {
        const response = await queued;
        queuedIds = Object.keys(response?.items || {});
      }).catch(() => {});
      action = state => {
        history.clear(state, queuedIds, clearedAt);
        return true;
      };
    } else if (message.type === 'historyStorageSnapshot') {
      action = state => history.ingestStorage(state, tabId, message.data, message.timestamp);
    } else return;
    changeHistory(tabId, action).then(
      () => sendResponse({ ok: true }),
      error => sendResponse({ ok: false, error: error.message }),
    );
    return true;
  });

  function removeTab(tabId) {
    closingTabs.add(tabId);
    if (closingTabs.size > 2000) closingTabs.delete(closingTabs.values().next().value);
    enqueue(tabId, async () => {
      tabHistory.delete(tabId);
      await chrome.storage.local.remove(history.keys(tabId));
    }).catch(error => log('Could not remove history', error.message));
  }

  return {
    isClosed: tabId => closingTabs.has(tabId), relay, removeTab,
    rememberAlias(tabId, requestId, canonical) {
      changeHistory(tabId, state => history.aliasRequest(state, requestId, canonical))
        .catch(error => log('Could not retain native request association', error.message));
    },
    recoverResult(tabId, result) {
      changeHistory(tabId, state => history.applyResult(state, result, false))
        .catch(error => log('Could not restore native request association', error.message));
    },
  };
}
