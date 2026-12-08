const { test } = require('node:test');
const { assert, sandbox, run } = require('./fixtures.cjs');

const ctx = sandbox();
run(ctx, 'search-suggestions.js');
run(ctx, 'property-filter.js');
const { collectNames, matchingRows } = ctx.RS_PROPERTY_FILTER;
const { suggestNames, collectEventNames } = ctx.RS_SEARCH_SUGGESTIONS;

test('event suggestions use distinct event names from the active history', () => {
  const firstTab = [
    { parsedValue: { event: 'Order Placed', properties: { note: 'Order Cancelled' } } },
    { parsedValue: { event: 'Order Placed' } },
    { parsedValue: { type: 'page', name: 'Orders Page' } },
    { parsedValue: { type: 'identify' }, originalKey: 'identify' },
    { parsedValue: { event: 'Confirm Order' } },
  ];
  const anotherTab = [{ parsedValue: { event: 'Order Refunded' } }];

  assert.deepEqual([...suggestNames(collectEventNames(firstTab), 'ORDER')], [
    'Order Placed', 'Orders Page', 'Confirm Order',
  ]);
  assert.deepEqual([...suggestNames(collectEventNames(anotherTab), 'order')], ['Order Refunded']);
  assert.deepEqual([...suggestNames(collectEventNames(firstTab), 'cancelled')], []);
});

test('property suggestions match typed text and only use the supplied tab events', () => {
  const firstTab = [
    { parsedValue: { properties: {
      vendor_id: 123,
      marketplace_vendor_id: 456,
      items: [{ vendor_id: 789, vendor_name: 'Shop' }],
    }, context: { vendor_context: 'web' } } },
    { parsedValue: { traits: { vendor_trait: 'Shop' } } },
  ];
  const otherTab = [{ parsedValue: { properties: { vendor_region: 'North' } } }];

  assert.deepEqual([...suggestNames(collectNames(firstTab), 'Vendor')], [
    'vendor_id', 'vendor_name', 'marketplace_vendor_id',
  ]);
  assert.deepEqual([...suggestNames(collectNames(otherTab), 'vendor')], ['vendor_region']);
  assert.deepEqual([...suggestNames(collectNames([]), 'vendor')], []);
});

test('advanced filter projects only the property rows that satisfy the condition', () => {
  const properties = {
    vendor_id: 0,
    matching_value: 'vendor_id',
    items: [{ vendor_id: 'AB-42' }, { vendor_id: null }, { parent_vendor_id: 'AB-42' }],
  };
  const matches = (condition, value = '') => JSON.stringify(matchingRows(properties, {
    key: 'vendor_id', condition, value,
  }));

  assert.equal(matches('exists'), '[["vendor_id",0],["items[1].vendor_id",null],["items[0].vendor_id","AB-42"]]');
  assert.equal(matches('equals', '0'), '[["vendor_id",0]]');
  assert.equal(matches('contains', 'ab'), '[["items[0].vendor_id","AB-42"]]');
  assert.equal(matches('equals', 'ab-42'), '[]');
});
