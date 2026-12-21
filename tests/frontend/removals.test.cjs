const assert = require("node:assert/strict");
const {test} = require("node:test");
const { findRemovalButton, findCatalogRemoveButton } = require("./helpers/dom.cjs");
const { game, parseCsv, wishlistSnapshot, savedCatalogPair } = require("./helpers/fixtures.cjs");
const { settle, creatorSetup, removalWishlist, expireRemoval, fireCatalogTimer } = require("./helpers/setup.cjs");

for (const kind of ["developer", "publisher"]) test(`${kind} catalog removal preserves shared titles, omits private group rows from storage/CSV and supports Undo`, async () => {
  const ctx = creatorSetup({[`polisher-${kind}-job`]:JSON.stringify(savedCatalogPair(kind))}, kind);
  ctx.get("creators-tab").listeners.click(); await settle();
  const first = ctx.group(), button = findCatalogRemoveButton(first);
  assert.match(button.attributes["aria-label"], new RegExp(`Remove Studio ${kind} catalog`));
  button.listeners.click({detail:0});
  assert.equal(ctx.get("creator-query").focused, true);
  assert.equal(ctx.get("creator-groups").children.length, 1);
  assert.deepEqual(ctx.body().children.map(row => row.dataset.appId), ["1","3"]);
  const saved = JSON.parse(ctx.storage.get(`polisher-${kind}-job`));
  assert.deepEqual(saved.results.map(item => item.app_id), ["1","3"]);
  assert.deepEqual(saved.catalogs.map(group => group.id), [kind+'-'+'f'.repeat(24)]);
  assert.deepEqual(saved.removedCatalogs, ["studio"]);
  assert.ok(!JSON.stringify(saved).includes('"Exclusive"'));
  const notice = ctx.get("removal-notices").children[0];
  assert.equal(notice.children[0].children[0].textContent, "Studio");
  assert.doesNotMatch(notice.children[0].children[1].textContent, /App ID/);
  ctx.run('downloadCsv = contents => {window.catalogCsvContents = contents;}'); ctx.get("creators-export").listeners.click();
  assert.ok(parseCsv(ctx.run("window.catalogCsvContents")).rows.every(row => row.catalog_id !== "studio" && row.game_id !== "2"));
  notice.children[1].listeners.click();
  assert.equal(ctx.group(), first);
  assert.deepEqual(ctx.body().children.map(row => row.dataset.appId), ["1","2"]);
  assert.equal(ctx.calls.filter(call => call.path.endsWith("/remove-catalogs")).length, 0);
});

for (const kind of ["developer", "publisher"]) test(`${kind} catalog finalization purges backend state and reload retains exclusions`, async () => {
  const ctx = creatorSetup({[`polisher-${kind}-job`]:JSON.stringify(savedCatalogPair(kind))}, kind);
  ctx.get("creators-tab").listeners.click(); await settle();
  findCatalogRemoveButton(ctx.group()).listeners.click({detail:1});
  ctx.run(`window.removedCatalogEntry = removalNotices.find('${kind}-catalog','studio')`);
  expireRemoval(ctx,kind+'-catalog',"studio"); await settle();
  assert.equal(ctx.run("window.removedCatalogEntry.data"), null);
  const cleanup = ctx.calls.find(call => call.path.endsWith("/remove-catalogs"));
  assert.deepEqual(cleanup.body, {catalog_ids:["studio"],app_ids:["2"]});
  assert.equal(cleanup.authorization, "Bearer "+"b".repeat(43));
  const restored = creatorSetup({[`polisher-${kind}-job`]:ctx.storage.get(`polisher-${kind}-job`)}, kind);
  restored.get("creators-tab").listeners.click(); await settle();
  assert.equal(restored.get("creator-groups").children.length, 1);
  assert.deepEqual(restored.body().children.map(row => row.dataset.appId), ["1","3"]);
  assert.equal(restored.calls.filter(call => call.path === "/api/creator-jobs").length, 0);
});

