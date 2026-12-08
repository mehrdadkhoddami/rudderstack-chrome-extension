# RudderStack Tracker — Chrome Extension

A Chrome extension for inspecting **RudderStack analytics events** in real time. Use the Chrome side panel to see events as they enter the `localStorage` queue, inspect their payloads, and check the outcome of the requests that send them.

## What's new in 2.1.0

- **Find events faster.** Search suggests event names from the active tab. The advanced filter suggests property names, supports nested objects and arrays, and shows just the matching property rows when you expand an event.
- **Inspect wide payloads.** JSON wraps lines beyond 560 px. When the viewer is visible and needs horizontal scrolling, its scrollbar stays at the bottom of the visible JSON area in the card. The **Key** column sizes to its content up to 210 px, and overflowing keys and values show an ellipsis. The toolbar icon toggles the side panel, and the developer contact is available in Settings.
- **Capture more reliably.** Page hooks start at document load and work alongside Chrome's network observer. Duplicate observations are combined, and the delivery badge follows the latest captured request attempt when the SDK retries a batch.
- **Keep history while the panel is closed.** The background service worker stores events and pins per tab. Observed queue writes are attributed to the originating tab, even when other tabs share the same site's `localStorage`.
- **Reduce work during bursts.** The extension groups queue updates and builds the properties table and JSON view on demand when you expand a card.

## Features

### Search and filter

- Type in **Filter events…** to search event names, types, IDs (`messageId`, `userId`, `anonymousId`), and property or trait keys and values. Select an event-name suggestion for an exact match. Editing the search text returns to text matching.
- Open **Advanced filter** with the funnel icon. Choose a property name suggested from the active tab or enter one manually, then apply **Exists**, **Equals**, or **Contains**. The filter looks in `properties`, including objects nested inside arrays. **Equals** matches scalar values as case-sensitive text, and **Contains** ignores case.
- Expand a filtered event to see the matching rows and their paths, such as `items[0].sku`. Choose **Show full event** to see all properties and JSON. With the JSON viewer disabled, the button reads **Show all properties**.
- Use the event-type chips to narrow the list by type or **Failed** to see unsuccessful deliveries. The chips show live counts.

### Inspect events and delivery

- Expand a card to review the properties table and syntax-highlighted JSON. Hover briefly over a truncated **Key** to see it in full, or over a **Value** to see both the key and value. Copy an individual property row or the full JSON payload.
- Pin an event to keep it at the top of the tab's list. **Clear** resets the current tab's history.
- Each card shows its type and timestamp. **SENT** means the event was observed in a POST batch. **BATCH** identifies an event first captured through the network.
- The HTTP badge shows the result of the latest captured attempt when available. Failed attempts are highlighted with the HTTP status or **ERR** when no response was received. Hover over the badge for details.

### Capture and history

- Captures `track`, `page`, `screen`, `identify`, `group`, and `alias` events from matching `localStorage` keys and POST batches.
- Observes `fetch` (including `Request` objects), `XMLHttpRequest`, and `sendBeacon` at document start. Chrome's `webRequest` API also observes readable JSON batches and their outcomes, including requests missed by the page hook.
- For an observed `localStorage.setItem` write, the extension compares queue entries before and after the write to attribute newly added events to the tab that wrote them. Tab-specific ownership data in `sessionStorage` lets the same tab recover its queue entries after a reload.
- History follows each tab when switching tabs or moving it between windows. The service worker stores events, pins, and pending delivery associations in `chrome.storage.local` and removes the saved history when the tab closes. Each tab retains up to 200 events within a storage budget, with priority given to pinned events.

### Settings

Open Settings with the gear icon in the side panel or from `chrome://extensions`.

| Setting | Description |
|---|---|
| **Batch URL Pattern** | Match a substring of the POST URL. Use a path such as `/beacon/v1/batch`, a domain and path, or a built-in preset. |
| **localStorage — rudder_* … *.batchQueue** | Toggle the built-in rule for the default RudderStack SDK key format. |
| **localStorage — queue.*** | Toggle the built-in rule used by snappfood and similar setups. |
| **Custom localStorage rules** | Add any number of `startsWith` + optional `endsWith` rules. |
| **Show JSON Viewer** | Toggle the raw JSON section and Copy button below the properties table. |
| **Enable Debug Logging** | Enable diagnostic logging in the service worker, content script, and page interceptor. |

---

## Architecture

