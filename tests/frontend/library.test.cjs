const assert = require("node:assert/strict");
const {test} = require("node:test");
const { game, skipped, librarySnapshot, savedLibrary } = require("./helpers/fixtures.cjs");
const { settle, creatorSetup } = require("./helpers/setup.cjs");

test("four-tab keyboard navigation places library after wishlist and wraps with Home and End", async () => {
  const ctx = creatorSetup({}, "developer", true);
  ctx.get("wishlist-tab").listeners.keydown({key:"ArrowLeft",preventDefault(){}}); await settle();
  assert.equal(ctx.get("publishers-tab").attributes["aria-selected"],"true");
  assert.equal(ctx.get("publishers-tab").focused,true);
  ctx.get("publishers-tab").listeners.keydown({key:"Home",preventDefault(){}});
  assert.equal(ctx.get("wishlist-tab").attributes["aria-selected"],"true");
  ctx.get("wishlist-tab").listeners.keydown({key:"ArrowRight",preventDefault(){}}); await settle();
  assert.equal(ctx.get("library-tab").attributes["aria-selected"],"true");
  assert.equal(ctx.get("library-tab").focused,true);
  assert.equal(ctx.get("library-panel").hidden,false);
  assert.equal(ctx.get("library-compare-form").hidden,false);
  assert.equal(ctx.get("compare-form").hidden,true);
  ctx.get("library-tab").listeners.keydown({key:"ArrowRight",preventDefault(){}}); await settle();
  assert.equal(ctx.get("creators-tab").attributes["aria-selected"],"true");
  ctx.get("creators-tab").listeners.keydown({key:"End",preventDefault(){}}); await settle();
  assert.equal(ctx.get("publishers-tab").attributes["aria-selected"],"true");
});

test("deferred library remains hidden and dormant even with a saved active library job", async () => {
  const saved = JSON.stringify(savedLibrary([game("1","Saved library")], {
    state:"running",job:{id:"a".repeat(32),token:"b".repeat(43)},
    request:{identifier:"76561198000000000",home:"gb",regions:["us"],order:"name"}}));
  const ctx = creatorSetup({"polisher-library-job":saved,"polisher-active-tab":"library"},"developer",true,[],false);
  await settle();
  assert.equal(ctx.get("library-tab").hidden,true);
  assert.equal(ctx.get("library-panel").hidden,true);
  assert.equal(ctx.get("library-compare-form").hidden,true);
  assert.equal(ctx.get("wishlist-panel").hidden,false);
  assert.equal(ctx.get("compare-form").hidden,false);
  assert.equal(ctx.get("wishlist-tab").attributes["aria-selected"],"true");
  assert.equal(ctx.run("window.libraryPane"),undefined);
  assert.equal(ctx.calls.length,0);
  assert.equal(ctx.timers.size,0);
  assert.equal(ctx.storage.get("polisher-library-job"),saved);
  assert.equal(ctx.radios.find(el => el.checked).value,"pl");
  assert.equal(ctx.get("analyze").disabled,false);
});

test("default keyboard navigation skips the hidden library and preserves three visible tabs", async () => {
  const ctx = creatorSetup();
  ctx.get("wishlist-tab").listeners.keydown({key:"ArrowRight",preventDefault(){}}); await settle();
  assert.equal(ctx.get("creators-tab").attributes["aria-selected"],"true");
  assert.equal(ctx.get("creators-tab").focused,true);
  assert.equal(ctx.get("library-tab").listeners,undefined);
  ctx.get("creators-tab").listeners.keydown({key:"End",preventDefault(){}}); await settle();
  assert.equal(ctx.get("publishers-tab").attributes["aria-selected"],"true");
  ctx.get("publishers-tab").listeners.keydown({key:"ArrowRight",preventDefault(){}});
  assert.equal(ctx.get("wishlist-tab").attributes["aria-selected"],"true");
  ctx.get("wishlist-tab").listeners.keydown({key:"ArrowLeft",preventDefault(){}});
  assert.equal(ctx.get("publishers-tab").attributes["aria-selected"],"true");
  ctx.get("publishers-tab").listeners.keydown({key:"Home",preventDefault(){}});
  assert.equal(ctx.get("wishlist-tab").attributes["aria-selected"],"true");
});

