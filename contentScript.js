// Isolated-world bridge between the page hooks and the service worker.
(() => {
  const queue = RS_QUEUE;
  const EARLY_WRITE_LIMIT = 500;
  const pendingMessages = [];
  const earlyWrites = [];
  const ownership = RS_QUEUE_OWNERSHIP.create();
  const updates = RS_QUEUE_UPDATES.create({ send, recover: notifyOwned });
  let patterns = { patternRudder: true, patternQueue: true, customRules: [] };
  let pattern = '/beacon/v1/batch';
  let debug = false;
  let configReady = false;
  let port;
  let reconnectTimer;
  let reconnectAttempts = 0;

  function warn(message, error) {
    if (debug) console.warn('[RS content]', message, error);
  }

  function publish(type, detail) {
    window.dispatchEvent(new CustomEvent(type, { detail }));
  }

  function send(message) {
    if (port) {
      try { port.postMessage(message); return; }
      catch (error) {
        warn('Port send failed', error);
        const previous = port;
        port = undefined;
        try { previous.disconnect(); } catch { /* Already disconnected. */ }
      }
    }
    pendingMessages.push(message);
    if (pendingMessages.length > 200) pendingMessages.shift();
    scheduleReconnect();
  }

  function inject(filename, details, onLoad, onError) {
    const script = document.createElement('script');
    script.src = chrome.runtime.getURL(filename);
    Object.assign(script.dataset, details, { rsDynamic: 'true' });
    script.onload = () => { script.remove(); onLoad(); };
    script.onerror = () => { script.remove(); onError(); };
    (document.head || document.documentElement).appendChild(script);
  }

  function updatePageConfig() {
    publish('__rs_update_pattern', { pattern, debug });
    publish('__rs_update_debug', { debug });
    if (configReady) publish('__rs_update_ls_patterns', patterns);
  }

  function notifyOwned() {
    const data = ownership.collect(patterns);
    if (Object.keys(data).length) send({ type: 'storageChanged', data, timestamp: Date.now() });
  }

  function handleWrite(detail) {
    if (!queue.matches(detail.key, patterns)) return;
    updates.notify(ownership.claim(detail), detail.timestamp || Date.now());
  }

  function ready() {
    if (!configReady || !ownership.ready()) return;
    for (const detail of earlyWrites.splice(0)) handleWrite(detail);
    notifyOwned();
  }

  function updateSettings(changes) {
    if (changes.batchUrlPattern) pattern = changes.batchUrlPattern.newValue || '/beacon/v1/batch';
    if (changes.enableDebug) debug = changes.enableDebug.newValue === true;
    if (changes.patternRudder) patterns.patternRudder = changes.patternRudder.newValue !== false;
    if (changes.patternQueue) patterns.patternQueue = changes.patternQueue.newValue !== false;
    if (changes.customLsPatterns) {
      const rules = changes.customLsPatterns.newValue;
      patterns.customRules = Array.isArray(rules) ? rules : [];
    }
    updatePageConfig();
    if (changes.patternRudder || changes.patternQueue || changes.customLsPatterns) notifyOwned();
  }

  window.addEventListener('__rs_hook_ready', updatePageConfig);
  window.addEventListener('__rs_batch_captured', ({ detail }) => {
    if (!Array.isArray(detail?.batch) || !detail.batch.length) return;
    const { batch, timestamp, requestId, url, startedAt } = detail;
    updates.flush();
    send({ type: 'batchCaptured', data: batch, timestamp, requestId, url, startedAt });
  });
  window.addEventListener('__rs_batch_result', ({ detail }) => {
    if (typeof detail?.requestId !== 'string') return;
    const { requestId, status, ok, error, timestamp, responseType } = detail;
    send({ type: 'batchResult', requestId, status, ok, error, timestamp, responseType });
  });
  window.addEventListener('rudderstack_storage_changed', ({ detail }) => {
    if (typeof detail?.value !== 'string') {
      updates.cleared();
      return;
    }
    if (!configReady || !ownership.ready()) {
      earlyWrites.push(detail);
      if (earlyWrites.length > EARLY_WRITE_LIMIT) earlyWrites.shift();
      return;
    }
    handleWrite(detail);
  });

  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (message.type === 'getItems') {
      const items = ownership.collect(patterns);
      updates.includeStaged(items);
      respond({ items });
    } else if (message.type === 'clearAll') respond({ success: true });
  });

  function scheduleReconnect() {
    if (reconnectTimer || !chrome.runtime.id) return;
    const delay = Math.min(30000, 500 * 2 ** Math.min(reconnectAttempts++, 6));
    reconnectTimer = setTimeout(() => {
      reconnectTimer = undefined;
      connect();
    }, delay);
  }

  function connect() {
    if (port) return;
    try {
      const connection = chrome.runtime.connect({ name: 'rudderstack-monitor' });
      port = connection;
      connection.onDisconnect.addListener(() => {
        // Reading lastError avoids an unchecked disconnect warning.
        void chrome.runtime.lastError;
        if (port !== connection) return;
        port = undefined;
        scheduleReconnect();
      });
      connection.onMessage.addListener(message => {
        if (port !== connection) return;
        if (message.type === 'captureConfig') {
          ownership.identify(message.tabId);
          reconnectAttempts = 0;
          ready();
        } else if (message.type !== 'patternUpdate') return;
        if (message.pattern) pattern = message.pattern;
        updatePageConfig();
      });
      for (const message of pendingMessages.splice(0)) send(message);
    } catch (error) {
      warn('Could not connect', error);
      port = undefined;
      scheduleReconnect();
    }
  }

  chrome.storage.onChanged.addListener((changes, area) => { if (area === 'local') updateSettings(changes); });
  chrome.storage.local.get(['batchUrlPattern', 'enableDebug', 'patternRudder', 'patternQueue', 'customLsPatterns'])
    .then(settings => {
      pattern = settings.batchUrlPattern || pattern;
      debug = settings.enableDebug === true;
      patterns = {
        patternRudder: settings.patternRudder !== false,
        patternQueue: settings.patternQueue !== false,
        customRules: Array.isArray(settings.customLsPatterns) ? settings.customLsPatterns : [],
      };
    }).catch(error => warn('Could not load capture settings', error)).finally(() => {
      configReady = true;
      RS_NETWORK_PAGE.setup(inject, { pattern, debug: String(debug) }, updatePageConfig);
      ownership.setup(inject, updatePageConfig, notifyOwned);
      updatePageConfig();
      publish('__rs_hook_query');
      ready();
      updates.start();
    });

  window.addEventListener('pagehide', () => updates.flush());
  window.addEventListener('pageshow', () => { if (!port) connect(); });
  connect();
})();
