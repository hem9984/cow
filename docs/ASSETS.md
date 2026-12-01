# Asset manifest

All visual and audio assets are original and generated in code at runtime. No third-party art, fonts or sounds
are bundled. Placeholder status: none — these are the shipping assets.

| Asset | Class | Levels | Source | License | Fallback |
| ----- | ----- | ------ | ------ | ------- | -------- |
| Unit silhouettes (soldier, truck, light/medium/heavy tank, casemate, towed gun, rocket launcher, AA gun, SP gun, fighter, jet, bomber, heavy bomber, small ship, warship, capital ship, carrier, submarine, cargo ship) | all units, mapped in `src/client/render/sprites.ts` (`SILHOUETTE_OF`) | shared across levels | procedural canvas paths, `sprites.ts` | project-original (repository licence) | NATO-style symbol (`drawSymbol` in `renderer.ts`) used when zoomed out |
| NATO-style unit symbols | infantry, armour, support, air, naval, embarked | all | `renderer.ts` `drawSymbol` | project-original | — |
| Building symbols (B, T, O, A, S, ✈, ⚓, I, ≡, ▲, ■, ⊕, ✶, R, ◎, P) with level pips and damage outline | buildings | 1–5 pips | `data/buildings.ts` `symbol`, `renderer.ts` `drawBuildingChip` | project-original; glyphs from system fonts | letter code |
| Terrain glyphs (mountains, hills, forest, desert, tundra, marsh) | map | — | `renderer.ts` `drawGlyph` | project-original | terrain colour |
| Combat effects (muzzle flashes, artillery arcs, flak bursts, attack runs, explosions, capture ring) | effects | — | `renderer.ts` `drawParticles` | project-original | static markers (reduce-motion) |
| Sound effects (gunfire, artillery, flak, explosion, aircraft, UI click) | audio | — | WebAudio synthesis, `src/client/sound.ts` | project-original | silent |
| World land polygons (Earth map mode) | map data | — | Natural Earth 1:110m via the `world-atlas` npm package | Natural Earth: public domain; world-atlas: ISC | random geography |
| Favicon star | UI | — | inline SVG in `index.html` | project-original | — |
| Emoji icons in menus and resources | UI | — | the device's system emoji font | platform font | text labels shown alongside |

Scale and orientation: silhouettes are drawn in a 20×12 unit box facing right (aircraft top-down, nose right)
and scaled to the marker box.