test("catalog removal during loading captures late pages for Undo and prevents resurrection after expiry", async () => {
  const ctx = creatorSetup(); ctx.get("creators-tab").listeners.click(); await settle();
  ctx.snapshots.push({state:"running",message:"Loading",catalogs:{},items:[],rates:[],warnings:[]});
  ctx.group().children[1].children[1].children[1].listeners.click(); await settle();
  findCatalogRemoveButton(ctx.group()).listeners.click({detail:1});
  ctx.snapshots.push({state:"complete",message:"Done",catalogs:{studio:{products:[{app_id:"4",name:"Late title"}],next_start:50,has_more:true,total:60}},items:[game("4","Late title")],rates:[],warnings:[]});
  fireCatalogTimer(ctx, 1200); await settle();
  assert.equal(ctx.get("creator-groups").children.length, 0);
  ctx.get("removal-notices").children[0].children[1].listeners.click();
  assert.deepEqual(ctx.body().children.map(row => row.dataset.appId), ["1","2","3","4"]);
  assert.equal(JSON.parse(ctx.storage.get("polisher-developer-job")).catalogs[0].nextStart, 50);
});

test("currency updates retain pending catalog IDs for Undo but store only visible groups", async () => {
  const ctx = creatorSetup({"polisher-developer-job":JSON.stringify(savedCatalogPair("developer"))});
  ctx.get("creators-tab").listeners.click(); await settle();
  findCatalogRemoveButton(ctx.group()).listeners.click({detail:1});
  ctx.radios.forEach(radio => radio.checked = radio.value === "gb");
  ctx.snapshots.push({state:"complete",message:"Done",catalogs:{},items:[game("1","Shared"),game("2","Exclusive"),game("3","Other")],rates:[],warnings:[]});
  ctx.get("creators-refresh").listeners.click(); await settle();
  const body = ctx.calls.filter(call => call.path === "/api/creator-jobs").at(-1).body;
  assert.ok(body.app_ids.includes("2")); assert.deepEqual(body.catalog_memberships.studio, ["1","2"]);
  assert.deepEqual(JSON.parse(ctx.storage.get("polisher-developer-job")).results.map(item => item.app_id), ["1","3"]);
  ctx.get("removal-notices").children[0].children[1].listeners.click();
  assert.deepEqual(ctx.body().children.map(row => row.dataset.appId), ["1","2"]);
  assert.equal(JSON.parse(ctx.storage.get("polisher-developer-job")).home, "gb");
});

test("reload finalizes catalog Undo and retries ID-only cleanup after connection failure", async () => {
  const ctx = creatorSetup({"polisher-developer-job":JSON.stringify(savedCatalogPair("developer"))});
  ctx.get("creators-tab").listeners.click(); await settle();
  findCatalogRemoveButton(ctx.group()).listeners.click({detail:1});
  const saved = ctx.storage.get("polisher-developer-job");
  const restored = creatorSetup({"polisher-developer-job":saved});
  restored.run(`const previousCatalogFetch = fetch; window.cleanupCount = 0;
    fetch = async (path, options) => path.endsWith('/remove-catalogs') && !window.cleanupCount++
      ? {ok:false,status:503,json:async()=>({error:'Unavailable'})} : previousCatalogFetch(path,options);`);
  restored.get("creators-tab").listeners.click(); await settle();
  assert.match(restored.get("creators-notice").textContent, /cleanup will retry/);
  assert.equal(restored.get("removal-notices").children.length, 0);
  fireCatalogTimer(restored, 4000); await settle();
  const cleanup = restored.calls.find(call => call.path.endsWith("/remove-catalogs"));
  assert.deepEqual(cleanup.body, {catalog_ids:["studio"],app_ids:["2"]});
});

test("title Undo after its only catalog was finalized cannot resurrect orphan result data", async () => {
  const ctx = creatorSetup({"polisher-developer-job":JSON.stringify(savedCatalogPair("developer"))});
  ctx.get("creators-tab").listeners.click(); await settle();
  // The title removal is newer, so the catalog can expire while title Undo remains.
  findCatalogRemoveButton(ctx.group()).listeners.click({detail:1});
  const remaining = ctx.group();
  findRemovalButton(ctx.body().children[1]).listeners.click({detail:1});
  findCatalogRemoveButton(remaining).listeners.click({detail:1});
  expireRemoval(ctx,"developer-catalog", "developer-"+"f".repeat(24)); await settle();
  const titleNotice = ctx.run('removalNotices.find("developer","3").element');
  titleNotice.children[1].listeners.click();
  const saved = JSON.parse(ctx.storage.get("polisher-developer-job"));
  assert.deepEqual(saved.results, []);
  assert.deepEqual(saved.catalogs, []);
});

