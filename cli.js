#!/usr/bin/env node
// Command-line version of the export, for anyone who prefers a terminal. Needs Node 18+.
//   node cli.js LEAGUE_ID [-o file.csv] [--playoffs-only] [--by-starter] [--player-names] [--all-seasons]
const fs = require("fs");
const { exportLeague, toCsv } = require("./sleeper-export.js");

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const outIndex = args.indexOf("-o");
const leagueId = args.find((a, i) => /^\d+$/.test(a) && args[i - 1] !== "-o");
if (!leagueId) {
  console.error("Usage: node cli.js LEAGUE_ID [-o file.csv] [--playoffs-only] [--by-starter] [--player-names] [--all-seasons]");
  process.exit(1);
}

exportLeague({
  leagueId,
  playoffsOnly: flag("--playoffs-only"),
  byStarter: flag("--by-starter"),
  playerNames: flag("--player-names"),
  allSeasons: flag("--all-seasons"),
  onProgress: (message) => console.error(message),
}).then(({ rows, columns }) => {
  if (!rows.length) {
    console.error("Nothing to export yet (those games have not been played).");
    process.exit(1);
  }
  const output = outIndex >= 0 ? args[outIndex + 1] : `sleeper_${leagueId}.csv`;
  fs.writeFileSync(output, toCsv(rows, columns));
  console.error(`Wrote ${rows.length} rows to ${output}`);
}).catch((err) => {
  console.error(err.message);
  process.exit(1);
});
