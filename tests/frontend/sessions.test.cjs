const assert = require("node:assert/strict");
const {test} = require("node:test");
const {setup} = require("./helpers/setup.cjs");

const challenge = {status:428, error_code:"session_required", error:"Allow cookies for this site."};
const created = {status:202, id:"new-job", token:"new-token"};

function browser(...responses) {
  const calls = [], locks = [];
  let locked = false;
  const ctx = setup({}, {
    window:{navigator:{locks:{async request(name, callback) {
      locks.push(name);
      locked = true;
      try { return await callback(); } finally { locked = false; }
    }}}},
    async fetch(path, options) {
      calls.push({path, body:options.body, authorization:options.headers.Authorization, locked});
      const data = responses.shift();
      if (data instanceof Error) throw data;
      return {ok:data.status < 400, status:data.status, json:async () => data};
    }
  });
  return {calls, locks, post:path => ctx.run(`request("${path}", {
    method:"POST", body:"{}", headers:{Authorization:"Bearer source"}
  })`)};
}

test("all job starts hold the same browser lock until the cookie retry returns", async () => {
  const paths = ["/api/jobs", "/api/creator-jobs", "/api/library-jobs", "/api/jobs/source/currencies"];
  const ctx = browser(...paths.flatMap(() => [challenge, created]));
  for (const path of paths) {
    assert.equal((await ctx.post(path)).id, created.id);
    assert.deepEqual(ctx.calls.slice(-2), Array(2).fill({path, body:"{}", authorization:"Bearer source", locked:true}));
  }
  assert.equal(ctx.locks.length, paths.length);
  assert.equal(new Set(ctx.locks).size, 1);
});

test("blocked cookies produce an actionable error after one retry", async () => {
  const ctx = browser(challenge, challenge);
  await assert.rejects(ctx.post("/api/jobs"), {status:428, message:challenge.error});
  assert.equal(ctx.calls.length, 2);
});

test("never replay ambiguous failures, unrelated preconditions or non-submission requests", async () => {
  for (const failure of [new Error("offline"), {status:429}, {status:428}, {status:503}]) {
    const ctx = browser(failure);
    await assert.rejects(ctx.post("/api/jobs"));
    assert.equal(ctx.calls.length, 1);
  }
  for (const path of ["/api/jobs/id/cancel", "/api/jobs/id/remove", "/api/creators/search"]) {
    const ctx = browser(challenge);
    await assert.rejects(ctx.post(path), {status:428});
    assert.equal(ctx.calls.length, 1);
    assert.equal(ctx.locks.length, 0);
  }
});
