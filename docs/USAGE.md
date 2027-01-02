# Usage and technical reference

For installation and your first comparison, start with the [README](../README.md).
The local server and command-line tool require Python 3.15 or newer.
Examples using `python` assume the project's virtual environment is active.

## Local operation and loading order

Keep the launching terminal open. Stop the preview with Ctrl+C (or Ctrl+Break on
Windows); it also exits if the launching process terminates. A second instance
on the same port is rejected. Before restarting, verify that port 8765 has no
listeners; after starting, verify exactly one listener and a successful response
from `/api/health`. Old versions may need their confirmed app process stopped
explicitly. Use `python serve_web.py --port 8766` to select a different port.

Live Steam and NBP requests require outbound network access from the server.
When using an agent's network-restricted sandbox, launch the preview with approved
outbound access. A "network access is blocked by local permissions" error means
the server's sandbox, firewall, or OS permissions need attention; restarting with
appropriate access is required before retrying. This is separate from an upstream
HTTP rejection or outage. Blocked requests are not automatically retried.

The web app supports **public wishlists only**. It ignores Steam cookies and the
local `wishlist.txt` file. A server-configured API key can resolve vanity URLs.
Jobs are private and temporary. Refresh reconnects within the same browser tab;
closing the tab or restarting the server loses job access. Completed regional
prices remain cached. Up to 1,000 games can be analyzed per wishlist.

Your Rank loads the lowest Steam wishlist priority number first. Date Added loads
the newest additions first. Items without the selected metadata retain their
relative order at the end. Steam's current wishlist response usually omits game
names, so alphabetical loading first resolves StoreBrowse metadata for sorting.
Those observations are reused.

Price loads the cheapest baseline-country primary purchase first. Discount loads
the largest discount first, including effective game discounts when a cheaper
Steam offer is primary. Both prepare the entire baseline before emitting the
first row, then reuse those observations in normal regional windows. Missing
values follow known ones; ties keep the source order. This adds initial waiting,
not a second baseline fetch. These modes follow this app's selected prices and
discount calculation, which can differ from Steam's own Discount order.

Top Selling, Release Date and Review Score use Steam's order for the baseline
country. The complete basic wishlist supplies membership: ranked entries come
first, then omitted entries retain basic-response order at the end. There is no
extra ranking badge. Failure to obtain the selected Steam order fails the run
with a retry/change-order message. Examples and manual lists have no personal
Steam ranking and retain selection order for these three choices.

Other orders prepare up to 100 games at a time, then append each window in order.
Changing primary offer after starting changes displayed prices, filters and
statistics immediately without fetching again; it preserves the loading sequence.
Retry uses the saved order and offer basis, with refreshed observations as needed.
Currency updates preserve the emitted sequence while the source job exists.
Manual additions append in every loading order. Price and Discount order only
the new batch. Column sorting still applies to the whole table.

For eventual public hosting, see [DEPLOYMENT.md](../DEPLOYMENT.md). The WSGI service
includes bounded background jobs, input checks, same-origin POST protection,
private result tokens, and a persistent price cache. Deploy it as one Python
process behind HTTPS. The source is published on GitHub; the app has not been
deployed as a public service.

## Comparison turns

When several people compare games, the server takes turns processing their
lists. A small comparison can finish while a larger one is still running.
Each list keeps its selected order and any rows already displayed. You can
cancel a comparison between turns. A comparison runs uninterrupted when
nobody else is waiting.

The worker checks for waiting jobs before starting another live pricing
batch. After six Steam request attempts for prices, offers or metadata,
it moves the current job behind any waiting jobs. This also applies while
preparing names, prices or discounts for sorting. Cache hits use no request
allowance. On resuming, the worker checks pending requests against the cache
again. Several comparisons can therefore show as running on one worker.

Turn length varies. Wishlist and catalog discovery and exchange rate retrieval
happen before pricing. Retries and recovery for a batch finish together and
can take a turn past six attempts. Steam request pacing still applies across
comparisons and searches.

## Anonymous browser sessions

The first live submission sets a first-party session cookie. Tabs in the same
browser profile share one queued or running comparison across wishlists, game
additions, catalogs and currency updates. Reloading or changing networks keeps
this limit. Separate browsers on the same network can each queue a job.
If another tab has work in progress, wait or cancel it in the tab that started
it. Closing a tab does not cancel the job.

The browser manages the cookie for the session and may restore it when
restoring tabs. Clearing it or restarting the server starts a new session
on the next submission. The example and searches work with cookies blocked.
Job access still requires the separate bearer token saved in the original tab.

The app uses Web Locks to coordinate simultaneous submissions across tabs.
On browsers without Web Locks, start the first comparison in one tab before
using another. Otherwise both tabs could establish separate sessions.

For API clients, retain cookies between requests. A valid submission to
`/api/jobs`, `/api/creator-jobs`, enabled `/api/library-jobs` or
`/api/jobs/{id}/currencies` without a valid session receives HTTP 428 with
`error_code: "session_required"` and `Set-Cookie`. No job was queued.
Repeat the same POST once with the cookie and any original authorization header.
If the response repeats, check cookie settings. HTTP 429 indicates a busy
session, comparison or queue. Avoid automatically repeating a submission
after a network interruption because the server may have accepted it.

## Automatic example on a fresh visit

On a fresh visit, the wishlist tab loads one shared example for seven games.
The heading shows the preparation date. The prices, discounts and exchange rates
are illustrative. The example includes all 37 storefronts, with Poland as the
default baseline and the United States and Germany selected for comparison.
Change currencies, filter, sort, remove games or export CSV locally. The browser
remembers the selection and view in the tab and reloads the shared data on refresh.

**Check live prices** starts a comparison using the displayed currencies and
the usual Steam and NBP cache rules. Adding a game checks just that game.
The original rows keep their illustrative prices and rates. A subsequent
currency update or explicit price recheck runs a live comparison for the full selection.

The public asset `/welcome.json` contains a version, data kind, preparation date,
PLN quotes by currency and game prices by storefront. Keep the roster aligned
with `EXAMPLE_WISHLIST` and include every storefront in `storefronts.json`.
The browser converts each price from its original currency using both PLN quotes
and rounds once to baseline precision. Serving the asset never starts a job,
contacts providers or exposes personal comparisons.

An existing saved wishlist comparison reconnects first, including its retry
context if the server job has expired. An example never replaces that comparison.
Saved catalog jobs also reconnect before automatic work, even on hidden tabs.
If another comparison is running, the example waits until work finishes and the
wishlist tab is visible. Typing a profile dismisses a pending example; submit
**Compare regional prices** to compare your own wishlist. If the example cannot
load, **Retry example** requests the shared data again. The profile form stays usable.
The information button beside **Recheck prices** explains how long prices can
be reused. Its link opens the price and exchange-rate section in **Methodology
& Details**. The same help is available on Developers and Publishers.

A successful wishlist comparison offers **Recheck prices** using the usual cache
rules. Partial results offer **Retry comparison**. The **Cheapest alternative
storefront** label excludes the baseline storefront, even when it costs less.

All comparison tabs use one frontend coordinator for job starts, shared control
locking and automatic work that waits for idle. User-started work reserves the
worker immediately; catalog auto-loading has priority over a queued example.
The server's shared worker, request pacing and job limits still apply.

## Change currencies after loading

Currency selection sits above the full-width comparison. The selectors collapse
when a run starts or saved results are restored; **Change currencies** reopens
them without changing results. Below the selection summary, **Change currencies**
becomes **Update currencies** with **Cancel** to its right. **Exchange rates**
jumps to the rates section. Before results load, Update keeps valid choices
for the next comparison without starting a request.
**Cancel** restores the active tab's displayed currencies and closes the panel.
Before any results exist, cancelling restores the choices from opening setup.
Automatic collapse when submitting preserves the requested currencies. Picker
lists sit side by side on wider screens and stack on phones. During loading,
reopening is allowed but selection stays locked.

After a wishlist/example or catalog comparison finishes, select a baseline and
one or more other storefronts, then click **Update currencies** in the currency panel.
The button is available when the valid selection differs from the displayed
comparison. It updates the current tab. Other tabs keep their own comparisons;
the displayed-currency captions identify the selection used by their results.
Currency changes during loading are disabled across all tabs.

The shared welcome example updates locally. For live comparisons, the previous
comparison remains visible while a separate job prepares the update.
Its rows, headings, exchange rates, statistics and CSV remain together until the
update reaches complete or partial completion, when the new snapshot replaces them.
Search, filters, sorting, scroll position, expanded catalogs, credit-column mode
and the best-offer checkbox are preserved. Search/filter/sort and CSV remain usable
while an update runs; exported data always describes the displayed comparison.

Live wishlist and example updates normally use the retained game list and loading order
without fetching the wishlist again while the source job remains available.
Catalog updates deduplicate all loaded product IDs for retrieval, then keep their
original groups and display order. Both default prices and best offers reuse the
existing cache and independent freshness rules;
only missing or expired selected-country observations need retrieval. Even fully
cached updates are asynchronous and show progress.

Cancel returns to the previous snapshot. A failed submission, failed job or expired
pending job also leaves it available. **Retry currency update** repeats the failed
selection using the original source. A partial update becomes the new comparison,
with missing prices and technical failures represented as uncompared products.
Reload in the same browser tab restores the displayed snapshot, wishlist view
settings and pending job credentials separately, reconnecting active updates even
on hidden catalog tabs. If the source wishlist job has expired or the server has
restarted, Update currencies automatically starts a replacement comparison using
the saved source, loading order and requested currencies. The example is recreated;
a personal wishlist is fetched again and may reflect list changes since the saved
comparison. Previous results stay visible until replacement completes. Failed or
cancelled replacements retain that snapshot and can be retried, including after
refresh. Catalog updates can still use their locally saved IDs.

