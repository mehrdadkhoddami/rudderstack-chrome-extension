function ifOwnWindow(tabId, fn) {
  if (!tabId || tabId < 0 || myWindowId === null) return;

  const known = tabWindowMap.get(tabId);
  if (known !== undefined) {
    if (known === myWindowId) fn();
    return;
  }

  chrome.tabs.get(tabId, (tab) => {
    if (chrome.runtime.lastError || !tab) return;
    tabWindowMap.set(tabId, tab.windowId);
    if (tab.windowId === myWindowId) fn();
  });
}


const MAX_ITEMS = 200;


function saveState(tabId) {
  if (!tabId) return;
  try {
    const cache = getTabCache(tabId);
    // Pinned events survive the MAX_ITEMS cap — the user explicitly kept them.
    let entries = [...cache.items.entries()].sort((a, b) => {
      const pa = cache.pinnedIds.has(a[1].msgId || a[0]) ? 1 : 0;
      const pb = cache.pinnedIds.has(b[1].msgId || b[0]) ? 1 : 0;
      if (pa !== pb) return pb - pa;
      return (b[1].timestamp || 0) - (a[1].timestamp || 0);
    });
    if (entries.length > MAX_ITEMS) entries = entries.slice(0, MAX_ITEMS);

    const serialItems  = JSON.stringify(entries);
    const serialSent   = JSON.stringify([...cache.sentIds].slice(-MAX_ITEMS));
    const serialPinned = JSON.stringify([...cache.pinnedIds].slice(-MAX_ITEMS));

    if ((serialItems.length + serialSent.length) * 2 > 4 * 1024 * 1024) {
      rsWarn('[RS Panel] saveState: too large, skipping');
      return;
    }
    chrome.storage.local.set({
      [`allItems_${tabId}`]: serialItems,
      [`sentIds_${tabId}`]:  serialSent,
      [`pinned_${tabId}`]:   serialPinned,
      [`eventMeta_${tabId}`]: '{}',
    }, () => {
      if (chrome.runtime.lastError) rsWarn('[RS Panel] saveState:', chrome.runtime.lastError.message);
    });
  } catch(e) { rsWarn('[RS Panel] saveState exception:', e); }
}


function loadState(tabId, callback) {
  if (!tabId) { callback(); return; }
  if (getTabCache(tabId).loaded) { callback(); return; }
  chrome.storage.local.get(
    [`allItems_${tabId}`, `sentIds_${tabId}`, `pinned_${tabId}`],
    (result) => {
      const cache = getTabCache(tabId);
      try {
        if (result[`allItems_${tabId}`]) {
          const stored = new Map(JSON.parse(result[`allItems_${tabId}`]));
          // Only accept items whose key belongs to this tab (safety guard)
          stored.forEach((v, k) => {
            if (k.startsWith(`${tabId}:`) && !cache.items.has(k)) {
              cache.items.set(k, v);
            }
          });
        }
      } catch(e) { rsWarn('[RS Panel] loadState items error:', e); }
      try {
        if (result[`sentIds_${tabId}`]) {
          const stored = new Set(JSON.parse(result[`sentIds_${tabId}`]));
          stored.forEach(id => cache.sentIds.add(id));
        }
      } catch(e) { rsWarn('[RS Panel] loadState sentIds error:', e); }
      try {
        if (result[`pinned_${tabId}`]) {
          const stored = new Set(JSON.parse(result[`pinned_${tabId}`]));
          stored.forEach(id => cache.pinnedIds.add(id));
        }
      } catch(e) { rsWarn('[RS Panel] loadState pinned error:', e); }
      cache.loaded = true;
      callback();
    }
  );
}