test("owned library submits independently and uses wishlist row credits and price columns", async () => {
  const ctx = creatorSetup({}, "developer", true);
  ctx.run(`items = ${JSON.stringify([game("99","Wishlist")])}; resultHome = "gb";`);
  ctx.get("library-tab").listeners.click();
  ctx.get("library-identifier").value = "76561198000000000";
  ctx.snapshots.push(librarySnapshot([game("1","Library")], "running"));
  ctx.get("library-compare-form").listeners.submit({preventDefault(){}}); await settle();
  assert.equal(ctx.calls.find(call => call.path === "/api/library-jobs").body.order,"name");
  assert.equal(ctx.get("library-rows").children[0].children.length,4);
  assert.equal(ctx.get("library-rows").children[0].children[0].children[1].children[1].textContent,"Test developer");
  assert.equal(ctx.run("items[0].app_id"),"99");
  assert.equal(ctx.run("resultHome"),"gb");
  assert.equal(ctx.run("window.libraryPane.busy"),true);
  assert.ok(ctx.radios.every(el => el.disabled));
  ctx.get("wishlist-tab").listeners.click();
  assert.equal(ctx.get("analyze").disabled,true);
  ctx.get("library-tab").listeners.click();
  await ctx.get("library-cancel").listeners.click();
  assert.ok(ctx.calls.some(call => call.path.endsWith("/cancel")));
  assert.equal(ctx.get("library-cancel").disabled,true);
});

test("library results restore with independent filters, sorting, rows, and opt-in attribution", async () => {
  const data = [game("1","Zebra"),game("2","Alpha"),skipped("3","app_unavailable"),skipped("4","request_failure")];
  const ctx = creatorSetup({"polisher-active-tab":"library", "polisher-library-job":JSON.stringify(savedLibrary(data))}, "developer", true);
  assert.equal(ctx.get("library-tab").attributes["aria-selected"],"true");
  assert.equal(ctx.get("library-identifier").value,"76561198000000000");
  assert.deepEqual(ctx.get("library-rows").children.map(row => row.dataset.appId),["1","2","4"]);
  const retained = ctx.get("library-rows").children[0];
  ctx.librarySorts[0].listeners.click();
  assert.deepEqual(ctx.get("library-rows").children.map(row => row.dataset.appId),["4","2","1"]);
  ctx.librarySorts[0].listeners.click();
  assert.deepEqual(ctx.get("library-rows").children.map(row => row.dataset.appId),["1","2","4"]);
  ctx.librarySorts[0].listeners.click();
  assert.equal(ctx.get("library-rows").children[0],retained);
  ctx.libraryFilters.at(-1).listeners.click();
  assert.deepEqual(ctx.get("library-rows").children.map(row => row.dataset.appId),["4"]);
  ctx.get("library-show-unavailable").checked = true; ctx.get("library-show-unavailable").listeners.change();
  assert.deepEqual(ctx.get("library-rows").children.map(row => row.dataset.appId),["3","4"]);
  ctx.get("library-search").value = "3"; ctx.get("library-search").listeners.input();
  assert.deepEqual(ctx.get("library-rows").children.map(row => row.dataset.appId),["3"]);
  assert.equal(ctx.calls.length,0);
  assert.equal(JSON.parse(ctx.storage.get("polisher-library-job")).filter,"skipped");
  assert.equal(ctx.get("library-export-owner").checked,false);
});

