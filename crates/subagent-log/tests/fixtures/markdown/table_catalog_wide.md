## 1. Inventory

About 1,150 scenarios from 43 provider objects, found by classpath scan (`ScenarioRegistry.findProviders`).

| Provider (suite) | Count | Families or names |
|---|---|---|
| `FightScenarios` (+ HardCourses, OverwhelmCourses, LayoutCourses, MobCourses, WitherCourses files) | ~297 (~260 courses + ~37 control/twins) | all under fight/: zombie 26, wither 21 (incl. wither/endure/* 10), skeleton 16, indoor 12, creeper 11, trouble 10, walkway 9, traverse 8, standoff 8, survive 7, crowd 7, stance 6, tunnel 6, cheat 6, gather 6, tnt 5, mixed 5, lowRoom 5, flawless 5, enderman 5, spider 4, short 4, overwhelm 4, lethal 4, climb 4, harvest 3, trap 3, immortal 3, glass 3, drowned 3, bridge 3, vindicator 4, plus 25 one- or two-course mob families (husk, stray, bogged, evoker, vex, shulker, ghast ...) |
| `TerrainFights` | 3 | fight/dungeon/* (same fight/ family, different provider) |
| `HandsScenarios` (file HandsCourses.kt) | 12 | combat/bow/*, combat/shield/* |
| `WaterScenarios` (+ WaterFrontierScenarios.kt, no object of its own) | 93 | ~30 families: skyPlunge/h368film, overhangDescent/t1h12 ... |
