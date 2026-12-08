// Page-world hook for writes to the shared SDK queue.
(() => {
  if (document.currentScript?.dataset.rsDynamic !== 'true') return;
  if (window.__rsStorageMonitorInstalled) return;
  let storage;
  try { storage = window.localStorage; } catch { return; }

  const { setItem, removeItem, clear } = storage;
  let patterns = { patternRudder: true, patternQueue: true, customRules: [] };
  let lastNotification = 0;

  function matches(key) {
    if (typeof key !== 'string') return false;
    return (patterns.patternRudder && key.startsWith('rudder_') && key.endsWith('.batchQueue'))
      || (patterns.patternQueue && key.startsWith('queue.'))
      || patterns.customRules.some(rule =>
        rule?.prefix && key.startsWith(rule.prefix) && (!rule.suffix || key.endsWith(rule.suffix)));
  }

  function notify(detail) {
    try { window.dispatchEvent(new CustomEvent('rudderstack_storage_changed', { detail })); }
    catch { /* Capture must not interfere with a write. */ }
  }

  window.addEventListener('__rs_update_ls_patterns', ({ detail }) => {
    if (!detail) return;
    patterns = {
      patternRudder: detail.patternRudder !== false,
      patternQueue: detail.patternQueue !== false,
      customRules: Array.isArray(detail.customRules) ? detail.customRules : [],
    };
  });

  storage.setItem = function (key, value) {
    const result = Reflect.apply(setItem, storage, arguments);
    if (matches(key) && typeof value === 'string') notify({ key, value, timestamp: Date.now() });
    return result;
  };
  storage.removeItem = function (key) {
    const result = Reflect.apply(removeItem, storage, arguments);
    if (matches(key)) ping();
    return result;
  };
  storage.clear = function () {
    const result = Reflect.apply(clear, storage, arguments);
    ping();
    return result;
  };
  function ping() {
    const now = Date.now();
    if (now - lastNotification <= 50) return;
    lastNotification = now;
    notify(null);
  }

  window.__rsStorageMonitorInstalled = true;
  function ready() {
    window.dispatchEvent(new CustomEvent('__rs_hook_ready', { detail: { hook: 'storage' } }));
  }
  window.addEventListener('__rs_hook_query', ready);
  ready();
})();
