const assert = require("node:assert/strict");
const {test} = require("node:test");
const {game, parseCsv, savedCatalogPair} = require("./helpers/fixtures.cjs");
const {setup, creatorSetup, removalWishlist, settle} = require("./helpers/setup.cjs");
const {contentText, findRemovalButton, findCatalogRemoveButton} = require("./helpers/dom.cjs");

function regionalGame() {
  const item = game("1", "Example");
  item.default_prices = {pl:{amount:10}, us:{amount:5}};
  item.storefront_evidence = {pl:{app_id:"1"}, us:{app_id:"2"}};
  item.regional_identity = {us:{reason:"direct_parent", target_app_id:"2",
    original:{listing:{value:{country_restricted:true}}}}};
  return item;
}

test("floating tooltip groups countries by ID and marks only the baseline country", () => {
  const {run} = setup();
  const item = regionalGame();
  item.default_prices.de = {amount:5};
  item.storefront_evidence.de = {app_id:"2"};
  run(`items = [${JSON.stringify(item)}]`);
  const row = run('comparisonRow(items[0], "pl", false, ["us","de"])');
  const tip = row.querySelector(".regional-identity");
  assert.equal(tip.attributes.role, "tooltip");
  assert.equal(tip.hidden, true);
  const mapping = tip.querySelector(".regional-id-grid");
  assert.deepEqual(mapping.children.map(el => el.textContent),
    ["1", "Poland (baseline)", "2", "United States, Germany"]);
  assert.deepEqual(mapping.children.filter(el => el.className === "regional-app-id").map(el => el.textContent), ["1", "2"]);
  assert.equal(tip.querySelector(".regional-links"), null);
  const link = row.querySelector(".game-name");
  assert.equal(link.href, "https://store.steampowered.com/app/1/");
  assert.equal(link.attributes["aria-describedby"], tip.id);
  run('document.documentElement.lang = "pl"');
  const reversed = run('comparisonRow(items[0], "us", false, ["pl","de"])');
  assert.match(contentText(reversed), /2 Stany Zjednoczone \(region bazowy\), Niemcy.*1 Polska/);
});

test("CSV attributes the game price to its local app while preserving list identifiers", () => {
  const {run} = setup();
  run(`items = [${JSON.stringify(regionalGame())}]`);
  const [pl, us] = parseCsv(run('buildPriceCsv(items, "pl", [])')).rows;
  assert.equal(pl.local_app_id, "1");
  assert.equal(us.game_id, "1");
  assert.equal(us.steam_url, "https://store.steampowered.com/app/1/");
  assert.equal(us.local_app_id, "2");
  assert.equal(us.primary_offer_id, "2");
  assert.equal(us.local_steam_url, "https://store.steampowered.com/app/2/?cc=us");
  assert.equal(us.identity_reason, "direct_parent");
  assert.equal(us.matched_parent_app_id, "2");
  assert.equal(us.matched_child_app_id, "");
  assert.equal(us.selected_country_restricted, "true");
});

test("a regional child supplies the baseline while the parent remains selected", () => {
  const calls = [];
  const {run} = setup({}, {fetch: (...args) => calls.push(args)});
  const item = regionalGame();
  item.app_id = "2";
  item.regional_identity = {pl:{...item.regional_identity.us, reason:"reverse_child", target_app_id:"1"}};
  run(`items = [${JSON.stringify(item)}]`);
  const before = calls.length;
  const row = run('comparisonRow(items[0],"pl",false,["us"])');
  assert.equal(row.querySelector(".game-name").href, "https://store.steampowered.com/app/2/");
  assert.match(contentText(row.querySelector(".regional-identity")), /2 Selected 1 Poland \(baseline\) 2 United States/);
  const [pl, us] = parseCsv(run('buildPriceCsv(items,"pl",[])')).rows;
  assert.equal(pl.game_id, "2");
  assert.equal(pl.local_app_id, "1");
  assert.equal(pl.primary_offer_id, "1");
  assert.equal(pl.local_steam_url, "https://store.steampowered.com/app/1/?cc=pl");
  assert.equal(pl.matched_child_app_id, "1");
  assert.equal(pl.matched_parent_app_id, "");
  assert.equal(pl.identity_reason, "reverse_child");
  assert.equal(pl.selected_country_restricted, "true");
  assert.equal(us.local_app_id, "2");
  assert.equal(us.matched_child_app_id, "");
  assert.equal(calls.length, before);
});

test("a verified child without a price is labelled separately and supplies no baseline", () => {
  const {run} = setup();
  run('items = [{app_id:"2",name:"Example",default_prices:{},best_offers:{pl:{status:"unavailable"}},' +
      'regional_identity:{pl:{reason:"unpriced_child",target_app_id:"1"}}}]');
  for (const [locale, expected] of [["en", /1 Poland · No price/], ["pl", /1 Polska · Brak ceny/]]) {
    run(`document.documentElement.lang = "${locale}"`);
    const row = run('comparisonRow(items[0],"pl",false,["us"])');
    const text = contentText(row.querySelector(".regional-identity"));
    assert.match(text, expected);
    assert.doesNotMatch(text, /baseline|region bazowy/);
  }
  const [pl] = parseCsv(run('buildPriceCsv(items,"pl",[])')).rows;
  assert.equal(pl.matched_child_app_id, "1");
  assert.equal(pl.local_app_id, "");
  assert.equal(pl.local_steam_url, "");
});

