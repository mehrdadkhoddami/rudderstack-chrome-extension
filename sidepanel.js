// sidepanel.js
/*!
 * RudderStack Tracker Chrome Extension
 * Developed by: Mehrdad Khoddami
 * License: MIT
 */

// ═══════════════════════════════════════════════════════════════
// DESIGN PRINCIPLE:
//   - tabCache     : per-tab view of history, writable in the legacy mode
//   - currentTabId : which tab is currently shown in the sidepanel
//   - Cache key    : `${tabId}:${msgId}` — composite key prevents cross-tab
//     contamination when two tabs open the same site with identical messageIds.
//   - sentIds      : stores raw msgId per-tab (for sent badge logic)
//   - localStorage : ONLY fetched for the active tab — never for background tabs.
//     This prevents shared-origin localStorage from bleeding events across tabs.
// ═══════════════════════════════════════════════════════════════

// ── Event types the tracker ingests ───────────────────────────────────────────
// The display order for type facets.
const TRACKED_EVENT_TYPES = ['track', 'page', 'screen', 'identify', 'group', 'alias'];
const eventState = RS_EVENT_STATE;
const propertyFilters = RS_PROPERTY_FILTER;
const searchSuggestions = RS_SEARCH_SUGGESTIONS;

// ── Per-tab in-memory cache ───────────────────────────────────────────────────
const tabCache = new Map();

function getTabCache(tabId) {
  if (!tabCache.has(tabId)) {
    tabCache.set(tabId, eventState.create());
  }
  return tabCache.get(tabId);
}

// ── Active tab pointer ────────────────────────────────────────────────────────
let currentTabId = null;

// ── Window isolation ──────────────────────────────────────────────────────────
// Chrome creates ONE side panel document per browser window, but chrome.tabs
// events and chrome.runtime.sendMessage broadcasts are global. Without this
// guard, the panel in window A reacts to tab activity in window B and shows
// its events. Every tab event and every ingest is scoped to myWindowId.
let myWindowId = null;

// tabId → windowId, so the hot ingest path avoids an async chrome.tabs.get
// for tabs it has already seen.
const tabWindowMap = new Map();

// Runs `fn` only if the tab belongs to this panel's window.
// Caches every tab currently in this window so the first events don't each
// pay for a lookup.
function primeWindowTabs(callback) {
  if (myWindowId === null) { if (callback) callback(); return; }
  chrome.tabs.query({ windowId: myWindowId }, (tabs) => {
    if (!chrome.runtime.lastError && tabs) {
      tabs.forEach(t => tabWindowMap.set(t.id, t.windowId));
    }
    if (callback) callback();
  });
}

// Re-points the panel at whatever tab is active in ITS window. Used when the
// tab it was showing was dragged into (or out of) another window.
function resyncActiveTab() {
  if (myWindowId === null) return;
  chrome.tabs.query({ active: true, windowId: myWindowId }, (tabs) => {
    const tab = tabs && tabs[0];
    if (!tab) return;
    tabWindowMap.set(tab.id, tab.windowId);
    if (tab.id !== currentTabId) switchToTab(tab.id);
  });
}

// sidepanel-init.js uses these getters for live stats
Object.defineProperty(window, 'allItems', {
  get: () => currentTabId ? getTabCache(currentTabId).items : new Map(),
  configurable: true,
});
Object.defineProperty(window, 'sentMessageIds', {
  get: () => currentTabId ? getTabCache(currentTabId).sentIds : new Set(),
  configurable: true,
});

// ── Settings ──────────────────────────────────────────────────────────────────
let _showJsonViewer = true;
let _debugEnabled   = false;

function rsLog(...args) {
  if (_debugEnabled) console.log(...args);
}

function rsWarn(...args) {
  if (_debugEnabled) console.warn(...args);
}

chrome.storage.local.get(['showJsonViewer', 'enableDebug'], (res) => {
  _showJsonViewer = res.showJsonViewer !== false;
  _debugEnabled   = res.enableDebug === true;
});

// ── DOM refs ──────────────────────────────────────────────────────────────────
const filterInput = document.getElementById('filter-input');
const clearBtn    = document.getElementById('clear-btn');
const eventSuggestions = document.getElementById('event-suggestions');
const itemList    = document.getElementById('localStorage-items');
const chipBar     = document.getElementById('facet-chips');
const propertyToggle = document.getElementById('property-filter-toggle');
const propertyForm = document.getElementById('property-filter-form');
const propertyKey = document.getElementById('property-filter-key');
const propertyNames = document.getElementById('property-filter-names');
const propertyCondition = document.getElementById('property-filter-condition');
const propertyValue = document.getElementById('property-filter-value');
const propertyValueField = document.getElementById('property-filter-value-field');
const propertyStatus = document.getElementById('property-filter-status');
const propertySummary = document.getElementById('property-filter-summary');
const propertyClear = document.getElementById('property-filter-clear');

// ── Active facets ─────────────────────────────────────────────────────────────
let activeType   = 'all';   // 'all' | one of TRACKED_EVENT_TYPES
let failedOnly   = false;   // show only events whose batch failed
let exactEventName = '';
let eventSuggestionsRequested = false;
let eventOptions = [];
let activeEventOption = -1;
let propertyFilter = null;
let suggestionSource;
let suggestedNames;
let hidePropertyTooltip;
let refreshJsonScrollbars;

const JSON_CLASSES = {
  int: 'json-int', float: 'json-float', boolean: 'json-boolean',
  null: 'json-null', string: 'json-string', object: 'json-object', array: 'json-array',
};

