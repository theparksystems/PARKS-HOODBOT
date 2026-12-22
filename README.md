# PARKS HOODBOT

**A free paper trading platform you run yourself. Code decides. A model, if
you add one, only explains.**

The server pulls daily bars, computes every number, applies a strategy rule,
sizes paper positions inside fences you set, watches soft exits while it
runs, and journals what happened. It includes an owner page with an overview,
chat, market charts, an honest backtest, and controls. There are no npm
dependencies to install.

> **Paper only, and the strategy is a placeholder.**
>
> The included EMA crossover is example code so the platform runs end to end.
> It is not a recommendation, it has no proven edge, and nobody behind this
> platform claims it makes money. This repository contains no proprietary
> strategy and no real order code. Setting `DRY_RUN=false` does not change
> that. This is not financial advice.

The machinery is the product: the deterministic engine, the fences, the
journal, the read-only chat tools, and a backtest that does not hide costs
or a weak second half. The edge, if you find one, is yours.

## Fixed in 1.05: the CSV importer reads real exports

The 1.04 importer split each line on commas, so a quoted number with a
thousands separator ("1,001.23") shifted every column after it and the
backtest ran on the wrong prices with no error. 1.05 parses quoted
fields properly, reads semicolon and tab delimited files, accepts
currency signs and thousands separators, reads US dates (01/02/2024)
as the day written in any timezone, and reports a row it cannot read
honestly instead of shifting it. If your 1.04 digest came from a file
with quoted numbers, run it again on 1.05.

## New in 1.04: backtest your own CSV

The Backtest page now takes your data, not ours. No market data ships
with this product, and that is the point: your history is the only
history worth testing your rules against, and it should never have to
leave your machine to be tested.

1. Export daily bars from wherever you keep them: a spreadsheet, your
   broker, a data provider. The file needs one header row:
   `date, open, high, low, close` (volume optional), one row per day.
   Comma, semicolon, and tab delimited files all read; quoted fields,
   thousands separators, currency signs, and US or ISO dates are fine.
2. On the Backtest page, pick the file, pick the strategy (the only
   built in one is the placeholder EMA crossover, labeled placeholder
   because that is what it is), and press Import and run.
3. The engine crunches the file and hands back a digest, not a sales
   pitch: trades, win rate, expectancy, profit factor, total return,
   max drawdown, a year by year split, and a walk forward split with
   in sample and out of sample reported separately and never blended.

Your file is processed in the request that carried it and is never
written to disk. Nobody reads the lines; code computes every number,
the same way twice, every time. An optional split date lets you choose
where in sample ends and out of sample begins; the default is the
middle of your file. The same frozen rules run on both sides, nothing
is refit at the split, and that is stated on the result rather than
hidden.

Honest limits, because a backtest tool that oversells itself is worse
than none: this tests one strategy, the placeholder, on daily bars.
It will not make the placeholder good. Past results prove nothing
about the future, and a small trade count proves very little about the
past either. What it proves is whether a rule survived your own data
with costs on. That is the question worth asking before any other.

## Start in a few minutes

