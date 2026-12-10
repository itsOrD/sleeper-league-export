# Sleeper League Export

Browse a Sleeper fantasy football league's results and take them to a spreadsheet: standings, every game, every lineup, every transaction and the draft. It runs in your browser, so there is nothing to install, and it works at any point in the season or after it.

**Open the tool: https://itsord.github.io/sleeper-league-export/**

## How to use it

1. Open the link above on a phone or computer.
2. Type your Sleeper username (or paste a league ID) and press **Find**. Pick the league if you are in more than one.
3. Look around in the page. The tabs switch tables, tapping a column heading sorts by it, and the boxes above the table filter by week, team, position and so on, or search for anything.
4. Take it with you:
   - **Open in Sheets or another app** (phones) hands the spreadsheet straight to Google Sheets, Excel or Numbers.
   - **Download spreadsheet** saves one Excel file with every table.
   - **Download this table** saves just the table on screen, as filtered and sorted, as an Excel file.
   - **Copy this table** copies what is on screen, ready to paste into a sheet.
   - **CSV** saves what is on screen as a plain CSV.

Sleeper gives a league a new ID every season, so searching by username is the easy way to find this year's league. The page remembers your league, and the address it shows can be bookmarked or shared.

Tick **Playoffs only** to narrow Games and Lineups to the playoff weeks, on screen and in every download. Tick **Include earlier seasons** to follow the league back through its whole history, and **Show all columns** to see Sleeper's ID numbers and other detail columns.

A link can open straight to a season's playoffs: add `&playoffs=1` to the address, as in `?league=LEAGUE_ID&playoffs=1`.

### Getting it into Google Sheets

- **On a phone:** tap *Open in Sheets or another app* and pick Sheets.
- **On a computer:** download the spreadsheet, then in Google Sheets choose File, Import, Upload and drop the file in.
- **Just one table:** press *Copy this table*, open [a new Google Sheet](https://sheets.new) and paste.

## What you get

| Table | One row per | What it has |
| --- | --- | --- |
| Standings | Team | Record, playoff seed, final finish, points for and against, high and low scores, head-to-head and median records, all-play record, expected wins and luck, best possible points, lineup efficiency, bench points |
| Games | Team per week | Opponent, score, margin, win or loss, result against the league median, weekly rank, all-play record, running record, bench points, best possible points, playoff round and bracket |
| Lineups | Player per team per week | Starter or bench, lineup spot (QB, RB, FLEX and so on), position, NFL team, points, and whether he belonged in the best possible lineup |
| Transactions | Player added or dropped | Week, date, trade / waiver / free agent, team, winning waiver bid, and who a trade was with |
| Draft | Pick | Round, pick number, team, player, position, NFL team at the time, auction price |

The spreadsheet has one sheet per table plus:

- an **Overview** sheet with the league, the champion and links to every other sheet;
- a **Columns** sheet explaining every column;
- on each sheet, a header row and first column that stay put while you scroll, filter arrows on every heading, banded rows, and wins and losses shaded green and red.

Hover over a column heading in the page to see what it means.

### How the numbers are worked out

- **Outcome** is `W`, `L` or `T`, decided on points; `BYE` for a playoff bye; `NO GAME` once a team's playoff bracket is finished; blank while a week is still being played.
- **Record** counts the extra game against the league median in leagues that play one, so it matches Sleeper's standings. Head-to-head and median records are also shown separately.
- **Weekly rank and all-play** compare a team's score with every other team's that week. **Expected wins** is the head-to-head record an average schedule would have given those scores, and **luck** is actual wins minus expected wins.
- **Best possible points** is the highest-scoring legal lineup from everyone on the roster that week. Season totals match Sleeper's own "max points".
- **Playoff seed** follows the regular-season standings among the teams in the bracket. It is left blank for leagues with divisions, where the standings alone do not decide it.
- **Final place** comes from the placement games, including the consolation or toilet-bowl bracket.
- Standings, rank, all-play and running record cover the regular season only.

## This season's results

For the Danica Bowl 2026 season as of December 10, 2026 (weeks 1 to 13 final, week 14 not yet played):

- [`data/danica-bowl-2026.xlsx`](data/danica-bowl-2026.xlsx): the full spreadsheet, every table.
- [`data/danica-bowl-2026.csv`](data/danica-bowl-2026.csv): the Games table as a CSV.

For anything newer, use the tool; it always pulls live from Sleeper.

## Good to know

- **Long ID numbers.** `league_id`, `user_id` and `transaction_id` are 18 or more digits. Both Excel downloads (the full spreadsheet and *Download this table*) store them as text, so they stay exact and are never shown as exponents. A CSV cannot do that: Excel and Google Sheets round numbers that long when they open one, so use the Excel downloads, or import those columns as text.
- **Player teams are current.** Lineups and Transactions show the NFL team a player is on today, not the one he was on that week. The Draft table shows his team at the time of the draft.
- **Empty lineup spots** show as `(empty)` with player ID `0`.
- **Only completed transactions** are listed; failed waiver claims are left out.
- **CSV headings** are the plain names (`points_for`); the page and the spreadsheet show the same columns with friendlier headings (Points For). The Columns sheet lists both.

## Running it yourself

The page is static files with no build step and no dependencies: `index.html`, `styles.css`, `app.js`, `sleeper-export.js` (pulls the data) and `workbook.js` (writes the Excel file).

There is also a command-line version for Node 20 or newer. It writes one CSV per table and the spreadsheet into a folder:

```
node cli.js LEAGUE_ID [-o folder] [--all-seasons] [--playoffs-only]
```

Data comes from [Sleeper's public API](https://docs.sleeper.com/), which needs no login. Nothing is stored or sent anywhere else.