// ── Filter ────────────────────────────────────────────────────────────────────
// Search runs against the event's indexed fields and properties or traits.
function applyFilter() {
  const q = filterInput.value.trim().toLowerCase();
  clearBtn.style.display = q ? 'block' : 'none';
  filterInput.classList.toggle('exact-event-name', Boolean(exactEventName));

  let visible = 0;
  for (const el of itemList.children) {
    const haystack = el.getAttribute('data-search') || '';
    const type     = el.getAttribute('data-type') || '';
    const failed   = el.getAttribute('data-failed') === '1';

    const matchesText = exactEventName
      ? el.getAttribute('data-event-name') === exactEventName
      : !q || haystack.includes(q);
    const matchesType   = activeType === 'all' || type === activeType;
    const matchesStatus = !failedOnly || failed;
    const matchesProperties = el.rsFilterProperties(propertyFilter);
    const show = matchesText && matchesType && matchesStatus && matchesProperties;

    if (!show && !el.classList.contains('hidden')) hidePropertyTooltip?.(el);
    el.classList.toggle('hidden', !show);
    if (show) visible++;
  }

  // Distinguish "nothing captured yet" from "filter matched nothing"
  const hasItems = itemList.children.length > 0;
  document.body.classList.toggle('no-matches', hasItems && visible === 0);

  if (propertyFilter) {
    const { key, condition, value } = propertyFilter;
    const rule = condition === 'exists' ? `${key} exists` : `${key} ${condition} ${JSON.stringify(value)}`;
    const summary = `${visible} of ${itemList.children.length} events · ${rule}`;
    if (propertySummary.textContent !== summary) propertySummary.textContent = summary;
  }
  if (eventSuggestionsRequested) updateEventSuggestions();
  if (!propertyForm.hidden) updatePropertySuggestions();
  refreshJsonScrollbars?.();
}

function highlightEventOption(index) {
  eventSuggestions.children[activeEventOption]?.setAttribute('aria-selected', 'false');
  activeEventOption = index;
  const option = eventSuggestions.children[index];
  if (option) {
    option.setAttribute('aria-selected', 'true');
    filterInput.setAttribute('aria-activedescendant', option.id);
  } else {
    filterInput.removeAttribute('aria-activedescendant');
  }
}

function updateEventSuggestions() {
  const items = currentTabId ? getTabCache(currentTabId).items.values() : [];
  const names = searchSuggestions.suggestNames(searchSuggestions.collectEventNames(items), filterInput.value);
  if (names.length !== eventOptions.length || names.some((name, index) => name !== eventOptions[index])) {
    const previousName = eventOptions[activeEventOption];
    eventOptions = names;
    eventSuggestions.replaceChildren(...names.map((name, index) => {
      const option = document.createElement('div');
      option.id = 'event-suggestion-' + index;
      option.className = 'event-suggestion';
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', 'false');
      option.textContent = name;
      return option;
    }));
    highlightEventOption(names.indexOf(previousName));
  }
  eventSuggestions.hidden = names.length === 0;
  filterInput.setAttribute('aria-expanded', String(!eventSuggestions.hidden));
}

function dismissEventSuggestions() {
  eventSuggestionsRequested = false;
  eventSuggestions.hidden = true;
  filterInput.setAttribute('aria-expanded', 'false');
  highlightEventOption(-1);
}

function selectEventSuggestion(name) {
  exactEventName = name;
  filterInput.value = name;
  dismissEventSuggestions();
  applyFilter();
}

filterInput.addEventListener('input', () => {
  exactEventName = '';
  if (filterInput.value.trim()) {
    eventSuggestionsRequested = true;
    highlightEventOption(-1);
  } else {
    dismissEventSuggestions();
  }
  applyFilter();
});
filterInput.addEventListener('focus', () => {
  if (exactEventName || !filterInput.value.trim()) return;
  eventSuggestionsRequested = true;
  updateEventSuggestions();
});
filterInput.addEventListener('blur', dismissEventSuggestions);
filterInput.addEventListener('keydown', event => {
  if (event.isComposing) return;
  if (event.key === 'Escape' && eventSuggestionsRequested) {
    event.preventDefault();
    dismissEventSuggestions();
  } else if (event.key === 'Enter' && activeEventOption >= 0) {
    event.preventDefault();
    selectEventSuggestion(eventOptions[activeEventOption]);
  } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    eventSuggestionsRequested = true;
    updateEventSuggestions();
    if (!eventOptions.length) return;
    event.preventDefault();
    const last = eventOptions.length - 1;
    const index = event.key === 'ArrowDown'
      ? Math.min(activeEventOption + 1, last)
      : activeEventOption <= 0 ? last : activeEventOption - 1;
    highlightEventOption(index);
    eventSuggestions.children[index].scrollIntoView({ block: 'nearest' });
  }
});
eventSuggestions.addEventListener('mousedown', event => {
  if (event.target.closest('.event-suggestion')) event.preventDefault();
});
eventSuggestions.addEventListener('click', event => {
  const option = event.target.closest('.event-suggestion');
  if (option) selectEventSuggestion(option.textContent);
});
clearBtn.addEventListener('click', () => {
  exactEventName = '';
  filterInput.value = '';
  dismissEventSuggestions();
  applyFilter();
  filterInput.focus();
});

