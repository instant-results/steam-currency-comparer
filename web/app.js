"use strict";
const $ = (id) => document.getElementById(id);
let items = [], filter = "all", discountFilter = "any", availability = "hide", sort = "arrival", direction = 1, job = null, running = false, demoMode = false, timer = null, lastRequest = null;
let displayedWishlist = null, pendingCurrency = null, retryCurrency = null, wishlistExpired = false;
const rateFormat = new Intl.NumberFormat("en-GB", {minimumFractionDigits: 2, maximumFractionDigits: 12});
const node = (tag, text, className) => { const el = document.createElement(tag); if (text !== undefined) el.textContent = text; if (className) el.className = className; return el; };
// Each tab owns its filter selection and counts, with the same controls and labels.
for (const toolbar of document.querySelectorAll("[data-filter-prefix]")) {
  const block = $("comparison-filters").content.cloneNode(true);
  const prefix = toolbar.dataset.filterPrefix;
  for (const element of block.querySelectorAll("[id]")) element.id = prefix + element.id;
  for (const group of block.querySelectorAll("[aria-labelledby]")) {
    group.setAttribute("aria-labelledby", prefix + group.getAttribute("aria-labelledby"));
  }
  toolbar.after(block.querySelector(".price-stripe"));
  toolbar.append(block);
}
const identityText = {
  en: {
    single: "Steam App ID",
    summary: "Steam App IDs",
    selected: "Selected",
    baseline: country => `${country} (baseline)`,
    regional: countries => countries,
    destination: country => `${country} · Store page`,
    unpriced: country => `${country} · No price`,
  },
  pl: {
    single: "ID aplikacji Steam",
    summary: "Identyfikatory aplikacji Steam",
    selected: "Wybrana aplikacja",
    baseline: country => `${country} (region bazowy)`,
    regional: countries => countries,
    destination: country => `${country} · Strona w sklepie`,
    unpriced: country => `${country} · Brak ceny`,
  }
};
const claimText = {
  active: "Free to keep",
  deadline: date => "Claim by " + date,
  ended: "Offer ended. Recheck prices.",
  unpriced: "Price unavailable",
  uncompared: "Not compared"
};
const listingText = {free: "Free listing", restricted: "Region restricted"};
const matchLabels = {
  add: "+ Add", queued: "Queued", adding: "", added: "✓ Added", retry: "↻ Retry", retryAll: "Retry all"
};
const matchDescriptions = {
  add: game => `Add ${game}`,
  queued: game => `Queued for comparison: ${game}`,
  adding: game => `Adding ${game}`,
  added: game => `Added to comparison: ${game}`,
  retry: game => `Retry adding ${game}`,
  retryAll: game => `Retry all queued games, including ${game}`
};
function comparisonLink(description, locate) {
  const view = node("button", "View in comparison ↓", "view-game");
  view.type = "button";
  view.setAttribute("aria-label", `View in comparison: ${description}`);
  view.addEventListener("click", locate);
  return view;
}
// One viewport stack across tabs. Row payloads exist only in these short-lived entries.
const removalNotices = (() => {
  const entries = [];
  const key = (owner, id) => `${owner}:${id}`;
  function layout() {
    for (const [index, entry] of entries.entries()) entry.element.classList.toggle("removal-notice-compact", entries.length === 4 && index === 0);
  }
  function finish(entry, undo = false) {
    if (!entries.includes(entry)) return;
    const restore = undo && Date.now() < entry.deadline;
    const focused = entry.element.contains(document.activeElement);
    clearTimeout(entry.timer); entries.splice(entries.indexOf(entry), 1); entry.element.remove();
    const callback = restore ? entry.undo : entry.commit, data = entry.data;
    entry.data = entry.undo = entry.commit = entry.element = null;
    callback(data); layout();
    if (focused) (entries.at(-1)?.button || $("wishlist-tab")).focus({preventScroll: true});
  }
  return {
    undo(owner, id) { const entry = entries.find(entry => entry.key === key(owner, id)); if (entry) finish(entry, true); },
    find(owner, id) { return entries.find(entry => entry.key === key(owner, id)); },
    commitOwner(owner) { for (const entry of [...entries]) if (entry.key.startsWith(`${owner}:`)) finish(entry); },
    commitAll() { for (const entry of [...entries]) finish(entry); },
    add(owner, id, name, data, undo, commit, description = `App ID ${id}`) {
      for (const entry of [...entries]) if (Date.now() >= entry.deadline) finish(entry);
      if (entries.length === 4) finish(entries[0]);
      const element = node("div", undefined, "removal-notice"), text = node("div", undefined, "removal-notice-text");
      const title = node("strong", name || `Steam product ${id}`);
      title.title = name || `Steam product ${id}`;
      text.append(title, node("span", `Removed · ${description}`));
      const button = node("button", "Undo", "removal-undo"); button.type = "button";
      button.setAttribute("aria-label", `Undo removal of ${name || id}, ${description}`);
      const progress = node("span", undefined, "removal-countdown"); progress.setAttribute("aria-hidden", "true");
      element.setAttribute("role", "status"); element.append(text, button, progress);
      const entry = {key: key(owner, id), deadline: Date.now() + 7000, data, undo, commit, element, button};
      button.addEventListener("click", () => finish(entry, true));
      entry.timer = setTimeout(() => finish(entry), 7000); entries.push(entry);
      $("removal-notices").append(element); layout();
    }
  };
})();
window.addEventListener?.("pagehide", () => removalNotices.commitAll());

function createTitleRemovals(owner, changed, restoreRow, reportError) {
  const removed = new Set(), committed = new Set();
  // Only catalog removals need to clean up private rows across source jobs.
  const sources = owner === "wishlist" ? null : new Map();
  let syncing = false, retryTimer = null;
  const validId = id => typeof id === "string" && /^[0-9]{1,12}$/.test(id);
  async function sync() {
    if (syncing) return;
    clearTimeout(retryTimer); retryTimer = null; syncing = true;
    let failed = false;
    try {
      await Promise.all([...sources].map(async ([id, source]) => {
        const appIds = [...committed].filter(value => !source.sent.has(value)).slice(0, 1000);
        if (!appIds.length) return;
        try {
          await request(`/api/jobs/${id}/remove`, {method: "POST", keepalive: true, body: JSON.stringify({app_ids: appIds}), headers: {Authorization: `Bearer ${source.token}`}});
          for (const value of appIds) source.sent.add(value);
        } catch (error) {
          if (error.status === 404) sources.delete(id);
          else failed = true;
        }
      }));
    } finally {
      syncing = false;
      const remaining = [...sources.values()].some(source => [...committed].some(id => !source.sent.has(id)));
      if (remaining) retryTimer = setTimeout(sync, failed ? 4000 : 0);
      if (failed) reportError("Title removed locally. Server cleanup will retry when the connection is available.");
    }
  }
  return {
    get size() { return removed.size; },
    has: id => removed.has(id),
    capture(item) {
      const pending = removalNotices.find(owner, item.app_id);
      if (pending) pending.data.item = item;
    },
    filter(items) {
      return items.filter(item => { if (!removed.has(item.app_id)) return true; this.capture(item); return false; });
    },
    pending: id => removalNotices.find(owner, id)?.data,
    pendingIds: () => [...removed].filter(id => removalNotices.find(owner, id)),
    acceptAddition(id) {
      if (committed.delete(id)) removed.delete(id);
    },
    remove(id, name, data) {
      if (removed.has(id)) return;
      if (removed.size >= 10000) { reportError("This comparison has reached its 10,000-title removal limit. Start a fresh comparison to reset it."); return; }
      removed.add(id);
      removalNotices.add(owner, id, name, data, record => { removed.delete(id); restoreRow(record); changed(); },
        () => {
          committed.add(id);
          // The wishlist already hid and saved the exclusion on the initial click.
          if (sources) { queueMicrotask(sync); changed(); }
        });
      changed();
    },
    register(source) {
      if (!sources || !source?.id || !source.token || sources.has(source.id)) return;
      // Cover the default 100 completed and 20 active server job slots.
      if (sources.size >= 120) sources.delete(sources.keys().next().value);
      sources.set(source.id, {token: source.token, sent: new Set()}); if (committed.size) sync();
    },
    exclusions: () => [...committed],
    serialize() {
      const value = {removed: [...removed]};
      if (sources) value.sources = [...sources].map(([id, source]) => ({id, token: source.token}));
      return value;
    },
    restore(value) {
      for (const id of Array.isArray(value?.removed) ? value.removed.slice(0, 10000) : []) if (validId(id)) { removed.add(id); committed.add(id); }
      if (!sources) return; // Discard cleanup credentials saved by older wishlist sessions.
      for (const source of Array.isArray(value?.sources) ? value.sources.slice(-120) : []) {
        if (/^[A-Za-z0-9_-]{32}$/.test(source.id) && /^[A-Za-z0-9_-]{43}$/.test(source.token)) this.register(source);
      }
    }
  };
}
const wishlistArrivalOrder = new Map();
function newWishlistRemovals() {
  return createTitleRemovals("wishlist", () => {
    items = wishlistRemovals.filter(items);
    if (displayedWishlist) displayedWishlist.data.items = items;
    render();
  }, record => {
    items.push(record.item);
    items.sort((a, b) => (wishlistArrivalOrder.get(a.app_id) ?? Infinity) - (wishlistArrivalOrder.get(b.app_id) ?? Infinity));
  }, message => notice(message, true));
}
let wishlistRemovals = newWishlistRemovals();
function filterWishlistSnapshot(data) {
  for (const item of data.items) if (!wishlistArrivalOrder.has(item.app_id)) wishlistArrivalOrder.set(item.app_id, wishlistArrivalOrder.size);
  data.items = wishlistRemovals.filter(data.items);
  return data;
}
function removeWishlistTitle(appId) {
  const item = items.find(value => value.app_id === appId);
  if (!item) return;
  for (const value of items) if (!wishlistArrivalOrder.has(value.app_id)) wishlistArrivalOrder.set(value.app_id, wishlistArrivalOrder.size);
  wishlistRemovals.remove(appId, item.name, {item});
}
const storefronts = JSON.parse(document.documentElement.dataset.storefronts);
const pricesInCurrency = createMoney(storefronts);
const money = pricesInCurrency.format;
const maxComparisons = Object.keys(storefronts).length - 1;
function buildStorefrontControls() {
  for (const [region, value] of Object.entries(storefronts)) {
    for (const [target, name, type] of [["baseline-options", "home", "radio"], ["comparison-options", "region", "checkbox"]]) {
      const label = node("label", undefined, "region"), input = node("input"), caption = node("span", value.currency);
      input.type = type; input.name = name; input.value = region;
      input.checked = name === "home" ? region === "pl" : ["us", "de"].includes(region);
      caption.append(node("small", `${value.currency_name} · ${value.name}`));
      const flag = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      flag.setAttribute("class", "currency-flag"); flag.setAttribute("aria-hidden", "true");
      flag.setAttribute("focusable", "false"); flag.setAttribute("width", "24"); flag.setAttribute("height", "24");
      const artwork = document.createElementNS("http://www.w3.org/2000/svg", "use");
      artwork.setAttribute("href", `/flags.svg#${value.currency === "EUR" ? "eu" : region}`);
      flag.append(artwork);
      label.dataset.storefront = region; label.append(input, caption, flag); $(target).append(label);
    }
  }
}
function filterStorefrontControls() {
  const query = $("currency-search").value.trim().toLocaleLowerCase();
  for (const label of document.querySelectorAll('[data-storefront]')) {
    const region = label.dataset.storefront, value = storefronts[region];
    label.hidden = (label.parentElement?.id === "comparison-options" && region === selectedHome())
      || !`${value.currency} ${value.name} ${value.currency_name}`.toLocaleLowerCase().includes(query);
  }
}
// Shared scheduling for every comparison tab. Restoring jobs may register while
// initialization is held; new jobs claim the idle worker before changing results.
const comparisonCoordinator = (() => {
  const owners = new Set(), holds = new Set(), pending = new Map(), listeners = new Set();
  let scheduled = false;
  const busy = () => owners.size > 0 || holds.size > 0;
  function wake() {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      if (busy()) return;
      for (const [key, task] of [...pending].sort((a, b) => a[1].priority - b[1].priority)) {
        if (busy()) break;
        if (!task.eligible()) continue;
        pending.delete(key);
        task.run();
      }
    });
  }
  function changed() { for (const listener of listeners) listener(); wake(); }
  return {
    get busy() { return busy(); },
    get active() { return owners.size > 0; },
    claim(owner) { if (busy()) return false; owners.add(owner); changed(); return true; },
    setBusy(owner, value) { if (value) owners.add(owner); else owners.delete(owner); changed(); },
    hold(key) { holds.add(key); changed(); return () => { holds.delete(key); changed(); }; },
    whenIdle(key, run, eligible = () => true, priority = 0) { pending.set(key, {run, eligible, priority}); wake(); },
    cancel(key) { pending.delete(key); },
    subscribe(listener) { listeners.add(listener); },
    wake
  };
})();
const wishlistOrders = new Set(["priority", "date_added", "name", "price", "discount", "top_selling", "release_date", "review_score"]);
let resultHome = "pl", preferredComparisons = null;
const additionText = {
  restoreFailed: "Could not restore the full comparison. Retry comparison to recheck the saved games.",
  incomplete: "Could not load all games. Your queue is saved for retry.",
  mixed: "Example games use illustrative prices and rates. Manually added games use live comparison data."
};
const welcomeText = {
  caption: date => `Illustrative prices and exchange rates · Prepared ${date}`,
  empty: "Ready to compare games.",
  loading: "Loading the example comparison…",
  help: "Enter your public Steam profile above to compare your own wishlist.",
  unavailable: "The example could not be loaded.",
  retry: "Retry example ↻",
  live: "Check live prices ↻",
  discount: "Illustrative discount for this example."
};

