# Gate and panel timings on the development site

Source: `forge logs -e development`, saved 18 Dec (1,709 lines, 11 Dec 10:13 to 18 Dec 09:53 UTC). Gate lines run from **13 Dec 16:29 to 17 Dec 11:46 UTC**, and the other timed lines from 14 Dec 16:19 to 18 Dec 09:53 UTC. The log file stays outside the repo.

Method: every "Gate verified" (Resolve gate) and "Gate finished" (Cancel gate) line, with `decisionMs` (handler start to verdict) and `totalMs` (verdict plus the queue push, `src/forge/validators.ts:210` and `:254`). Medians are the middle value, or the mean of the two middle values. p95 is nearest rank: with 33 calls it is the 32nd. Below 20 calls p95 is the maximum, so treat those rows as ranges. One call ran in Monitor mode; it is included.

## Verdict: the 1-second p95 target is not met

The target (D6, PLAN.md "The gate path is tiny") is under 1 second at the 95th percentile, cold starts included.

- The gate's p95 is **1,614 ms** (`totalMs`, 33 calls). The median is 1,232 ms and the maximum 1,794 ms. 24 of the 33 calls took over 1 s.
- The decision alone, before the queue push, also has a p95 of 1,614 ms. Only the storage path's decision stays under 1 s (p95 995 ms), and with the push that path's p95 is 1,283 ms.
- These times start inside the handler, so Forge's own start-up isn't in them. What Jira waits for is longer. "Cold starts included" can't be shown from these lines.
- The agent panel's target (under 1 s) isn't measured: the panel resolver logs no duration.

## The gate

| Calls | n | decisionMs median | p95 | max | totalMs median | p95 | max |
| --- | --- | --- | --- | --- | --- | --- | --- |
| All | 33 | 862 | 1,614 | 1,794 | 1,232 | 1,614 | 1,794 |
| All but the first after a deploy | 29 | 861 | 1,614 | 1,794 | 1,231 | 1,614 | 1,794 |
| Path: storage | 19 | 804 | 995 | 995 | 1,099 | 1,283 | 1,283 |
| Path: lookup | 14 | 1,256 | 1,794 | 1,794 | 1,256.5 | 1,794 | 1,794 |
| Pass | 26 | 1,025 | 1,614 | 1,794 | 1,232.5 | 1,614 | 1,794 |
| Block | 7 | 823 | 995 | 995 | 1,231 | 1,240 | 1,240 |
| Storage, pass | 12 | 747 | 873 | 873 | 913.5 | 1,283 | 1,283 |
| Resolve gate | 13 | 861 | 1,794 | 1,794 | 1,239 | 1,794 | 1,794 |
| Cancel gate | 20 | 867.5 | 1,298 | 1,571 | 1,157.5 | 1,298 | 1,571 |

Every block came from the storage path, and every lookup call passed (reason `unmapped`), so "Storage, block" equals "Block" and "Lookup, pass" equals "Path: lookup".

## The first call after each deploy

`forge logs` carries no version, and the repo records deploy dates but not times. Deploys are placed from the log itself: a migration that ran, an admin's **Run upgrade now**, or new fields in the hourly sweep line.

| Deploy window (UTC) | First gate call after it | Gate, path, decision | decisionMs | totalMs |
| --- | --- | --- | --- | --- |
| 14 Dec 06:13 to 06:56 (v008, step 6) | 14 Dec 07:06:25 | Resolve, storage, block | 804 | 1,176 |
| 14 Dec 16:13 to 16:15 (v009, Phase 3) | 14 Dec 16:40:56 | Cancel, lookup, pass | 1,254 | 1,254 |
| 15 Dec 04:46 to 06:33 (two deploys, v010) | 15 Dec 06:44:53 | Cancel, lookup, pass | 1,254 | 1,254 |
| 16 Dec 16:46 to 17:41 (4.8.0, 4.9.0) and 17 Dec 09:46 to 10:35 (v012) | 17 Dec 10:53:35 | Resolve, storage, pass (override) | 873 | 1,283 |

Each sits at its path's usual time, because the runtime's start-up comes before the handler starts its timer. Deploys that changed no migration and no sweep field (13 Dec, 4.3.0 on 15 Dec, 4.10.0 on 17 Dec) can't be placed, so the calls after them count as ordinary ones.

## Where the time goes (from the code)

- **Storage path, about 0.8 s:** the policy read, then the check row, then the purge mark, the override and the pass marks, one after another (`src/forge/validators.ts:180` to `:208`).
- **Queue push, 178 to 449 ms when one is made:** the gap between `decisionMs` and `totalMs` on blocks and recorded passes. It is 0 to 1 ms when no event is sent.
- **Lookup path, about 1.25 s:** storage holds no check and no classification for the request, so the gate asks Jira for the request type (`needsLookup`, `src/core/gate.ts:120`). All 14 such calls were for requests whose type isn't mapped.

## Panel and resolver lines

| Line | n | median | p95 | max |
| --- | --- | --- | --- | --- |
| Dashboard overview, live (`ms`) | 32 | 506 | 1,508 | 1,558 |
| Dashboard overview, demo | 1 | 520 | 520 | 520 |
| Vouch shortlist (panel) | 4 | 399.5 | 793 | 793 |
| Vouch request sent (panel) | 2 | 2,986 | 3,220 | 3,220 |
| Ledger verified (Verify chain) | 2 | 670 | 960 | 960 |
| P11 graph read, teams plus members (panel diagnostics) | 2 | 528.5 | 649 | 649 |
| Agent tool get-status | 14 | 2,577 | 3,153 | 3,153 |
| Agent tool explain-risk | 3 | 2,795 | 2,816 | 2,816 |
| Agent tool start-check, sent | 2 | 4,160 | 4,420 | 4,420 |
| Agent tool start-check, refused | 1 | 73 | 73 | 73 |
| Agent tool report-impersonation | 2 | 2,825.5 | 2,894 | 2,894 |
| Agent tools' caller check, as the user (`userMs`) | 21 | 299 | 477 | 600 |

Background work, for comparison (queue consumers, nobody waits on them): the radar after a check is created, 16 runs, median 1,855.5 ms, maximum 14,081 ms; after a denial, 4 runs, median 2,023 ms, maximum 2,054 ms.

## Not measured

- The agent panel's load time: its resolver writes no timing line.
- Forge's invocation overhead and cold-start time, for any function.
- Load: there was no load test (PLAN.md, "Not load-tested").