test("historical catalog orphans cannot remove overlapping titles from a newly added catalog", async () => {
  const ctx = creatorSetup({"polisher-developer-job":JSON.stringify(savedCatalogPair("developer"))});
  ctx.get("creators-tab").listeners.click(); await settle();
  findCatalogRemoveButton(ctx.group()).listeners.click({detail:1});
  expireRemoval(ctx,"developer-catalog","studio"); await settle();
  const id = "developer-"+"d".repeat(24);
  ctx.get("creator-query").value = "New studio";
  ctx.searches.push({exact_matches:[{id,name:"New studio",selector:{kind:"developer",name:"New studio"}}]});
  await ctx.get("creator-search-form").listeners.submit({preventDefault(){}});
  ctx.submissions.push({id:"n".repeat(32),token:"t".repeat(43)});
  ctx.snapshots.push({state:"running",message:"Discovering",catalogs:{},items:[],rates:[],warnings:[]});
  ctx.get("creator-search-results").children[0].children[0].children[0].listeners.click(); await settle();
  const cleanup = ctx.calls.find(call => call.path === `/api/jobs/${"n".repeat(32)}/remove-catalogs`);
  assert.deepEqual(cleanup.body, {catalog_ids:["studio"],app_ids:[]});
  const saved = JSON.parse(ctx.storage.get("polisher-developer-job"));
  assert.equal(saved.catalogSources.find(source => source.id === "n".repeat(32)).legacyProducts, false);
  const restored = creatorSetup({"polisher-developer-job":JSON.stringify(saved)});
  restored.get("creators-tab").listeners.click(); await settle();
  fireCatalogTimer(restored,0); await settle();
  const replay = restored.calls.find(call => call.path === `/api/jobs/${"n".repeat(32)}/remove-catalogs`);
  assert.deepEqual(replay.body, {catalog_ids:["studio"],app_ids:[]});
});

test("thumbnail removal excludes active and saved rows and CSV immediately, and Undo restores arrival order", async () => {
  const ctx = removalWishlist();
  const button = findRemovalButton(ctx.get("rows").children[1]);
  assert.match(button.attributes["aria-label"], /Remove Title 2/);
  assert.equal(button.parentElement.children[0].tagName, "a");
  button.listeners.click({detail:1});
  assert.deepEqual(ctx.get("rows").children.map(row => row.dataset.appId), ["1", "3"]);
  assert.equal(ctx.get("count-total").textContent, 2);
  assert.ok(parseCsv(ctx.run("buildCsv(false)")).rows.every(row => row.game_id !== "2"));
  const saved = JSON.parse(ctx.storage.get("polisher-job"));
  assert.deepEqual(saved.displayed.data.items.map(row => row.app_id), ["1", "3"]);
  assert.deepEqual(saved.removals.removed, ["2"]);
  assert.equal(ctx.calls.filter(call => call.path.endsWith("/remove")).length, 0);
  const popup = ctx.get("removal-notices").children[0];
  assert.match(popup.children[0].children[1].textContent, /App ID 2/);
  popup.children[1].listeners.click(); await settle();
  assert.deepEqual(ctx.get("rows").children.map(row => row.dataset.appId), ["1", "2", "3"]);
  assert.equal(ctx.get("count-total").textContent, 3);
  assert.equal(ctx.get("removal-notices").children.length, 0);
  assert.ok(parseCsv(ctx.run("buildCsv(false)")).rows.some(row => row.game_id === "2"));
});

test("removal timers are seven seconds, never pause, and release temporary payloads on expiry", async () => {
  const ctx = removalWishlist();
  ctx.run('removeWishlistTitle("1"); window.expiredEntry = removalNotices.find("wishlist", "1")');
  assert.equal(ctx.timerDelays.get(ctx.run("window.expiredEntry.timer")), 7000);
  const notice = ctx.get("removal-notices").children[0];
  assert.equal(notice.listeners?.mouseenter, undefined);
  assert.equal(notice.listeners?.focusin, undefined);
  expireRemoval(ctx, "wishlist", "1"); await settle();
  assert.equal(ctx.run("window.expiredEntry.data"), null);
  assert.equal(ctx.run("window.expiredEntry.undo"), null);
  assert.equal(ctx.run('wishlistRemovals.has("1")'), true);
  assert.equal(ctx.calls.some(call => call.path.endsWith("/remove")), false);
  assert.equal(ctx.get("removal-notices").children.length, 0);
});

