# minetest-orchestrator

Node.js service that runs Plextoria's game worlds. It starts and stops a separate Minetest server for each world and exposes an HTTP API that the website uses to control them.

> **Status:** Plextoria's servers are offline. This code is published for reference and is not actively maintained. It was written for one specific server, so expect to change paths and constants before it runs anywhere else.

## What it does

- Creates world folders and links in the mods every world needs
- Gives each world a free port (30001 to 30999) and a virtual IP (`192.168.0.2` to `192.168.0.254`)
- Registers each world with [minetest-wasm-proxy](https://github.com/CarbonDiox/minetest-wasm-proxy) so browsers can connect
- Merges the global `minetest.conf` with each world's own settings at startup
- Downloads creator-uploaded mods from the website and installs them in the right world
- Installs games from ContentDB or an allowlisted GitHub URL
- Downloads player skins from the website into the `plextoria_core` mod
- Saves running servers to `state.json`, and reconnects to any still running after a restart

## Requirements

- Linux with the Minetest 5.4.1 server at `/usr/lib/minetest/minetestserver`
- Node.js 14.14 or newer
- `curl`
- [minetest-wasm-proxy](https://github.com/CarbonDiox/minetest-wasm-proxy) running on the same machine
- [plextoria-core](https://github.com/CarbonDiox/plextoria-core) installed as `plextoria_core` in the Minetest mods folder
- The [Plextoria website](https://github.com/CarbonDiox/plextoria), which provides mods and skins

## Setup

Configuration is a set of constants in `index.js`. Review these before running it:

| Constant | Purpose |
|----------|---------|
| `SECRET` | Required in the `x-orchestrator-secret` header of every API request |
| `INTERNAL_SECRET` | Sent to the website's internal API. Must match its `INTERNAL_API_SECRET` |
| `HOST`, `PORT` | API listen address. Defaults to `0.0.0.0:8890` |
| `WEB_BASE` | Website URL |
| `MANAGE_URL` | Proxy management API |
| `WORLDS_DIR`, `GAMES_DIR`, `MOD_TEXTURES_DIR` | Minetest data folders |
| `STATE_FILE`, `LOGS_DIR`, `GAME_MAP_FILE` | Orchestrator data |

`createWorld()`, `generateRuntimeConf()`, `startServer()` and `installGame()` also contain hardcoded paths.

> **Generate your own secrets.** The values in this repo are public and must not be reused. Also restrict port 8890 with a firewall so that only your web server can reach it.

Then create the logs folder at your `LOGS_DIR` path and start it:

```bash
npm install
mkdir -p logs
node index.js
```

## API

Every request needs the `x-orchestrator-secret` header.

| Request | What it does |
|---------|--------------|
| `POST /start?gameId=X` | Start a world. Optional `cdbPackage=author/name` picks the game; the default is Minetest Game |
| `POST /stop?gameId=X` | Stop a world |
| `POST /restart?gameId=X` | Restart a world with its existing game and wait until it is ready |
| `GET /status` | List running worlds |
| `GET /world/config/get?gameId=X` | Read a world's settings |
| `POST /world/config/set?gameId=X` | Update a world's settings (JSON body) |
| `POST /skin` | Download a player's skin. Body: `{ "userId", "username" }` |
| `POST /install-game` | Install a game. Body: `{ "cdbPackage", "customDownloadUrl" }`, where the URL is optional |

`/start` and `/restart` return the connection details:

```json
{ "gameId": "X", "vip": "192.168.0.2", "port": 30001 }
```

Settings accepted by `/world/config/set`: `creativeMode`, `pvp`, `damage`, `fallDamage`, `timeSpeed`, `maxUsers`, `defaultPrivs`, `visitorInteract`, `mapgen` (`FLAT` or `TERRAIN`) and `worldCreator`. Restart the world to apply changes. Minetest locks the map generator the first time a world starts, so set `mapgen` before then.

## World files

| File | Contents |
|------|----------|
| `world.mt` | Game, map generator, creative mode, PvP and damage |
| `world_overrides.conf` | Per-world settings such as time speed and player limit |
| `world_runtime.conf` | Merged config, regenerated on every start. Do not edit |

## Related repos

- [plextoria](https://github.com/CarbonDiox/plextoria): website and API
- [minetest-wasm-proxy](https://github.com/CarbonDiox/minetest-wasm-proxy): connects browsers to game servers
- [minetest-wasm-build](https://github.com/CarbonDiox/minetest-wasm-build): browser launcher
- [plextoria-core](https://github.com/CarbonDiox/plextoria-core): Lua mod loaded in every world
