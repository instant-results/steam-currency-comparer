const assert = require("node:assert/strict");
const {test} = require("node:test");
const {setup, removalWishlist, settle, fireCatalogTimer} = require("./helpers/setup.cjs");
const {game, wishlistSnapshot} = require("./helpers/fixtures.cjs");

function pollingSetup() {
  const calls = [], timers = [], replies = [];
  let reads = 0;
  const ctx = setup({}, {
    setTimeout(callback, delay) { timers.push({callback, delay}); return timers.length; },
    fetch: async (path, options) => {
      calls.push({path, headers:options.headers});
      const reply = replies.shift();
      if (reply instanceof Error) throw reply;
      return {
        ok: reply.status === 200, status: reply.status,
        headers: {get: name => name === "ETag" ? reply.tag : null},
        json: async () => {
          reads++;
          if (reply.status === 304) throw new Error("No response body");
          return reply.data;
        }
      };
    }
  });
  ctx.run(`job = {id:"a".repeat(32), token:"b".repeat(43)};
    lastRequest = {identifier:"example",home:"pl",regions:["us"],order:"priority"};
    let renders = 0; const draw = render; render = () => { renders++; draw(); };`);
  const next = async (delay = 1200) => {
    const index = timers.findIndex(timer => timer.delay === delay);
    assert.notEqual(index, -1, "Missing timer for " + delay + " ms");
    const [timer] = timers.splice(index, 1);
    await timer.callback();
  };
  return {...ctx, next, replies, calls, timers, reads: () => reads};
}

test("unchanged polls keep the same rows and skip JSON and rendering until a changed terminal poll", async () => {
  const ctx = pollingSetup();
  ctx.replies.push({status:200, tag:'"r1"', data:wishlistSnapshot("running")},
    {status:304}, {status:304}, {status:200, tag:'"r2"', data:wishlistSnapshot("complete")});
  await ctx.run("poll()");
  const row = ctx.get("rows").firstElementChild;
  assert.ok(row);
  await ctx.next();
  await ctx.next();
  assert.equal(ctx.reads(), 1);
  assert.equal(ctx.run("renders"), 1);
  assert.equal(ctx.get("rows").firstElementChild, row);
  await ctx.next();
  assert.equal(ctx.reads(), 2);
  assert.equal(ctx.run("renders"), 2);
  assert.equal(ctx.run("displayedWishlist.data.state"), "complete");
  assert.deepEqual(ctx.calls.map(c => c.headers["If-None-Match"]), [undefined, '"r1"', '"r1"', '"r1"']);
  assert.ok(ctx.calls.every(c => c.headers.Authorization === "Bearer " + "b".repeat(43)));
  assert.equal(ctx.timers.length, 0);
});

test("reconnecting starts with a full poll and a server without tags still works", async () => {
  const ctx = pollingSetup();
  ctx.replies.push({status:200, tag:'"r1"', data:wishlistSnapshot("running")}, new Error("offline"),
    {status:200, data:wishlistSnapshot("running")}, {status:200, data:wishlistSnapshot("cancelled")});
  await ctx.run("poll()");
  await ctx.next();
  await ctx.next(4000);
  await ctx.next();
  assert.deepEqual(ctx.calls.map(c => c.headers["If-None-Match"]), [undefined, '"r1"', undefined, undefined]);
  assert.equal(ctx.get("status-badge").textContent, "CANCELLED");
  assert.equal(ctx.timers.length, 0);
});

test("currency update polls skip unchanged progress and use the replacement job token", async () => {
  const ctx = pollingSetup();
  ctx.run(`pendingCurrency = {request:{home:"pl", regions:["us"]}, job:{id:"u".repeat(32), token:"v".repeat(43)}}`);
  ctx.replies.push({status:200, tag:'"update"', data:wishlistSnapshot("running")},
    {status:304}, new Error("offline"), {status:200, data:wishlistSnapshot("cancelled")});
  await ctx.run("pollWishlistCurrencies()");
  await ctx.next();
  assert.equal(ctx.reads(), 1);
  assert.equal(ctx.calls[1].headers["X-Wishlist-Cursor"], undefined);
  assert.equal(ctx.calls[1].headers.Authorization, "Bearer " + "v".repeat(43));
  assert.equal(ctx.calls[1].headers["If-None-Match"], '"update"');
  await ctx.next();
  await ctx.next(4000);
  assert.ok(ctx.calls.every(call => call.headers["X-Job-Progress"] === "1"));
  assert.equal(ctx.calls[3].headers["If-None-Match"], undefined);
  assert.equal(ctx.run("pendingCurrency"), null);
  assert.equal(ctx.timers.length, 0);
});

