const { test } = require('node:test');
const { assert, sandbox, run, worker, tick, event } = require('./fixtures.cjs');

test('HTTP statuses tolerate result-first arrivals and overlapping attempts', () => {
  const ctx=sandbox();
  run(ctx,'delivery-state.js');
  run(ctx,'event-state.js');
  const model=ctx.RS_EVENT_STATE, state=model.create();
  const item=()=>state.items.get('9:repeat');
  model.applyResult(state,{requestId:'early',status:0,ok:false,error:'Rejected'});
  model.ingestBatch(state,9,[event('repeat')],1,'early',1);
  assert.equal(item().httpStatus, 0);
  model.ingestBatch(state,9,[event('repeat')],2,'older',2);
  model.ingestBatch(state,9,[event('repeat')],3,'newer',3);
  model.applyResult(state,{requestId:'newer',status:200,ok:true});
  model.applyResult(state,{requestId:'older',status:500,ok:false});
  assert.equal(item().httpStatus, 200);
});

test('the browser fallback reports the native HTTP outcome', async () => {
  const app = worker();
  app.request(8, 'native', Date.now(), [event('status')]);
  app.complete(8, 'native', 202);
  await tick();
  const item = app.items(8).get('8:status');
  const status = item?.httpStatus ?? app.broadcasts.find(msg => msg.type === 'batchResult')?.status;
  assert.equal(status, 202);
});