let automaticExampleDismissed = false;
const baseline = () => storefronts[resultHome];
const unit = () => baseline().currency === "PLN" ? "zł" : baseline().currency;
const formatProvenance = (source) => {
  if (!source) return "";
  if (source === "cache") return "cached";
  if (source === "stale cache" || source === "stale") return "stale";
  if (source === "live") return "live";
  return source;
};
function selectedHome() { return [...document.querySelectorAll('[name="home"]')].find(el => el.checked)?.value || "pl"; }
function currencySelection() {
  return {home: selectedHome(), regions: [...document.querySelectorAll('[name="region"]')].filter(el => el.checked).map(el => el.value)};
}
function currencyLabel(selection) {
  const currencies = selection.regions.map(id => storefronts[id].currency);
  const alternatives = currencies.length > 4 ? `${currencies.length} storefronts`
    : new Intl.ListFormat("en", {style: "long", type: "conjunction"}).format(currencies);
  return `${storefronts[selection.home].currency} against ${alternatives}`;
}
function sameCurrencies(a, b) { return a.home === b.home && a.regions.join(",") === b.regions.join(","); }
let currencyPanelWasActive = false, currencyPanelUsed = false, currencyPanelRestoreSelection = null;
function displayedCurrencySelection() {
  return window.creatorPane?.active ? window.creatorPane.currencyState() : window.libraryPane?.active ? null : displayedWishlist?.request;
}
function setCurrencyPanelExpanded(expanded, discardChanges = false) {
  const body = $("currency-panel-body"), toggle = $("currency-panel-toggle");
  // Return focus before hiding a control used to start a currency update.
  if (!expanded && (body.contains(document.activeElement) || document.activeElement === $("update-currencies"))) toggle.focus();
  body.hidden = !expanded;
  toggle.setAttribute("aria-expanded", String(expanded));
  if (expanded) {
    const selection = currencySelection();
    currencyPanelRestoreSelection = {home: selection.home, regions: [...selection.regions]};
  } else if (discardChanges && !comparisonCoordinator.busy) {
    const selection = displayedCurrencySelection() || currencyPanelRestoreSelection;
    if (selection) {
      preferredComparisons = [...selection.regions];
      document.querySelectorAll('[name="home"]').forEach(el => el.checked = el.value === selection.home);
      document.querySelectorAll('[name="region"]').forEach(el => el.checked = selection.regions.includes(el.value));
      updateSelections();
    }
  }
}
function syncCurrencyPanel(hasComparison) {
  const active = comparisonCoordinator.active;
  // Collapse once per run; reopening during a run remains possible.
  if ((active && !currencyPanelWasActive) || (hasComparison && !currencyPanelUsed)) setCurrencyPanelExpanded(false);
  if (active || hasComparison) currencyPanelUsed = true;
  currencyPanelWasActive = active;
}
function preserveComparisonScroll(update) {
  const x = window.scrollX || 0, y = window.scrollY || 0;
  const wraps = [...document.querySelectorAll('.table-wrap, .page-table thead, .page-table tbody')].map(el => [el, el.scrollLeft]);
  update();
  for (const [el, left] of wraps) el.scrollLeft = left;
  window.scrollTo?.({left: x, top: y, behavior: "instant"});
}
function validCurrencies(value) {
  return value && Object.hasOwn(storefronts, value.home) && Array.isArray(value.regions) && value.regions.length >= 1 && value.regions.length <= maxComparisons
    && new Set(value.regions).size === value.regions.length && value.regions.every(id => Object.hasOwn(storefronts, id) && id !== value.home);
}
function refreshCurrencyAction() {
  const catalog = window.creatorPane?.active;
  const displayed = displayedCurrencySelection();
  syncCurrencyPanel(Boolean(displayed));
  const selected = currencySelection(), button = $("update-currencies");
  const collapsed = $("currency-panel-body").hidden;
  const restore = displayed || currencyPanelRestoreSelection;
  const locked = comparisonCoordinator.busy;
  const pending = !locked && restore && !sameCurrencies(selected, restore);
  const valid = validCurrencies(selected);
  $("currency-panel-toggle").textContent = collapsed ? "Change currencies" : "Cancel";
  button.disabled = !pending || !valid;
  button.hidden = collapsed;

  const help = $("currency-edit-help");
  help.hidden = locked || valid;
  help.textContent = valid ? "" : "Select at least one comparison currency.";

  const reminder = $("wishlist-currencies");
  reminder.hidden = !collapsed || catalog || !displayed || sameCurrencies(selected, displayed);
  if (!reminder.hidden) reminder.textContent = `Displayed: ${currencyLabel(displayed)}`;
  $("currency-update-help").hidden = collapsed || !displayed;
  $("currency-update-help").textContent = displayed ? `Displayed: ${currencyLabel(displayed)}.${!catalog && wishlistExpired ? " Updating currencies will reload this saved comparison." : ""}` : "";
  window.creatorPane?.syncCurrencyReminder();
  window.gameAdditions?.refreshControls();
}
function updateSelections(event) {
  const home = selectedHome();
  const options = [...document.querySelectorAll('[name="region"]')];
  // Baseline conflicts hide preferences temporarily; explicit checkbox edits replace them.
  if (preferredComparisons === null || event?.target?.name === "region") {
    preferredComparisons = options.filter(el => el.checked && el.value !== home).map(el => el.value);
  }
  for (const el of options) el.checked = el.value !== home && preferredComparisons.includes(el.value);
  const selected = options.filter(el => el.checked);
  const count = selected.length;
  if (currencyPanelRestoreSelection === null) currencyPanelRestoreSelection = {home, regions: selected.map(el => el.value)};
  for (const caption of [$("welcome-currencies"), $("library-welcome-currencies")].filter(Boolean)) {
    caption.replaceChildren(node("span", storefronts[home].currency, "welcome-currency"));
    for (const el of selected) caption.append(node("span", "↔"), node("span", storefronts[el.value].currency, "welcome-currency"));
  }
  for (const el of options) {
    el.disabled = comparisonCoordinator.busy || el.value === home;
    el.closest('label').hidden = el.value === home;
  }
  document.querySelectorAll('[name="home"]').forEach(el => el.disabled = comparisonCoordinator.busy);
  window.creatorPane?.refreshControls();
  window.libraryPane?.refreshControls();
  $("analyze").disabled = comparisonCoordinator.busy;
  $("retry").disabled = comparisonCoordinator.busy;
  $("compare-legend").textContent = `Compare ${storefronts[home].currency} with`;
  $("baseline-legend").textContent = `Baseline currency · ${storefronts[home].currency}`;
  $("selection-help").textContent = `${count} of ${maxComparisons} selected · Choose one or more.`;
  $("currency-selection-summary").textContent = count
    ? `Selected: ${currencyLabel({home, regions: selected.map(el => el.value)})}`
    : `Selected: ${storefronts[home].currency} · no comparison currencies`;
  $("select-all-currencies").disabled = comparisonCoordinator.busy || count === maxComparisons;
  $("clear-currencies").disabled = comparisonCoordinator.busy || count === 0;
  filterStorefrontControls();
  refreshCurrencyAction();
}
function showBaseline(home) {
  resultHome = Object.hasOwn(storefronts, home) ? home : "pl";
  $("home-heading").textContent = `PRICE IN ${baseline().name.toUpperCase()}`;
  $("converted-heading").textContent = `CONVERTED TO ${baseline().currency}`;
  $("difference-currency").textContent = baseline().currency;
  $("expensive-label").textContent = `Pricier in ${baseline().name}`;
}
function comparisonRegions(values, fallbackItems = []) {
  return values?.length ? values : fallbackItems.find(item => item.comparison)?.comparison.alternatives.map(price => price.region) || [];
}
function sortControl(text, column, description, extraClass, onSort) {
  const button = node("button", undefined, ("sort " + extraClass).trim());
  button.type = "button";
  button.dataset.sort = column;
  button.setAttribute("aria-label", description);
  const arrow = node("span", "↕", "sort-arrow");
  arrow.setAttribute("aria-hidden", "true");
  button.append(node("span", text), arrow);
  button.addEventListener("click", () => onSort(column));
  return button;
}
function storefrontHeading(region, makeButton, column = "region-" + region) {
  const {name, currency} = storefronts[region];
  const label = node("span", undefined, "storefront-heading");
  label.append(makeButton ? makeButton(currency, column, `price in ${name} (${currency})`) : node("span", currency),
    node("small", name + " · " + region.toUpperCase()));
  return label;
}
function updateStorefronts(target, home, regions, onSort, prefix = "") {
  $(prefix + "home-currency").textContent = storefronts[home].currency;
  $(prefix + "home-description").textContent = storefronts[home].name + " · " + home.toUpperCase();
  // Retain the focused control while prices arrive or the user changes sort direction.
  const key = regions.join(",");
  if (target.dataset.regions === key) return;
  target.dataset.regions = key;
  const makeButton = (text, column, description) =>
    sortControl(text, column, "Sort by " + description, prefix ? "library-sort" : "", onSort);
  target.replaceChildren(...regions.map(region => storefrontHeading(region, makeButton)));
}
const cardLayout = window.matchMedia?.("(max-width: 700px)");
const offerAlignmentFrames = new WeakMap(), offerAlignmentObservers = new WeakMap();
function alignBestOffers(table) {
  if (cardLayout?.matches || !showBestOffers || !table.getBoundingClientRect().width) return;
  // Align the primary bands first; their wrapping establishes the secondary start.
  for (const row of table.querySelectorAll("tbody tr")) {
    if (!row.classList.contains?.("paired-offers")) continue;
    const blocks = [...row.querySelectorAll(".primary-offer")];
    for (const band of ["label", "value", "name"]) row.style.setProperty(`--primary-${band}-height`, "0px");
    for (const band of ["label", "value", "name"]) {
      const height = Math.max(0, ...blocks.map(block => block.querySelector(`.offer-${band}`)?.getBoundingClientRect().height || 0));
      row.style.setProperty(`--primary-${band}-height`, `${height}px`);
    }
  }
  const rows = [...table.querySelectorAll("tbody tr")].map(row => ({row,
    blocks: [...row.querySelectorAll(".best-offer")].filter(block => block.querySelector(".offer-label"))
  })).filter(entry => entry.blocks.length);
  // Reset, measure, then write in batches so wrapping can shrink as well as grow.
  for (const {row, blocks} of rows) {
    for (const band of ["label", "value", "name"]) row.style.setProperty(`--offer-${band}-height`, "0px");
    for (const block of blocks) block.style.setProperty("--offer-align-offset", "0px");
  }
  const measured = rows.map(({row, blocks}) => {
    const labels = blocks.map(block => block.querySelector(".offer-label").getBoundingClientRect());
    const height = selector => Math.max(0, ...blocks.map(block => block.querySelector(selector)?.getBoundingClientRect().height || 0));
    return {row, blocks, labels, top: Math.max(...labels.map(label => label.top)),
      label: Math.max(...labels.map(label => label.height)), value: height(".offer-value"), name: height(".offer-name")};
  });
  for (const entry of measured) {
    for (const band of ["label", "value", "name"]) entry.row.style.setProperty(`--offer-${band}-height`, `${entry[band]}px`);
    entry.blocks.forEach((block, index) => block.style.setProperty("--offer-align-offset", `${entry.top - entry.labels[index].top}px`));
  }
}
function scheduleOfferAlignment(table) {
  if (typeof requestAnimationFrame !== "function") return;
  if (!offerAlignmentObservers.has(table) && typeof ResizeObserver !== "undefined") {
    let previousWidth;
    const observer = new ResizeObserver(entries => {
      const width = entries[0].contentRect.width;
      if (width !== previousWidth) { previousWidth = width; scheduleOfferAlignment(table); }
    });
    observer.observe(table);
    offerAlignmentObservers.set(table, observer);
  }
  if (offerAlignmentFrames.has(table)) return;
  offerAlignmentFrames.set(table, requestAnimationFrame(() => {
    offerAlignmentFrames.delete(table);
    alignBestOffers(table);
  }));
}
function setComparisonLayout(table, home, regions, credits = false) {
  table.classList.toggle("comparison-matrix", true);
  table.classList.toggle("matrix-with-credits", credits);
  const count = String(Math.max(regions.length, 1));
  const area = table.closest?.(".comparison-area");
  area?.classList.toggle("matrix-with-credits", credits);
  // Reserve room for seven-digit amounts without widening ordinary comparisons.
  const largeUnits = region => ["IDR", "VND", "COP"].includes(storefronts[region]?.currency);
  for (const surface of [area, table]) {
    surface?.classList.toggle("wide-baseline", largeUnits(home));
    surface?.classList.toggle("wide-prices", largeUnits(home) || regions.some(largeUnits));
  }
  area?.style.setProperty("--region-count", count);
  table.style.setProperty("--region-count", count);
  table.parentElement?.refreshScrollControls?.();
  scheduleOfferAlignment(table);
}
function cardNavigation(wrap, shell) {
  const bar = node("div", undefined, "card-navigation");
  const range = node("span");
  range.setAttribute("aria-live", "polite");
  function arrow(text, label, step) {
    const button = node("button", text);
    button.type = "button";
    button.setAttribute("aria-label", label);
    button.addEventListener("click", () => {
      const width = wrap.clientWidth / 3;
      wrap.scrollLeft = (Math.round(wrap.scrollLeft / width) + step) * width;
    });
    return button;
  }
  const previous = arrow("←", "Previous storefront", -1);
  const next = arrow("→", "Next storefront", 1);
  bar.append(previous, range, next);
  shell.append(bar);
  return overflow => {
    bar.hidden = !wrap.clientWidth || overflow < 2;
    if (bar.hidden) return;
    const count = Number(wrap.querySelector("table").style.getPropertyValue("--region-count"));
    const first = Math.max(1, Math.min(count - 1, 1 + Math.round(wrap.scrollLeft * 3 / wrap.clientWidth)));
    const text = `Alternatives ${first}–${first + 1} of ${count}`;
    if (range.textContent !== text) range.textContent = text;
    previous.disabled = wrap.scrollLeft < 1;
    next.disabled = wrap.scrollLeft >= overflow - 1;
  };
}

function comparisonJump(panel) {
  const button = node("button", undefined, "comparison-jump");
  const icon = node("span", undefined, "jump-icon");
  icon.setAttribute("aria-hidden", "true");
  button.append(icon, node("span", "Go to top", "jump-label"), node("span", "Top", "jump-label-short"));
  button.type = "button";
  button.title = "Jump to comparison statistics";
  button.hidden = true;
  button.addEventListener("click", () => {
    const summary = panel.querySelector(".summary");
    if (!summary) return;
    const top = window.scrollY + summary.getBoundingClientRect().top - 12;
    summary.setAttribute("tabindex", "-1");
    summary.focus({preventScroll: true});
    window.scrollTo({top, behavior: "auto"});
  });
  return (row, distance) => {
    const cell = row.querySelector(".pinned-game");
    if (!cell) return;
    if (button.parentElement !== cell) cell.prepend(button);
    const opacity = Math.max(0, Math.min(1, distance / 360));
    button.hidden = opacity === 0;
    button.style.opacity = String(opacity);
    button.disabled = opacity < 0.3;
  };
}

