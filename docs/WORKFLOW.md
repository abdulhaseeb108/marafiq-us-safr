# Workflow

Follow these steps for every change. `CLAUDE.md` still holds the rules.

## 1. Before

- One task at a time, on its own branch.
- Say the goal and the files in two lines.
- Search for an existing helper or component before writing a new one.

## 2. Build

- Backend: `routes → controller → service → model`, inside `apps/api/src/modules/<domain>/`.
- Outside services (storage, email, AI, FX) only through `apps/api/src/adapters/`.
- Web: pages in `apps/web/src/features/<domain>/`, text in `locales/en.json` and `ur.json`.
- Keep admin screens short. Put detail behind a click.
- Tests first for pricing, status and permissions.

## 3. File size

- Over 400 lines: plan a split.
- Over 600 lines: do not add more to the file without splitting it first.
- Split by job, not by line count. Move code only; change behaviour in a separate commit.

## 4. Check

- `npm test`, `npm run lint`, `npm run build`.
- On a low-memory machine, run the API and web tests one at a time.
- Try the change in the browser, in English and Urdu, at 360px width.

## 5. Finish

- Commit each finished task (`feat:`, `fix:`, `refactor:`). Do not let work pile up uncommitted.
- Delete what the change made useless.
- Report what changed, what was assumed, and what to test by hand.