test("running library restoration reconnects once and locks catalog auto-start and wishlist", async () => {
  const saved = savedLibrary([], {state:"running",job:{id:"a".repeat(32),token:"b".repeat(43)}});
  const ctx = creatorSetup({"polisher-library-job":JSON.stringify(saved)}, "developer", true,
    [librarySnapshot([game("1","First")],"running")]);
  assert.equal(ctx.run("window.libraryPane.busy"),true);
  assert.equal(ctx.get("analyze").disabled,true);
  ctx.get("creators-tab").listeners.click(); await settle();
  assert.equal(ctx.run("window.libraryPane.busy"),true);
  assert.equal(ctx.calls.filter(call => /^\/api\/jobs\//.test(call.path)).length,1);
  assert.equal(ctx.calls.filter(call => call.path === "/api/library-jobs").length,0);
  assert.equal(ctx.calls.filter(call => call.path === "/api/creator-jobs").length,0);
});

test("library job prevents catalog starts until its completion and cancellation stays on owning tab", async () => {
  const ctx = creatorSetup({}, "developer", true);
  ctx.get("library-identifier").value = "76561198000000000";
  ctx.snapshots.push(librarySnapshot([],"running"));
  ctx.get("library-compare-form").listeners.submit({preventDefault(){}}); await settle();
  ctx.get("creators-tab").listeners.click(); await settle();
  assert.equal(ctx.calls.some(call => call.path === "/api/creator-jobs"),false);
  assert.equal(ctx.get("creators-refresh").disabled,true);
  assert.equal(ctx.get("creators-cancel").hidden,true);
  ctx.get("library-tab").listeners.click();
  assert.equal(ctx.get("library-cancel").hidden,false);
});

test("library handles empty and missing credentials and releases shared locks", async () => {
  for (const snapshot of [librarySnapshot([]),librarySnapshot([],"failed",{error:"Set STEAM_WEB_API_KEY."})]) {
    const ctx = creatorSetup({}, "developer", true);
    ctx.get("library-identifier").value = "76561198000000000";
    ctx.snapshots.push(snapshot);
    ctx.get("library-compare-form").listeners.submit({preventDefault(){}}); await settle();
    assert.equal(ctx.run("window.libraryPane.busy"),false);
    assert.equal(ctx.get("library-export-csv").disabled,true);
    assert.equal(ctx.get("library-retry").hidden,false);
    assert.equal(JSON.parse(ctx.storage.get("polisher-library-job")).job,null);
    assert.equal(ctx.get("library-notice").hidden,!snapshot.error);
  }
});

test("expired library reconnect retains checked results and clears only its access token", async () => {
  const saved = savedLibrary([game("1","Saved game")],{state:"running",job:{id:"a".repeat(32),token:"b".repeat(43)}});
  const ctx = creatorSetup({"polisher-library-job":JSON.stringify(saved)},"developer",true,[{httpStatus:404,error:"This comparison has expired."}]);
  ctx.run(`items = ${JSON.stringify([game("99","Wishlist")])}`);
  await settle();
  assert.equal(ctx.run("window.libraryPane.busy"),false);
  assert.equal(ctx.get("library-rows").children.length,1);
  assert.equal(ctx.get("library-status-badge").textContent,"COMPARISON EXPIRED");
  assert.equal(ctx.get("library-retry").hidden,false);
  assert.equal(JSON.parse(ctx.storage.get("polisher-library-job")).job,null);
  assert.equal(ctx.run("items[0].app_id"),"99");
});

test("active restored library restores its currencies and prevents wishlist rates overwriting it", async () => {
  const saved = savedLibrary([game("1","Saved game")],{request:{identifier:"76561198000000000",home:"gb",regions:["us"],order:"steam"},home:"gb",
    rates:[{currency:"GBP",rate_to_pln:5,cache_status:"cache"}]});
  const ctx = creatorSetup({"polisher-library-job":JSON.stringify(saved),"polisher-active-tab":"library"},"developer",true);
  assert.equal(ctx.radios.find(el => el.checked).value,"gb");
  assert.deepEqual(ctx.regions.filter(el => el.checked).map(el => el.value),["us"]);
  assert.equal(ctx.get("library-wishlist-order").value,"steam");
  assert.equal(ctx.get("library-home-heading").textContent,"PRICE IN UNITED KINGDOM");
  ctx.run("showRates([{currency:'USD',rate_to_pln:4,cache_status:'live'}])");
  assert.equal(ctx.get("rates").children[0].children[1].textContent,"5.00 PLN");
});
