# LinkEarth

A small-world network over the towns of Italy. Written in C in 2009 by Paolo Cittadini and
Ciro Arcadio for the Algorithms and Data Structures lab at Università Federico II.

The program loads about 20,500 places with their coordinates (`maps/cities.lc`) into a balanced
binary tree, turns one level of the tree into a graph, adds local links, long-distance links and
hubs, and searches for a route between two towns. The original report is in `docs/p3gr38.pdf`.

## Terminal program (C)

```bash
bash automake.sh start
```

```bash
./linkEarth
```

## Map in the browser

`web/` holds a browser version that draws the towns as a map, animates the search and charts how
long-distance links shorten the average trip. It needs no build step or server: open
`web/index.html` in a browser.

- `web/core.js` is a JavaScript port of the graph code in `Graph/`, plus a nearest-towns option
  for local links and a shortest-distance (Dijkstra) route next to the original fewest-hops search.
- `web/app.js` draws the map and handles the controls.
- `web/cities.js` is generated from `maps/cities.lc`:

```bash
python3 web/build-data.py
```