function bindComparisonScroll(prefix, wrap) {
  const rail = $(prefix + "-scrollbar"), extent = $(prefix + "-scrollbar-extent");
  const table = wrap.querySelector("table"), shell = rail.parentElement;
  const catalog = wrap.parentElement?.classList.contains("creator-columns");
  const refreshJump = comparisonJump($(prefix + "-panel"));
  const navigation = cardLayout && cardNavigation(wrap, shell);
  const head = table.tHead, body = table.tBodies?.[0];
  const split = !catalog && head && body;
  let cardMode;
  const refreshJumpVisibility = () => {
    if (cardLayout?.matches || !wrap.clientWidth || !head?.rows[1]) return;
    // A catalog table sticks as a whole. Measure its stationary container instead.
    const distance = catalog ? -shell.parentElement.getBoundingClientRect().top - head.rows[0].offsetHeight
      : shell.getBoundingClientRect().bottom - table.getBoundingClientRect().top - head.rows[0].offsetHeight;
    refreshJump(head.rows[1], distance);
  };
  // Only horizontal scrolling needs synchronization. Ignore late events from
  // a programmatic assignment when a new drag has already changed the leader.
  const followers = new Map();
  const surfaces = split ? [head, body, rail] : [wrap, rail];
  function sync(source) {
    for (const other of surfaces) {
      if (other !== source && Math.abs(other.scrollLeft - source.scrollLeft) > .5) {
        other.scrollLeft = source.scrollLeft;
        followers.set(other, other.scrollLeft);
      }
    }
  }
  const refresh = () => {
    const mobile = Boolean(cardLayout?.matches);
    if (split && cardMode !== mobile) {
      // Keep the keyboard scroll target on the element that scrolls at this width.
      cardMode = mobile;
      wrap.tabIndex = mobile ? 0 : -1;
      body.tabIndex = mobile ? -1 : 0;
      body.setAttribute("aria-label", wrap.getAttribute("aria-label"));
    }
    const surface = split && !mobile ? head : wrap;
    const overflow = Math.max(0, surface.scrollWidth - surface.clientWidth);
    if (!Number.isFinite(overflow)) return;
    rail.parentElement.hidden = false;
    if (mobile) {
      navigation(overflow);
      return;
    }
    rail.hidden = overflow < 1;
    rail.parentElement.classList.toggle("without-scrollbar", overflow < 1);
    extent.style.width = `${rail.clientWidth + overflow}px`;
    sync(surface);
    if (head?.rows[1]) {
      // Only the sorting row stays on screen, immediately below the rail.
      const offset = (shell.offsetHeight - head.rows[0].offsetHeight) + "px";
      if (catalog) wrap.parentElement.style.top = offset;
      else head.style.setProperty("--heading-top", offset);
      refreshJumpVisibility();
    }
  };
  for (const surface of surfaces) surface.addEventListener("scroll", () => {
    if (cardLayout?.matches) return;
    const expected = followers.get(surface);
    followers.delete(surface);
    if (expected !== undefined && Math.abs(expected - surface.scrollLeft) < .5) return;
    if (surface === body && !body.childElementCount) return;
    sync(surface);
  });
  if (navigation) wrap.addEventListener("scroll", () => {
    if (cardLayout.matches) refresh();
  });
  window.addEventListener?.("resize", refresh);
  window.addEventListener?.("scroll", refreshJumpVisibility, {passive: true});
  if (typeof ResizeObserver !== "undefined") {
    const observer = new ResizeObserver(refresh);
    observer.observe(wrap);
    observer.observe(table);
    if (head) observer.observe(head);
    if (head?.rows[0]) observer.observe(head.rows[0]);
    observer.observe(shell);
  }
  wrap.refreshScrollControls = refresh;
  refresh();
}
function gameArtwork(appId, sampleName) {
  const frame = node("span", undefined, "game-artwork");
  frame.setAttribute("aria-hidden", "true");
  if (sampleName) {
    const initials = sampleName.split(/\s+/).slice(0, 2).map(word => word[0]).join("");
    frame.append(node("span", initials.toUpperCase(), "artwork-fallback sample-artwork"));
  } else frame.append(node("span", "No artwork", "artwork-fallback"));
  if (!/^[0-9]{1,12}$/.test(String(appId))) return frame;
  const img = node("img");
  img.alt = ""; img.width = 120; img.height = 56;
  img.loading = "lazy"; img.decoding = "async"; img.referrerPolicy = "no-referrer";
  img.addEventListener("error", () => { img.hidden = true; }, {once: true});
  img.src = `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${appId}/header.jpg`;
  frame.append(img);
  return frame;
}
const defaultProfileHelp = $("profile-help").textContent || "";
function showProfile(profile) {
  const personal = profile && profile !== "selection" && profile !== "example";
  $("profile-help").textContent = personal && items.length ? `Loaded wishlist: ${profile}` : defaultProfileHelp;
  currentProfile = profile || "";
  if (profile === "selection") {
    currentProfile = ""; $("profile-attribution").textContent = "Manually selected games";
  } else if (displayedWishlist?.welcome) {
    const date = new Date(displayedWishlist.welcome.prepared_on).toLocaleDateString(undefined, {dateStyle: "medium", timeZone: "UTC"});
    $("profile-attribution").textContent = welcomeText.caption(date);
  } else if (profile === "example" && items.some(item => item.illustrative)) {
    $("profile-attribution").textContent = additionText.mixed;
  } else if (profile === "example") {
    $("profile-attribution").textContent = items.some(item => item.manually_added)
      ? "Curated example wishlist + manually added games" : "Curated sample of games";
  } else if (!profile) {
    $("profile-attribution").textContent = "Saved comparison · profile was not recorded by the earlier app version";
  }
  $("profile-attribution").hidden = Boolean(personal);
}
function restoreRequest(saved) {
  const request = saved?.request;
  const order = request?.order || "priority";
  if (!request || typeof request.identifier !== "string" || request.identifier.length > 200 || !Array.isArray(request.regions) || !request.regions.length || request.regions.length > maxComparisons || !Object.hasOwn(storefronts, request.home || "pl") || !wishlistOrders.has(order) || new Set(request.regions).size !== request.regions.length || request.regions.some(region => !Object.hasOwn(storefronts, region) || region === (request.home || "pl"))) return false;
  preferredComparisons = [...request.regions];
  lastRequest = {identifier: request.identifier, regions: request.regions, home: request.home || "pl", order,
    offer_basis: request.offer_basis === "best" ? "best" : "game",
    ...(Array.isArray(request.app_ids) ? {app_ids: request.app_ids} : {}),
    ...(Array.isArray(request.added_app_ids) ? {added_app_ids: request.added_app_ids} : {})};
  document.querySelectorAll('[name="home"]').forEach(el => el.checked = el.value === lastRequest.home);
  showBaseline(lastRequest.home);
  $("identifier").value = ["example", "selection"].includes(request.identifier) ? "" : request.identifier;
  $("wishlist-order").value = order;
  document.querySelectorAll('[name="region"]').forEach(el => el.checked = request.regions.includes(el.value));
  updateSelections();
  showProfile(request.identifier);
  return true;
}
function isCalculatedDiscount(price) {
  return price.discount_calculated ?? !Number.isInteger(price.discount_percent);
}
function discountLabel(price, negative = false) {
  const calculated = isCalculatedDiscount(price);
  const percent = calculated ? Math.floor(price.discount_percent) : price.discount_percent;
  return `${calculated ? "≈" : ""}${negative && percent > 0 ? "−" : ""}${percent}%`;
}
function saleNote(price, displayUnit, rateToHome = null) {
  const note = node("div", undefined, "sale-note");
  if (price.discount_percent == null || price.base_amount == null) {
    note.append(node("small", "Sale details unavailable"));
  } else if (price.discount_percent > 0 || price.discount_calculated && price.base_amount > (price.amount ?? price.original_amount)) {
    const badge = node("span", discountLabel(price, true), "sale-badge");
    const calculated = isCalculatedDiscount(price);
    if (calculated) badge.classList.add("calculated-discount");
    badge.title = price.source === "Illustrative example" ? welcomeText.discount : calculated
      ? "Calculated by this app from the regular and current prices, rounded down to a whole percentage point."
      : "Discount percentage provided by Steam.";
    const regular = node("div", undefined, "regular-prices");
    if (Number.isFinite(rateToHome) && rateToHome > 0) {
      regular.append(node("s", `${money(price.base_amount_in_home ?? pricesInCurrency.convert(price.base_amount, displayUnit, rateToHome), displayUnit)} ${displayUnit}`),
        node("s", `${money(price.base_amount, price.currency)} ${price.currency}`, "regular-original"));
    } else {
      regular.append(node("s", `${money(price.base_amount, price.currency)} ${displayUnit}`));
    }
    note.append(badge, regular);
  }
  return note;
}
function hasDifferentDiscounts(comparison) {
  if (!comparison) return false;
  const known = [comparison.home_price, ...comparison.alternatives]
    .map(price => price.discount_percent).filter(value => Number.isFinite(value));
  return new Set(known).size > 1;
}
function cheapestAlternative(comparison) {
  return comparison.alternatives.reduce((a, b) => a.amount_in_home <= b.amount_in_home ? a : b);
}
function priceDifference(comparison) {
  if (!comparison) return null;
  const home = comparison.home_price;
  return pricesInCurrency.difference(home.amount, cheapestAlternative(comparison).amount_in_home, home.currency);
}
function percentageDifference(comparison) {
  const home = comparison.home_price;
  return pricesInCurrency.percent(home.amount, cheapestAlternative(comparison).amount_in_home, home.currency);
}
function percentageLabel(value) {
  if (value == null) return "Percentage unavailable";
  const rounded = Math.sign(value) * Math.round(Math.abs(value) * 10) / 10;
  return `${rounded > 0 ? "+" : rounded < 0 ? "−" : ""}${Math.abs(rounded).toFixed(1)}%`;
}
// Every job owns its original exchange rates. A later addition may use another
// publication, or be the first live comparison alongside the static example.
function appendWishlistBatch(previous, source, addition, next) {
  const prior = [...previous.items, ...wishlistRemovals.pendingIds().map(id => wishlistRemovals.pending(id).item)];
  const groups = previous.groups || [{job: source, ids: prior.map(item => item.app_id), rates: previous.rates}];
  const keep = new Set(prior.map(item => item.app_id));
  const active = groups.map(group => ({...group, ids: group.ids.filter(id => keep.has(id))}))
    .filter(group => group.ids.length);
  const offset = prior.reduce((max, item) => Math.max(max, item.index || 0), prior.length);
  const added = addition.items.map((row, i) => ({...row, index: offset + i + 1}));
  active.push({job: next, ids: added.map(item => item.app_id), rates: addition.rates});
  const rates = new Map();
  for (const group of active) for (const rate of group.rates) {
    const key = [rate.currency, rate.rate_to_pln, rate.effective_date, rate.retrieved_at_utc, rate.source].join("|");
    if (!rates.has(key)) rates.set(key, rate);
  }
  const rows = [...previous.items, ...added];
  return {...addition, items: rows, total: rows.length, groups: active, rates: [...rates.values()],
    state: previous.state === "partial" ? "partial" : addition.state,
    warnings: [...new Set([...(previous.warnings || []), ...(addition.warnings || [])])]};
}

// Session storage can be too small for a price matrix. Recover each contributing
// snapshot with its bearer token, without submitting any new price checks.
let wishlistRestore = null;
async function restoreWishlistGroups(groups) {
  try {
    let combined = {items: [], rates: []};
    for (const {job: source, ids} of groups) {
      let data;
      if (source) {
        if (!/^[A-Za-z0-9_-]{32}$/.test(source.id) || !/^[A-Za-z0-9_-]{43}$/.test(source.token)) throw Error();
        data = await request("/api/jobs/" + source.id, {headers: {Authorization: "Bearer " + source.token}});
      } else {
        const snapshot = readWelcomeSnapshot(await request("/welcome.json"), storefronts);
        data = welcomeComparison(snapshot, lastRequest, storefronts, pricesInCurrency);
      }
      const wanted = new Set(ids);
      data.items = data.items.filter(item => wanted.delete(item.app_id));
      if (wanted.size || !["complete", "partial"].includes(data.state)) throw Error();
      combined = appendWishlistBatch(combined, null, data, source);
    }
    displayedWishlist = {request: lastRequest, data: combined};
    applyWishlistSnapshot(combined, lastRequest);
    if (pendingCurrency) resumeWishlistCurrencies();
    else if (!window.gameAdditions?.busy) { setBusy(false); status(combined.state.toUpperCase()); }
  } catch {
    if (pendingCurrency) { resumeWishlistCurrencies(); return; }
    wishlistExpired = true;
    setBusy(false); status("COMPARISON EXPIRED"); notice(additionText.restoreFailed, true);
  }
}
function saveJob(value) {
  const key = "polisher-job";
  try {
    if (!value) { sessionStorage.removeItem(key); return; }
    sessionStorage.setItem(key, JSON.stringify(value));
  } catch (_) {
    // Large price matrices can exceed quota. Keep exclusions and job references
    // so a reload can fetch the rows again without restoring hidden titles.
    if (value?.displayed) {
      try {
        const data = value.displayed.data;
        const groups = data.groups?.map(({job, ids}) => ({job, ids}))
          || (window.gameAdditions?.busy ? [{job: {id: value.id, token: value.token}, ids: data.items.map(item => item.app_id)}] : undefined);
        sessionStorage.setItem(key, JSON.stringify({...value, displayed: undefined, groups}));
        return;
      } catch (_) {}
    }
    // Never leave an older selection in place after a failed write.
    try { sessionStorage.removeItem(key); } catch (_) {}
  }
}
function saveWishlist() {
  if (!displayedWishlist && !job) return;
  const choices = {request: lastRequest, removals: wishlistRemovals.serialize(),
    view: {search: $("search").value, filter, discountFilter, sort, direction, availability}};
  // Restore only the user's choices. Never persist the shared price matrix.
  if (displayedWishlist?.welcome) saveJob({...choices, welcome: true});
  else saveJob({...choices, ...job, displayed: displayedWishlist, pending: pendingCurrency, retryCurrency, expired: wishlistExpired});
}
function applyWishlistSnapshot(data, body) {
  filterWishlistSnapshot(data);
  lastRequest = body; demoMode = body.identifier === "example";
  showBaseline(body.home); items = data.items; showRates(data.rates);
  $("results-title").textContent = demoMode ? "Example price comparison" : "Your price comparison";
  render();
}
function withWishlistExclusions(request) {
  // A pending Undo still needs prices from the new comparison.
  const excluded = wishlistRemovals.exclusions();
  return excluded.length ? {...request, excluded_app_ids: excluded} : request;
}
async function updateWishlistCurrencies(selection = currencySelection()) {
  if (!displayedWishlist || !validCurrencies(selection) || comparisonCoordinator.busy) return;
  if (displayedWishlist.welcome) {
    preserveComparisonScroll(() => {
      setCurrencyPanelExpanded(false);
      displayWelcome(displayedWishlist.welcome, {...lastRequest, ...selection});
    });
    return;
  }
  if (!comparisonCoordinator.claim("wishlist")) return;
  retryCurrency = selection;
  pendingCurrency = {request: {...displayedWishlist.request, ...selection}, job: null};
  setBusy(true); $("cancel").disabled = true; status("UPDATING CURRENCIES", true);
  $("progress").value = 0; $("progress-label").textContent = `Updating to ${currencyLabel(selection)}… Displayed results remain available.`;
  notice(""); saveWishlist();
  try {
    // An addition token covers just its batch. Recreate an explicit selection
    // for a currency change spanning multiple jobs.
    if (!wishlistExpired && !displayedWishlist.data.groups) {
      try {
        pendingCurrency.job = await request(`/api/jobs/${job.id}/currencies`, {method: "POST", body: JSON.stringify(withWishlistExclusions(selection)), headers: {Authorization: `Bearer ${job.token}`}});
      } catch (error) {
        if (error.status !== 404) throw error;
        wishlistExpired = true;
      }
    }
    if (!pendingCurrency.job) {
      const source = pendingCurrency.request.app_ids ? "Recreating the saved selection" : pendingCurrency.request.identifier === "example" ? "Recreating the example" : "Reloading the wishlist";
      $("progress-label").textContent = `${source} with ${currencyLabel(selection)}… Displayed results remain available.`;
      refreshCurrencyAction(); saveWishlist();
      pendingCurrency.job = await request("/api/jobs", {method: "POST", body: JSON.stringify(withWishlistExclusions(pendingCurrency.request))});
    }
    saveWishlist(); $("cancel").disabled = false; pollWishlistCurrencies();
  } catch (error) {
    pendingCurrency = null;
    setBusy(false); status("UPDATE COULD NOT START");
    notice(`${error.message} Displayed results are unchanged. Retry the currency update.`, true);
    saveWishlist();
  }
}
function resumeWishlistCurrencies() {
  const {home, regions} = pendingCurrency.request;
  retryCurrency = {home, regions};
  preferredComparisons = [...regions];
  document.querySelectorAll('[name="home"]').forEach(el => el.checked = el.value === home);
  setBusy(true); status("RECONNECTING", true); saveWishlist(); pollWishlistCurrencies();
}
async function pollWishlistCurrencies(tag) {
  const pending = pendingCurrency;
  if (!pending?.job) return;
  try {
    const {data, scheduleNextPoll} = await pollJob(pending.job, tag, pollWishlistCurrencies, {progressOnly: true});
    if (pendingCurrency !== pending) return;
    if (data === null) { timer = scheduleNextPoll(); return; }
    const terminal = ["complete", "partial", "cancelled", "failed"].includes(data.state);
    $("progress-label").textContent = `Updating to ${currencyLabel(pending.request)}: ${data.message}`;
    $("progress").max = Math.max(data.total, 1);
    $("progress").value = data.checked ?? data.items.length;
    if (data.state === "cancelling") { $("cancel").disabled = true; $("cancel-label").textContent = "Cancelling…"; }
    if (!terminal) { timer = scheduleNextPoll(); return; }
    preserveComparisonScroll(() => {
      pendingCurrency = null;
      if (["complete", "partial"].includes(data.state)) {
        job = pending.job; displayedWishlist = {request: pending.request, data}; retryCurrency = null; wishlistExpired = false;
        applyWishlistSnapshot(data, pending.request);
        notice(data.state === "partial" ? "Currencies updated. Some games could not be compared; retry to check missing prices." : (data.warnings || []).join(" "));
      } else notice(`${data.error || (data.state === "cancelled" ? "Currency update cancelled." : "Currency update failed.")} Displayed results are unchanged. Retry the currency update.`, data.state === "failed");
      setBusy(false); status(data.state.toUpperCase());
      saveWishlist();
    });
  } catch (error) {
    if (error.status === 404) {
      pendingCurrency = null; setBusy(false); status("UPDATE EXPIRED");
      notice("The currency update expired. Displayed results are unchanged. Retry the currency update.", true);
      saveWishlist();
    } else { notice("Connection interrupted. Reconnecting to the currency update; displayed results remain available…", true); timer = setTimeout(pollWishlistCurrencies, 4000); }
  }
}
function notice(text, error = false) {
  const element = $("notice");
  element.textContent = text;
  element.hidden = !text;
  element.classList.toggle("error", error);
}
function setBusy(value) {
  const recheck = !value && lastRequest && displayedWishlist?.data.state === "complete" && !wishlistExpired && !retryCurrency;
  showRecheckHelp($("retry-info"), recheck);
  if (!value) {
    $("retry").textContent = displayedWishlist?.welcome ? welcomeText.live : retryCurrency ? "Retry currency update ↻"
      : recheck ? "Recheck prices ↻" : "Retry comparison ↻";
  }
  running = value; $("analyze").hidden = value; $("cancel").hidden = !value; $("cancel-label").textContent = "Cancel comparison"; $("identifier").disabled = value; $("wishlist-order").disabled = value; comparisonCoordinator.setBusy("wishlist", value); $("progress").hidden = !value; $("progress-label").hidden = !value; $("cancel").disabled = false; $("retry").hidden = value || !lastRequest; window.gameAdditions?.refreshControls(); }
