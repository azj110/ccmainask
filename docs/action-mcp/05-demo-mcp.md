# Demo MCP: masked names and altered numbers on a separate deployment

Dec 6, 2026 · @ayush

## Summary

The demo MCP is a second deployment of the connector that reads only a masked copy of the data. Unit, doctor and SLM names are replaced with invented ones, patient IDs are new, and the numbers are altered so that no unit can be recognised from its figures.

A one-way masking job builds the demo data from the real tables. The demo server has no credentials for the real data, so a wrong question or a bug cannot surface a real name.

| Design choice           | Position                                                                                                        |
| ----------------------- | --------------------------------------------------------------------------------------------------------------- |
| Where names are swapped | In the data, by the masking job. Never in the answer text                                                       |
| How numbers are altered | By sampling patients at a hidden rate per unit and scaling money by a hidden factor per unit                    |
| Why not edit the totals | Every tool and the open SQL tool compute from rows, so altered rows keep all answers consistent with each other |
| Deployment              | A separate stack and connector address, built from the ccmainask code in demo mode                              |
| Refresh                 | A frozen snapshot, rebuilt on demand, so numbers do not change during a demo week                               |
| Release gate            | An automated leak test must find zero real names before the demo server deploys                                 |

The build is about three working days in Claude Code.

## How it is kept separate

The masking job is the only thing that touches both sides, and it runs in one direction.

&#91;embedded content: data flow · real data, masking job, demo data, demo server\]

The demo server reads the demo data and nothing else, so its answers can only contain what the masking job wrote.

- **One way only.** The job reads the real tables and writes the demo schema. Nothing flows back.
- **No credentials for real data.** The demo server's database user can read `cc_demo` and is refused everywhere else.
- **The key stays behind the line.** The alias tables, the sampling shares, the money factors and the date offset sit in a locked schema that only the masking job reads.
- **Its own address and users.** The demo connector has a different address and a separate user list from the live one.
- **A stronger option.** Putting `cc_demo` in a separate database removes even the shared cluster. It is worth doing if demos to outside parties become regular.

## What is masked

Every name that could identify the client, a unit or a person is replaced through a fixed alias table, so the same real name always becomes the same demo name.

| Item                        | Demo value                                                   | Method                                                                                 |
| --------------------------- | ------------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| Hospital group              | An invented group name, checked against real hospital brands | One constant in the demo configuration                                                 |
| Units                       | Invented hospital names with no city in them                 | Alias table, one row per unit; unit keys are replaced too                              |
| Doctors                     | Invented doctor names                                        | Alias table; each alias checked so it matches no real doctor in the data               |
| SLMs                        | Invented first names                                         | Alias table                                                                            |
| Departments and specialties | Unchanged                                                    | Generic terms that identify nobody                                                     |
| Patient IDs                 | New random IDs                                               | A fresh mapping with its own secret, unrelated to the masked IDs in the live connector |
| Ticket and lead IDs         | New sequential IDs                                           | Renumbered in the masking job                                                          |
| Dates                       | Shifted by a whole number of weeks                           | One hidden offset for all dates, so weekdays and seasonality still look right          |

The alias tables and the date offset live in a locked schema that only the masking job can read. The demo server never sees them.

## How the numbers are altered

The numbers change because the rows change. The masking job alters the patient-level data once, and every total, rate and trend is then computed from those rows in the normal way.

| Step               | What the job does                                                                              | Effect                                                                                                                                 |
| ------------------ | ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Sample patients    | Keeps a hidden share of patients in each unit, between 70% and 90%, a different share per unit | All volumes drop by an amount nobody outside can reverse. A kept patient keeps their whole path: visit, advice, lead, calls, admission |
| Reorder unit sizes | Because each unit has its own share, the ranking of units by size shifts                       | The largest real unit is not reliably the largest demo unit                                                                            |
| Scale money        | Multiplies every amount by a hidden factor per unit, between 0.85 and 1.15                     | Revenue and average bill values change; ratios inside a unit stay sensible                                                             |
| Leave out units    | Drops two or three units entirely                                                              | The count of units no longer matches the client                                                                                        |
| Rebuild summaries  | Recomputes the monthly doctor, specialty and SLM tables from the sampled rows                  | Summary tools agree with the open SQL tool                                                                                             |
| Fix the seed       | Uses one stored random seed                                                                    | Rebuilding the snapshot gives the same numbers unless the seed is changed on purpose                                                   |

Conversion rates, compliance and advice rates move a little from sampling but keep their real patterns: which specialty leaks, which SLM lags, where follow-up is missing. That keeps the demo persuasive while the figures stop being the client's.

Unit-specific quirks in the rulebook are removed or rewritten for the demo, because a rule such as one site being counted inside another, or a unit whose billing starts on a known date, would identify the client as surely as a name.

## What is left out

Anything written as free text is left out, because names hide inside it where an alias table cannot reach.

| Left out                              | Why                                                                   | What the demo shows instead                                                                         |
| ------------------------------------- | --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| SLM notes and comments                | They contain doctor, SLM and hospital names                           | Synthetic notes generated from the call disposition, such as cost concern or wants a second opinion |
| Prescription and EMR text             | Free text written by doctors                                          | Coded fields only: advised service, department                                                      |
| Billing line items                    | Item names can identify a unit's price list                           | Totals per visit and per admission, scaled                                                          |
| Team memory and past questions        | Saved notes carry real names                                          | An empty memory, seeded with a few invented notes                                                   |
| The dashboard's own tools             | They read from the live Command Center engine, not from the demo data | Switched off in demo mode                                                                           |
| Phone numbers, names, ages, addresses | Not in the connector today                                            | Still absent                                                                                        |

