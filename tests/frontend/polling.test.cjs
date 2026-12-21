const assert = require("node:assert/strict");
const {test} = require("node:test");
const {setup} = require("./helpers/setup.cjs");
const {wishlistSnapshot} = require("./helpers/fixtures.cjs");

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
    const timer = timers.shift();
    assert.equal(timer?.delay, delay);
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
    {status:304}, {status:200, data:wishlistSnapshot("cancelled")});
  await ctx.run("pollWishlistCurrencies()");
  await ctx.next();
  assert.equal(ctx.reads(), 1);
  assert.equal(ctx.calls[1].headers.Authorization, "Bearer " + "v".repeat(43));
  assert.equal(ctx.calls[1].headers["If-None-Match"], '"update"');
  await ctx.next();
  assert.equal(ctx.run("pendingCurrency"), null);
  assert.equal(ctx.timers.length, 0);
});

for (const flow of ["developer", "publisher", "library", "addition"]) {
  test(flow + " preserves the active comparison on 304 and continues polling", async () => {
    const {creatorSetup, settle, fireCatalogTimer} = require("./helpers/setup.cjs");
    const ctx = creatorSetup({}, flow === "publisher" ? "publisher" : "developer", flow === "library");
    ctx.run(`
      const originalFetch = fetch, validators = [];
      fetch = async (path, options) => {
        if (!path.startsWith("/api/jobs/")) return originalFetch(path, options);
        validators.push(options.headers["If-None-Match"]);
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
    assert.deepEqual(Array.from(ctx.run("validators")), [undefined, '"active"', '"active"']);
  });
}
