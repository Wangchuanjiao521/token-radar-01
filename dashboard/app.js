// Token Launch Radar dashboard. Reads window.RADAR from ../data.js and
// renders the ranked board, filters, sorting and a per-protocol detail
// view. No network: every byte shown is in data.js.
(function () {
  "use strict";

  var DATA = window.RADAR;
  var app = document.getElementById("app");
  if (!DATA || !app) return;

  var state = { q: "", category: "", chain: "", minScore: 0, sortKey: "rank", sortDir: 1, selected: null };

  function readHash() {
    var params = new URLSearchParams(window.location.hash.replace(/^#/, ""));
    if (params.get("q")) state.q = params.get("q");
    if (params.get("category")) state.category = params.get("category");
    if (params.get("chain")) state.chain = params.get("chain");
    if (params.get("minScore")) state.minScore = Number(params.get("minScore")) || 0;
    if (params.get("p")) state.selected = params.get("p");
  }

  function writeHash() {
    var params = new URLSearchParams();
    if (state.q) params.set("q", state.q);
    if (state.category) params.set("category", state.category);
    if (state.chain) params.set("chain", state.chain);
    if (state.minScore) params.set("minScore", String(state.minScore));
    if (state.selected) params.set("p", state.selected);
    var next = params.toString();
    window.history.replaceState(null, "", next ? "#" + next : window.location.pathname + window.location.search);
    document.body.classList.toggle("detail-open", Boolean(state.selected));
  }

  function esc(s) {
    return String(s === null || s === undefined ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function fmtUsd(n) {
    if (n === null || n === undefined || !isFinite(n)) return "n/a";
    if (Math.abs(n) >= 1e9) return "$" + (n / 1e9).toFixed(2) + "B";
    if (Math.abs(n) >= 1e6) return "$" + (n / 1e6).toFixed(1) + "M";
    if (Math.abs(n) >= 1e3) return "$" + (n / 1e3).toFixed(1) + "k";
    return "$" + Math.round(n);
  }

  function fmtPct(n) {
    if (n === null || n === undefined || !isFinite(n)) return "n/a";
    return (n > 0 ? "+" : "") + Number(n).toFixed(2) + "%";
  }

  function fmtAge(days) {
    if (days === null || days === undefined) return "unknown";
    if (days >= 365) return (days / 365).toFixed(1) + "y";
    return Math.max(0, Math.round(days)) + "d";
  }

  function filteredRows() {
    var q = state.q.trim().toLowerCase();
    return DATA.rows.filter(function (r) {
      if (state.category && r.category !== state.category) return false;
      if (state.chain && r.chains.indexOf(state.chain) < 0) return false;
      if (r.score < state.minScore) return false;
      if (!q) return true;
      var hay = [r.name, r.slug, r.category || "", r.chains.join(" ")].join(" ").toLowerCase();
      return hay.indexOf(q) >= 0;
    });
  }

  function sortedRows(rows) {
    return rows.slice().sort(function (a, b) {
      var x = a[state.sortKey];
      var y = b[state.sortKey];
      var cmp = typeof x === "string" ? String(x).localeCompare(String(y)) : (x || 0) - (y || 0);
      if (cmp === 0) cmp = a.slug.localeCompare(b.slug);
      return cmp * state.sortDir;
    });
  }

  function bar(label, value, max) {
    var pct = Math.max(0, Math.min(100, (value / max) * 100));
    return '<div class="kv"><span>' + esc(label) + '</span><b>' + esc(value) + " / " + esc(max) + '</b></div>' +
      '<div class="bar"><i style="width:' + pct + '%"></i></div>';
  }

  function detailHtml(row) {
    if (!row) {
      return '<p class="muted">Select a protocol to see its detail view: score breakdown, implied value and farm plan.</p>';
    }
    var b = row.score_breakdown;
    var steps = row.farm_steps.map(function (s) { return "<li>" + esc(s) + "</li>"; }).join("");
    return '<h2>#' + esc(row.rank) + " " + esc(row.name) + '</h2>' +
      '<div class="kv"><span>Category</span><b>' + esc(row.category || "Other") + '</b></div>' +
      '<div class="kv"><span>Chains</span><b>' + esc(row.chains.join(", ") || "unknown") + '</b></div>' +
      '<div class="kv"><span>TVL</span><b>' + esc(fmtUsd(row.tvl_usd)) + '</b></div>' +
      '<div class="kv"><span>7-day TVL change</span><b>' + esc(fmtPct(row.change_7d)) + '</b></div>' +
      '<div class="kv"><span>Age with no token</span><b>' + esc(fmtAge(row.age_days)) + '</b></div>' +
      '<div class="kv"><span>Implied value</span><b>' + esc(fmtUsd(row.implied_value_usd)) + '</b></div>' +
      '<div class="kv"><span>Assumed airdrop pool (7%)</span><b>' + esc(fmtUsd(row.airdrop_pool_usd)) + '</b></div>' +
      '<div class="kv"><span>Category multiple</span><b>' + esc(row.category_multiple) + 'x TVL</b></div>' +
      '<h3>Score ' + esc(row.score) + ' / 100</h3>' +
      bar("Liquidity", b.liquidity, 35) +
      bar("Momentum", b.momentum, 20) +
      bar("Maturity", b.maturity, 15) +
      bar("Breadth", b.breadth, 20) +
      bar("Category prior", b.categoryPrior, 10) +
      '<p class="muted">Why pre-token: ' + esc(row.tokenless_evidence) + '. The snapshot records no token; that is not proof none exists.</p>' +
      '<h3>Farm plan</h3><ol>' + steps + '</ol>';
  }

  function render() {
    var rows = sortedRows(filteredRows());
    var categories = Array.from(new Set(DATA.rows.map(function (r) { return r.category || "Other"; }))).sort();
    var chains = Array.from(new Set(DATA.rows.flatMap(function (r) { return r.chains; }))).sort();
    var selectedRow = DATA.rows.filter(function (r) { return r.slug === state.selected; })[0] || null;
    var totalImplied = DATA.rows.reduce(function (s, r) { return s + r.implied_value_usd; }, 0);

    var categoryOptions = '<option value="">All categories</option>' + categories.map(function (c) {
      return '<option value="' + esc(c) + '"' + (state.category === c ? " selected" : "") + '>' + esc(c) + '</option>';
    }).join("");
    var chainOptions = '<option value="">All chains</option>' + chains.map(function (c) {
      return '<option value="' + esc(c) + '"' + (state.chain === c ? " selected" : "") + '>' + esc(c) + '</option>';
    }).join("");

    var bodyRows = rows.map(function (r) {
      var pctClass = r.change_7d === null ? "" : r.change_7d >= 0 ? "pos" : "neg";
      return '<tr data-slug="' + esc(r.slug) + '"' + (state.selected === r.slug ? ' class="selected"' : "") + '>' +
        '<td class="num">' + esc(r.rank) + '</td>' +
        '<td><b>' + esc(r.name) + '</b>' + (r.watchlist ? '<span class="badge">watchlist</span>' : '<span class="badge">early</span>') + '</td>' +
        '<td>' + esc(r.category || "Other") + '</td>' +
        '<td class="num">' + esc(fmtUsd(r.tvl_usd)) + '</td>' +
        '<td class="num ' + pctClass + '">' + esc(fmtPct(r.change_7d)) + '</td>' +
        '<td class="num">' + esc(r.score) + '</td>' +
        '<td class="num">' + esc(fmtUsd(r.implied_value_usd)) + '</td></tr>';
    }).join("");

    app.innerHTML =
      '<header><h1>Token Launch Radar</h1>' +
      '<div class="sub">Pre-token protocols ranked by implied launch value. Snapshot ' + esc(DATA.as_of) + '. Analysis only, not financial advice.</div>' +
      '<div class="stats">' +
      '<div class="stat"><b>' + esc(DATA.watchlist_size) + ' / ' + esc(DATA.watchlist_size) + '</b><span>watchlist covered</span></div>' +
      '<div class="stat"><b>' + esc(DATA.board_size) + '</b><span>board rows</span></div>' +
      '<div class="stat"><b>' + esc(DATA.early_size) + '</b><span>early rows below floor</span></div>' +
      '<div class="stat"><b>' + esc(fmtUsd(totalImplied)) + '</b><span>total implied value</span></div>' +
      '</div></header>' +
      '<div class="controls">' +
      '<div class="field"><label for="q">Search</label><input id="q" type="search" placeholder="Name, slug, category or chain" value="' + esc(state.q) + '"></div>' +
      '<div class="field"><label for="cat">Category</label><select id="cat">' + categoryOptions + '</select></div>' +
      '<div class="field"><label for="chain">Chain</label><select id="chain">' + chainOptions + '</select></div>' +
      '<div class="field"><label for="minScore">Min score: <span id="minScoreVal">' + esc(state.minScore) + '</span></label><input id="minScore" type="range" min="0" max="100" value="' + esc(state.minScore) + '"></div>' +
      '<span class="muted">' + esc(rows.length) + ' of ' + esc(DATA.board_size) + ' shown</span></div>' +
      '<div class="layout"><div class="wrap">' +
      (rows.length ? '<table><thead><tr>' +
        '<th data-k="rank">#</th><th data-k="name">Protocol</th><th data-k="category">Category</th>' +
        '<th data-k="tvl_usd">TVL</th><th data-k="change_7d">7d</th><th data-k="score">Score</th><th data-k="implied_value_usd">Implied value</th>' +
        '</tr></thead><tbody>' + bodyRows + '</tbody></table>' : '<div class="empty">No protocol matches that filter.</div>') +
      '</div><aside id="detail">' + detailHtml(selectedRow) + '</aside></div>' +
      '<section class="method"><h2>How implied value is computed</h2>' +
      '<p class="sub">Score = liquidity 35 + momentum 20 + maturity 15 + breadth 20 + category prior 10. ' +
      'Implied value = <code>round(TVL x category multiple x (0.5 + score/100))</code>. ' +
      'The board covers every watchlist slug and adds pre-token protocols below the $' + esc(Math.round(DATA.floor_usd / 1e6)) + 'M floor that are not wrapped, staked, bridged, exchange or versioned products.</p></section>';

    document.getElementById("q").addEventListener("input", function (e) { state.q = e.target.value; writeHash(); render(); });
    document.getElementById("cat").addEventListener("change", function (e) { state.category = e.target.value; writeHash(); render(); });
    document.getElementById("chain").addEventListener("change", function (e) { state.chain = e.target.value; writeHash(); render(); });
    document.getElementById("minScore").addEventListener("input", function (e) {
      state.minScore = Number(e.target.value) || 0;
      document.getElementById("minScoreVal").textContent = String(state.minScore);
      writeHash();
      render();
    });
    Array.prototype.forEach.call(document.querySelectorAll("th[data-k]"), function (th) {
      th.addEventListener("click", function () {
        if (state.sortKey === th.dataset.k) state.sortDir *= -1;
        else { state.sortKey = th.dataset.k; state.sortDir = 1; }
        render();
      });
    });
    Array.prototype.forEach.call(document.querySelectorAll("#app tbody tr"), function (tr) {
      tr.addEventListener("click", function () { state.selected = tr.dataset.slug; writeHash(); render(); });
    });
    app.setAttribute("aria-busy", "false");
  }

  readHash();
  document.body.classList.toggle("detail-open", Boolean(state.selected));
  render();
})();
