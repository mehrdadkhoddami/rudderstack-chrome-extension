# RudderStack Tracker — Chrome Extension

A Chrome extension for monitoring, capturing, and displaying **RudderStack analytics events** in real time. It intercepts network requests, reads queued events from **localStorage**, and presents them in the **side panel** with syntax-highlighted JSON, a properties table, and per-event copy controls.

---

## Features

### Event Capture
- Intercepts **fetch**, **XMLHttpRequest**, and **sendBeacon** calls whose URL matches a configurable pattern (default: `/beacon/v1/batch`)
- Handles both `fetch(url, { method, body })` and `fetch(new Request(...))` call styles
- Uses **Chrome webRequest API** as a second capture path for readable JSON request bodies, including when a connected tab's page hook misses the request
- Reads queued events directly from **localStorage** using configurable key patterns
- Monitors localStorage in real time by patching `setItem` / `removeItem` / `clear` in page context
- Captures all RudderStack spec types: `track`, `page`, `screen`, `identify`, `group`, `alias`
- Supports multiple payload shapes: standard `{ batch: [...] }`, direct event arrays, SDK v3 `item.event` wrappers, and thin `{ event: {...} }` wrappers

### Delivery Status
- Each intercepted POST is tagged with an internal request id, and its HTTP response is matched back to the events it carried
- **HTTP badge** on each event showing the response code (`200`, `400`, `500`, …)
- Failed events get a red accent bar and a `ERR`/status badge; hover for the error detail
- Network errors and aborted requests are reported as status `0`
- The page's `sendBeacon` API reports whether Chrome accepted the payload for sending. The extension also shows the HTTP response when `webRequest` can observe it

### Display
- **Side panel** — click the toolbar icon to open or close it. The panel stays open across page navigations
- Syntax-highlighted, collapsible JSON viewer per event
- Flat **properties table** with key/value rows and per-row copy icons
- A scrollbar at the bottom of the panel scrolls wide content in the expanded event card in view
- **Type badge** (`track` / `identify` / …) colour-coded per event type
- **SENT** badge on events confirmed to have been dispatched in a network batch
- **BATCH** badge on events captured via network interception
- Event timestamp shown in `HH:MM:SS` format
- Slide-in animation with glow pulse for newly arrived events
- Empty-state illustration when the list is clear

### Filtering & Search
- **Event name suggestions** — type in the search bar to see names from the current tab's captured events. Select a suggestion to filter by that exact name. Editing the search returns to text matching
- **Advanced filter** — open the funnel button next to the search field and type a property name. Pick a suggestion from the current tab's captured events, including keys nested in objects and arrays, or enter the name manually. Use **Exists**, **Equals**, or **Contains** to match properties. Expanded cards show the matching rows, with **Show full event** available for the full details
- **Scoped search** — the filter bar matches the event name, its type, the identity fields (`messageId`, `userId`, `anonymousId`) and the `properties` / `traits` subtree, so searching a property value (an order id, a SKU) finds the event. Envelope metadata is deliberately excluded — indexing `context`, `library`, `channel`, `integrations` and the page URL made common words match every row and stopped the name filter from narrowing anything
- **Facet chips** below the toolbar filter by event type, with live counts; only types actually present are shown
- **Failed** chip isolates events whose batch did not deliver successfully
- **Pin** any event to keep it at the top of the list; pins persist per tab across panel reopens

### Tab & Window Isolation
- Each browser tab maintains its own independent event cache
- **Event ownership.** localStorage is shared by every tab and window on an origin. The extension compares the queue before and after the document calls `setItem` and claims the newly added event IDs. It keys the saved claims by Chrome tab ID in `sessionStorage` so reloads can recover their own queue entries
- The cross-document `storage` event is deliberately not used: by spec it fires only in documents *other* than the writer, so it delivers exactly the events that must not be attributed locally
- The panel asks the content script for owned entries. If the script is unavailable and a direct scan succeeds, the row tooltip identifies its origin as unknown
- Network batch events are always attributed to the correct tab via a verified `tabId`
- Chrome creates **one side panel document per browser window**, but `chrome.tabs` events and `chrome.runtime` broadcasts are global. Each panel records its own `windowId` at startup and ignores tab activity and events belonging to any other window — so the same site open in two separate windows stays separated
- A tab dragged between windows is handed over via `onAttached` / `onDetached`; the panel that lost it re-points at its own active tab
- Persisted storage is cleaned up by the service worker on tab close — it is a single instance and sees every window, unlike the panels