for (const flow of ["currency update", "game addition"]) {
  for (const state of ["complete", "partial", "failed", "cancelled"]) {
    test(flow + " keeps displayed rows during progress and handles " + state, async () => {
      const ctx = removalWishlist(2);
      const addition = flow === "game addition";
      const result = [game("1", "Updated"), game("2", "Second")];
      if (addition) result.push(game("3", "Added"));
      ctx.snapshots.push({state:"running", total:result.length, checked:1, message:"Checking prices"},
        wishlistSnapshot(state, {items:result, total:result.length, home:addition ? "pl" : "gb"}));
      const row = ctx.get("rows").firstElementChild;
      assert.ok(row);
      if (addition) {
        ctx.run(require("node:fs").readFileSync("web/games.js", "utf8"));
        ctx.run('window.gameAdditions.add("3", "Added")');
      } else {
        await ctx.run('updateWishlistCurrencies({home:"gb", regions:["us"]})');
      }
      await settle();
      assert.equal(ctx.get("progress").value, 1);
      assert.equal(ctx.get("progress").max, result.length);
      assert.equal(ctx.get("rows").firstElementChild, row);
      assert.equal(ctx.run("items[0].name"), "Title 1");
      assert.equal(ctx.run("resultHome"), "pl");
      await fireCatalogTimer(ctx, 1200);
      await settle();
      const success = ["complete", "partial"].includes(state);
      assert.equal(ctx.run("running"), false);
      assert.equal(ctx.run("items.length"), success ? result.length : 2);
      assert.equal(ctx.run("items[0].name"), success ? "Updated" : "Title 1");
      assert.equal(ctx.run("resultHome"), success && !addition ? "gb" : "pl");
    });
  }
}

for (const flow of ["developer", "publisher", "library", "addition"]) {
  test(flow + " preserves the active comparison on 304 and continues polling", async () => {
    const {creatorSetup} = require("./helpers/setup.cjs");
    const ctx = creatorSetup({}, flow === "publisher" ? "publisher" : "developer", flow === "library");
    ctx.run(`
      const originalFetch = fetch, validators = [], progressHeaders = [];
      fetch = async (path, options) => {
        if (!path.startsWith("/api/jobs/")) return originalFetch(path, options);
        validators.push(options.headers["If-None-Match"]);
        progressHeaders.push(options.headers["X-Job-Progress"]);
        if (validators.length === 2) return {status:304};
        const response = await originalFetch(path, options);
        response.headers = {get: () => '"active"'};
        return response;
      };
    `);
    ctx.snapshots.push(wishlistSnapshot("running", {catalogs:{}}), wishlistSnapshot("complete", {catalogs:{}}));
    if (flow === "addition") {
      ctx.run(require("node:fs").readFileSync("web/games.js", "utf8"));
      ctx.run('window.gameAdditions.add("1", "Example game")');
    } else if (flow === "library") {
      ctx.get("library-tab").listeners.click();
      ctx.get("library-identifier").value = "76561198000000000";
      ctx.get("library-compare-form").listeners.submit({preventDefault(){}});
    } else {
      ctx.get("creators-tab").listeners.click();
    }
    await settle();
    await fireCatalogTimer(ctx, 1200);
    assert.equal(ctx.run("comparisonCoordinator.busy"), true);
    await fireCatalogTimer(ctx, 1200);
    await settle();
    assert.equal(ctx.run("comparisonCoordinator.busy"), false);
    assert.deepEqual(Array.from(ctx.run("progressHeaders")), Array(3).fill(flow === "addition" ? "1" : undefined));
    assert.deepEqual(Array.from(ctx.run("validators")), [undefined, '"active"', '"active"']);
  });
}

