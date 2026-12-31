const assert = require("node:assert/strict");
const fs = require("node:fs");
const {test} = require("node:test");
const {
  game, skipped, parseCsv, librarySnapshot, savedLibrary, wishlistSnapshot,
  savedWishlist, switchedWishlist,
} = require("./helpers/fixtures.cjs");
const { pageHtml, setup, settle, creatorSetup, chooseCurrencies, loadedWishlist } = require("./helpers/setup.cjs");

test("a fresh page loads one shared example using current selections without starting work", async () => {
  const ctx = creatorSetup();
  chooseCurrencies(ctx, "gb", ["no"]);
  ctx.get("wishlist-order").value = "name";
  ctx.ready(); ctx.ready(); await settle();
  assert.deepEqual(ctx.calls.map(call => call.path), ["/welcome.json"]);
  assert.equal(ctx.run("lastRequest.home"), "gb");
  assert.equal(ctx.run("items[0].comparison.alternatives[0].currency"), "NOK");
  assert.equal(ctx.get("identifier").value, "");
  assert.equal(ctx.get("results-title").textContent, "Example price comparison");
  assert.match(ctx.get("profile-attribution").textContent, /Illustrative prices and exchange rates.*Prepared .+/);
  assert.equal(ctx.get("rate-source").hidden, true);
  assert.equal(ctx.get("row-count").textContent, "7 of 7 games");
  assert.equal(ctx.get("notice").hidden, true);
  assert.equal(ctx.run("comparisonCoordinator.busy"), false);
  assert.equal(ctx.get("identifier").disabled, false);
  assert.equal(ctx.get("analyze").disabled, false);
  assert.equal(ctx.run("job"), null);
  assert.doesNotMatch(pageHtml, /id="demo"|Try an example comparison|or run an example/);
});

test("explicit live example checks still display comparison warnings", async () => {
  const ctx = await loadedWishlist(wishlistSnapshot("complete", {warnings:["Using cached rates."]}));
  assert.equal(ctx.get("notice").hidden, false);
  assert.equal(ctx.get("notice").textContent, "Using cached rates.");
});

test("restored personal and example jobs take priority over automatic loading", async () => {
  for (const identifier of ["76561198000000000", "example"]) {
    const ctx = creatorSetup({"polisher-job":savedWishlist(identifier)}, "developer", false,
      [wishlistSnapshot("complete", {profile:identifier,home:"gb"})]);
    ctx.ready(); await settle();
    assert.equal(ctx.calls.filter(call => call.path.startsWith("/api/jobs/")).length, 1);
    assert.equal(ctx.calls.filter(call => ["/welcome.json", "/api/jobs"].includes(call.path)).length, 0);
    assert.equal(ctx.run("lastRequest.home"), "gb");
    assert.equal(ctx.run("items[0].name"), "Example game");
    assert.equal(ctx.get("identifier").value, identifier === "example" ? "" : identifier);
  }
});

test("an expired saved wishlist retains its retry context without starting an example", async () => {
  const ctx = creatorSetup({"polisher-job":savedWishlist()}, "developer", false,
    [{httpStatus:404,error:"Comparison expired"}]);
  ctx.ready(); await settle();
  assert.equal(ctx.calls.filter(call => ["/welcome.json", "/api/jobs"].includes(call.path)).length, 0);
  assert.equal(ctx.get("status-badge").textContent, "COMPARISON EXPIRED");
  assert.equal(ctx.run("lastRequest.identifier"), "76561198000000000");
  assert.equal(ctx.run("comparisonCoordinator.busy"), false);
});

test("malformed saved wishlist state does not prevent the fresh example", async () => {
  for (const saved of ["{", JSON.stringify({id:"bad",token:"bad"})]) {
    const ctx = creatorSetup({"polisher-job":saved});
    ctx.ready(); await settle();
    assert.equal(ctx.calls.filter(call => call.path === "/welcome.json").length, 1);
  }
});

test("typing a profile dismisses a queued example even if the input is later cleared", async () => {
  const ctx = creatorSetup();
  ctx.run('comparisonCoordinator.setBusy("developer", true)');
  ctx.ready(); await settle();
  ctx.get("identifier").value = "76561198000000000";
  ctx.get("identifier").listeners.input(); ctx.get("identifier").value = "";
  ctx.run('comparisonCoordinator.setBusy("developer", false)'); await settle();
  assert.equal(ctx.calls.length, 0);
});

