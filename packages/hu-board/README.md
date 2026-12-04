# Karajan HU Board

A web dashboard that visualizes all HU (User Story) stories managed by Karajan Code. Reads from `~/.karajan/hu-stories/` and `~/.karajan/sessions/`, groups by project, and provides a read-only kanban board with quality metrics and session timelines.

## Quick Start

### Without Docker

```bash
cd packages/hu-board
npm install
npm start
# Open http://localhost:4000
```

### With Docker

```bash
cd packages/hu-board
docker compose up -d
# Open http://localhost:4000
```

### Development (auto-reload)

```bash
npm run dev
```

## Configuration

| Variable | Default | Description |
|----------|---------|-------------|
| `PORT` | `4000` | Server port (auto-detects next available if busy) |
| `KJ_HOME` | `~/.karajan` | Path to Karajan data directory |
| `HU_BOARD_ALLOWED_HOSTS` | empty | Extra host names the board answers to, comma separated. By default: localhost, `*.localhost`, loopback, the address reached, the bind host, the machine name and, for tailnet peers, `*.ts.net`. Needed behind a proxy (`tailscale serve`), a LAN DNS alias or a Docker port mapping reached by the host's IP |

You can also use `--port` flag:

```bash
node src/server.js --port 5000
```

## Rooms

Rooms (seeing who else works on the same GitHub repository) are **off by default**. At start the board logs one line saying so, and no GitHub credential leaves the machine: it reads no `gh` token and calls no remote service.

They turn on only for the board process you start with `KJ_ROOM=on` (any case; any other value keeps them off) **and** `KJ_ROOM_REPOS=owner/name,owner/name`. No project file can turn them on. Turned on, for each listed repository the board sends the output of `gh auth token` to the `roomJoin` Cloud Function of the karajan-code Firebase project (europe-west1), which answers with a Firebase token for that room. Repositories not listed get nothing; with `KJ_ROOM=on` and no `KJ_ROOM_REPOS`, nothing is sent and the log says why.

The rooms are closed server-side (`roomJoin` answers 410) until they get a sign-in that never forwards a user's GitHub token.

## Architecture

- **Backend**: Node.js + Express serving REST API + static files
- **Frontend**: Vanilla JS single-page app with hash-based routing
- **Database**: SQLite (via `better-sqlite3`) at `$KJ_HOME/hu-board.db`
- **Sync**: Chokidar watches JSON files and syncs to SQLite in real-time

The SQLite database is a read index over the JSON source files. If deleted, it rebuilds automatically on next startup.

## API Endpoints

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/dashboard` | Global statistics |
| GET | `/api/projects` | List all projects with counts |
| GET | `/api/projects/:id` | Project detail |
| GET | `/api/projects/:id/stories` | Stories for a project |
| GET | `/api/stories/:id` | Story detail with quality, AC, context requests |
| GET | `/api/projects/:id/sessions` | Sessions for a project |
| GET | `/api/sessions` | All sessions |
| GET | `/api/sessions/:id` | Session detail with timeline |

## Views

1. **Dashboard** - Global stats cards + project overview grid
2. **Board** - Kanban columns (Pending / Needs Context / Certified / Done)
3. **Sessions** - Timeline of Karajan pipeline sessions with stages and duration