test("final wishlist suffix is assembled before saving, even with a pending removal", async () => {
  const ctx = pollingSetup();
  ctx.run('let saved; sessionStorage.setItem = (key, value) => { saved = JSON.parse(value); }');
  const final = activeRows(["3"], 2);
  Object.assign(final.data, {state:"complete", total:3, warnings:["Final warning"]});
  ctx.replies.push(activeRows(["1","2"]), final);
  await ctx.run("poll()");
  ctx.run('removeWishlistTitle("1")');
  await ctx.next();
  assert.equal(ctx.run('saved.displayed.data.items.map(row => row.app_id).join()'), "2,3");
  assert.equal(ctx.run('saved.displayed.data.row_cursor'), undefined);
  assert.equal(ctx.get("notice").textContent, "Final warning");
  assert.equal(ctx.get("progress").max, 3);
  assert.equal(ctx.get("progress").value, 3);
  ctx.get("removal-notices").children[0].children[1].listeners.click();
  assert.equal(ctx.run('saved.displayed.data.items.map(row => row.app_id).join()'), "1,2,3");
});

test("metadata-only progress and terminal updates leave wishlist rows in place", async () => {
  for (const state of ["complete", "partial", "cancelled", "failed"]) {
    const ctx = pollingSetup();
    const progress = activeRows([], 2), final = activeRows([], 2);
    Object.assign(progress.data, {message:"Updated progress", warnings:["New warning"]});
    Object.assign(final.data, {state, total:state === "complete" ? 2 : 5,
      rates:[{currency:"USD", rate_to_pln:4}], error:state === "failed" ? "Failure" : null});
    ctx.replies.push(activeRows(["1","2"]), progress, final);
    await ctx.run("setBusy(true); poll()");
    await ctx.next();
    assert.equal(ctx.get("progress-label").textContent, "Updated progress");
    assert.equal(ctx.get("notice").textContent, "New warning");
    await ctx.next();
    assert.equal(ctx.run("renders"), 1);
    assert.equal(ctx.run("items.length"), 2);
    assert.equal(ctx.run("currentRates[0].rate_to_pln"), 4);
    assert.equal(ctx.get("status-badge").textContent, state.toUpperCase());
    assert.equal(ctx.run("running"), false);
    assert.equal(ctx.timers.length, 0);
    if (state === "failed") assert.equal(ctx.get("notice").textContent, "Failure");
    if (["complete", "partial"].includes(state)) {
      assert.equal(ctx.run("displayedWishlist.data.items.length"), 2);
      assert.equal(ctx.run("displayedWishlist.data.state"), state);
    } else assert.equal(ctx.run("displayedWishlist"), null);
  }
});

test("inconsistent completion waits for a full replacement, including an empty reset", async () => {
  const ctx = pollingSetup();
  const bad = activeRows([], 2), reset = activeRows([], 0, 2);
  Object.assign(bad.data, {state:"complete"});
  bad.data.row_cursor.checked++;
  reset.data.state = "cancelled";
  ctx.replies.push(activeRows(["1","2"]), bad, reset);
  await ctx.run("setBusy(true); poll()");
  await ctx.next();
  assert.equal(ctx.run("running"), true);
  assert.equal(ctx.run("displayedWishlist"), null);
  await ctx.next();
  assert.equal(ctx.calls[2].headers["X-Wishlist-Cursor"], "start");
  assert.equal(ctx.calls[2].headers["If-None-Match"], undefined);
  assert.equal(ctx.run("items.length"), 0);
  assert.equal(ctx.get("rows").children.length, 0);
  assert.equal(ctx.get("status-badge").textContent, "CANCELLED");
});

function activeRows(ids, offset = 0, generation = 1) {
  const checked = offset + ids.length;
  return {status:200, tag:`"rows-${generation}-${checked}"`, data:wishlistSnapshot("running", {
    items:ids.map(id => game(id, "Title " + id)), total:5,
    row_cursor:{generation, offset, checked}
  })};
}

