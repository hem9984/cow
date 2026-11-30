# COW — Call of War clone

Browser-based, real-time (slow-tick) WW2 grand strategy game inspired by Call of War.

## Stack
- Vite + TypeScript, vanilla (no framework yet). Rendering on a 2D canvas.
- `npm run dev` to run, `npm run build` to type-check and build.

## Core game concepts to build toward
- Province-based world map; provinces have owner, resources, buildings, morale.
- Resources: food, goods, metal, oil, rare materials, manpower, money.
- Units move in real time between provinces; armies are stacks of units.
- Combat resolves over time using unit stats (attack/defense vs. unit classes, HP, speed, range).
- Research tree unlocks unit types and upgrades.
- AI nations, later multiplayer.