function updatePropertySuggestions() {
  const items = currentTabId ? getTabCache(currentTabId).items : null;
  if (items !== suggestionSource) {
    suggestionSource = items;
    suggestedNames = propertyFilters.collectNames(items?.values() ?? []);
  }
  const suggestions = searchSuggestions.suggestNames(suggestedNames, propertyKey.value);
  if (suggestions.length === propertyNames.options.length
      && suggestions.every((name, index) => name === propertyNames.options[index].value)) return;

  propertyNames.replaceChildren(...suggestions.map(name => {
    const option = document.createElement('option');
    option.value = name;
    return option;
  }));
}

function updatePropertyValueField() {
  const condition = propertyCondition.value;
  propertyValueField.hidden = condition === 'exists';
  propertyValue.disabled = condition === 'exists';
  propertyValue.required = condition === 'contains';
  propertyValue.placeholder = condition === 'equals' ? 'Blank matches empty text' : 'Find text in value';
}

function setPropertyFormOpen(open) {
  propertyForm.hidden = !open;
  propertyToggle.setAttribute('aria-expanded', String(open));
  if (open) updatePropertySuggestions();
  (open ? propertyKey : propertyToggle).focus();
}

propertyToggle.addEventListener('click', () => setPropertyFormOpen(propertyForm.hidden));
propertyKey.addEventListener('input', () => {
  propertyKey.setCustomValidity('');
  updatePropertySuggestions();
});
propertyCondition.addEventListener('change', updatePropertyValueField);
propertyForm.addEventListener('submit', event => {
  event.preventDefault();
  const key = propertyKey.value.trim();
  if (!key) {
    propertyKey.setCustomValidity('Enter a property name.');
    propertyKey.reportValidity();
    return;
  }

  propertyFilter = { key, condition: propertyCondition.value, value: propertyValue.value };
  propertyStatus.hidden = false;
  propertyToggle.classList.add('active');
  setPropertyFormOpen(false);
  applyFilter();
});
propertyClear.addEventListener('click', () => {
  propertyFilter = null;
  propertyForm.reset();
  propertyKey.setCustomValidity('');
  updatePropertyValueField();
  propertyStatus.hidden = true;
  propertyToggle.classList.remove('active');
  (propertyForm.hidden ? propertyToggle : propertyKey).focus();
  applyFilter();
});

// ── Facet chips (event type + failed-only) ────────────────────────────────────
function renderChips() {
  if (!chipBar) return;

  const counts = { all: 0 };
  let failedCount = 0;

  if (currentTabId) {
    getTabCache(currentTabId).items.forEach((data) => {
      const t = data.eventType || 'unknown';
      counts[t] = (counts[t] || 0) + 1;
      counts.all++;
      if (data.httpOk === false) failedCount++;
    });
  }

  // Reset a facet that no longer has any matching events
  if (activeType !== 'all' && !counts[activeType]) activeType = 'all';
  if (failedOnly && failedCount === 0) failedOnly = false;

  const frag = document.createDocumentFragment();

  const mkChip = (label, count, isActive, onClick, extraClass) => {
    const chip = document.createElement('button');
    chip.className = 'facet-chip' + (isActive ? ' active' : '') + (extraClass ? ' ' + extraClass : '');
    chip.type = 'button';
    const name = document.createElement('span');
    name.className = 'facet-chip-label';
    name.textContent = label;
    chip.appendChild(name);
    const badge = document.createElement('span');
    badge.className = 'facet-chip-count';
    badge.textContent = count;
    chip.appendChild(badge);
    chip.addEventListener('click', onClick);
    return chip;
  };

  frag.appendChild(mkChip('All', counts.all, activeType === 'all', () => {
    activeType = 'all';
    renderChips();
    applyFilter();
  }));

  // Only surface types that actually occurred, so the bar stays short
  TRACKED_EVENT_TYPES.forEach(t => {
    if (!counts[t]) return;
    frag.appendChild(mkChip(t, counts[t], activeType === t, () => {
      activeType = (activeType === t) ? 'all' : t;
      renderChips();
      applyFilter();
    }));
  });

  if (failedCount > 0) {
    frag.appendChild(mkChip('failed', failedCount, failedOnly, () => {
      failedOnly = !failedOnly;
      renderChips();
      applyFilter();
    }, 'facet-chip-failed'));
  }

  chipBar.replaceChildren(frag);
  chipBar.classList.toggle('hidden', counts.all === 0);
}

// ── Tab helper ────────────────────────────────────────────────────────────────
// Resolves this panel's own window and its active tab in one call — the tab's
// windowId is the source of truth for every later isolation check.
function getCurrentTabId(callback) {
  try {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tab = tabs && tabs[0];
      if (!tab || !tab.id) { callback(null); return; }
      myWindowId = tab.windowId;
      tabWindowMap.set(tab.id, tab.windowId);
      callback(tab.id);
    });
  } catch(e) { callback(null); }
}

let renderFrame;
function scheduleRender() {
  if (renderFrame === undefined) {
    renderFrame = requestAnimationFrame(() => {
      renderFrame = undefined;
      renderAll();
    });
  }
}