function validTableSort(column, regions) {
  if (["name", "home", "difference", "percentage"].includes(column)) return column;
  return regions.some(region => column === "region-" + region) ? column : "arrival";
}

function sortGames(games, column, direction, home, regions, getItem = game => game) {
  if (column === "arrival") return;
  if (column === "name") {
    games.sort((a, b) => direction * (getItem(a)?.name || a.name).localeCompare(getItem(b)?.name || b.name));
    return;
  }
  const region = column.startsWith("region-") ? column.slice(7) : null;
  const prices = new Map();
  for (const game of games) {
    const item = getItem(game), comparison = item?.comparison;
    let value;
    if (region || column === "home") {
      value = region ? comparison?.alternatives.find(p => p.region === region)?.amount_in_home : comparison?.home_price.amount;
      // A paired offer can have a displayed price even if another region is missing.
      if (!comparison && (showBestOffers || item?.recheck_regions?.length || hasClaim(item)) && item?.best_offers && !item.pending && !item.catalogFree) {
        const offers = offerGroup(item, home, regions), key = region || home;
        if (offers.hasAlternative || item.recheck_regions?.length || hasClaim(item)) value = offers.primary[key]?.amount_in_home;
      }
      if (Number.isFinite(value)) value = pricesInCurrency.convert(value, storefronts[home].currency);
    } else if (comparison) {
      value = column === "percentage" ? percentageDifference(comparison)
        : priceDifference(comparison);
    }
    if (Number.isFinite(value)) prices.set(game, value);
  }
  games.sort((a, b) => {
    const left = prices.get(a), right = prices.get(b);
    if (left == null) return right == null ? 0 : 1;
    return right == null ? -1 : direction * (left - right);
  });
}

function nextTableSort(sort, direction, column) {
  if (sort !== column) return {sort: column, direction: 1};
  return direction === 1 ? {sort: column, direction: -1} : {sort: "arrival", direction: 1};
}
function updateSortIndicators(buttons, sort, direction) {
  for (const button of buttons) button.closest("th").removeAttribute("aria-sort");
  for (const button of buttons) {
    const active = button.dataset.sort === sort;
    const state = active ? (direction === 1 ? "ascending" : "descending") : "none";
    button.setAttribute("aria-pressed", String(active));
    button.setAttribute("data-sort-direction", state);
    button.setAttribute("title", state === "none" ? "Sort lowest to highest (A–Z)" : state === "ascending" ? "Sort highest to lowest (Z–A)" : "Restore original loading order");
    if (active) button.closest("th").setAttribute("aria-sort", state);
  }
}
function status(text, active = false) {
  const complete = text === "COMPLETE" && !active;
  $("status-badge").textContent = text;
  $("status-badge").classList.toggle("active", active);
  $("progress-area").hidden = complete;
  $("count-completion").hidden = !complete;
}
let currentRates = [], currentProfile = "";
const rowCache = new Map();
let showBestOffers = false;
try { showBestOffers = sessionStorage.getItem("polisher-best-offers") === "true"; } catch (_) {}
let primaryOfferMode = "game";
try { primaryOfferMode = sessionStorage.getItem("polisher-primary-offer") === "best" ? "best" : "game"; } catch (_) {}
function selectedOfferBasis() { return showBestOffers ? primaryOfferMode : "game"; }
// Preserve the original observation and remove expired prices from every derived
// view, including CSV generated before a suspended tab's timer has fired.
function currentPrices(item, now = Date.now()) {
  if (!item?.claim_deadlines && !item?.price_deadlines && !item?.offer_deadlines && !item?.play_deadlines) return item;
  const expired = new Set(item.recheck_regions || []);
  const ended = end => Number.isSafeInteger(end) && end * 1000 <= now;
  for (const deadlines of [item.claim_deadlines, item.price_deadlines]) {
    for (const [region, end] of Object.entries(deadlines || {})) {
      if (ended(end)) expired.add(region);
    }
  }
  const endedOffers = Object.keys(item.offer_deadlines || {}).filter(region => ended(item.offer_deadlines[region]));
  const endedTrials = Object.keys(item.play_deadlines || {}).filter(region => ended(item.play_deadlines[region]));
  if (!expired.size && !endedOffers.length && !endedTrials.length) return item;
  const statuses = {...item.storefront_status};
  for (const region of endedTrials) {
    if (statuses[region]) statuses[region] = {...statuses[region], play_access: "unknown"};
  }
  item = {...item, storefront_status: statuses};
  if (!expired.size && !endedOffers.length) return item;
  const defaults = {...item.default_prices}, offers = {...item.best_offers};
  // Keep the already converted figures even if the snapshot stored them
  // only on the comparison that is about to lose its verdict.
  const home = item.comparison?.home_price;
  if (home?.region) defaults[home.region] ??= home;
  for (const price of item.comparison?.alternatives || []) {
    defaults[price.region] = {...price, amount: price.original_amount, ...defaults[price.region]};
  }
  for (const region of endedOffers) {
    offers[region] = {status: "expired"};
    if (!defaults[region] && statuses[region]?.game.pricing !== "free_listing") expired.add(region);
  }
  const expiredRoute = route => ({...route, availability:"unknown", reason:"expired", pricing:"missing", promotion:"unknown"});
  for (const region of new Set([...endedOffers, ...expired])) {
    const status = statuses[region];
    if (!status) continue;
    statuses[region] = {...status, offer: expiredRoute(status.offer),
      game: expired.has(region) ? expiredRoute(status.game) : status.game};
  }
  if (!expired.size) return {...item, best_offer_comparison: null, best_offers: offers};
  for (const region of expired) {
    delete defaults[region];
    offers[region] = {status: "expired"};
  }
  return {...item, originalItem: undefined, comparison: null, best_offer_comparison: null, is_free: false,
    default_prices: defaults, best_offers: offers, recheck_regions: [...expired],
    skipped: {category: "recheck_required", reason: claimText.ended, region: [...expired][0], retryable: true}};
}

// Each view owns at most one timer. Waking a background tab never starts a job.
const claimTimers = new Map();
function scheduleClaimExpiry(rows, redraw) {
  const prior = claimTimers.get(redraw);
  if (prior) clearTimeout(prior.timer);
  claimTimers.delete(redraw);
  const now = Date.now();
  let next = Infinity;
  for (const item of rows) {
    for (const deadlines of [item.claim_deadlines, item.price_deadlines, item.offer_deadlines, item.play_deadlines]) {
      if (!deadlines) continue;
      for (const end of Object.values(deadlines)) {
        if (Number.isSafeInteger(end) && end * 1000 > now) next = Math.min(next, end * 1000);
      }
    }
  }
  if (Number.isFinite(next)) {
    const timer = setTimeout(redraw, Math.min(next - now, 2147483647));
    claimTimers.set(redraw, {timer, next});
  }
}
function checkClaimTimers() {
  for (const [redraw, {next}] of [...claimTimers]) if (next <= Date.now()) redraw();
}
document.addEventListener("visibilitychange", checkClaimTimers);
window.addEventListener?.("pageshow", checkClaimTimers);

function activeClaim(item, region) {
  return item?.storefront_status?.[region]?.game.promotion === "free_to_keep";
}
function hasClaim(item) {
  return Object.values(item?.storefront_status || {}).some(status => status.game.promotion === "free_to_keep");
}
function claimBlock(item, region) {
  const block = node("div", undefined, "claim-active");
  block.append(node("strong", claimText.active));
  const price = item.default_prices?.[region];
  if (price?.base_amount > 0) {
    block.append(node("span", "−100%", "sale-badge"),
      node("s", money(price.base_amount, price.currency) + " " + price.currency, "regular-prices"));
  }
  const end = item.claim_deadlines?.[region];
  if (Number.isSafeInteger(end)) {
    const date = new Intl.DateTimeFormat(document.documentElement.lang || "en-GB", {
      year:"numeric", month:"short", day:"numeric", hour:"2-digit", minute:"2-digit",
      timeZone:"UTC", timeZoneName:"short"
    }).format(end * 1000);
    block.append(node("small", claimText.deadline(date)));
  }
  return block;
}
function offerGroup(item, home, regions) {
  item = currentPrices(item.originalItem || item);
  const defaults = {}, best = {}, factors = {}, chosen = {};
  let hasPair = false, hasAlternative = false;
  const c = item.comparison;
  for (const region of [home, ...regions]) {
    const converted = c?.alternatives.find(price => price.region === region);
    const saved = item.default_prices?.[region] || (region === home ? c?.home_price : converted && {...converted, amount: converted.original_amount});
    const price = saved && {...saved, currency: saved.currency || storefronts[region].currency, region};
    const raw = item.best_offers?.[region];
    factors[region] = region === home ? 1 : converted?.rate_to_home ?? price?.rate_to_home ?? raw?.rate_to_home
      ?? item.best_offer_comparison?.alternatives.find(price => price.region === region)?.rate_to_home
      ?? (raw?.price?.amount > 0 && Number.isFinite(raw.amount_in_home) ? raw.amount_in_home / raw.price.amount : null);
    const localAmount = amount => Number.isFinite(factors[region])
      ? pricesInCurrency.convert(amount, storefronts[home].currency, factors[region]) : null;
    const displayed = region === home ? c?.home_price.amount : converted?.amount_in_home;
    defaults[region] = price ? {kind: "game", id: localAppId(item, region), name: item.name, price, source: price.source,
      amount_in_home: displayed ?? price.amount_in_home ?? localAmount(price.amount), status: "available"} : null;
    const free = item.storefront_status?.[region]?.game.pricing === "free_listing";
    const candidate = !free && raw?.status === "available" && ["bundle", "package"].includes(raw.kind)
      && Number.isSafeInteger(raw.id) && raw.id > 0 && Number.isFinite(raw.price?.amount) && raw.price.amount >= 0
      && raw.price.currency === storefronts[region].currency && (!price || raw.price.amount < price.amount);
    if (candidate) {
      const base = price?.base_amount;
      const percent = Number.isFinite(base) && base > 0 ? (base - raw.price.amount) / base * 100 : null;
      best[region] = {...raw, amount_in_home: raw.amount_in_home ?? localAmount(raw.price.amount), price: {...raw.price, base_amount: base ?? null, discount_percent: percent,
        discount_calculated: true, effective_discount: true}};
      hasAlternative = true;
      hasPair ||= Boolean(price);
    } else best[region] = defaults[region];
    chosen[region] = selectedOfferBasis() === "best" ? best[region] : defaults[region];
  }
  function comparison(offers) {
    if (!regions.length || ![home, ...regions].every(region => Number.isFinite(offers[region]?.amount_in_home))) return null;
    const homePrice = {...offers[home].price, amount: offers[home].amount_in_home};
    const alternatives = regions.map(region => ({...offers[region].price, region,
      original_amount: offers[region].price.amount, amount_in_home: offers[region].amount_in_home, rate_to_home: factors[region]}));
    return {app_id: item.app_id, name: item.name, home_price: homePrice, alternatives,
      is_fair: alternatives.every(price => homePrice.amount <= price.amount_in_home)};
  }
  return {defaults, best, factors, primary: chosen, hasPair, hasAlternative,
    comparison: comparison(chosen), defaultComparison: comparison(defaults), bestComparison: comparison(best)};
}
function displayItem(item, home, regions) {
  item = currentPrices(item);
  if (!item || item.pending || item.catalogFree || item.recheck_regions?.length || selectedOfferBasis() !== "best") return item;
  const group = offerGroup(item, home, regions);
  return {...item, originalItem: item.originalItem || item, comparison: group.comparison, skipped: group.comparison ? null : item.skipped};
}
function regionalPriceLine(converted, currency, original, originalCurrency) {
  const line = node("span", undefined, "regional-price-line");
  line.append(node("span", `${money(converted, currency)} ${currency}`, "converted-price"));
  const native = node("small", undefined, "original-price");
  native.append(node("span", money(original, originalCurrency), "original-price-amount"), node("span", originalCurrency, "original-price-currency"));
  line.append(native);
  return line;
}
function offerPriceBlock(offer, converted, currency, originalPrice, rateToHome, label) {
  const block = node("div", undefined, "best-offer");
  block.append(node("small", label, "offer-label"));
  if (!offer?.price) {
    block.append(node("small", offer?.status === "subscription_unsupported" ? "Subscription offer not compared" : "Offer unavailable", "offer-value offer-unavailable"));
    return block;
  }
  const value = originalPrice ? regionalPriceLine(converted, currency, originalPrice.amount, originalPrice.currency)
    : node("span", `${money(converted, currency)} ${currency}`, "offer-price");
  value.className += " offer-value";
  block.append(value);
  const link = node("a", offer.kind === "game" ? "Game only" : `${offer.name} (${offer.kind})`, "offer-name");
  if (offer.kind === "game" || ["bundle", "package"].includes(offer.kind) && Number.isSafeInteger(offer.id) && offer.id > 0) {
    link.href = `https://store.steampowered.com/${offer.kind === "game" ? "app" : offer.kind === "bundle" ? "bundle" : "sub"}/${encodeURIComponent(offer.id)}/`;
    link.target = "_blank"; link.rel = "noopener noreferrer";
  }
  block.title = `${money(offer.price.amount, offer.price.currency)} ${offer.price.currency} · ${formatProvenance(offer.source)} · Currency: ${offer.currency_basis || "storefront context"}`;
  if (offer.price.effective_discount) {
    block.append(link);
    const note = node("div", undefined, "sale-note effective-discount-note");
    if (offer.price.discount_percent == null) note.append(node("small", "Effective discount unavailable"));
    else {
      const badge = node("span", `≈${money(offer.price.discount_percent).replace(/\.00$/, "")}% effective`, "sale-badge effective-discount");
      badge.title = "Savings against the regular standalone game price when buying this offer. This is not the bundle's advertised discount.";
      note.append(badge, node("small", `vs game normally ${money(offer.price.base_amount, offer.price.currency)} ${offer.price.currency}`));
    }
    block.append(note);
  } else {
    if (offer.price.base_amount == null) block.append(node("small", "Regular-price discount unavailable"));
    else block.append(saleNote(offer.price, currency, rateToHome));
    block.append(link);
  }
  return block;
}
const cheapestAlternativeLabel = "Cheapest alternative storefront:";
function listingLabel(item, region) {
  const game = item.storefront_status?.[region]?.game;
  if (game?.pricing === "free_listing") return listingText.free;
  if (game?.availability === "restricted") return listingText.restricted;
  return claimText.unpriced;
}
function appendBestOffers(tr, item, home, regions) {
  if (!showBestOffers || item.pending || item.catalogFree) return;
  const raw = item.originalItem || item;
  if (!raw.best_offers) { tr.children[0].append(node("small", "Refresh comparison to load Steam best offers.", "offer-refresh")); return; }
  const group = offerGroup(raw, home, regions);
  if (!group.hasAlternative) return;
  tr.classList.toggle("paired-offers", group.hasPair);
  const currency = storefronts[home].currency === "PLN" ? "zł" : storefronts[home].currency;
  const primaryBest = selectedOfferBasis() === "best";
  const secondary = primaryBest ? group.defaults : group.best;
  const showSecondary = group.hasPair || !primaryBest;
  const blockFor = (region, primary) => {
    const offer = (primary ? group.primary : secondary)[region];
    if (activeClaim(raw, region)) {
      const block = node("div", undefined, primary ? "primary-offer" : "best-offer");
      if (primary) block.append(node("small", primaryBest ? "Primary · best offer" : "Primary · game", "offer-label"),
        claimBlock(raw, region));
      return block;
    }
    const ended = raw.recheck_regions?.includes(region);
    if (ended || (!offer && item.catalogMixedFree)) {
      const block = node("div", undefined, primary ? "primary-offer" : "best-offer");
      if (primary) block.append(node("small", primaryBest ? "Primary · best offer" : "Primary · game", "offer-label"),
        node("span", ended ? claimText.ended : listingLabel(item, region), ended ? "claim-ended" : "skip-reason listing-status"));
      return block;
    }
    const converted = Number.isFinite(offer?.amount_in_home);
    const block = offerPriceBlock(offer, offer?.amount_in_home ?? offer?.price?.amount,
      converted ? currency : storefronts[region].currency, region !== home && converted ? offer?.price : null,
      region !== home && converted ? group.factors[region] : null,
      primary ? primaryBest ? "Primary · best offer" : "Primary · game" : primaryBest ? "Game price" : "Steam best offer");
    if (primary) block.className = "primary-offer";
    return block;
  };
  for (const cell of [tr.children[1], tr.children[2], tr.children[3]]) cell.textContent = "";
  tr.children[1].classList.toggle("claim-ended", false);
  tr.children[1].replaceChildren(blockFor(home, true));
  if (showSecondary) tr.children[1].append(blockFor(home, false));
  const alternatives = node("div", undefined, "foreign");
  const otherAlternatives = node("div", undefined, "foreign");
  for (const region of regions) {
    alternatives.append(blockFor(region, true));
    if (showSecondary) otherAlternatives.append(blockFor(region, false));
  }
  tr.children[2].replaceChildren(alternatives);
  if (showSecondary) tr.children[2].append(otherAlternatives);
  const difference = (comparison, primary) => {
    const block = node("div", undefined, `${primary ? "primary-offer" : "best-offer"} offer-difference${comparison ? comparison.is_fair ? " offer-fair" : " offer-pricier" : ""}`);
    block.append(node("small", primary ? "Primary comparison" : "Secondary comparison", "offer-label"));
    if (comparison) {
      const cheapest = cheapestAlternative(comparison);
      const amount = priceDifference(comparison);
      const signedAmount = `${amount > 0 ? "+" : amount < 0 ? "−" : ""}${money(Math.abs(amount), currency)} ${currency}`;
      if (cardLayout?.matches) block.append(cardConclusion(comparison, home, cheapest, signedAmount));
      else block.append(node("span", signedAmount, "offer-value"),
        node("small", percentageLabel(percentageDifference(comparison))),
        node("small", `${cheapestAlternativeLabel} ${storefronts[cheapest.region].name}`, "offer-name"));
    } else block.append(node("small", "Not all storefront offers could be compared", "offer-value offer-unavailable"));
    return block;
  };
  if (raw.recheck_regions?.length || item.catalogMixedFree) {
    tr.children[3].textContent = claimText.uncompared;
    return;
  }
  tr.children[3].replaceChildren(difference(group.comparison, true));
  if (showSecondary) tr.children[3].append(difference(primaryBest ? group.defaultComparison : group.bestComparison, false));
}
const touchRemoval = (() => {
  let active = null, cancelHold = null;
  function hide() {
    cancelHold?.(); cancelHold = null;
    active?.classList.toggle("removal-revealed", false); active = null;
  }
  document.addEventListener("pointerdown", event => {
    if (active && !active.contains(event.target)) hide();
  });
  window.addEventListener?.("scroll", hide, true);
  window.addEventListener?.("blur", hide);
  return {hide, bind(control, link) {
    let timer = null, origin = null, suppressClick = false, touch = false;
    const cancel = () => { clearTimeout(timer); timer = null; origin = null; };
    link.addEventListener("pointerdown", event => {
      touch = event.pointerType === "touch" || event.pointerType === "pen";
      if (!touch || event.isPrimary === false) return;
      hide(); suppressClick = false;
      link.setPointerCapture?.(event.pointerId);
      origin = {x:event.clientX,y:event.clientY,id:event.pointerId}; cancelHold = cancel;
      timer = setTimeout(() => {
        timer = null; suppressClick = true; active = control;
        control.classList.toggle("removal-revealed", true);
        $("touch-removal-hint").hidden = true;
        try { sessionStorage.setItem("polisher-touch-removal-hint", "seen"); } catch (_) {}
      }, 500);
    });
    link.addEventListener("pointermove", event => {
      if (origin && Math.hypot(event.clientX-origin.x,event.clientY-origin.y) > 10) {
        suppressClick = true; hide();
      }
    });
    link.addEventListener("pointerup", cancel);
    link.addEventListener("pointercancel", () => { suppressClick = true; hide(); });
    link.addEventListener("click", event => {
      if (suppressClick) { event.preventDefault(); event.stopPropagation(); suppressClick = false; }
    });
    link.addEventListener("contextmenu", event => { if (touch) event.preventDefault(); });
    if (window.matchMedia?.("(hover: none), (pointer: coarse)").matches) {
      try { $("touch-removal-hint").hidden = sessionStorage.getItem("polisher-touch-removal-hint") === "seen"; } catch (_) {}
    }
  }};
})();
// Cards reuse the table's price nodes, purchase links and single scroll surface.
function preparePriceCard(row, item, home, regions) {
  const [title, baselineCell, alternatives] = row.children;
  const toggle = node("button", undefined, "card-details");
  toggle.type = "button";
  toggle.setAttribute("aria-expanded", "false");
  toggle.setAttribute("aria-label", `Details for ${item.name || item.app_id}`);
  toggle.addEventListener("click", () => {
    toggle.setAttribute("aria-expanded", String(row.classList.toggle("expanded")));
  });
  title.prepend(toggle);
  if (title.querySelector(".wishlist-credits") && item.developers?.length) {
    title.querySelector(".game-title").append(node("small", item.developers.join(", "), "card-developer"));
  }
  const primary = baselineCell.querySelector(".primary-offer");
  if (primary) title.append(node("small", primary.querySelector(".offer-label").textContent, "card-basis"));
  if (!item.comparison && !primary && !item.recheck_regions?.length && !item.catalogMixedFree && !hasClaim(item)) {
    row.classList.add("uncompared-card");
    return;
  }
  if (row.querySelector(".calculated-discount")) {
    title.append(node("small", "≈ Discount calculated from regular and current prices.", "card-discount-note"));
  }
  const label = region => node("span", storefronts[region].name, "card-storefront");
  (primary || baselineCell).prepend(label(home));
  // Only add the ISO code when the price itself uses a different symbol.
  if (storefronts[home].currency === "PLN") {
    const currency = () => node("small", storefronts[home].currency, "card-currency");
    if (primary) {
      for (const price of baselineCell.querySelectorAll(".offer-price")) price.after(currency());
    } else baselineCell.querySelector(".sale-note")?.before(currency());
  }
  const prices = alternatives.firstElementChild.children;
  regions.forEach((region, index) => prices[index].prepend(label(region)));
}