### Persistence
- The service worker saves events, pins, and pending HTTP associations per tab in `chrome.storage.local`. Capture continues with the panel closed
- Retention favors pinned events and keeps up to 200 rows per tab within a byte budget

### Settings
Accessible via the ⚙ button in the side panel or from `chrome://extensions`:

| Setting | Description |
|---|---|
| **Batch URL Pattern** | Substring matched against all POST request URLs. Supports path-only (`/beacon/v1/batch`) or full domain patterns. |
| **localStorage — rudder_* … *.batchQueue** | Toggle the built-in rule for the default RudderStack SDK key format. |
| **localStorage — queue.*** | Toggle the built-in rule used by snappfood and similar setups. |
| **Custom localStorage rules** | Add any number of `startsWith` + optional `endsWith` rules. |
| **Show JSON Viewer** | Toggle the raw JSON section and Copy button below the properties table. |
| **Enable Debug Logging** | Emit `console.log` output from background, content script, and interceptor. The flag is pushed into page context, so `interceptor.js` stays silent when it is off. |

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
| `background.js` | Service worker — capture, request deduplication, and per-tab history |
| `contentScript.js` | Injected into every page — coordinates interceptor, localStorage monitor, and port relay |
| `interceptor.js` | Injected into page context — patches `fetch`, `XHR`, `sendBeacon` |
| `storage-monitor.js` | Injected into page context — patches `localStorage` write methods |
| `sidepanel.js` | Side panel UI — history display, filtering, and tab switching |
| `event-state.js` / `queue-parser.js` | Shared event state and queue decoding |
| `delivery-state.js` | Page and browser request outcomes |
| `sidepanel.html` | Side panel markup |
| `sidepanel-init.js` | Side panel settings button |
| `settings.html` / `settings.js` | Options page |
| `style.css` / `settings-style.css` | Design system — tokens, dark mode, component styles |

---

## Installation

Requires Chrome 116 or later.

1. Clone this repository:
   ```bash
   git clone https://github.com/mehrdadkhoddami/rudderstack-chrome-extension
   ```
2. Open Chrome and navigate to `chrome://extensions/`.
3. Enable **Developer mode** (toggle in the top-right corner).
4. Click **Load unpacked** and select the cloned folder.
5. Click the extension icon in the toolbar — the side panel opens automatically.

---

## Usage

1. Open any page that uses the RudderStack SDK.
2. Click the **RS·Tracker** toolbar icon to open the side panel.
3. Interact with the page — events appear in real time as they are queued or dispatched.
4. Click any event row to expand the **properties table** and **JSON viewer**.
5. Use the **filter bar** to search by event name, type, IDs, properties, or traits.
6. Use the **facet chips** to narrow to one event type, or to show only failed deliveries.
7. Click the **pin** icon on a row to keep that event at the top while you keep testing.
8. Click **Clear** to wipe the list for the current tab.
9. Open **Settings** (⚙) to adjust the URL pattern or localStorage key rules.

---

## Supported Payload Formats

| Format | Example source |
|---|---|
| `{ batch: [ ...events ] }` | Standard RudderStack SDK |
| `[ ...events ]` (bare array, first element has `messageId`) | Partner / custom setups |
| `{ item: { event: {...} }, attemptNumber }` | SDK v3 batchQueue wrapper |
| `{ event: {...} }` | Thin event wrapper |
| Direct event object `{ messageId, type, ... }` | `queue.*` keys |

---

## Known Limitations

- **Events queued before capture started.** Queue ownership requires observing the write. Reload the page after installing or reloading the extension to capture future writes from the start of the document.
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
