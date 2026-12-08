// Page-world hook for writes to the shared SDK queue.
(() => {
  if (window.__rsStorageMonitorInstalled) return;
  let storage;
  try { storage = window.localStorage; } catch { return; }

  const target = Storage.prototype;
  const { getItem, setItem, removeItem, clear } = target;
  let patterns = { patternRudder: true, patternQueue: true, customRules: [] };
  let configured = false;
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
    configured = true;
  });

  target.setItem = function (key, value) {
    const track = this === storage && (!configured || matches(key));
    let previous;
    if (track && typeof key === 'string') {
      try { previous = Reflect.apply(getItem, this, [key]); } catch { /* Best effort. */ }
    }
    const result = Reflect.apply(setItem, this, arguments);
    if (track && typeof key === 'string' && typeof value === 'string') {
      if (previous !== undefined && previous !== value) {
        notify({ key, value, previous, timestamp: Date.now() });
      }
    }
    return result;
  };
  target.removeItem = function (key) {
    const result = Reflect.apply(removeItem, this, arguments);
    if ( this === storage && matches(key)) ping();
    return result;
  };
  target.clear = function () {
    const result = Reflect.apply(clear, this, arguments);
    if (this === storage) ping();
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