function cardConclusion(comparison, home, cheapest, amount) {
  const caption = node("span", undefined, "card-conclusion");
  const percent = percentageDifference(comparison);
  let change = "";
  if (percent != null) {
    const magnitude = percentageLabel(percent).replace(/^[+−]/, "");
    change = magnitude === "0.0%" ? "<0.1% " : magnitude + " ";
  }
  const relation = comparison.home_price.amount === cheapest.amount_in_home ? "Same price"
    : change + (comparison.is_fair ? "cheaper" : "pricier");
  caption.append(node("strong", amount), node("span", `${relation} in ${storefronts[home].name} vs ${cheapest.region.toUpperCase()}`));
  return caption;
}

function localAppId(item, region) {
  return item.storefront_evidence?.[region]?.app_id || item.app_id;
}
function regionalAppUrl(id, region) {
  return `https://store.steampowered.com/app/${encodeURIComponent(id)}/?cc=${encodeURIComponent(region)}`;
}
let identitySequence = 0;
let activeIdentity = null;
function hideIdentity() {
  if (!activeIdentity) return;
  const {tip} = activeIdentity;
  tip.hidePopover?.();
  tip.hidden = true;
  activeIdentity = null;
}
document.addEventListener("pointerdown", event => {
  if (activeIdentity && !activeIdentity.anchor.contains(event.target) && !activeIdentity.tip.contains(event.target)) hideIdentity();
});
document.addEventListener("keydown", event => { if (event.key === "Escape") hideIdentity(); });
window.addEventListener?.("scroll", event => { if (activeIdentity && event.target !== activeIdentity.tip) hideIdentity(); }, true);
window.addEventListener?.("resize", hideIdentity);
window.addEventListener?.("blur", hideIdentity);

function appendRegionalIdentity(title, item, home, regions, anchors) {
  const polish = document.documentElement.lang?.split("-")[0] === "pl";
  const text = polish ? identityText.pl : identityText.en;
  const mapping = node("div", undefined, "regional-id-grid");
  if (item.regional_identity) {
    appendRegionalGroups(mapping, item, home, regions, text, polish);
  } else {
    mapping.append(node("span", item.app_id, "regional-app-id"), node("span", text.single));
  }
  const tip = node("div", undefined, "regional-identity");
  tip.id = `regional-identity-${++identitySequence}`;
  tip.setAttribute("role", "tooltip");
  tip.setAttribute("popover", "manual");
  tip.hidden = true;
  if (item.regional_identity) tip.append(node("strong", text.summary));
  tip.append(mapping);
  title.append(tip);
  function show(anchor) {
    if (activeIdentity?.anchor === anchor) return;
    hideIdentity();
    activeIdentity = {anchor, tip};
    tip.hidden = false;
    tip.showPopover?.();
    const box = anchor.getBoundingClientRect();
    const margin = 8;
    const x = box.left + (box.width - tip.offsetWidth) / 2;
    const y = box.top - tip.offsetHeight;
    tip.style.left = Math.max(margin, Math.min(x, window.innerWidth - tip.offsetWidth - margin)) + "px";
    tip.style.top = (y >= margin ? y : Math.min(box.bottom, window.innerHeight - tip.offsetHeight - margin)) + "px";
  }
  for (const anchor of anchors) {
    anchor.setAttribute("aria-describedby", tip.id);
    let touchPreview = false;
    anchor.addEventListener("pointerenter", event => { if (event.pointerType === "mouse") show(anchor); });
    anchor.addEventListener("pointerleave", event => {
      if (event.pointerType === "mouse" && activeIdentity?.anchor === anchor
          && document.activeElement !== anchor && !tip.contains(event.relatedTarget)) hideIdentity();
    });
    anchor.addEventListener("focus", () => show(anchor));
    anchor.addEventListener("blur", () => { if (activeIdentity?.anchor === anchor) hideIdentity(); });
    anchor.addEventListener("pointerdown", event => {
      touchPreview = ["touch", "pen"].includes(event.pointerType) && activeIdentity?.anchor !== anchor;
    });
    anchor.addEventListener("click", event => {
      if (touchPreview && event.detail && !event.defaultPrevented) {
        event.preventDefault();
        show(anchor);
      }
      touchPreview = false;
    });
  }
  tip.addEventListener("pointerleave", event => {
    if (event.pointerType === "mouse" && activeIdentity?.tip === tip
        && !activeIdentity.anchor.contains(event.relatedTarget) && document.activeElement !== activeIdentity.anchor) hideIdentity();
  });
}

function appendRegionalGroups(mapping, item, home, regions, text, polish) {
  const countries = polish ? new Intl.DisplayNames(["pl"], {type:"region"}) : null;
  const groups = new Map();
  function group(label, id, country) {
    const key = label + ":" + id;
    if (!groups.has(key)) groups.set(key, {label, id, names:[]});
    groups.get(key).names.push(country);
  }
  let baselineId;
  for (const region of [home, ...regions]) {
    const identity = item.regional_identity[region];
    const country = countries?.of(region.toUpperCase()) || storefronts[region].name;
    const compared = region === home ? item.comparison?.home_price
      : item.comparison?.alternatives.find(price => price.region === region);
    if (compared || item.default_prices?.[region] || item.best_offers?.[region]?.price) {
      const id = localAppId(item, region);
      if (region === home) baselineId = id;
      group("regional", id, region === home ? text.baseline(country) : country);
    }
    if (["store_override", "unpriced_parent", "unpriced_child"].includes(identity?.reason)) {
      group(identity.reason === "store_override" ? "destination" : "unpriced", identity.target_app_id, country);
    }
  }
  function addRow(id, label) {
    mapping.append(node("span", id, "regional-app-id"), node("span", label));
  }
  if (baselineId !== item.app_id) addRow(item.app_id, text.selected);
  for (const {label, id, names} of groups.values()) {
    addRow(id, text[label](names.join(", ")));
  }
}