function clearAllItems(tabId) {
  if (!tabId) return;

  const cache = getTabCache(tabId);
  cache.items.clear();
  cache.sentIds.clear();
  cache.pinnedIds.clear();
  cache.reqMap.clear();
  cache.loaded = true;

  chrome.storage.local.remove(eventState.keys(tabId));
  try { chrome.tabs.sendMessage(tabId, { type: 'clearAll' }, () => chrome.runtime.lastError); } catch(e) {}

  if (tabId === currentTabId) {
    itemList.innerHTML = '';
    document.body.classList.add('clear-list');
    document.body.classList.remove('no-matches');
    renderChips();
    //console.log(`[RS DEBUG] clearAllItems: DOM cleared for active tab ${tabId}`);
  }

  const btn = document.getElementById('clearButton');
  if (btn) { btn.classList.add('clearing'); setTimeout(() => btn.classList.remove('clearing'), 200); }
}


function ingestBatchEvents(batch, timestamp, tabId, requestId, startedAt) {
  if (!Array.isArray(batch) || !tabId || tabId < 0) return;
  if (eventState.ingestBatch(getTabCache(tabId), tabId, batch, timestamp, requestId, startedAt)) {
    saveState(tabId);
    if (tabId === currentTabId) scheduleRender();
  }
}

function applyBatchResult(tabId, result) {
  if (!tabId || tabId < 0) return;
  if (eventState.applyResult(getTabCache(tabId), result)) {
    saveState(tabId);
    if (tabId === currentTabId) scheduleRender();
  }
}

// ── CORE: ingest localStorage items — ONLY for the active tab ─────────────────
// localStorage is shared across all tabs of the same origin, so we must NEVER
// call this for a background tab. Doing so would inject the same-origin events
// into an unrelated tab's cache, making every tab look identical.
function ingestLocalStorageItems(items, tabId, timestamp) {
  if (!items || typeof items !== 'object' || tabId !== currentTabId) return;
  if (eventState.ingestStorage(getTabCache(tabId), tabId, items, timestamp)) {
    saveState(tabId);
    scheduleRender();
  }
}


function togglePin(msgId) {
  if (!currentTabId || !msgId) return;
  const cache = getTabCache(currentTabId);
  if (cache.pinnedIds.has(msgId)) cache.pinnedIds.delete(msgId);
  else cache.pinnedIds.add(msgId);
  saveState(currentTabId);
  renderAll(true); // sort order changed — full rebuild
}


function onPanelHistoryChanged() {}

function installPanelHistory() {
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.type !== 'updatePopup' && message.type !== 'batchResult') return true;

    const msgTabId = message.tabId;

    // Drop messages with invalid tabId — never fall back to currentTabId
    if (!msgTabId || msgTabId < 0) {
      rsWarn('[RS Panel] message with invalid tabId, DROPPING', msgTabId);
      if (sendResponse) sendResponse({ received: false });
      return true;
    }

    // Broadcasts reach the panel in EVERY browser window. Only the panel that
    // owns this tab's window may ingest it, otherwise the same events land in
    // two panels and both write the same tab's storage.
    if (message.type === 'batchResult') {
      ifOwnWindow(msgTabId, () => {
        applyBatchResult(msgTabId, message);
      });
      if (sendResponse) sendResponse({ received: true });
      return true;
    }

    //console.log(`[RS DEBUG] updatePopup | src=${message.source} | msgTabId=${msgTabId} | currentTabId=${currentTabId} | isActive=${msgTabId === currentTabId}`);

    if (message.source === 'network' && Array.isArray(message.data)) {
      // Network (batch) events are ingested for background tabs too — but only
      // background tabs of THIS window, so the data is ready on tab switch.
      ifOwnWindow(msgTabId, () => {
        ingestBatchEvents(message.data, message.timestamp, msgTabId, message.requestId, message.startedAt);
      });
    } else if (message.source === 'localStorage' && message.data) {
      // localStorage events are only accepted for the active tab (guard is inside
      // ingestLocalStorageItems) to prevent same-origin bleed.
      ifOwnWindow(msgTabId, () => {
        ingestLocalStorageItems(message.data, msgTabId, message.timestamp);
      });
    }

    if (sendResponse) sendResponse({ received: true });
    return true;
  });


}