// ── Render — reads exclusively from the active tab's cache ────────────────────
// `force` rebuilds the whole list; used when the sort order changes (pinning).
function renderAll() {
  if (!currentTabId) {
    hidePropertyTooltip?.();
    itemList.innerHTML = '';
    document.body.classList.add('clear-list');
    renderChips();
    applyFilter();
    return;
  }

  const { items, sentIds, pinnedIds } = getTabCache(currentTabId);

  // Pinned events float to the top; the rest stay newest-first.
  const sorted = [...items.entries()].sort((a, b) => {
    const pa = pinnedIds.has(a[1].msgId || a[0]) ? 1 : 0;
    const pb = pinnedIds.has(b[1].msgId || b[0]) ? 1 : 0;
    if (pa !== pb) return pb - pa;
    return (b[1].timestamp || 0) - (a[1].timestamp || 0);
  });

  // Build a map of currently rendered DOM items
  const domMap = new Map();
  itemList.querySelectorAll('.item[data-key]').forEach(el => {
    domMap.set(el.getAttribute('data-key'), el);
  });

  if (domMap.size) {
    for (const [index, [key, data]] of sorted.entries()) {
      let row = domMap.get(key);
      if (row) {
        domMap.delete(key);
        refreshRow(row, data, sentIds, pinnedIds);
      } else {
        row = buildRow(key, data, sentIds, pinnedIds);
        animateRow(row);
      }
      const atIndex = itemList.children[index] || null;
      if (atIndex !== row) {
        hidePropertyTooltip?.(row);
        itemList.insertBefore(row, atIndex);
      }
    }
    domMap.forEach(row => {
      hidePropertyTooltip?.(row);
      row.remove();
    });
  } else if (domMap.size === 0) {
    // Fresh render — already in display order
    const frag = document.createDocumentFragment();
    sorted.forEach(([key, data]) => {
      frag.appendChild(buildRow(key, data, sentIds, pinnedIds));
    });
    itemList.appendChild(frag);
  }

  if (itemList.children.length > 0) {
    document.body.classList.remove('clear-list');
  } else {
    document.body.classList.add('clear-list');
  }
  renderChips();
  applyFilter();
}

function animateRow(row) {
  row.classList.add('new-item');
  setTimeout(() => {
    row.classList.add('transition-complete');
    setTimeout(() => row.classList.remove('new-item', 'transition-complete'), 300);
  }, 3000);
}

// Creates a row and stamps the attributes the filter reads.
function buildRow(key, data, sentIds, pinnedIds) {
  const isSent   = sentIds.has(data.msgId || key);
  const isPinned = pinnedIds.has(data.msgId || key);
  const el = createItemElement(key, data, isSent, isPinned);
  el.setAttribute('data-key', key);
  stampFilterAttrs(el, data);
  return el;
}

// Flattens an object into "key value key value …" for substring search.
// Depth- and size-capped so a pathological payload can't stall rendering.
function flattenForSearch(value, out, depth) {
  if (depth > 4 || out.length > 120) return;
  if (value === null || value === undefined) return;

  if (Array.isArray(value)) {
    for (const entry of value) {
      if (out.length > 120) break;
      flattenForSearch(entry, out, depth + 1);
    }
    return;
  }
  if (typeof value === 'object') {
    for (const [key, entry] of Object.entries(value)) {
      if (out.length > 120) break;
      out.push(key);
      flattenForSearch(entry, out, depth + 1);
    }
    return;
  }
  out.push(String(value));
}

// Search index — deliberately NOT the whole payload.
//
// Indexing the full serialized event made the filter useless: every event
// carries the same envelope keys (type, event, channel, context, library,
// name, version, integrations, the page URL …), so common words matched
// every row and searching by event name stopped narrowing anything down.
//
// Scope is therefore the event name, its type, the identity fields, and the
// properties/traits subtree — the parts that actually differ between events.
function buildSearchIndex(data) {
  const parts = [data.originalKey || '', data.eventType || ''];

  const ev = data.parsedValue || {};
  ['messageId', 'userId', 'anonymousId'].forEach(f => {
    if (ev[f]) parts.push(String(ev[f]));
  });

  const props = data.propertiesKey || ev.properties || ev.traits;
  if (props && typeof props === 'object') {
    const flat = [];
    try { flattenForSearch(props, flat, 0); } catch (e) { /* keep the name index */ }
    parts.push(flat.join(' '));
  }

  return parts.join(' ').toLowerCase();
}

function stampFilterAttrs(el, data) {
  let index = '';
  try { index = buildSearchIndex(data); }
  catch (e) { index = String(data.originalKey || '').toLowerCase(); }

  el.setAttribute('data-search', index);
  el.setAttribute('data-event-name', searchSuggestions.eventName(data));
  el.setAttribute('data-type', data.eventType || 'unknown');
  el.setAttribute('data-failed', data.httpOk === false ? '1' : '0');
  el.rsSearchKey = [data.originalKey, data.eventType, data.ownership, data.source, data.timestamp];
}