Catalog page cursors retain their discovery storefront. After changing the baseline,
**Load more** starts at the first page for the new storefront and deduplicates
against loaded products. It resumes an existing cursor only when its storefront
matches. The current tab's **Recheck prices** also preserves displayed results
until its loaded-product update finishes; after a failed update it retries that
selection. Adding or expanding catalogs continues using their displayed currencies.

## Compare prices on a phone

At widths up to 700px each game has a card. The first price is the baseline.
The other storefronts show converted prices with original amounts underneath.
The conclusion compares the baseline against the cheapest selected alternative,
including alternatives outside the current view.

Swipe across the cards or use the arrow buttons to see more storefronts.
The baseline stays visible and all games scroll together. Tap the chevron
beside a title for details, including regular prices and credits. To compare
purchase options, enable Steam’s best offers under **Display options** and
expand a card to see available purchase links and secondary prices.

In Wishlist, choose a regional discount filter and tap a price statistic to
combine the two. Counts reflect the search, availability setting and the other
filter. **Uncompared** pauses discount filtering. Select another price category
to resume it. **Same percentage** includes games with a confirmed 0% discount
in every selected storefront.

Tap **Name**, the baseline currency,
**Difference** or **%** to sort by title, baseline price, signed difference or
percentage. The next line scrolls horizontally. Tap a currency there to sort
by that storefront's converted price.
Repeated taps cycle through ascending, descending and original order.

## Remove titles from a comparison

Hover over a game's thumbnail to reveal the circular × overlapping its top-right
corner. Keyboard focus within the thumbnail reveals it too; on touch devices, hold the thumbnail for half a second, release, then tap ×.
On phones, expanding the card also reveals × until you collapse it. Outside
expanded cards, scrolling or tapping elsewhere hides ×. Ordinary taps open Steam. A hint
appears until the first successful hold in the browser tab. The button removes the entire title, including its default and best
offers, from the current comparison. Rows, counts, catalog statistics and CSV
update immediately. This differs from search and display filters: removed titles
are excluded from exports even while Undo remains available.

Each removal creates a pale-blue notice fixed near the bottom center of the
viewport. It identifies the title and Steam App ID and offers **Undo** for seven
seconds. Hovering or focusing a notice does not pause its timer. The stack holds
at most four notices: three standard-height notices and an oldest notice at 65%
height. A fifth removal immediately finalizes the oldest one. Each remaining
notice keeps its own deadline. Undo restores original loading order and all
applicable catalog memberships; current filters and sorting still apply.

In Developers or Publishers, removing a title removes it from every selected
catalog in that tab. Their counts, average/median differences and coverage update
together. Other tabs retain their independent comparisons. Steam wishlist and
account contents are not changed.

Wishlist removals are local to the browser tab. Removing a game or using Undo
sends no request. The browser saves excluded App IDs and omits the removed
rows from saved results and CSV. Progress counts the games the server checked,
including hidden ones. Table totals reflect the remaining games. The original
private comparison still contains the game until expiry or eviction. A client
with its job credentials can still retrieve it.

If the price table exceeds browser session storage capacity, the browser tries
to keep job references, exclusions and settings and fetch the results again
on reload. Recovery requires enough storage for that smaller record and all
contributing server jobs to be available. If a job expired, explicitly retry
the saved comparison to recheck the selection. If session storage is disabled, exclusions can be lost
on reload.

Developers and Publishers still request server cleanup after Undo expires or
a removal is finalized early. Failed cleanup retries use IDs and job credentials.
Shared regional price and metadata caches retain their normal freshness rules.

Removal survives polling, currency updates, catalog expansion and reload
in the same browser tab. Currency updates during Undo retain the pending title in
their retrieval selection so Undo can restore prices in the newly displayed
currencies. Reloading/leaving the page or explicitly starting a new wishlist
comparison ends the previous Undo window. A new wishlist comparison starts with
the full fetched list; previously removed titles may appear again.

For programmatic cleanup, same-origin JSON POST `/api/jobs/{id}/remove` accepts
`{"app_ids":["413150"]}` with that job's bearer token. This is a permanent,
idempotent operation; it removes retained row records, source selections and
catalog memberships, including before a running worker emits the title. It does
not delete shared price caches. Recreated wishlist or catalog submissions can
include an `excluded_app_ids` list; input validation permits up to 10,000 distinct
numeric IDs. The wishlist interface leaves this cleanup endpoint unused.

Removal history retains up to 10,000 App IDs per comparison tab. Additional
removal at the limit is refused with an explanation. Catalog title cleanup uses
batches of 1,000 IDs. Fetched-product limits remain unchanged. **Recheck prices** or **Retry comparison** starts
a fresh wishlist comparison, clears removals and ends pending Undo notices.
**Update currencies** and **Retry currency update** retain removals.

## Add individual games

Use the same field as the Steam profile. A 17-digit SteamID64 or profile URL
loads a wishlist; a game App ID or Steam `/app/` URL adds a game to the current
comparison. Enter a name and pause typing for four seconds (or press Search games),
then choose Add to the left of the intended match. DLC and soundtracks are labeled
separately. Package and bundle URLs are not accepted as App IDs. Search uses the displayed baseline
storefront and needs no key, cookies or sign-in; availability and matches can vary
by country. It is a bounded suggestion list, not an exhaustive catalog search.

An idle comparison starts the addition immediately. Games selected while work is
running appear in a queue below the field; selections already waiting are combined
when the worker becomes available. There is no deliberate batching timer. Duplicate
selections are ignored. Remove queued games before they start, or cancel an active
addition and explicitly retry the saved queue later. Name search alone does not
start a price comparison. Up to 1,000 games, including queued additions, are allowed.

Additions use the displayed currencies, even when the setup panel contains unapplied
choices. Only new IDs enter the comparison job and count toward progress.
The worker uses the usual cache rules for those games. Existing prices, offers,
regional editions, conversion rates and timestamps stay unchanged, even if a
cache entry expired. Known promotion deadlines still take effect locally.
New games can use a newer exchange rate. The rate panel lists distinct quotes
and CSV uses each game's own rate and timestamps. Use **Recheck prices** or
**Update currencies** to compare the combined selection again.
The original wishlist is not fetched again for an addition. Failed additions leave
the prior snapshot intact. Reload reconnects active additions or offers retry after
expiry. Restored queued work waits for any active comparison. Starting another
wishlist replaces the comparison and clears its pending additions.

Manual games carry a Manually added label and follow the same availability filters
as wishlist games. They participate in counts, sorting, currency
updates, removal and CSV. Adding a game during its Undo window restores it.
After the window closes, adding it again clears the exclusion only when the
new comparison returns that game. Cancelling a queued addition or failing to
load it keeps the game hidden. No action modifies the actual Steam wishlist.

CSV schema 1 appends `manually_added` (true/false). Manual rows have no wishlist-profile
attribution, even when profile export is enabled, and are not labeled example data.
Saved comparisons with explicit selections recreate those IDs after server expiry,
including manual additions. Reloading the tab restores the results. Retrying
an addition checks only the queued games. Retrying the comparison rechecks
the retained selection. Submitting a profile again loads its current wishlist.

### Steam game search interactions

Matches appear inline. The expanded list fits roughly three to six full rows
and part of the next row, depending on screen size and title wrapping. A fade
marks additional matches below. Compact mode keeps roughly two and a half
rows. Both modes preserve the query and scroll position.

- Escape, switching tabs, using currency controls, sorting or filtering the
  comparison, and successful navigation to a game compact the list. Page
  scrolling compacts it once the entire search section passes above the viewport,
  unless a result retains focus or the reveal dialog is open.
- Focus or click the input, scroll the list or select Add to expand it.
  View in comparison remains available directly from compact results.
- Clicking empty page space deliberately leaves the list unchanged. Hover,
  input focus loss and cancelling the reveal dialog also leave it unchanged.
- Clear search discards the query and matches. Games already added or queued
  remain in place. A new search starts at the top.

### Backend game search and explicit selections

Send a same-origin JSON POST to `/api/games/search` with
`{"query":"Hades","home":"pl"}`. Names must contain 2 to 100 characters after
trimming. The response contains `games`, with `app_id`, `name` and `kind` for each
match. Steam SearchSuggestions supplies up to 20 app matches; packages and bundles
are excluded. Successful searches are cached for ten minutes by case-insensitive
query and storefront, with at most 128 cache entries. One game search runs at a
time, sharing Steam request pacing with comparisons. Busy searches return 429;
upstream failures return a controlled 503 error. No job token is required.

To compare an exact selection, POST to `/api/jobs` with the usual `identifier`,
`home`, `regions` and optional `order`, plus `app_ids` and `added_app_ids`.
Each supplied ID list contains 1 to 1,000 unique canonical positive 32-bit App ID
strings; `added_app_ids` must be a subset of `app_ids` when both are supplied.
Use `identifier: "selection"` with a nonempty `app_ids` list when no profile is
associated with the comparison. Explicit `app_ids` preserve list order and skip
wishlist discovery. `added_app_ids` marks manual provenance; without `app_ids`,
these IDs are appended to the discovered wishlist, subject to the total game limit.
The existing job-token polling, cancellation, removal and currency-update routes
apply. Currency updates retain the exact selection and manual provenance.

## Owned library