function comparisonRow(item, resultHome, showWishlistCredits = false, selectedRegions = null, onRemove = null) {
  const regions = selectedRegions?.length ? selectedRegions : item.comparison?.alternatives.map(p => p.region)
    || Object.keys(item.best_offers || {}).filter(region => region !== resultHome);
  item = displayItem(item, resultHome, regions);
  const baseline = () => storefronts[resultHome];
  const unit = () => baseline().currency === "PLN" ? "zł" : baseline().currency;
  const tr = node("tr"), title = node("td");
  tr.dataset.appId = item.app_id;
  const link = node("a", undefined, "game-name"), artwork = gameArtwork(item.app_id, item.illustrative && item.name), gameTitle = node("span", (item.name || `Steam product ${item.app_id}`) + " ↗", "game-title");
  link.append(artwork, gameTitle); link.href = `https://store.steampowered.com/app/${encodeURIComponent(item.app_id)}/`; link.target = "_blank"; link.rel = "noopener noreferrer";
  const identityAnchors = [link];
  if (item.manually_added) gameTitle.append(node("small", "Manually added", "manual-game-label"));
  if (onRemove) {
    const identity = node("div", undefined, "game-name"), control = node("span", undefined, "game-artwork-control");
    const artworkLink = node("a"); artworkLink.href = link.href; artworkLink.target = link.target; artworkLink.rel = link.rel;
    artworkLink.setAttribute("aria-label", `Open ${item.name || item.app_id} on Steam`); artworkLink.append(artwork);
    const button = node("button", undefined, "remove-title"); button.type = "button";
    button.title = `Remove ${item.name || item.app_id} from comparison`;
    button.setAttribute("aria-label", button.title);
    button.append(node("span", undefined, "offer-help-close-icon")); button.children[0].setAttribute("aria-hidden", "true");
    button.addEventListener("click", event => {
      const keyboard = event.detail === 0;
      const siblings = [...tr.parentElement.children], index = siblings.indexOf(tr);
      const next = siblings[index + 1] || siblings[index - 1];
      touchRemoval.hide();
      onRemove(item.app_id);
      if (keyboard) (next?.querySelector(".remove-title") || $("wishlist-tab")).focus({preventScroll: true});
    });
    control.append(artworkLink, button); touchRemoval.bind(control, artworkLink); link.className = "game-title-link"; link.replaceChildren(gameTitle);
    identityAnchors.push(artworkLink);
    identity.append(control, link); title.append(identity);
  } else title.append(link);
  tr.append(title);
  if (showWishlistCredits) {
    const credits = node("small", undefined, "catalog-credit wishlist-credits");
    for (const [field, label] of [["developers", "Developer"], ["publishers", "Publisher"]]) {
      const names = item[field];
      const credit = Array.isArray(names) && names.length ? names.join(", ") : item.pending ? "Loading…" : "Unavailable";
      credits.append(node("span", `${label}: `, "credit-label"), node("span", credit, "credit-names"));
    }
    if (item.metadata_source) credits.title = `Credits: ${formatProvenance(item.metadata_source)}`;
    title.append(credits);
  }
  if(item.comparison) {
    const c = item.comparison;
    if (hasDifferentDiscounts(c)) {
      const badge = node("span", "Different regional discounts", "regional-discount-badge");
      const values = [{...c.home_price, region: c.home_price.region || resultHome}, ...c.alternatives].map(price =>
        `${price.region.toUpperCase()}: ${Number.isFinite(price.discount_percent) ? discountLabel(price) + " off" : "sale details unavailable"}`);
      badge.title = values.join(" · ") + (item.illustrative ? "" : ". Observed discounts differ; regional prices may have been checked at different times.");
      title.append(badge);
    }
    const home = node("td", `${money(c.home_price.amount, baseline().currency)} ${unit()}`, "price");
    const homeProvenance = formatProvenance(c.home_price.source);
    if (homeProvenance) home.title = homeProvenance;
    if (activeClaim(item, resultHome)) home.replaceChildren(claimBlock(item, resultHome));
    else home.append(saleNote(c.home_price, unit()));
    tr.append(home);
    const td = node("td"), alternatives = node("div", undefined, "foreign");
    for (const region of regions) {
      const p = c.alternatives.find(value => value.region === region);
      if (!p) { alternatives.append(node("span", "Price unavailable")); continue; }
      const price = node("span");
      if (activeClaim(item, region)) {
        price.append(claimBlock(item, region)); alternatives.append(price); continue;
      }
      price.append(regionalPriceLine(p.amount_in_home, unit(), p.original_amount, p.currency));
      const altProvenance = formatProvenance(p.source);
      price.title = `${money(p.original_amount, p.currency)} ${p.currency} × ${p.rate_to_home}${altProvenance ? ` · ${altProvenance}` : ""}`;
      price.append(saleNote(p, Number.isFinite(p.rate_to_home) && p.rate_to_home > 0 ? unit() : p.currency, p.rate_to_home));
      alternatives.append(price);
    }
    td.append(alternatives); tr.append(td);
    const delta = priceDifference(c);
    const signedAmount = `${delta > 0 ? "+" : delta < 0 ? "−" : ""}${money(Math.abs(delta), baseline().currency)} ${unit()}`;
    const difference = node("td", undefined, "difference" + (c.is_fair ? " fair" : ""));
    const cheapest = cheapestAlternative(c);
    if (cardLayout?.matches) {
      difference.append(cardConclusion(c, resultHome, cheapest, signedAmount));
    } else {
      difference.textContent = signedAmount;
      const percent = percentageDifference(c);
      const percentage = node("span", percentageLabel(percent), "difference-percent");
      percentage.title = percent == null ? "Cannot calculate a percentage against a zero reference price." : `Compared with the cheapest selected foreign price, converted to ${baseline().currency}.`;
      difference.append(percentage, node("small", c.is_fair ? "Cheaper / equal" : `Pricier in ${baseline().name}`));
    }
    const cheapestCaption = node("small", cheapestAlternativeLabel, "cheapest-storefront");
    cheapestCaption.append(node("span", `${cheapest.currency} · ${storefronts[cheapest.region]?.name || cheapest.region.toUpperCase()}`, "cheapest-storefront-name"));
    difference.append(cheapestCaption);
    tr.append(difference);
  } else if (item.recheck_regions?.length || item.catalogMixedFree || hasClaim(item)) {
    const group = offerGroup(item, resultHome, regions);
    const cell = (region, tag) => {
      if (item.recheck_regions?.includes(region)) return node(tag, claimText.ended, "claim-ended");
      if (activeClaim(item, region)) {
        const cell = node(tag); cell.append(claimBlock(item, region)); return cell;
      }
      const offer = group.defaults[region];
      if (!offer) return node(tag, listingLabel(item, region), "skip-reason listing-status");
      const price = offer.price, block = node(tag, undefined, "price");
      if (region === resultHome || !Number.isFinite(offer.amount_in_home)) {
        block.textContent = `${money(price.amount, price.currency)} ${region === resultHome ? unit() : price.currency}`;
      } else {
        block.append(regionalPriceLine(offer.amount_in_home, unit(), price.amount, price.currency));
      }
      block.append(saleNote(price, unit(), group.factors[region]));
      return block;
    };
    const foreign = node("td"), alternatives = node("div", undefined, "foreign");
    for (const region of regions) alternatives.append(cell(region, "span"));
    foreign.append(alternatives);
    tr.append(cell(resultHome, "td"), foreign, node("td", claimText.uncompared, "skip-reason"));
  } else {
    tr.append(node("td", item.pending ? "Waiting for regional prices…" : item.skipped?.reason || "Could not compare this game.", "skip-reason"));
    const foreign = node("td"), placeholders = node("div", undefined, "foreign");
    for (const region of regions) placeholders.append(node("span", item.pending ? "Waiting…" : "Not compared", "skip-reason"));
    foreign.append(placeholders); tr.append(foreign, node("td", item.pending ? "Waiting…" : "Not compared", "skip-reason"));
  }
  appendBestOffers(tr, item, resultHome, regions);
  if (cardLayout?.matches) preparePriceCard(tr, item, resultHome, regions);
  for (const [index, name] of [[0,"pinned-game"],[1,"pinned-home"],[2,"scrolling-storefronts"],[3,"pinned-difference"]]) tr.children[index].className = `${tr.children[index].className || ""} ${name}`.trim();
  appendRegionalIdentity(title, item, resultHome, regions, identityAnchors);
  return tr;
}
function unavailableProduct(item) {
  return !item.catalogMixedFree && !item.comparison && !hasClaim(item) && ["no_regional_price", "app_unavailable"].includes(item.skipped?.category);
}
const priceFilters = ["all", "fair", "expensive", "skipped"];
const discountFilters = ["any", "same", "discounts"];
function matchesPrice(item, key) {
  if (key === "all") return true;
  if (key === "skipped") return !item.pending && !item.comparison;
  return item.comparison?.is_fair === (key === "fair");
}
function matchesDiscount(item, key) {
  if (key === "any") return true;
  return key === "same" ? hasSameDiscounts(item.comparison) : hasDifferentDiscounts(item.comparison);
}
function filterComparison(searched, filter, discountFilter, availability, get, emptyTotal = 0) {
  const matching = searched.filter(item => matchesPrice(item, filter) &&
    (filter === "skipped" || matchesDiscount(item, discountFilter)));
  const unavailable = matching.filter(unavailableProduct).length;
  get("products-all").textContent = matching.length;
  get("products-hide").textContent = matching.length - unavailable;
  get("products-only").textContent = unavailable;
  for (const key of ["all", "hide", "only"]) {
    const button = get("availability-" + key);
    button.classList.toggle("active", key === availability);
    button.setAttribute("aria-pressed", String(key === availability));
  }
  const eligible = searched.filter(item => matchesAvailability(item, availability));
  const discount = filter === "skipped" ? "any" : discountFilter;
  const counts = {all:0, fair:0, expensive:0, skipped:0, any:0, same:0, discounts:0};
  const visible = eligible.filter(item => {
    const priceMatch = matchesPrice(item, filter);
    const discountMatch = matchesDiscount(item, discountFilter);
    // Uncompared pauses the discount selection, including in its prospective count.
    if (!item.pending && !item.comparison) counts.skipped++;
    if (discountMatch) {
      counts.all++;
      if (item.comparison) counts[item.comparison.is_fair ? "fair" : "expensive"]++;
    }
    if (!priceMatch) return false;
    counts.any++;
    if (hasSameDiscounts(item.comparison)) counts.same++;
    if (hasDifferentDiscounts(item.comparison)) counts.discounts++;
    return filter === "skipped" || discountMatch;
  });
  for (const [key, count] of Object.entries(counts)) {
    get(key === "all" ? "count-total" : "count-" + key).textContent = key === "all" && !searched.length ? emptyTotal : count;
    const button = get("filter-" + key);
    const active = key === filter || key === discount;
    button.disabled = filter === "skipped" && discountFilters.includes(key) && key !== "any";
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  }
  return visible;
}
function matchesWishlistSearch(item, query) {
  return item.name.toLocaleLowerCase().includes(query.toLocaleLowerCase());
}
function setWishlistFilter(value) {
  if (discountFilters.includes(value)) discountFilter = value;
  else if (priceFilters.includes(value)) filter = value;
}
function render() {
  scheduleClaimExpiry(items, render);
  const manualGames = items.some(item => item.manually_added);
  $("results-title").textContent = demoMode ? (manualGames ? "Example + added games" : "Example price comparison") : "Your price comparison";
  if (lastRequest) showProfile(lastRequest.identifier);
  const regions = comparisonRegions(lastRequest?.regions, items);
  sort = validTableSort(sort, regions);
  updateStorefronts($("wishlist-storefront-headings"), resultHome, regions, sortWishlist);
  setComparisonLayout($("wishlist-table"), resultHome, regions);
  $("export-csv").disabled = !items.length;
  $("filter-help").hidden = filter !== "skipped";
  const viewItems = items.map(item => displayItem(item, resultHome, regions));
  const search = $("search").value.trim();
  const hiddenCount = availability === "hide" ? viewItems.filter(unavailableProduct).length : 0;
  const searched = viewItems.filter(item => matchesWishlistSearch(item, search));
  const visible = filterComparison(searched, filter, discountFilter, availability, $,
    items.length ? 0 : running || demoMode || wishlistRemovals.size ? "0" : "—");
  sortGames(visible, sort, direction, resultHome, regions);
  const rows = $("rows");
  const visibleIds = new Set(visible.map(item => item.app_id));
  for (const row of [...rows.children]) {
    if (!visibleIds.has(row.dataset.appId)) row.remove();
  }
  const currentIds = new Set(items.map(item => item.app_id));
  for (const id of rowCache.keys()) if (!currentIds.has(id)) rowCache.delete(id);
  let position = 0;
  for (const item of visible) {
    const signature = resultHome + regions.join(",") + showBestOffers + primaryOfferMode + cardLayout?.matches + document.documentElement.lang + JSON.stringify(item);
    let cached = rowCache.get(item.app_id);
    if (!cached || cached.signature !== signature) {
    const tr = comparisonRow(item, resultHome, true, regions, removeWishlistTitle);
    if (cached) cached.row.remove();
    cached = {row: tr, signature};
    rowCache.set(item.app_id, cached);
    }
    // Keep existing DOM nodes in place on each poll; only insert new/moved rows.
    const current = rows.children[position];
    if (current !== cached.row) rows.insertBefore(cached.row, current || null);
    position++;
  }
  $("empty").hidden = visible.length > 0;
  if (!items.length && wishlistRemovals.size && !running) {
    $("empty").querySelector("h3").textContent = "All titles removed from this comparison.";
    $("empty").querySelector("p").textContent = "Use Undo while its notice is available, or start a new comparison.";
  }
  if(!visible.length && (items.length || running)) { $("empty").querySelector("h3").textContent = items.length ? "No games match these filters." : demoMode ? "Checking the example wishlist…" : "Checking your wishlist…"; $("empty").querySelector("p").textContent = items.length ? "Try another filter or game name." : "Results appear as each game is checked. Steam requests are paced to respect its limits."; }
  $("row-count").textContent = `${visible.length} of ${items.length} games${hiddenCount ? ` · ${hiddenCount} unavailable hidden` : ""}`;
  updateSortIndicators(document.querySelectorAll('.sort:not(.library-sort):not(.catalog-sort)'), sort, direction);
  window.gameAdditions?.refreshMatches();
  saveWishlist();
}
function formatRateTime(isoString) {
  if (!isoString) return "";
  try {
    const d = new Date(isoString);
    if (isNaN(d.getTime())) return "";
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  } catch (_) {
    return "";
  }
}
function showRates(rates) {
  currentRates = rates;
  if (!window.creatorPane?.active && !window.libraryPane?.active) renderRates(rates, $("rates"));
}
function renderRates(rates, target) {
  $("rate-source").hidden = rates.length > 0 && rates.every(rate => rate.cache_status === "example");
  target.replaceChildren();
  for(const rate of rates) {
    const row = node("div", undefined, "rate-line"), label = node("span", `1 ${rate.currency}`);
    const time = formatRateTime(rate.retrieved_at_utc || rate.checked_at_utc);
    const dateText = rate.prepared_on || (rate.effective_date ? `${rate.effective_date}${time ? ` ${time}` : ""}` : "Date unknown");
    label.append(node("small", `${dateText} · ${rate.cache_status}`));
    if (rate.retrieved_at_utc) {
      try { row.title = `Retrieved: ${new Date(rate.retrieved_at_utc).toLocaleString([], {hour12: false})}. Publication date: ${rate.effective_date || "unknown"}.`; } catch (_) {}
    }
    row.append(label, node("span", `${rateFormat.format(rate.rate_to_pln)} PLN`));
    target.append(row);
  }
  if (!rates.length) {
    const waiting = rates === currentRates && !running && !lastRequest;
    target.append(node("p", waiting ? "Rates appear when you run a comparison." : "Loading exchange rates…", "rate-placeholder"));
  }
}
function request(path, options = {}) {
  const startsJob = options.method === "POST" && (["/api/jobs", "/api/creator-jobs", "/api/library-jobs"].includes(path)
    || path.endsWith("/currencies"));
  const send = () => sendRequest(path, options, startsJob);
  // Serialize just the submission across tabs so simultaneous first starts
  // cannot each install a different cookie. Polling and cancellation stay free.
  if (startsJob && window.navigator?.locks) return window.navigator.locks.request("polisher-job-admission", send);
  return send();
}

async function sendRequest(path, {onResponse, ...options}, allowSessionRetry) {
  const response = await fetch(path, {cache: "no-store", ...options,
    headers: {"Content-Type": "application/json", ...options.headers}});
  if (response.status === 304 && options.headers?.["If-None-Match"]) return null;
  const data = await response.json();
  // Only this explicit pre-admission response is safe to repeat. The browser
  // sends the new HttpOnly cookie automatically, including after a restart.
  if (allowSessionRetry && response.status === 428 && data.error_code === "session_required") {
    return sendRequest(path, {onResponse, ...options}, false);
  }
  if (!response.ok) {
    const error = new Error(data.error || "The request could not be completed.");
    error.status = response.status;
    throw error;
  }
  onResponse?.(response);
  return data;
}

// Only the next successful poll in this chain inherits the validator.
// Reloads and retries start without a validator. Replacement jobs only need
// counts until the server returns the final snapshot.
async function pollJob(target, tag, pollAgain, {cursor, progressOnly} = {}) {
  const headers = {Authorization: `Bearer ${target.token}`};
  if (tag) headers["If-None-Match"] = tag;
  if (cursor) headers["X-Wishlist-Cursor"] = cursor;
  else if (progressOnly) headers["X-Job-Progress"] = "1";
  let nextTag;
  const data = await request(`/api/jobs/${target.id}`, {
    headers, onResponse: response => { nextTag = response.headers?.get("ETag"); }
  });
  if (data === null) nextTag = tag;
  return {data, scheduleNextPoll: () => setTimeout(() => pollAgain(nextTag), 1200)};
}
async function start(body, preserveRemovals = false) {
  body = {offer_basis: selectedOfferBasis(), ...body};
  automaticExampleDismissed = true;
  comparisonCoordinator.cancel("wishlist-example");
  if (!comparisonCoordinator.claim("wishlist")) { notice("A comparison is running. Wait for it or cancel it on its tab.", true); return; }
  if (!preserveRemovals) {
    removalNotices.commitOwner("wishlist"); wishlistRemovals = newWishlistRemovals(); wishlistArrivalOrder.clear();
  }
  displayedWishlist = null; pendingCurrency = null; retryCurrency = null; wishlistExpired = false;
  clearTimeout(timer); sort = "arrival"; job = null; saveJob(null); demoMode = body.identifier === "example"; items = []; lastRequest = body; showBaseline(body.home || "pl"); showProfile(body.identifier); $("search").value = ""; notice(""); setBusy(true); $("cancel").disabled = true; $("cancel-label").textContent = "Connecting…"; status("CONNECTING", true); $("results-title").textContent = demoMode ? "Example price comparison" : "Your price comparison"; $("progress-label").textContent = "Loading wishlist…"; $("progress").value = 0; showRates([]); render();
  try {
    job = await request("/api/jobs", {method: "POST", body: JSON.stringify(withWishlistExclusions(body))});
    saveWishlist(); $("cancel").disabled = false; $("cancel-label").textContent = "Cancel comparison"; poll();
  } catch(error) { setBusy(false); status("COULD NOT START"); notice(error.message, true); }
}
// Keep the server prefix separate from the filtered list used by removal and Undo.
// A zero offset always replaces the prefix, including after server-side cleanup.
function assembleWishlist(data, prefix) {
  const {generation, offset, checked} = data.row_cursor;
  if (!Number.isSafeInteger(generation) || generation < 0 ||
      !Number.isSafeInteger(offset) || offset < 0 || checked !== offset + data.items.length ||
      (offset && (prefix?.generation !== generation || prefix.rows.length !== offset))) {
    return null;
  }
  if (offset) data.items = data.items.length ? prefix.rows.concat(data.items) : prefix.rows;
  return {generation, rows: data.items};
}