// Updates an already-rendered row without rebuilding it.
function refreshRow(el, data, sentIds, pinnedIds) {
  const key      = el.getAttribute('data-key');
  const isSent   = sentIds.has(data.msgId || key);
  const isPinned = pinnedIds.has(data.msgId || key);
  const bc = el.querySelector('.badges-container');

  if (isSent && !el.classList.contains('sent-item')) {
    el.classList.add('sent-item');
    if (bc && !bc.querySelector('.sent-badge')) bc.appendChild(createSentBadge());
  }
  // Upgrade localStorage item to batch when source changed in cache
  if (data.source === 'batch' && !el.classList.contains('batch-item')) {
    el.classList.add('batch-item');
    if (bc && !bc.querySelector('.batch-badge')) bc.appendChild(createBatchBadge());
  } else if (data.source !== 'batch' && el.classList.contains('batch-item')) {
    el.classList.remove('batch-item');
    bc?.querySelector('.batch-badge')?.remove();
  }

  el.classList.toggle('pinned-item', isPinned);
  const pinBtn = el.querySelector('.pin-btn');
  if (pinBtn) {
    pinBtn.classList.toggle('active', isPinned);
    pinBtn.title = isPinned ? 'Unpin event' : 'Pin event';
  }

  const badge = bc?.querySelector('.http-badge');
  const outcome = JSON.stringify([data.httpStatus, data.httpOk, data.httpError]);
  if (data.httpStatus === undefined) {
    badge?.remove();
  } else if (bc && (!badge || badge.dataset.outcome !== outcome)) {
    const fresh = createHttpBadge(data);
    if (badge) badge.replaceWith(fresh);
    else bc.appendChild(fresh);
  }
  el.classList.toggle('failed-item', data.httpOk === false);

  const searchKey = [data.originalKey, data.eventType, data.ownership, data.source, data.timestamp];
  const contentChanged = searchKey.some((part, i) => part !== el.rsSearchKey?.[i]);
  if (contentChanged) {
    stampFilterAttrs(el, data);
    el.rsUpdateDetails(data);
    el.querySelector('.subtitle').textContent = data.originalKey || key;
    if (data.ownership === 'unknown') el.title = 'Queue entry from shared storage. Originating tab is unknown.';
    else el.removeAttribute('title');
  } else {
    el.setAttribute('data-failed', data.httpOk === false ? '1' : '0');
  }
}

// ── Switch tab ────────────────────────────────────────────────────────────────
function switchToTab(newTabId) {
  if (!newTabId || newTabId === currentTabId) return;

  const prevTabId = currentTabId;
  //console.log(`[RS DEBUG] switchToTab: BEFORE switch | from=${prevTabId} to=${newTabId}`);


  currentTabId = newTabId;

  // Wipe DOM — no items from the previous tab should remain visible
  hidePropertyTooltip?.();
  itemList.innerHTML = '';
  document.body.classList.add('clear-list');
  applyFilter();
  //console.log(`[RS DEBUG] switchToTab: DOM cleared, loading tab ${newTabId}`);

  const cache = getTabCache(newTabId);

  const showCached = () => {
    // Abort if the user switched again before this callback ran
    if (currentTabId !== newTabId) {
      //console.log(`[RS DEBUG] switchToTab: abort showCached, currentTab changed to ${currentTabId}`);
      return;
    }

    //console.log(`[RS DEBUG] switchToTab: showCached | tabId=${newTabId} | items=${cache.items.size}`);

    if (cache.items.size > 0) document.body.classList.remove('clear-list');
    renderAll(); // always run so the facet chips reflect the new tab
    // Fetch localStorage only for the newly active tab
    fetchAndIngestLocalStorage(newTabId);
  };

  loadState(newTabId, showCached);
}

// ── Fetch localStorage from a live tab ───────────────────────────────────────
// IMPORTANT: must only be called for the currently active tab (currentTabId).
// Calling it for a background tab that shares the same origin would silently
// copy the shared localStorage into that tab's cache.
function fetchAndIngestLocalStorage(tabId) {
  if (!tabId) return;

  // Do not read localStorage for background tabs
  if (tabId !== currentTabId) {
    rsLog(`[RS Panel] fetchAndIngestLocalStorage: skip background tab ${tabId}`);
    return;
  }

  chrome.tabs.get(tabId, (tab) => {
    if (chrome.runtime.lastError) return;
    if (!tab?.url) return;
    if (['chrome://', 'chrome-extension://', 'about:'].some(p => tab.url.startsWith(p))) return;

    const requestedAt = Date.now();
    // Ask the content script first. It tracks which events THIS document wrote,
    // so events queued by another window on the same origin are excluded.
    // A raw scan of localStorage cannot make that distinction.
    chrome.tabs.sendMessage(tabId, { type: 'getItems' }, { frameId: 0 }, (resp) => {
      if (chrome.runtime.lastError || !resp || !resp.items) {
        // No content script in this tab (injected before install, restricted
        // page, …) — fall back to scanning, accepting that a shared-origin
        // queue may bleed in.
        rsLog('[RS Panel] getItems unavailable, falling back to direct scan');
        scanLocalStorageDirect(tabId);
        return;
      }
      if (Object.keys(resp.items).length > 0) {
        ingestLocalStorageItems(resp.items, tabId, requestedAt);
      }
    });
  });
}

// Fallback path: read the tab's localStorage directly via scripting injection.
// Used only when the content script is not answering.
async function scanLocalStorageDirect(tabId) {
  const timestamp = Date.now();
  try {
    const settings = await chrome.storage.local.get(['patternRudder', 'patternQueue', 'customLsPatterns']);
    const patterns = {
      patternRudder: settings.patternRudder !== false,
      patternQueue: settings.patternQueue !== false,
      customRules: Array.isArray(settings.customLsPatterns) ? settings.customLsPatterns : [],
    };
    const target = { tabId };
    const [injected] = await chrome.scripting.executeScript({ target, files: ['queue-parser.js'] });
    if (tabId !== currentTabId) return;
    const [frame] = await chrome.scripting.executeScript({
      target: injected?.documentId ? { tabId, documentIds: [injected.documentId] } : target,
      args: [patterns],
      func: rules => globalThis.RS_QUEUE.scanUnattributed(localStorage, rules),
    });
    ingestLocalStorageItems(frame?.result, tabId, timestamp);
  } catch (error) {
    rsWarn('[RS Panel] Direct queue scan unavailable:', error);
  }
}

