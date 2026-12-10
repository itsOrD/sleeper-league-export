/*
 * Sleeper league results -> CSV rows.
 * Works in the browser (window.SleeperExport) and in Node 18+ (require).
 * Sleeper API docs: https://docs.sleeper.com/
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.SleeperExport = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const API = "https://api.sleeper.app/v1";
  const PLAYER_CACHE_KEY = "sleeper-export-players-v1";
  const DAY_MS = 24 * 60 * 60 * 1000;

  const TEAM_COLUMNS = [
    "season", "league_id", "league_name", "week", "stage", "playoff_round", "bracket", "game",
    "matchup_id", "display_name", "team_name", "user_id", "roster_id",
    "points_for", "points_against", "outcome", "league_median", "median_outcome",
    "opponent_display_name", "opponent_team_name", "opponent_roster_id",
  ];

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  async function getJson(path) {
    for (let attempt = 0; ; attempt++) {
      let res;
      try {
        res = await fetch(API + path);
      } catch (err) {
        if (attempt >= 3) throw new Error("Could not reach Sleeper. Check your connection and try again.");
        await sleep(1000 * 2 ** attempt);
        continue;
      }
      if (res.status === 404) return null;
      if (res.ok) return res.json();
      if (attempt >= 3 || ![429, 500, 502, 503, 504].includes(res.status)) {
        throw new Error(`Sleeper returned an error (${res.status}). Try again in a minute.`);
      }
      await sleep(1000 * 2 ** attempt);
    }
  }

  /** Leagues a Sleeper username is in for a season: [{league_id, name, season, status}]. */
  async function findLeagues(username, season) {
    const user = await getJson(`/user/${encodeURIComponent(username.trim())}`);
    if (!user || !user.user_id) throw new Error(`No Sleeper user called "${username.trim()}".`);
    const leagues = (await getJson(`/user/${user.user_id}/leagues/nfl/${season}`)) || [];
    return leagues.map((l) => ({ league_id: l.league_id, name: l.name, season: l.season, status: l.status }));
  }

  /** Player id -> "Name (POS, TEAM)". The list is ~5 MB, so it is kept for a day where storage exists. */
  async function loadPlayerNames(storage) {
    if (storage) {
      try {
        const cached = JSON.parse(storage.getItem(PLAYER_CACHE_KEY) || "null");
        if (cached && Date.now() - cached.at < DAY_MS) return cached.names;
      } catch (err) { /* fall through and refetch */ }
    }
    const players = (await getJson("/players/nfl")) || {};
    const names = {};
    for (const [id, p] of Object.entries(players)) {
      const name = p.full_name || `${p.first_name || ""} ${p.last_name || ""}`.trim();
      names[id] = `${name} (${p.position || "?"}, ${p.team || "FA"})`;
    }
    if (storage) {
      try { storage.setItem(PLAYER_CACHE_KEY, JSON.stringify({ at: Date.now(), names })); } catch (err) { /* storage full */ }
    }
    return names;
  }

  /** Which weeks of this league have kicked off, and which are fully played. */
  function weekStatus(league, state) {
    const all = { current: 99, lastFinished: 99 };
    const none = { current: 0, lastFinished: 0 };
    if (league.status === "complete") return all;
    if (league.status === "pre_draft" || league.status === "drafting") return none;
    const leagueSeason = Number(league.season), nflSeason = Number(state.season);
    if (leagueSeason < nflSeason) return all;
    if (leagueSeason > nflSeason) return none;
    if (state.season_type === "post") return all;
    if (state.season_type !== "regular") return none;
    return { current: state.week || 0, lastFinished: (state.week || 0) - 1 };
  }

  /** Bracket round number -> the NFL weeks it is played in. */
  function roundWeeks(settings, rounds) {
    // playoff_round_type: 0 = one week per round, 1 = two-week championship, 2 = two weeks per round
    const type = settings.playoff_round_type || 0;
    const weeks = {};
    let week = settings.playoff_week_start;
    for (let r = 1; r <= rounds; r++) {
      const length = type === 2 || (type === 1 && r === rounds) ? 2 : 1;
      weeks[r] = Array.from({ length }, (_, i) => week + i);
      week += length;
    }
    return weeks;
  }

  function gameLabel(bracket, game) {
    if (bracket !== "winners") return `Consolation Round ${game.r}`;
    if (game.p === 1) return "Championship";
    if (game.p) return `${game.p}${game.p === 3 ? "rd" : "th"} Place Game`;
    return `Playoff Round ${game.r}`;
  }

  function median(values) {
    const sorted = [...values].sort((a, b) => a - b);
    const mid = sorted.length / 2;
    return sorted.length % 2 ? sorted[Math.floor(mid)] : (sorted[mid - 1] + sorted[mid]) / 2;
  }

  const result = (mine, theirs) => (mine > theirs ? "W" : mine < theirs ? "L" : "T");
  const round2 = (n) => Math.round(n * 100) / 100;

  async function leagueRows(league, state, opts, playerNames) {
    const id = league.league_id;
    const settings = league.settings || {};
    const [users, rosters, winners, losers] = await Promise.all([
      getJson(`/league/${id}/users`), getJson(`/league/${id}/rosters`),
      getJson(`/league/${id}/winners_bracket`), getJson(`/league/${id}/losers_bracket`),
    ]);
    const userById = new Map((users || []).map((u) => [u.user_id, u]));
    const rosterById = new Map((rosters || []).map((r) => [r.roster_id, r]));
    const brackets = { winners: winners || [], losers: losers || [] };
    const { current, lastFinished } = weekStatus(league, state);

    const team = (rosterId) => {
      const roster = rosterById.get(rosterId) || {};
      const user = userById.get(roster.owner_id) || {};
      const display = user.display_name || "";
      const teamName = (user.metadata && user.metadata.team_name) || (display ? `Team ${display}` : "");
      return { display, teamName, userId: roster.owner_id || "" };
    };

    // Plan the weeks: regular season first, then each playoff round.
    const playoffStart = settings.playoff_week_start || 0;
    const rounds = Math.max(0, ...Object.values(brackets).flat().map((g) => g.r));
    const weeksByRound = playoffStart ? roundWeeks(settings, rounds) : {};
    const plan = [];
    if (!opts.playoffsOnly) {
      const lastRegular = playoffStart ? playoffStart - 1 : 18;
      for (let w = settings.start_week || 1; w <= lastRegular; w++) plan.push({ stage: "regular", weeks: [w], allWeeks: [w] });
    }
    for (const [r, weeks] of Object.entries(weeksByRound)) plan.push({ stage: "playoffs", round: Number(r), weeks, allWeeks: weeks });
    for (const block of plan) block.weeks = block.weeks.filter((w) => w <= current);

    const neededWeeks = [...new Set(plan.flatMap((b) => b.weeks))];
    const fetched = await Promise.all(neededWeeks.map((w) => getJson(`/league/${id}/matchups/${w}`)));
    const matchupsByWeek = new Map(neededWeeks.map((w, i) => [w, fetched[i] || []]));

    const rows = [];
    for (const block of plan) {
      if (!block.weeks.length) continue;
      // Who plays whom this round, and who is waiting on a bye.
      const playing = new Map(), onBye = new Map();
      if (block.stage === "playoffs") {
        for (const [name, games] of Object.entries(brackets)) {
          for (const g of games) for (const side of ["t1", "t2"]) {
            if (g.r === block.round && Number.isInteger(g[side])) playing.set(g[side], { bracket: name, game: g });
          }
        }
        for (const [name, games] of Object.entries(brackets)) {
          for (const g of games) for (const side of ["t1", "t2"]) {
            if (g.r > block.round && Number.isInteger(g[side]) && !playing.has(g[side])) onBye.set(g[side], name);
          }
        }
      }
      // Rounds can span two weeks in some leagues, so results use the round total.
      const blockPoints = new Map();
      for (const w of block.weeks) for (const m of matchupsByWeek.get(w)) {
        blockPoints.set(m.roster_id, (blockPoints.get(m.roster_id) || 0) + (m.points || 0));
      }
      const lastWeek = block.allWeeks[block.allWeeks.length - 1];
      const blockPlayed = block.weeks.includes(lastWeek) && lastWeek <= lastFinished;

      for (const week of block.weeks) {
        const matchups = matchupsByWeek.get(week);
        const byMatchup = new Map();
        for (const m of matchups) {
          if (m.matchup_id != null) byMatchup.set(m.matchup_id, [...(byMatchup.get(m.matchup_id) || []), m]);
        }
        const useMedian = block.stage === "regular" && settings.league_average_match === 1 && week <= lastFinished;
        const weekMedian = useMedian ? median(matchups.filter((m) => m.matchup_id != null).map((m) => m.points || 0)) : null;

        const ordered = [...matchups].sort((a, b) =>
          (a.matchup_id == null) - (b.matchup_id == null) || (a.matchup_id || 0) - (b.matchup_id || 0) || a.roster_id - b.roster_id);
        for (const m of ordered) {
          const rid = m.roster_id;
          const opp = (byMatchup.get(m.matchup_id) || []).find((o) => o.roster_id !== rid);
          const slot = playing.get(rid);
          const points = m.points || 0;
          let bracket = slot ? slot.bracket : "";
          let outcome = "";
          if (!opp) {
            outcome = onBye.has(rid) ? "BYE" : "NO GAME";
            bracket = bracket || onBye.get(rid) || "";
          } else if (blockPlayed || (slot && slot.game.w != null)) {
            // Scored on points rather than the bracket's w/l: in the losers bracket
            // Sleeper's "w" is the team that advances, which in a toilet bowl is the loser.
            outcome = result(blockPoints.get(rid), blockPoints.get(opp.roster_id));
          }

          const me = team(rid), them = opp ? team(opp.roster_id) : { display: "", teamName: "" };
          const base = {
            season: league.season, league_id: id, league_name: league.name, week,
            stage: block.stage, playoff_round: block.round || "", bracket,
            game: slot && opp ? gameLabel(slot.bracket, slot.game) : "",
            matchup_id: m.matchup_id != null ? m.matchup_id : "",
            display_name: me.display, team_name: me.teamName, user_id: me.userId, roster_id: rid,
            points_for: points, points_against: opp ? opp.points || 0 : "", outcome,
            league_median: weekMedian != null ? round2(weekMedian) : "",
            median_outcome: weekMedian != null && opp ? result(points, weekMedian) : "",
            opponent_display_name: them.display, opponent_team_name: them.teamName,
            opponent_roster_id: opp ? opp.roster_id : "",
          };

          const starters = m.starters || [], starterPoints = m.starters_points || [];
          const nameOf = (pid) => (playerNames[pid] !== undefined ? playerNames[pid] : pid === "0" ? "" : pid);
          if (opts.byStarter) {
            starters.forEach((pid, i) => {
              const row = { ...base, starter_slot: i + 1, starter_id: pid, starter_points: starterPoints[i] != null ? starterPoints[i] : "" };
              if (playerNames) row.starter_name = nameOf(pid);
              rows.push(row);
            });
          } else {
            base.starter_ids = starters.join("|");
            base.starter_points = starterPoints.join("|");
            if (playerNames) base.starter_names = starters.map(nameOf).join("|");
            rows.push(base);
          }
        }
      }
    }
    return rows;
  }

  /**
   * Build the export for one league.
   * opts: { leagueId, playoffsOnly, byStarter, playerNames, allSeasons, storage, onProgress }
   * Returns { rows, columns, leagues }.
   */
  async function exportLeague(opts) {
    const progress = opts.onProgress || (() => {});
    const state = (await getJson("/state/nfl")) || {};
    let playerNames = null;
    if (opts.playerNames) {
      progress("Loading player names…");
      playerNames = await loadPlayerNames(opts.storage);
    }

    const rows = [], leagues = [];
    let leagueId = String(opts.leagueId).trim();
    while (leagueId && leagueId !== "0") {
      const league = await getJson(`/league/${leagueId}`);
      if (!league) {
        if (leagues.length) break;
        throw new Error(`League ${leagueId} was not found. Check the league ID.`);
      }
      progress(`Pulling ${league.season} ${league.name}…`);
      rows.push(...(await leagueRows(league, state, opts, playerNames)));
      leagues.push({ league_id: league.league_id, name: league.name, season: league.season, status: league.status });
      leagueId = opts.allSeasons ? league.previous_league_id : null;
    }

    const columns = [...TEAM_COLUMNS];
    if (opts.byStarter) columns.push("starter_slot", "starter_id", ...(playerNames ? ["starter_name"] : []), "starter_points");
    else columns.push("starter_ids", ...(playerNames ? ["starter_names"] : []), "starter_points");
    return { rows, columns, leagues };
  }

  /** Rows -> CSV text (with a BOM so Excel reads accents correctly). */
  function toCsv(rows, columns) {
    const cell = (value) => {
      const text = value == null ? "" : String(value);
      return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
    };
    const lines = [columns.join(",")];
    for (const row of rows) lines.push(columns.map((c) => cell(row[c])).join(","));
    return "﻿" + lines.join("\r\n") + "\r\n";
  }

  return { exportLeague, findLeagues, toCsv, getJson };
});