async function poll(previous) {
  const currentJob = job;
  try {
    let prefix = previous?.job === currentJob ? previous.prefix : null;
    const cursor = prefix ? `${currentJob.id}:${prefix.generation}:${prefix.rows.length}` : "start";
    const {data, scheduleNextPoll} = await pollJob(currentJob, previous?.tag,
      tag => poll({job: currentJob, prefix, tag}), {cursor});
    if (job !== currentJob) return;
    if (data === null) { timer = scheduleNextPoll(); return; }
    // Offset zero always replaces the table, even when the replacement is empty.
    const metadataOnly = data.row_cursor?.offset > 0 && data.items.length === 0;
    prefix = data.row_cursor ? assembleWishlist(data, prefix) : null;
    if (data.row_cursor && !prefix) {
      // Ignore an inconsistent suffix and restart without a validator or cursor.
      timer = setTimeout(poll, 1200);
      return;
    }
    // Progress reflects all checked games, including those hidden locally.
    const checked = data.items.length;
    delete data.row_cursor;
    filterWishlistSnapshot(data);
    if (data.profile && !lastRequest) {
      restoreRequest({request: {identifier: data.profile, regions: data.regions, home: data.home || "pl", order: data.order || "priority", offer_basis: data.offer_basis}});
      saveWishlist();
    }
    demoMode = data.profile === "example" || lastRequest?.identifier === "example";
    showBaseline(data.home || "pl");
    items = data.items;
    showRates(data.rates);
    if (!metadataOnly) render();
    const complete = ["complete", "partial", "cancelled", "failed"].includes(data.state);
    if (["complete", "partial"].includes(data.state) && lastRequest && (items.length || wishlistRemovals.size)) {
      displayedWishlist = {request: {...lastRequest, home: data.home || lastRequest.home || "pl"}, data};
      saveWishlist();
    }
    // A compact session refetches the displayed job before resuming its update.
    if (complete && pendingCurrency) { resumeWishlistCurrencies(); return; }
    status(data.state.toUpperCase(), !complete);
    if (data.state === "cancelling") { $("cancel").disabled = true; $("cancel-label").textContent = "Cancelling…"; }
    $("progress-label").textContent = data.message;
    $("progress").max = Math.max(data.total, 1);
    $("progress").value = checked;
    if (data.error) notice(data.error, true);
    else if (data.state === "partial") notice("Some games could not be compared because a request failed. Retry to reuse completed prices and check the remaining games.");
    else if (data.warnings.length) notice(data.warnings.join(" "));
    else if (data.state === "cancelled") notice("Comparison cancelled. Completed regional prices are cached for your next attempt.");
    else notice("");
    if (!complete) { timer = scheduleNextPoll(); return; }
    setBusy(false);
    if (!items.length && wishlistRemovals.size) render();
    else if (!items.length) {
      $("empty").querySelector("h3").textContent = data.state === "cancelled" ? "Comparison cancelled." : "No results this time.";
      $("empty").querySelector("p").textContent = demoMode ? "Use Retry comparison to check the example again, or enter your public Steam profile above." : "Check your profile and make sure your wishlist is public, then try again.";
    }
  } catch(error) {
    if (job !== currentJob) return;
    if (error.status === 404) {
      if (pendingCurrency) { resumeWishlistCurrencies(); return; }
      saveJob(null); setBusy(false); status("COMPARISON EXPIRED"); notice(error.message, true); return;
    }
    status("CONNECTION INTERRUPTED"); notice("Connection interrupted. Reconnecting to your comparison…", true); timer = setTimeout(poll, 4000);
  }
}
// Quote every field and neutralize spreadsheet formulas in untrusted text.
function csvCell(value) {
  let text = value == null ? "" : String(value);
  if (typeof value === "string" && /^[\s]*[=+@-]/.test(text)) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}
// Schema 1 is fixed across all tabs, including exports with no results or owner opt-in.
// Keep the original price columns first so existing column names remain usable.
const priceCsvHeaders = Object.freeze([
  "exported_at_utc", "example_data", "game_id", "game", "status", "storefront", "currency",
  "final_price", "base_price", "discount_percent", "rate_to_pln", "rate_publication_date",
  "rate_retrieved_at_utc", "rate_checked_at_utc", "rate_source", "rate_cache_status",
  "final_price_baseline", "baseline_difference", "baseline_difference_percent",
  "different_regional_discounts", "price_provenance", "baseline_storefront", "baseline_currency",
  "rate_to_baseline", "baseline_rate_to_pln", "baseline_rate_publication_date",
  "baseline_rate_retrieved_at_utc", "baseline_rate_checked_at_utc", "baseline_rate_cache_status",
  "wishlist_profile", "catalog_role", "catalog_name", "developers", "publishers",
  "csv_schema_version", "source_tab", "catalog_id", "steam_url", "comparison_storefronts",
  "comparison_currencies", "wishlist_loading_order", "checked_index", "baseline_final_price",
  "cheapest_alternative_storefront", "cheapest_alternative_currency",
  "cheapest_alternative_final_price_baseline", "baseline_is_cheaper_or_equal",
  "storefront_difference_baseline", "storefront_difference_percent", "base_price_baseline",
  "storefront_price_source", "baseline_rate_source", "skipped_reason", "skipped_storefront",
  "skipped_retryable", "cache_hits", "stale_cache_hits", "live_price_requests",
  "developers_known", "publishers_known", "library_profile", "library_loading_order",
  "best_offer_status", "best_offer_kind", "best_offer_id", "best_offer_name", "best_offer_final_price",
  "best_offer_currency", "best_offer_currency_basis", "best_offer_regular_price", "best_offer_discount_percent",
  "best_offer_final_price_baseline", "best_offer_source", "best_offer_difference_baseline", "best_offer_difference_percent", "discount_calculated", "best_offer_discount_calculated", "manually_added",
  "primary_offer_basis", "primary_offer_kind", "primary_offer_id", "primary_final_price", "primary_final_price_baseline",
  "primary_discount_percent", "primary_discount_is_effective", "primary_difference_baseline", "primary_difference_percent",
  "promotion", "claim_ends_utc", "claim_package_id", "quoted_final_price",
  "store_target_app_id", "local_app_id", "local_steam_url", "identity_reason", "selected_country_restricted", "matched_parent_app_id", "matched_child_app_id"
]);
function buildPriceCsv(exportItems, home, rates, options = {}, exportedAt = new Date().toISOString()) {
  const baseline = () => storefronts[home];
  const {example = false, includeOwner = false, profile = null, sourceTab = "wishlist", regions = [], order = null} = options;
  const homeIdentity = baseline().currency === "PLN";
  const byApp = new Map();
  for (const group of options.groups || []) for (const id of group.ids) byApp.set(id, group.rates);
  function convertBase(amount, rate, identity, factor, homeRate) {
    const source = identity ? 1 : rate.rate_to_pln;
    const target = homeIdentity ? 1 : homeRate.rate_to_pln;
    return source && target ? pricesInCurrency.convert(amount, baseline().currency, source, target)
      : pricesInCurrency.convert(amount, baseline().currency, factor);
  }
  const rows = [priceCsvHeaders];
  const now = Date.now();
  for (const saved of exportItems) {
    const item = currentPrices(saved, now);
    const rowRates = byApp.get(item.app_id) || rates;
    const homeRate = homeIdentity ? {} : rowRates.find(value => value.currency === baseline().currency) || {};
    const c = item.comparison;
    const savedRegions = item.recheck_regions?.length ? [home, ...regions] : [];
    const prices = c ? [{...c.home_price, region:home, currency:baseline().currency, original_amount:item.default_prices?.[home]?.amount ?? c.home_price.amount, amount_in_home:c.home_price.amount}, ...c.alternatives]
      : item.best_offers || item.default_prices ? [...new Set([...savedRegions, ...Object.keys(item.default_prices || {}), ...Object.keys(item.best_offers || {})])].map(region => {
        const price = item.default_prices?.[region], factor = region === home ? 1 : item.best_offers?.[region]?.rate_to_home;
        return {...price, region, original_amount: price?.amount,
          amount_in_home: price?.amount_in_home ?? (price && Number.isFinite(factor) ? pricesInCurrency.convert(price.amount, baseline().currency, factor) : null)};
      }) : [{}];
    const cheapest = c ? cheapestAlternative(c) : null;
    const reference = cheapest?.amount_in_home;
    const comparisonRegions = c ? c.alternatives.map(price => price.region) : regions.length ? regions
      : Object.keys(item.best_offers || item.default_prices || {}).filter(region => region !== home);
    const group = offerGroup(item, home, comparisonRegions);
    for (const price of prices) {
      const identity = price.currency === "PLN";
      const rate = identity ? {} : rowRates.find(value => value.currency === price.currency) || {};
      const factor = c ? (price.region === home ? 1 : price.rate_to_home) : null;
      const foreign = c && price.region !== home;
      const gap = item.recheck_regions?.length
        ? item.recheck_regions.includes(price.region) ? {...item.skipped, region: price.region} : null
        : item.skipped;
      const row = [exportedAt, example && !item.manually_added, item.app_id, item.name, c ? "compared" : item.skipped?.category,
        price.region, price.currency, price.original_amount, price.base_amount, price.discount_percent,
        identity ? 1 : rate.rate_to_pln, rate.effective_date, rate.retrieved_at_utc, rate.checked_at_utc,
        identity ? "Identity conversion" : rate.source, identity ? "identity" : rate.cache_status,
        price.amount_in_home, priceDifference(c), c ? percentageDifference(c) : null,
        c ? hasDifferentDiscounts(c) : null, item.source_summary];
      row.push(home, baseline().currency, factor,
        homeIdentity ? 1 : homeRate.rate_to_pln, homeRate.effective_date,
        homeRate.retrieved_at_utc, homeRate.checked_at_utc, homeIdentity ? "identity" : homeRate.cache_status,
        sourceTab === "wishlist" && includeOwner && !item.manually_added ? profile : null,
        item.catalog_role, item.catalog_name, (item.developers || []).join("; "), (item.publishers || []).join("; "),
        1, sourceTab, item.catalog_id, `https://store.steampowered.com/app/${item.app_id}/`,
        comparisonRegions.join("; "), comparisonRegions.map(region => storefronts[region].currency).join("; "),
        sourceTab === "wishlist" ? order : null, item.index, c?.home_price.amount,
        cheapest?.region, cheapest?.currency, reference, c?.is_fair,
        foreign ? pricesInCurrency.difference(c.home_price.amount, price.amount_in_home, baseline().currency) : null,
        foreign ? pricesInCurrency.percent(c.home_price.amount, price.amount_in_home, baseline().currency) : null,
        price.base_amount != null && factor != null ? convertBase(price.base_amount, rate, identity, factor, homeRate) : null,
        price.source, homeIdentity ? "Identity conversion" : homeRate.source,
        gap?.reason, gap?.region, gap?.retryable,
        item.cache_hits, item.stale_cache_hits, item.live_requests,
        Array.isArray(item.developers), Array.isArray(item.publishers),
        sourceTab === "library" && includeOwner ? profile : null, sourceTab === "library" ? order : null);
      const offer = item.best_offers?.[price.region], best = item.best_offer_comparison;
      const bestPrice = best && (price.region === home ? {amount_in_home:best.home_price.amount} : best.alternatives.find(p => p.region === price.region));
      row.push(offer?.status, offer?.kind, offer?.id, offer?.name, offer?.price?.amount,
        offer?.price?.currency, offer?.currency_basis, offer?.price?.base_amount, offer?.price?.discount_percent,
        offer?.amount_in_home ?? bestPrice?.amount_in_home, offer?.source,
        priceDifference(best),
        best ? percentageDifference(best) : null, price.discount_calculated, offer?.price?.discount_calculated, item.manually_added === true);
      const primary = group.primary[price.region], primaryComparison = group.comparison;
      row.push(selectedOfferBasis(), primary?.kind, primary?.id, primary?.price?.amount,
        primary?.amount_in_home,
        primary?.price?.discount_percent, Boolean(primary?.price?.effective_discount),
        priceDifference(primaryComparison),
        primaryComparison ? percentageDifference(primaryComparison) : null);
      const claim = activeClaim(item, price.region);
      const end = item.claim_deadlines?.[price.region];
      const rawFinal = item.storefront_evidence?.[price.region]?.quote?.value?.final;
      row.push(item.storefront_status?.[price.region]?.game.promotion,
        claim && Number.isSafeInteger(end) ? new Date(end * 1000).toISOString() : null,
        claim ? offer?.id : null, claim && Number.isFinite(rawFinal) ? rawFinal / 100 : null);
      const mapping = item.regional_identity?.[price.region];
      const original = mapping?.original || item.storefront_evidence?.[price.region];
      const local = price.original_amount != null || offer?.price ? localAppId(item, price.region) : null;
      row.push(mapping?.reason === "store_override" ? mapping.target_app_id : null,
        local, local ? regionalAppUrl(local, price.region) : null, mapping?.reason,
        original?.listing?.value?.country_restricted,
        ["direct_parent", "unpriced_parent"].includes(mapping?.reason) ? mapping.target_app_id : null,
        ["reverse_child", "unpriced_child"].includes(mapping?.reason) ? mapping.target_app_id : null);
      rows.push(row);
    }
  }
  return "\uFEFF" + rows.map(row => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
function buildCsv(includeOwner, exportedAt = new Date().toISOString()) {
  return buildPriceCsv(items, resultHome, currentRates,
    {example: demoMode, groups: displayedWishlist?.data.groups, includeOwner, profile: currentProfile, regions: lastRequest?.regions || [], order: lastRequest?.order || null}, exportedAt);
}
function downloadCsv(contents, filename) {
  const url = URL.createObjectURL(new Blob([contents], {type:"text/csv;charset=utf-8"}));
  const link = node("a"); link.href = url; link.download = filename;
  link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
$("export-csv").addEventListener("click", () => downloadCsv(buildCsv($("export-owner").checked), "steam-price-comparison.csv"));
$("compare-form").addEventListener("submit", event => { event.preventDefault(); if (window.gameAdditions) { window.gameAdditions.submit(); return; } const regions = [...document.querySelectorAll('[name="region"]:checked')].map(el => el.value); if(!regions.length || regions.length > maxComparisons) return notice("Choose one or more comparison currencies.", true); start({identifier: $("identifier").value.trim(), regions, home: selectedHome(), order: $("wishlist-order").value}); });
buildStorefrontControls();
$("currency-panel-toggle").addEventListener("click", () => {
  const expanded = $("currency-panel-body").hidden;
  setCurrencyPanelExpanded(expanded, !expanded);
  refreshCurrencyAction();
});
bindComparisonScroll("wishlist", $("wishlist-table").parentElement || $("wishlist-scroll"));
bindComparisonScroll("library", $("library-table").parentElement || $("library-scroll"));
$("currency-search").addEventListener("input", filterStorefrontControls);
for (const [id, checked] of [["select-all-currencies", true], ["clear-currencies", false]]) {
  $(id).addEventListener("click", () => {
    if (comparisonCoordinator.busy) return;
    document.querySelectorAll('[name="region"]').forEach(el => el.checked = checked && el.value !== selectedHome());
    updateSelections({target: {name: "region"}});
  });
}
document.querySelectorAll('[name="home"], [name="region"]').forEach(el => el.addEventListener("change", updateSelections));
updateSelections();
comparisonCoordinator.subscribe(updateSelections);
$("update-currencies").addEventListener("click", () => {
  if (!displayedCurrencySelection()) {
    setCurrencyPanelExpanded(false);
    refreshCurrencyAction();
  } else if (window.creatorPane?.active) window.creatorPane.updateCurrencies();
  else if (!window.libraryPane?.active) updateWishlistCurrencies();
});
$("cancel").addEventListener("click", async () => { if (window.gameAdditions?.busy) { await window.gameAdditions.cancel(); return; } const target = pendingCurrency?.job || job; if(!target) return; $("cancel").disabled = true; $("cancel-label").textContent = "Cancelling…"; try { await request(`/api/jobs/${target.id}/cancel`, {method: "POST", body: "{}", headers: {Authorization: `Bearer ${target.token}`}}); $("progress-label").textContent = "Cancelling — waiting for the current request to finish…"; } catch(error) { notice(error.message, true); $("cancel").disabled = false; $("cancel-label").textContent = "Cancel comparison"; } });
$("retry").addEventListener("click", () => {
  if (displayedWishlist && retryCurrency) updateWishlistCurrencies(retryCurrency);
  else if (displayedWishlist?.welcome) start({...lastRequest, offer_basis: selectedOfferBasis()}, true);
  else if (lastRequest) start(lastRequest);
  else if (!automaticExampleDismissed) queueWelcome();
});
$("search").addEventListener("input", render);
document.querySelectorAll("#wishlist-panel [data-availability]").forEach(button => button.addEventListener("click", () => {
  availability = button.dataset.availability;
  render();
}));
let openOfferHelp = null, offerHelpObserver = null;
function closeOfferHelp(returnFocus = false) {
  if (!openOfferHelp) return;
  const {button, popup} = openOfferHelp;
  popup.hidden = true; button.setAttribute("aria-expanded", "false"); openOfferHelp = null;
  offerHelpObserver?.disconnect(); offerHelpObserver = null;
  if (returnFocus) button.focus();
}
function toggleOfferHelp(button, popup) {
  const wasOpen = openOfferHelp?.button === button;
  closeOfferHelp();
  if (wasOpen) return;
  popup.hidden = false; button.setAttribute("aria-expanded", "true");
  openOfferHelp = {button, popup};
  positionOfferHelp(button, popup, true);
  if (typeof ResizeObserver !== "undefined") {
    offerHelpObserver = new ResizeObserver(() => positionOfferHelp(button, popup));
    offerHelpObserver.observe(document.body);
  }
  $(popup.id + "-close").focus({preventScroll: true});
}
function positionOfferHelp(button, popup, fitViewport = false) {
  if (openOfferHelp?.button !== button) return;
  // Reserve room for the close circle extending beyond the bubble's corner.
  const edge = 24, gap = 16, viewportWidth = document.documentElement.clientWidth || window.innerWidth;
  popup.style.width = `${Math.min(380, viewportWidth - edge * 2)}px`;
  const anchor = button.getBoundingClientRect(), box = popup.getBoundingClientRect();
  const centeredLeft = anchor.left + anchor.width / 2 - box.width / 2;
  const left = Math.max(edge, Math.min(centeredLeft, viewportWidth - box.width - edge));
  const help = openOfferHelp;
  // Fit when opening or resizing a visible anchor. Layout shifts should carry
  // the bubble with its button, including when that button moves offscreen.
  if (!help.placement || (fitViewport && anchor.bottom > 0 && anchor.top < window.innerHeight)) {
    help.placement = anchor.bottom + gap + box.height <= window.innerHeight - edge ? "below" : "above";
    const preferredTop = help.placement === "below" ? anchor.bottom + gap : anchor.top - box.height - gap;
    help.verticalShift = Math.max(edge, Math.min(preferredTop, window.innerHeight - box.height - edge)) - preferredTop;
  }
  const top = (help.placement === "below" ? anchor.bottom + gap : anchor.top - box.height - gap) + help.verticalShift;
  popup.style.left = `${left + (window.scrollX || 0)}px`;
  popup.style.top = `${top + (window.scrollY || 0)}px`;
}
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && openOfferHelp) { closeOfferHelp(true); event.preventDefault(); }
});
function refreshOfferHelpPosition() {
  if (openOfferHelp) positionOfferHelp(openOfferHelp.button, openOfferHelp.popup, true);
}
window.addEventListener?.("resize", refreshOfferHelpPosition);
function showRecheckHelp(button, visible) {
  button.hidden = !visible;
  if (!visible && openOfferHelp?.button === button) closeOfferHelp();
}
for (const id of ["retry-info", "developers-refresh-info", "publishers-refresh-info"]) {
  const button = $(id);
  button.addEventListener("click", () => toggleOfferHelp(button, $("freshness-help")));
}
$("freshness-help-close").addEventListener("click", () => closeOfferHelp(true));
$("freshness-link").addEventListener("click", () => {
  closeOfferHelp();
  $("price-freshness").open = true;
  $("freshness-heading").focus({preventScroll:true});
});
if (window.location?.hash === "#price-freshness") $("price-freshness").open = true;
const bestOfferControls = ["show-best-offers", "developers-show-best-offers", "publishers-show-best-offers", "library-show-best-offers"].map($);
function syncOfferControls() {
  for (const control of bestOfferControls) {
    control.checked = showBestOffers;
    $(control.id + "-priority").hidden = !showBestOffers;
    for (const mode of ["game", "best"]) $(control.id + "-" + mode).checked = primaryOfferMode === mode;
  }
}
function syncCardFilter(panel, value) {
  const picker = panel.querySelector(".card-filter");
  if (picker) picker.value = value;
}
function renderComparisonTabs() {
  render(); window.creatorPane?.render(); window.libraryPane?.render();
}
// Keep the full input labels, with shorter examples where the desktop hints clip.
if (cardLayout) {
  const hints = [["identifier", "SteamID64, App ID or game"], ["developer-query", "e.g. ConcernedApe"], ["publisher-query", "e.g. Devolver Digital"]]
    .map(([id, compact]) => ({field: $(id), compact, original: $(id).placeholder}));
  function updateHints() {
    for (const {field, compact, original} of hints) field.placeholder = cardLayout.matches ? compact : original;
  }
  updateHints();
  cardLayout.addEventListener("change", () => {
    closeOfferHelp(false);
    updateHints();
    renderComparisonTabs();
  });
}
for (const options of document.querySelectorAll(".display-options")) {
  const button = node("button", "Display options", "card-options");
  button.type = "button";
  button.setAttribute("aria-expanded", "false");
  button.addEventListener("click", () => {
    closeOfferHelp(false);
    button.setAttribute("aria-expanded", String(button.getAttribute("aria-expanded") !== "true"));
  });
  const filters = options.parentElement.querySelector(".filters");
  if (filters.classList.contains("discount-filters")) { options.before(button); continue; }
  const picker = node("select", undefined, "card-filter");
  picker.setAttribute("aria-label", filters.getAttribute("aria-label"));
  for (const filterButton of filters.querySelectorAll("button")) {
    const option = node("option", filterButton.textContent);
    option.value = filterButton.dataset.filter;
    picker.append(option);
  }
  picker.addEventListener("change", () => filters.querySelector(`[data-filter="${picker.value}"]`).click());
  options.before(picker, button);
}
function changeOfferDisplay() {
  syncOfferControls();
  try {
    sessionStorage.setItem("polisher-best-offers", String(showBestOffers));
    sessionStorage.setItem("polisher-primary-offer", primaryOfferMode);
  } catch (_) {}
  renderComparisonTabs();
}
for (const control of bestOfferControls) {
  const button = $(control.id + "-info"), popup = $(control.id.replace("show-best-offers", "best-offers-help"));
  popup.hidden = true; button.setAttribute("aria-expanded", "false");
  button.addEventListener("click", () => toggleOfferHelp(button, popup));
  $(popup.id + "-close").addEventListener("click", () => closeOfferHelp(true));
  control.checked = showBestOffers;
  control.addEventListener("change", () => {
    showBestOffers = control.checked;
    changeOfferDisplay();
  });
  for (const mode of ["game", "best"]) $(control.id + "-" + mode).addEventListener("change", () => {
    if (!$(control.id + "-" + mode).checked) return;
    primaryOfferMode = mode; changeOfferDisplay();
  });
}
syncOfferControls();
document.querySelectorAll('#wishlist-panel [data-filter]').forEach(button => button.addEventListener("click", () => {
  setWishlistFilter(button.dataset.filter);
  render();
}));
function matchesAvailability(item, key) {
  if (key === "only") return unavailableProduct(item);
  return key === "all" || !unavailableProduct(item);
}
function hasSameDiscounts(comparison) {
  const percent = comparison?.home_price?.discount_percent;
  return Number.isFinite(percent) && comparison.alternatives.length > 0 &&
    comparison.alternatives.every(price => price.discount_percent === percent);
}
function sortWishlist(column) {
  ({sort, direction} = nextTableSort(sort, direction, column));
  render();
}
document.querySelectorAll('.sort:not(.library-sort):not(.catalog-sort)').forEach(button => {
  if (!button.dataset.sort.startsWith("region-")) button.addEventListener("click", () => sortWishlist(button.dataset.sort));
});
$("identifier").addEventListener("input", () => {
  automaticExampleDismissed = true;
  comparisonCoordinator.cancel("wishlist-example");
  if (!job && !lastRequest && !running) {
    $("retry").hidden = true;
    $("empty").querySelector("h3").textContent = welcomeText.empty;
  }
});

