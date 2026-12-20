const assert = require("node:assert/strict");
const {test} = require("node:test");
const { Element, catalogSortButtons } = require("./helpers/dom.cjs");
const { game, skipped, savedLibrary, offerFixture } = require("./helpers/fixtures.cjs");
const { setup, settle, creatorSetup } = require("./helpers/setup.cjs");

// Signed differences are +5, +8, -5, +10. Relative differences are +100%, +36%, -20%, +33%.
function sortingGames() {
  return [["Zebra",10,5], ["Alpha",30,22], ["Beta",20,25], ["Gamma",40,30]].map(([name,home,foreign], index) => {
    const item = game(String(index + 1), name);
    item.comparison.home_price.amount = home;
    item.comparison.is_fair = home <= foreign;
    Object.assign(item.comparison.alternatives[0], {original_amount:foreign / 4, amount_in_home:foreign});
    return item;
  });
}
const ascendingIds = {
  name:["2","3","4","1"], home:["1","3","2","4"], "region-us":["1","2","3","4"],
  difference:["3","1","2","4"], percentage:["3","4","2","1"]
};
test("storefront sorting respects displayed ties, missing prices and column changes", () => {
  const ctx = setup(), data = sortingGames();
  for (const [i, price] of [15.004, 15.001, 12].entries()) {
    data[i].comparison.alternatives.push({region:"de", currency:"EUR", amount_in_home:price, original_amount:5});
  }
  ctx.run(`lastRequest = {regions:["us","de"]}; items = ${JSON.stringify(data)}; render()`);
  const heading = ctx.get("wishlist-storefront-headings").children[1];
  const ids = () => ctx.get("rows").children.map(row => row.dataset.appId);
  assert.equal(heading.children[1].listeners?.click, undefined);
  heading.firstElementChild.listeners.click();
  assert.deepEqual(ids(), ["3","1","2","4"]);
  heading.firstElementChild.listeners.click();
  assert.deepEqual(ids(), ["1","2","3","4"]);
  ctx.run('lastRequest.regions = ["de","us","gb"]; render()');
  assert.equal(ctx.run("sort"), "region-de");
  ctx.run('lastRequest.regions = ["us"]; render()');
  assert.equal(ctx.run("sort"), "arrival");
});

test("storefront sorting follows the primary offer", () => {
  const ctx = setup(), data = [offerFixture(), game("2", "Second")];
  Object.assign(data[1].comparison.alternatives[0], {amount_in_home:40,original_amount:10});
  ctx.run(`lastRequest = {regions:["us"]}; items = ${JSON.stringify(data)}; showBestOffers = true; sort = "region-us"; render()`);
  assert.equal(ctx.get("rows").firstElementChild.dataset.appId, "2");
  ctx.run('primaryOfferMode = "best"; render()');
  assert.equal(ctx.get("rows").firstElementChild.dataset.appId, "330020");
  assert.equal(ctx.get("rows").children.length, 2);
});

function sortedIdsWithSkipped(column, descending = false) {
  const ids = [...ascendingIds[column]];
  if (descending) ids.reverse();
  // The skipped game's name is "5", but it has no numeric values.
  return column === "name" && !descending ? ["5", ...ids] : [...ids, "5"];
}

for (const kind of ["developer", "publisher"]) for (const column of ["region-us","name","home","difference","percentage"]) {
  test(`${kind} ${column} sorting cycles within groups, keeps missing values last and restores without requests`, async () => {
    const data = [...sortingGames(), skipped("5","request_failure")];
    const second = {id:kind+'-'+'f'.repeat(24),name:"Second studio",selector:{kind,name:"Second studio"}};
    const saved = {home:"pl",regions:["us"],request:{mode:"products"},featuredIds:["studio"],creators:[second],
      catalogs:[{id:"studio",products:data,nextStart:25,hasMore:false},{id:second.id,products:[data[2],data[0]],nextStart:25,hasMore:false}],results:data,rates:[]};
    const ctx = creatorSetup({[`polisher-${kind}-job`]:JSON.stringify(saved)}, kind);
    ctx.get("creators-tab").listeners.click(); await settle();
    const count = ctx.calls.length, click = () => catalogSortButtons(ctx).find(button => button.dataset.sort === column).listeners.click();
    const ids = () => ctx.body().children.map(row => row.dataset.appId);
    click();
    assert.deepEqual(ids(), sortedIdsWithSkipped(column));
    assert.equal(catalogSortButtons(ctx).find(button => button.dataset.sort === column).attributes["data-sort-direction"], "ascending");
    click();
    assert.deepEqual(ids(), sortedIdsWithSkipped(column, true));
    const restored = creatorSetup({[`polisher-${kind}-job`]:ctx.storage.get(`polisher-${kind}-job`)}, kind);
    restored.get("creators-tab").listeners.click(); await settle();
    assert.deepEqual(restored.body().children.map(row => row.dataset.appId), ids());
    click(); assert.deepEqual(ids(), ["1","2","3","4","5"]);
    assert.equal(ctx.calls.length, count);
    assert.deepEqual(JSON.parse(ctx.storage.get(`polisher-${kind}-job`)).catalogs[1].products.map(item => item.app_id), ["3","1"]);
  });
}

