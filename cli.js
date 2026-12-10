#!/usr/bin/env node
// Command-line version of the export, for anyone who prefers a terminal. Needs Node 18+.
//   node cli.js LEAGUE_ID [-o folder] [--all-seasons] [--playoffs-only]
// Writes one CSV per table (games.csv, lineups.csv, ...) and the Excel workbook into the folder.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { exportLeague, playoffsOnly, toCsv } = require("./sleeper-export.js");
const { buildWorkbook } = require("./workbook.js");

const args = process.argv.slice(2);
const outIndex = args.indexOf("-o");
const leagueId = args.find((a, i) => /^\d+$/.test(a) && args[i - 1] !== "-o");
if (!leagueId) {
  console.error("Usage: node cli.js LEAGUE_ID [-o folder] [--all-seasons] [--playoffs-only]");
  process.exit(1);
}

// Keeps Sleeper's player list in the temp folder so it is fetched at most once a day.
const cacheFile = path.join(os.tmpdir(), "sleeper-export-cache.json");
const storage = {
  getItem: () => { try { return fs.readFileSync(cacheFile, "utf8"); } catch (err) { return null; } },
  setItem: (key, value) => fs.writeFileSync(cacheFile, value),
};

exportLeague({
  leagueId,
  allSeasons: args.includes("--all-seasons"),
  storage,
  onProgress: (message) => console.error(message),
}).then(async (result) => {
  const data = args.includes("--playoffs-only") ? playoffsOnly(result) : result;
  const { tables } = data;
  const folder = outIndex >= 0 ? args[outIndex + 1] : `sleeper_${leagueId}`;
  fs.mkdirSync(folder, { recursive: true });
  for (const table of tables) {
    if (!table.rows.length) continue;
    const file = path.join(folder, `${table.key}.csv`);
    fs.writeFileSync(file, toCsv(table.rows, table.columns));
    console.error(`Wrote ${table.rows.length} rows to ${file}`);
  }
  const workbook = path.join(folder, "league.xlsx");
  fs.writeFileSync(workbook, Buffer.from(await buildWorkbook(data)));
  console.error(`Wrote ${workbook}`);
}).catch((err) => {
  console.error(err.message);
  process.exit(1);
});