test("a fifth removal commits the oldest notice, with four independently undoable entries at most", async () => {
  const ctx = removalWishlist(6);
  ctx.run(`const createNoticeElement = document.createElement;
    document.createElement = tag => {const element = createNoticeElement(tag); element.classList.toggle = (name, value) => {
      if (name === "removal-notice-compact") element.compact = value;
    }; return element;};
    for (const id of ["1","2","3","4"]) removeWishlistTitle(id);`);
  let notices = ctx.get("removal-notices").children;
  assert.equal(notices.length, 4);
  assert.deepEqual(notices.map(notice => notice.compact), [true, false, false, false]);
  ctx.run('removeWishlistTitle("5")'); await settle();
  notices = ctx.get("removal-notices").children;
  assert.equal(notices.length, 4);
  assert.match(notices[0].children[0].children[1].textContent, /ID 2/);
  assert.equal(ctx.calls.some(call => call.path.endsWith("/remove")), false);
  notices[2].children[1].listeners.click(); notices[0].children[1].listeners.click();
  assert.deepEqual(ctx.get("rows").children.map(row => row.dataset.appId), ["2", "4", "6"]);
});

test("Undo refuses restoration after its deadline even if browser timers were delayed", async () => {
  const ctx = removalWishlist();
  ctx.run('window.testNow = 0; Date.now = () => window.testNow; removeWishlistTitle("1"); window.testNow = 7000');
  ctx.get("removal-notices").children[0].children[1].listeners.click(); await settle();
  assert.deepEqual(ctx.get("rows").children.map(row => row.dataset.appId), ["2", "3"]);
  assert.equal(ctx.calls.filter(call => call.path.endsWith("/remove")).length, 0);
});

test("polling never resurrects removed rows, but Undo receives the newest row observation", async () => {
  const ctx = removalWishlist(); ctx.run('removeWishlistTitle("2")');
  const latest = game("2", "Fresh title"); latest.comparison.home_price.amount = 99;
  ctx.snapshots.push(wishlistSnapshot("complete", {items:[game("1","Title 1"),latest,game("3","Title 3")]}));
  await ctx.run("poll()");
  assert.deepEqual(ctx.get("rows").children.map(row => row.dataset.appId), ["1", "3"]);
  ctx.get("removal-notices").children[0].children[1].listeners.click();
  assert.equal(ctx.run('items.find(item => item.app_id === "2").comparison.home_price.amount'), 99);
});

test("reload preserves exclusions and drops the Undo buffer and legacy cleanup credentials", async () => {
  const ctx = removalWishlist(); ctx.run('removeWishlistTitle("2")');
  const value = JSON.parse(ctx.storage.get("polisher-job"));
  value.removals.sources = [{id:"p".repeat(32), token:"q".repeat(43)}];
  const saved = JSON.stringify(value);
  const restored = creatorSetup({"polisher-job":saved}); await settle();
  assert.deepEqual(restored.get("rows").children.map(row => row.dataset.appId), ["1", "3"]);
  assert.equal(restored.get("removal-notices").children.length, 0);
  assert.equal(restored.calls.some(call => call.path.endsWith("/remove")), false);
  assert.deepEqual(JSON.parse(restored.storage.get("polisher-job")).removals, {removed:["2"]});
});

test("removing every title disables CSV and gives an accurate empty state", () => {
  const ctx = removalWishlist(1); ctx.run('removeWishlistTitle("1")');
  assert.equal(ctx.get("export-csv").disabled, true);
  assert.equal(ctx.get("count-total").textContent, "0");
  assert.match(ctx.get("empty").querySelector("h3").textContent, /All titles removed/);
  assert.equal(parseCsv(ctx.run("buildCsv(false)")).rows.length, 0);
});