test("a confirmed page without quotes never becomes the baseline price source", () => {
  const {run} = setup();
  run('items = [{app_id:"3",name:"Alias",default_prices:{},best_offers:{pl:{status:"unavailable"}},' +
      'regional_identity:{pl:{reason:"store_override",target_app_id:"4"}}}]');
  const row = run('comparisonRow(items[0],"pl",false,["us"])');
  const text = contentText(row.querySelector(".regional-identity"));
  assert.match(text, /3 Selected 4 Poland · Store page/);
  assert.doesNotMatch(text, /baseline/);
  const [record] = parseCsv(run('buildPriceCsv(items,"pl",[])')).rows;
  assert.equal(record.store_target_app_id, "4");
  assert.equal(record.local_app_id, "");
  assert.equal(record.local_steam_url, "");
});

function reverseGame() {
  const item = regionalGame();
  item.storefront_evidence = {pl:{app_id:"42"}, us:{app_id:"1"}};
  item.regional_identity = {pl:{...item.regional_identity.us, reason:"reverse_child", target_app_id:"42"}};
  return item;
}

test("manual selection and regional child survive removal and Undo in wishlist order", async () => {
  const ctx = removalWishlist(2);
  const manual = {...reverseGame(), manually_added:true};
  ctx.run(`displayedWishlist.data.items[0] = ${JSON.stringify(manual)};
    applyWishlistSnapshot(displayedWishlist.data, lastRequest)`);
  const calls = ctx.calls.length;
  findRemovalButton(ctx.get("rows").children[0]).listeners.click({detail:1});
  assert.deepEqual(ctx.get("rows").children.map(row => row.dataset.appId), ["2"]);
  ctx.get("removal-notices").children[0].children[1].listeners.click();
  await settle();
  assert.deepEqual(ctx.get("rows").children.map(row => row.dataset.appId), ["1","2"]);
  assert.match(contentText(ctx.get("rows").children[0]), /Manually added/);
  const [pl] = parseCsv(ctx.run("buildCsv(false)")).rows;
  assert.equal(pl.game_id, "1");
  assert.equal(pl.matched_child_app_id, "42");
  assert.equal(ctx.calls.length, calls);
});

for (const kind of ["developer", "publisher"]) {
  test(kind + " restores shared regional child prices and Library titles after catalog Undo", async () => {
    const saved = savedCatalogPair(kind);
    saved.results[0] = reverseGame();
    saved.results[1] = {app_id:"2",name:"Exclusive RHCP", skipped:{category:"app_unavailable"}};
    const ctx = creatorSetup({["polisher-" + kind + "-job"]:JSON.stringify(saved)}, kind);
    ctx.get("creators-tab").listeners.click();
    await settle();
    const calls = ctx.calls.length;
    findCatalogRemoveButton(ctx.group()).listeners.click({detail:1});
    assert.match(contentText(ctx.body()), /42 Poland/);
    ctx.get("removal-notices").children[0].children[1].listeners.click();
    await settle();
    ctx.run("downloadCsv = contents => {window.exportContents = contents;}");
    ctx.get("creators-export").listeners.click();
    const {rows} = parseCsv(ctx.run("window.exportContents"));
    const shared = rows.filter(row => row.storefront === "pl" && row.game_id === "1");
    assert.equal(new Set(shared.map(row => row.catalog_id)).size, 2);
    assert.ok(shared.every(row => row.local_app_id === "42" && row.matched_child_app_id === "42"));
    assert.ok(rows.some(row => row.game_id === "2" && row.game === "Exclusive RHCP"));
    assert.equal(ctx.calls.length, calls);
  });

  test(kind + " restores shared selections with local prices and exports both memberships", async () => {
    const saved = savedCatalogPair(kind);
    saved.results[0] = regionalGame();
    const ctx = creatorSetup({["polisher-" + kind + "-job"]:JSON.stringify(saved)}, kind);
    ctx.get("creators-tab").listeners.click();
    await settle();
    const calls = ctx.calls.length;
    assert.match(contentText(ctx.body()), /2 United States/);
    ctx.run("downloadCsv = contents => {window.exportContents = contents;}");
    ctx.get("creators-export").listeners.click();
    const {rows} = parseCsv(ctx.run("window.exportContents"));
    const shared = rows.filter(row => row.storefront === "us" && row.game_id === "1");
    assert.equal(new Set(shared.map(row => row.catalog_id)).size, 2);
    assert.ok(shared.every(row => row.local_app_id === "2" && row.matched_parent_app_id === "2"));
    assert.equal(ctx.calls.length, calls);
  });
}

test("changing offer mode preserves the selected ID, priced ID and independent package", () => {
  const item = regionalGame();
  item.best_offers = {us:{id:42, status:"available", kind:"package", name:"Local package",
    price:{amount:4,currency:"USD"}, amount_in_home:16}};
  const {run} = setup();
  run(`items = [${JSON.stringify(item)}]; showBestOffers = true;`);
  for (const mode of ["game", "best", "game"]) {
    run(`primaryOfferMode = "${mode}"`);
    const [, us] = parseCsv(run('buildPriceCsv(items, "pl", [])')).rows;
    assert.equal(us.game_id, "1");
    assert.equal(us.local_app_id, "2");
    assert.equal(us.primary_offer_id, mode === "best" ? "42" : "2");
    assert.equal(us.primary_final_price_baseline, mode === "best" ? "16" : "20");
  }
});
