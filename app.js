/* Page behaviour: find a league, load its tables, and show them with tabs, filters and sorting. */
(function () {
  "use strict";
  const SX = window.SleeperExport;
  const $ = (id) => document.getElementById(id);
  const who = $("who"), seasonSelect = $("season"), leagueSelect = $("league"), findStatus = $("find-status");

  const PAGE = 200;
  const FILTERS = [
    { key: "season", label: "Season" },
    { key: "week", label: "Week" },
    { key: "round", label: "Round" },
    { key: "stage", label: "Stage" },
    { key: "manager", label: "Team" },
    { key: "role", label: "Role" },
    { key: "type", label: "Type" },
    { key: "action", label: "Action" },
    { key: "position", label: "Position" },
  ];
  const BADGE_COLUMNS = new Set(["outcome", "median_outcome", "best_lineup"]);
  const WRAP_COLUMNS = new Set(["starters"]);
  const SAME_VALUE_HIDDEN = ["season", "league_name"]; // not worth a column when every row says the same thing

  let full = null;          // result of SX.exportLeague: the whole season
  let data = null;          // what is on screen: the whole season, or just its playoffs
  let workbook = null;      // the Excel file for that data, as a Blob, once built
  let activeKey = "";       // key of the table on screen
  let loadToken = 0;        // guards against an older load finishing after a newer one
  let buildToken = 0;       // the same guard for building the spreadsheet
  let limit = PAGE;
  const filters = { q: "" };
  const sorts = {};         // table key -> { key, dir }

  const store = (key, value) => { try { localStorage.setItem(key, value); } catch (err) { /* private mode */ } };
  const recall = (key) => { try { return localStorage.getItem(key); } catch (err) { return null; } };
  const storage = () => { try { return window.localStorage; } catch (err) { return null; } };
  const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const blank = (value) => value === "" || value == null;

  function show(el, message, isError) {
    el.textContent = message;
    el.classList.toggle("error", Boolean(isError));
  }

  // ---- Finding and loading a league ----------------------------------------

  async function init() {
    const params = new URLSearchParams(location.search);
    let current = new Date().getFullYear() - (new Date().getMonth() < 8 ? 1 : 0);
    try {
      const state = await SX.getJson("/state/nfl");
      if (state && state.season) current = Number(state.season);
    } catch (err) { /* fall back to the calendar */ }
    for (let y = current + 1; y >= 2017; y--) seasonSelect.add(new Option(y, y, y === current, y === current));

    $("playoffs-only").checked = params.get("playoffs") === "1";
    $("history").checked = params.get("history") === "1";
    who.value = params.get("league") || params.get("user") || recall("sleeper-export-who") || "";
    if (who.value) findLeague();
  }

  async function findLeague(event) {
    if (event) event.preventDefault();
    const value = who.value.trim();
    if (!value) return;
    $("find-button").disabled = true;
    show(findStatus, "Looking up your league…");
    try {
      let leagues;
      if (/^\d{15,}$/.test(value)) {
        const found = await SX.getJson(`/league/${value}`);
        if (!found) throw new Error(`League ${value} was not found. Check the league ID.`);
        leagues = [found];
        if ([...seasonSelect.options].some((o) => o.value === String(found.season))) seasonSelect.value = found.season;
      } else {
        leagues = await SX.findLeagues(value, seasonSelect.value);
        if (!leagues.length) throw new Error(`${value} has no leagues in ${seasonSelect.value}. Try another season.`);
      }
      store("sleeper-export-who", value);
      leagueSelect.textContent = "";
      if (leagues.length > 1) leagueSelect.add(new Option("Choose a league…", ""));
      for (const l of leagues) leagueSelect.add(new Option(`${l.name} (${l.season})`, l.league_id));
      $("league-pick").hidden = leagues.length < 2;
      const remembered = recall("sleeper-export-league");
      const pick = leagues.length === 1 ? leagues[0] : leagues.find((l) => l.league_id === remembered);
      if (pick) {
        leagueSelect.value = pick.league_id;
        await loadLeague();
      } else {
        $("results").hidden = true;
        show(findStatus, `Found ${leagues.length} leagues. Pick one below.`);
      }
    } catch (err) {
      $("league-pick").hidden = true;
      $("results").hidden = true;
      show(findStatus, err.message, true);
    } finally {
      $("find-button").disabled = false;
    }
  }

  async function loadLeague() {
    const leagueId = leagueSelect.value;
    if (!leagueId) return;
    const token = ++loadToken;
    try {
      const result = await SX.exportLeague({
        leagueId,
        allSeasons: $("history").checked,
        storage: storage(),
        onProgress: (message) => { if (token === loadToken) show(findStatus, message); },
      });
      if (token !== loadToken) return;
      full = result;
      store("sleeper-export-league", leagueId);
      show(findStatus, "");
      applyScope();
    } catch (err) {
      if (token === loadToken) show(findStatus, err.message, true);
    }
  }

  /** Show the whole season or just the playoffs. Works from what is already loaded, so it is instant. */
  function applyScope() {
    if (!full) return;
    const playoffs = $("playoffs-only").checked;
    data = playoffs ? SX.playoffsOnly(full) : full;
    // The address always describes what is on screen, so it can be bookmarked or shared.
    history.replaceState(null, "", `?league=${full.leagues[0].league_id}${playoffs ? "&playoffs=1" : ""}${$("history").checked ? "&history=1" : ""}`);
    const games = data.tables.find((t) => t.key === "games");
    show($("scope-note"), playoffs && games && !games.rows.length
      ? "No playoff games have been played yet, so Games and Lineups are empty. Untick Playoffs only to see the regular season." : "");
    prepareWorkbook();
    renderResults();
  }

  /**
   * Build the Excel file as soon as the data is in, so the download (and sharing,
   * which phones only allow straight from a tap) has nothing left to wait for.
   */
  async function prepareWorkbook() {
    const token = ++buildToken; // a newer build (new league, or the playoffs switch) supersedes this one
    const button = $("xlsx-button");
    workbook = null;
    button.disabled = true;
    button.textContent = "Preparing spreadsheet…";
    $("share-button").hidden = true;
    show($("share-status"), "");
    try {
      const bytes = await window.SleeperWorkbook.buildWorkbook(data);
      if (token !== buildToken) return;
      workbook = new File([bytes], `${fileStem()}.xlsx`, { type: window.SleeperWorkbook.MIME });
      button.disabled = false;
      button.textContent = "Download spreadsheet";
      // Phones can hand the file straight to Sheets, Excel or Numbers through the share sheet.
      const canShare = Boolean(navigator.canShare && navigator.share && navigator.canShare({ files: [workbook] }));
      $("share-button").hidden = !canShare;
      button.classList.toggle("secondary", canShare);
    } catch (err) {
      if (token === buildToken) button.textContent = "Spreadsheet unavailable";
    }
  }

  // ---- Showing the tables ---------------------------------------------------

  const activeTable = () => data.tables.find((t) => t.key === activeKey);

  function seasonSpan() {
    const seasons = data.leagues.map((l) => l.season);
    return seasons.length > 1 ? `${seasons[seasons.length - 1]}-${seasons[0]}` : seasons[0];
  }

  function renderResults() {
    const first = data.leagues[0];
    $("league-title").textContent = first.name;
    const span = data.leagues.length > 1 ? `${data.leagues.length} seasons, ${seasonSpan().replace("-", " to ")}` : `${first.season} season`;
    const time = new Date(data.generatedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    const standings = data.tables.find((t) => t.key === "standings");
    const champion = standings && standings.rows.find((r) => r.final_place === 1 && String(r.season) === String(first.season));
    const crown = champion ? ` · champion: ${champion.team_name} (${champion.manager})` : "";
    $("league-sub").textContent = `${span}${data.playoffsOnly ? " · playoffs only" : ""}${crown} · pulled from Sleeper at ${time}`;
    document.title = `${first.name} · Sleeper League Export`;

    const visible = data.tables.filter((t) => t.rows.length);
    if (!visible.some((t) => t.key === activeKey)) activeKey = visible.length ? visible[0].key : "";
    $("results").hidden = false;
    if (!visible.length) {
      $("tabs").textContent = "";
      $("filters").textContent = "";
      $("blurb").textContent = "";
      $("count").textContent = "";
      $("grid").innerHTML = "";
      $("more-button").hidden = true;
      show(findStatus, "No games have been played in this league yet.");
      return;
    }
    renderTabs(visible);
    renderTable(true);
  }

  function renderTabs(visible) {
    const tabs = $("tabs");
    tabs.textContent = "";
    for (const t of visible) {
      const button = document.createElement("button");
      button.type = "button";
      button.setAttribute("role", "tab");
      button.setAttribute("aria-selected", String(t.key === activeKey));
      button.textContent = t.title;
      button.addEventListener("click", () => {
        activeKey = t.key;
        limit = PAGE;
        renderTabs(visible);
        renderTable(true);
        $("table-wrap").scrollTo(0, 0);
      });
      tabs.appendChild(button);
    }
  }

  /** Dropdown filters that apply to this table: it has the column and more than one value in it. */
  function tableFilters(table) {
    const keys = new Set(table.columns.map((c) => c.key));
    return FILTERS.filter((f) => keys.has(f.key)).map((f) => {
      const values = [...new Set(table.rows.map((r) => r[f.key]).filter((v) => !blank(v)))];
      const numeric = values.every((v) => typeof v === "number");
      values.sort((a, b) => (numeric ? a - b : String(a).localeCompare(String(b))));
      if (f.key === "season") values.reverse();
      return { ...f, values };
    }).filter((f) => f.values.length > 1);
  }

  function renderFilters(table) {
    const box = $("filters");
    box.textContent = "";
    for (const f of tableFilters(table)) {
      const id = `filter-${f.key}`;
      const wrap = document.createElement("div");
      wrap.className = "filter";
      const label = document.createElement("label");
      label.htmlFor = id;
      label.textContent = f.label;
      const select = document.createElement("select");
      select.id = id;
      select.add(new Option("All", ""));
      for (const v of f.values) {
        let text = String(v);
        if (f.key === "manager") {
          const row = table.rows.find((r) => r.manager === v);
          if (row && row.team_name) text = `${row.team_name} (${v})`;
        }
        select.add(new Option(text, String(v)));
      }
      select.value = f.values.some((v) => String(v) === filters[f.key]) ? filters[f.key] : "";
      filters[f.key] = select.value;
      select.addEventListener("change", () => { filters[f.key] = select.value; limit = PAGE; renderTable(false); });
      wrap.append(label, select);
      box.appendChild(wrap);
    }
    const wrap = document.createElement("div");
    wrap.className = "filter search";
    const label = document.createElement("label");
    label.htmlFor = "filter-q";
    label.textContent = "Search";
    const input = document.createElement("input");
    input.type = "search";
    input.id = "filter-q";
    input.placeholder = "Team, player, anything";
    input.value = filters.q;
    input.addEventListener("input", () => { filters.q = input.value; limit = PAGE; renderTable(false); });
    wrap.append(label, input);
    box.appendChild(wrap);
  }

  /** Rows of the active table after the filters, search and sort. */
  function currentRows(table) {
    const active = tableFilters(table).filter((f) => filters[f.key]);
    const q = filters.q.trim().toLowerCase();
    const searchKeys = table.columns.filter((c) => c.type === "text").map((c) => c.key);
    let rows = table.rows.filter((r) =>
      active.every((f) => String(r[f.key]) === filters[f.key]) &&
      (!q || searchKeys.some((k) => String(r[k]).toLowerCase().includes(q))));
    const sort = sorts[table.key];
    if (sort) {
      const numeric = table.columns.find((c) => c.key === sort.key).type !== "text";
      rows = rows.map((r, i) => [r, i]).sort(([a, ai], [b, bi]) => {
        const x = a[sort.key], y = b[sort.key];
        if (blank(x) || blank(y)) return blank(x) - blank(y) || ai - bi;
        const cmp = numeric && !isNaN(x) && !isNaN(y) ? Number(x) - Number(y) : String(x).localeCompare(String(y));
        return (cmp * sort.dir) || ai - bi;
      }).map(([r]) => r);
    }
    return rows;
  }

  function visibleColumns(table) {
    const showAll = $("show-all").checked;
    const used = new Set();
    for (const r of table.rows) for (const c of table.columns) if (!blank(r[c.key])) used.add(c.key);
    const constant = new Set(SAME_VALUE_HIDDEN.filter((k) => new Set(table.rows.map((r) => r[k])).size < 2));
    const columns = table.columns.filter((c) => used.has(c.key) &&
      (showAll || (c.type !== "id" && !c.extra && !constant.has(c.key))));
    const pinned = columns.find((c) => c.key === table.pin);
    return pinned ? [pinned, ...columns.filter((c) => c !== pinned)] : columns;
  }

  function formatCell(column, value) {
    if (blank(value)) return "";
    if (column.type === "num") return Number(value).toFixed(2);
    if (column.type === "pct") return `${(Number(value) * 100).toFixed(1)}%`;
    if (BADGE_COLUMNS.has(column.key)) return `<span class="badge ${/^[WLT]$/.test(value) ? value : ""}">${escapeHtml(value)}</span>`;
    return escapeHtml(value);
  }

  function renderTable(rebuildFilters) {
    const table = activeTable();
    if (rebuildFilters) renderFilters(table);
    show($("copy-status"), "");
    $("blurb").textContent = table.blurb;
    const columns = visibleColumns(table);
    const rows = currentRows(table);
    const sort = sorts[table.key];
    const cls = (c) => [c.type === "text" || c.type === "id" ? "" : "n", c.key === table.pin ? "pin" : "", WRAP_COLUMNS.has(c.key) ? "wrap" : ""].filter(Boolean).join(" ");

    const head = columns.map((c) => {
      const arrow = sort && sort.key === c.key ? `<span class="arrow">${sort.dir > 0 ? "▲" : "▼"}</span>` : "";
      const aria = sort && sort.key === c.key ? ` aria-sort="${sort.dir > 0 ? "ascending" : "descending"}"` : "";
      return `<th class="${cls(c)}"${aria}><button type="button" data-sort="${c.key}" title="${escapeHtml(c.desc)}">${escapeHtml(SX.columnLabel(c.key))}${arrow}</button></th>`;
    }).join("");
    const body = rows.slice(0, limit).map((r) =>
      `<tr>${columns.map((c) => `<td class="${cls(c)}">${formatCell(c, r[c.key])}</td>`).join("")}</tr>`).join("");
    $("grid").innerHTML = `<thead><tr>${head}</tr></thead><tbody>${body}</tbody>` +
      (rows.length ? "" : `<tfoot><tr><td class="empty" colspan="${columns.length}">Nothing matches those filters.</td></tr></tfoot>`);

    const total = table.rows.length;
    $("count").textContent = rows.length === total ? `${total.toLocaleString()} rows` : `${rows.length.toLocaleString()} of ${total.toLocaleString()} rows`;
    $("more-button").hidden = rows.length <= limit;
    $("more-button").textContent = `Show more rows (${Math.min(limit, rows.length).toLocaleString()} of ${rows.length.toLocaleString()} shown)`;
  }

  function sortBy(key) {
    const table = activeTable();
    const sort = sorts[table.key];
    const numeric = table.columns.find((c) => c.key === key).type !== "text";
    if (sort && sort.key === key) {
      if (sort.dir === (numeric ? 1 : -1)) delete sorts[table.key]; // third click: back to the original order
      else sort.dir = -sort.dir;
    } else {
      sorts[table.key] = { key, dir: numeric ? -1 : 1 }; // numbers start biggest first
    }
    renderTable(false);
  }

  function download(text, name, type) {
    const url = URL.createObjectURL(text instanceof Blob ? text : new Blob([text], { type }));
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  /** Put the table on screen (as filtered and sorted, every row) on the clipboard, ready to paste into a spreadsheet. */
  async function copyTable() {
    const table = activeTable();
    const columns = visibleColumns(table), rows = currentRows(table);
    const clean = (value) => String(value).replace(/[\t\r\n]+/g, " ");
    const cell = (c, value) => (blank(value) ? "" : c.type === "pct" ? `${(Number(value) * 100).toFixed(1)}%` : clean(value));
    const text = [columns.map((c) => SX.columnLabel(c.key)).join("\t"),
      ...rows.map((r) => columns.map((c) => cell(c, r[c.key])).join("\t"))].join("\n");
    try {
      await navigator.clipboard.writeText(text);
      show($("copy-status"), `Copied ${rows.length.toLocaleString()} rows. Paste them into a spreadsheet.`);
    } catch (err) {
      show($("copy-status"), "Copying is blocked in this browser. Use Download this table instead.", true);
    }
  }

  function fileStem() {
    const slug = data.leagues[0].name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "league";
    return `${slug}-${seasonSpan()}${data.playoffsOnly ? "-playoffs" : ""}`;
  }

  /** The table on screen, as filtered and sorted, as its own Excel file (long IDs stay exact, unlike in a CSV). */
  async function downloadTable() {
    const table = activeTable();
    const rows = currentRows(table);
    if (!rows.length) return show($("copy-status"), "Nothing matches those filters, so there is nothing to download.", true);
    const bytes = await window.SleeperWorkbook.buildWorkbook({ ...data, tables: [{ ...table, rows }] });
    download(new Blob([bytes], { type: window.SleeperWorkbook.MIME }), `${fileStem()}-${table.key}.xlsx`);
  }

  $("find-form").addEventListener("submit", findLeague);
  leagueSelect.addEventListener("change", loadLeague);
  $("history").addEventListener("change", loadLeague);
  $("playoffs-only").addEventListener("change", applyScope);
  $("table-xlsx-button").addEventListener("click", downloadTable);
  $("show-all").addEventListener("change", () => renderTable(false));
  $("more-button").addEventListener("click", () => { limit += PAGE; renderTable(false); });
  $("grid").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-sort]");
    if (button) sortBy(button.dataset.sort);
  });
  $("xlsx-button").addEventListener("click", () => { if (workbook) download(workbook, workbook.name); });
  $("share-button").addEventListener("click", () => {
    if (!workbook) return;
    // No awaiting before share(): phones only allow it directly from the tap.
    navigator.share({ files: [workbook], title: data.leagues[0].name }).catch((err) => {
      if (err.name !== "AbortError") show($("share-status"), "Could not open the share menu. Use Download spreadsheet instead.", true);
    });
  });
  $("copy-button").addEventListener("click", copyTable);
  $("csv-button").addEventListener("click", () => {
    const table = activeTable();
    download(SX.toCsv(currentRows(table), table.columns), `${fileStem()}-${table.key}.csv`, "text/csv;charset=utf-8");
  });
  init();
})();
