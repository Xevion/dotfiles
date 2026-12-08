## Catalog audit: naming, structure and discoverability

**How I built this.** Everything below comes from reading the source and the run store. I did not run the catalog build: `tool results scenarios` calls `prepareLaunch`, which goes through the build system, and the build was off limits. So the inventory is assembled from `scenario.end` records in every suite run since 2026-12-03:

- non-fight names come from full run 14152 (1060 courses, 12-04) plus later filtered runs;
- fight names come from run 16173 (`fight/*`, 12-07) plus the extra courses seen in runs 16197 and 16231.

Counts are accurate to within a few courses. A course deleted after 12-04 could still be in my list. My scratch tables are at `/tmp/scratch/395701408521/` (`byname.json` has every name with provider, last status and last run).

---

## 1. Inventory

About 1,150 scenarios from 43 provider objects, found by classpath scan (`ScenarioRegistry.findProviders`).

| Provider (suite) | Count | Families or names |
|---|---|---|
| `CombatProvider` (client_suite) | 212 | `fight/*` by mob family: zombie, skeleton, spider, creeper, enderman, blaze, ghast, wither, plus 40 one-off bosses |
| `MovementProvider` (client_suite) | 98 | `move/walk`, `move/sprint`, `move/jump`, `move/swim`, `move/climb`, `move/elytra`, `move/boat`, `move/minecart` and their `-slow` variants |
| `BuildProvider` (client_suite) | 301 | `build/*`: bridges, towers, walls, staircases, farms, redstone clocks, piston doors, plus the 120 generated `build/blueprint-NNN` entries |
| `MiscProvider` (server_suite) | 17 | one-offs |
| `LegacyProvider` (client_suite) | 422 | everything left over from the old naming scheme, mostly `old/*` |

Total: 1,050 in client_suite, 100 in server_suite.