function displayWelcome(snapshot, body) {
  const data = welcomeComparison(snapshot, body, storefronts, pricesInCurrency);
  displayedWishlist = {request: body, data, welcome: snapshot};
  applyWishlistSnapshot(data, body);
  setBusy(false);
  status("COMPLETE");
  notice("");
}

let savedWelcome = null;
function welcomeEligible() {
  return !automaticExampleDismissed && !job && !lastRequest && !items.length && !$("identifier").value.trim()
    && !window.creatorPane?.active && !window.libraryPane?.active;
}

// Restoration and active tabs take priority both before and after the GET.
// The request never claims the worker or locks the personal comparison form.
function queueWelcome() {
  comparisonCoordinator.whenIdle("wishlist-example", async () => {
    $("retry").hidden = true;
    $("empty").querySelector("h3").textContent = welcomeText.loading;
    $("empty").querySelector("p").textContent = welcomeText.help;
    let snapshot;
    try {
      snapshot = readWelcomeSnapshot(await request("/welcome.json"), storefronts);
    } catch {
      snapshot = null;
    }
    if (automaticExampleDismissed) return;
    comparisonCoordinator.whenIdle("wishlist-example", () => {
      if (!snapshot) {
        $("empty").querySelector("h3").textContent = welcomeText.unavailable;
        $("retry").textContent = welcomeText.retry;
        $("retry").hidden = false;
        return;
      }
      const selection = currencySelection();
      if (!validCurrencies(selection)) {
        selection.regions = Object.keys(storefronts).filter(region => region !== selection.home).slice(0, 2);
      }
      const body = {identifier: "example", ...selection, order: $("wishlist-order").value || "priority",
        offer_basis: selectedOfferBasis()};
      if (savedWelcome) {
        wishlistRemovals.restore(savedWelcome.removals);
        restoreWishlistView(savedWelcome.view || {}, body.regions);
        savedWelcome = null;
      }
      displayWelcome(snapshot, body);
    }, welcomeEligible, 10);
  }, welcomeEligible, 10);
}
document.addEventListener("DOMContentLoaded", () => {
  if (!job && !lastRequest && !automaticExampleDismissed) queueWelcome();
}, {once: true});

// Optional agent controls share the same visible result filters.
if (document.modelContext?.registerTool) {
  const lifecycle = new AbortController();
  window.addEventListener("pagehide", () => lifecycle.abort(), {once: true});
  try {
    Promise.resolve(document.modelContext.registerTool({
      name: "filter_wishlist_results", title: "Filter wishlist results",
      description: "Filter the current comparison by game name and price category, updating the visible table.",
      inputSchema: {type: "object", properties: {search: {type: "string", maxLength: 200}, category: {type: "string", enum: ["all", "fair", "expensive", "discounts", "skipped"]}}, required: ["search", "category"], additionalProperties: false},
      annotations: {readOnlyHint: false, untrustedContentHint: true},
      execute(input) {
        if (!input || typeof input.search !== "string" || input.search.length > 200 || !["all", "fair", "expensive", "discounts", "skipped"].includes(input.category)) throw new Error("Invalid result filter");
        $("search").value = input.search;
        filter = "all";
        discountFilter = "any";
        setWishlistFilter(input.category);
        render();
        return {summary: $("row-count").textContent, example: demoMode};
      }
    }, {signal: lifecycle.signal})).catch(() => {});
  } catch (_) { /* Unsupported experimental API does not affect the app. */ }
}

function restoreWishlistView(view, regions) {
  $("search").value = typeof view.search === "string" ? view.search : "";
  filter = priceFilters.includes(view.filter) ? view.filter : "all";
  discountFilter = discountFilters.includes(view.discountFilter) ? view.discountFilter
    : view.filter === "discounts" ? "discounts" : "any";
  sort = validTableSort(view.sort, regions);
  direction = view.direction === -1 ? -1 : 1;
  availability = ["all", "hide", "only"].includes(view.availability) ? view.availability :
    view.showUnavailable === true ? "all" : "hide";
}

try {
  const saved = JSON.parse(sessionStorage.getItem("polisher-job") || "null");
  if (saved?.welcome === true && saved.request?.identifier === "example" && validCurrencies(saved.request)) {
    savedWelcome = saved;
    preferredComparisons = [...saved.request.regions];
    document.querySelectorAll('[name="home"]').forEach(el => el.checked = el.value === saved.request.home);
    if (wishlistOrders.has(saved.request.order)) $("wishlist-order").value = saved.request.order;
    updateSelections();
  } else if (saved && /^[A-Za-z0-9_-]{32}$/.test(saved.id) && /^[A-Za-z0-9_-]{43}$/.test(saved.token)) {
    job = {id: saved.id, token: saved.token};
    wishlistRemovals.restore(saved.removals);
    wishlistExpired = saved.expired === true;
    retryCurrency = validCurrencies(saved.retryCurrency) ? saved.retryCurrency : null;
    if (saved.pending && validCurrencies(saved.pending.request) && /^[A-Za-z0-9_-]{32}$/.test(saved.pending.job?.id) && /^[A-Za-z0-9_-]{43}$/.test(saved.pending.job?.token)) {
      pendingCurrency = saved.pending;
    }
    const hasSnapshot = saved.displayed && validCurrencies(saved.displayed.request) && typeof saved.displayed.request.identifier === "string"
      && Array.isArray(saved.displayed.data?.items) && Array.isArray(saved.displayed.data?.rates);
    if (restoreRequest(hasSnapshot ? saved.displayed : saved)) {
      restoreWishlistView(saved.view || {}, lastRequest.regions);
    } else showProfile(null);
    if (hasSnapshot) {
      displayedWishlist = saved.displayed;
      // Only legacy single-job snapshots need the conversion precision upgrade.
      if (!displayedWishlist.data.groups) pricesInCurrency.restore(displayedWishlist.data.items, displayedWishlist.request.home, displayedWishlist.data.rates);
      applyWishlistSnapshot(displayedWishlist.data, displayedWishlist.request);
      if (pendingCurrency) resumeWishlistCurrencies();
      else { setBusy(false); status(displayedWishlist.data.state.toUpperCase()); saveWishlist(); }
    } else if (Array.isArray(saved.groups) && saved.groups.length && lastRequest) {
      setBusy(true); status("RECONNECTING", true);
      wishlistRestore = restoreWishlistGroups(saved.groups);
    } else { setBusy(true); status("RECONNECTING", true); poll(); }
  }
} catch (_) { saveJob(null); }
