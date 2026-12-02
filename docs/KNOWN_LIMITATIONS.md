# Known limitations

- **Earth mode** uses real continents but procedurally generated nations, names and cities; the map does not wrap
  at the dateline and Antarctica is omitted. Random geography is fully procedural.
- **Earth 1939** borders are modern 1:110m country outlines regrouped into 1939 powers with straight-line cuts;
  small states can be one or two provinces, Cuba is missing, and coastlines near the 110m polygons' edges can
  put a province in a neighbour's hands. It starts at peace rather than on 1 September 1939.
- **Balance is prototype-level.** Numbers follow the spec's seeds and pass the acceptance matchups, but have only
  been tuned through AI-vs-AI simulation, not human playtesting.
- **Canals** are not generated; ships move only through sea zones. Straits exist for land crossings only.
- **Persistence is file-based** (snapshot + JSONL log per match on one server). There is no database,
  horizontal scaling or cross-server match routing; authentication is a per-match bearer token, not accounts.
- **Moderation** is minimal: players can report others (`report` command, admin endpoint), chat is rate limited;
  there is no mute/ban tooling.
- **Last-known enemy markers** are kept client-side, so they reset when the page is reloaded (the server-side
  explored map and fog do persist).
- **World-sized matches** are heavy for low-end phones to render; zoomed-out clustering and layer dimming help,
  but a WebGL renderer would scale better.
- The patrol radius is configurable through the command API but the UI always uses the default radius.
- Load figures were measured on a single container; real network latency and bandwidth compression
  (permessage-deflate is enabled) are not included in the in-process numbers.