test("Undo during a currency update restores the row from the newly displayed snapshot", async () => {
  const ctx = removalWishlist(); ctx.run('removeWishlistTitle("2")');
  const fresh = [game("1","Title 1"),game("2","Title 2"),game("3","Title 3")];
  fresh[1].comparison.home_price.amount = 88;
  const body = {identifier:"example",home:"gb",regions:["us"],order:"priority"};
  ctx.run(`displayedWishlist = {request:${JSON.stringify(body)},data:{items:${JSON.stringify(fresh)},rates:[],state:"complete",total:3}};
    applyWishlistSnapshot(displayedWishlist.data,displayedWishlist.request);`);
  assert.equal(ctx.get("rows").children.length, 2);
  ctx.get("removal-notices").children[0].children[1].listeners.click();
  const row = ctx.get("rows").children.find(row => row.dataset.appId === "2");
  assert.equal(row.children[1].textContent, "88.00 GBP");
  assert.ok(parseCsv(ctx.run("buildCsv(false)")).rows.every(row => row.baseline_currency === "GBP"));
});

test("currency jobs omit finalized games and let Undo restore updated prices", async () => {
  const ctx = removalWishlist();
  ctx.run('removeWishlistTitle("1"); removeWishlistTitle("2")');
  expireRemoval(ctx, "wishlist", "1");
  ctx.snapshots.push(wishlistSnapshot("complete", {home:"gb", items:[game("2","Updated"),game("3","Third")]}));
  await ctx.run('updateWishlistCurrencies({home:"gb",regions:["us"]})');
  await settle();
  assert.deepEqual(ctx.calls.find(c => c.path.endsWith("/currencies")).body,
    {home:"gb", regions:["us"], excluded_app_ids:["1"]});
  assert.equal(ctx.run('items.map(row => row.app_id).join()'), "3");
  ctx.get("removal-notices").firstElementChild.children[1].listeners.click();
  assert.equal(ctx.run('items[0].name'), "Updated");
  assert.equal(ctx.calls.some(c => c.path.endsWith("/remove")), false);
});

test("finalizing a removal during currency work filters the result and the next request", async () => {
  const ctx = removalWishlist();
  ctx.snapshots.push(wishlistSnapshot("running"), wishlistSnapshot("complete", {
    home:"gb", items:[game("1","One"),game("2","Two"),game("3","Three")]}));
  await ctx.run('updateWishlistCurrencies({home:"gb",regions:["us"]})');
  await settle();
  ctx.run('removeWishlistTitle("2")');
  expireRemoval(ctx, "wishlist", "2");
  await fireCatalogTimer(ctx, 1200); await settle();
  assert.equal(ctx.run('items.map(row => row.app_id).join()'), "1,3");
  await ctx.run('updateWishlistCurrencies({home:"pl",regions:["us"]})');
  await settle();
  assert.deepEqual(ctx.calls.filter(c => c.path.endsWith("/currencies")).at(-1).body.excluded_app_ids, ["2"]);
  assert.equal(ctx.calls.some(c => c.path.endsWith("/remove")), false);
});

test("catalog title removal still retries private server cleanup after a failed request", async () => {
  const saved = savedCatalogPair("developer");
  saved.removals = {removed:[], sources:[{id:"a".repeat(32), token:"b".repeat(43)}]};
  const ctx = creatorSetup({"polisher-developer-job":JSON.stringify(saved)});
  ctx.get("creators-tab").listeners.click(); await settle();
  ctx.run(`const send = fetch; let attempts = 0;
    fetch = async (path, options) => path.endsWith("/remove") && !attempts++
      ? {ok:false,status:503,json:async()=>({error:"Unavailable"})} : send(path,options);`);
  findRemovalButton(ctx.body().children[0]).listeners.click({detail:1});
  expireRemoval(ctx, "developer", "1"); await settle();
  assert.match(ctx.get("creators-notice").textContent, /cleanup will retry/);
  await fireCatalogTimer(ctx, 4000); await settle();
  const post = ctx.calls.find(c => c.path.endsWith("/remove"));
  assert.deepEqual(post.body, {app_ids:["1"]});
  assert.equal(post.authorization, "Bearer "+"b".repeat(43));
});