You need [Node.js](https://nodejs.org/) 20 or newer. Check with `node --version`.
No AI key, brokerage account, database, or `npm install` is required.

```bash
git clone https://github.com/theparksystems/PARKS-HOODBOT.git
cd PARKS-HOODBOT
cp .env.example .env        # Windows PowerShell: Copy-Item .env.example .env
```

Open `.env` and set two lines:

```dotenv
OWNER_PASSWORD=replace-this-with-a-long-random-password
RESEARCH_SYMBOLS=SYMBOLS,YOU,CHOOSE
```

Replace `SYMBOLS,YOU,CHOOSE` with symbols you choose, separated by commas.
The platform deliberately ships with no watchlist and no opinion about what
you should follow. If you want Node to make a password for you, run
`node -e "console.log(require('node:crypto').randomBytes(24).toString('base64url'))"`
and paste the result into `.env`.

Then start it:

```bash
npm start
```

Open <http://localhost:3000>, log in, and follow the four steps on Overview:

1. Confirm your symbols. Market and Backtest also accept any symbol you type.
2. Run one paper check and read the closed-bar result.
3. Backtest the placeholder so you can see it whipsaw with costs.
4. Add a free Gemini key only if you want richer explanations and chat.

If the login says `OWNER_PASSWORD` is missing, the server did not see your
`.env` file. It belongs beside `server.mjs`, and the server needs a restart
after you create or change it.

## What paper trading means here

The platform keeps a simulated cash book in its data directory. A paper entry
reduces simulated cash, records fractional shares, and arms a soft stop and
target. A later price check can close it and record simulated profit or loss.
Nothing reaches a broker, no real cash moves, and no tax or brokerage record
is created.

Paper results are still not live results. The data endpoint may be delayed,
the latest reported price may not be a price you could have received, and a
fixed cost in basis points cannot model every spread, halt, corporate action,
or bad fill. Use the book to test plumbing and discipline, not to promise
yourself a return.

### The placeholder rule

`src/strategy.mjs` buys on paper when a fast exponential moving average
crosses above a slow one on the last closed daily bar. Defaults are 12 and 26.
That is the trading equivalent of "hello world." EMA crossovers whipsaw badly
in sideways markets, and the defaults have not been tuned to a symbol or a
period. Expect false starts.

Your strategy replaces that one file. Keep this interface:

```js
signalFor(bars, settings)
// returns { direction: 'long' | null, reason: string, values: object } or null
```

Bars arrive oldest first and contain closed daily bars only. The reason should
state what code verified, in plain language. Values should contain the numbers
behind the decision. The model packet uses a whitelist, so new value names
will not travel to a model until you deliberately review and add them in
`src/model.mjs`.

## Architecture: code decides, model analyzes

```text
Daily data endpoint
        |
        v
Closed bars -> strategy rule -> risk fences -> paper book -> journal
        |                                      |
        |                                      +-> scheduled soft-exit checks
        v
Scheduled analysis: whitelisted public packet -> optional model -> explanation
Chat: question + (tools) menu -> model asks -> code reads -> model answers
        |
        +-> deterministic text when no model is available
```

The boundary is strict:

- **Code owns facts and actions.** Data validation, indicators, signals,
  sizing, duplicate protection, paper fills, exits, journal entries,
  backtests, caps, and cooldowns are deterministic.
- **A model owns language only.** It explains a finished scheduled packet,
  answers one chat question, or offers at most one testable theory in a
  scheduled analysis. It cannot place an order, change a fence, or rewrite
  the book.
- **Chat does not flood the prompt.** The first prompt carries your question
  and a compact `(tools)` menu, with no current market or paper data. If the
  model needs facts, it emits the code `TOOLS`. Code then sends the available
  read-only tool calls with your original query as the context for why data
  is needed, the model picks, code executes only its allowlist, and the model
  answers from those results.
- **Tool results stay narrow.** The six reads cover paper positions and the
  empty queue, market state, placeholder strategy state, recent journal
  entries, a backtest summary, and caps and rules. Code caps chat at two tool
  rounds and three tools a round, validates every name and argument, and
  rebuilds results field by field. There is no order, kill-switch,
  cap-changing, file, environment, or brokerage tool.
- **Scheduled analysis stays public.** Its packet whitelist contains symbols,
  closed-bar values code computed, signal reasons, and headlines only if a
  future fork supplies them. It does not contain the paper book.
- **Questions have no side effects.** Chat and explanations read symbols
  without running the paper book, so asking a question cannot open or close
  a position.

A smarter model will not make the placeholder trade better. We will not
pretend otherwise.

## The owner page

- **Overview** says whether the book is flat, open, paused, or stopped. It
  shows setup steps, paper positions with stop and target, the latest
  closed-bar read, the latest saved analysis, fences, and the journal.
- **Talk** answers one question at a time. Without a key, code answers the
  questions it can verify about the book, exits, fences, setup, live orders,
  data, and whether the placeholder is proven. With a key, the provider,
  model, and any read-only tools code actually ran appear under the answer.
  Chat has no memory across questions.
- **Market** charts daily closes and the placeholder EMA lines for a
  configured symbol or any symbol you type. It also provides the latest ten
  bars as text.
- **Backtest** leads with trade count and the second half, then shows every
  closed trade if you ask for it. Since 1.04 it also imports a CSV of your
  own daily bars and returns a walk forward digest (see "New in 1.04"
  above).
- **Controls** shows settings without secrets, storage, model caps and
  cooldowns, the kill switch, setup help, and the optional Robinhood
  connection.

The page uses no external fonts, scripts, trackers, or telemetry. It works at
phone widths, supports keyboard tab navigation, labels its chart for screen
readers, and gives empty, loading, and error states instead of raw JSON.

## Risk fences and soft exits

The defaults are conservative placeholders, not advice:

| Setting | Default | What code enforces |
| --- | ---: | --- |
| `DOLLAR_FENCE` | 1000 | Starting simulated capital for a new book |
| `MAX_POSITION_PCT` | 25 | Maximum share of paper equity in one position |
| `MAX_POSITIONS` | 4 | Maximum open paper positions |
| `STOP_PCT` | 5 | Soft stop below the paper entry |
| `TARGET_PCT` | 10 | Soft target above the paper entry |
| `COST_BPS` | 10 | Cost charged on each side of paper and backtest fills |
| `FAST_EMA` / `SLOW_EMA` | 12 / 26 | Placeholder periods; invalid pairs return to defaults |
| `EXIT_CHECK_MINUTES` | 15 | Scheduled exit-check interval, bounded from 5 to 60 |

Code also refuses a second entry for the same symbol and signal date, refuses
another position in a symbol that is already open, and fails closed if the
paper book is corrupt. The kill switch blocks new entries while exit checks
keep running. It is persisted, so a restart does not quietly turn entries
back on when storage is durable.

Fractional positions cannot carry broker stop or limit legs, so the server
watches prices itself. While paper positions are open, it refreshes only
those symbols on the bounded schedule above. Manual checks and scheduled
analysis sessions also check exits. This only works while the server is up
and the data endpoint is reachable. The daily endpoint may be delayed, and a
gap through a stop exits at the first price actually seen, not at the stop.
That tradeoff is part of the design, not fine print.

Signal math excludes an in-progress US session until after 4:15pm Eastern.
Exit checks may use the latest price the daily endpoint reports. A manual
paper entry fills at that latest reported price plus costs, so the time you
click can affect the paper fill. The backtest uses stricter next-open fills.

## The honest backtest

The backtest does not offer switches for the uncomfortable parts:

- A signal uses closed bars through yesterday and fills at the next open.
- Costs apply on entry and exit.
- A bar that gaps through a stop or target fills at the open.
- A daily bar that hits both exits counts as the stop, because the order
  inside the bar is unknown.
- Only one position in the tested symbol can be open at a time.
- The first and second halves appear separately.
- On imported CSVs, a walk forward split reports in sample and out of
  sample separately, never blended, with expectancy, profit factor,
  total return, max drawdown, and an annual split in the digest.
- A position still open at the end is neither a win nor a loss.
- The testing count stays visible. It does not change trades; it reminds you
  that the twentieth rule you try needs a higher bar than the first.

Daily bars cannot prove intraday execution. The provider may revise or adjust
history, and the test does not model taxes, borrow, shorting, dividends as
cash, liquidity, halts, or a portfolio of symbols. Past results prove nothing
about the future.

## No key is a complete setup

Without an AI key, the platform still pulls data, computes signals, trades the
paper book, watches exits, journals everything, backtests, charts symbols,
saves deterministic scheduled reports, and answers verifiable chat questions.
The chat labels those answers as code. It does not dress a keyword router up
as an AI, and it will say when a question is outside what code can verify.

That path matters for durability. If a provider changes prices, limits, model
names, or terms, nothing that protects the paper book stops working.

## Optional: a free Gemini key from AI Studio

At release time, the Gemini adapter had passed mock tests but the maintainers
had not run a real key through version 1.05. Treat your first question as the
live check, and read the provider line under the answer. The platform fails
back to deterministic text on anything unexpected.

1. Go to [Google AI Studio](https://aistudio.google.com/) and sign in with a
   Google account. The free tier needs no card and no billing account, though
   Google may ask some projects for mobile verification.
2. Open the API key page. Create a key in a project, then copy it once.
3. Put it on the `GEMINI_API_KEY=` line in your local `.env` file. On a host,
   create a variable with that exact name instead. Do not put the key in code,
   a commit, an issue, or a screenshot.
4. Leave `MODEL_PROVIDER=gemini` as it is and restart the server.
5. Open Talk and ask, "Is the placeholder strategy proven?" The line under the
   answer should name Gemini and the chat model. If it says code answered, the
   same line or Controls will explain whether the key, model name, limit, or
   provider was the problem.
6. Check your own limits in AI Studio's rate-limit panel. As of December 2026,
   Google does not publish one fixed free table for every project. Recent
   projects report about 20 requests a day for Hydrogen and 500 for 3.5
   Flash-Lite, resetting at midnight Pacific. Your panel is the authority.

The lanes stay separate so chat cannot starve analysis:

- `GEMINI_ANALYSIS_MODEL` defaults to `gemini-4-hydrogen` for scheduled
  analysis.
- `GEMINI_CHAT_MODEL` defaults to `gemini-3.5-flash-lite` for chat and manual
  explanations.
- Scheduled sessions run around 4:00am and 12:00pm Eastern Monday through
  Friday, plus 9:00pm Eastern Sunday through Thursday. Each session has a
  90-minute catch-up window and marks itself attempted before any model call.
  If the server is off for the whole window, that session is skipped rather
  than replayed in a burst.

### Caps, cooldowns, and model retirements

The platform persists its own attempt timestamps in `model-usage.json`: at
most 12 analysis attempts and 100 chat provider attempts in 24 hours, and at
most 8 model attempts a minute across lanes. A chat question that needs tools
normally uses three provider calls: menu, tool choice, and answer. A second
tool round can bring it to five, and every call counts. Restarts do not reset
those caps. Other
programs sharing your key still count against Google's limit, which no local
cap can see.

Failures pause only the affected provider lane:

- A rate limit pauses it for an hour. The platform does not retry a 429.
- A rejected key or a model/request rejection pauses it for six hours and
  names the exact setting to check.
- A server error, timeout, network failure, or malformed JSON pauses it
  briefly. One immediate retry is allowed only for a provider 5xx response
  and only while the caps allow it.
- Deterministic text covers every miss. The paper book and exit watcher do
  not depend on the model at all.

If Google retires or renames a model, set `GEMINI_ANALYSIS_MODEL` or
`GEMINI_CHAT_MODEL` to a model your account can use and restart. You do not
need a new release from us for a model-name change.

Free-tier privacy deserves plain language: Google's free terms may let
prompts improve its products, and human reviewers may read them. Scheduled
analysis sends public market facts. Chat sends your question and, only when
the model asks code for current facts, the specific paper state or public
market data returned by a read-only tool. That can include simulated
positions, paper cash, and journal entries. It never includes real account
identifiers, brokerage tokens, passwords, API keys, or data paths, and text
fields are scrubbed for common secret shapes before they travel. If you do
not want paper state in a free-tier prompt, use the no-key path. If you fork
this and widen the tools, that protection becomes yours to keep.

### Optional Cloudflare backup

If `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` are also set, a Gemini
miss tries Cloudflare Workers AI before deterministic text, using the same tools-menu protocol for chat.
`CLOUDFLARE_MODEL` can replace the default model name, and
`MODEL_PROVIDER=cloudflare` forces that provider. Most people should not need
this backup; no key at all is simpler and complete.

## Deploying it

### Railway

1. Fork or clone the repository, then create a Railway project from it.
2. Add `OWNER_PASSWORD` and `RESEARCH_SYMBOLS` as service variables. Add a
   Gemini key only if you want one.
3. Attach a volume before you rely on the book. A mount path such as `/data`
   is fine; Railway sets `RAILWAY_VOLUME_MOUNT_PATH`, and the server detects
   it automatically.
4. Generate a domain and open it over HTTPS. The included `railway.json`
   starts `node server.mjs` and checks `/healthz`.

Without a volume, a redeploy may wipe the paper book, kill switch, reports,
model caps, and optional Robinhood tokens. Controls tells you which storage
the running server actually found.

### Any Node host

Run `npm start`, set `PORT` if the host requires it, and point `DATA_DIR` at a
persistent directory the process can write. Put the server behind HTTPS before
you expose it to the internet. The owner session lasts 12 hours, login pauses
after five wrong tries from an address, and the page sends a restrictive
content security policy, but none of that replaces transport security or a
long random password.

## Data, storage, and backups

Daily bars come from Yahoo Finance's public chart endpoint because it needs no
key. It is unofficial and can delay, change, or rate limit without notice.
Check the provider's terms for your use. The platform caches a symbol and
range for ten minutes, retries only transient network or 5xx failures, and
gives a failed symbol no signal and no guessed price. One bad symbol does not
take down a check for the others.

`src/research.mjs` documents the bar shape. Swap `fetchDailyCandles` for a
provider you have an agreement with if reliability matters; the rest of the
platform should not need to know.

The data directory holds:

- `paper.json` for cash, positions, journal, and the latest read
- `state.json` for the kill switch, attempted sessions, and up to 30 reports
- `model-usage.json` for call timestamps and cooldown reasons, never keys or
  prompts
- optional Robinhood OAuth files with restrictive permissions where the
  operating system supports them

Stop the server before you back up, move, or reset those files. There is no
one-click erase button on purpose. A corrupt paper book stops paper trading
instead of quietly inventing a fresh one.

## Orders and Robinhood: what this deliberately does not do

`src/orders.mjs` is a disabled stub. There is no order placement code, no
arbitrary MCP tool-call endpoint, and no hidden live mode. The optional
Robinhood connection in `src/mcp.mjs` handles OAuth, token refresh, status,
and tool names only. Paper trading, market data, chat, and backtests do not
need it.

If you choose to build live orders in a fork, that is your own deliberate
project. Inspect the live schemas, keep dry runs and logging first, make
submission idempotent, verify the account explicitly, honor the kill switch,
fail closed on unexpected responses, and follow Robinhood's terms. Do not
copy someone else's order shape and hope. You are responsible for every order
your code places.

This release also does not include intraday trading, shorting, options,
crypto, portfolio optimization, tax reporting, alerts, user accounts, or a
hosted service. Narrow is a feature here: fewer moving parts means fewer ways
for an unattended paper platform to surprise you.

## Settings reference

Real environment variables always win over `.env`. The local `.env` reader
supports simple `KEY=value` lines only; it never runs shell code or expands
values.

| Setting | Required | Purpose |
| --- | --- | --- |
| `OWNER_PASSWORD` | Yes | Long random password for the owner page |
| `RESEARCH_SYMBOLS` | For scheduled checks | Comma-separated symbols you choose |
| `GEMINI_API_KEY` | No | Enables Gemini explanations and chat |
| `GEMINI_ANALYSIS_MODEL` | No | Replaces the analysis model name |
| `GEMINI_CHAT_MODEL` | No | Replaces the chat model name |
| `MODEL_PROVIDER` | No | `gemini` by default; `cloudflare` forces the backup provider |
| `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_MODEL` | No | Optional Workers AI backup |
| `PORT` | No | Defaults to 3000 |
| `DATA_DIR` | No | Persistent state directory; defaults to `.data` locally |
| `DRY_RUN` | No | Recorded in status, but this release is paper-only either way |
| `ROBINHOOD_MCP_CLIENT_ID`, `ROBINHOOD_MCP_REFRESH_TOKEN` | No | Fallback for an existing connection you already hold |

The paper fences are listed earlier. Blank values use defaults. Numeric
settings are validated or bounded in code, so a typo cannot create an
unlimited position or a one-second exit loop.

## API shape

Every `/api/` route except login and logout requires the owner session.

| Route | Purpose |
| --- | --- |
| `GET /healthz` | Public health, version, and paper-only flag |
| `GET /api/status` | Setup, fences, model lanes, storage, book summary, latest report |
| `POST /api/run` | One paper check for configured symbols |
| `GET /api/journal` | Paper book, journal, latest read, saved reports |
| `GET /api/research/candles` | Daily bars for one symbol and range |
| `GET /api/backtest` | Honest placeholder backtest for one symbol |
| `POST /api/explain` | Explain and save the current market check |
| `POST /api/chat` | One question; compact tools menu, then at most two rounds of read-only paper or public reads |
| `POST /api/backtest/csv` | Import a CSV of your own daily bars and get the walk forward digest (1.04, importer fixed in 1.05) |
| `POST /api/kill` | Persist the kill switch |
| `/api/mcp/*` | Optional Robinhood connection and tool names only |

## Tests

```bash
npm test
npm run check
```

The suites boot the real server on a throwaway data directory and use mocks
for model providers. They cover the owner gate, setup errors, no-symbol and
no-key paths, the tools-menu protocol, write-tool refusal, tool caps, chat privacy, paper fills and fences, duplicate protection,
soft exits, closed-bar handling, the backtest, the CSV backtester against a
synthetic fixture (parser, digest, walk forward split, metrics math), packet redaction with poisoned
input, both Gemini lanes, Cloudflare backup, retired-model and rate-limit
cooldowns, malformed answers, and session timing. No test needs a key, an
account, or the network.

Tests cannot prove that Google accepts a model name today, that an unofficial
data endpoint will stay available, or that a strategy has an edge. The README
and page label those limits instead of laundering mocks into live claims.

## Troubleshooting

| Symptom | What to do |
| --- | --- |
| Login says a setup line is missing | Put `.env` beside `server.mjs`, set `OWNER_PASSWORD`, and restart. Hosted servers need a variable with that exact name. |
| Run paper check is disabled | Set `RESEARCH_SYMBOLS` and restart. Market, Backtest, and Talk already work. |
| A symbol has no chart or read | Check the symbol first. The unofficial endpoint may also be limiting requests; wait, or swap the provider in `src/research.mjs`. |
| Chat says code answered | That is normal without a key. With a key, read Controls for the cooldown reason and exact setting to check. |
| Gemini model was retired | Set `GEMINI_ANALYSIS_MODEL` or `GEMINI_CHAT_MODEL` to a current model your account can use, then restart. |
| The book vanished after a redeploy | The host disk was ephemeral. Attach persistent storage, set `DATA_DIR` if needed, and restore your backup while stopped. |
| The book says stopped or corrupt | Do not delete it in a hurry. Stop the server, back up the data directory, inspect or restore `paper.json`, then restart. |
| No scheduled report appeared | Confirm symbols are configured and the server was running during the 90-minute Eastern window. Missed sessions do not replay in a burst. |
| Robinhood localhost page will not load | That is expected. Copy the full address from the browser bar and paste it into Controls within 60 minutes. |

## File map

```text
public/index.html   Owner page: Overview, Talk, Market, Backtest, Controls
server.mjs          HTTP routes, sessions, scheduled checks, exit watcher
src/config.mjs      .env, symbols, storage, kill switch
src/research.mjs    Daily bars and closed-session handling
src/strategy.mjs    Placeholder EMA crossover; replace this with your rules
src/platform.mjs    Fences, paper book, soft exits, journal, backtest
src/model.mjs       Tools menu, redacted analysis packet, providers, caps, code chat
src/mcp.mjs         Optional Robinhood OAuth and tool names
src/orders.mjs      Disabled order stub, with the reasons
test/               Network-free smoke and platform suites
```

## Support and license

This is a free release, not a supported product. It ships as is, without a
support or update promise. There may not be another version. Read the code,
run the tests, keep your own backup, and fork it freely when your needs move
past it.

MIT licensed. See [LICENSE](LICENSE).
