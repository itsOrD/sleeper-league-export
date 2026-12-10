# Sleeper League Export

Download a Sleeper fantasy football league's results as a spreadsheet (CSV): every team, every week, with scores, win/loss and starting lineups. It runs in your browser, so there is nothing to install, and it works at any point in the season or after it.

**Open the tool: https://itsord.github.io/sleeper-league-export/**

## How to use it

1. Open the link above on a phone or computer.
2. Type your Sleeper username (or paste a league ID) and press **Find**. Pick the league if you are in more than one.
3. Choose what you want and press **Get results**, then **Download CSV**.
4. Open the file in Excel, Numbers or Google Sheets.

Sleeper gives a league a new ID every season, so searching by username is the easy way to find this year's league. The page remembers what you typed last time.

### Options

| Option | What it does |
| --- | --- |
| Whole season so far | Regular season and playoffs, up to the current week |
| Playoffs only | Just the playoff weeks |
| One row per team per week | One line per team, with its starters listed in a single cell |
| One row per starting player | One line per starter, with that player's points |
| Add player names | Adds names next to Sleeper's player ID numbers |
| Include every earlier season | Follows the league back through all its past seasons |

## This season's results

[`data/danica-bowl-2026.csv`](data/danica-bowl-2026.csv) is the Danica Bowl 2026 season as of December 10, 2026: weeks 1 to 13 are final, and week 14 had not been played yet, so its scores are 0 and its outcome is blank. For anything newer, use the tool; it always pulls live from Sleeper.

## What is in the file

| Column | Meaning |
| --- | --- |
| `season`, `league_id`, `league_name` | Which league and year |
| `week` | NFL week number |
| `stage` | `regular` or `playoffs` |
| `playoff_round`, `bracket`, `game` | Playoff weeks only: round number, `winners` or `losers` bracket, and a label such as `Championship` or `3rd Place Game` |
| `matchup_id` | Sleeper's ID for the game that week; the two teams in a game share it |
| `display_name`, `team_name` | Manager's Sleeper name and team name |
| `user_id`, `roster_id` | Sleeper's ID for the manager, and the team's number in the league (1 to 12) |
| `points_for`, `points_against` | The team's score and its opponent's |
| `outcome` | `W`, `L` or `T`; `BYE` for a playoff bye; `NO GAME` once a team's playoff bracket is finished; blank while a week is still being played |
| `league_median`, `median_outcome` | For leagues that play an extra game against the league median: that week's median and the `W` or `L` against it |
| `opponent_display_name`, `opponent_team_name`, `opponent_roster_id` | Who they played |
| `starter_ids`, `starter_points` | Sleeper player IDs of the starters and their points, in lineup order, separated by `\|` |
| `starter_names` | With "Add player names": name, position and team for each starter |

With "One row per starting player", the last columns are `starter_slot`, `starter_id`, `starter_name` and `starter_points` instead.

## Good to know

- **Excel and long IDs.** `league_id` and `user_id` are 18 or more digits, and Excel rounds numbers that long. If you need them exact, import the file (Data > From Text/CSV) and set those columns to Text.
- **Player teams are current.** Player names show the team a player is on today, not the team he was on in the week he played.
- **Empty lineup slots** show as player ID `0`.
- **Win/loss is decided on points.** Totals match Sleeper's standings, including the extra median game.

## Running it yourself

The page is two static files (`index.html` and `sleeper-export.js`) with no build step. There is also a command-line version for Node 18 or newer:

```
node cli.js LEAGUE_ID [-o file.csv] [--playoffs-only] [--by-starter] [--player-names] [--all-seasons]
```

Data comes from [Sleeper's public API](https://docs.sleeper.com/), which needs no login.
