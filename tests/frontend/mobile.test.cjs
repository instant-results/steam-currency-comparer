const assert = require("node:assert/strict");
const {test} = require("node:test");
const { Element, descendants } = require("./helpers/dom.cjs");
const { game } = require("./helpers/fixtures.cjs");
const { setup, removalWishlist } = require("./helpers/setup.cjs");

test("phone cards explain calculated discounts once across storefronts", () => {
  const media = new Element("media");
  media.matches = true;
  const ctx = setup({}, {window:{matchMedia: () => media}});
  const item = game("1", "Portal 2");
  const home = item.comparison.home_price, foreign = item.comparison.alternatives[0];
  const notes = () => {
    ctx.run(`items = [${JSON.stringify(item)}]; render()`);
    return descendants(ctx.get("rows")).filter(el => el.classList.contains("card-discount-note"));
  };
  Object.assign(home, {base_amount:20, discount_percent:50, discount_calculated:false});
  assert.equal(notes().length, 0);
  Object.assign(foreign, {base_amount:10, discount_percent:50, discount_calculated:true});
  assert.equal(notes().length, 1);
  home.discount_calculated = true;
  assert.equal(notes().length, 1);
  foreign.discount_percent = 0;
  foreign.base_amount = foreign.original_amount;
  assert.equal(notes().length, 1);
  home.discount_calculated = false;
  assert.equal(notes().length, 0);
});

test("wishlist rows switch to interactive price cards on phones and back to desktop rows", () => {
  const media = new Element("media");
  media.matches = false;
  const ctx = setup({}, {window:{matchMedia: () => media}});
  const item = game("1", "Portal 2");
  item.comparison.alternatives.push({region:"de", currency:"EUR", original_amount:2, rate_to_home:4, amount_in_home:8});
  item.comparison.is_fair = false;
  ctx.run(`items = [${JSON.stringify(item)}]; render()`);
  const row = () => ctx.get("rows").firstElementChild;
  assert.equal(row().querySelector(".card-details"), null);

  media.matches = true;
  media.dispatchEvent({type:"change"});
  const card = row(), toggle = card.querySelector(".card-details");
  assert.equal(toggle.attributes["aria-label"], "Details for Portal 2");
  assert.equal(toggle.attributes["aria-expanded"], "false");
  assert.equal(card.querySelector(".card-developer").textContent, "Test developer");
  assert.equal(card.querySelector(".card-currency").textContent, "PLN");
  assert.deepEqual(descendants(card).filter(el => el.classList.contains("card-storefront")).map(el => el.textContent),
    ["Poland", "United States", "Germany"]);
  const conclusion = card.querySelector(".card-conclusion");
  assert.equal(conclusion.children[0].textContent, "+2.00 zł");
  assert.equal(conclusion.children[1].textContent, "25.0% pricier in Poland vs DE");
  for (const expanded of [true, false]) {
    toggle.listeners.click();
    assert.equal(card.classList.contains("expanded"), expanded);
    assert.equal(toggle.attributes["aria-expanded"], String(expanded));
  }

  media.matches = false;
  media.dispatchEvent({type:"change"});
  assert.equal(row().querySelector(".card-details"), null);
  assert.equal(row().querySelector(".card-conclusion"), null);
  assert.equal(row().querySelector(".difference-percent").textContent, "+25.0%");
});

test("phone conclusions identify the baseline and cheapest alternative without reversing the signed amount", () => {
  const ctx = setup();
  const cases = [
    [90, 100, "−10.00 zł", "10.0% cheaper in Poland vs DE"],
    [130, 100, "+30.00 zł", "30.0% pricier in Poland vs DE"],
    [100, 100, "0.00 zł", "Same price in Poland vs DE"],
    [1, 0, "+1.00 zł", "pricier in Poland vs DE"],
    [99.99, 100, "−0.01 zł", "<0.1% cheaper in Poland vs DE"],
  ];
  for (const [home, price, amount, description] of cases) {
    const cheapest = {region:"de", amount_in_home:price};
    const comparison = {home_price:{amount:home}, is_fair:home <= price,
      alternatives:[{region:"us", amount_in_home:200}, cheapest]};
    const caption = ctx.run(`cardConclusion(${JSON.stringify(comparison)}, "pl", ${JSON.stringify(cheapest)}, "${amount}")`);
    assert.equal(caption.children[0].textContent, amount);
    assert.equal(caption.children[1].textContent, description);
  }
});

test("phone storefront navigation advances by one price column and follows manual scrolling", () => {
  const ctx = setup(), wrap = ctx.get("card-wrap"), shell = ctx.get("card-shell");
  wrap.clientWidth = 360;
  wrap.querySelector("table").style.setProperty("--region-count", "5");
  const refresh = ctx.run('cardNavigation($("card-wrap"), $("card-shell"))');
  const bar = shell.firstElementChild, [previous, range, next] = bar.children;
  refresh(0);
  assert.equal(bar.hidden, true);
  refresh(360);
  assert.equal(bar.hidden, false);
  assert.equal(previous.disabled, true);
  assert.equal(range.textContent, "Alternatives 1–2 of 5");
  next.listeners.click();
  assert.equal(wrap.scrollLeft, 120);
  wrap.scrollLeft = 360;
  refresh(360);
  assert.equal(range.textContent, "Alternatives 4–5 of 5");
  assert.equal(next.disabled, true);
  previous.listeners.click();
  assert.equal(wrap.scrollLeft, 240);
});

test("touch hold reveals removal without navigating; scrolling cancels and ordinary taps navigate", () => {
  const ctx = removalWishlist();
  const control = ctx.get("rows").children[0].children[0].children[0].children[0];
  const link = control.children[0];
  let revealed = false, prevented = false;
  control.classList.toggle = (name,value) => { if(name === "removal-revealed") revealed=value; };
  const down = {pointerType:"touch",pointerId:1,clientX:20,clientY:20};
  const click = {preventDefault(){prevented=true;},stopPropagation(){}};
  link.listeners.pointerdown(down);
  link.listeners.pointerup(); link.listeners.click(click);
  assert.equal(prevented,false); assert.equal(revealed,false);
  link.listeners.pointerdown(down);
  const hold = [...ctx.timers].find(([id]) => ctx.timerDelays.get(id)===500);
  ctx.timers.delete(hold[0]); ctx.timerDelays.delete(hold[0]); hold[1](); link.listeners.pointerup(); link.listeners.click(click);
  assert.equal(prevented,true); assert.equal(revealed,true);
  assert.equal(ctx.run("items.length"),3);
  ctx.dispatchDocument("pointerdown",{target:ctx.get("search")});
  assert.equal(revealed,false);
  link.listeners.pointerdown(down);
  link.listeners.pointermove({...down,clientY:40});
  assert.equal([...ctx.timerDelays.values()].includes(500),false);
  assert.equal(revealed,false);
  link.listeners.pointerdown(down); link.listeners.pointercancel();
  assert.equal([...ctx.timerDelays.values()].includes(500),false);
});
