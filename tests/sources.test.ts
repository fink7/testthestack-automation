// config/sources.json is edited by hand, and a wrong name in it would show up only in the morning run.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadSources } from '../src/sources.ts';

for (const { tool, views = [], section, watch = [] } of await loadSources()) {
  test(`${tool}: the watch list fits the views and itself`, () => {
    const keys = watch.map((w) => w.key);
    assert.deepEqual(keys.filter((k, i) => keys.indexOf(k) !== i), [], 'a key is used twice');
    const names = views.map((v) => v.name);
    assert.deepEqual(names.filter((n, i) => names.indexOf(n) !== i), [], 'a view name is used twice');
    for (const w of watch) {
      const view = views.find((v) => v.name === w.view);
      if (w.view) assert.ok(view, `${w.key}: no view "${w.view}"`);
      if (w.cell) assert.ok(view && (view.section ?? section), `${w.key}: a table cell needs a view with a section, so the row is there once`);
      const from = w.plus ?? w.twelveTimes;
      if (!from) continue;
      const part = watch.find((x) => x.key === from);
      assert.ok(part && !part.plus && !part.twelveTimes, `${w.key}: "${from}" must be a price read from the page`);
      assert.equal(part.plan, w.plan, `${w.key}: another plan than "${from}"`);
      assert.equal(part.billing, w.billing, `${w.key}: another billing than "${from}"`);
    }
  });
}
