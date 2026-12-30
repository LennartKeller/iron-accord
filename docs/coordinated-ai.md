# Coordinated AI (experimental)

Choose **New → Play computer** and set the opponent to **Coordinated
(experimental)**. Quick play starts with this opponent on a fresh profile.
The internal key is `coordinated`. The **Commander Wars** option
(`commanderwars`) remains available as a separate opponent.

## How it plays

- **Defend the HQ.** A visible capturer on the AI's headquarters takes priority
  over unrelated captures and attacks. The planner also values breaking an
  ongoing capture of a friendly factory or town.
- **Make room for infantry.** When a unit can reach an enemy HQ or production
  site, try to capture it. A friendly unit in the way may move to a nearby
  tile if it has no immediate shot and the threat estimate finds a safe exit.
  The AI keeps existing capture progress and checks the rules again before
  moving in.
- **Concentrate fire.** Compare ordered attacks on one visible enemy, updating
  projected HP after each hit. Two to four units can take part. Each fires
  once and ends on a distinct tile. A later attacker can use a tile that an
  earlier participant has vacated. A single shot can also protect a capture
  objective, clear a defender or finish a previous attack.
- **Exploit an opening.** Once the defender falls, immediately check whether
  an unspent unit can start a capture. The actual board determines the
  follow-up, including after an ambush or unexpectedly low damage.
- **Adjust the first purchase.** With at least six units, check for missing
  anti-air cover against visible air threats and the ability to capture.
  Larger armies prioritise heavy armour, artillery and rockets. At 18 units,
  consider aircraft to bypass queues at bridges and mountain passes. These
  preferences apply to the first ordinary purchase of the turn, subject to
  the usual price, terrain, site and danger checks. NormalAi handles the
  rest of the budget and ordinary orders.

The planner scores the target and the value of the property at stake against
counterfire and estimated retaliation. It requires a forecast kill with
positive overall value and checks that every remaining part of the sequence
would still be worth taking. An equally safe solo kill saves the other units
for later. The risk estimate considers visible enemies and known buildings,
including movement through positions likely to be vacated. It cannot predict
the full opposing turn.

## Execution and limits

The planner issues one order at a time. After each shot it recalculates from
actual HP and occupancy. If an attack is interrupted or loses its objective,
the group disbands. A failed target can be excluded for the rest of the turn.
The saved state keeps the objective, actor, destination, search budget,
production history and random state. Reloading rebuilds the forecasts.

Planning uses apparent occupancy. Hidden units and undiscovered structures
are excluded from scoring. The game resolves actual collisions at execution.
Both the browser and the simulation use `selectOrder` for production.
A refused purchase restores the production queue and skips that site for the
turn without identifying its occupant. The loop stops on a repeated refusal
at the same site or after 16 attempts.

Each offensive search considers at most six objectives, eight participants
per objective and three final positions per participant. It keeps up to
twelve sequences at each depth, evaluates up to 2,000 extensions and makes
up to 12,000 forecasts. The agent reserves continuation capacity within a
limit of twelve searches per turn. These budgets make seeded runs
reproducible across machines. Large positions can still take time to plan.

## Match comparison

The comparison uses every one of the 121 maps in the submodule's
`maps/2_player` directory. Each policy plays the same NormalAi opponent from
both seats with fog off and ordinary fog on. Each seed gives 484 matches per
policy. The earlier policy uses the coordinated wrapper and planner from
`5c7b281` with the shared purchase rejection handler. Both sides use the same
engine fixes. The comparison isolates the changes to offensive planning,
capture priorities and reinforcements.

A win earns one point and a draw earns half a point. Games without a winner
after 60 days or 6,000 orders count as draws. Orders include turn changes.
The limit columns show how often the simulations reached each cap.

| Seed | Policy | Wins | Losses | Draws | Score | Orders | Day limit | Order limit |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | Earlier | 176 | 201 | 107 | 47.4% | 917,824 | 95 | 12 |
| 1 | Revised | 218 | 168 | 98 | 55.2% | 819,868 | 92 | 6 |
| 40765 | Earlier | 181 | 201 | 102 | 47.9% | 907,208 | 90 | 12 |
| 40765 | Revised | 226 | 163 | 95 | 56.5% | 803,508 | 90 | 5 |
| Both | Earlier | 357 | 402 | 209 | 47.7% | 1,825,032 | 185 | 24 |
| Both | Revised | 444 | 331 | 193 | 55.8% | 1,623,376 | 182 | 11 |

Across both seeds the revised policy scored better on 67 maps, worse on
33 and the same on 21. It averaged 1,677 orders per game, down from 1,885.
No orders submitted to the engine were rejected. The score rose from 47.1%
to 57.0% with fog off and from 48.2% to 54.6% with ordinary fog. Some maps
had already been used in smaller experiments. On the other 64 boards the
score rose from 47.8% to 54.6%.

The [map-by-map results](coordinated-ai-maps.csv) include a row for each of
the 121 boards and 24 additional rows for the separate check. Filter on the
seeds to keep the groups apart. Sort by `score_change_points` to find gains
and regressions. The change is the revised policy's total points minus the
earlier policy's points across the listed games.

**Where it still struggles.** Draws with fog off increased from 102 to 108.
On Squash Island the revised policy won three of eight games, the same as
before, and reached the day limit twice. A separate 24-map check at seed
73041 regressed from 35 wins, 36 losses and 25 draws to 31 wins, 37 losses
and 28 draws. The comparisons cover one opponent and two visibility
settings. They cannot establish performance against humans, under Shroud or
on team maps. The AI still makes local decisions about congestion and
captures.

## Reproducing a run

The benchmark runs two mirror checks first. Each must score 0.500. A full
series can take several hours on one CPU. Set `MAPS_FILE` to a JSON list of
relative map paths and omit `MAPS=standard` for a smaller selection.

```sh
MAPS=standard ONLY=coordinated SEED=1 node tools/bench-normalai.ts
MAPS=standard ONLY=coordinated SEED=40765 node tools/bench-normalai.ts
node tools/probe-cw-stalemate.ts --map 'Squash Island' --agents coordinated,commanderwars --days 60 --steps 6000 --seed 1 --output /tmp/coordinated.json
node tools/probe-cw-stalemate.ts --map Agitated --seed 3 --days 60 --steps 20000 --output /tmp/agitated.json
```

The Agitated run exercises a submerged blocker at a harbour. The earlier
simulation spent 18,833 attempts on rejected actions. The shared recovery
logic reaches victory on day 40 in 2,158 orders with zero rejected orders.

See [the coordinated tests](../test/coordinated-ai.test.ts) for tactical
fixtures and [the production tests](../test/production-visibility.test.ts)
for hidden blockers, retry behaviour and save restoration.
