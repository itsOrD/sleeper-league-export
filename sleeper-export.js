/*
 * Sleeper league results as tables of rows.
 * Works in the browser (window.SleeperExport) and in Node 18+ (require).
 * Sleeper API docs: https://docs.sleeper.com/
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.SleeperExport = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const API = "https://api.sleeper.app/v1";
  const PLAYER_CACHE_KEY = "sleeper-export-players-v2";
  const DAY_MS = 24 * 60 * 60 * 1000;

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

  /**
   * Player lookup: id -> { name, position, team, eligible[] }.
   * Sleeper's player list is ~5 MB, so a trimmed copy is kept for a day where storage exists.
   */
  async function loadPlayers(storage) {
    let compact = null;
    if (storage) {
      try {
        const cached = JSON.parse(storage.getItem(PLAYER_CACHE_KEY) || "null");
        if (cached && Date.now() - cached.at < DAY_MS) compact = cached.players;
      } catch (err) { /* fall through and refetch */ }
    }
    if (!compact) {
      const players = (await getJson("/players/nfl")) || {};
      compact = {};
      for (const [id, p] of Object.entries(players)) {
        const name = p.full_name || `${p.first_name || ""} ${p.last_name || ""}`.trim();
        compact[id] = [name, p.position || "", p.team || "", (p.fantasy_positions || []).join(",")];
      }
      if (storage) {
        try { storage.setItem(PLAYER_CACHE_KEY, JSON.stringify({ at: Date.now(), players: compact })); } catch (err) { /* storage full */ }
      }
    }
    return (id) => {
      const p = compact[id];
      if (!p) return { name: id === "0" ? "" : String(id), position: "", team: "", eligible: [] };
      return { name: p[0], position: p[1], team: p[2], eligible: p[3] ? p[3].split(",") : p[1] ? [p[1]] : [] };
    };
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
  const BRACKET_NAMES = { winners: "Winners", losers: "Losers" };
  const SLOT_NAMES = { SUPER_FLEX: "SUPER FLEX", REC_FLEX: "WR/TE", WRRB_FLEX: "RB/WR", IDP_FLEX: "IDP FLEX" };
  const BENCH_SLOTS = new Set(["BN", "IR", "TAXI"]);
  const FLEX_ELIGIBLE = {
    FLEX: ["RB", "WR", "TE"], SUPER_FLEX: ["QB", "RB", "WR", "TE"], REC_FLEX: ["WR", "TE"],
    WRRB_FLEX: ["RB", "WR"], IDP_FLEX: ["DL", "LB", "DB"],
  };

  /**
   * Highest-scoring legal lineup from everyone on the roster that week.
   * Fills the fixed spots first, then flex spots from the most restrictive to the least.
   * Returns { points, ids } where ids is the set of players in that lineup.
   */
  function bestLineup(slots, scored) {
    const order = slots.map((slot) => FLEX_ELIGIBLE[slot] || [slot]).sort((a, b) => a.length - b.length);
    const pool = [...scored].sort((a, b) => b.points - a.points);
    const ids = new Set();
    let points = 0;
    for (const allowed of order) {
      const pick = pool.find((p) => !ids.has(p.id) && p.eligible.some((pos) => allowed.includes(pos)));
      if (!pick) continue;
      ids.add(pick.id);
      points += pick.points;
    }
    return { points: round2(points), ids };
  }

  /**
   * Load one league season and work out every team's game each week.
   * Returns null if the league does not exist.
   */
  async function loadSeason(leagueId, state, player, progress) {
    const league = await getJson(`/league/${leagueId}`);
    if (!league) return null;
    progress(`Pulling ${league.season} ${league.name}…`);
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
      const manager = user.display_name || "";
      const name = (user.metadata && user.metadata.team_name) || (manager ? `Team ${manager}` : rosterId ? `Roster ${rosterId}` : "");
      return { name, manager, userId: roster.owner_id || "" };
    };

    // Plan the weeks: regular season first, then each playoff round.
    const playoffStart = settings.playoff_week_start || 0;
    const rounds = Math.max(0, ...Object.values(brackets).flat().map((g) => g.r));
    const weeksByRound = playoffStart ? roundWeeks(settings, rounds) : {};
    const plan = [];
    const lastRegular = playoffStart ? playoffStart - 1 : 18;
    for (let w = settings.start_week || 1; w <= lastRegular; w++) plan.push({ stage: "Regular", weeks: [w], allWeeks: [w] });
    for (const [r, weeks] of Object.entries(weeksByRound)) plan.push({ stage: "Playoffs", round: Number(r), weeks, allWeeks: weeks });
    for (const block of plan) block.weeks = block.weeks.filter((w) => w <= current);

    const neededWeeks = [...new Set(plan.flatMap((b) => b.weeks))];
    const fetched = await Promise.all(neededWeeks.map((w) => getJson(`/league/${id}/matchups/${w}`)));
    const matchupsByWeek = new Map(neededWeeks.map((w, i) => [w, fetched[i] || []]));

    const entries = [];
    for (const block of plan) {
      if (!block.weeks.length) continue;
      // Who plays whom this round, and who is waiting on a bye.
      const playing = new Map(), onBye = new Map();
      if (block.stage === "Playoffs") {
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
        const finished = week <= lastFinished;
        const useMedian = block.stage === "Regular" && settings.league_average_match === 1 && finished;
        const weekMedian = useMedian ? median(matchups.filter((m) => m.matchup_id != null).map((m) => m.points || 0)) : null;

        const ordered = [...matchups].sort((a, b) =>
          (a.matchup_id == null) - (b.matchup_id == null) || (a.matchup_id || 0) - (b.matchup_id || 0) || a.roster_id - b.roster_id);
        for (const m of ordered) {
          const rid = m.roster_id;
          const opp = (byMatchup.get(m.matchup_id) || []).find((o) => o.roster_id !== rid) || null;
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
          entries.push({
            week, stage: block.stage, round: block.round || "", finished,
            bracket: BRACKET_NAMES[bracket] || "",
            game: slot && opp ? gameLabel(slot.bracket, slot.game) : "",
            rosterId: rid, matchupId: m.matchup_id != null ? m.matchup_id : "",
            points, oppRosterId: opp ? opp.roster_id : "", oppPoints: opp ? opp.points || 0 : "",
            outcome,
            median: weekMedian != null ? round2(weekMedian) : "",
            medianOutcome: weekMedian != null && opp ? result(points, weekMedian) : "",
            raw: m,
          });
        }
      }
    }
    // Starting lineup spots in order (QB, RB, RB, WR, ...); starters come back from Sleeper in the same order.
    const slots = (league.roster_positions || []).filter((p) => !BENCH_SLOTS.has(p));

    // Margin of each decided game, and each team's regular-season record after each week
    // (counting the extra game against the league median where the league plays one).
    const record = new Map();
    for (const e of entries) {
      const decided = /^[WLT]$/.test(e.outcome);
      e.margin = decided ? round2(e.points - e.oppPoints) : "";
      e.winsToDate = e.lossesToDate = e.tiesToDate = "";
      if (e.stage !== "Regular" || !e.finished) continue;
      const tally = record.get(e.rosterId) || { W: 0, L: 0, T: 0 };
      for (const o of [e.outcome, e.medianOutcome]) if (o in tally) tally[o]++;
      record.set(e.rosterId, tally);
      e.winsToDate = tally.W; e.lossesToDate = tally.L; e.tiesToDate = tally.T;
    }

    // Where each score ranked that week, and the record if the team had played every other team.
    const byWeek = new Map();
    for (const e of entries) {
      e.weekRank = e.allPlayWins = e.allPlayLosses = e.allPlayTies = "";
      if (e.stage === "Regular" && e.finished && e.matchupId !== "") byWeek.set(e.week, [...(byWeek.get(e.week) || []), e]);
    }
    for (const group of byWeek.values()) {
      for (const e of group) {
        e.allPlayWins = group.filter((o) => o.points < e.points).length;
        e.allPlayLosses = group.filter((o) => o.points > e.points).length;
        e.allPlayTies = group.length - 1 - e.allPlayWins - e.allPlayLosses;
        e.weekRank = e.allPlayLosses + 1;
      }
    }

    // Bench and best-possible lineup, where Sleeper has per-player points for the week.
    for (const e of entries) {
      const playerPoints = e.raw.players_points;
      e.bench = [];
      e.benchPoints = e.bestPoints = e.leftOnBench = "";
      e.bestIds = new Set();
      if (!playerPoints || !e.raw.players) continue;
      const starting = new Set(e.raw.starters || []);
      const scored = e.raw.players.map((pid) => ({ id: pid, points: playerPoints[pid] || 0, eligible: player(pid).eligible }));
      e.bench = scored.filter((p) => !starting.has(p.id)).sort((a, b) => b.points - a.points);
      e.benchPoints = round2(e.bench.reduce((sum, p) => sum + p.points, 0));
      const best = bestLineup(slots, scored);
      e.bestPoints = Math.max(best.points, e.points); // never below what the team actually scored
      e.bestIds = best.ids;
      e.leftOnBench = round2(e.bestPoints - e.points);
    }
    const regularDone = lastRegular <= lastFinished;

    const moveWeeks = Array.from({ length: 18 }, (_, i) => i + 1);
    const moves = (await Promise.all(moveWeeks.map((w) => getJson(`/league/${id}/transactions/${w}`)))).flatMap((list) => list || []);

    const drafts = (await getJson(`/league/${id}/drafts`)) || [];
    const draftPicks = await Promise.all(drafts.map((d) => getJson(`/draft/${d.draft_id}/picks`)));
    drafts.forEach((d, i) => { d.picks = draftPicks[i] || []; });
    const rosterOfUser = (userId) => { const r = (rosters || []).find((x) => x.owner_id === userId); return r ? r.roster_id : ""; };

    return { league, settings, rosters: rosters || [], brackets, team, player, entries, slots, regularDone, moves, drafts, rosterOfUser };
  }

  // ---- Tables -------------------------------------------------------------
  // Column types: text, int, num (two decimals), pct (a fraction shown as a percentage),
  // date (YYYY-MM-DD), id (reference columns, kept at the end).
  // "extra" marks bulky detail columns that the page hides until asked.

  const GAMES_COLUMNS = [
    { key: "season", type: "int", desc: "League season (year)" },
    { key: "week", type: "int", desc: "NFL week number" },
    { key: "stage", type: "text", desc: "Regular or Playoffs" },
    { key: "game", type: "text", desc: "Playoff weeks only: Championship, 3rd Place Game, Playoff Round 1 and so on" },
    { key: "bracket", type: "text", desc: "Playoff weeks only: Winners or Losers bracket" },
    { key: "team_name", type: "text", desc: "Team name" },
    { key: "manager", type: "text", desc: "Manager's Sleeper display name" },
    { key: "opponent_team", type: "text", desc: "Opponent's team name" },
    { key: "opponent_manager", type: "text", desc: "Opponent's Sleeper display name" },
    { key: "points_for", type: "num", desc: "Points the team scored" },
    { key: "points_against", type: "num", desc: "Points the opponent scored" },
    { key: "margin", type: "num", desc: "Points for minus points against" },
    { key: "outcome", type: "text", desc: "W, L or T; BYE for a playoff bye; NO GAME once a team's playoff bracket is finished; blank while the week is still being played" },
    { key: "league_median", type: "num", desc: "That week's league median score, for leagues that play an extra game against the median" },
    { key: "median_outcome", type: "text", desc: "W or L against the league median" },
    { key: "week_rank", type: "int", desc: "Where the team's score ranked in the league that week (1 is the top score); regular season only" },
    { key: "all_play_wins", type: "int", desc: "Teams this score would have beaten that week" },
    { key: "all_play_losses", type: "int", desc: "Teams this score would have lost to that week" },
    { key: "all_play_ties", type: "int", extra: true, desc: "Teams with exactly the same score that week" },
    { key: "wins_to_date", type: "int", desc: "Regular-season wins after this week, including wins against the league median" },
    { key: "losses_to_date", type: "int", desc: "Regular-season losses after this week, including losses against the league median" },
    { key: "ties_to_date", type: "int", desc: "Regular-season ties after this week" },
    { key: "bench_points", type: "num", desc: "Points scored by players left on the bench" },
    { key: "best_possible_points", type: "num", desc: "What the team would have scored with its best legal lineup that week" },
    { key: "points_left_on_bench", type: "num", desc: "Best possible points minus points actually scored" },
    { key: "starters", type: "text", extra: true, desc: "Starting lineup, in lineup order" },
    { key: "playoff_round", type: "int", desc: "Playoff round number" },
    { key: "matchup_id", type: "id", desc: "Sleeper's ID for the game that week; both teams in a game share it" },
    { key: "roster_id", type: "id", desc: "The team's number in the league" },
    { key: "user_id", type: "id", desc: "Sleeper's ID for the manager" },
    { key: "opponent_roster_id", type: "id", desc: "The opponent's team number" },
    { key: "starter_ids", type: "id", desc: "Sleeper player IDs of the starters, in lineup order, separated by |" },
    { key: "league_id", type: "id", desc: "Sleeper's ID for this league season" },
    { key: "league_name", type: "text", desc: "League name" },
  ];

  function gamesRows(s) {
    return s.entries.map((e) => {
      const me = s.team(e.rosterId), them = e.oppRosterId ? s.team(e.oppRosterId) : { name: "", manager: "" };
      const starters = e.raw.starters || [];
      return {
        season: Number(s.league.season), week: e.week, stage: e.stage, game: e.game, bracket: e.bracket,
        team_name: me.name, manager: me.manager, opponent_team: them.name, opponent_manager: them.manager,
        points_for: e.points, points_against: e.oppPoints, margin: e.margin, outcome: e.outcome,
        league_median: e.median, median_outcome: e.medianOutcome,
        week_rank: e.weekRank, all_play_wins: e.allPlayWins, all_play_losses: e.allPlayLosses, all_play_ties: e.allPlayTies,
        wins_to_date: e.winsToDate, losses_to_date: e.lossesToDate, ties_to_date: e.tiesToDate,
        bench_points: e.benchPoints, best_possible_points: e.bestPoints, points_left_on_bench: e.leftOnBench,
        starters: starters.map((pid) => s.player(pid).name).filter(Boolean).join(", "),
        playoff_round: e.round, matchup_id: e.matchupId, roster_id: e.rosterId, user_id: me.userId,
        opponent_roster_id: e.oppRosterId, starter_ids: starters.join("|"),
        league_id: s.league.league_id, league_name: s.league.name,
      };
    });
  }

  const STANDINGS_COLUMNS = [
    { key: "season", type: "int", desc: "League season (year)" },
    { key: "rank", type: "int", desc: "Regular-season standing: most wins, then most points for" },
    { key: "playoff_seed", type: "int", desc: "Seed among the teams that made the playoff bracket, by regular-season standing" },
    { key: "final_place", type: "int", desc: "Where the team finished once the playoffs and consolation games were played (1 is the champion)" },
    { key: "team_name", type: "text", desc: "Team name" },
    { key: "manager", type: "text", desc: "Manager's Sleeper display name" },
    { key: "wins", type: "int", desc: "Regular-season wins, including wins against the league median" },
    { key: "losses", type: "int", desc: "Regular-season losses, including losses against the league median" },
    { key: "ties", type: "int", desc: "Regular-season ties" },
    { key: "win_pct", type: "pct", desc: "Share of games won (a tie counts as half a win)" },
    { key: "points_for", type: "num", desc: "Total points scored in the regular season" },
    { key: "points_against", type: "num", desc: "Total points scored by opponents" },
    { key: "point_diff", type: "num", desc: "Points for minus points against" },
    { key: "avg_points", type: "num", desc: "Average points per week" },
    { key: "high_score", type: "num", desc: "Best weekly score" },
    { key: "low_score", type: "num", desc: "Worst weekly score" },
    { key: "h2h_wins", type: "int", desc: "Wins in head-to-head games only" },
    { key: "h2h_losses", type: "int", desc: "Losses in head-to-head games only" },
    { key: "median_wins", type: "int", desc: "Weeks the team beat the league median" },
    { key: "median_losses", type: "int", desc: "Weeks the team fell short of the league median" },
    { key: "all_play_wins", type: "int", desc: "Wins if the team had played every other team every week" },
    { key: "all_play_losses", type: "int", desc: "Losses if the team had played every other team every week" },
    { key: "all_play_pct", type: "pct", desc: "All-play win share: how good the team's scores were regardless of schedule" },
    { key: "expected_wins", type: "num", desc: "Head-to-head wins an average schedule would have produced from these scores" },
    { key: "luck", type: "num", desc: "Head-to-head wins minus expected wins: above zero means a kind schedule" },
    { key: "best_possible_points", type: "num", desc: "Total with the best legal lineup every week" },
    { key: "lineup_efficiency", type: "pct", desc: "Points for as a share of best possible points" },
    { key: "bench_points", type: "num", desc: "Total points scored by players left on the bench" },
    { key: "weeks_played", type: "int", desc: "Regular-season weeks counted" },
    { key: "roster_id", type: "id", desc: "The team's number in the league" },
    { key: "user_id", type: "id", desc: "Sleeper's ID for the manager" },
    { key: "league_id", type: "id", desc: "Sleeper's ID for this league season" },
    { key: "league_name", type: "text", desc: "League name" },
  ];

  /** Every roster that appears in a bracket. */
  function bracketTeams(games) {
    const ids = new Set();
    for (const g of games) for (const side of ["t1", "t2"]) if (Number.isInteger(g[side])) ids.add(g[side]);
    return ids;
  }

  /** Roster -> final finishing place, from the placement games that have been decided. */
  function finalPlaces(s) {
    const places = new Map();
    const total = s.rosters.length, playoffTeams = bracketTeams(s.brackets.winners).size;
    for (const g of s.brackets.winners) {
      if (g.p && g.w != null && g.l != null) { places.set(g.w, g.p); places.set(g.l, g.p + 1); }
    }
    // In a toilet bowl the team that "advances" is the one that lost, so the bracket runs toward last place.
    const lostGame = (g) => s.entries.some((e) => e.stage === "Playoffs" && e.round === g.r && e.rosterId === g.w && e.outcome === "L");
    const toiletBowl = s.brackets.losers.some((g) => g.w != null && lostGame(g));
    for (const g of s.brackets.losers) {
      if (!g.p || g.w == null || g.l == null) continue;
      if (toiletBowl) { places.set(g.w, total - g.p + 1); places.set(g.l, total - g.p); }
      else { places.set(g.w, playoffTeams + g.p); places.set(g.l, playoffTeams + g.p + 1); }
    }
    return places;
  }

  function standingsRows(s) {
    const places = finalPlaces(s);
    const teams = new Map();
    for (const e of s.entries) {
      if (e.stage !== "Regular" || !e.finished) continue;
      let t = teams.get(e.rosterId);
      if (!t) {
        t = { weeks: 0, pf: 0, pa: 0, scores: [], h2h: { W: 0, L: 0, T: 0 }, med: { W: 0, L: 0, T: 0 }, medianWeeks: 0,
          apW: 0, apL: 0, apT: 0, expected: 0, best: 0, bench: 0, hasBest: false };
        teams.set(e.rosterId, t);
      }
      t.weeks++;
      t.pf += e.points;
      t.scores.push(e.points);
      if (e.oppPoints !== "") t.pa += e.oppPoints;
      if (e.outcome in t.h2h) t.h2h[e.outcome]++;
      if (e.medianOutcome in t.med) { t.med[e.medianOutcome]++; t.medianWeeks++; }
      if (e.weekRank !== "") {
        t.apW += e.allPlayWins; t.apL += e.allPlayLosses; t.apT += e.allPlayTies;
        const others = e.allPlayWins + e.allPlayLosses + e.allPlayTies;
        if (others && e.outcome in t.h2h) t.expected += (e.allPlayWins + e.allPlayTies / 2) / others;
      }
      if (e.bestPoints !== "") { t.best += e.bestPoints; t.bench += e.benchPoints; t.hasBest = true; }
    }
    const share = (part, whole) => (whole ? Math.round((part / whole) * 10000) / 10000 : "");
    const rows = [...teams].map(([rosterId, t]) => {
      const me = s.team(rosterId);
      const wins = t.h2h.W + t.med.W, losses = t.h2h.L + t.med.L, ties = t.h2h.T + t.med.T;
      return {
        season: Number(s.league.season), rank: 0, playoff_seed: "", final_place: places.get(rosterId) || "",
        team_name: me.name, manager: me.manager,
        wins, losses, ties, win_pct: share(wins + ties / 2, wins + losses + ties),
        points_for: round2(t.pf), points_against: round2(t.pa), point_diff: round2(t.pf - t.pa),
        avg_points: round2(t.pf / t.weeks), high_score: Math.max(...t.scores), low_score: Math.min(...t.scores),
        h2h_wins: t.h2h.W, h2h_losses: t.h2h.L,
        median_wins: t.medianWeeks ? t.med.W : "", median_losses: t.medianWeeks ? t.med.L : "",
        all_play_wins: t.apW, all_play_losses: t.apL, all_play_pct: share(t.apW + t.apT / 2, t.apW + t.apL + t.apT),
        expected_wins: round2(t.expected), luck: round2(t.h2h.W + t.h2h.T / 2 - t.expected),
        best_possible_points: t.hasBest ? round2(t.best) : "", lineup_efficiency: t.hasBest ? share(t.pf, t.best) : "",
        bench_points: t.hasBest ? round2(t.bench) : "", weeks_played: t.weeks,
        roster_id: rosterId, user_id: me.userId, league_id: s.league.league_id, league_name: s.league.name,
      };
    });
    rows.sort((a, b) => b.wins - a.wins || b.points_for - a.points_for);
    rows.forEach((r, i) => { r.rank = i + 1; });
    // Seeds follow the standings among the teams in the bracket. Leagues with divisions
    // seed division winners first, which the standings alone cannot tell us, so those stay blank.
    if (s.regularDone && !(s.settings.divisions > 1)) {
      const inBracket = bracketTeams(s.brackets.winners);
      rows.filter((r) => inBracket.has(r.roster_id)).forEach((r, i) => { r.playoff_seed = i + 1; });
    }
    return rows;
  }

  const TRANSACTIONS_COLUMNS = [
    { key: "season", type: "int", desc: "League season (year)" },
    { key: "week", type: "int", desc: "NFL week the move was made in (week 1 includes the preseason)" },
    { key: "date", type: "date", desc: "Date the move went through, US Eastern time" },
    { key: "type", type: "text", desc: "Trade, Waiver, Free Agent or Commissioner" },
    { key: "team_name", type: "text", desc: "Team making the move" },
    { key: "manager", type: "text", desc: "Manager's Sleeper display name" },
    { key: "action", type: "text", desc: "Added or Dropped; Received or Sent for a trade" },
    { key: "asset", type: "text", desc: "Player, Draft Pick or FAAB" },
    { key: "player", type: "text", desc: "Player name, or a description of the draft pick or FAAB that moved" },
    { key: "position", type: "text", desc: "Player's position" },
    { key: "nfl_team", type: "text", desc: "Player's NFL team today" },
    { key: "faab_bid", type: "int", desc: "Winning waiver bid, in leagues that bid for waivers" },
    { key: "traded_with", type: "text", desc: "Trades only: the other team or teams in the deal" },
    { key: "player_id", type: "id", desc: "Sleeper's player ID" },
    { key: "transaction_id", type: "id", desc: "Sleeper's ID for the move; every row of one trade shares it" },
    { key: "roster_id", type: "id", desc: "The team's number in the league" },
    { key: "user_id", type: "id", desc: "Sleeper's ID for the manager" },
    { key: "league_id", type: "id", desc: "Sleeper's ID for this league season" },
  ];

  const MOVE_TYPES = { trade: "Trade", waiver: "Waiver", free_agent: "Free Agent", commissioner: "Commissioner" };
  const easternDate = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });

  function transactionsRows(s) {
    const rows = [];
    const done = s.moves.filter((m) => m.status === "complete").sort((a, b) => (a.status_updated || a.created) - (b.status_updated || b.created));
    for (const m of done) {
      const shared = {
        season: Number(s.league.season), week: m.leg || "", date: easternDate.format(new Date(m.status_updated || m.created)),
        type: MOVE_TYPES[m.type] || m.type,
      };
      const bid = m.type === "waiver" && m.settings && m.settings.waiver_bid ? m.settings.waiver_bid : "";
      const add = (rosterId, gained, asset, label, pid) => {
        const action = m.type === "trade" ? (gained ? "Received" : "Sent") : gained ? "Added" : "Dropped";
        const me = s.team(rosterId), p = pid ? s.player(pid) : { position: "", team: "" };
        const others = m.type === "trade" ? (m.roster_ids || []).filter((r) => r !== rosterId).map((r) => s.team(r).name).join(", ") : "";
        rows.push({
          ...shared, team_name: me.name, manager: me.manager, action, asset, player: label,
          position: p.position, nfl_team: p.team, faab_bid: gained && asset === "Player" ? bid : "",
          traded_with: others, player_id: pid || "", transaction_id: m.transaction_id, roster_id: rosterId,
          user_id: me.userId, league_id: s.league.league_id,
        });
      };
      for (const [pid, rosterId] of Object.entries(m.adds || {})) add(rosterId, true, "Player", s.player(pid).name, pid);
      for (const [pid, rosterId] of Object.entries(m.drops || {})) add(rosterId, false, "Player", s.player(pid).name, pid);
      for (const pick of m.draft_picks || []) {
        const label = `${pick.season} round ${pick.round} pick (originally ${s.team(pick.roster_id).name})`;
        add(pick.owner_id, true, "Draft Pick", label);
        add(pick.previous_owner_id, false, "Draft Pick", label);
      }
      for (const cash of m.waiver_budget || []) {
        add(cash.receiver, true, "FAAB", `$${cash.amount} FAAB`);
        add(cash.sender, false, "FAAB", `$${cash.amount} FAAB`);
      }
    }
    return rows;
  }

  const DRAFT_COLUMNS = [
    { key: "season", type: "int", desc: "League season (year)" },
    { key: "round", type: "int", desc: "Draft round" },
    { key: "pick", type: "int", desc: "Overall pick number; in an auction, the order players were nominated" },
    { key: "team_name", type: "text", desc: "Team that drafted the player" },
    { key: "manager", type: "text", desc: "Manager's Sleeper display name" },
    { key: "player", type: "text", desc: "Player drafted" },
    { key: "position", type: "text", desc: "Player's position" },
    { key: "nfl_team", type: "text", desc: "Player's NFL team at the time of the draft" },
    { key: "amount", type: "int", desc: "Auction drafts only: winning bid in dollars" },
    { key: "keeper", type: "text", desc: "Yes if the player was kept from the previous season" },
    { key: "draft_type", type: "text", desc: "Snake, Auction or Linear" },
    { key: "player_id", type: "id", desc: "Sleeper's player ID" },
    { key: "roster_id", type: "id", desc: "The team's number in the league" },
    { key: "user_id", type: "id", desc: "Sleeper's ID for the manager who made the pick" },
    { key: "draft_id", type: "id", desc: "Sleeper's ID for the draft" },
    { key: "league_id", type: "id", desc: "Sleeper's ID for this league season" },
  ];

  function draftRows(s) {
    const rows = [];
    for (const d of s.drafts) {
      const type = d.type ? d.type.charAt(0).toUpperCase() + d.type.slice(1) : "";
      for (const pick of [...d.picks].sort((a, b) => a.pick_no - b.pick_no)) {
        const meta = pick.metadata || {};
        const rosterId = pick.roster_id || s.rosterOfUser(pick.picked_by);
        const me = s.team(rosterId), known = s.player(pick.player_id);
        const amount = Number(meta.amount);
        rows.push({
          season: Number(s.league.season), round: pick.round, pick: pick.pick_no, team_name: me.name, manager: me.manager,
          player: `${meta.first_name || ""} ${meta.last_name || ""}`.trim() || known.name,
          position: meta.position || known.position, nfl_team: meta.team || "",
          amount: meta.amount != null && meta.amount !== "" && !isNaN(amount) ? amount : "",
          keeper: pick.is_keeper ? "Yes" : "", draft_type: type,
          player_id: pick.player_id, roster_id: rosterId, user_id: pick.picked_by || me.userId,
          draft_id: d.draft_id, league_id: s.league.league_id,
        });
      }
    }
    return rows;
  }

  const LINEUPS_COLUMNS = [
    { key: "season", type: "int", desc: "League season (year)" },
    { key: "week", type: "int", desc: "NFL week number" },
    { key: "stage", type: "text", desc: "Regular or Playoffs" },
    { key: "team_name", type: "text", desc: "Team name" },
    { key: "manager", type: "text", desc: "Manager's Sleeper display name" },
    { key: "role", type: "text", desc: "Starter or Bench" },
    { key: "slot", type: "text", desc: "Lineup spot the player started in: QB, RB, WR, TE, FLEX, K, DEF and so on; BN for the bench" },
    { key: "player", type: "text", desc: "Player name" },
    { key: "position", type: "text", desc: "Player's position" },
    { key: "nfl_team", type: "text", desc: "Player's NFL team today (not necessarily the team he was on that week)" },
    { key: "points", type: "num", desc: "Fantasy points the player scored that week" },
    { key: "best_lineup", type: "text", desc: "Yes if the player belongs in the team's best possible lineup that week" },
    { key: "lineup_order", type: "int", desc: "Position on the roster that week: starters top to bottom, then the bench by points" },
    { key: "player_id", type: "id", desc: "Sleeper's player ID (0 is an empty lineup spot)" },
    { key: "matchup_id", type: "id", desc: "Sleeper's ID for the game that week" },
    { key: "roster_id", type: "id", desc: "The team's number in the league" },
    { key: "user_id", type: "id", desc: "Sleeper's ID for the manager" },
    { key: "league_id", type: "id", desc: "Sleeper's ID for this league season" },
  ];

  function lineupsRows(s) {
    const rows = [];
    for (const e of s.entries) {
      const me = s.team(e.rosterId);
      const starters = e.raw.starters || [], starterPoints = e.raw.starters_points || [];
      const add = (pid, role, slot, points, order) => {
        const p = s.player(pid);
        rows.push({
          season: Number(s.league.season), week: e.week, stage: e.stage, team_name: me.name, manager: me.manager,
          role, slot, player: p.name || "(empty)", position: p.position, nfl_team: p.team, points,
          best_lineup: e.bestIds.has(pid) ? "Yes" : "",
          lineup_order: order, player_id: pid, matchup_id: e.matchupId, roster_id: e.rosterId,
          user_id: me.userId, league_id: s.league.league_id,
        });
      };
      starters.forEach((pid, i) => add(pid, "Starter", SLOT_NAMES[s.slots[i]] || s.slots[i] || "", starterPoints[i] != null ? starterPoints[i] : "", i + 1));
      e.bench.forEach((p, i) => add(p.id, "Bench", "BN", p.points, starters.length + i + 1));
    }
    return rows;
  }

  const TABLES = [
    { key: "standings", title: "Standings", blurb: "One row per team: regular-season record, points, and how much the schedule and lineup choices helped or hurt.", pin: "team_name", columns: STANDINGS_COLUMNS, rows: standingsRows },
    { key: "games", title: "Games", blurb: "One row per team per week: who they played, the score and the result.", pin: "team_name", columns: GAMES_COLUMNS, rows: gamesRows },
    { key: "lineups", title: "Lineups", blurb: "One row per player per team per week: starters and bench, with points and lineup spot.", pin: "player", columns: LINEUPS_COLUMNS, rows: lineupsRows },
    { key: "transactions", title: "Transactions", blurb: "Every trade, waiver claim and free-agent move, one row per player added or dropped.", pin: "player", columns: TRANSACTIONS_COLUMNS, rows: transactionsRows },
    { key: "draft", title: "Draft", blurb: "Every draft pick: who took whom, in what round, and for how much in an auction.", pin: "player", columns: DRAFT_COLUMNS, rows: draftRows },
  ];

  /**
   * Build every table for a league.
   * opts: { leagueId, allSeasons, storage, onProgress }
   * Returns { tables: [{ key, title, blurb, pin, columns, rows }], leagues, generatedAt }.
   */
  async function exportLeague(opts) {
    const progress = opts.onProgress || (() => {});
    progress("Loading player names…");
    const [state, player] = await Promise.all([getJson("/state/nfl"), loadPlayers(opts.storage)]);

    const seasons = [];
    let leagueId = String(opts.leagueId).trim();
    while (leagueId && leagueId !== "0") {
      const season = await loadSeason(leagueId, state || {}, player, progress);
      if (!season) {
        if (seasons.length) break;
        throw new Error(`League ${leagueId} was not found. Check the league ID.`);
      }
      seasons.push(season);
      leagueId = opts.allSeasons ? season.league.previous_league_id : null;
    }

    const tables = TABLES.map((t) => ({
      key: t.key, title: t.title, blurb: t.blurb, pin: t.pin, columns: t.columns,
      rows: seasons.flatMap((s) => t.rows(s)),
    }));
    const leagues = seasons.map((s) => ({
      league_id: s.league.league_id, name: s.league.name, season: s.league.season, status: s.league.status,
    }));
    return { tables, leagues, generatedAt: new Date().toISOString() };
  }

  const LABEL_WORDS = { nfl: "NFL", id: "ID", ids: "IDs", faab: "FAAB", h2h: "H2H", pct: "%", avg: "Avg" };
  /** "points_for" -> "Points For", for headings people read. */
  function columnLabel(key) {
    return key.split("_").map((w) => LABEL_WORDS[w] || w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
  }

  /** Rows -> CSV text (with a BOM so Excel reads accents correctly). */
  function toCsv(rows, columns) {
    const cell = (value) => {
      const text = value == null ? "" : String(value);
      return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
    };
    const lines = [columns.map((c) => c.key).join(",")];
    for (const row of rows) lines.push(columns.map((c) => cell(row[c.key])).join(","));
    return "﻿" + lines.join("\r\n") + "\r\n";
  }

  /** The same result narrowed to the playoffs: tables that have a stage (Games, Lineups) keep only their playoff weeks. */
  function playoffsOnly(result) {
    const tables = result.tables.map((t) =>
      (t.columns.some((c) => c.key === "stage") ? { ...t, rows: t.rows.filter((r) => r.stage === "Playoffs") } : t));
    return { ...result, tables, playoffsOnly: true };
  }

  return { exportLeague, playoffsOnly, findLeagues, toCsv, getJson, columnLabel };
});
