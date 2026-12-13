/* ============================================================
   Solana SafeCheck - plain-English token check before you swap
   No backend, no build step: this file talks directly to public APIs.

   Data sources (no API keys required):
   - GeckoTerminal (CoinGecko): token data, pools, price/volume stats
     Docs: https://docs.geckoterminal.com
   - Solana mainnet RPC: SOL balance + the user's SPL token list

   Attribution: Data provided by CoinGecko API
   https://www.coingecko.com/en/api
   ============================================================ */
(function () {
  'use strict';

  /* ---------- Configuration ---------- */
  var GECKO_BASE = 'https://api.geckoterminal.com/api/v2';
  // Public Solana RPC endpoints, tried in order. The first one is the most
  // browser-friendly; api.mainnet-beta.solana.com is kept as a last resort.
  var SOLANA_RPC_ENDPOINTS = [
    'https://solana-rpc.publicnode.com',
    'https://rpc.ankr.com/solana',
    'https://solana.drpc.org',
    'https://api.mainnet-beta.solana.com'
  ];
  var TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'; // SPL Token program
  var ATTRIBUTION_URL = 'https://www.coingecko.com/en/api';
  var STORAGE_KEY_KEY = 'solanaSafeCheckApiKey';
  var STORAGE_KEY_THEME = 'solanaSafeCheckTheme';
  var FETCH_TIMEOUT_MS = 20000;
  var RPC_TIMEOUT_MS = 3500;
  var HOLDINGS_TIMEOUT_MS = 6000; // never leave the wallet token loader spinning
  var CACHE_TTL_MS = 60000; // keep API/RPC responses for 60s to stay inside free-tier limits

  /* In-memory response cache: Map<cacheKey, { expires, promise }>.
     Cached by token address (and mint address for the RPC check). */
  var responseCache = new Map();

  var EXAMPLE_TOKENS = {
    SOL: 'So11111111111111111111111111111111111111112',
    JUP: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
    BONK: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263'
  };

  /* ---------- DOM references ---------- */
  var $ = function (id) { return document.getElementById(id); };

  var themeToggle = $('themeToggle');
  var addressInput = $('addressInput');
  var checkBtn = $('checkBtn');
  var trendingBtn = $('trendingBtn');
  var statusArea = $('statusArea');
  var resultSection = $('resultSection');
  var connectBtn = $('connectBtn');
  var walletArea = $('walletArea');
  var walletAddressEl = $('walletAddress');
  var walletBalanceEl = $('walletBalance');
  var holdingsList = $('holdingsList');
  var clearWalletBtn = $('clearWalletBtn');
  var manualWalletInput = $('manualWalletInput');
  var inspectWalletBtn = $('inspectWalletBtn');
  var apiKeyInput = $('apiKeyInput');
  var saveKeyBtn = $('saveKeyBtn');
  var clearKeyBtn = $('clearKeyBtn');
  var keyStatus = $('keyStatus');

  var chipButtons = Array.prototype.slice.call(document.querySelectorAll('.chip[data-example]'));

  /* ---------- Small helpers ---------- */
  function escapeHTML(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function toNumber(v) {
    if (v == null) return null;
    var n = typeof v === 'number' ? v : parseFloat(String(v).replace(/,/g, ''));
    return isFinite(n) ? n : null;
  }

  function formatPrice(n) {
    if (n === null || !isFinite(n)) return null;
    if (n >= 1) return formatUSD(n);
    if (n >= 0.01) return '$' + n.toFixed(4);
    return '$' + n.toPrecision(2);
  }

  function formatUSD(n) {
    var num = toNumber(n);
    if (num == null) return '—';
    if (Math.abs(num) >= 1e9) return '$' + (num / 1e9).toFixed(2) + 'B';
    if (Math.abs(num) >= 1e6) return '$' + (num / 1e6).toFixed(2) + 'M';
    if (Math.abs(num) >= 1e3) return '$' + (num / 1e3).toFixed(1) + 'K';
    return '$' + num.toFixed(2);
  }

  function formatNum(n) {
    var num = toNumber(n);
    if (num == null) return '—';
    if (Math.abs(num) >= 1e9) return (num / 1e9).toFixed(2) + 'B';
    if (Math.abs(num) >= 1e6) return (num / 1e6).toFixed(2) + 'M';
    if (Math.abs(num) >= 1e3) return (num / 1e3).toFixed(1) + 'K';
    return num.toFixed(num % 1 === 0 ? 0 : 2);
  }

  function formatPercent(n) {
    var num = toNumber(n);
    if (num == null) return '—';
    var sign = num > 0 ? '+' : '';
    return sign + num.toFixed(2) + '%';
  }

  function timeAgo(dateStr) {
    if (!dateStr) return null;
    var t = new Date(dateStr);
    if (isNaN(t.getTime())) return null;
    var ms = Date.now() - t.getTime();
    if (ms < 0) return 'just now';
    var days = Math.floor(ms / 86400000);
    if (days < 1) return 'less than a day';
    if (days < 30) return days + (days === 1 ? ' day' : ' days');
    var months = Math.floor(days / 30);
    if (months < 12) return months + (months === 1 ? ' month' : ' months');
    var years = Math.floor(days / 365);
    return years + (years === 1 ? ' year' : ' years');
  }

  function shortAddress(addr) {
    if (!addr) return '';
    if (addr.length <= 12) return addr;
    return addr.slice(0, 6) + '…' + addr.slice(-6);
  }

  var storedApiKey = function () {
    try { return (localStorage.getItem(STORAGE_KEY_KEY) || '').trim(); }
    catch (e) { return ''; }
  };

  function setStoredApiKey(v) {
    try {
      if (v) localStorage.setItem(STORAGE_KEY_KEY, v);
      else localStorage.removeItem(STORAGE_KEY_KEY);
    } catch (e) { /* storage unavailable */ }
  }

  function geckoHeaders() {
    var headers = { 'Accept': 'application/json' };
    var key = storedApiKey();
    if (key) headers['x-cg-pro-api-key'] = key;
    return headers;
  }

  /* ---------- fetch with timeout + friendly errors ---------- */
  function fetchWithTimeout(url, options) {
    options = options || {};
    var timeout = options.timeout || FETCH_TIMEOUT_MS;
    if (typeof AbortController !== 'undefined') {
      var ctrl = new AbortController();
      options.signal = ctrl.signal;
      options._timer = setTimeout(function () { ctrl.abort(); }, timeout);
    }
    return fetch(url, options).then(function (r) {
      clearTimeout(options._timer);
      return r;
    }, function (err) {
      clearTimeout(options._timer);
      throw err;
    });
  }

  function withTimeout(promise, ms, message) {
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () {
        reject(new Error(message || 'Request timed out'));
      }, ms);
      promise.then(function (value) {
        clearTimeout(timer);
        resolve(value);
      }, function (err) {
        clearTimeout(timer);
        reject(err);
      });
    });
  }

  function apiErrorMessage(status, body) {
    if (status === 404) return 'That token was not found on Solana. Check the address and try again.';
    if (status === 429) return 'Too many requests — GeckoTerminal is rate-limiting us. Wait a little while, then try again.';
    if (status === 401 || status === 403) return 'The optional API key was rejected. Check the key in Settings, or clear it and try again (free tier works without a key).';
    if (status >= 500) return 'GeckoTerminal is having trouble right now. Try again in a few minutes.';
    return 'Something went wrong reaching GeckoTerminal (status ' + status + '). Check your connection and try again.';
  }

  /* ---------- Theme (light/dark) ---------- */
  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    try { localStorage.setItem(STORAGE_KEY_THEME, theme); } catch (e) {}
    themeToggle.textContent = theme === 'dark' ? '☀️' : '🌙';
    themeToggle.setAttribute('aria-pressed', theme === 'dark' ? 'true' : 'false');
  }

  function initTheme() {
    var stored = null;
    try { stored = localStorage.getItem(STORAGE_KEY_THEME); } catch (e) {}
    applyTheme(stored === 'light' || stored === 'dark' ? stored : 'dark');
  }

  themeToggle.addEventListener('click', function () {
    var current = document.documentElement.getAttribute('data-theme');
    applyTheme(current === 'dark' ? 'light' : 'dark');
  });

  /* ---------- Status area ---------- */
  function showStatus(kind, message, retryLabel, retryFn) {
    statusArea.innerHTML = '';
    var box = document.createElement('div');
    box.className = 'status-box ' + kind;
    var text = document.createElement('div');
    text.textContent = message;
    box.appendChild(text);
    if (retryLabel && retryFn) {
      var btn = document.createElement('button');
      btn.className = 'retry';
      btn.type = 'button';
      btn.textContent = retryLabel;
      btn.addEventListener('click', retryFn);
      box.appendChild(btn);
    }
    statusArea.appendChild(box);
  }

  function showSpinner(message) {
    statusArea.innerHTML = '';
    var box = document.createElement('div');
    box.className = 'status-box info';
    var spinner = document.createElement('div');
    spinner.className = 'spinner';
    spinner.setAttribute('aria-hidden', 'true');
    var text = document.createElement('div');
    text.textContent = message;
    box.appendChild(spinner);
    box.appendChild(text);
    statusArea.appendChild(box);
  }

  function clearStatus() {
    statusArea.innerHTML = '';
  }

  /* ---------- GeckoTerminal helpers ---------- */
  function geckoRequest(path) {
    var key = storedApiKey();
    var url = GECKO_BASE + path;
    return fetchWithTimeout(url, { headers: geckoHeaders() }).then(function (r) {
      if (!r.ok) {
        return r.text().then(function (t) {
          var err = new Error(apiErrorMessage(r.status, t));
          err.status = r.status;
          throw err;
        });
      }
      return r.json();
    });
  }

  function cachedRequest(cacheKey, requestFn) {
    var now = Date.now();
    var hit = responseCache.get(cacheKey);
    if (hit && hit.expires > now) return hit.promise;
    var entry = { expires: now + CACHE_TTL_MS, promise: null };
    entry.promise = requestFn().catch(function (err) {
      // Do not keep failed responses around; a retry should hit the network again.
      if (responseCache.get(cacheKey) === entry) responseCache.delete(cacheKey);
      throw err;
    });
    responseCache.set(cacheKey, entry);
    return entry.promise;
  }

  /* ---------- Solana RPC: resilient multi-endpoint caller ---------- */
  async function solanaRpcCall(method, params) {
    var lastErr = null;
    for (var i = 0; i < SOLANA_RPC_ENDPOINTS.length; i++) {
      var endpoint = SOLANA_RPC_ENDPOINTS[i];
      try {
        var response = await fetchWithTimeout(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          timeout: RPC_TIMEOUT_MS,
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: method,
            params: params
          })
        });
        if (!response.ok) throw new Error('HTTP ' + response.status);
        var data = await response.json();
        if (!data || data.error) {
          throw new Error(data && data.error && data.error.message ? data.error.message : 'RPC returned an error');
        }
        if (!Object.prototype.hasOwnProperty.call(data, 'result')) {
          throw new Error('RPC response has no result');
        }
        return data.result;
      } catch (err) {
        lastErr = err;
        // Try the next endpoint; only the last failure is surfaced to the caller.
      }
    }
    throw lastErr || new Error('All Solana RPC endpoints failed');
  }

  /* ---------- Solana RPC: mint & freeze authority ---------- */
  function fetchMintPermissions(address) {
    var cacheKey = 'mint-authority:' + address;
    return cachedRequest(cacheKey, function () {
      return solanaRpcCall('getAccountInfo', [address, { encoding: 'jsonParsed' }]).then(function (result) {
        var value = result && result.value;
        var info = value && value.data && value.data.parsed && value.data.parsed.info;
        if (!info || !('mintAuthority' in info) || !('freezeAuthority' in info)) {
          throw new Error('Mint account data is not available');
        }
        return {
          available: true,
          mintAuthority: info.mintAuthority || null,
          freezeAuthority: info.freezeAuthority || null
        };
      }).catch(function () {
        // RPC outage or rate limit: report it, but never fail the whole token check.
        return { available: false, mintAuthority: null, freezeAuthority: null };
      });
    });
  }

  function tokenAddressFromData(data) {
    if (!data) return null;
    if (data.id) {
      // geckoterminal ids look like "solana_<address>"
      return String(data.id).replace(/^solana_/, '');
    }
    return null;
  }

  function findTopPool(tokenData, poolsData) {
    var pools = (poolsData && poolsData.data) || [];
    if (!pools.length) return null;

    // Build a comparable list. A "main" pool should be liquid AND actively traded:
    // picking the absolute-largest reserve can grab a brand-new pool with almost
    // no real activity, which used to make SOL look risky.
    var candidates = pools.map(function (p) {
      var attrs = p.attributes || {};
      var rel = p.relationships || {};
      var tx = attrs.transactions && attrs.transactions.h24 || {};
      var buys = toNumber(tx.buys) || 0;
      var sells = toNumber(tx.sells) || 0;
      return {
        id: p.id,
        dex: (rel.dex && rel.dex.data && rel.dex.data.id) || null,
        attributes: attrs,
        reserve: toNumber(attrs.reserve_in_usd),
        volume: toNumber(attrs.volume_usd && attrs.volume_usd.h24) || 0,
        txCount: buys + sells
      };
    }).filter(function (p) { return p.reserve != null; });

    if (!candidates.length) return null;

    // Prefer pools with meaningful liquidity; fall back to all pools for tiny tokens.
    var liquid = candidates.filter(function (p) { return p.reserve >= 50000; });
    var poolSet = liquid.length ? liquid : candidates;

    // Drop suspicious "huge reserve, almost no trades" outliers when we have
    // enough alternatives. This catches pools whose reserve figure is misleading.
    var reserves = poolSet.map(function (p) { return p.reserve; }).sort(function (a, b) { return a - b; });
    var median = reserves[Math.floor(reserves.length / 2)];
    var sane = poolSet.filter(function (p) {
      var anomaly = p.reserve > Math.max(median * 8, 1000000) && p.txCount < 100;
      return !anomaly;
    });
    if (sane.length) poolSet = sane;

    // Use 24h trading volume as the primary signal (real usage), then liquidity.
    poolSet.sort(function (a, b) {
      if (b.volume !== a.volume) return b.volume - a.volume;
      return b.reserve - a.reserve;
    });

    var best = poolSet[0];
    return { id: best.id, dex: best.dex, attributes: best.attributes };
  }

  /* ---------- Safety evaluation (plain English) ---------- */
  function evaluateLiquidity(pool) {
    var reserve = toNumber(pool && pool.attributes && pool.attributes.reserve_in_usd);
    var dex = pool && pool.dex;
    var parts = [];
    if (reserve == null) {
      return { verdict: 'caution', headline: 'Liquidity is unclear', body: 'We could not read the pool liquidity for this token. Treat any buy as a guess.', line: 'No pool data available.', dex: dex };
    }
    parts.push(formatUSD(reserve) + ' reserved in the pool');
    if (reserve >= 100000) return { verdict: 'safe', headline: 'Enough liquidity to sell back', body: 'A healthy pool means you can usually sell a normal-sized position back without crashing the price.', line: parts.join(' · ') + ' · on ' + (dex || 'an unknown DEX') + '.', dex: dex };
    if (reserve >= 25000) return { verdict: 'caution', headline: 'Moderate liquidity — be careful', body: 'You can usually still sell, but a big order may move the price. Keep the size small.', line: parts.join(' · ') + ' · on ' + (dex || 'an unknown DEX') + '.', dex: dex };
    return { verdict: 'high', headline: 'Very low liquidity', body: 'This pool is thin — selling a decent amount could crash the price and lock you in.', line: parts.join(' · ') + ' · on ' + (dex || 'an unknown DEX') + '.', dex: dex };
  }

  function evaluateAge(pool) {
    var created = pool && pool.attributes && pool.attributes.pool_created_at;
    var age = timeAgo(created);
    if (!created || !age) return { verdict: 'caution', headline: 'Pool age unknown', body: 'We could not read the pool creation date, so we cannot confirm how long it has been running.', line: 'Creation date: not available', created: null };
    var createdDate = new Date(created);
    var ageDays = isNaN(createdDate.getTime()) ? null : Math.floor((Date.now() - createdDate.getTime()) / 86400000);
    if (ageDays == null) return { verdict: 'caution', headline: 'Pool age unknown', body: 'We could not read the pool creation date.', line: 'Creation date: ' + created, created: created };
    if (ageDays >= 180) return { verdict: 'safe', headline: 'Old and established pool', body: 'This pool has been running for a long time, which usually means it is less likely to vanish overnight.', line: 'Created ' + createdDate.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' }) + ' (~' + age + ' old).', created: created };
    if (ageDays >= 30) return { verdict: 'caution', headline: 'A relatively young pool', body: 'The pool is a few months old. That is common for newer tokens, but it has not proven itself long-term yet.', line: 'Created ' + createdDate.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' }) + ' (~' + age + ' old).', created: created };
    return { verdict: 'high', headline: 'Brand-new pool — red flag', body: 'This pool was created very recently. New pools can disappear, change hands, or be built to drain a small crowd.', line: 'Created ' + createdDate.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' }) + ' (~' + age + ' old).', created: created };
  }

  function evaluatePressure(pool) {
    var attrs = (pool && pool.attributes) || {};
    var tx = attrs.transactions && attrs.transactions.h24 || {};
    var buys = toNumber(tx.buys);
    var sells = toNumber(tx.sells);
    if (buys == null && sells == null) return { verdict: 'caution', headline: 'Buy/sell pressure unknown', body: 'No 24-hour buy/sell data was returned by the API for this pool.', line: 'Not available' };
    var sellCount = sells == null ? 0 : sells;
    var buyCount = buys == null ? 0 : buys;
    if (buyCount === 0 && sellCount === 0) return { verdict: 'caution', headline: 'No trades in 24h', body: 'Nobody traded this pool in the last 24 hours, so we cannot read the crowd.', line: '0 buys vs 0 sells in the last 24h.' };
    if (sellCount >= buyCount * 1.5 && sellCount > 0) return { verdict: 'high', headline: 'Selling pressure is heavy', body: 'Sellers outnumber buyers by a wide margin. This looks like a token people are dumping right now.', line: formatNum(buyCount) + ' buys vs ' + formatNum(sellCount) + ' sells in the last 24h.' };
    if (buyCount >= sellCount * 1.5 && buyCount > 0) return { verdict: 'safe', headline: 'More buys than sells', body: 'Buyers clearly outnumber sellers over the last 24 hours — the crowd is leaning bullish right now.', line: formatNum(buyCount) + ' buys vs ' + formatNum(sellCount) + ' sells in the last 24h.' };
    return { verdict: 'safe', headline: 'Buyers and sellers are balanced', body: 'Neither side dominates the last 24 hours. That is normal for a healthy, actively traded pool.', line: formatNum(buyCount) + ' buys vs ' + formatNum(sellCount) + ' sells in the last 24h.' };
  }

  function evaluateStability(pool) {
    var attrs = (pool && pool.attributes) || {};
    var change = toNumber(attrs.price_change_percentage && attrs.price_change_percentage.h24);
    if (change == null) return { verdict: 'caution', headline: 'Price change unknown', body: 'No 24-hour price change was returned by the API for this pool.', line: 'Not available' };
    var abs = Math.abs(change);
    if (abs < 5) return { verdict: 'safe', headline: 'Price is steady', body: 'The price moved only a little in the last 24 hours — that is typical of a stable setup.', line: formatPercent(change) + ' in the last 24h.' };
    if (abs <= 20) return { verdict: 'caution', headline: 'Some price movement', body: 'The price moved noticeably in the last 24 hours. Expect wiggles — do not average in impulsively.', line: formatPercent(change) + ' in the last 24h.' };
    return { verdict: 'high', headline: 'Sharp price jump', body: 'The price swings hard in the last 24 hours. A token this volatile is the kind that can fall fast when a whale sells.', line: formatPercent(change) + ' in the last 24h.' };
  }

  function evaluatePermissions(permissions) {
    if (!permissions || !permissions.available) {
      return {
        verdict: 'unknown',
        headline: 'RPC check unavailable',
        body: 'The public Solana RPC did not answer, so we could not read the mint and freeze authorities. This is not counted against the token.',
        line: 'Mint authority: unknown · Freeze authority: unknown'
      };
    }
    var mintOn = !!permissions.mintAuthority;
    var freezeOn = !!permissions.freezeAuthority;
    var line = 'Mint authority: ' + (mintOn ? shortAddress(permissions.mintAuthority) + ' (enabled)' : 'disabled') +
      ' · Freeze authority: ' + (freezeOn ? shortAddress(permissions.freezeAuthority) + ' (enabled)' : 'disabled') + '.';
    if (!mintOn && !freezeOn) {
      return { verdict: 'safe', headline: 'Supply is fixed & tokens cannot be frozen', body: 'Both mint and freeze authorities are disabled, so no one can print more tokens or freeze your wallet balance.', line: line };
    }
    if (mintOn && freezeOn) {
      return { verdict: 'high', headline: 'Mint and freeze authorities are both enabled', body: 'The issuer can mint more supply and freeze holders at any time. That is a serious centralization risk.', line: line };
    }
    if (mintOn) {
      return { verdict: 'caution', headline: 'Mint authority is still enabled', body: 'The issuer can create more tokens, which can dilute holders. Freeze authority is disabled.', line: line };
    }
    return { verdict: 'caution', headline: 'Freeze authority is still enabled', body: 'The issuer can freeze your token account, so you may be unable to sell. Mint authority is disabled.', line: line };
  }

  function evaluateVerdict(cards) {
    var red = cards.filter(function (c) { return c.verdict === 'high'; }).length;
    var amber = cards.filter(function (c) { return c.verdict === 'caution'; }).length;
    if (red >= 2) return { verdict: 'high', title: 'High Risk', icon: '🛑', text: 'This token shows several red flags. Do not casually buy it — treat it with extreme caution or skip it.' };
    if (red === 1 || amber >= 2) return { verdict: 'caution', title: 'Proceed with Caution', icon: '⚠️', text: 'Some things look shaky. You can read the cards below, keep your size small, and do your own research.' };
    return { verdict: 'safe', title: 'Safe to Swap', icon: '✅', text: 'The basics look reasonable: no major red flags across liquidity, age, trading and token permissions. That is not a guarantee — always double-check.' };
  }

  /* ---------- Address validation & rendering helpers ---------- */
  function isValidAddress(addr) {
    return /^[1-9A-HJ-NP-Za-km-z]{32,48}$/.test(String(addr || '').trim());
  }

  function pillText(verdict) {
    if (verdict === 'safe') return 'Looks fine';
    if (verdict === 'caution') return 'Be careful';
    if (verdict === 'unknown') return 'Unavailable';
    return 'High risk';
  }

  function renderCardHTML(card) {
    var div = document.createElement('div');
    div.className = 'safety-card ' + card.verdict;

    var head = document.createElement('div');
    head.className = 'safety-card-head';
    var name = document.createElement('div');
    name.className = 'name';
    name.textContent = card.name;
    var pill = document.createElement('span');
    pill.className = 'safety-pill ' + card.verdict;
    pill.textContent = pillText(card.verdict);
    head.appendChild(name);
    head.appendChild(pill);
    div.appendChild(head);

    var body = document.createElement('p');
    body.className = 'body';
    body.textContent = card.headline + '. ' + card.body;
    div.appendChild(body);

    var line = document.createElement('div');
    line.className = 'data-line';
    line.textContent = card.line;
    div.appendChild(line);

    return div;
  }

  function renderNextStep(card, overall, mint) {
    if (!mint) return;
    var wrap = document.createElement('div');
    wrap.className = 'next-step ' + (overall.verdict === 'safe' ? 'safe' : 'warn');

    var label = document.createElement('p');
    label.className = 'next-step-label';
    label.textContent = 'Next step';
    wrap.appendChild(label);

    if (overall.verdict === 'safe') {
      var swap = document.createElement('a');
      swap.className = 'action-btn primary';
      swap.href = 'https://jup.ag/swap/SOL-' + mint;
      swap.target = '_blank';
      swap.rel = 'noopener noreferrer';
      swap.textContent = 'Proceed to Swap on Jupiter →';
      wrap.appendChild(swap);
      var caption = document.createElement('p');
      caption.className = 'next-step-caption';
      caption.textContent = 'Always double-check slippage and amount in your wallet.';
      wrap.appendChild(caption);
    } else {
      var warning = document.createElement('p');
      warning.className = 'next-step-warning';
      warning.textContent = 'Pause before swapping — verify contract & liquidity first.';
      wrap.appendChild(warning);
      var inspect = document.createElement('a');
      inspect.className = 'action-btn secondary';
      inspect.href = 'https://solscan.io/token/' + mint;
      inspect.target = '_blank';
      inspect.rel = 'noopener noreferrer';
      inspect.textContent = 'Inspect on Solscan ↗';
      wrap.appendChild(inspect);
    }
    card.appendChild(wrap);
  }

  function renderResult(opts) {
    var token = opts.token || {};
    var tokenAttrs = token.attributes || {};
    var pool = opts.pool;
    var poolAttrs = (pool && pool.attributes) || {};
    var cards = opts.cards;
    var overall = opts.overall;
    var mint = opts.mint || tokenAddressFromData(token) || '';
    var tokenName = tokenAttrs.name || 'Unknown token';
    var tokenSymbol = tokenAttrs.symbol || '?';
    var dex = pool && pool.dex ? pool.dex : 'unknown DEX';
    var volume = toNumber(poolAttrs.volume_usd && poolAttrs.volume_usd.h24);
    var change = toNumber(poolAttrs.price_change_percentage && poolAttrs.price_change_percentage.h24);

    resultSection.innerHTML = '';
    resultSection.classList.remove('hidden');

    var card = document.createElement('div');
    card.className = 'card result-card';

    var head = document.createElement('div');
    head.className = 'result-head';
    var titleWrap = document.createElement('div');
    titleWrap.className = 'result-title';
    var name = document.createElement('h2');
    name.textContent = tokenName + ' (' + tokenSymbol + ')';
    titleWrap.appendChild(name);
    var price = toNumber(tokenAttrs.price_usd);
    if (price !== null && isFinite(price)) {
      var priceEl = document.createElement('div');
      priceEl.className = 'result-price';
      priceEl.textContent = formatPrice(price);
      titleWrap.appendChild(priceEl);
    }
    var sub = document.createElement('p');
    sub.className = 'result-sub';
    sub.textContent = 'Pool on ' + dex + ' · volume $' + formatNum(volume) + ' (24h)';
    titleWrap.appendChild(sub);
    head.appendChild(titleWrap);

    var verdict = document.createElement('div');
    verdict.className = 'verdict ' + overall.verdict;
    var icon = document.createElement('div');
    icon.className = 'verdict-icon';
    icon.textContent = overall.icon;
    var title = document.createElement('div');
    title.className = 'verdict-title';
    title.textContent = overall.title;
    var text = document.createElement('p');
    text.className = 'verdict-text';
    text.textContent = overall.text;
    verdict.appendChild(icon);
    var bodyWrap = document.createElement('div');
    bodyWrap.className = 'verdict-body';
    bodyWrap.appendChild(title);
    bodyWrap.appendChild(text);
    verdict.appendChild(bodyWrap);
    head.appendChild(verdict);
    card.appendChild(head);

    var grid = document.createElement('div');
    grid.className = 'safety-grid';
    cards.forEach(function (c) { grid.appendChild(renderCardHTML(c)); });
    card.appendChild(grid);

    var facts = document.createElement('div');
    facts.className = 'facts';
    var factsData = [
      { k: '24h price change', v: formatPercent(change) },
      { k: 'Pool reserve', v: formatUSD(toNumber(poolAttrs.reserve_in_usd)) },
      { k: 'DEX', v: dex },
      { k: 'Pool address', v: pool && pool.id ? pool.id.replace(/^solana_/, '') : '—' }
    ];
    factsData.forEach(function (f) {
      var item = document.createElement('div');
      item.className = 'fact';
      var k = document.createElement('span'); k.className = 'k'; k.textContent = f.k;
      var v = document.createElement('span'); v.className = 'v'; v.textContent = f.v;
      item.appendChild(k); item.appendChild(v);
      facts.appendChild(item);
    });
    card.appendChild(facts);

    renderNextStep(card, overall, mint);

    var attr = document.createElement('p');
    attr.className = 'attribution-line';
    attr.innerHTML = 'Data provided by <a href="' + ATTRIBUTION_URL + '" target="_blank" rel="noopener noreferrer">CoinGecko API</a> (via GeckoTerminal).';
    card.appendChild(attr);

    resultSection.appendChild(card);
  }

  /* ---------- Main check flow ---------- */
  function cardsFromPool(pool, permissions) {
    return [
      Object.assign({ name: 'Liquidity', dex: pool && pool.dex }, evaluateLiquidity(pool)),
      Object.assign({ name: 'Pool Age', dex: pool && pool.dex }, evaluateAge(pool)),
      Object.assign({ name: 'Buy vs Sell Pressure (24h)', dex: pool && pool.dex }, evaluatePressure(pool)),
      Object.assign({ name: 'Price Stability (24h)', dex: pool && pool.dex }, evaluateStability(pool)),
      Object.assign({ name: 'Token Permissions (Mint & Freeze)' }, evaluatePermissions(permissions))
    ];
  }

  function showResultEmpty() {
    resultSection.innerHTML = '';
    resultSection.classList.add('hidden');
  }

  function checkToken(address, opts) {
    opts = opts || {};
    var addr = String(address || '').trim();
    clearStatus();
    showResultEmpty();
    if (!isValidAddress(addr)) {
      showStatus('error', 'That does not look like a valid Solana address (32–48 base58 characters). Copy it again or pick an example below.');
      return;
    }

    showSpinner('Looking up the token on GeckoTerminal and checking its mint permissions…');
    var encoded = encodeURIComponent(addr);
    // Responses are cached for 60s per token address, so repeated clicks and
    // retries do not burn through the free-tier rate limit.
    var tokenReq = cachedRequest('token:' + addr, function () {
      return geckoRequest('/networks/solana/tokens/' + encoded);
    });
    var poolsReq = cachedRequest('pools:' + addr, function () {
      return geckoRequest('/networks/solana/tokens/' + encoded + '/pools');
    });
    var permissionsReq = fetchMintPermissions(addr);

    Promise.all([tokenReq, poolsReq, permissionsReq]).then(function (results) {
      var tokenData = results[0];
      var poolsData = results[1];
      var permissions = results[2];
      if (!tokenData || !tokenData.data) {
        showStatus('error', 'Token not found. It may have no Solana pool, or the address is wrong.');
        return;
      }
      var pool = findTopPool(tokenData.data, poolsData);
      if (!pool) {
        showStatus('error', 'Found the token, but no pools were returned for it. Try a different address or a bigger pool token.');
        return;
      }
      var cards = cardsFromPool(pool, permissions);
      var overall = evaluateVerdict(cards);
      renderResult({ token: tokenData.data, pool: pool, cards: cards, overall: overall, mint: addr });
      clearStatus();
    }).catch(function (err) {
      var msg = err && err.message ? err.message : 'Could not reach GeckoTerminal. Check your connection and try again.';
      showStatus('error', msg, 'Try again', function () { checkToken(addr); });
    });
  }

  /* ---------- Trending button ---------- */
  function loadTrending() {
    clearStatus();
    showResultEmpty();
    showSpinner('Fetching the live trending Solana pool…');
    geckoRequest('/networks/solana/trending_pools').then(function (data) {
      var first = data && data.data && data.data[0];
      var addr = first && tokenAddressFromData(first.relationships && first.relationships.base_token ? first.relationships.base_token.data : first.attributes || null);
      if (!addr) {
        showStatus('error', 'No trending pool was returned right now. Try again later.');
        return;
      }
      addressInput.value = addr;
      checkToken(addr);
    }).catch(function (err) {
      var msg = err && err.message ? err.message : 'Could not reach the trending endpoint.';
      showStatus('error', msg, 'Try again', loadTrending);
    });
  }

  /* ---------- Wallet connect ---------- */
  function pkToAddress(pk) {
    if (pk == null) return null;
    if (typeof pk === 'string') return pk;
    if (typeof pk.toBase58 === 'function') return pk.toBase58();
    if (typeof pk.toString === 'function') return pk.toString();
    return String(pk);
  }

  /* Connected / inspected wallet (shared by both paths) */
  function showWalletInfo(addr, balance) {
    walletAddressEl.textContent = addr;
    walletBalanceEl.textContent = balance != null ? (balance / 1e9).toFixed(4) + ' SOL' : 'SOL balance unavailable right now (try again later)';
    walletArea.classList.remove('hidden');
    clearStatus();
    loadWalletHoldings(addr);
  }

  async function fetchWalletBalance(addr) {
    var result = await solanaRpcCall('getBalance', [addr]);
    if (result && typeof result.value === 'number') return result.value;
    throw new Error('No balance returned');
  }

  async function inspectWalletAddress(addr) {
    addr = (addr || '').trim();
    if (!isValidAddress(addr)) {
      showStatus('error', 'That does not look like a valid Solana address — Solana addresses are 32–48 base58 characters.');
      return;
    }
    showStatus('info', 'Checking that wallet...');
    var balance = null;
    try { balance = await fetchWalletBalance(addr); } catch (e) { balance = null; }
    showWalletInfo(addr, balance);
  }

  function showWalletCleared() {
    walletArea.classList.add('hidden');
    walletAddressEl.textContent = '';
    walletBalanceEl.textContent = '';
    holdingsList.innerHTML = '';
    if (manualWalletInput) manualWalletInput.value = '';
  }

  async function connectWallet() {
    var w = window.solana;
    if (!w) {
      showStatus('error', 'No Solana wallet found. Install Phantom or Solflare, open the site in that wallet’s browser, or paste your own address below.');
      return;
    }
    try {
      var resp = await w.connect();
      var pk = (resp && resp.publicKey) || (w && w.publicKey);
      var addr = pkToAddress(pk);
      if (!addr) throw new Error('Wallet returned no address.');
      var balance = null;
      try {
        var balResp = await w.request({ method: 'getBalance', params: [addr] });
        balance = balResp && balResp.value != null ? balResp.value : null;
      } catch (e) { balance = null; }
      showWalletInfo(addr, balance);
    } catch (err) {
      showStatus('error', err && err.message ? err.message : 'Could not connect to the wallet. Make sure it is unlocked and try again.');
    }
  }

  function renderHoldings(items) {
    holdingsList.innerHTML = '';
    if (!items || !items.length) {
      var msg = document.createElement('p');
      msg.className = 'hint small';
      msg.textContent = 'No SPL tokens found or public RPC rate-limited — you can still paste any token address above';
      holdingsList.appendChild(msg);
      return;
    }
    items.forEach(function (item) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'holding';
      btn.setAttribute('data-mint', item.mint);
      btn.setAttribute('aria-label', 'Check ' + (item.symbol || item.mint));
      var strong = document.createElement('strong');
      strong.textContent = item.symbol || shortAddress(item.mint);
      var span = document.createElement('span');
      span.textContent = item.amount + ' · tap to check';
      btn.appendChild(strong); btn.appendChild(span);
      holdingsList.appendChild(btn);
    });
  }

  async function loadWalletHoldings(addr) {
    holdingsList.innerHTML = '<p class="hint small">Loading your tokens...</p>';
    try {
      var result = await withTimeout(
        solanaRpcCall('getTokenAccountsByOwner', [addr, { programId: TOKEN_PROGRAM }, { encoding: 'jsonParsed' }]),
        HOLDINGS_TIMEOUT_MS,
        'Wallet token request timed out'
      );
      var accounts = result && result.value;
      if (!accounts || !accounts.length) {
        renderHoldings([]);
        return;
      }
      var items = accounts.map(function (a) {
        var parsed = a && a.account && a.account.data && a.account.data.parsed && a.account.data.parsed.info;
        var mint = parsed && parsed.mint;
        var uiAmount = parsed && parsed.tokenAmount && parsed.tokenAmount.uiAmount;
        return { mint: mint, symbol: parsed && parsed.tokenAmount ? parsed.tokenAmount.symbol || '' : '', amount: uiAmount != null ? formatNum(uiAmount) : '—' };
      }).filter(function (i) { return i.mint; });
      if (items.length > 20) items = items.slice(0, 20);
      renderHoldings(items);
    } catch (err) {
      renderHoldings([]);
    }
  }

  holdingsList.addEventListener('click', function (e) {
    var btn = e.target.closest('.holding');
    if (!btn) return;
    var mint = btn.getAttribute('data-mint');
    if (mint) { addressInput.value = mint; checkToken(mint); }
  });

  inspectWalletBtn.addEventListener('click', function () { inspectWalletAddress(manualWalletInput.value); });
  manualWalletInput.addEventListener('keydown', function (e) { if (e.key === 'Enter') inspectWalletAddress(manualWalletInput.value); });

  clearWalletBtn.addEventListener('click', function () { showWalletCleared(); clearStatus(); });

  /* ---------- Settings (optional API key) ---------- */
  function refreshKeyStatus() {
    var v = storedApiKey();
    keyStatus.textContent = v ? 'Key saved — stored only in this browser.' : 'No key set — the free tier works without one.';
  }

  saveKeyBtn.addEventListener('click', function () {
    var v = apiKeyInput.value.trim();
    setStoredApiKey(v);
    responseCache.clear();
    refreshKeyStatus();
  });

  clearKeyBtn.addEventListener('click', function () {
    apiKeyInput.value = '';
    setStoredApiKey('');
    responseCache.clear();
    refreshKeyStatus();
  });

  /* ---------- Example chips + main check ---------- */
  chipButtons.forEach(function (btn) {
    btn.addEventListener('click', function () {
      var key = btn.getAttribute('data-example');
      var addr = EXAMPLE_TOKENS[key];
      if (!addr) return;
      addressInput.value = addr;
      checkToken(addr);
    });
  });

  trendingBtn.addEventListener('click', function () { loadTrending(); });

  checkBtn.addEventListener('click', function () { checkToken(addressInput.value); });

  addressInput.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); checkToken(addressInput.value); }
  });

  connectBtn.addEventListener('click', function () { connectWallet(); });

  /* ---------- Init ---------- */
  initTheme();
  var storedKey = storedApiKey();
  if (storedKey) apiKeyInput.value = storedKey;
  refreshKeyStatus();


})();
