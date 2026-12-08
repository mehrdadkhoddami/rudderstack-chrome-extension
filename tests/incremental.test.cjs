const { test } = require('node:test');
const { assert, page, worker, tick, event, sandbox, run, runCode, listener } = require('./fixtures.cjs');

test('installation configures the toolbar to toggle the side panel', () => {
  const app = worker();
  app.onInstalled.emit({ reason: 'install' });
  assert.equal(app.panelBehaviors.length, 1);
  assert.equal(app.panelBehaviors[0].openPanelOnActionClick, true);
});

test('incremental queue updates batch writes', async () => {
  const fixed=page();
  await tick();
  {
    fixed.localStorage.setItem('queue.one',JSON.stringify([event('A')]));
    fixed.localStorage.setItem('queue.two',JSON.stringify([event('B')]));
  }
  assert.equal(fixed.messages.filter(message=>message.type==='storageChanged').length,0);
  fixed.flush();
  assert.equal(fixed.messages.filter(message=>message.type==='storageChanged').length,1);
  assert.equal(fixed.intervals(),0);
});

test('panel inserts multiple rows in display order and preserves string values', () => {
  const rows=[];
  const rowList={
    children:rows, querySelectorAll:()=>[...rows], querySelector:()=>rows[0]||null,
    appendChild:frag=>rows.push(...frag.children),
    insertBefore(row,anchor) {
      if (rows.includes(row)) rows.splice(rows.indexOf(row),1);
      rows.splice(anchor ? rows.indexOf(anchor) : rows.length,0,row);
    },
  };
  const document={
    body:{classList:{add(){},remove(){}}},addEventListener(){},querySelectorAll:()=>[],
    getElementById:id=>id==='localStorage-items'?rowList:{addEventListener(){}},
    createDocumentFragment:()=>({children:[],appendChild(row){this.children.push(row)}}),
    createElement:()=>({}),
  };
  const ctx=sandbox({window:{},document,setTimeout(){},MutationObserver:class{observe(){}},
    chrome:{storage:{onChanged:listener(),local:{get:(_,cb)=>cb({})}},runtime:{}}});
  run(ctx,'delivery-state.js');
  run(ctx,'event-state.js');
  run(ctx,'panel-history.js');
  run(ctx,'search-suggestions.js');
  run(ctx,'property-filter.js');
  run(ctx,'sidepanel.js');
  runCode(ctx, `
    buildRow = key => ({getAttribute:()=>key,classList:{add(){}}});
    refreshRow = renderChips = applyFilter = () => {};
    currentTabId=6;
    const add=(id,timestamp)=>eventState.ingestBatch(getTabCache(6),6,[{messageId:id,type:'track'}],timestamp);
    add('middle',2); renderAll();
    add('newest',3); add('oldest',1); renderAll();
  `);
  assert.deepEqual(rows.map(row=>row.getAttribute()),['6:newest','6:middle','6:oldest']);
  assert.equal(runCode(ctx,`renderValueSpan('00123',false).textContent`),'00123');
  assert.equal(runCode(ctx,`renderValueSpan('<b>literal</b>',false).textContent`),'<b>literal</b>');
});
