const assert = require("node:assert/strict");
const fs = require("node:fs");
const {test} = require("node:test");
const {game, parseCsv, wishlistSnapshot} = require("./helpers/fixtures.cjs");
const {creatorSetup, removalWishlist, settle, expireRemoval} = require("./helpers/setup.cjs");
const games = fs.readFileSync("web/games.js", "utf8");
const added = id => ({...game(id, "Added " + id), manually_added:true});
const snapshot = (items, rate) => wishlistSnapshot("complete", {items, total:items.length,
  rates:[{currency:"USD", rate_to_pln:rate, checked_at_utc:"check-" + rate}]});

function prepare(count = 2) {
  const ctx = removalWishlist(count);
  ctx.run(games);
  ctx.run('lastRequest.order = "price"; displayedWishlist.data.rates = [{currency:"USD", rate_to_pln:4, checked_at_utc:"first"}]');
  ctx.submissions.push({id:"n".repeat(32), token:"s".repeat(43)});
  return ctx;
}

test("a single addition sends only its ID and leaves the original matrix untouched", async () => {
  const ctx = prepare(759);
  ctx.run('const before = JSON.stringify(items); window.gameAdditions.add("1"); window.gameAdditions.add("759")');
  assert.equal(ctx.calls.length, 0);
  ctx.snapshots.push(snapshot([added("760")], 5));
  ctx.run('window.gameAdditions.add("760")');
  await settle();
  assert.deepEqual(ctx.calls[0].body, {identifier:"selection",home:"pl",regions:["us"],order:"price",
    offer_basis:"game", app_ids:["760"], added_app_ids:["760"]});
  assert.equal(ctx.run("items.length"), 760);
  assert.ok(ctx.run("JSON.stringify(items.slice(0,759)) === before"));
  assert.equal(ctx.run("items.at(-1).index"), 760);
  assert.equal(ctx.get("progress").max, 1);
  ctx.get("retry").listeners.click();
  await settle();
  assert.equal(ctx.calls[2].body.app_ids.length, 760);
  assert.deepEqual(ctx.calls[2].body.added_app_ids, ["760"]);
});

test("queued games already delivered by the active comparison never start another job", async () => {
  const ctx = prepare();
  ctx.run('setBusy(true); window.gameAdditions.add("3"); items.push({app_id:"3"}); setBusy(false)');
  await settle();
  assert.equal(ctx.calls.length, 0);
  assert.equal(ctx.get("games-pending").children.length, 0);
  assert.equal(ctx.run("comparisonCoordinator.busy"), false);
});

for (const compact of [false, true]) test("reload preserves separate rates, ordering and currency selection, compact=" + compact, async () => {
  const ctx = prepare();
  if (compact) ctx.run('const save = sessionStorage.setItem; sessionStorage.setItem = (key, value) => { if (JSON.parse(value).displayed) throw Error(); save(key,value); }');
  const batch = snapshot([added("3")], 5);
  ctx.snapshots.push(batch);
  ctx.run('window.gameAdditions.add("3")');
  await settle();
  const saved = Object.fromEntries(ctx.storage);
  const old = snapshot([game("1","Title 1"), game("2","Title 2")], 4);
  old.rates[0].checked_at_utc = "first";
  const restored = creatorSetup(saved, "developer", false, compact ? [old, batch] : []);
  await settle();
  assert.deepEqual(restored.calls.map(c => c.path), compact ? ["/api/jobs/" + "a".repeat(32), "/api/jobs/" + "n".repeat(32)] : []);
  assert.equal(restored.run("items.map(i=>i.app_id).join()"), "1,2,3");
  const rows = parseCsv(restored.run("buildCsv(false)")).rows.filter(row => row.currency === "USD");
  assert.deepEqual(rows.map(row => row.rate_checked_at_utc), ["first","first","check-5"]);
  assert.deepEqual(rows.map(row => row.rate_to_pln), ["4","4","5"]);
  restored.run('removeWishlistTitle("2"); removalNotices.undo("wishlist","2"); sortWishlist("name")');
  assert.equal(restored.run("items.map(i=>i.app_id).join()"), "1,2,3");
  restored.run('removeWishlistTitle("1")');
  expireRemoval(restored, "wishlist", "1");
  await restored.run('updateWishlistCurrencies({home:"us",regions:["pl"]})');
  const post = restored.calls.find(c => c.path === "/api/jobs");
  assert.deepEqual(post.body.app_ids, ["1","2","3"]);
  assert.deepEqual(post.body.added_app_ids, ["3"]);
  assert.deepEqual(post.body.excluded_app_ids, ["1"]);
});

test("an incomplete addition keeps prior rows and retries only the queued games", async () => {
  const ctx = prepare();
  ctx.snapshots.push(snapshot([], 5), snapshot([added("3")], 5));
  ctx.run('window.gameAdditions.add("3")');
  await settle();
  assert.equal(ctx.run("items.length"), 2);
  ctx.get("games-retry").listeners.click();
  await settle();
  assert.deepEqual(ctx.calls.filter(c=>c.body).map(c=>c.body.app_ids), [["3"],["3"]]);
  assert.equal(ctx.run("items.map(i=>i.app_id).join()"), "1,2,3");
});
