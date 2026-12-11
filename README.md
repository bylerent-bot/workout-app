# Bar Fight

A mobile training app with workout logging, coaching and a friends leaderboard. The Fight Night design puts the next workout first on a bright white interface with one red for actions, green for done and gold for first place.

## Preview

```sh
python3 scripts/preview.py
```

Open http://127.0.0.1:8765 on this computer. The preview serves only application assets. It does not expose private coaching files. Service worker registration is disabled on localhost so development changes appear on refresh.

A fresh local preview is not connected to production. Test logs stay in that browser unless an account is explicitly connected. The bundled session file contains the December legs/push/full-body/pull routine. Each of three weeks has four workouts with distinct session IDs so logs remain separate. Historical summer definitions are retained in data/sessions-summer-2026.json.

## Structure

- `index.html`: application shell and navigation containers.
- `app.js`: rendering, workout state and existing service integration.
- `styles.css`: current interface. The Fight Night bright layer sits at the end of the file.
- `legacy.css`: layout compatibility for nutrition, reviews, equipment and achievements.
- `boot.js`: startup and service worker registration.
- `sw.js`: versioned offline shell, network-first session data.
- `game/`: existing scoring and benchmark engines.
- `worker/`: existing authenticated sync service; unchanged by the redesign.

The `wlog`, account configuration, scoring and server payload contracts are retained. New local keys hold typed set drafts, exercise-specific rest settings and an archive of session definitions for history. An unfinished session stays next until the user selects another workout from Plan. Existing local logs are not reset or migrated destructively.

## Checks

```sh
node --test tests/training.test.mjs
node game/scoring.test.mjs
node game/benchmarks.test.mjs
node --check app.js
```

The regression suite runs the application in an isolated JavaScript context with fake storage, DOM controls and network responses. It covers saving, drafts, unit conversion, queue races, failed saves, completion, program selection, history and friend-page navigation. It is not a browser automation suite.

Mobile browser checks were performed at 390px width: start/resume, set logging, rest timer, notes, effort selection and reload persistence. A native confirmation interrupted further browser automation; the rebuilt completion flow now uses an inline confirmation and is covered by the regression suite. Connected production sync, uploads and physical iOS installation are not verified by these checks.

## Release notes

- Today shows the next session and exercise preview immediately.
- Plan exposes the queue and allows deliberate workout selection; missed days no longer silently rotate workouts.
- Progress shows exercise history with weights and reps together.
- Friends retains the existing standings and challenges with quieter presentation.
- Nutrition, form review, equipment and achievements remain accessible under More.
- Set drafts and notes persist across reloads and rerenders.
- Saves enter the persistent outbox before network attempts; sync status follows server acknowledgement.
- Rest intervals can be changed per exercise.
- Partial completion asks inline; skipped exercises can be restored.

The frontend is live. The December routine is published to Patrick’s account and bundled as its fallback; other players retain their own account queues.

Extra workouts can be started from Today → Choose another workout → Extra workout. They get unique IDs and separate logs; their definitions are backed up with session logs. Planned workouts remain selectable on any day. The December plan targets four sessions weekly.
