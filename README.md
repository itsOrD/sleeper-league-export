# Sleeper League Export

Browse a Sleeper fantasy football league's results and download them as a spreadsheet: every team, every week, with scores, win/loss and starting lineups. It runs in your browser, so there is nothing to install, and it works at any point in the season or after it.

**Open the tool: https://itsord.github.io/sleeper-league-export/**

## How to use it

1. Open the link above on a phone or computer.
2. Type your Sleeper username (or paste a league ID) and press **Find**. Pick the league if you are in more than one.
3. Browse the results right in the page: switch tables with the tabs, tap a column heading to sort, and narrow things down with the week, team and search boxes.
4. Press **Download this table (CSV)** to take what you are looking at to Excel, Numbers or Google Sheets.

Sleeper gives a league a new ID every season, so searching by username is the easy way to find this year's league. The page remembers your league, and the address it shows can be bookmarked or shared.

Tick **Include earlier seasons** to follow the league back through its history, and **Show all columns** to see Sleeper's ID numbers and other detail columns.

## Tables

| Table | What it has |
| --- | --- |
| Games | One row per team per week: opponent, score, win or loss, and the result against the league median where the league uses it |
| Lineups | One row per starting player per team per week, with that player's points |

## This season's results

[`data/danica-bowl-2026.csv`](data/danica-bowl-2026.csv) is the Danica Bowl 2026 season as of December 10, 2026: weeks 1 to 13 are final, and week 14 had not been played yet. For anything newer, use the tool; it always pulls live from Sleeper.

## Good to know

- **Excel and long IDs.** `league_id` and `user_id` are 18 or more digits, and Excel rounds numbers that long. If you need them exact, import the file (Data > From Text/CSV) and set those columns to Text.
- **Player teams are current.** Player names show the team a player is on today, not the team he was on in the week he played.
- **Empty lineup slots** show as player ID `0`.
- **Win/loss is decided on points.** Totals match Sleeper's standings, including the extra median game.

## Running it yourself

The page is static files (`index.html`, `styles.css`, `app.js`, `sleeper-export.js`) with no build step. There is also a command-line version for Node 18 or newer, which writes one CSV per table into a folder:

```
node cli.js LEAGUE_ID [-o folder] [--all-seasons]
```

Data comes from [Sleeper's public API](https://docs.sleeper.com/), which needs no login.
