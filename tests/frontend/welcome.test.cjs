const assert = require("node:assert/strict");
const fs = require("node:fs");
const {test} = require("node:test");
const {game, allAlternatives, storefrontRegistry, parseCsv, wishlistSnapshot} = require("./helpers/fixtures.cjs");
const {fullSetup, settle, chooseCurrencies, expireRemoval} = require("./helpers/setup.cjs");

test("all baseline and comparison pairs use the original sample quotes and local precision", async () => {
  const ctx = fullSetup();
  ctx.ready(); await settle();
  const sample = JSON.parse(fs.readFileSync("web/welcome.json", "utf8"));
  for (const [home, store] of Object.entries(storefrontRegistry)) {
    const regions = allAlternatives(home);
    chooseCurrencies(ctx, home, regions);
    ctx.get("update-currencies").listeners.click();
    assert.equal(ctx.run("resultHome"), home);
    assert.equal(ctx.run("currentRates.length"), regions.length);
    const rows = ctx.run("items");
    for (const [i, game] of sample.games.entries()) {
      const {home_price, alternatives, is_fair} = rows[i].comparison;
      assert.equal(home_price.amount, game.prices[home].amount);
      assert.equal(alternatives.length, regions.length);
      for (const alt of alternatives) {
        assert.equal(alt.original_amount, game.prices[alt.region].amount);
        const ratio = sample.rates_to_pln[alt.currency] / sample.rates_to_pln[store.currency];
        const scale = 10 ** (store.display_digits ?? 2);
        assert.equal(alt.amount_in_home, Math.round(alt.original_amount * ratio * scale + 1e-7) / scale);
      }
      assert.equal(is_fair, alternatives.every(p => p.amount_in_home >= home_price.amount));
    }
  }
  const csv = parseCsv(ctx.run("buildCsv(false)"));
  assert.equal(csv.rows.length, 7 * 37);
  assert.ok(csv.rows.every(row => row.example_data === "true" && row.price_provenance === "Illustrative example"));
  assert.deepEqual(ctx.calls.map(call => call.path), ["/welcome.json"]);
});

test("welcome view, removals and currencies restore without job credentials or a saved matrix", async () => {
  const ctx = fullSetup();
  ctx.ready(); await settle();
  ctx.run('removeWishlistTitle("413150"); sortWishlist("name")');
  chooseCurrencies(ctx, "kw", ["jp", "vn"]);
  ctx.get("update-currencies").listeners.click();
  ctx.get("search").value = "Hades";
  ctx.get("search").listeners.input();
  const saved = JSON.parse(ctx.storage.get("polisher-job"));
  assert.deepEqual(Object.keys(saved).sort(), ["removals", "request", "view", "welcome"]);
  const restored = fullSetup(Object.fromEntries(ctx.storage));
  restored.ready(); await settle();
  assert.equal(restored.run("resultHome"), "kw");
  assert.equal(restored.run("sort"), "name");
  assert.equal(restored.get("row-count").textContent, "1 of 6 games");
  assert.deepEqual(restored.calls.map(call => call.path), ["/welcome.json"]);
});

test("checking live prices starts a single job using the displayed selection and exclusions", async () => {
  const ctx = fullSetup();
  ctx.ready(); await settle();
  ctx.run('removeWishlistTitle("413150")');
  expireRemoval(ctx, "wishlist", "413150");
  chooseCurrencies(ctx, "jp", ["pl"]);
  ctx.get("update-currencies").listeners.click();
  ctx.snapshots.push(wishlistSnapshot("complete", {home:"jp"}));
  ctx.get("retry").listeners.click(); await settle();
  assert.deepEqual(ctx.calls.filter(c => c.path === "/api/jobs").map(c => c.body), [
    {identifier:"example", home:"jp", regions:["pl"], order:"priority", offer_basis:"game", excluded_app_ids:["413150"]}
  ]);
  assert.equal(ctx.get("rate-source").hidden, false);
  assert.equal(ctx.get("retry").textContent, "Recheck prices ↻");
  assert.ok(JSON.parse(ctx.storage.get("polisher-job")).token);
});

test("adding a game starts one live job and preserves example attribution", async () => {
  const ctx = fullSetup();
  ctx.run(fs.readFileSync("web/games.js","utf8"));
  ctx.ready(); await settle();
  ctx.snapshots.push(wishlistSnapshot("complete", {items:[{...game("10","New"), manually_added:true}],
    rates:[{currency:"USD", rate_to_pln:4, source:"NBP"}]}));
  ctx.run('window.gameAdditions.add("10")'); await settle();
  const posts = ctx.calls.filter(c => c.path === "/api/jobs");
  assert.equal(posts.length, 1);
  assert.deepEqual(posts[0].body.app_ids, ["10"]);
  assert.equal(ctx.run("items.filter(item => item.illustrative).length"), 7);
  assert.match(ctx.get("profile-attribution").textContent, /illustrative/);
  const rows = parseCsv(ctx.run("buildCsv(false)")).rows.filter(row => row.currency === "USD");
  assert.equal(rows.filter(row => row.rate_source === "Illustrative example").length, 7);
  assert.equal(rows.find(row => row.game_id === "10").rate_source, "NBP");
  assert.deepEqual(posts[0].body.added_app_ids, ["10"]);
  assert.equal(ctx.run("displayedWishlist.welcome"), undefined);
  assert.equal(ctx.run("demoMode"), true);
});

test("a delayed example never replaces a submitted wishlist", async () => {
  const ctx = fullSetup();
  ctx.run(`const originalFetch = fetch;
    fetch = (path, opts) => path === "/welcome.json"
      ? new Promise(resolve => {window.finish = () => resolve(originalFetch(path, opts));})
      : originalFetch(path, opts);`);
  ctx.ready(); await settle();
  assert.equal(ctx.get("analyze").disabled, false);
  ctx.snapshots.push(wishlistSnapshot("complete", {profile:"76561198000000000"}));
  await ctx.run('start({identifier:"76561198000000000",home:"pl",regions:["us"]})');
  await settle();
  ctx.run("window.finish()"); await settle();
  assert.equal(ctx.run("lastRequest.identifier"), "76561198000000000");
  assert.equal(ctx.run("items.length"), 1);
  assert.equal(ctx.get("results-title").textContent, "Your price comparison");
});

test("incomplete or corrupt data never starts a fallback comparison", async () => {
  for (const corruption of ["delete sample.games[0].prices.kw", "sample.rates_to_pln.JPY = 0", "sample.games = []"]) {
    const ctx = fullSetup();
    ctx.run(`const originalRequest = request;
      request = async path => {const sample = await originalRequest(path); ${corruption}; return sample;}`);
    ctx.ready(); await settle();
    assert.deepEqual(ctx.calls.map(c => c.path), ["/welcome.json"]);
    assert.equal(ctx.get("retry").textContent, "Retry example ↻");
    assert.equal(ctx.get("analyze").disabled, false);
    assert.equal(ctx.run("items.length"), 0);
  }
});

test("all seven welcome rows load Steam artwork with initials as a fallback", async () => {
  const ctx = fullSetup();
  ctx.ready(); await settle();
  const rows = ctx.get("rows").children;
  assert.equal(rows.length, 7);
  for (const row of rows) {
    const frame = row.children[0].children[0].children[0].children[0].children[0];
    const [fallback, image] = frame.children;
    assert.equal(image.src, `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${row.dataset.appId}/header.jpg`);
    image.listeners.error();
    assert.equal(image.hidden, true);
    assert.match(fallback.textContent, /^[A-Z0-9]{1,2}$/);
  }
});