// ── DOM helpers ───────────────────────────────────────────────────────────────
function detectType(value) {
  if (value === null) return 'null';
  if (typeof value === 'boolean') return 'boolean';
  if (typeof value === 'number') return Number.isInteger(value) ? 'int' : 'float';
  if (typeof value === 'string') return 'string';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'object') return 'object';
  return 'unknown';
}

function renderValueSpan(value, quotes = true) {
  const original = value;
  const type = detectType(original);
  const span = document.createElement('span');
  span.className = type === 'boolean' ? 'json-boolean-' + original : JSON_CLASSES[type] || '';
  span.textContent = type === 'string' && !quotes ? original : JSON.stringify(original);
  return span;
}

function prettyPrintJson(value, indent = 0) {
  const type = detectType(value);
  if (type !== 'array' && type !== 'object') return renderValueSpan(value);
  const fragment = document.createDocumentFragment();
  const isArray = type === 'array';
  const entries = Object.entries(value);
  if (!entries.length) {
    fragment.append(isArray ? '[]' : '{}');
    return fragment;
  }
  fragment.append(isArray ? '[\n' : '{\n');
  entries.forEach(([key, entry], index) => {
    fragment.append(' '.repeat((indent + 1) * 3));
    if (!isArray) {
      const name = document.createElement('span');
      name.className = 'json-key';
      name.textContent = JSON.stringify(key);
      fragment.append(name, ': ');
    }
    fragment.append(prettyPrintJson(entry, indent + 1), index === entries.length - 1 ? '\n' : ',\n');
  });
  fragment.append(' '.repeat(indent * 3), isArray ? ']' : '}');
  return fragment;
}

function createSentBadge() {
  const b = document.createElement('span');
  b.className = 'sent-badge';
  b.textContent = 'SENT';
  return b;
}

function createBatchBadge() {
  const b = document.createElement('span');
  b.className = 'badge batch-badge';
  b.textContent = 'BATCH';
  return b;
}

function createTypeBadge(type) {
  const b = document.createElement('span');
  b.className = 'type-badge type-' + (type || 'unknown');
  b.textContent = type || 'unknown';
  return b;
}

// Shows the HTTP outcome of the batch this event was delivered in.
// status 0 means the request never got a response (network error / blocked).
function createHttpBadge(data) {
  const b = document.createElement('span');
  const ok = data.httpOk === true;
  b.className = 'http-badge ' + (ok ? 'http-ok' : 'http-fail');
  b.textContent = data.httpStatus ? String(data.httpStatus) : 'ERR';
  b.dataset.outcome = JSON.stringify([data.httpStatus, data.httpOk, data.httpError]);
  b.title = ok
    ? `Delivered — HTTP ${data.httpStatus}`
    : `Failed — ${data.httpError || 'HTTP ' + data.httpStatus}`;
  return b;
}

function createPinButton(msgId, isPinned) {
  const btn = document.createElement('button');
  btn.className = 'pin-btn' + (isPinned ? ' active' : '');
  btn.type = 'button';
  btn.title = isPinned ? 'Unpin event' : 'Pin event';
  btn.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14"><path d="M16 9V4h1a1 1 0 0 0 0-2H7a1 1 0 0 0 0 2h1v5c0 1.66-1.34 3-3 3v2h5.97v7l1 1 1-1v-7H19v-2c-1.66 0-3-1.34-3-3z"/></svg>';
  btn.addEventListener('click', (e) => {
    e.stopPropagation(); // don't toggle the row open
    togglePin(msgId);
  });
  return btn;
}

function createPropertiesTable(entries) {
  const table = document.createElement('table');
  table.className = 'json-table';
  const thead = document.createElement('thead');
  const hr = document.createElement('tr');
  ['Key', 'Value'].forEach(t => {
    const th = document.createElement('th');
    th.textContent = t;
    hr.appendChild(th);
  });
  thead.appendChild(hr);
  table.appendChild(thead);
  const tbody = document.createElement('tbody');
  for (const [k, v] of [...entries].sort((a, b) => a[0].localeCompare(b[0]))) {
    const row = document.createElement('tr');
    row.rsPropertyValue = v;
    const kc = document.createElement('td');
    const keyText = document.createElement('span');
    keyText.className = 'property-key-text';
    keyText.textContent = k;
    kc.appendChild(keyText);
    const vc = document.createElement('td');
    vc.className = 'property-value-cell';
    vc.tabIndex = 0;
    vc.appendChild(renderValueSpan(v, false));
    addPropertyCopy(kc, k, v);
    row.append(kc, vc);
    tbody.appendChild(row);
  }
  table.appendChild(tbody);
  return table;
}

function createCopyButton(value) {
  const btn = document.createElement('button');
  btn.className = 'copy-button';
  btn.textContent = 'Copy';
  btn.addEventListener('click', () => {
    const text = (typeof value === 'object' && value !== null)
      ? JSON.stringify(value, null, 2)
      : String(value);
    navigator.clipboard.writeText(text).then(() => {
      btn.textContent = 'Copied!'; btn.disabled = true;
      showToast('Text copied to clipboard!', 'success');
      setTimeout(() => { btn.textContent = 'Copy'; btn.disabled = false; }, 1000);
    }).catch(() => showToast('Failed to copy', 'error'));
  });
  return btn;
}

function showToast(message, type = 'info') {
  const toast = document.createElement('div');
  toast.classList.add('toast', type);
  toast.textContent = message;
  document.body.appendChild(toast);
  setTimeout(() => toast.classList.add('show'), 100);
  setTimeout(() => { toast.classList.remove('show'); setTimeout(() => toast.remove(), 500); }, 1000);
}