for (const column of ["name","home","difference","percentage"]) test(`wishlist ${column} sorting cycles ascending, descending and original order`, () => {
  const differenceHead = new Element("th");
  const sorts = ["name","home","difference","percentage"].map(key => {
    const button = new Element("button"), head = ["difference","percentage"].includes(key) ? differenceHead : new Element("th");
    button.dataset.sort = key; button.closest = () => head; return button;
  });
  const data = [...sortingGames(), skipped("5","request_failure")];
  const ctx = setup({'.sort:not(.library-sort):not(.catalog-sort)':sorts});
  ctx.run(`items = ${JSON.stringify(data)}; render()`);
  const button = sorts.find(value => value.dataset.sort === column), ids = () => ctx.get("rows").children.map(row => row.dataset.appId);
  button.listeners.click();
  assert.deepEqual(ids(), sortedIdsWithSkipped(column));
  assert.equal(button.attributes["data-sort-direction"],"ascending");
  assert.equal(button.closest().attributes["aria-sort"],"ascending");
  button.listeners.click();
  assert.deepEqual(ids(), sortedIdsWithSkipped(column, true));
  assert.equal(button.attributes["data-sort-direction"],"descending");
  assert.equal(button.closest().attributes["aria-sort"],"descending");
  button.listeners.click();
  assert.deepEqual(ids(), ["1","2","3","4","5"]);
  assert.equal(button.attributes["data-sort-direction"],"none");
  assert.ok(sorts.every(value => value.attributes["aria-pressed"] === "false" && value.attributes["data-sort-direction"] === "none"));
  assert.equal(button.closest().attributes["aria-sort"],undefined);
  assert.equal(ctx.run("direction"),1);
  // A different header starts ascending even after descending on this one.
  button.listeners.click(); button.listeners.click();
  const other = sorts.find(value => value !== button);
  other.listeners.click();
  assert.equal(other.attributes["data-sort-direction"],"ascending");
  assert.equal(button.attributes["data-sort-direction"],"none");
});

for (const column of ["name","home","difference","percentage"]) test(`library ${column} sorting restores loading order and persists the unsorted state`, () => {
  const data = sortingGames();
  const ctx = creatorSetup({"polisher-library-job":JSON.stringify(savedLibrary(data))},"developer",true);
  const button = ctx.librarySorts.find(value => value.dataset.sort === column), ids = () => ctx.get("library-rows").children.map(row => row.dataset.appId);
  button.listeners.click();
  assert.deepEqual(ids(), ascendingIds[column]);
  assert.equal(button.attributes["data-sort-direction"],"ascending");
  button.listeners.click();
  assert.deepEqual(ids(), [...ascendingIds[column]].reverse());
  assert.equal(button.attributes["data-sort-direction"],"descending");
  button.listeners.click();
  assert.deepEqual(ids(),["1","2","3","4"]);
  assert.equal(button.attributes["data-sort-direction"],"none");
  const saved = JSON.parse(ctx.storage.get("polisher-library-job"));
  assert.equal(saved.sort,"arrival"); assert.equal(saved.direction,1);
});

test("explicit sorting and discovery-order restore reuse rows", () => {
  const {get,run} = setup();
  run(`items = ${JSON.stringify([game("1","Zebra"),game("2","Alpha")])}; render();`);
  const row = get("rows").children[0];
  run('sort = "name"; render();');
  assert.deepEqual(get("rows").children.map(row => row.dataset.appId), ["2","1"]);
  assert.equal(get("rows").children[1], row);
  run('sort = "arrival"; render();');
  assert.equal(get("rows").children[0], row);
});

test("percentage sorting differs from absolute sorting and keeps undefined percentages last", () => {
  const {get,run} = setup();
  const a = game("1","Large absolute"); a.comparison.home_price.amount = 120; a.comparison.alternatives[0].amount_in_home = 100;
  const b = game("2","Large percent"); b.comparison.home_price.amount = 15; b.comparison.alternatives[0].amount_in_home = 10;
  const zero = game("3","Zero reference"); zero.comparison.alternatives[0].amount_in_home = 0;
  run(`items = ${JSON.stringify([a,b,zero,skipped("4","temporary_failure")])}; sort = "percentage"; render();`);
  assert.deepEqual(get("rows").children.map(row => row.dataset.appId), ["1","2","3","4"]);
  run('direction = -1; render();');
  assert.deepEqual(get("rows").children.map(row => row.dataset.appId), ["2","1","3","4"]);
  run('sort = "difference"; render();');
  assert.deepEqual(get("rows").children.map(row => row.dataset.appId), ["1","3","2","4"]);
  run('filter = "skipped"; render();');
  assert.equal(get("filter-help").hidden, false);
  run('filter = "all"; render();');
  assert.equal(get("filter-help").hidden, true);
});
