export function monitorNetwork(options) {
  const { emitBatch, match, validTab, isClosed, log, settingsReady } = options;
  const decoder = new TextDecoder();

  let heartbeat;
  const canonicalFor = (_tabId, requestId) => requestId;
  const shouldInspect = tabId => !options.connected(tabId);
  function acceptNative(capture) { emitBatch(capture, capture.requestId); }
  function acceptHook(capture) { emitBatch(capture, capture.requestId); }
  function connected() {
    if (heartbeat || !options.hasPorts()) return;
    chrome.runtime.getPlatformInfo().catch(() => {});
    heartbeat = setTimeout(() => { heartbeat = undefined; connected(); }, 20000);
  }
  function removeTab(tabId) { delivery.removeTab(tabId); }

  const delivery = RS_DELIVERY.monitor({ ...options, canonicalFor });

  function parseBatch(raw) {
    if (!raw?.length) return null;
    let text = '';
    for (const { bytes } of raw) {
      if (bytes?.byteLength) text += decoder.decode(bytes, { stream: true });
      else if (!bytes) {
        decoder.decode();
        return null;
      }
    }
    text += decoder.decode();
    if (!text) return null;
    const value = JSON.parse(text);
    if (Array.isArray(value?.batch) && value.batch.length) return value.batch;
    if (Array.isArray(value) && value[0]?.messageId) return value;
    return null;
  }



  chrome.webRequest.onBeforeRequest.addListener(details => {
    if (details.method !== 'POST' || !validTab(details.tabId)) return;
    settingsReady.then(() => {
      if (!match(details.url) || isClosed(details.tabId) || !shouldInspect(details.tabId)) return;
      if (delivery.has(details.requestId)) return;
      let batch;
      try { batch = parseBatch(details.requestBody?.raw); }
      catch (error) { log('Request body unavailable', error.message); }
      if (!batch) return;
      const requestId = 'web:' + details.requestId;
      const capture = {
        batch, requestId, tabId: details.tabId, url: details.url, via: 'webRequest',
        frameId: details.frameId || 0, documentId: details.documentId,
        timestamp: details.timeStamp, startedAt: details.timeStamp,
      };
      delivery.remember(details.requestId, details.tabId, requestId);
      acceptNative(capture);
    });
  }, { urls: ['<all_urls>'] }, ['requestBody']);


  function observeHook(tabId, sender, message) {
    if (message.type === 'batchResult' && message.requestId) {
      delivery.hookResult(tabId, message);
      return;
    }
    if (message.type !== 'batchCaptured' || !Array.isArray(message.data) || !message.data.length) return;
    acceptHook({
      tabId, batch: message.data, requestId: message.requestId, url: message.url,
      frameId: sender.frameId || 0, documentId: sender.documentId, via: 'hook',
      timestamp: message.timestamp, startedAt: message.startedAt || message.timestamp || Date.now(),
    });
  }

  return { connected, observeHook, removeTab };
}