function createItemElement(key, data, isSent, isPinned) {
  data = data || {};
  const itemDiv = document.createElement('div');
  itemDiv.className = 'item';
  itemDiv.setAttribute('data-key', key);
  if (data.ownership === 'unknown') itemDiv.title = 'Queue entry from shared storage. Originating tab is unknown.';
  if (isSent) itemDiv.classList.add('sent-item');
  if (data.source === 'batch') itemDiv.classList.add('batch-item');
  if (isPinned) itemDiv.classList.add('pinned-item');
  if (data.httpOk === false) itemDiv.classList.add('failed-item');

  const headerDiv = document.createElement('div');
  headerDiv.className = 'item-header';

  const keyContainer = document.createElement('div');
  keyContainer.className = 'key-container';

  const keyDiv = document.createElement('div');
  keyDiv.className = 'key';
  keyDiv.textContent = key || 'Unknown Key';

  const subtitleDiv = document.createElement('span');
  subtitleDiv.className = 'subtitle';
  subtitleDiv.textContent = data.originalKey || key || 'Unknown';

  const badgesContainer = document.createElement('div');
  badgesContainer.className = 'badges-container';

  if (data.timestamp) {
    const timeDiv = document.createElement('span');
    timeDiv.className = 'timestamp';
    timeDiv.textContent = new Date(data.timestamp).toLocaleTimeString('en-GB', { hour12: false });
    badgesContainer.appendChild(timeDiv);
  }
  badgesContainer.appendChild(createTypeBadge(data.eventType));
  if (isSent) badgesContainer.appendChild(createSentBadge());
  if (data.source === 'batch') badgesContainer.appendChild(createBatchBadge());
  if (data.httpStatus !== undefined) badgesContainer.appendChild(createHttpBadge(data));

  keyContainer.appendChild(subtitleDiv);
  keyContainer.appendChild(keyDiv);
  keyContainer.appendChild(badgesContainer);

  const pinBtn = createPinButton(data.msgId || key, isPinned);

  const toggleIcon = document.createElement('button');
  toggleIcon.type = 'button';
  toggleIcon.className = 'toggle-icon collapsed';
  toggleIcon.setAttribute('aria-label', 'Event details');
  toggleIcon.setAttribute('aria-expanded', 'false');
  toggleIcon.innerHTML = '<img src="images/expand_more-128.png" class="view-more" alt="">';

  const valueContainer = document.createElement('div');
  valueContainer.className = 'value-container';
  valueContainer.tabIndex = 0;
  valueContainer.setAttribute('role', 'region');
  valueContainer.setAttribute('aria-label', 'Event details');
  valueContainer.inert = true;

  const detailsToggle = document.createElement('button');
  detailsToggle.type = 'button';
  detailsToggle.className = 'property-filter-text-button event-details-toggle';
  detailsToggle.hidden = true;
  const propertiesDiv = document.createElement('div');
  propertiesDiv.className = 'properties-value';
  const insideValueContainer = document.createElement('div');
  insideValueContainer.className = 'inside-value-container';
  valueContainer.append(detailsToggle, propertiesDiv, insideValueContainer);

  let appliedFilter = null;
  let matchedRows = null;
  let showFullEvent = false;
  let renderedRows;
  let jsonReady = false;

  function renderDetails() {
    const projection = showFullEvent ? null : matchedRows;
    const fullEventLabel = _showJsonViewer ? 'Show full event' : 'Show all properties';
    detailsToggle.hidden = !matchedRows?.length;
    detailsToggle.textContent = showFullEvent ? 'Show matching properties' : fullEventLabel;
    insideValueContainer.hidden = !_showJsonViewer || projection !== null;
    if (valueContainer.inert) return;

    if (renderedRows !== projection) {
      const properties = data.propertiesKey || data.parsedValue?.properties || data.parsedValue?.traits;
      const rows = projection ?? (properties && typeof properties === 'object' ? Object.entries(properties) : null);
      if (propertiesDiv.childElementCount) hidePropertyTooltip?.(propertiesDiv);
      propertiesDiv.replaceChildren();
      if (rows?.length) propertiesDiv.appendChild(createPropertiesTable(rows));
      renderedRows = projection;
    }

    if (!insideValueContainer.hidden && !jsonReady) {
      const viewport = document.createElement('div');
      viewport.className = 'json-viewport';
      const valueDiv = document.createElement('pre');
      valueDiv.className = 'value';
      try {
        if (data.parsedValue) valueDiv.appendChild(prettyPrintJson(data.parsedValue));
        else valueDiv.textContent = data.value || 'No value available';
      } catch { valueDiv.textContent = data.value || 'Error displaying value'; }
      viewport.append(valueDiv);
      insideValueContainer.append(createCopyButton(data.parsedValue ?? data.value ?? {}), viewport);
      attachJsonScrollbar(insideValueContainer, viewport);
      jsonReady = true;
    }
    refreshJsonScrollbars?.();
  }

  detailsToggle.addEventListener('click', () => {
    showFullEvent = !showFullEvent;
    renderDetails();
  });
  itemDiv.rsRenderDetails = renderDetails;
  itemDiv.rsFilterProperties = filter => {
    if (filter !== appliedFilter) {
      appliedFilter = filter;
      matchedRows = filter ? propertyFilters.matchingRows(data.parsedValue?.properties, filter) : null;
      showFullEvent = false;
      renderDetails();
    }
    return matchedRows === null || matchedRows.length > 0;
  };
  itemDiv.rsUpdateDetails = replacement => {
    data = replacement;
    matchedRows = appliedFilter ? propertyFilters.matchingRows(data.parsedValue?.properties, appliedFilter) : null;
    renderedRows = undefined;
    jsonReady = false;
    hidePropertyTooltip?.(propertiesDiv);
    propertiesDiv.replaceChildren();
    insideValueContainer.replaceChildren();
    renderDetails();
  };
  headerDiv.appendChild(keyContainer);
  headerDiv.appendChild(pinBtn);
  headerDiv.appendChild(toggleIcon);
  itemDiv.appendChild(headerDiv);
  itemDiv.appendChild(valueContainer);

  headerDiv.addEventListener('click', () => {
    const expanded = valueContainer.classList.toggle('expanded');
    toggleIcon.classList.toggle('collapsed', !expanded);
    toggleIcon.setAttribute('aria-expanded', String(expanded));
    valueContainer.inert = !expanded;
    if (expanded) renderDetails();
    else hidePropertyTooltip?.(propertiesDiv);
  });
  return itemDiv;
}