test("wishlist uses server counts through 304, removal, Undo and terminal replacement", async () => {
  const ctx = pollingSetup();
  ctx.replies.push(activeRows(["1","2"]), {status:304}, activeRows(["3"], 2), activeRows(["4"], 3),
    {status:200, data:wishlistSnapshot("partial", {items:[game("4","Final")]})});
  await ctx.run("poll()");
  await ctx.next();
  ctx.run('removeWishlistTitle("1")');
  await ctx.next();
  assert.equal(ctx.run('items.map(row => row.app_id).join()'), "2,3");
  assert.equal(ctx.get("progress").max, 5);
  assert.equal(ctx.get("progress").value, 3);
  ctx.get("removal-notices").children[0].children[1].listeners.click();
  await ctx.next();
  assert.equal(ctx.run('items.map(row => row.app_id).join()'), "1,2,3,4");
  await ctx.next();
  assert.equal(ctx.run('items.map(row => row.app_id).join()'), "4");
  const id = "a".repeat(32);
  assert.deepEqual(ctx.calls.map(c => c.headers["X-Wishlist-Cursor"]),
    ["start", id+":1:2", id+":1:2", id+":1:3", id+":1:4"]);
});

test("finalized local removal preserves the cursor through append and full recovery", async () => {
  const ctx = pollingSetup();
  const recovered = activeRows(["1","2","3","4"]);
  recovered.data.state = "complete";
  ctx.replies.push(activeRows(["1","2"]), {status:304}, activeRows(["3"], 2), new Error("offline"), recovered);
  await ctx.run("poll()");
  ctx.run('removeWishlistTitle("1")');
  const renders = ctx.run("renders");
  await ctx.next(7000);
  assert.equal(ctx.run("renders"), renders);
  await ctx.next();
  await ctx.next();
  assert.equal(ctx.run('items.map(row => row.app_id).join()'), "2,3");
  assert.equal(ctx.get("progress").value, 3);
  await ctx.next();
  await ctx.next(4000);
  assert.equal(ctx.run('items.map(row => row.app_id).join()'), "2,3,4");
  const id = "a".repeat(32);
  assert.deepEqual(ctx.calls.map(c => c.headers["X-Wishlist-Cursor"]),
    ["start", id+":1:2", id+":1:2", id+":1:3", "start"]);
});

test("completion with every game hidden preserves the empty selection and Undo", async () => {
  const ctx = pollingSetup();
  const final = activeRows([], 1);
  Object.assign(final.data, {state:"complete", total:1});
  ctx.replies.push(activeRows(["1"]), final);
  await ctx.run("setBusy(true); poll()");
  ctx.run('removeWishlistTitle("1")');
  await ctx.next();
  assert.equal(ctx.run("displayedWishlist.data.items.length"), 0);
  assert.match(ctx.get("empty").querySelector("h3").textContent, /All titles removed/);
  ctx.get("removal-notices").firstElementChild.children[1].listeners.click();
  assert.equal(ctx.run("displayedWishlist.data.items[0].app_id"), "1");
});

test("a server reset replaces removed rows and continues with the new generation", async () => {
  const ctx = pollingSetup();
  ctx.replies.push(activeRows(["1","2"]), activeRows(["2","3"], 0, 2), activeRows(["4"], 2, 2));
  await ctx.run("poll()");
  await ctx.next();
  await ctx.next();
  assert.equal(ctx.run('items.map(row => row.app_id).join()'), "2,3,4");
  assert.equal(ctx.calls[2].headers["X-Wishlist-Cursor"], "a".repeat(32)+":2:2");
});

test("out of order or inconsistent suffixes retain the display and force full recovery", async () => {
  const wrongCount = activeRows(["3"], 2);
  wrongCount.data.row_cursor.checked++;
  for (const bad of [activeRows(["3"], 1), activeRows(["3"], 2, 5), activeRows(["3"], 3), wrongCount]) {
    const ctx = pollingSetup();
    ctx.replies.push(activeRows(["1","2"]), bad, activeRows(["1","2","3"]));
    await ctx.run("poll()");
    await ctx.next();
    assert.equal(ctx.run("renders"), 1);
    assert.equal(ctx.run("items.length"), 2);
    await ctx.next();
    assert.equal(ctx.calls[2].headers["X-Wishlist-Cursor"], "start");
    assert.equal(ctx.calls[2].headers["If-None-Match"], undefined);
    assert.equal(ctx.run("items.length"), 3);
  }
});
