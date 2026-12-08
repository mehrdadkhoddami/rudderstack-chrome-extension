const { test } = require('node:test');
const { assert, page, tick, event, endpoint } = require('./fixtures.cjs');

test('network capture observes URL objects and keeps the browser API behavior', async () => {
  const fixed = page();
  await tick();
  const url = new URL(endpoint);
  const xhr = new fixed.XMLHttpRequest();
  xhr.open('POST',url);
  xhr.send(JSON.stringify({batch:[event('xhr')]}));
  assert.equal(fixed.navigator.sendBeacon(url, new Blob([JSON.stringify({batch:[event('beacon')]})])), false);
  await tick();
  assert.deepEqual(fixed.calls(), [1,1]);
  assert(fixed.messages.some(entry => entry.type === 'batchCaptured' && entry.data[0].messageId === 'xhr'));
});


test('native capture does not skip connected tabs and pairs an identical hook observation', async () => {
  const { sandbox, run, runCode, listener } = require('./fixtures.cjs');
  const before = listener();
  const batches = [];
  const ctx = sandbox({
    chrome: { webRequest: { onBeforeRequest: before, onCompleted: listener(), onErrorOccurred: listener() } },
    batches,
  });
  run(ctx, 'delivery-state.js');
  run(ctx, 'network-worker.js');
  const monitor = runCode(ctx, `monitorNetwork({
    settingsReady: Promise.resolve(), match: () => true, validTab: () => true, isClosed: () => false,
    connected: () => true, emitBatch: (capture, id) => batches.push([capture.tabId, id]),
    emitResult() {}, rememberAlias() {}, recoverResult() {}, log() {},
  })`);
  const timestamp = Date.now();
  const batch = [event('captured')];
  const body = new TextEncoder().encode(JSON.stringify({ batch }));
  before.emit({ requestId: 'native', tabId: 7, method: 'POST', url: endpoint,
    timeStamp: timestamp, frameId: 0, requestBody: { raw: [{ bytes: body }] } });
  monitor.observeHook(7, { frameId: 0 }, { type: 'batchCaptured', url: endpoint,
    requestId: 'hook', timestamp, startedAt: timestamp, data: batch });
  before.emit({ requestId: 'second', tabId: 8, method: 'POST', url: endpoint,
    timeStamp: timestamp, frameId: 0, requestBody: { raw: [{ bytes: body }] } });
  await tick();
  assert.deepEqual(batches.map(row => Array.from(row)), [[7,'web:native'], [8,'web:second']]);
});
