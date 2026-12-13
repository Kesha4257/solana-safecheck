# Solana SafeCheck

**Plain-English token check before you swap on Solana.**

Paste any Solana token address (or pick one below) and you get a simple,
readable safety read — Liquidity, Pool Age, Buy/Sell Pressure, Price
Stability and Token Permissions (Mint & Freeze) — shown as a
Safe / Caution / High Risk verdict. No crypto jargon, no charts, no 10 tabs.

> ⚠️ This is an educational tool, not financial advice. It does not
> guarantee anything. Always do your own research.

---

## Screenshots

Real captures of the app running locally against live CoinGecko
(GeckoTerminal) and Solana mainnet RPC data.

**Main screen — SOL check with a green “Safe to Swap” verdict**

![Main screen with the address input, quick-check buttons and a green Safe to Swap verdict](docs/01-safe-verdict.png)

**All five safety checks — including Token Permissions and the Jupiter action**

![All five safety cards for SOL, including Token Permissions (Mint & Freeze) and the Proceed to Swap on Jupiter button](docs/02-five-checks.png)

**Trending token — risk verdict with the warning action**

![Trending token showing a red High Risk verdict, the Pause before swapping warning and the Inspect on Solscan button](docs/03-caution-risk.png)

**Manual wallet inspection — Inspect Wallet**

![Inspect Wallet for vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg showing the SOL balance and token holdings](docs/04-wallet-inspect.png)

---

## Run it locally

No build step, no Node, no dependencies — just a static site.

```bash
# Option A: just open the file
start index.html            # Windows
open index.html             # macOS
# (or double-click index.html in Explorer)

# Option B: serve it locally (recommended, some browsers block local file:// fetches)
python3 -m http.server 8080 # then open http://localhost:8080
```

Then paste a token address (try SOL / JUP / BONK above) and press
**Check this token**.

## Deploy with GitHub Pages

1. Push this repo to GitHub.
2. Repo → **Settings** → **Pages** → source: `main` branch, `/ (root)`.
3. Your app will be live at `https://<you>.github.io/<repo>/`.

## How the CoinGecko API is used

All live market/pool data comes from the
[CoinGecko API](https://www.coingecko.com/en/api) via
[GeckoTerminal](https://docs.geckoterminal.com), the DEX-terminal face of
CoinGecko. No numbers are invented in this app — the safety cards are
computed client-side from real API fields:

- `GET /api/v2/networks/solana/tokens/{address}` — token name, symbol,
  total reserve, top-pool relationships
- `GET /api/v2/networks/solana/tokens/{address}/pools` — pool
  reserves, age (`pool_created_at`), 24h volume, 24h buy/sell counts
  (`transactions.h24.buys/sells`), 24h price change
- `GET /api/v2/networks/solana/trending_pools` — the live trending Solana
  pool for the "Trending Solana pool" chip

For tokens with many pools, the app does not blindly take the first one.
It prefers pools with at least $50k of reserve and ranks them by real 24h
volume (`volume_usd.h24`), then by liquidity (`reserve_in_usd`), and it
skips suspicious "huge reserve, almost no trades" outliers. This keeps
SOL, JUP and BONK anchored to their established main pools instead of a
brand-new side pool. Responses are cached in memory for 60 seconds per
token address, so repeated clicks do not hit the free-tier rate limit.

The app then scores the data with transparent, plain-English heuristics:

| Card | Green (Safe) | Amber (Caution) | Red (High Risk) |
|------|---------------|------------------|------------------|
| Liquidity | reserve ≥ $100k | $25k–$100k | < $25k |
| Pool age | ≥ 180 days | 30–179 days | < 30 days |
| Buy/sell pressure | buys lead, or buys/sells are balanced within 1.5× | no trades / unclear data | sells ≥ 1.5× buys |
| Price stability | \|24h change\| < 5% | 5–20% | > 20% |
| Token permissions | mint & freeze authorities both `null` | one of them enabled | both enabled |

Overall verdict: any ≥2 red cards → **High Risk**; 1 red or ≥2 amber →
**Caution**; otherwise **Safe**. If the Solana RPC mint check is
temporarily unavailable, that card is shown in grey as
**RPC check unavailable** and is not counted against the token. All
heuristics are client-side and deliberately conservative — they are a
readable starting point, not a guarantee.

### Next step after the verdict

The result card ends with a clear consumer action based on the verdict:

- **Safe** → **Proceed to Swap on Jupiter →** opens
  `https://jup.ag/swap/SOL-{mint}` in a new tab, with the reminder
  *"Always double-check slippage and amount in your wallet."*
- **Caution / High Risk** → a warning strip
  *"Pause before swapping — verify contract & liquidity first"* plus an
  **Inspect on Solscan ↗** button (`https://solscan.io/token/{mint}`).

Attribution: the app shows **Data provided by CoinGecko API (via
GeckoTerminal)** in both the footer and the result card.

**Optional API key:** the free tier works with no key. If you have a paid
CoinGecko/GeckoTerminal key, put it in the Settings panel in the app — it is
stored only in your browser's `localStorage` and sent only to
`api.geckoterminal.com` (as the documented `x-cg-pro-api-key` header). The
key is never committed to the repo.

## How Solana is used

1. **Token permissions check** — for every token, the app calls the public
   Solana mainnet RPC with `getAccountInfo` (`encoding: "jsonParsed"`) on
   the mint address and reads `mintAuthority` and `freezeAuthority` from
   `result.value.data.parsed.info`. Both `null` = Safe; one enabled =
   Caution; both enabled = High Risk; RPC unavailable = grey
   "RPC check unavailable" with no penalty.
2. **Wallet connect** — the app asks for the injected Solana wallet
   (`window.solana`, e.g. Phantom or Solflare). After connecting it:
   - reads the wallet address,
   - reads the SOL balance (`getBalance`),
   - reads the wallet's SPL-token holdings via the public Solana RPC
     (`getTokenAccountsByOwner`, SPL Token program
     `TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA`),
   - shows each token as a chip — tap one to run the same safety check on that token.
3. **Manual check** — if no wallet is present, you can paste any Solana
   token address (32–48 base58 characters) directly above.
4. **Manual wallet inspection** — no wallet installed? Paste any public
   wallet address into the Wallet card (e.g. the public Solana Foundation
   / Serum wallet `vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg`) and tap
   **Inspect Wallet**. The app reads the balance and SPL-token holdings
   via the public Solana RPC without needing Phantom/Solflare, and
   shows the same token list — tap a token to run the safety check.

No private keys are ever requested or stored. The app is fully usable
without a wallet.

## Project structure

```
index.html          — markup (single page)
css/styles.css      — light/dark theme, cards, responsive layout
js/app.js           — all logic: GeckoTerminal requests, safety scoring, rendering, wallet
.env.example        — optional-key placeholder (not required to run)
docs/               — real app screenshots used in this README
README.md           — this file
```

## Notes & limits

- GeckoTerminal data is DEX-observed and subject to the free tier's
  rate limits. The app degrades gracefully: any endpoint failure shows a
  friendly message with a retry button, never a crash.
- The wallet holdings view depends on the public Solana RPC responding —
  if it returns an error, the app still works (manual address check).
- This is an early-stage demo app, not an audit.