**Deferred / hidden by default.** This prototype is retained for internal testing;
it is not an available feature in the normal app. Successful authenticated live
API retrieval is TODO until Steam Guard/key setup can be completed. Merely setting
STEAM_WEB_API_KEY does not enable it. See the [validation criteria](ROADMAP.md#deferred-stage-the-users-owned-library).

The server's internal OWNED_LIBRARY_ENABLED flag defaults to false. Isolated QA
can explicitly construct WebApplication with owned_library_enabled=True; this
opt-in enables both the tab and its job endpoint. Normal runs hide the tab/form,
skip initialization and saved-job reconnection, and reject /api/library-jobs.
Saved library session state is preserved for later QA and cannot lock the visible
controls or change currencies. Keyboard navigation covers the three visible tabs;
a saved library selection falls back to Your wishlist.

The following describes the prototype when explicitly enabled for internal QA.
Its **Owned library** tab appears immediately to the right of **Your wishlist**. Enter a
17-digit SteamID64 or a Steam community `/profiles/` or `/id/` profile URL.
It uses the same table, credits, filters, sorting, unavailable toggle, sale-price
handling, cancel/retry actions, and shared currencies as the wishlist. It shows
current storefront prices for games you own, not historical purchase prices.

Steam's owned-games API requires a Web API key for numeric profiles too. Register
your own [Steam user Web API key](https://steamcommunity.com/dev/apikey), then set
it in the terminal that launches an explicitly enabled internal QA server:

```powershell
$env:STEAM_WEB_API_KEY = "your-key"
```

On macOS/Linux, use `export STEAM_WEB_API_KEY="your-key"` before starting the
server. Replace the placeholder locally and keep the key out of chat, Git, and
browser profile fields. Restart the server after configuring the key.
The project does not automatically read `.env`. Wishlist and catalog comparisons
still work without a key when custom profile resolution is not needed.

Set profile **Game details** to **Public**. The app uses no Steam sign-in/cookies
and changes no privacy settings. Missing or rejected keys have specific messages.
A response without an exposed library reports private or unavailable Game details
rather than claiming it is empty. Explicitly empty libraries complete without
exchange-rate or price requests.

**Name** is the default loading order; **Steam order** preserves the API's order,
without implying purchase dates, playtime, or wishlist priority. Free-to-play
games are excluded in the request. The returned games are not a full license/DLC
inventory; individual private games may be hidden. Products without current prices
follow wishlist unavailable/uncompared rules. Up to 1,000 distinct games can be
compared; larger libraries fail explicitly without silently truncating results.
See the [retrieval research](STEAM_OWNED_LIBRARY_API.md) for credentials and coverage.

Library results, filters, sorting, profile, currency settings, and job access are
saved independently under `polisher-library-job` in session storage. Completed
results survive reload in the same tab, even after server jobs expire. Active jobs
reconnect; retry uses that run's settings. Changing currency-panel choices does not
relabel results; submit the profile again to compare with new choices. All four
tabs share one paced worker and job locking. Return to the owning tab to cancel.
Price/rate caches are shared; ownership mappings are never saved in the server cache.

CSV uses the shared schema with `source_tab=library`. `library_profile` is blank
unless **Include library profile** is checked (off by default), and
`library_loading_order` records `name`/`steam`. Wishlist/catalog attribution stays
blank. Export includes checked results hidden by filters and adds no requests.
Credentials never appear in CSV.

## Developer and publisher catalogs

Remove an entire catalog with the × at the top-right of its organization's icon.
Mouse hover, keyboard focus and a half-second touch hold reveal the control, as
for individual games. A seven-second Undo notice identifies the organization by
name and role instead of an App ID. The same four-notice stack covers titles and
catalogs. Removal immediately excludes that catalog from display, statistics and
CSV. Titles shared with retained catalogs remain there. Undo restores discovery
position, loaded pages and current-currency results while respecting title removals.

Catalog removal survives polling, expansion, currency updates and reload in the
same tab. Reload finalizes pending Undo. Removed catalogs can be added again from
search. Finalization releases the temporary group/row buffer and cleans private
server results, memberships and source selections; shared Steam caches are retained.
Only catalog/product IDs and job credentials are kept for cleanup retries, bounded
to 1,000 removed catalogs, 10,000 product IDs and 120 job credentials per tab.

Same-origin JSON POST `/api/jobs/{id}/remove-catalogs` requires the job's bearer
token and `catalog_ids` (1–20 distinct IDs). Optional `app_ids` supplies up to 1,000
orphan products for older jobs without membership metadata. Known memberships in
retained catalogs protect shared titles. Repeated cleanup is idempotent and blocks
late worker results. Explicit-products catalog jobs can supply `catalog_memberships`,
a mapping of up to 20 catalog IDs to lists drawn from their selected `app_ids`, so
currency updates preserve group ownership. No organization data is written to the
shared price cache.

Each catalog tab starts with its own search/add step above the shared currencies
selector, followed by comparison results. Their queries and matches remain independent
when switching tabs. Catalog search forms share the Wishlist form's background,
prompt typography and primary-button treatment, with bounded input widths and
aligned desktop actions.

Developer and publisher name searches run after four seconds without edits,
matching wishlist game search. Search Steam submits immediately. Editing or
clearing the query discards outdated matches; switching tabs cancels pending
automatic search. Search does not start a price comparison.
Matches appear in a separate block below the input, with the same coloured rows
and left-side Add buttons as Wishlist search. The prompt reads "Choose a developer
to add to the current comparison." or "Choose a publisher to add to the current
comparison." Each tab retains its own matches; clearing the query clears its
results block.

**Search Steam** finds organizations. **Recheck prices** beside it updates
the loaded comparison. Scroll longer match lists within the results area.
Each match shows its add, loading, added or retry state. For an added organization,
choose **View in comparison** to jump to its catalog. The heading briefly lights
up and receives keyboard focus. Your filters and searches stay in place, even
if they hide every game in that catalog. Removing the catalog hides the link
and Undo restores it.

Use **Search loaded games** in the table header to filter by title across the
current tab.

Each tab remembers its own search within loaded games, availability, discount
uniformity and price filters. New tabs default to **Available**. Use
**Any** to include unavailable products. **Same percentage** includes games
with no discount anywhere. **Uncompared** pauses the uniformity filter.
Pending games appear under **All games** until checked.

One interactive summary covers all loaded catalogs in a tab. Each Steam App ID
counts once in that summary, even when the game appears under multiple credits.
Filtering preserves groups and their order. Each group shows the number of
matching products and keeps its **Load more** action when more are available.
Filtering and title searches use loaded data and make no Steam requests.

Catalog averages, medians and CSV include checked products hidden by display
filters. Changing the primary offer updates the statistics and the comparison.
See **How are catalog averages and medians calculated?** in Methodology & Details.

Open **Developers** or **Publishers** beside **Your wishlist**. Developers starts
with three selected games each from Supergiant Games, CD PROJEKT RED, and Techland.
Publishers features Devolver Digital (US), THQ Nordic (Austria), and 11 bit studios
(Poland), with examples developed by other studios. See [featured catalogs](FEATURED_CATALOGS.md)
for the selected games and verification sources. Each tab compares its starting games
using the currency panel's baseline and comparison currencies.
Names and artwork appear immediately; prices and differences fill in as requests
complete. **Load more** expands products whose Steam store pages credit that
exact name as developer or publisher, depending on the tab. Catalogs include
paid DLC, soundtracks, and other products. **Show free products** is off by default
and remembered separately in Developers and Publishers. It reveals loaded
titles confirmed free in every selected storefront, including demos, without
a new request. They appear as Uncompared and stay out of catalog averages,
medians and CSV. Search and filters still apply.

When only some stores confirm a free listing, the product stays visible by
default and remains in catalog CSV. Storefront cells keep valid prices and
distinguish **Free listing**, **Region restricted** and **Price unavailable**.
A paid extra cannot replace a free listing. A zero quote, a giveaway or a
free weekend alone cannot establish that a product is normally free.

Steam can return its default 25-entry search page despite the requested 12 entries.
Pagination advances through every returned slot, including skipped packages and
bundles. Already displayed examples are not duplicated, and Load more disappears
at the end. Free-only pages still advance; use Load more again to continue.

Use **Find a developer** or **Find a publisher** in the corresponding tab.
Only names with matching products for that role in the baseline region are
returned. **Add** appends that catalog beside the featured entries.
There is no Creator role or homepage-catalog button. Steam homepage suggestions
are used internally to discover possible names, then their product credits are checked.
Use the full credited name: spelling, regional availability, and Steam filters
can affect coverage. Searches accept names and supported Steam organization URLs,
and need no Steam login or API key. See [organization URLs](#organization-urls).
Discovery uses a ten-minute bounded cache with six-hour role-page caching;
searching alone does not fetch regional prices.

The two catalog tabs keep independent results, selections, catalog positions,
and searches when switching tabs. Completed comparisons and selected catalogs
survive reload in the same browser tab. Up to 20 catalogs can appear per role.
When defaults change, former featured entries are replaced while user-added
catalogs and their pagination remain. New defaults are compared automatically.
Older combined-tab selections migrate only when they carry an explicit developer
or publisher selector; old homepage catalogs are not assigned a role.
New entries use the Steam-logo fallback. Existing results retain their comparison
currencies until **Update currencies** or **Recheck prices** applies the currency-panel choices.

Search remains available during comparisons, while adding, refreshing, and
expanding catalogs wait for the active comparison to finish or be cancelled.
Return to the tab running the comparison to cancel it. The visible tabs and internally enabled library share the
paced worker and price cache. See the [search implementation notes](STEAM_CREATOR_SEARCH.md).

The footer labels the initial curated selection as **featured games**. That label
disappears once the catalog expands, including after changing the baseline or
restoring saved results. Expanded footers show the loaded product count and,
when available, Steam's catalog total. The total may include free products that
are excluded from the displayed list.

Each developer's or publisher's icon and name sit above its games, beside an average percentage
difference for each selected foreign storefront. Each compared, loaded product
has equal weight: `(baseline price - converted foreign price) / converted foreign
price * 100`. The mean uses unrounded percentages calculated from displayed prices.
Negative means cheaper in the
baseline, positive means pricier. Missing, pending, free, and zero-reference
products do not contribute. Each average shows its own sample count. Below each
average, the median shows the middle product difference after sorting; with an
even sample size it averages the two middle differences. Both use the same sample
and unrounded calculations.
The header also reports comparison coverage and cheaper/equal, pricier, uncompared,
and pending counts. Cheaper/equal means the baseline price is no higher than every
selected converted foreign price. These statistics describe loaded products only,
including paid DLC and soundtracks; they do not summarize the entire Steam catalog.
Statistics use existing comparison results without additional requests, update
when more products load, and retain the results' currencies until refreshed.

One shared column-heading row sits above all creators. Its sort buttons cycle
ascending, descending and original order for game name, baseline price, absolute
difference and percentage difference. Each catalog sorts its own titles; catalogs
keep their positions. Missing numeric values stay last. Each role remembers its
sort through reload, expansion and currency updates. Wishlist rank/date loading
orders do not apply to catalogs. Regional headings and
prices align in fixed-width slots and scroll together; game/title, baseline and
DIFFERENCE stay pinned. Per-currency statistics are a separate overview, expandable
when more than four alternatives are selected; expansion survives display changes
and reload. Dividers mark the pinned baseline and DIFFERENCE boundaries.
Medium screens place identity above the price row. Phone cards show the
comparison below the prices. Catalog tables use synchronized horizontal scrolling.
The arrow is shallow, has a flat top and no visible border, and fades most strongly
at its top center; its white label remains accessible to keyboard and screen-reader
users. The introduction keeps the free-product note, progress status, and statistics
explanation with consistent text sizing. The exclusion note sits on its own line.
Currency choices appear in the shared currency panel above the comparison in every visible tab.

Currency selections are shared between tabs. Existing results keep the currencies
used for that comparison; **Recheck prices** applies the current currency-panel
choices to all displayed creator products, including expanded pages. Changing the
baseline preserves existing cursor context and starts new-storefront discovery from
the first page on the next Load more. Use it to
recheck loaded prices after success. Interrupted operations expose the contextual
retry described above, preserving their original currencies and page/selection.
Both actions reuse fresh cached prices, so they do not force new requests for
every product.
Only one comparison can run per browser session. Creator examples wait for an active
wishlist comparison, and both use the same paced background worker.

Wishlist and creator results remain separate. The active tab, creator results,
catalog position, and job access token are saved in the same tab's session storage
to survive refresh. Server jobs still expire after an hour or disappear on restart;
completed creator results saved in the tab can remain visible until refreshed.
Prices and NBP rates use the existing shared SQLite cache. Creator catalog pages
are cached in server memory for six hours (up to 128 pages); a failed refresh can
use a labeled stale catalog less than 24 hours old, except when network access is denied.

Icons come from Steam's avatar CDN, with the bundled official Steam logo as a
fallback. Game artwork continues to use Steam's image CDN. Catalog integration
uses Steam's public storefront JSON/HTML endpoint, verified on 2026-10-02;
it is not a documented Steamworks API contract. Malformed pages fail visibly
instead of executing or forwarding Steam HTML. Each catalog tab has a CSV
download below its catalog list. The CLI does not provide creator browsing.

### Organization URLs

Available in 0.10.0.

The developer/publisher search field accepts a name or a Steam organization URL.
Resolution runs after four seconds without edits, or immediately with Search Steam.
Verified credit names appear below the input with Add on the left. Resolution does
not start a price comparison; Add uses the normal catalog workflow and displayed
currencies. A catalog already selected by name cannot be added again by URL.

Supported Steam store paths are `/developer/NAME`, `/dev/NAME`, `/publisher/NAME`,
`/pub/NAME`, numeric `/curator/ID` homepages (including their display slugs), and
`/search/?developer=NAME` or `/search/?publisher=NAME`. Homepage about, games, lists
and numeric list subpages resolve to the organization. Steam's `store.steampowered.com`,
`www.steampowered.com` and `steampowered.com` addresses normalize to HTTPS on the store
host. Tracking, locale, fragments and unrelated search filters are discarded.
Search links must identify exactly one developer or publisher. Names retain the
100-character limit; URLs allow up to 1,024 characters. App, franchise, ordinary
curator, community-group and external-company links are not supported.

Steam documents all four named homepage prefixes as aliases, so a `/publisher/`
URL can legitimately identify a developer too. Resolution verifies credits for
the active tab. It uses the homepage ID and up to twelve product samples to find
credit names linked to that same homepage; homepage labels and aliases are not
assumed to be credit names. Newer pages without product links use one bounded
homepage-catalog page to obtain samples. Each name must have a nonempty catalog
for the selected role and storefront. Multiple verified names can be offered.
This is bounded discovery, not an exhaustive list of every name linked to a page.
If no catalog can be verified, try the exact credit name from a game's store page.

When only the other role can be verified, a popup explains the result and offers
Stay here or Open Developers/Publishers. Opening the other tab carries the URL
into its search field; adding still requires Add. Escape closes the popup.
Search errors and unverifiable pages remain visible below the input. Editing the
query or switching tabs discards outdated responses and closes old warnings.

URL resolution shares Steam pacing, retries and the ten-minute bounded search
cache. It retrieves identity and credit metadata, not regional prices or best offers.
Only supported Steam addresses are fetched; redirects are validated and bounded,
and homepage HTML is size-limited and parsed without execution. Added catalogs
retain existing sorting, filtering, pagination, currency updates, removal/Undo,
CSV and reload behavior. URL resolution requires no sign-in, cookie or API key.

### Retry catalog comparisons

The comparison control in each catalog results heading describes the available
operation. Successful comparisons offer **Recheck prices**. Failed,
cancelled, expired or partially failed price comparisons offer **Retry comparison**.
An interrupted catalog addition or expansion offers **Retry loading NAME**, using
the organization's name. Initial catalog-registry failures offer **Retry loading
catalogs**, even though search is not ready yet. Currency-update recovery uses
**Retry currency update**, including incomplete updates with technical failures.

Retry repeats the original currencies and product selection or catalog page,
ignoring subsequent unapplied currency edits. To apply a new currency selection,
use **Update currencies**, including after an interrupted first comparison when
products are already loaded. Expanded pages are deduplicated, so
retrying a partially checked page does not skip its unchecked products or add
rows twice. Completed results, filters, sorting, credit display and catalog
positions remain available. Shared caches retain their normal freshness rules.
The controls respect the same shared worker lock as other comparisons.

Each role retains its pending comparison/currency retry through reload in the
same tab; running jobs reconnect before retry is offered. Removed products stay
excluded. Removing the target catalog clears its catalog-load retry. Starting
another comparison, addition or expansion replaces the previous retry context; successful recovery
restores Recheck prices. Name-search failures continue to use Search Steam.

## Run the command-line prototype

The sample SteamID64 `76561198000000000`, `/id/example` URL, and `your-key`
are placeholders; replace them with your own values. They are not a working demo.

Numeric SteamID64 values and `/profiles/...`
URLs work without an API key:

```powershell
python .\steam_wishlist_compare.py 76561198000000000
```

## Choose comparison storefronts

The command-line prototype retains Poland (PLN) as its baseline. Select one to
36 supported comparison storefronts with `--regions` after the Steam identifier.
For example, `us` is USD, `de` is EUR and `jp` is JPY; see [the full mapping](STOREFRONTS.md).

```powershell
python .\steam_wishlist_compare.py 76561198000000000 --regions de
python .\steam_wishlist_compare.py 76561198000000000 --regions de us
```

Without `--regions`, the default is `us de`. Selection order is preserved in
results. Currency is determined by the storefront; arbitrary currency/region
pairs, duplicate regions, and the home region are rejected before requests or
cache initialization. The web currency panel additionally lets any supported
storefront become the baseline; it is not inferred from the Steam account. Run with `--help` for command-line help.

## Custom Steam profile URLs

Steam requires a user Web API key to translate a custom `/id/name` URL into a
numeric SteamID64. Register a user key at
<https://steamcommunity.com/dev/apikey>, then expose it only to the current
process:

```powershell
$env:STEAM_WEB_API_KEY = "your-key"
python .\steam_wishlist_compare.py https://steamcommunity.com/id/example
```

The key is not written to the cache or repository. When it is absent, the tool
explains that vanity resolution was skipped and still tries the legacy wishlist
endpoint. That fallback is not a reliable workaround: the 2026-09-12 research
probe received a store-homepage redirect instead of wishlist JSON. Prefer a
numeric SteamID64 when vanity resolution is not configured.

Do not commit a populated `.env` file. The project does not automatically load
`.env`; `.env.example` only documents the supported variables.

## Rates and comparison methodology

The results include each currency's NBP mid rate and source table, its publication
(`effectiveDate`) date, and whether it came from a live request, cache, or stale
cache. See the [NBP API documentation](https://api.nbp.pl/en.html). The publication
date is separate from the time the application fetched the rate; currencies can
have different publication dates.

The backend loads both latest complete tables A and B upfront for the first
foreign-currency comparison, using one request per table before retries. All rates
are cached, including currencies outside the active comparison. Each table has
its own 24-hour cache age; subsequent comparisons refresh only missing or expired
tables, even when the currently selected rates belong to the other table. Empty
or PLN-only requests need no NBP data and do not preload tables.

Only the active comparison's requested rates are returned in its results. Later
currency selections reuse the cached observations from either table. A table
failure does not block a comparison whose requested rates remain available from
live data or cache. Currency codes absent from both tables fail explicitly; this
does not add Steam storefronts to the interface. Sources distinguish `NBP table A (mid)` and `NBP table B (mid)`.
Use each table's actual publication date rather than assuming it was published
today. API `mid` values already express PLN per one currency unit; do not apply
the multiples used in some printed NBP tables.

Rates are cached for 24 hours. If refresh fails and all needed rates have cached
values, the tool can use them with a visible stale-cache warning. Existing cache
entries migrate automatically; rates without dates are refreshed, or explicitly
shown with an unknown date when refresh fails. Fallback does not reset cache age.

Table writes are atomic: malformed responses cannot partially replace cached
rates. A successful table remains cached even if another required table fails.
Local network permission denial stops retrieval rather than using stale rates.
Cache schema 11 retains each rate's source and records complete-table fetch times;
legacy Table A rows and Steam price observations are preserved on migration.

### Displayed-price equality

The comparison uses the prices shown in the baseline currency. To convert a
foreign price, multiply the original Steam amount by its NBP quote in PLN and
divide by the baseline currency's NBP quote. PLN has a quote of 1. Keep the
ratio exact until rounding the result. A midpoint rounds up.

| Baseline currency | Decimal places |
| --- | ---: |
| CLP, JPY, KRW, VND | 0 |
| KWD | 3 |
| All other supported currencies | 2 |

Apply the same precision to the baseline price itself. For example, 2.50 USD
at a sample rate of 3.751 PLN per USD converts to 9.3775 PLN. That displays as
9.38 PLN and ties a 9.38 PLN baseline. The difference is 0.00 PLN and 0.0%.
If the displayed reference is zero, the percentage is unavailable.

The first selected alternative wins a displayed tie. Default game prices,
Steam offers and mixed primary offers follow the same rule. Sorting, filters
and catalog statistics use these amounts. Average and median calculations use
the individual percentages before rounding them to one decimal for display.
The original Steam amounts and NBP quotes remain available for other analyses.

`FAIR` means the baseline price is no higher than **every** selected foreign price
converted to the baseline currency. This is a currency-conversion indicator, not a complete
judgment of consumer fairness or a checkout quote:

- No VAT or sales-tax adjustment is applied; displayed US and EU prices may
  have different tax treatment.
- Payment-provider fees and conversion costs are excluded.
- Germany is the EUR storefront proxy selected by this tool; prices elsewhere
  in the euro area may differ.
- Regional prices can be cached or fetched at different times.

Analysis results retain rate records and versioned methodology metadata for UI
rendering and exports.

## Diagnostic events

The web app and preview write structured JSON Lines events to
`.steam-price-polisher/logs/events-<PID>.jsonl` by default. If
`STEAM_PRICE_POLISHER_DATA_DIR` is set, logs live in its `logs` subdirectory.
Each process has its own file so duplicate startup attempts cannot interfere
with another server's rotation. Files rotate at 2 MiB, keeping three backups
per process (about 8 MiB total). Files from previous processes remain available;
remove those old files when no longer needed. Generated event files are ignored
by Git. Logging uses Python's standard library; no external service is involved.

Normal logs include server startup, shutdown reason, startup failures, job
queue/start/cancellation/completion/failure, and upstream request failures with
service, operation, attempt, timing, status/socket code, and retry decision.
Successful requests, cache provenance, and idle/closed client connections are
included only at DEBUG level:

```powershell
$env:STEAM_PRICE_POLISHER_LOG_LEVEL = "DEBUG"
python serve_web.py
```

Restart with `STEAM_PRICE_POLISHER_LOG_LEVEL=INFO` (the default) for normal detail.
The terminal stays at INFO even in debug mode. Set variables in the launching
shell; the project does not automatically load `.env`. The CLI does not configure
file logging automatically.

Events contain a UTC timestamp and process ID. Use `job_id` to connect a job's
lifecycle to its requests and cache events; it is the internal job ID returned
when a comparison starts, not its access token. The logger records counts, not
game lists or prices. It excludes profiles, IP addresses, API keys, cookies,
tokens, URLs, headers, response bodies, and raw exception text. Unexpected errors
retain their exception type and an allowlisted project code location, without
locals, source lines, or absolute paths. Log files are local diagnostics and
are not served by the web app. File logging failures leave the server running
with console diagnostics and a fixed warning.

## Tests

```powershell
python -m unittest discover -v
```

Run the complete frontend suite from the repository root with Node.js.

```powershell
node --test tests/test_web_render.cjs
```

The runner discovers `*.test.cjs` files directly under `tests/frontend/`.
Each module can also run independently. For example, to check phone cards
and touch interactions, run `node --test tests/frontend/mobile.test.cjs`.
Shared DOM utilities, sample data and app setup live in
[`tests/frontend/helpers/`](../tests/frontend/helpers/).

Repeatable preview lifecycle checks (included in the Python suite):

```powershell
python -m unittest tests.test_server_lifecycle -v
```

These launch temporary servers on available loopback ports, verify health,
duplicate-instance rejection, shutdown and restart, and loss of the launching
process. They use temporary data directories and make no external requests.
On Windows the tests launch the interpreter directly with the virtual
environment's packages so the process IDs match the server logs. They cover
the local preview server. Waitress and container shutdown need separate checks.

## Profile attribution and sale prices

The current profile, selected regions, baseline, and loading order are restored
with the comparison in the same browser tab. Each result also carries private
profile attribution until its one-hour expiry.

Each storefront retains its own final price, base price, and discount percentage.
The comparison uses final prices, including sales. The UI shows sale badges and
original-currency base prices; it never copies one region's discount to another.
Unknown metadata is labeled explicitly. Old price-cache entries are refreshed
on the next web comparison to obtain sale details. The web app and CLI normally reuse regular
prices for one hour and sale prices for 15 minutes. Checkout prices can change.

Steam policy sources: [Pricing](https://partner.steamgames.com/doc/store/pricing?l=english)
and [Discounting](https://partner.steamgames.com/doc/marketing/discounts?l=english).
Publishers set regional base prices; minimum transaction thresholds can affect
local availability. Discounts reference established base or introductory launch
prices. The public documentation does not provide a blanket guarantee that every
regional offer has the same discount, so this tool checks each independently.

## Regional discount assumptions and retrieval cost

Research checked on 2026-09-10, including community observations outside Valve's
policy documentation:

- During Sekiro's April 2022 promotion, users reported a 50% discount in Western
  regions but no discount in parts of Asia. See the
  [contemporaneous Steam Community report](https://steamcommunity.com/discussions/forum/1/3279192886604240573/)
  and [independent Reddit discussion](https://www.reddit.com/r/Steam/comments/uc1qof/).
- These are historical user reports about regional offers. They are not a fresh
  live measurement or proof that the same package can receive different
  per-currency percentages. Regional publishers/packages are a possible explanation.
- Accordingly, the app does not assume that every regional offer for one app
  shares its sale status. It retains the actual returned values for each region.

This does not add a separate discount request. Each existing regional
`appdetails` response includes the currency, final price, base price (`initial`),
and `discount_percent`. A cold comparison with PL/US/DE still needs up to three
price requests per game, whether discounts are inspected or ignored. Missing
home prices can stop the comparison early; fresh cache entries avoid requests.

Applying a home-region discount to cached foreign base prices could reduce some
future refresh requests, but those prices would be estimates: base prices and
availability can change, regional offers can differ, and rounding matters. This
optimization is not enabled. Preserve observed final prices for the current
comparison; consider measured concurrency or caching improvements separately.


## Discount differences and percentage comparison

Products with unequal known regional discount percentages carry a **Different
regional discounts** badge and can be isolated with the **Different discounts**
filter. This includes sale versus no sale. Unknown metadata is not treated as
zero discount. Hover over the badge for the observed regional percentages;
cached observations at different times can also explain a mismatch.

Each comparable product shows the absolute baseline-currency difference and percentage:
`(baseline final price - cheapest selected alternative in baseline currency) / cheapest selected alternative in baseline currency * 100`.
Negative means cheaper in the baseline storefront. Percentages are rounded to one decimal place;
a zero reference price shows “Percentage unavailable”. Both additions reuse
existing results without extra Steam requests.


## CSV export

The three visible tabs and the internal owned-library prototype use the same
fixed column names and order (CSV schema 1). Library columns remain present and
blank in the visible tabs; no library request is needed to export.
Download CSV exports all currently loaded results, including products hidden by
filters. A running comparison exports only its completed results so far. There
is one row per game/storefront and one row for each uncompared game. Wishlist
profile attribution is optional and off by default: the `wishlist_profile` column
is always present, but its values remain blank unless enabled. Access tokens are
never exported. Source-specific fields are blank where inapplicable.

Developer and publisher tabs export checked products in their selected
catalogs, including mixed and uncompared products. They omit titles confirmed
free in every selected storefront. Both `developers` and
`publishers` columns are included in every tab, regardless of the display checkbox;
multiple names are separated by semicolons, and unavailable credits are blank.
`catalog_role` and `catalog_name` identify membership. A product belonging to
several selected catalogs has separate rows for each catalog. Unchecked pending
products are omitted during a comparison. Catalog exports retain the currency
choices of their own results; their wishlist-profile values are always blank.
Job credentials are excluded from every export.

For regional editions, `game_id` and `steam_url` retain the selection.
The appended `local_app_id` and `local_steam_url` identify the priced
listing and are blank without a game or offer quote. `primary_offer_id`
uses the local App ID for game prices and the offer ID for packages or
bundles. `store_target_app_id` records a confirmed store page override.
`matched_parent_app_id` or `matched_child_app_id` records a verified
regional edition even if it lacks a price.
`identity_reason` explains the relationship and `selected_country_restricted`
preserves Steam's restriction flag for the original selection when supplied.

CSV includes active giveaways with zero as the final and primary prices.
The appended `promotion` field reports the regional game promotion, including
`free_to_keep`. For active claims, `claim_ends_utc` records the known end time,
`claim_package_id` identifies the package and `quoted_final_price` retains
the original numeric game quote in local currency. Missing values stay blank.

The UTF-8 CSV includes original/base/final prices, discounts, prices converted to the baseline currency,
absolute and percentage differences, and exchange-rate provenance. NBP publication
date, original successful retrieval time, and the comparison's rate-check time
are separate fields. Timestamps use UTC. A cache check does not imply a new NBP
request. Older in-memory results without timestamps export blank fields; run a
new comparison after restarting the server to obtain them. PLN identity conversion
has no NBP timestamps. Example exports carry an `example_data` flag identifying the
curated game selection. The shared example marks prices and rates as illustrative
and leaves NBP publication and retrieval fields blank. Live example checks use
the same sources as normal comparisons.

Wishlist comparisons now refresh older price-cache entries missing credits, then
reuse the enriched cache. Already completed results from an older server may still
have blank credits; run another comparison to obtain them. Exporting itself adds
no Steam or NBP requests.

CSV numeric values use decimal points without currency symbols or grouping.
Baseline amounts and differences follow displayed-price equality. Percentages
retain their calculation precision. For a conversion before display rounding,
use `final_price × rate_to_pln / baseline_rate_to_pln` with decimal arithmetic.
Both original quotes are available even when the ratio has a repeating decimal.
Booleans are `true`/`false`.
Unknown or inapplicable values are empty fields; zero remains numeric zero. The file
has a UTF-8 BOM, comma separators, quoted fields, and CRLF row endings. Quotes,
commas, and line breaks inside text are preserved. Credit names and comparison
storefronts/currencies are joined with `; ` in the order received.
Untrusted text starting with spreadsheet formula characters is prefixed with an
apostrophe. JSON could preserve nested results more naturally, but is not currently
offered. Export is generated locally in the browser without additional requests.

### Shared CSV schema

The original 29 price columns keep their names and positions. Profile, catalog,
and credit columns are now fixed across tabs, followed by additional metadata.
Consumers should read fields by header name and use `csv_schema_version` (`1`).
`source_tab` is `wishlist`, `library`, `developer`, or `publisher`. The columns below appear
in exactly this order, reading each row from left to right:

| Fields | Meaning |
| --- | --- |
| `exported_at_utc`, `example_data`, `game_id`, `game`, `status` | Export time, example flag, Steam App ID, title, and `compared` or the skip category. |
| `storefront`, `currency`, `final_price`, `base_price`, `discount_percent` | Observed storefront code and its original-currency final/base prices and discount. Blank for uncompared products. |
| `rate_to_pln`, `rate_publication_date`, `rate_retrieved_at_utc`, `rate_checked_at_utc`, `rate_source`, `rate_cache_status` | The row currency's NBP quote and provenance. PLN uses an identity rate with no NBP dates. |
| `final_price_baseline`, `baseline_difference`, `baseline_difference_percent`, `different_regional_discounts`, `price_provenance` | Converted final price, product-wide difference against the cheapest alternative, discount mismatch, and aggregate price-request sources. |
| `baseline_storefront`, `baseline_currency`, `rate_to_baseline`, `baseline_rate_to_pln`, `baseline_rate_publication_date`, `baseline_rate_retrieved_at_utc`, `baseline_rate_checked_at_utc`, `baseline_rate_cache_status` | Baseline identity, the row conversion factor, and the second NBP conversion leg. |
| `wishlist_profile`, `catalog_role`, `catalog_name`, `developers`, `publishers` | Opt-in wishlist attribution, catalog membership, and both credit lists. Wishlist catalog fields and catalog profile values are blank. |
| `csv_schema_version`, `source_tab`, `catalog_id`, `steam_url`, `comparison_storefronts`, `comparison_currencies`, `wishlist_loading_order`, `checked_index` | Schema/source identifiers, catalog ID, Steam product link, alternatives used by the results, wishlist loading order, and check position within the job. |
| `baseline_final_price`, `cheapest_alternative_storefront`, `cheapest_alternative_currency`, `cheapest_alternative_final_price_baseline`, `baseline_is_cheaper_or_equal` | Baseline price and cheapest-alternative details repeated on each observed-storefront row. Ties retain the first selected alternative. |
| `storefront_difference_baseline`, `storefront_difference_percent`, `base_price_baseline`, `storefront_price_source`, `baseline_rate_source` | Difference against this row's alternative, converted base price, individual price source, and baseline rate provider. Row-specific differences are blank on baseline rows. |
| `skipped_reason`, `skipped_storefront`, `skipped_retryable`, `cache_hits`, `stale_cache_hits`, `live_price_requests`, `developers_known`, `publishers_known` | Controlled failure label, affected region, retry flag, product-level lookup counts, and whether each credit list was supplied. |
| `library_profile`, `library_loading_order` | Additive columns at the end of the shared schema. Opt-in profile and `name`/`steam` library loading order; blank on other tabs. Existing columns retain their positions. |

Both difference types use `(baseline final - alternative final)`, in the baseline
currency. Percentages divide that difference by the corresponding alternative
final and multiply by 100. Negative means cheaper in the baseline. Percentages
are blank when the reference is zero. Product-wide differences repeat across
storefront rows; row-specific differences compare each alternative separately.
An uncompared row contains no partial regional prices, because those observations
are not retained in the comparison result. Available credits and failure metadata
are still included. `developers_known`/`publishers_known` distinguish an empty
reported list (`true`, blank names) from missing metadata (`false`, blank names).


## Storefront thumbnails

Each title links to Steam with a lazy-loaded header thumbnail from Steam's image
CDN. Fixed image slots and reused rows avoid layout shifts; unavailable artwork
shows a neutral fallback. Hovering over either the artwork or title shows the
Steam App ID. Images use app IDs already in the results, so there are
no additional regional price requests. Browsers fetch artwork directly from
`shared.akamai.steamstatic.com` without a referrer. The image policy allows only
that external host.


## Readability and sorting

Wishlist search sits above **Game name**. It filters loaded titles locally
and preserves the sort order. On desktop the second row stays below the
horizontal scrollbar while you scroll through the comparison. The **Go to top**
button (**Top** on narrower tables) above the game artwork fades in as you scroll down. It brings the
tab’s comparison summary back into view without
changing your horizontal scroll position.

Select **Game name**, a bold currency code, or one of the two **Difference**
controls. The first click sorts ascending, the second descending and the third
restores loading order. The arrow lights at the corresponding end. On Developers
and Publishers, games sort within each catalog and the catalogs stay in place.

Storefront sorting uses the displayed primary price in the baseline currency.
Ties keep their loading order. Missing prices stay last in either direction.
The selected storefront stays sorted when columns move. Removing it restores
loading order. The country descriptions below the codes are plain text.

Uncompared
shows contextual help explaining missing prices, failed requests, and the separate
availability toggle. Storefront labels remain geographic: currency alone does not
establish identical regional offers.


## Baseline and comparison selection

Select a baseline in the searchable currency panel above the comparison and one to 36 other currencies.
The baseline cannot also be an alternative. Select all chooses every other
representative storefront; Clear all removes alternatives. Search does not deselect
hidden choices. The browser and API use the same 37-currency registry. See
[supported storefronts and table behavior](STOREFRONTS.md) for the complete mapping,
pinned columns, synchronized horizontal scrolling and amount-unit validation.

Selection cards show circular flags alongside currency/country text. EUR uses
the EU flag; its prices still come from Germany. The flags load from one locally
bundled SVG sprite and need no external flag service. Named summaries use
"USD and EUR" for two alternatives and "USD, EUR, AUD, and CAD" for four;
more than four alternatives use the existing storefront-count summary.

NBP reports PLN per currency unit. The conversion into baseline currency B is
`rate_to_pln[A] / rate_to_pln[B]`; PLN has an identity rate of 1. The rate notebook
retains the underlying PLN quotes and dates. CSV additionally includes the
baseline storefront/currency, derived conversion factor, and baseline rate's
publication/retrieval/check times and cache status, preserving both conversion
legs. Final-price and difference columns now use baseline-neutral names.

Selections persist with the saved comparison and retry request. Changing form
choices does not relabel existing results: their baseline remains the one used
for that run. Old saved requests without a baseline default to Poland. Examples
use the selected baseline and alternatives.


## Remembered comparison selections

Changing the baseline temporarily excludes conflicting comparison currencies
without forgetting them. Returning to a non-conflicting baseline restores them.
Explicit checkbox edits replace the remembered choices, so a newly selected pair
wins over a previously hidden currency. Up to all 36 alternatives may be selected.
Restoring a saved comparison replaces the preferences with that run's selections.
Regression tests exercise actual change handlers, repeated switches, explicit
replacement/deselection, welcome captions, busy state, and saved restoration.

## Polling a comparison

Use `GET /api/jobs/{id}` with the job's bearer token. By default, a `200 OK`
response contains the entire current snapshot. After applying a response,
send its `ETag` unchanged in `If-None-Match` on the next poll for the same job.
A `304 Not Modified` response has no body. Keep the current rows, cursor and
tag. Stop polling when the job finishes.

The browser waits 1.2 seconds after each successful active poll. It restarts
without a validator on reload or reconnection. Omit `If-None-Match`,
`X-Wishlist-Cursor` and `X-Job-Progress` to request a full snapshot. Every
poll requires authorization. Polling does not extend the lifetime of a finished job.

### Progress during currency updates and game additions

The browser keeps the displayed wishlist available and sends
`X-Job-Progress: 1` when polling a wishlist currency update or manual game
addition. Active jobs return only `state`, `message`, `total` and `checked`.
Use `checked` for the progress bar. Older servers return the full snapshot,
so clients can use the length of `items` when `checked` is absent.

Keep sending the header on each poll, including retries. Active progress
responses have their own ETags. An unchanged poll can still return 304.
When the job ends, the server returns that job's full snapshot. The browser
appends new games or replaces the table for a currency update on
`complete` or `partial` and keeps the previous
results on `failed` or `cancelled`. A nonempty `X-Wishlist-Cursor` takes
precedence over the progress header.

### Incremental wishlist results

The browser opts in for ordinary wishlist comparisons. Catalog and library
polls continue to use full snapshots on change.

1. Send `X-Wishlist-Cursor: start` without a tag to get all available rows.
   An incremental wishlist response includes a `row_cursor` object with
   `generation`, `offset` and `checked`.
2. Keep the rows in server order, before applying sorting or local exclusions.
   Send `X-Wishlist-Cursor: <job id>:<generation>:<checked>` with the last
   tag. Use the server's `checked` count even while a game is hidden during Undo.
3. If `offset` is zero, replace all rows. Otherwise append `items` only if
   the generation matches and the stored row count equals `offset`. The
   resulting count must equal `checked`. Restart from `start` on a mismatch.
   Apply progress, rates, warnings and errors even when no rows arrived.
   An empty batch at a positive offset leaves the table in place.
4. Apply the same rules to the final batch before stopping. Use `checked`
   to verify the assembled rows. A partial, cancelled or failed comparison
   can finish with fewer rows than `total`. Keep the complete assembled list
   when saving results and discard the cursor.
5. A `200 OK` response without `row_cursor` replaces the entire snapshot.
   This also supports servers that return a full result at completion.

Local wishlist removals and Undo leave the cursor valid. An explicit API
request that removes a server row changes the generation. The next poll with the old
cursor returns all remaining rows at offset zero. Incremental delivery then
resumes. Invalid cursors also trigger a full refresh.

## Backend currency changes after loading

The browser uses this endpoint for live wishlist and example updates. Programmatic clients
can submit a same-origin JSON POST to `/api/jobs/{id}/currencies` with the source
job's bearer token and a body such as `{"home":"us","regions":["pl","gb"]}`.
The 37 supported storefronts and one-to-36 alternatives limit apply; omitted
`home` defaults to Poland, as for initial comparisons. Wishlist requests may
also include `excluded_app_ids`, an array of up to 10,000 distinct numeric ID
strings. Only matching IDs are excluded from the new job. The browser sends
finalized exclusions and keeps pending Undo titles eligible. Other fields,
including new product IDs or loading orders, are rejected.

Only unexpired jobs in `complete` or `partial` state can be used. The response is
202 with a new `id`, new `token`, and `previous_job_id`. Poll and cancel the new job
through the existing job routes using its new token. The source result is unchanged
and remains available until its normal expiry. Clients should keep it displayed
while the new job runs, then adopt the new result and currencies together. A failed
or cancelled attempt can be retried by submitting against the original completed
job. Concurrent currency changes for the same chain of comparisons are rejected,
even from another session. Session and capacity limits apply. Sequential comparisons have no
per-minute start limit; Steam requests still share the 1.5-second pacing gate.

The operation preserves the emitted order of the remaining selection. It does
not reload a wishlist, owned library, catalog page or creator search. Catalog
membership and page cursors are retained for that job. To combine multiple loaded
catalog pages, the frontend submits their unique app IDs through the existing
`/api/creator-jobs` endpoint with `mode: "products"`, home and regions; it keeps
group membership and pagination state locally. That path also skips discovery and
reuses the shared caches. Page offsets must retain their discovery storefront context;
later pagination in another storefront restarts discovery and deduplicates loaded
products. See the implemented frontend behavior in [ROADMAP.md](ROADMAP.md).
Owned-library
currency changes remain behind the same internal feature flag.

Initial loading fetches only selected Steam countries. Successful regional default
prices, metadata and best offers are retained in the shared cache even when another
region prevented a game comparison. Currency-change jobs reuse fresh observations
and fetch missing or expired observations only for their selected countries.
Switching back to fresh cached countries makes no Steam requests. A stale best offer
can refresh independently of a fresh default price. Exchange rates use their normal
cache rules; a fresh Steam cache alone does not imply zero NBP requests.
Cancellation retains completed cache writes. Normal pacing, retries, stale fallback,
provenance and local-network-denial handling remain in effect.

Loaded selection/order and profile attribution are private, expiring server memory;
the shared cache stores no profile-to-game mapping. Server restart or source-job
expiry requires a new initial wishlist comparison for currency changes; the
browser submits it automatically when Update currencies encounters an expired
source, retaining displayed results until the replacement finishes. Catalog
updates use saved loaded IDs. The frontend preserves view settings and restores
displayed/pending state separately.

## Continuing development

The owned-library prototype, introduced in 0.5.0-beta, remains hidden behind an
internal flag. Authenticated live testing remains TODO; see the
[development roadmap](ROADMAP.md) before enabling it. The available wishlist,
developer, and publisher features retain the shared CSV and product credits.

Follow the preview lifecycle guidance above and inspect the repository state
before continuing. Git and the [changelog](../CHANGELOG.md) record completed work;
the [roadmap](ROADMAP.md) lists future directions. Read
[docs/STEAM_SORTED_WISHLIST_API.md](STEAM_SORTED_WISHLIST_API.md) before
changing wishlist retrieval or adding Steam-compatible loading orders.

### Product credits

Your wishlist shows both **Developer:** and **Publisher:** beneath each game's
artwork/title. On phones, expand the card to see both credits. Role labels
and names share a fluid grid, so both name lists align and wrapped names stay in
their own column. See [text and localization decisions](TEXT_AND_LOCALIZATION.md)
for wording and future translation guidance. All reported
names appear, including multiple developers and co-publishers. Missing or empty
credits show Unavailable; pending rows show Loading…. Credit text also appears
on example comparisons and skipped results when metadata is available.
Existing results from an older server show Unavailable until a new comparison
supplies their missing credits. Sorting, filtering, and displaying credits do not
fetch additional prices or metadata. Both lists are already included in CSV.

The Developers tab shows publishers, and the Publishers tab shows developers.
By default, credits appear as small text below each product title. Check
**Show publisher column** / **Show developer column** beside the best-offer checkbox to move the
credits into a separate labeled column. All reported names appear, including
co-publishers. Each tab remembers its display mode;
missing credits are labeled Unavailable. Credits come from Steam StoreBrowse
metadata and are cached independently of prices. Older saved catalog
comparisons refresh once to obtain credits.


## Regional editions

When all selected storefronts are covered, the row keeps its storefront
title, including when a linked edition supplies a price. If a storefront
still lacks both a game price and a purchase offer, the web app can show
the selected App ID's Steam Library name, such as **Dishonored RHCP**.
Free listings count as covered. A request failure alone cannot trigger
this lookup. The displayed title also appears in CSV. Initial alphabetical
loading and edition matching continue to use storefront metadata.

The web app batches eligible IDs across countries within each pricing
window in an anonymous Steam Community GetApps request. It reuses English
names in memory for up to seven days. Missing or invalid names leave the
usual title in place. No access to a user's Library is needed.

The web app keeps your selected Steam App ID for list position, catalog
membership, removal and Undo. Hover over or focus the artwork or title
to see a floating tooltip with the Steam App ID or regional IDs.
On touchscreens, tap once to see the IDs and tap the same link again to
open the selected game on Steam. Tap elsewhere or press Escape to dismiss.
The tooltip lists App IDs on the left and all corresponding countries
on the right. It marks the baseline country
when it has a quote. A separate **Store page** label identifies a confirmed
Steam destination without implying a price.

For example, selecting either Fallout: New Vegas 22490 or 22380 can use
22490 in Poland and 22380 in Germany and the US. Each country needs its
own current quote.
Regional releases can differ in language or content. The comparison cannot
establish personal purchase or activation eligibility.

The app checks for a regional edition only when Steam explicitly restricts
the selected app and there is no usable or conflicting original price,
offer or free listing. The same selection must have an accessible listing
in another selected country. Steam must link the two editions directly.
Either the selection identifies its parent or a local child identifies
the selection as its parent. A linked game can be an upgrade for existing
owners, so the link alone cannot establish that the editions are equivalent.
Both listings must be visible games with identical titles and nonempty
developer sets. The sets must match or one must include the other.
Matching uses creator IDs when both sides supply them and exact names
otherwise. Conflicting IDs block a match.
A publisher difference alone does not. Missing evidence, a chain of links
or a conflicting relationship leaves the selected edition in place.

If the input contains both App IDs, each keeps its own row. The app
applies the usual statistics and CSV rules to each selection independently
and disables substitution between them.
A missing price, a bare access denial or a lower alternative price cannot
start matching. Steam's selected package or bundle stays tied to the local
app and country. Package contents remain unverified.

The ordinary StoreBrowse response supplies the subtype, credits, parent and
store destination. An override may require a local listing check. If the
selection has no parent, the app looks for a child in fresh local listings
and recent game search results. For unresolved selections it queries Steam
in batches by country and parent App ID. Discovery never searches by title.
The app can reuse complete query results in memory for up to ten minutes,
including empty results. An empty result cannot establish unavailability.
Failed or incomplete queries are discarded. Multiple plausible children
leave the selection unchanged.

The app checks a candidate's own local StoreBrowse listing and quote before
using its price. These checks use the existing batch limits, request pacing
and cache. Price and Discount loading may read
other selected countries' listings early to resolve the baseline before
ordering. Display changes and CSV exports use the loaded observations.

The API keeps the selection in `app_id`. Each country's `storefront_evidence`
identifies the app used there. For differing IDs, `regional_identity` maps
countries to a `target_app_id` and reason. Both `direct_parent` and
`reverse_child` retain the original restricted observation in `original`.
A `store_override`, `unpriced_parent` or `unpriced_child` entry leaves
the original observation in place. Earlier cache entries can lack
relationship evidence until their normal refresh.

## Batched retrieval and Steam best purchase offers

The web app uses one batch pipeline for every list size. Default prices come from
appdetails price-only requests, and StoreBrowse supplies metadata and Steam's
selected purchase option. Each request has one country context. The existing
selection limit is now one to 36 alternatives, using one representative country
for each of the 37 supported live currencies.

During a live batch, the backend keeps the default quote, listing and selected
offer separately for each App ID and country. The internal
`CachedBatchPriceService.storefront_evidence(app_id, country)` lookup preserves
reported amounts and discounts alongside calculated percentages, listing flags,
promotion terms and observation times. An access denial alone does not establish
a country restriction. Missing flags remain unknown. A failed price lookup
can still have a successful listing response, and conversely.

Cache schema 11 stores these fields with their original observation times.
Comparison rows carry them in `storefront_evidence`, keyed by country. Older
caches and saved comparisons leave missing evidence unknown. A failed
refresh records its own time and retry status. It cannot extend the previous
quote's lifetime. A currency mismatch retains the rejected quote separately
from the previous observation.

Each batched result also includes `storefront_status` by country. The `game`
and `offer` entries describe the default listing and Steam-selected purchase
option independently. The quote and offer amounts remain in `default_prices`
and `best_offers`.

| Field | Interpretation |
|---|---|
| `availability` and `reason` | A current quote or explicit free listing supports `available`. An explicit country restriction supports `restricted`. Conflicting evidence, bare access denial and missing quotes alone yield `unknown`. `unavailable` is reserved for confirmed absence of a route. |
| `pricing` | `priced` includes a numeric zero. A `free_listing` needs explicit listing evidence. `missing` supplies no amount. |
| `promotion` | `sale` includes an ordinary discount to zero. A currently valid zero-cost claim package can report `free_to_keep`. Other states are `none_reported` and `unknown`. |
| `condition` and `prerequisite_app_ids` | Known DLC parents and conditional free offers retain their App IDs. A generic parent link alone leaves the relationship unresolved. Anonymous checks cannot establish personal eligibility or ownership. |

Each country also carries `unlisted`, `coming_soon` and `play_access`. Temporary
play can coexist with a paid sale. A price remains usable for an upcoming or
unlisted game. These flags cannot establish pre-purchase terms. An offer
status describes the quoted package or bundle. Its contents are unverified.
The legacy skip category describes the first comparison gap. Consult the
country entries for acquisition evidence.

An explicit zero-cost free-to-keep package with a known deadline limits reuse
of the associated quote and offer. At the deadline the affected cell shows
**Offer ended. Recheck prices.** Other storefront prices remain visible.
The row no longer contributes a verdict or percentage to the comparison.
CSV exports omit expired amounts and identify the affected storefront.
An open tab updates locally and a restored tab checks the deadline before
display. Neither action requests new prices. Use **Recheck prices** to
request a current quote. A newly checked paid price can stand on its own.

A sale ends at the earliest reliable end time among its active discounts.
A package deadline also applies to the game when the regular and final
amounts both match the game quote. An independent package or bundle can
expire while the game comparison remains valid. A free weekend affects
temporary access only. It never makes a paid purchase free.

The API supplies `claim_deadlines`, `price_deadlines`, `offer_deadlines` and
`play_deadlines` as
Unix timestamps in seconds, keyed by country, and `recheck_regions` for cells
that need fresh prices. A deadline crossing
invalidates the polling validator and restarts incremental results at offset
zero. The underlying observations remain available as historical evidence.
Expiry does not extend server retention.

During an active giveaway, a fresh regional package explicitly marked free
to keep with a final amount of zero establishes a zero acquisition price in
both display modes. The web app shows **Free to keep** even when best offers
are hidden. The original numeric game quote stays in the evidence. A valid
regular reference supports the crossed-out price and 100% badge. An ordinary
zero-price sale, temporary play or a discount percentage alone cannot trigger
the giveaway label.

A known end time appears in UTC and caps reuse. Without an end time the
usual freshness rules apply on the next check. A saved snapshot cannot
predict the end of an undated giveaway. Stale or conflicting evidence cannot
establish a fresh claim. A zero comparison reference leaves the percentage
blank, including when both prices are zero.

The catalog comparison counts include giveaways. Each regional mean and
median excludes pairs involving a giveaway. Other paid pairs remain eligible.

On phones, open **Display options** to find the checkbox. On wider screens,
the checkbox sits directly above the comparison table in each tab. Wishlist and
both catalog tabs place the primary offer choices to its right when space permits.
The Availability
row can show all products, hide unavailable ones or show only unavailable ones.
Request failures alone do not count as unavailable. Discount uniformity
compares percentages across storefronts. The blue circular i button after
the offer label opens an explanation without
changing the checkbox. Close it with its circular X, the i button or Escape.
Clicking elsewhere leaves it open. The bubble opens centered on the i, adjusting
near viewport edges, and scrolls with the page. Its setting is shared across tabs
and survives reload in the same browser tab.

Enable **Show Steam's best purchase offers alongside game prices** to reveal
**Game price primary** and **Steam's best offer primary** radio choices. A cheaper
qualifying Steam-selected package or bundle forms a paired structure with its game,
within one table row. The primary controls price sorting, filters, differences,
counts and catalog statistics. The secondary follows it through filtering, ordering,
removal and Undo. If a country has no cheaper alternative, its game price is used.
An available selected offer can make an otherwise uncompared game comparable.
With the checkbox off, the game is primary and alternatives are hidden.

Both datasets are fetched during loading, so changing these controls requires no
network request. Settings are shared across tabs and survive reload in the same
browser tab. Older results may need a new comparison to populate offer data.

Each alternative identifies its package or bundle and links to that purchase
option. Anonymous prices assume no existing ownership. Steam may choose different
editions/bundles between countries, and personalized eligibility can change the
checkout price. Recurring subscription options are not compared. StoreBrowse does
not supply an explicit currency code in these responses: currency is attributed
to the requested supported storefront and that basis is retained in tooltips/CSV.

Discounts prefer Steam's percentage when it matches the regular/current-price relation.
Only missing or inconsistent percentages are calculated as
`(regular price - current price) / regular price × 100`, rounded down to whole
percentage points and marked ≈ (for example, ≈−33%). Calculated sales below 1%
show ≈0%. Hover over a discount badge to see whether Steam supplied the percentage
or the app calculated it. CSV appends `discount_calculated` and `best_offer_discount_calculated`
flags so consumers can distinguish calculated percentages from Steam's values. Compliance-only references such as a recent low are not
used. Regular bundle discounts remain unavailable when only component savings or
ambiguous reference prices are supplied. This does not prevent comparing current
bundle prices. Default game prices remain separately available with their own base.

For the cheaper alternative, the displayed purple **effective** badge instead uses
`(regular standalone game price - alternative purchase price) / regular standalone
game price * 100`. A game normally costing 100, on sale for 60, with a bundle
costing 45 has a 55% effective discount. This is the cost of acquiring that game
through the offer; it is not the bundle's advertised percentage or an allocation
of its price across components. It is rounded to two decimals for display. If the
game's regular price is unknown or zero, the effective percentage is unavailable.
Different countries can select different offers. The app trusts Steam's selection
and does not enumerate every bundle containing the game.

CSV schema 1 gains additive `best_offer_*` fields after existing library columns:
status, kind, ID, name, original-currency final price, currency, currency basis,
regular price, discount percentage, converted price, source, comparison difference,
and percentage difference. Exports always include these fields regardless of the
checkbox. Missing values stay blank. For an uncompared default game with best-offer
observations, one row per requested region retains those observations separately.
No extra request is made when exporting.

Additional `primary_*` columns record basis, kind, ID, native/converted amount,
discount percentage, effective-discount flag and comparison differences. Existing
default and raw `best_offer_*` fields retain their meanings. Exports include every
loaded game regardless of display filters; the primary columns reflect the current
display choice. Partial default observations are retained even without a full
default comparison. Request counts must still be deduplicated across regional rows.

The legacy `live_price_requests` field now counts physical attempts for default
price, metadata and best-offer batches. Shared attempts are attributed once to the
first emitted game in a window; Name and Price/Discount prefetch attempts join
the first window. A
zero on a later row does not imply that row came from cache. Cache-hit fields count
item-country observations. These per-game fields repeat in regional CSV rows;
do not sum them across those duplicates. Wishlist/NBP requests are counted
separately in the performance report, not this legacy per-row field.

### Steam cache lifetimes

The next comparison checks freshness. Nothing polls Steam in the background.
Both limits below count from the original retrieval. At the maximum age even
a temporary failure cannot reuse the observation. Known promotion deadlines
take precedence over both limits. Saved comparisons remain dated snapshots
and apply known offer deadlines locally.

| Observation | Fresh for | Maximum age including fallback |
|---|---:|---:|
| Regular game price or ordinary listing flags | 1 hour | 24 hours |
| Discounted game price, known giveaway price or selected purchase offer | 15 minutes | 1 hour |
| Missing price, unsuccessful app lookup or ambiguous listing denial | 30 minutes | 1 hour |
| Conflicting quote or listing, or inconsistent discount | 5 minutes | 1 hour |
| Explicit country restriction or free listing | 6 hours | 24 hours |
| Free weekend access | 2 hours | 2 hours |
| Names and developer/publisher credits | 7 days | 30 days |
| Creator catalog page | 6 hours | 24 hours |
| Game and creator searches | 10 minutes | 10 minutes |

A free weekend expires at its next known start or end if that comes sooner.
Steam returns listing flags and purchase offers together. An earlier purchase
offer refresh can also update weekend information. Credits keep their own age
when Steam denies access to a listing.

Metadata/offer refreshes do not reset default-price age. Partial and cancelled jobs
retain completed observations. Temporary-error stale fallback is labeled; local
network denial stops work. Metadata source is included in result data and wishlist
credit tooltips. No wishlist/profile ownership mapping is stored in the shared cache.

Programmatic configuration uses `JobManager(batch_policy=BatchPolicy(...))`.
Defaults: `metadata_size=100`, `price_size=100`, `url_bytes=6000`,
`recovery_calls=7`, `attempt_budget=21`. The latter ceilings apply to each planned
batch and all recovery children, including retries. Throttling does not split
batches; Retry-After also delays subsequent batches after a final failed attempt.
These settings are operational bounds, not published Valve guarantees.

See [measured performance](STEAM_PRICE_PERFORMANCE.md) and
[implemented design](STEAM_PRICE_BATCHING_PLAN.md). Changing loaded-result currencies
is implemented for completed wishlist/example and catalog comparisons; the
remaining layout and performance work is described in [ROADMAP.md](ROADMAP.md).


Discount percentage preference: retain Steam's reported percentage when it agrees
with the known regular/current price relationship, allowing whole-percent rounding
or truncation and one minor unit of price rounding. Calculate a replacement only
when the percentage is missing or inconsistent. A known regular price is required;
compliance-only references and ambiguous bundle bases still remain unavailable.
The same rule applies to live default prices, cached prices and eligible best offers.
Previously cached calculated percentages cannot recover an overwritten upstream
value; ordinary cache expiry refreshes them without extra requests for this change.