```
┌─────────────────────────────────────────────────────┐
│                    Web Page (tab)                    │
│                                                      │
│  interceptor.js ──── fetch / XHR / sendBeacon hook  │
│                 └─── response status → requestId    │
│  storage-monitor.js ─ localStorage.setItem patch    │
│       │                        │                     │
│       └──────────┬─────────────┘                     │
│            CustomEvent                               │
└─────────────────────────────────────────────────────┘
          │ CustomEvents
          ▼
    contentScript.js ── runtime port ───► background.js ◄── chrome.webRequest
    Queue ownership and batching         Deduplication and per-tab event state
                                                 │
                                                 ▼
                                          chrome.storage.local
                                                 │ read + change notifications
                                                 ▼
                                          side panel
```

### Key Files

| File | Role |
|---|---|
| `manifest.json` | MV3 manifest — permissions, content scripts, side panel config |
| `background.js` | Service worker entry point for capture and history |
| `network-worker.js` / `delivery-state.js` | Network capture, request deduplication, and delivery status by attempt |
| `history-worker.js` / `event-state.js` | Per-tab event history, persistence, pins, and retention |
| `contentScript.js` | Coordinates the page hooks and relays their events to the service worker |
| `interceptor.js` | Injected into page context — patches `fetch`, `XHR`, `sendBeacon` |
| `storage-monitor.js` | Injected into page context — patches `localStorage` write methods |
| `queue-parser.js` / `queue-ownership.js` / `queue-updates.js` | Queue decoding, write attribution, and batched updates |
| `sidepanel.html` / `sidepanel.js` | Side panel UI, event details, and tab switching |
| `property-filter.js` / `search-suggestions.js` | Nested property matching and suggestions for the active tab |
| `property-tooltip.js` | Shows full keys and values on hover |
| `json-scrollbar.js` | Keeps horizontal scrolling attached to the visible JSON viewer |
| `settings.html` / `settings.js` | Options page |
| `style.css` / `settings-style.css` | Design system — tokens, dark mode, component styles |

---

## Installation

Requires Chrome 116 or later.

1. Clone the repository.
   ```bash
   git clone https://github.com/mehrdadkhoddami/rudderstack-chrome-extension
   ```
2. Open Chrome and navigate to `chrome://extensions/`.
3. Enable **Developer mode** (toggle in the top-right corner).
4. Click **Load unpacked** and select the cloned folder.
5. Reload the page you want to monitor, then click the extension's toolbar icon to open the side panel.

To update an existing unpacked installation, pull the latest changes with `git pull --ff-only`, click **Reload** for the extension in `chrome://extensions`, and reload the pages you want to monitor.

---

## Usage

1. Open a page that uses the RudderStack SDK and open the tracker from the Chrome toolbar.
2. Trigger the action you want to verify. Find the event by name or search for a property value such as an order ID.
3. Expand the event to inspect and copy its data. To check a nested value, open **Advanced filter**, enter a property name such as `sku`, and apply **Equals** with the expected value.
4. Check the HTTP badge once the SDK sends the batch. Use **Failed** to find unsuccessful deliveries in the tab's history.

---

## Supported Payload Formats

| Format | Example source |
|---|---|
| `{ batch: [ ...events ] }` | Standard network batch |
| `[ ...events ]` (bare array, first event has `messageId`) | Custom network batch |
| `{ item: { event: {...} }, attemptNumber }` | SDK v3 queue entry |
| `{ event: {...} }` | Wrapped queue entry |
| Direct event object `{ messageId, type, ... }` | Queue entry, including under `queue.*` keys |

---

## Known Limitations

- **Events queued before capture started.** Queue ownership requires observing the write. If the content script is unavailable and the panel can scan `localStorage` directly, it marks the origin of those events as unknown.
- **`FormData` bodies.** `sendBeacon` and `fetch` calls that send `FormData` cannot be read by the interceptor.
- **Delivery status depends on visibility.** When only the page hook sees an accepted beacon, the HTTP status stays unknown. The displayed HTTP code describes the ingestion request.
- **localStorage-only events have no status** until the SDK actually flushes them in a batch.

---

## Revert an individual optimization

Use `git log --oneline` to find the corresponding commit. Run `git revert <commit>`, reload the unpacked extension, and reload the monitored pages. The shared wiring commit stays in place when reverting individual fixes.

- Make network observation early and loss-tolerant
- Attribute queued events to their originating tab
- Correlate delivery outcomes by request attempt
- Persist per-tab event history in the service worker
- Batch queue updates and render event details on demand

Run the regression checks with `node --test tests/*.test.cjs` on Node.js 24.

## Contributing

Pull requests are welcome. If you find a bug or have a feature suggestion, please open an issue.

## License

This project is licensed under the [MIT License](LICENSE).
