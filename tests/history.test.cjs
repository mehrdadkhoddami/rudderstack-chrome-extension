const { test } = require('node:test');
const { assert, worker, tick, event } = require('./fixtures.cjs');

test('history migrates legacy snapshots, clears queued IDs, bounds data, and cleans up on tab close', async () => {
  const savedEvent=event('previous');
  const storage=new Map([
    ['allItems_5', JSON.stringify([['5:previous', {msgId:'previous', parsedValue:savedEvent,
      eventType:'track',source:'batch',timestamp:1}]])],
    ['pinned_5','["previous"]'],['sentIds_5','["previous"]'],
  ]);
  const app=worker(storage,{queued:{msgId:'queued'}});
  app.request(5,'n1',Date.now(),Array.from({length:220},(_,index)=>event('new'+index)));
  await tick();
  assert.equal(app.items(5).size,200);
  assert(app.items(5).has('5:previous'));
  assert.equal((await app.command('historyPin',5,{msgId:'previous'})).ok,true);
  assert.equal(storage.get('pinned_5'),'[]');
  assert.equal((await app.command('historyClear',5)).ok,true);
  const port=app.openPort(5);
  const timestamp=Date.now()+1;
  port.onMessage.emit({type:'storageChanged',timestamp,data:{
    queued:{timestamp,parsedValue:event('queued')}, fresh:{timestamp,parsedValue:event('fresh')},
  }});
  await tick();
  assert.deepEqual([...app.items(5).keys()],['5:fresh']);
  app.onRemoved.emit(5);
  await tick();
  assert.equal(storage.has('eventMeta_5'),false);

});