// ── Settings change listener ──────────────────────────────────────────────────
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  onPanelHistoryChanged(changes);
  if (changes.showJsonViewer) {
    _showJsonViewer = changes.showJsonViewer.newValue !== false;
    for (const item of itemList.children) item.rsRenderDetails();
  }
  if (changes.enableDebug) _debugEnabled = changes.enableDebug.newValue === true;
});

function addPropertyCopy(cell, key, value) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'copy-icon';
  button.title = 'Copy row';
  button.setAttribute('aria-label', 'Copy ' + key);
  button.addEventListener('click', event => {
    event.stopPropagation();
    navigator.clipboard.writeText(key + ': ' + JSON.stringify(value)).then(() => {
      button.classList.add('copied');
      showToast('Key-Value copied!', 'success');
      setTimeout(() => button.classList.remove('copied'), 1000);
    }).catch(() => showToast('Failed to copy', 'error'));
  });
  cell.prepend(button);
}

// ── Initialization ────────────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', function() {
  hidePropertyTooltip = bindPropertyTooltip(itemList, document.getElementById('property-tooltip'));
  refreshJsonScrollbars = watchJsonScrollbars(itemList);
  getCurrentTabId((tabId) => {
    if (!tabId) { rsWarn('[RS Panel] No valid tab ID'); return; }

    currentTabId = tabId;
    //console.log(`[RS DEBUG] Init | currentTabId=${tabId} | windowId=${myWindowId}`);
    document.getElementById('clearButton').addEventListener('click', () => clearAllItems(currentTabId));

    // Cache this window's tabs up front so early events skip the async lookup
    primeWindowTabs();

    // Initial load from persisted storage
    loadState(tabId, () => {
      if (currentTabId === tabId) {
        //console.log(`[RS DEBUG] Initial loadState done | tabId=${tabId} | items=${getTabCache(tabId).items.size}`);
        if (getTabCache(tabId).items.size > 0) document.body.classList.remove('clear-list');
        renderAll();
        fetchAndIngestLocalStorage(tabId);
      }
    });

    installPanelHistory();

    // ── Tab switch ────────────────────────────────────────────────────────
    // onActivated fires for EVERY window. The event carries its own windowId,
    // so this check needs no lookup — without it, switching tabs in another
    // browser window would drag this panel onto that window's tab.
    chrome.tabs.onActivated.addListener(({ tabId: newTabId, windowId }) => {
      if (windowId !== myWindowId) return;
      tabWindowMap.set(newTabId, windowId);
      if (!newTabId || newTabId === currentTabId) return;
      //console.log(`[RS DEBUG] onActivated | newTabId=${newTabId} | prevTabId=${currentTabId}`);
      switchToTab(newTabId);
    });

    // ── Tab dragged between windows ───────────────────────────────────────
    chrome.tabs.onAttached.addListener((tabId, { newWindowId }) => {
      tabWindowMap.set(tabId, newWindowId);
      // A tab that just left this window must not stay on screen here
      if (newWindowId !== myWindowId && tabId === currentTabId) resyncActiveTab();
    });

    chrome.tabs.onDetached.addListener((tabId, { oldWindowId }) => {
      tabWindowMap.delete(tabId);
      if (oldWindowId === myWindowId && tabId === currentTabId) resyncActiveTab();
    });

    // ── Tab reload / navigate ─────────────────────────────────────────────
    chrome.tabs.onUpdated.addListener((updatedTabId, changeInfo) => {
      if (changeInfo.status !== 'complete') return;
      //console.log(`[RS DEBUG] onUpdated (complete) | tabId=${updatedTabId} | currentTabId=${currentTabId}`);
      // Only re-read localStorage for the currently active tab
      if (updatedTabId === currentTabId) {
        fetchAndIngestLocalStorage(updatedTabId);
      }
    });

    // ── Tab closed — drop this panel's in-memory copy ─────────────────────
    // Persisted storage is cleaned by background.js, which is a single instance
    // and sees every window. Doing it here would mean N panels racing to delete
    // the same keys, and tabs in window-less-panel windows never being cleaned.
    chrome.tabs.onRemoved.addListener((removedTabId) => {
      //.log(`[RS DEBUG] onRemoved | tabId=${removedTabId}`);
      tabWindowMap.delete(removedTabId);
      tabCache.delete(removedTabId);
      if (removedTabId === currentTabId) resyncActiveTab();
    });
  });
});