test("a user comparison submitted before startup finishes cannot be replaced by the example", async () => {
  assert.match(pageHtml, /<script\b[^>]*\ssrc=["']\/games\.js["']/);
  const ctx = creatorSetup();
  ctx.run(fs.readFileSync("web/games.js", "utf8"));
  const profile = "76561198000000000";
  chooseCurrencies(ctx, "pl", ["us"]);
  ctx.snapshots.push(wishlistSnapshot("complete", {profile, home:"pl", regions:["us"]}));
  ctx.get("identifier").value = profile;
  ctx.get("wishlist-order").value = "discount";
  ctx.get("compare-form").listeners.submit({preventDefault(){}});
  ctx.ready(); await settle();
  assert.deepEqual(ctx.calls.filter(call => call.path === "/api/jobs").map(call => call.body), [
    {identifier:profile, home:"pl", regions:["us"], order:"discount", offer_basis:"game"}
  ]);
  assert.equal(ctx.get("results-title").textContent, "Your price comparison");
});

test("hidden saved catalog work reconnects before the example and releases it on completion", async () => {
  let release;
  const registryWait = new Promise(resolve => { release = resolve; });
  const saved = {home:"pl",regions:["us"],request:{mode:"products"},
    job:{id:"c".repeat(32),token:"d".repeat(43)},catalogs:[],results:[]};
  const ctx = creatorSetup({"polisher-developer-job":JSON.stringify(saved)}, "developer", false, [], false, registryWait);
  ctx.ready(); await settle();
  assert.equal(ctx.calls.filter(call => ["/welcome.json", "/api/jobs"].includes(call.path)).length, 0);
  assert.equal(ctx.get("analyze").disabled, true);
  ctx.snapshots.push({state:"running",message:"Checking catalog",items:[],rates:[],warnings:[]});
  release(); await settle();
  assert.equal(ctx.calls.filter(call => call.path.startsWith("/api/jobs/")).length, 1);
  assert.equal(ctx.calls.filter(call => ["/welcome.json", "/api/jobs"].includes(call.path)).length, 0);
  ctx.snapshots.push({state:"complete",message:"Done",items:[],rates:[],warnings:[]});
  [...ctx.timers.values()][0](); await settle();
  assert.equal(ctx.calls.filter(call => call.path === "/welcome.json").length, 1);
  assert.equal(ctx.run("comparisonCoordinator.busy"), false);
});

test("a restored active catalog keeps the example pending until the wishlist is opened", async () => {
  const ctx = creatorSetup({"polisher-active-tab":"publisher"});
  ctx.ready(); await settle();
  assert.equal(ctx.calls.filter(call => call.path === "/api/creator-jobs").length, 1);
  assert.equal(ctx.calls.filter(call => ["/welcome.json", "/api/jobs"].includes(call.path)).length, 0);
  ctx.get("wishlist-tab").listeners.click(); await settle();
  assert.equal(ctx.calls.filter(call => call.path === "/welcome.json").length, 1);
});

test("queued catalog auto-loading is cancelled when leaving the catalog tab", async () => {
  const ctx = creatorSetup();
  ctx.run("setBusy(true)");
  ctx.get("creators-tab").listeners.click(); await settle();
  ctx.get("wishlist-tab").listeners.click();
  ctx.run("setBusy(false)"); await settle();
  assert.equal(ctx.calls.filter(call => call.path === "/api/creator-jobs").length, 0);
});

test("completed wishlist status accompanies the checked count and restores progress for other states", async () => {
  const ctx = creatorSetup();
  ctx.ready(); await settle();
  assert.equal(ctx.get("count-total").textContent, 7);
  assert.equal(ctx.get("count-completion").hidden, false);
  assert.equal(ctx.get("progress-area").hidden, true);
  for (const state of ["RUNNING", "PARTIAL", "FAILED", "CANCELLED", "COMPARISON EXPIRED", "UPDATING CURRENCIES"]) {
    ctx.run(`status(${JSON.stringify(state)}, ${state === "RUNNING" || state === "UPDATING CURRENCIES"})`);
    assert.equal(ctx.get("count-completion").hidden, true, state);
    assert.equal(ctx.get("progress-area").hidden, false, state);
    assert.equal(ctx.get("status-badge").textContent, state);
  }
  ctx.run('status("COMPLETE")');
  assert.equal(ctx.get("count-completion").hidden, false);
  assert.equal(ctx.get("progress-area").hidden, true);
});

test("failed example loading keeps the form available and retry only reloads the snapshot", async () => {
  const ctx = creatorSetup();
  ctx.run('const savedFetch = fetch; fetch = async () => { throw new Error("Offline"); }');
  ctx.ready(); await settle();
  assert.equal(ctx.get("retry").hidden, false);
  assert.equal(ctx.get("analyze").disabled, false);
  assert.equal(ctx.run("comparisonCoordinator.busy"), false);
  ctx.run('fetch = savedFetch; comparisonCoordinator.wake()'); await settle();
  assert.equal(ctx.calls.length, 0);
  ctx.get("retry").listeners.click(); await settle();
  assert.deepEqual(ctx.calls.map(call => call.path), ["/welcome.json"]);
  assert.equal(ctx.get("status-badge").textContent, "COMPLETE");
});

test("duplicate starts cannot clear results or replace an active wishlist", async () => {
  const ctx = await loadedWishlist(wishlistSnapshot("running"));
  await ctx.run('start({identifier:"76561198000000000",home:"pl",regions:["us"]})');
  assert.equal(ctx.calls.filter(call => call.path === "/api/jobs").length, 1);
  assert.equal(ctx.run("lastRequest.identifier"), "example");
  assert.equal(ctx.run("items[0].name"), "Example game");
});

test("cancelling a live example releases the worker without restarting it", async () => {
  const ctx = await loadedWishlist(wishlistSnapshot("running"));
  await ctx.get("cancel").listeners.click();
  ctx.snapshots.push(wishlistSnapshot("cancelled", {items:[]}));
  [...ctx.timers.values()][0](); await settle();
  assert.equal(ctx.run("comparisonCoordinator.busy"), false);
  assert.equal(ctx.get("status-badge").textContent, "CANCELLED");
  assert.equal(ctx.get("retry").hidden, false);
  assert.equal(ctx.calls.filter(call => call.path === "/api/jobs").length, 1);
  assert.equal(ctx.calls.filter(call => call.path.endsWith("/cancel")).length, 1);
  ctx.snapshots.push(wishlistSnapshot("complete", {profile:"76561198000000000"}));
  await ctx.run('start({identifier:"76561198000000000",home:"pl",regions:["us"]})'); await settle();
  assert.equal(ctx.run("lastRequest.identifier"), "76561198000000000");
});

test("automatic examples wait for an enabled restored library but ignore disabled library state", async () => {
  const saved = savedLibrary([], {state:"running",job:{id:"a".repeat(32),token:"b".repeat(43)}});
  for (const enabled of [true, false]) {
    const ctx = creatorSetup({"polisher-library-job":JSON.stringify(saved)}, "developer", true,
      enabled ? [librarySnapshot([], "running")] : [], enabled);
    ctx.ready(); await settle();
    assert.equal(ctx.calls.filter(call => call.path === "/welcome.json").length, enabled ? 0 : 1);
    if (enabled) {
      ctx.snapshots.push(librarySnapshot([]));
      [...ctx.timers.values()][0](); await settle();
      assert.equal(ctx.calls.filter(call => call.path === "/welcome.json").length, 1);
    } else assert.equal(ctx.storage.get("polisher-library-job"), JSON.stringify(saved));
  }
});

test("malformed hidden catalog storage does not block restoration of the active tab", async () => {
  const ctx = creatorSetup({"polisher-developer-job":"{", "polisher-active-tab":"publisher"});
  ctx.ready(); await settle();
  assert.equal(ctx.get("publishers-tab").attributes["aria-selected"], "true");
  assert.equal(ctx.calls.filter(call => call.path === "/api/creator-jobs").length, 1);
  assert.equal(ctx.calls.filter(call => call.path === "/api/jobs").length, 0);
});

test("unavailable session storage still permits automatic loading", async () => {
  const calls = [];
  const ctx = setup({}, {sessionStorage:{getItem(){throw new Error("Unavailable")},setItem(){throw new Error("Unavailable")},removeItem(){throw new Error("Unavailable")}},
    fetch:async path => { calls.push(path); return {ok:true,json:async () => JSON.parse(fs.readFileSync("web/welcome.json","utf8"))}; }});
  ctx.ready(); await settle();
  assert.deepEqual(calls, ["/welcome.json"]);
  assert.equal(ctx.get("status-badge").textContent, "COMPLETE");
});

test("default hides unavailable products while retaining technical failures", () => {
  const {get,run} = setup();
  run(`items = ${JSON.stringify([game("1","Zebra"), skipped("2","no_regional_price"), skipped("3","app_unavailable"), skipped("4","temporary_failure")])}; render();`);
  assert.deepEqual(get("rows").children.map(row => row.dataset.appId), ["1","4"]);
  assert.match(get("row-count").textContent, /2 unavailable hidden/);
  run('availability = "all"'); run("render()");
  assert.deepEqual(get("rows").children.map(row => row.dataset.appId), ["1","2","3","4"]);
});

test("new alphabetically earlier games append without replacing existing rows", () => {
  const {get,run} = setup(); const first = game("1","Zebra");
  run(`items = ${JSON.stringify([first])}; render();`);
  const row = get("rows").children[0], insertions = get("rows").insertions;
  run(`items = ${JSON.stringify([first])}; render();`);
  assert.equal(get("rows").children[0], row);
  assert.equal(get("rows").insertions, insertions);
  run(`items = ${JSON.stringify([first,game("2","Alpha")])}; render();`);
  assert.deepEqual(get("rows").children.map(row => row.dataset.appId), ["1","2"]);
  assert.equal(get("rows").children[0], row);
});

test("the Uncompared filter respects search and the visibility of unavailable games", () => {
  const {get,run} = setup();
  run(`items = ${JSON.stringify([game("1","Zebra"),skipped("missing","app_unavailable"),skipped("error","invalid_response")])}; filter = "skipped"; render();`);
  assert.deepEqual(get("rows").children.map(row => row.dataset.appId), ["error"]);
  run('availability = "all"'); get("search").value = "missing"; run("render();");
  assert.deepEqual(get("rows").children.map(row => row.dataset.appId), ["missing"]);
});

test("saved request restores profile attribution and retry context", () => {
  const {get,run} = setup();
  assert.equal(run('restoreRequest({request:{identifier:"https://steamcommunity.com/profiles/76561198000000000/",regions:["de"],order:"date_added"}})'), true);
  assert.match(get("identifier").value, /76561198000000000/);
  assert.doesNotMatch(get("profile-help").textContent, /76561198000000000/);
  run(`items = ${JSON.stringify([game("1","Loaded")])}; render();`);
  assert.equal(get("profile-help").textContent, "Loaded wishlist: https://steamcommunity.com/profiles/76561198000000000/");
  assert.equal(get("profile-attribution").hidden, true);
  get("identifier").value = "Portal";
  run('items.push({...items[0], app_id:"2", manually_added:true}); render();');
  assert.match(get("profile-help").textContent, /76561198000000000/);
  run('showProfile("selection")');
  assert.doesNotMatch(get("profile-help").textContent, /76561198000000000/);
  assert.equal(run('lastRequest.regions[0]'), "de");
  assert.equal(run('lastRequest.order'), "date_added");
  assert.equal(get("wishlist-order").value, "date_added");
  assert.equal(run('restoreRequest({request:{identifier:"bad",regions:["invalid"]}})'), false);
  assert.equal(run('restoreRequest({request:{identifier:"profile",regions:["de"],order:"random"}})'), false);
});

test("artwork loads lazily in a fixed slot and falls back without replacing the row", () => {
  const {get,run} = setup();
  run(`items = ${JSON.stringify([game("413150","Stardew Valley")])}; render();`);
  const row = get("rows").children[0];
  const frame = row.children[0].children[0].children[0].children[0].children[0];
  const gameTitle = row.children[0].children[0].children[1].children[0];
  const img = frame.children[1];
  assert.equal(frame.title, undefined);
  assert.equal(gameTitle.title, undefined);
  const tip = row.querySelector(".regional-identity");
  assert.equal(tip.attributes.role, "tooltip");
  assert.equal(tip.hidden, true);
  assert.equal(frame.parentElement.attributes["aria-describedby"], tip.id);
  assert.equal(gameTitle.parentElement.attributes["aria-describedby"], tip.id);
  assert.deepEqual(tip.querySelector(".regional-id-grid").children.map(el => el.textContent), ["413150", "Steam App ID"]);
  assert.equal(img.src, "https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/413150/header.jpg");
  assert.equal(img.loading, "lazy");
  assert.equal(img.referrerPolicy, "no-referrer");
  assert.equal(img.width, 120); assert.equal(img.height, 56);
  img.listeners.error();
  assert.equal(img.hidden, true);
  assert.equal(frame.children[0].textContent, "No artwork");
  run("render()");
  assert.equal(get("rows").children[0], row);
  assert.equal(run('gameArtwork("../bad").children.length'), 1);
});

test("wishlist rows show both compact credit lists beneath artwork without changing price columns", () => {
  const {get, run} = setup();
  const item = game("413150", "Stardew Valley");
  item.developers = ["First developer", "Second developer"];
  item.publishers = ['<script>unsafe text</script>', "Co-publisher"];
  run(`items = ${JSON.stringify([item])}; demoMode = true; render();`);
  const row = get("rows").children[0], title = row.children[0];
  assert.equal(row.children.length, 4);
  assert.equal(title.children[0].className, "game-name");
  const credits = title.children[1];
  assert.equal(credits.tagName, "small");
  assert.equal(credits.className, "catalog-credit wishlist-credits");
  assert.deepEqual(credits.children.map(child => [child.className, child.textContent]), [
    ["credit-label", "Developer: "], ["credit-names", "First developer, Second developer"],
    ["credit-label", "Publisher: "], ["credit-names", "<script>unsafe text</script>, Co-publisher"]
  ]);
  assert.equal(credits.children[3].children.length, 0); // Untrusted credits stay text.
  assert.match(row.children[1].className, /\bprice\b/);
  assert.match(row.children[3].className, /difference fair/);
  const csvBefore = run('buildCsv(false, "2026-10-13T11:00:00Z")');
  run('render(); sort = "name"; render(); sort = "arrival"; render();');
  assert.equal(get("rows").children[0], row);
  assert.equal(run('buildCsv(false, "2026-10-13T11:00:00Z")'), csvBefore);
  assert.equal(run(`comparisonRow(${JSON.stringify(item)}, "pl").querySelector(".wishlist-credits")`), null);
});

test("wishlist credits handle older, missing, skipped, and pending metadata and update when learned", () => {
  const {get, run} = setup();
  const old = game("1", "Old saved game"); delete old.developers; delete old.publishers;
  const missing = {...skipped("2", "temporary_failure"), developers:[], publishers:["Known publisher"]};
  const pending = {app_id:"3",name:"Pending game",pending:true};
  run(`items = ${JSON.stringify([old,missing,pending])}; render();`);
  const credits = row => { const spans = row.children[0].children[1].children; return [spans[0].textContent + spans[1].textContent, spans[2].textContent + spans[3].textContent]; };
  assert.deepEqual(get("rows").children.map(credits), [
    ["Developer: Unavailable", "Publisher: Unavailable"],
    ["Developer: Unavailable", "Publisher: Known publisher"],
    ["Developer: Loading…", "Publisher: Loading…"]
  ]);
  assert.equal(get("rows").children[1].children.length, 4);
  assert.match(get("rows").children[1].children[1].className, /pinned-home/);
  run('items[0].developers = ["Learned developer"]; items[0].publishers = ["Learned publisher"]; render();');
  assert.deepEqual(credits(get("rows").children[0]), ["Developer: Learned developer", "Publisher: Learned publisher"]);
  get("search").value = "old"; run("render();");
  assert.deepEqual(get("rows").children.map(row => row.dataset.appId), ["1"]);
});

test("price help opens the detailed methodology without starting a comparison", async () => {
  const ctx = await loadedWishlist();
  const button = ctx.get("retry-info"), popup = ctx.get("freshness-help");
  const requests = ctx.calls.length;
  button.getBoundingClientRect = () => ({left:200, width:32, top:100, bottom:132});
  popup.getBoundingClientRect = () => ({width:380, height:160});
  ctx.run("window.innerWidth = 1024; window.innerHeight = 768");
  button.listeners.click();
  assert.equal(popup.hidden, false);
  assert.match(pageHtml, /id="freshness-link" href="#price-freshness"/);
  ctx.get("freshness-link").listeners.click();
  assert.equal(ctx.get("price-freshness").open, true);
  assert.equal(popup.hidden, true);
  assert.equal(ctx.calls.length, requests);
  button.listeners.click();
  ctx.run("setBusy(true)");
  assert.equal(popup.hidden, true);
  assert.equal(button.hidden, true);
});

test("wishlist recheck is reserved for successful comparisons, including restored results", async () => {
  assert.match(pageHtml, /<button\b[^>]*\sid=["']retry["']/);
  for (const state of ["complete", "partial", "failed", "cancelled"]) {
    const ctx = await loadedWishlist(wishlistSnapshot(state));
    const label = state === "complete" ? "Recheck prices ↻" : "Retry comparison ↻";
    assert.equal(ctx.get("retry").textContent, label, state);
    assert.equal(ctx.get("retry-info").hidden, state !== "complete", state);
    if (state === "complete" || state === "partial") {
      const restored = creatorSetup(Object.fromEntries(ctx.storage)); await settle();
      assert.equal(restored.get("retry").textContent, label, state);
      assert.equal(restored.get("retry-info").hidden, state !== "complete", state);
    }
  }
});

test("wishlist switch preserves rows, rates, view and CSV while pending, then publishes one snapshot", async () => {
  const ctx = await loadedWishlist();
  ctx.get("search").value = "game"; ctx.run('availability = "all"');
  ctx.run('sort = "name"; direction = -1; render();');
  const row = ctx.get("rows").children[0], csv = ctx.run('buildCsv(false,"fixed")');
  chooseCurrencies(ctx,"gb",["us"]);
  ctx.snapshots.push(switchedWishlist("running",{items:[]}));
  ctx.get("update-currencies").listeners.click(); await settle();
  assert.equal(ctx.get("rows").children[0],row);
  assert.equal(ctx.run('buildCsv(false,"fixed")'),csv);
  assert.equal(ctx.run("resultHome"),"pl");
  assert.equal(ctx.run("currentRates.length"),0);
  assert.equal(ctx.radios.every(el => el.disabled),true);
  const submission = ctx.calls.find(c => c.path.endsWith("/currencies"));
  assert.deepEqual(submission.body,{home:"gb",regions:["us"]});
  assert.equal(submission.authorization,"Bearer " + "b".repeat(43));
  assert.match(ctx.get("progress-label").textContent,/GBP against USD/);
  ctx.snapshots.push(switchedWishlist()); await ctx.run("pollWishlistCurrencies()");
  assert.equal(ctx.run("resultHome"),"gb");
  assert.equal(ctx.run("currentRates[0].currency"),"GBP");
  assert.equal(ctx.get("search").value,"game");
  assert.equal(ctx.run("availability"),"all");
  assert.equal(ctx.run("sort + direction"),"name-1");
  assert.equal(ctx.run("job.id"),"u".repeat(32));
  assert.equal(parseCsv(ctx.run("buildCsv(false)")).rows[0].baseline_currency,"GBP");
  assert.equal(ctx.calls.filter(c => c.path === "/api/jobs").length,1);
});

for (const state of ["failed","cancelled"]) test(`wishlist ${state} update retains source credentials and retries the currency endpoint`, async () => {
  const ctx = await loadedWishlist(); chooseCurrencies(ctx,"gb",["us"]);
  ctx.snapshots.push(switchedWishlist(state));
  ctx.get("update-currencies").listeners.click(); await settle();
  assert.equal(ctx.run("resultHome"),"pl");
  assert.equal(ctx.run("job.id"),"a".repeat(32));
  assert.match(ctx.get("notice").textContent,/unchanged/);
  assert.equal(ctx.run("comparisonCoordinator.busy"),false);
  chooseCurrencies(ctx,"no",["de"]); // Retry uses the failed request, not later sidebar edits.
  ctx.snapshots.push(switchedWishlist());
  ctx.get("retry").listeners.click(); await settle();
  assert.deepEqual(ctx.calls.filter(c => c.path.endsWith("/currencies")).at(-1).body,{home:"gb",regions:["us"]});
  assert.equal(ctx.run("resultHome"),"gb");
});

for (const status of [429,403]) test(`wishlist submission ${status} preserves results and explains the next action`, async () => {
  const ctx = await loadedWishlist(); chooseCurrencies(ctx,"gb",["us"]);
  ctx.submissions.push({httpStatus:status,error:"Could not update"});
  ctx.get("update-currencies").listeners.click(); await settle();
  assert.equal(ctx.run("items[0].name"),"Example game");
  assert.equal(ctx.run("comparisonCoordinator.busy"),false);
  assert.match(ctx.get("notice").textContent,/unchanged.*Retry/);
  assert.equal(ctx.get("update-currencies").disabled,false);
  assert.equal(ctx.calls.filter(c => c.path === "/api/jobs").length,1);
});

function restoredWishlist(identifier = "example", expired = false, extra = {}) {
  const request = {identifier, home:"pl", regions:["us","de"], order:"name"};
  const displayed = {request, data:wishlistSnapshot("complete",{profile:identifier})};
  const saved = {id:"w".repeat(32),token:"t".repeat(43),request,displayed,expired,...extra};
  return creatorSetup({"polisher-job":JSON.stringify(saved)});
}

test("restoring a completed example shows completion and preserves its snapshot when reopening setup", async () => {
  const ctx = restoredWishlist("example", true); await settle();
  assert.equal(ctx.run("comparisonCoordinator.active"), false);
  assert.equal(ctx.get("count-completion").hidden, false);
  assert.equal(ctx.get("progress-area").hidden, true);
  assert.equal(ctx.get("currency-panel-body").hidden, true);
  assert.equal(ctx.get("currency-panel-toggle").attributes["aria-expanded"], "false");
  assert.equal(ctx.calls.length, 0);
  const csv = ctx.run('buildCsv(false,"fixed")');
  ctx.get("currency-panel-toggle").listeners.click();
  ctx.run("refreshCurrencyAction(); updateSelections()");
  assert.equal(ctx.get("currency-panel-body").hidden, false);
  assert.equal(ctx.run('buildCsv(false,"fixed")'), csv);
});

for (const identifier of ["example","76561198000000000"]) test(`expired restored ${identifier === "example" ? "example" : "wishlist"} recreates on currency update without discarding the snapshot`, async () => {
  const ctx = restoredWishlist(identifier); await settle();
  const row = ctx.get("rows").children[0], csv = ctx.run('buildCsv(false,"fixed")');
  chooseCurrencies(ctx,"pl",["gb"]);
  ctx.submissions.push({httpStatus:404,error:"Expired"});
  ctx.snapshots.push(wishlistSnapshot("running",{items:[]}));
  ctx.get("update-currencies").listeners.click(); await settle();
  const starts = ctx.calls.filter(c=>c.path==="/api/jobs");
  assert.equal(starts.length,1);
  assert.deepEqual(starts[0].body,{identifier,home:"pl",regions:["gb"],order:"name"});
  assert.equal(starts[0].authorization,undefined);
  assert.equal(ctx.calls.filter(c=>c.path.endsWith("/currencies")).length,1);
  assert.equal(ctx.get("rows").children[0],row);
  assert.equal(ctx.run('buildCsv(false,"fixed")'),csv);
  assert.equal(ctx.run("comparisonCoordinator.busy"),true);
  assert.match(ctx.get("currency-update-help").textContent,/reload this saved comparison/);
  ctx.snapshots.push(wishlistSnapshot("complete",{regions:["gb"]}));
  await ctx.run("pollWishlistCurrencies()");
  assert.equal(ctx.run("wishlistExpired"),false);
  assert.equal(ctx.run("job.id"),"a".repeat(32));
  assert.deepEqual(JSON.parse(ctx.storage.get("polisher-job")).request.regions,["gb"]);
});

test("known-expired snapshots still allow currency updates after refresh and recover retry selections", async () => {
  const ctx = restoredWishlist("example",true,{retryCurrency:{home:"pl",regions:["gb"]}}); await settle();
  chooseCurrencies(ctx,"pl",["gb"]);
  assert.equal(ctx.get("update-currencies").disabled,false);
  ctx.submissions.push({httpStatus:429,error:"Busy"});
  ctx.get("update-currencies").listeners.click(); await settle();
  assert.equal(ctx.calls.filter(c=>c.path.endsWith("/currencies")).length,0);
  assert.equal(ctx.run("items[0].name"),"Example game");
  assert.match(ctx.get("notice").textContent,/unchanged.*Retry/);
  const restored = creatorSetup(Object.fromEntries(ctx.storage)); await settle();
  assert.equal(restored.get("retry").textContent, "Retry currency update ↻");
  chooseCurrencies(restored,"no",["de"]);
  restored.snapshots.push(wishlistSnapshot());
  restored.get("retry").listeners.click(); await settle();
  assert.deepEqual(restored.calls.find(c=>c.path==="/api/jobs").body,{identifier:"example",home:"pl",regions:["gb"],order:"name"});
  assert.equal(restored.run("wishlistExpired"),false);
  assert.equal(restored.get("retry").textContent, "Recheck prices ↻");
});

test("recreated currency comparisons reconnect after refresh and cancel their own job", async () => {
  const ctx = restoredWishlist("example",true); await settle();
  chooseCurrencies(ctx,"pl",["gb"]);
  ctx.snapshots.push(wishlistSnapshot("running",{items:[]}));
  ctx.get("update-currencies").listeners.click(); await settle();
  const restored = creatorSetup(Object.fromEntries(ctx.storage),"developer",false,[wishlistSnapshot("running",{items:[]})]); await settle();
  assert.equal(restored.calls.some(c=>c.path==="/api/jobs"||c.path.endsWith("/currencies")),false);
  await restored.get("cancel").listeners.click();
  assert.equal(restored.calls.find(c=>c.path.endsWith("/cancel")).path,`/api/jobs/${"a".repeat(32)}/cancel`);
  restored.snapshots.push(wishlistSnapshot("cancelled")); await restored.run("pollWishlistCurrencies()");
  assert.equal(restored.run("items[0].name"),"Example game");
  assert.equal(restored.run("wishlistExpired"),true);
  assert.equal(restored.run("comparisonCoordinator.busy"),false);
});

test("wishlist cancellation targets the pending job and expired pending work can retry the source", async () => {
  const ctx = await loadedWishlist(); chooseCurrencies(ctx,"gb",["us"]);
  ctx.snapshots.push(switchedWishlist("running",{items:[]}));
  ctx.get("update-currencies").listeners.click(); await settle();
  await ctx.get("cancel").listeners.click();
  const cancel = ctx.calls.find(c => c.path.endsWith("/cancel"));
  assert.equal(cancel.path,`/api/jobs/${"u".repeat(32)}/cancel`);
  assert.equal(cancel.authorization,"Bearer " + "v".repeat(43));
  ctx.snapshots.push({httpStatus:404,error:"Expired"}); await ctx.run("pollWishlistCurrencies()");
  assert.equal(ctx.run("resultHome"),"pl");
  assert.match(ctx.get("notice").textContent,/update expired/);
  ctx.snapshots.push(switchedWishlist()); ctx.get("retry").listeners.click(); await settle();
  assert.equal(ctx.run("resultHome"),"gb");
});

test("wishlist reload restores displayed view and reconnects pending currencies independently", async () => {
  const ctx = await loadedWishlist();
  ctx.get("search").value = "game"; ctx.run('filter = "fair"; discountFilter = "same"; sort = "home"; direction = -1; render();');
  chooseCurrencies(ctx,"gb",["us"]); ctx.snapshots.push(switchedWishlist("running",{items:[]}));
  ctx.get("update-currencies").listeners.click(); await settle();
  const restored = creatorSetup(Object.fromEntries(ctx.storage),"developer",false,[switchedWishlist("running",{items:[]})]);
  await settle();
  assert.equal(restored.run("resultHome"),"pl");
  assert.equal(restored.get("search").value,"game");
  assert.equal(restored.run("discountFilter"),"same");
  assert.equal(restored.run("filter + sort + direction"),"fairhome-1");
  assert.equal(restored.run("selectedHome()"),"gb");
  assert.equal(restored.run("comparisonCoordinator.busy"),true);
  assert.equal(restored.calls.some(c => c.path === "/api/jobs" || c.path.endsWith("/currencies")),false);
  restored.snapshots.push(switchedWishlist("partial",{items:[skipped("1","request_failed")]}));
  await restored.run("pollWishlistCurrencies()");
  assert.equal(restored.run("resultHome"),"gb");
  assert.equal(restored.run("items[0].skipped.category"),"request_failed");
  assert.match(restored.get("notice").textContent,/Some games/);
  const completed = creatorSetup(Object.fromEntries(restored.storage)); await settle();
  assert.equal(completed.run("resultHome"),"gb");
  assert.equal(completed.calls.length,0);
});

test("wishlist currency update locks other tabs and survives unavailable session storage", async () => {
  const ctx = await loadedWishlist();
  ctx.run('sessionStorage.setItem = () => {throw new Error("Full");}');
  chooseCurrencies(ctx,"gb",["us"]); ctx.snapshots.push(switchedWishlist("running",{items:[]}));
  ctx.get("update-currencies").listeners.click(); await settle();
  ctx.get("creators-tab").listeners.click(); await settle();
  assert.equal(ctx.get("creators-refresh").disabled,true);
  assert.equal(ctx.calls.filter(c => c.path === "/api/creator-jobs").length,0);
  ctx.snapshots.push(switchedWishlist()); await ctx.run("pollWishlistCurrencies()"); await settle();
  assert.equal(ctx.calls.filter(c => c.path === "/api/creator-jobs").length,1);
});

test("wishlist price buttons combine with discounts and pause them for uncompared games", () => {
  const {run,get} = setup();
  const fair = game("1","Fair"), expensive = game("2","Pricier");
  for (const item of [fair, expensive]) {
    item.comparison.home_price.discount_percent = 0;
    item.comparison.alternatives[0].discount_percent = item === fair ? 0 : 25;
  }
  expensive.comparison.is_fair = false;
  run(`items = ${JSON.stringify([fair,expensive,skipped("3","request_failed")])}; render();`);
  function select(key) {
    run(`setWishlistFilter("${key}"); render();`);
    return get("rows").children.map(row => row.dataset.appId);
  }
  assert.deepEqual(select("same"), ["1"]);
  assert.equal(get("count-skipped").textContent, 1);
  assert.deepEqual(select("skipped"), ["3"]);
  assert.deepEqual(select("expensive"), []);
  assert.equal(get("count-discounts").textContent, 1);
  assert.deepEqual(select("discounts"), ["2"]);
  assert.deepEqual(select("fair"), []);
  assert.deepEqual(select("any"), ["1"]);
});

test("availability counts manual and wishlist games alike and keeps request failures separate", () => {
  const {run,get} = setup();
  const manual = {...skipped("4","no_regional_price"), manually_added:true};
  run(`items=${JSON.stringify([game("1","Game"),skipped("2","app_unavailable"),skipped("3","request_failed"),manual])}; render();`);
  const visible = () => get("rows").children.map(row => row.dataset.appId);
  assert.deepEqual(visible(), ["1","3"]);
  assert.equal(get("products-all").textContent, 4);
  assert.equal(get("products-hide").textContent, 2);
  assert.equal(get("products-only").textContent, 2);
  run('availability="only"; render()');
  assert.deepEqual(visible(), ["2","4"]);
  run('availability="all"; render()');
  assert.equal(visible().length, 4);
});