test("a compact session recovers removed IDs and a pending currency update after quota failure", async () => {
  const ctx = removalWishlist();
  ctx.run(`const store = sessionStorage.setItem;
    sessionStorage.setItem = (key, value) => {
      if (JSON.parse(value).displayed) throw new Error("Quota exceeded");
      store(key, value);
    };
    removeWishlistTitle("2");`);
  expireRemoval(ctx, "wishlist", "2");
  ctx.snapshots.push(wishlistSnapshot("running"));
  await ctx.run('updateWishlistCurrencies({home:"gb",regions:["us"]})');
  await settle();
  const saved = ctx.storage.get("polisher-job");
  assert.equal(JSON.parse(saved).displayed, undefined);
  assert.deepEqual(JSON.parse(saved).removals, {removed:["2"]});
  const restored = creatorSetup({"polisher-job":saved},"developer",false,[
    wishlistSnapshot("complete", {items:[game("1","One"),game("2","Two")]}),
    wishlistSnapshot("running"), wishlistSnapshot("complete", {home:"gb",items:[game("1","Updated")]})
  ]);
  await settle();
  assert.equal(restored.run("items.length"), 1);
  assert.equal(restored.run("resultHome"), "pl");
  await fireCatalogTimer(restored,1200); await settle();
  assert.equal(restored.run("resultHome"), "gb");
  assert.equal(restored.run("items[0].name"), "Updated");
  assert.equal(restored.calls.some(c => c.path.endsWith("/remove")), false);
});

test("a rejected compact save discards the stale session without losing local exclusions", () => {
  const ctx = removalWishlist();
  ctx.run(`let cleared;
    sessionStorage.setItem = () => { throw new Error("Quota exceeded"); };
    sessionStorage.removeItem = key => { cleared = key; };
    removeWishlistTitle("2");`);
  assert.equal(ctx.run("cleared"), "polisher-job");
  assert.equal(ctx.run('items.map(row => row.app_id).join()'), "1,3");
  assert.equal(ctx.run('wishlistRemovals.has("2")'), true);
});

test("fresh comparisons clear local exclusions and end the old Undo window", async () => {
  const ctx = removalWishlist(); ctx.run('removeWishlistTitle("2")');
  expireRemoval(ctx,"wishlist","2"); await settle();
  ctx.run('removeWishlistTitle("1")');
  ctx.snapshots.push(wishlistSnapshot("complete", {items:[game("1","Title 1"),game("2","Title 2")]}));
  ctx.get("retry").listeners.click(); await settle();
  assert.equal(ctx.get("removal-notices").children.length, 0);
  assert.equal(ctx.run("wishlistRemovals.size"), 0);
  assert.equal(ctx.calls.some(c => c.path.endsWith("/remove")), false);
  assert.equal(ctx.calls.find(c => c.path === "/api/jobs").body.excluded_app_ids, undefined);
  assert.deepEqual(ctx.get("rows").children.map(row => row.dataset.appId), ["1","2"]);
});

for (const kind of ["developer", "publisher"]) test(`${kind} removal affects all catalog memberships and statistics, and Undo restores both`, async () => {
  const second = {id:`${kind}-` + "f".repeat(24),name:"Second studio",selector:{kind,name:"Second studio"},examples:[]};
  const products = [{app_id:"1",name:"Shared title"},{app_id:"2",name:"Other title"}];
  const saved = {home:"pl",regions:["us"],request:{mode:"products"},featuredIds:["studio"],creators:[second],
    catalogs:[{id:"studio",products,nextStart:25,hasMore:false},{id:second.id,products:[products[0]],nextStart:25,hasMore:false}],
    results:[game("1","Shared title"),game("2","Other title")],rates:[]};
  const ctx = creatorSetup({[`polisher-${kind}-job`]:JSON.stringify(saved)}, kind);
  ctx.get("creators-tab").listeners.click(); await settle();
  ctx.run('downloadCsv = contents => {window.exportContents = contents;}');
  findRemovalButton(ctx.body().children[0]).listeners.click({detail:1});
  let state = JSON.parse(ctx.storage.get(`polisher-${kind}-job`));
  assert.deepEqual(state.catalogs.map(group => group.products.length), [1, 0]);
  assert.deepEqual(state.results.map(item => item.app_id), ["2"]);
  assert.equal(ctx.group().children[0].children[1].children[0].children[2].textContent, "1 product compared");
  ctx.get("creators-export").listeners.click();
  assert.ok(parseCsv(ctx.run("window.exportContents")).rows.every(row => row.game_id !== "1"));
  ctx.get("removal-notices").children[0].children[1].listeners.click();
  state = JSON.parse(ctx.storage.get(`polisher-${kind}-job`));
  assert.deepEqual(state.catalogs.map(group => group.products.map(item => item.app_id)), [["1","2"],["1"]]);
  ctx.get("creators-export").listeners.click();
  assert.equal(parseCsv(ctx.run("window.exportContents")).rows.filter(row => row.game_id === "1").length, 4);
});
