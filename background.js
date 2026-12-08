import './delivery-state.js';
import './event-state.js';
import './queue-parser.js';
import { createHistory } from './history-worker.js';
import { monitorNetwork } from './network-worker.js';

const DEFAULT_BATCH_PATTERN = '/beacon/v1/batch';
const history = createHistory();
const ports = new Map();
let pattern = DEFAULT_BATCH_PATTERN;
let debug = false;

function log(...args) {
  if (debug) console.log('[RS worker]', ...args);
}

const settingsReady = chrome.storage.local.get(['batchUrlPattern', 'enableDebug']).then(settings => {
  pattern = settings.batchUrlPattern || DEFAULT_BATCH_PATTERN;
  debug = settings.enableDebug === true;
}).catch(() => {});

function post(port, message) {
  try { port.postMessage(message); } catch { /* The document disconnected. */ }
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.batchUrlPattern) {
    pattern = changes.batchUrlPattern.newValue || DEFAULT_BATCH_PATTERN;
    for (const port of ports.values()) post(port, { type: 'patternUpdate', pattern });
  }
  if (changes.enableDebug) debug = changes.enableDebug.newValue === true;
});

function validTab(tabId) {
  return Number.isInteger(tabId) && tabId >= 0;
}

const network = monitorNetwork({
  settingsReady, match: url => typeof url === 'string' && url.includes(pattern), validTab, log,
  connected: tabId => ports.has(tabId), hasPorts: () => ports.size > 0, isClosed: tabId => history.isClosed(tabId),
  emitBatch(capture, requestId) {
    history.relay(capture.tabId, {
      type: 'updatePopup', source: 'network', data: capture.batch,
      timestamp: capture.timestamp, startedAt: capture.startedAt, requestId,
    });
  },
  emitResult(tabId, requestId, result) {
    history.relay(tabId, { ...result, type: 'batchResult', requestId });
  },
  rememberAlias(tabId, requestId, canonical) { history.rememberAlias(tabId, requestId, canonical); },
  recoverResult(tabId, result) { history.recoverResult(tabId, result); },
});

chrome.runtime.onConnect.addListener(port => {
  if (port.name !== 'rudderstack-monitor') return;
  const tabId = port.sender?.tab?.id;
  if (!validTab(tabId) || history.isClosed(tabId)) return;
  ports.set(tabId, port);
  network.connected();
  settingsReady.then(() => post(port, { type: 'captureConfig', pattern, tabId }));
  port.onMessage.addListener(message => {
    if (history.isClosed(tabId)) return;
    if (message.type === 'storageChanged') {
      RS_QUEUE.relay(tabId, () => history.relay(tabId, {
        type: 'updatePopup', source: 'localStorage', data: message.data, timestamp: message.timestamp,
      }));
    } else {
      network.observeHook(tabId, port.sender, message);
    }
  });
  port.onDisconnect.addListener(() => {
    if (ports.get(tabId) === port) ports.delete(tabId);
  });
});

chrome.tabs.onRemoved.addListener(tabId => {
  ports.delete(tabId);
  network.removeTab(tabId);
  history.removeTab(tabId);
});

async function cleanOrphanedStorage() {
  const tabs = await chrome.tabs.query({});
  const active = new Set(tabs.map(tab => String(tab.id)));
  const storage = await chrome.storage.local.get(null);
  const keys = Object.keys(storage).filter(key => {
    const match = /^(?:allItems|sentIds|pinned|eventMeta)_(\d+)$/.exec(key);
    return match && !active.has(match[1]);
  });
  if (keys.length) await chrome.storage.local.remove(keys);
}


chrome.runtime.onStartup.addListener(() => cleanOrphanedStorage().catch(error => log(error.message)));
chrome.runtime.onInstalled.addListener(() => cleanOrphanedStorage().catch(error => log(error.message)));
chrome.action.onClicked.addListener(tab => {
  chrome.sidePanel.open({ tabId: tab.id }).catch(error => console.error('[RS worker]', error));
});
