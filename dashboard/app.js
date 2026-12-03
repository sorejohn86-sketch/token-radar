// Token Radar dashboard, rewritten in a plainer style.
//
// It reads window.RADAR — the dataset main.ts writes beside dashboard/ as
// data.js — and renders the ranked board, a filterable table, and a
// per-protocol detail drawer with the model's own inputs and the farm plan.
// No network: every byte it shows comes from data.js.
//
// The model lives here twice over: impliedOf() recomputes a row from the
// snapshot figures and checks the number board.json carries, so the page's
// arithmetic and the board's data are visibly the same. radar-2: growth
// weight 0.8, clamped -80..150; maturity 0.5..1.0 over 1460 days; chains
// +0.04 each, up to 3 extra chains; unknown age 180 days.
(() => {
  'use strict';

  const RADAR = window.RADAR;
  if (!RADAR) return;
  const mount = document.getElementById('board');
  const view = { q: '', category: 'all', chain: 'all', watchlistOnly: false, tab: 'pre-token', sort: 'implied', dir: -1, selected: null };

  // Which rows sit on the snapshot's watchlist: main.ts writes the slugs
  // into RADAR.watchlist, and the page marks only those rows.
  const onWatchlist = {};
  if (RADAR.watchlist) RADAR.watchlist.forEach((slug) => { onWatchlist[slug] = true; });

  const usdFmt = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });

  /** A dollar amount, shortened to $x.xxB / $x.xM / $xK past a thousand. */
  function money(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    if (Math.abs(n) >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (Math.abs(n) >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (Math.abs(n) >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return usdFmt.format(n);
  }

  /** A percentage with a sign, two decimals, or n/a when there is none. */
  function pct(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    return (n > 0 ? '+' : '') + n.toFixed(2) + '%';
  }

  /** An age in days as "1.5y" past a year, "42d" below it, "unknown" when absent. */
  function ageLabel(days) {
    if (days === null || days === undefined) return 'unknown';
    if (days >= 365) return (days / 365).toFixed(1) + 'y';
    return Math.max(0, Math.round(days)) + 'd';
  }

  /** Recompute one row's implied value from its own figures, radar-2. */
  function recomputeImplied(row, model) {
    const rawGrowth = row.change_7d === null || row.change_7d === undefined ? 0 : row.change_7d;
    const growth = Math.min(model.growth_cap, Math.max(model.growth_floor, rawGrowth));
    const growthFactor = 1 + (growth / 100) * model.growth_weight;
    const age = row.age_days === null || row.age_days === undefined ? model.unknown_age_days : row.age_days;
    const maturity = model.maturity_floor + (Math.min(Math.max(age, 0), model.maturity_days) / model.maturity_days) * model.maturity_range;
    const chainCount = row.chains ? row.chains.length : 0;
    const chainsFactor = 1 + model.chain_step * Math.min(Math.max(chainCount - 1, 0), model.chain_cap);
    return Math.max(1, Math.round(row.tvl_usd * model.base_multiple * growthFactor * maturity * chainsFactor));
  }

  /** The chains multiplier alone, for the detail drawer. */
  function chainsFactor(row, model) {
    const chainCount = row.chains ? row.chains.length : 0;
    return 1 + model.chain_step * Math.min(Math.max(chainCount - 1, 0), model.chain_cap);
  }

  /**
   * Build a DOM node: h('div', {class: 'x', text: 'hi'}, child, [more]).
   * Attribute keys: class, text, html, on<Event> for listeners, anything
   * else becomes a plain attribute (skipped when null or undefined).
   */
  function h(tag, attrs, ...kids) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const [key, value] of Object.entries(attrs)) {
        if (key === 'class') node.className = value;
        else if (key === 'text') node.textContent = value;
        else if (key === 'html') node.innerHTML = value;
        else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
        else if (value !== null && value !== undefined) node.setAttribute(key, value);
      }
    }
    for (const kid of kids) {
      if (kid === null || kid === undefined) continue;
      if (Array.isArray(kid)) {
        for (const c of kid) if (c) node.appendChild(c);
      } else if (typeof kid === 'string') {
        node.appendChild(document.createTextNode(kid));
      } else {
        node.appendChild(kid);
      }
    }
    return node;
  }

  // The farm plan is the same derivation main.ts writes into board.json:
  // category, chains, TVL and age decide the action, the weekly step, the
  // hold and every cost and time. No protocol name is special-cased.
  function primaryChain(p) { return p.chains && p.chains.length > 0 ? p.chains[0] : 'its main chain'; }

  function stakeSize(p) {
    if (p.tvl_usd >= 5e9) return 250;
    if (p.tvl_usd >= 1e9) return 150;
    if (p.tvl_usd >= 1e8) return 100;
    return 50;
  }

  function holdDays(age) {
    if (age === null || age === undefined) return 30;
    if (age < 180) return 60;
    if (age < 365) return 45;
    return 30;
  }

  /** Category rules for the main action: first keyword match wins. */
  const ACTION_RULES = [
    { keys: ['lend', 'cdp', 'collateral'], make: (name, cap, chain) => 'Supply $' + cap + ' of USDC to ' + name + ' on ' + chain + ' and keep the position open.' },
    { keys: ['dex', 'leveraged farm'], make: (name, cap, chain) => 'Provide $' + cap + ' of liquidity to ' + name + "'s main pool on " + chain + ' and keep the position open.' },
    { keys: ['yield', 'curator', 'allocator'], make: (name, cap, chain) => 'Deposit $' + cap + ' into a ' + name + ' vault on ' + chain + ' and keep the shares.' },
    { keys: ['bridge'], make: (name, cap, chain) => 'Bridge $' + cap + ' of USDC to ' + chain + ' through ' + name + ' and use the bridged funds in its app.' },
    { keys: ['staking', 'restak'], make: (name, cap, chain) => 'Stake $' + cap + " of the chain's staking asset through " + name + ' and keep the receipt.' },
    { keys: ['perpetual', 'derivative'], make: (name, cap, chain) => 'Deposit $' + cap + ' of USDC as margin on ' + name + ' and open one small hedge.' },
    { keys: ['prediction'], make: (name, cap, chain) => 'Fund $' + cap + ' and place one market position on ' + name + '.' },
    { keys: ['stable'], make: (name, cap, chain) => 'Mint or deposit $' + cap + ' of the stable asset through ' + name + ' on ' + chain + '.' },
    { keys: ['rwa'], make: (name, cap, chain) => 'Mint $' + cap + " of the protocol's yield asset on " + chain + ' and hold it.' },
    { keys: ['insurance'], make: (name, cap, chain) => 'Buy $' + cap + ' of cover from ' + name + ' on ' + chain + ' and keep the policy.' },
    { keys: ['basis'], make: (name, cap, chain) => 'Deposit $' + cap + ' of USDC into ' + name + "'s basis position on " + chain + ' and keep it open.' },
  ];

  function mainAction(p, capital, chain) {
    const c = (p.category || '').toLowerCase();
    for (const rule of ACTION_RULES) {
      if (rule.keys.some((k) => c.indexOf(k) >= 0)) return rule.make(p.name, capital, chain);
    }
    return 'Deposit $' + capital + ' of USDC into ' + p.name + ' on ' + chain + ' and keep the position open.';
  }

  /** Category rules for the weekly step: first keyword match wins. */
  const WEEKLY_RULES = [
    { keys: ['lend', 'cdp', 'collateral'], text: 'Make one qualifying action each week: top up the supply, borrow a small amount against it, or repay and re-supply.' },
    { keys: ['dex', 'leveraged farm'], text: 'Make one qualifying action each week: swap a small amount in the pool, add a little liquidity, or claim and re-stake the fees.' },
    { keys: ['yield', 'curator', 'allocator'], text: 'Make one qualifying action each week: deposit a little more into the vault, or move shares between its strategies.' },
    { keys: ['bridge'], text: 'Make one qualifying action each week: bridge a small amount back and forth and use it in the destination app.' },
    { keys: ['staking', 'restak'], text: 'Make one qualifying action each week: stake a little more, or claim the staking rewards and re-stake them.' },
    { keys: ['perpetual', 'derivative'], text: 'Make one qualifying action each week: open and close one small trade and keep the margin topped up.' },
    { keys: ['prediction'], text: 'Make one qualifying action each week: place one small market position and settle it before the market closes.' },
    { keys: ['stable'], text: 'Make one qualifying action each week: mint or redeem a small amount of the stable asset and hold it overnight.' },
    { keys: ['rwa'], text: 'Make one qualifying action each week: mint a little more of the yield asset, or claim its yield and hold it.' },
    { keys: ['insurance'], text: 'Make one qualifying action each week: check the cover, renew it if it lapses, and keep the policy active.' },
  ];

  function weeklyAction(p) {
    const c = (p.category || '').toLowerCase();
    for (const rule of WEEKLY_RULES) {
      if (rule.keys.some((k) => c.indexOf(k) >= 0)) return rule.text;
    }
    return 'Make one qualifying action each week, such as a deposit, a borrow, a swap or a vote.';
  }

  /** One farm step as a single string, kept inside 20..600 characters. */
  function stepLine(step) {
    let s = step.text + ' Cost: ' + step.cost + '. Time: ' + step.time + '.';
    if (s.length > 600) s = s.slice(0, 596) + '...';
    if (s.length < 20) s = s + " Hold the position and check the protocol's own page.";
    return s;
  }

  /** The seven-step farm plan for one protocol, derived from its record. */
  function farmPlan(p) {
    const chain = primaryChain(p);
    const capital = stakeSize(p);
    const hold = holdDays(p.age_days);
    const gas = capital >= 150 ? 8 : 4;
    const extra = p.chains && p.chains.length > 1
      ? ' It also runs on ' + p.chains.slice(1, 3).join(', ') + ', so repeat the position there only after the first one is set.'
      : '';
    return [
      { text: 'Use a fresh wallet that holds only the funds you plan to farm, and keep its seed phrase offline.', cost: 'under $3 of gas for the first transaction', time: '5 minutes' },
      { text: mainAction(p, capital, chain) + extra, cost: '$' + capital + ' of capital and about $' + gas + ' of gas', time: '15 minutes to set up' },
      { text: weeklyAction(p), cost: 'about $2 of gas a week', time: '10 minutes a week' },
      { text: 'Hold the position for at least ' + hold + ' days so the activity is counted in more than one snapshot.', cost: 'the $' + capital + ' stays in the position', time: hold + ' days' },
      { text: "Before you withdraw, open the protocol's own points or rewards page and claim only from the link it publishes.", cost: 'no fee to check, and never pay to claim', time: '10 minutes' },
      { text: "Check the risk before you add more: confirm the contract address from the protocol's own docs, never trust a link from a chat or a search ad, and never approve an unlimited spend.", cost: 'nothing to check', time: '10 minutes' },
      { text: 'Write the wallet, the dates and every transaction in a farm log, then plan the exit: unwind in small steps and keep a little gas in the wallet for the last withdrawal.', cost: 'nothing but the log', time: '5 minutes' },
    ].map(stepLine);
  }

  /** Read the filter state back out of the URL hash, if one is there. */
  function readHash() {
    const hash = window.location.hash.replace(/^#/, '');
    if (!hash) return;
    const params = new URLSearchParams(hash);
    if (params.get('q')) view.q = params.get('q');
    if (params.get('p')) view.selected = params.get('p');
    if (params.get('category')) view.category = params.get('category');
    if (params.get('chain')) view.chain = params.get('chain');
    if (params.get('wl') === '1') view.watchlistOnly = true;
    if (params.get('tab')) view.tab = params.get('tab');
  }

  /** Write the current filter state into the URL hash. */
  function writeHash() {
    const params = new URLSearchParams();
    if (view.q) params.set('q', view.q);
    if (view.category !== 'all') params.set('category', view.category);
    if (view.chain !== 'all') params.set('chain', view.chain);
    if (view.watchlistOnly) params.set('wl', '1');
    if (view.tab !== 'pre-token') params.set('tab', view.tab);
    if (view.selected) params.set('p', view.selected);
    const next = params.toString();
    if (next) window.history.replaceState(null, '', '#' + next);
    else window.history.replaceState(null, '', window.location.pathname + window.location.search);
  }

  function isWatchlist(r) { return !!onWatchlist[r.slug]; }

  /** The board rows that survive the current search, filters and tab. */
  function visibleRows() {
    const q = view.q.trim().toLowerCase();
    return RADAR.rows.filter((r) => {
      if (view.watchlistOnly && !isWatchlist(r)) return false;
      if (view.category !== 'all' && r.category !== view.category) return false;
      if (view.chain !== 'all' && !(r.chains || []).includes(view.chain)) return false;
      if (!q) return true;
      const hay = [r.name, r.slug, r.category, (r.chains || []).join(' ')].join(' ').toLowerCase();
      return hay.indexOf(q) >= 0;
    });
  }

  /** Sort a row list by the active column and direction, slug as tie-break. */
  function sortedRows(list) {
    const key = view.sort;
    return list.slice().sort((a, b) => {
      let av;
      let bv;
      if (key === 'name') { av = a.name.toLowerCase(); bv = b.name.toLowerCase(); }
      else if (key === 'tvl') { av = a.tvl_usd; bv = b.tvl_usd; }
      else if (key === 'growth') { av = a.change_7d === null ? -Infinity : a.change_7d; bv = b.change_7d === null ? -Infinity : b.change_7d; }
      else if (key === 'age') { av = a.age_days === null ? Infinity : a.age_days; bv = b.age_days === null ? Infinity : b.age_days; }
      else if (key === 'chains') { av = a.chains ? a.chains.length : 0; bv = b.chains ? b.chains.length : 0; }
      else { av = a.implied_value_usd; bv = b.implied_value_usd; }
      if (av < bv) return -view.dir;
      if (av > bv) return view.dir;
      return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
    });
  }

  /** The page header: brand on the left, snapshot facts on the right. */
  function pageHeader() {
    return h('header', { class: 'top' },
      h('div', { class: 'brand' }, h('span', { class: 'mark' }), h('span', { class: 'brand-name', text: 'Token Radar' })),
      h('div', { class: 'top-meta' },
        h('span', { text: 'Snapshot ' + RADAR.as_of }),
        h('span', { text: 'DefiLlama protocol index' }),
        h('span', { text: RADAR.model_version + ' model' }),
      ),
    );
  }

  /** The lede: what the board is, and the four coverage numbers. */
  function pageLede() {
    return h('section', { class: 'lede' },
      h('div', null,
        h('h1', { text: RADAR.watchlist_size + ' watchlist protocols, ranked by implied value' }),
        h('p', { text: 'The watchlist is the floor: every protocol with at least $' + Math.round(RADAR.floor_usd / 1e6) + 'M of TVL and no token on record. The early radar adds ' + RADAR.early_size + ' pre-token protocols below that floor. Implied value is a model, not a promise: it follows from TVL, seven-day growth, age with no token, and how many chains the protocol runs on.' }),
      ),
      h('div', { class: 'facts' },
        h('div', { class: 'fact' }, h('span', { text: 'Watchlist covered' }), h('b', { text: RADAR.watchlist_size + ' / ' + RADAR.watchlist_size })),
        h('div', { class: 'fact' }, h('span', { text: 'Pre-token rows scored' }), h('b', { text: String(RADAR.board_size) })),
        h('div', { class: 'fact' }, h('span', { text: 'Early rows below the floor' }), h('b', { text: String(RADAR.early_size) })),
        h('div', { class: 'fact' }, h('span', { text: 'Live-token protocols set aside' }), h('b', { text: String(RADAR.live_size) })),
      ),
    );
  }

  /** The top-five spotlight cards. */
  function spotlight() {
    const top = RADAR.rows.slice(0, 5);
    return h('section', { class: 'spotlight', 'aria-label': 'Top five protocols' },
      top.map((r) => h('div', { class: 'spot' },
        h('span', { class: 'rank', text: 'Rank ' + r.rank }),
        h('b', { text: r.name }),
        h('span', { class: 'big', text: money(r.implied_value_usd) }),
        h('span', { class: 'sub', text: 'TVL ' + money(r.tvl_usd) + '  ·  7d ' + pct(r.change_7d) + '  ·  ' + ageLabel(r.age_days) + ' with no token' }),
      )),
    );
  }

  /** Search box, category and chain filters, watchlist toggle, and tabs. */
  function filterControls() {
    const categories = Array.from(new Set(RADAR.rows.map((r) => r.category || 'Other'))).sort();
    const chains = Array.from(new Set(RADAR.rows.reduce((acc, r) => acc.concat(r.chains || []), []))).sort();
    const search = h('input', { type: 'search', id: 'q', placeholder: 'Search name, category or chain', value: view.q, 'aria-label': 'Search the board' });
    search.addEventListener('input', () => { view.q = search.value; writeHash(); render(); });
    const categorySelect = h('select', { id: 'category', 'aria-label': 'Filter by category' },
      h('option', { value: 'all', text: 'All categories' }),
      categories.map((c) => h('option', { value: c, text: c, selected: c === view.category ? 'selected' : null })),
    );
    categorySelect.addEventListener('change', () => { view.category = categorySelect.value; writeHash(); render(); });
    const chainSelect = h('select', { id: 'chain', 'aria-label': 'Filter by chain' },
      h('option', { value: 'all', text: 'All chains' }),
      chains.map((c) => h('option', { value: c, text: c, selected: c === view.chain ? 'selected' : null })),
    );
    chainSelect.addEventListener('change', () => { view.chain = chainSelect.value; writeHash(); render(); });
    const wlBox = h('input', { type: 'checkbox', id: 'wl', checked: view.watchlistOnly ? 'checked' : null, 'aria-label': 'Watchlist only' });
    wlBox.addEventListener('change', () => { view.watchlistOnly = wlBox.checked; writeHash(); render(); });
    const preTab = h('button', { type: 'button', 'aria-pressed': view.tab === 'pre-token' ? 'true' : 'false', text: 'Pre-token', onclick: () => { view.tab = 'pre-token'; render(); } });
    const liveTab = h('button', { type: 'button', 'aria-pressed': view.tab === 'live' ? 'true' : 'false', text: 'Live token', onclick: () => { view.tab = 'live'; render(); } });
    return h('div', { class: 'controls' },
      h('div', { class: 'field' }, h('label', { for: 'q', text: 'Search' }), search),
      h('div', { class: 'field' }, h('label', { for: 'category', text: 'Category' }), categorySelect),
      h('div', { class: 'field' }, h('label', { for: 'chain', text: 'Chain' }), chainSelect),
      h('label', { class: 'check', for: 'wl' }, wlBox, 'Watchlist only'),
      h('div', { class: 'field' }, h('span', { class: 'sub', text: 'Token status' }), h('div', { class: 'tabs' }, preTab, liveTab)),
      h('span', { class: 'count', text: view.tab === 'pre-token' ? visibleRows().length + ' rows shown' : RADAR.live.length + ' live-token protocols' }),
    );
  }

  /** A sortable column header: click to sort, click again to flip direction. */
  function sortHeader(key, label) {
    return h('th', { scope: 'col' },
      h('button', { type: 'button', onclick: () => { if (view.sort === key) view.dir = -view.dir; else { view.sort = key; view.dir = -1; } render(); } },
        label,
        view.sort === key ? h('span', { 'aria-hidden': 'true', text: view.dir < 0 ? ' v' : ' ^' }) : null,
      ),
    );
  }

  /** One board row, with the implied-value bar and the token status. */
  function boardRow(r, maxImplied) {
    const growth = r.change_7d === null ? 'n/a' : pct(r.change_7d);
    const growthClass = r.change_7d === null ? '' : r.change_7d >= 0 ? 'pos' : 'neg';
    const chainNote = r.chains && r.chains.length ? r.chains.slice(0, 2).join(', ') : 'an unnamed chain';
    return h('tr', {
      'data-selected': view.selected === r.slug ? 'true' : 'false',
      tabindex: '0',
      onclick: () => openDetail(r.slug),
      onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDetail(r.slug); } },
    },
      h('td', { class: 'num', text: String(r.rank) }),
      h('td', null, h('div', { class: 'name' },
        h('span', null, h('b', { text: r.name }), isWatchlist(r) ? h('span', { class: 'badge', text: 'watchlist' }) : null),
        h('span', { class: 'sub', text: (r.category || 'Other') + ' on ' + chainNote }),
      )),
      h('td', { class: 'num', text: money(r.tvl_usd) }),
      h('td', { class: 'num ' + growthClass, text: growth }),
      h('td', { class: 'num', text: ageLabel(r.age_days) }),
      h('td', { class: 'num', text: String(r.chains ? r.chains.length : 0) }),
      h('td', null, h('div', { class: 'implied' },
        h('div', { class: 'bar', 'aria-hidden': 'true' }, h('i', { style: 'width:' + Math.max(3, Math.round((r.implied_value_usd / maxImplied) * 100)) + '%' })),
        h('span', { class: 'num', text: money(r.implied_value_usd) }),
      )),
      h('td', null, h('span', { class: 'status', text: 'no token on record' })),
    );
  }

  /** The ranked board table, or the empty state when nothing matches. */
  function boardTable() {
    const list = sortedRows(visibleRows());
    if (list.length === 0) {
      return h('div', { class: 'panel' }, h('div', { class: 'empty' },
        h('h2', { text: 'No protocol matches that filter' }),
        h('p', { text: 'Clear the search or pick another category to see the board again.' }),
        h('button', { class: 'button primary', type: 'button', text: 'Clear filters', onclick: () => { view.q = ''; view.category = 'all'; view.chain = 'all'; view.watchlistOnly = false; writeHash(); render(); } }),
      ));
    }
    const max = list[0].implied_value_usd || 1;
    const tbody = h('tbody');
    for (const r of list) tbody.appendChild(boardRow(r, max));
    return h('div', { class: 'panel' },
      h('div', { class: 'table-wrap' },
        h('table', null,
          h('caption', { class: 'sub', text: 'Pre-token protocols, strongest implied value first. Select a row for its model and farm plan.' }),
          h('thead', null, h('tr', null,
            sortHeader('implied', 'Rank'),
            sortHeader('name', 'Protocol'),
            sortHeader('tvl', 'TVL'),
            sortHeader('growth', '7d'),
            sortHeader('age', 'Age'),
            sortHeader('chains', 'Chains'),
            sortHeader('implied', 'Implied value'),
            h('th', { scope: 'col', text: 'Token' }),
          )),
          tbody,
        ),
      ),
    );
  }

  /** The live-token table: already trading, market cap as a fact. */
  function liveTable() {
    const tbody = h('tbody');
    for (const r of RADAR.live) {
      const chainNote = r.chains && r.chains.length ? r.chains.slice(0, 2).join(', ') : 'an unnamed chain';
      tbody.appendChild(h('tr', null,
        h('td', { class: 'num', text: 'live' }),
        h('td', null, h('div', { class: 'name' }, h('b', { text: r.name }), h('span', { class: 'sub', text: (r.category || 'Other') + ' on ' + chainNote }))),
        h('td', { class: 'num', text: money(r.tvl_usd) }),
        h('td', { class: 'num ' + (r.change_7d !== null && r.change_7d >= 0 ? 'pos' : 'neg'), text: pct(r.change_7d) }),
        h('td', { class: 'num', text: money(r.mcap_usd) }),
        h('td', null, h('span', { class: 'status', text: 'already trades' })),
      ));
    }
    return h('div', { class: 'panel' },
      h('div', { class: 'table-wrap' },
        h('table', null,
          h('caption', { class: 'sub', text: 'Token live: these protocols already trade, so their market cap is a fact, not a model. They are set aside from the pre-token ranking.' }),
          h('thead', null, h('tr', null, h('th', { scope: 'col', text: 'Status' }), h('th', { scope: 'col', text: 'Protocol' }), h('th', { scope: 'col', text: 'TVL' }), h('th', { scope: 'col', text: '7d' }), h('th', { scope: 'col', text: 'Market cap' }), h('th', { scope: 'col', text: 'Token' }))),
          tbody,
        ),
      ),
    );
  }

  /** The model panel: the formula, in the dashboard's own words. */
  function modelPanel() {
    const m = RADAR.model;
    return h('section', { class: 'panel model' },
      h('h2', { text: 'How implied value is computed' }),
      h('p', { class: 'sub', text: 'Every row is scored by one function of the snapshot figures. No protocol name is special-cased, and no row is hand-picked.' }),
      h('div', { class: 'formula' },
        'implied = round( tvl_usd x ' + m.base_multiple + ' x (1 + clamp(change_7d, ' + m.growth_floor + ', ' + m.growth_cap + ') / 100 x ' + m.growth_weight + ') x (' + m.maturity_floor + ' + min(age_days, ' + m.maturity_days + ') / ' + m.maturity_days + ' x ' + m.maturity_range + ') x (1 + ' + m.chain_step + ' x min(chains - 1, ' + m.chain_cap + ')) )',
      ),
      h('p', { class: 'sub', text: 'TVL and seven-day growth come from the snapshot. Age is the time since the protocol was first listed, the best record of how long it has run with no token; an unlisted age uses ' + m.unknown_age_days + ' days. Chain count is how many chains the protocol runs on: a launch that can reach more chains is worth more, capped at three extra chains. The early radar is every pre-token protocol below the watchlist floor that passes the same launch test as the watchlist, and the live-token protocols are set aside with their market caps shown.' }),
    );
  }

  /** The detail drawer, created once and filled per protocol. */
  const dialog = h('dialog', { class: 'detail', id: 'detail', 'aria-labelledby': 'detail-title' });
  dialog.addEventListener('close', () => { view.selected = null; writeHash(); });

  /** One sentence explaining a row's rank, in plain words. */
  function rankReason(row) {
    const growth = row.change_7d === null ? 'no reported seven-day change' : pct(row.change_7d) + ' over seven days';
    const chains = row.chains ? row.chains.length : 0;
    return 'Rank ' + row.rank + ' because its ' + money(row.tvl_usd) + ' of TVL, ' + growth + ', ' + ageLabel(row.age_days) + ' with no token across ' + chains + (chains === 1 ? ' chain' : ' chains') + ' give an implied value of ' + money(row.implied_value_usd) + ' under radar-2. This is an estimate, not a price.';
  }

  /** Open the detail drawer for one protocol slug. */
  function openDetail(slug) {
    const row = RADAR.rows.filter((r) => r.slug === slug)[0];
    if (!row) return;
    view.selected = slug;
    writeHash();
    dialog.textContent = '';
    const steps = farmPlan(row);
    const recomputed = recomputeImplied(row, RADAR.model);
    dialog.appendChild(h('div', { class: 'detail-head' },
      h('div', null,
        h('span', { class: 'brand-name', text: 'Rank ' + row.rank + ' of ' + RADAR.board_size + (isWatchlist(row) ? '  ·  watchlist' : '  ·  early radar') }),
        h('h2', { id: 'detail-title', text: row.name }),
        h('p', { class: 'sub', text: (row.category || 'Other') + ' on ' + (row.chains && row.chains.length ? row.chains.join(', ') : 'an unnamed chain') }),
      ),
      h('button', { class: 'close', type: 'button', 'aria-label': 'Close details', text: 'Close', onclick: () => { dialog.close(); } }),
    ));
    dialog.appendChild(h('section', { class: 'detail-section' },
      h('h3', { text: 'Implied value' }),
      h('div', { class: 'equation' },
        h('div', null, h('span', { text: 'TVL' }), h('b', { class: 'num', text: money(row.tvl_usd) })),
        h('div', null, h('span', { text: 'Base (TVL x 0.25)' }), h('b', { class: 'num', text: money(row.base_usd) })),
        h('div', null, h('span', { text: 'Seven-day growth' }), h('b', { class: 'num', text: pct(row.change_7d) })),
        h('div', null, h('span', { text: 'Growth multiplier' }), h('b', { class: 'num', text: String(row.growth_multiplier) })),
        h('div', null, h('span', { text: 'Age with no token' }), h('b', { class: 'num', text: ageLabel(row.age_days) })),
        h('div', null, h('span', { text: 'Maturity multiplier' }), h('b', { class: 'num', text: String(row.maturity_multiplier) })),
        h('div', null, h('span', { text: 'Chains multiplier' }), h('b', { class: 'num', text: String(row.chains_multiplier) })),
        h('div', null, h('span', { text: 'Implied value' }), h('b', { class: 'num', text: money(row.implied_value_usd) })),
      ),
      h('p', { class: 'why', text: rankReason(row) }),
      h('p', { class: 'sub', text: 'Model ' + RADAR.model_version + ': the same function scores every protocol. The page recomputes this row as ' + money(recomputed) + (recomputed === row.implied_value_usd ? ', the same number board.json carries.' : ', which differs from the board: the data would be stale.') }),
    ));
    dialog.appendChild(h('section', { class: 'detail-section' },
      h('h3', { text: 'Farm plan' }),
      h('ol', { class: 'steps' }, steps.map((s) => {
        const at = s.indexOf(' Cost: ');
        const action = at >= 0 ? s.slice(0, at) : s;
        const tail = at >= 0 ? s.slice(at + 1) : '';
        return h('li', null, h('b', { text: action }), h('span', { class: 'cost', text: tail }));
      })),
    ));
    if (typeof dialog.showModal === 'function') {
      if (!dialog.open) dialog.showModal();
    } else {
      dialog.setAttribute('open', '');
    }
  }

  /** Rebuild the whole page from the current view state. */
  function render() {
    mount.textContent = '';
    const shell = h('div', { class: 'shell' });
    shell.appendChild(pageHeader());
    shell.appendChild(pageLede());
    if (view.tab === 'pre-token') shell.appendChild(spotlight());
    shell.appendChild(filterControls());
    shell.appendChild(view.tab === 'pre-token' ? boardTable() : liveTable());
    if (view.tab === 'pre-token') shell.appendChild(modelPanel());
    mount.appendChild(shell);
    mount.setAttribute('aria-busy', 'false');
    if (!dialog.isConnected) mount.appendChild(dialog);
    if (view.selected) openDetail(view.selected);
  }

  readHash();
  render();
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && dialog.open) dialog.close();
  });
})();