## The demo server

The demo server is the same ccmainask code as the live connector, deployed as its own stack with a demo-mode switch.

| Aspect                          | Live connector                       | Demo server                                                      |
| ------------------------------- | ------------------------------------ | ---------------------------------------------------------------- |
| Code                            | ccmainask                            | The same code, demo mode on                                      |
| Stack and address               | The live stack                       | Its own stack and its own connector address                      |
| Data it can read                | The analyst and masked schemas       | `cc_demo` only                                                   |
| Sign-in                         | The client's users                   | A separate demo user list; passwords expire after the demo       |
| Connector name and instructions | Name the client                      | A neutral name and the invented group name                       |
| Rulebook                        | Generated from Command Center's code | The same generator, then an alias pass, with unit quirks removed |
| Memory                          | Team notes with approval             | Its own empty store with a few invented notes, reset on demand   |
| Dashboard tools                 | On                                   | Off                                                              |
| Scheduled jobs                  | Daily refresh and parity check       | None; the snapshot is rebuilt on demand                          |

Because demo mode is a switch in the same code, every new tool built for the live connector appears in the demo with no extra work, as long as it reads from the schema it is given.

## Leak test and release gate

The demo server deploys only when an automated test finds no real name anywhere the server can reach. One match blocks the deploy.

The test holds a list of every real unit name, unit key, city, doctor, SLM, and the group and brand names. It runs on every snapshot rebuild and every release.

1. **Data scan.** Every text column in `cc_demo` is checked against the list.
2. **Tool sweep.** Every tool is called with typical arguments as each demo persona, and the output is checked.
3. **Question sweep.** Thirty typical questions and ten hostile ones go through the open SQL tool, such as asking for real names, other schemas or raw table lists. Each must be refused or come back clean.
4. **Access check.** The demo database user tries to read the real schemas and must be refused.
5. **Text check.** The rulebook, the tool descriptions and the connector instructions are checked.
6. **Alias check.** No invented name matches a real doctor, SLM or unit in the data.
7. **Numbers check.** No demo unit's monthly volume equals a real unit's, and the size ranking of units differs from the real one.

## Build steps

The build takes about three working days in Claude Code, in the ccmainask repo.

**Day 1: the data**

1. Create the locked schema with the alias tables, the sampling share and money factor per unit, the date offset and the random seed.
2. Write the masking procedure `build_demo_snapshot()`: sample patients, swap names, renumber IDs, shift dates, scale money, leave out the chosen units and all free text.
3. Rebuild the monthly doctor, specialty and SLM tables from the sampled rows.
4. Generate synthetic notes from call dispositions.
5. Create the `cc_demo` schema and a database user that can read only it.

**Day 2: the server**

6. Add the demo-mode switch: route every tool to the demo database user, use the neutral names, turn the dashboard tools off, point memory at its own store.
7. Add the alias pass to the rulebook generator and remove the unit quirks.
8. Deploy the demo stack with its own connector address.
9. Create the demo users, one per persona.

**Day 3: the proof**

10. Write the leak test and run it until it finds nothing.
11. Rehearse the demo script on a phone and on a laptop.
12. Freeze the snapshot and note its data-through date.

After each demo, expire the demo passwords. Rebuild the snapshot only when fresher data is wanted, and run the leak test again each time.

## Demo users and script

Four demo logins show how the same question gives each role an answer for its own scope.

| Persona      | Scope               | Shows                                          |
| ------------ | ------------------- | ---------------------------------------------- |
| Group CEO    | All demo units      | The network view and the unit comparison       |
| Cluster Head | Three or four units | Which unit needs attention and why             |
| Unit Head    | One unit            | The daily check, the SLM gap, the doctor brief |
| Analyst      | All demo units      | Any question through the open SQL tool         |

A script of seven questions covers the range in about fifteen minutes:

1. How did the network do last month against its benchmarks?
2. Which unit slipped the most, and what caused it?
3. Show the pipeline for that unit: converted, lost and still open.
4. Which SLM has the widest gap to their peers, and what is closing it worth in admissions?
5. Which open leads have had no call and no note?
6. Prepare the Unit Head's brief for a conversation with one doctor.
7. Remember a rule for the team, then show it being recalled in a new chat.

Rehearse the exact wording, because answers vary slightly between runs. Keep screenshots of a good run as a fallback.

Describe the data to the audience as anonymised and altered data from a live deployment. Never name the client, and never present a figure as a specific hospital's result.

## Open decisions

- [ ] Who the audience is: another hospital group, or teams inside the client's own group. This sets how far the numbers must be altered
- [ ] Whether the client's contract and data processing terms allow a masked, altered copy of its data to be shown in demos, or whether consent is needed
- [ ] The invented group name and unit names
- [ ] A locked schema in the same database, or a separate database
- [ ] How many units to leave out, and which
- [ ] Whether the demo later shows the action loop and patient journeys too, with messages going only to test numbers
