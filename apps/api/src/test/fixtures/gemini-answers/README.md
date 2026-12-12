# Synthetic extraction answers

**Everything in these files is invented**: the supplier, hotel names, prices, visa figures,
dates, distances and notes. They are not model output and not copied from any rate sheet.

They reproduce, in the shape the extraction adapter returns, behaviours that data-quality
safeguards have to handle. They are regression inputs, **not evidence** of how any model
reads any sheet. They are replayed with no AI call, no network and no cost.

The file names only identify the four scenarios the tests load.

| File                          | Rows per pack | What it reproduces                                                                                                                                                                                                                                                             |
| ----------------------------- | ------------: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `file1-live-adapter-run.json` |            22 | **A column shift** on the room-basis row (Granite Pilot Inn) in all 3 packs: each figure sits one column to the left and the room price lands in `double`. Other flat rows repeat the room price under every column.                                                           |
| `file1-earlier-run.json`      |            29 | **Combined hotel lines split** into one row per name: fragments that link through a printed old name, fragments that do not link, and halves that share one old name. It also **makes up a price** in Pack B for Pine Fixture Tower, which is on request in the other answers. |
| `file2-live-adapter-run.json` |            22 | Correct columns. Flat rows leave `quint` empty.                                                                                                                                                                                                                                |
| `file2-earlier-run.json`      |            22 | Correct columns, with a mix of both flat conventions.                                                                                                                                                                                                                          |

## What the invented sheet "prints" for the room-basis row

In this row the QUINT cell holds a label, not a price. The row is
`Granite Pilot Inn / Amber Trial Stay / Cobalt Draft Suites`.

| Pack | Quad | Triple | Double | Room |
| ---- | ---: | -----: | -----: | ---: |
| A    |  185 |    247 |    370 |  740 |
| B    |  283 |    377 |    565 | 1130 |
| C    |  114 |    152 |    228 |  455 |

Pine Fixture Tower is flat 421 (Pack A), on request (Pack B) and flat 139 (Pack C). In the split-line
answer, Pack B wrongly gives it a flat price of 389.

## Rules for editing

Never put real supplier names, hotel names or prices into this folder or its tests. The
hotel list the tests seed is in `../../gemini-answers.ts`. The relationships between its
names (combined lines, fragments, a near namesake) are what the mapping tests exercise.
