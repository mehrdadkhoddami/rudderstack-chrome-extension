const { test } = require('node:test');
const { assert, page, tick, event, sandbox, run } = require('./fixtures.cjs');

test('queue writes attribute only added IDs and recover ownership in the same tab on reload', async () => {
  const shared=new Map(), session=new Map();
  const a=page({tabId:1,shared,session});
  const b=page({tabId:2,shared});
  await tick();
  a.localStorage.setItem('queue.shared',JSON.stringify([event('A')]));
  b.localStorage.setItem('queue.shared',JSON.stringify([event('A'),event('B')]));
  b.localStorage.setItem('queue.direct',JSON.stringify(event('Direct')));
  b.sessionStorage.setItem('queue.not-local',JSON.stringify(event('WrongStore')));
  assert.deepEqual(a.get(),['A']);
  assert.deepEqual(b.get(),['B','Direct']);
  assert.equal(shared.has('setItem'),false);
  const reloaded=page({tabId:1,shared,session});
  const cloned=page({tabId:3,shared,session:new Map(session)});
  await tick();
  assert.deepEqual(reloaded.get(),['A']);
  assert.deepEqual(cloned.get(),[]);
});

test('a late queue message preserves first-observed provenance', () => {
  const ctx = sandbox();
  run(ctx, 'delivery-state.js');
  run(ctx, 'event-state.js');
  const model = ctx.RS_EVENT_STATE;
  const state = model.create();
  model.ingestBatch(state, 9, [event('queued'), event('network-only')], 12, 'network', 12);
  model.ingestStorage(state, 9, {
    queued: { parsedValue:event('queued'), timestamp:11, ownership:'document' },
    'network-only': { parsedValue:event('network-only'), timestamp:13, ownership:'document' },
  }, 13);
  assert.equal(state.items.get('9:queued').source, 'localStorage');
  assert.equal(state.items.get('9:network-only').source, 'batch');
});
