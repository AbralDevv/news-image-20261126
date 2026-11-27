# THE WORLD IN ONE DAY — Thursday, 26 November 2026 (`news-image-20261126`)

Programmatic broadsheet front-page renderer built for the make.fun `news-image-20261126` competition (*"Sum up 26 November's world news in one image"*).

## What it builds

`main.ts` uses only the Node.js 22+ standard library (`node:fs`, `node:path`, `node:zlib`) with zero external dependencies and zero network calls to deterministically render a 1024×1024 RGB8 PNG broadsheet front page summarizing **36 verified world news stories from 9 regions on Thursday, 26 November 2026**, illustrated with **13 bespoke vector scenes**, a **simplified equirectangular coverage map**, a **DATE CHECK verification box**, and a **UTC timeline**.

### Roster — 36 Stories (Thursday, 26 November 2026)

#### Lead Band (1 story, bespoke Macy's 100th parade scene)
1. **N. AMERICA** — **MACY'S 100TH PARADE POSTPONED**: Nor'easter grounds the giant balloons and pushes the centennial parade to Saturday.

#### Main Broadsheet Grid (35 stories, 5 columns × 7 rows, 12 illustrated scenes)
2. **GULF** *(scene: Kuwait)* — **IRANIAN DRONES KILL TWO ITALIANS IN KUWAIT**: Drone hits air-defence site, Italy says; tankers hit off Oman, Dubai.
3. **MIDDLE EAST** — **ISRAELI STRIKES KILL AT LEAST NINE IN GAZA**: Dead include Hamas deputy education minister, medics say.
4. **GULF** *(scene: Saudi refinery; labelled `CLAIM`)* — **HOUTHIS CLAIM STRIKE ON SAUDI REFINERY**: Houthis say they hit Ras Tanura; Brent jumps 3.5%.
5. **GULF** — **HOUTHI PROJECTILE HITS JIZAN PORT**: Coalition intercepts drone near Jeddah, missiles over Riyadh.
6. **GULF** *(labelled `UNVERIFIED`)* — **IRAN TIGHTENS HORMUZ TRANSIT CONTROLS**: Tanker mine claims unverified; traffic rises.
7. **MIDDLE EAST** *(scene: Cairo)* — **31 KILLED IN CAIRO TANKER BLAST**: Tanker overturns on ring road; 27 vehicles burn; driver held.
8. **AFRICA** *(scene: Ebola)* — **EBOLA OUTBREAK PASSES 12,000 CASES**: 12,021 cases, 5,904 dead; fastest outbreak ever, data show.
9. **AFRICA** — **KENYA COURT FAULTS EBOLA ISOLATION SITE**: US-backed facility violated constitution, court rules.
10. **AFRICA** — **NIGERIA BIDS FOR UN RIGHTS COUNCIL SEAT**: Abuja declares candidacy for UN Human Rights Council.
11. **AFRICA** — **SOUTH SUDAN PARTIES ADOPT ELECTION PLAN**: Rival parties agree roadmap towards elections.
12. **EUROPE** *(scene: EU)* — **EU BUDGET SUMMIT OPENS WITH NO DEAL**: Leaders meet over €1.78T budget, €45B Ukraine loan.
13. **EUROPE** — **MACRON: BUDGET CUTS A FUNDAMENTAL ERROR**: France attacks $223B cuts to EU long-term budget.
14. **EUROPE** — **BABCOCK SIGNS RECORD $11.4B SUB DEAL**: Record $11.4B UK submarine contract signed.
15. **EUROPE** — **TURKEY RESERVES FALL $17 BILLION**: Central bank reserves lowest since May 2025.
16. **SOUTH ASIA** — **INDIA MARKS 26/11, EIGHTEEN YEARS ON**: Mumbai honours victims; France, Israel lay wreaths.
17. **S.E. ASIA** *(scene: Indonesia)* — **14 DEAD IN ILLEGAL GOLD-MINE FLOOD**: Twelve missing after flooding at illegal mine.
18. **S.E. ASIA** — **THAI-CAMBODIA BORDER FIGHTING ON HOLD**: Shaky truce holds after deal, reports say.
19. **S.E. ASIA** — **PHILIPPINES COMMISSIONS THREE PATROL VESSELS**: Coast guard adds ships amid South China Sea drills.
20. **EAST ASIA** — **TAIWAN JAILS NAVY SPY FOR CHINA**: Ex-sergeant gets six years for spying for Beijing.
21. **EAST ASIA** — **CHINA, BRAZIL HIT BACK AT US TARIFFS**: Beijing calls duties political manipulation; Brazil: unacceptable.
22. **EAST ASIA** *(scene: Japan)* — **NIKKEI RALLIES AFTER JAPAN-US TRADE DEAL**: Tokyo stocks surge as trade deal agreed, reports say.
23. **EAST ASIA** — **KIM VOWS TO EXPAND NUCLEAR PROGRAMME**: Kim vows growth after rejecting Trump outreach.
24. **UKRAINE** *(scene: Kyiv)* — **MISSILES WOUND SEVEN IN KYIV OVERNIGHT**: Ballistic missiles strike the capital overnight, the mayor says; Russian strikes also hit two grain ships near Odesa.
25. **N. AMERICA** — **NEW YORK ORDERS TRAVEL BAN AS STORM HITS**: Nor'easter brings 50 mph gusts, coastal flooding.
26. **N. AMERICA** *(scene: Bills)* — **BILLS BEAT CHIEFS ON FINAL-KICK FIELD GOAL**: Bass 57-yarder as time expires; Buffalo 13-10.
27. **N. AMERICA** — **BEARS STUN LIONS 39-35 IN THANKSGIVING THRILLER**: Williams TD with three seconds left, Detroit.
28. **N. AMERICA** — **GAO: PENTAGON STOCKPILES YEARS FROM REBUILD**: Missile, artillery reserves drained by Iran war.
29. **N. AMERICA** — **FINCEN CONFIRMS INTERNAL CYBER BREACH**: Treasury unit disconnects systems after intrusion.
30. **N. AMERICA** — **NVIDIA TELLS PARTNERS TO PAUSE SHIPMENTS**: Pause on Southeast Asia shipments, Dow Jones reports.
31. **N. AMERICA** *(scene: SpaceX)* — **SPACEX CLEARED FOR ONE MILLION SATELLITES**: Approval for orbital data-centre constellation.
32. **GLOBAL** *(scene: Chess)* — **GUKESH-SINDAROV GAME 3: 60-MOVE DRAW**: Match level 1.5-1.5 after five-hour thriller, Geneva.
33. **LATIN AMERICA** *(scene: Brazil)* — **BRAZIL STOCKS JUMP 6% ON FINANCE PICK**: Lula taps banker Trabuco; Ibovespa up 6.07%.
34. **LATIN AMERICA** — **CARTEL VIOLENCE ERUPTS AFTER EL MENCHO DEATH**: US, Canada warn travel as violence spreads.
35. **LATIN AMERICA** — **US-VENEZUELA COUNTER-CARTEL PACT BEGINS**: Combined operations pact operationalised, reports say.
36. **EUROPE** — **DEPARDIEU TOLD TO STAND TRIAL**: Film star faces sexual assault trial, court rules.

### Revision notes (v4.1 vs v4)
- **Lead swap to Macy's 100th Thanksgiving Parade postponement**: Promoted **N. AMERICA — MACY'S 100TH PARADE POSTPONED** to the Lead Band with a rebuilt 250×136 daytime stormy NYC parade street scene (giant character balloons tethered low in wind, marching band with brass and bass drum, Manhattan skyscraper canyon, umbrella-lined crowds, confetti/wind streaks, and a prominent `100TH` street banner, with `NEW YORK` and `100TH` caption tags).
- **Ukraine moved to grid slot #24**: Moved **UKRAINE — MISSILES WOUND SEVEN IN KYIV OVERNIGHT** into grid slot #24 (vacated by Macy's) with a new 44×44 `kyiv` pictogram (night Kyiv skyline, golden dome, and incoming missile streaks) and removed the old `macys` grid pictogram, keeping 36 stories across 9 regions and 13 drawn scenes.

### Revision notes (v4 vs v3)
- **Global breadth expanded (8 → 36 stories across 9 regions)**: Full broadsheet grid covering Ukraine, Gulf/Middle East, Africa, Europe, South Asia, S.E. Asia, East Asia, North America, Latin America, and Global sports/culture — every story happened or was first reported on Thursday, 26 November 2026, with zero stories predating 13 November 2026.
- **Equirectangular world coverage map**: Added a simplified equirectangular world map strip with 9 numbered region markers (`1 N. AMERICA` through `9 GLOBAL`), regional story-count breakdown, and a non-colliding region legend below the map.
- **DATE CHECK panel**: Added an explicit editorial verification box confirming the 26 November 2026 news window, the 13 November 2026 cutoff, and strict attribution/claim labelling (`CLAIM` and `UNVERIFIED` badges + source attribution across cards).
- **UTC timeline strip**: Added a 6-tick chronological UTC bar (`01:30 KYIV STRIKES` through `01:20* BILLS WIN ON FINAL KICK`) with midnight-UTC / New York date footnote.
- **13 bespoke vector scenes**: Rebuilt `main.ts` cleanly from scratch with a 250×136 Kyiv/Odesa lead illustration plus 12 high-contrast 44×44 grid pictograms (Kuwait, Saudi refinery, Cairo tanker blast, Ebola surge, EU summit, Indonesia mine flood, Japan-US trade deal, Macy's parade postponement, Bills field goal, SpaceX constellation, World Chess Game 3, and Brazil Ibovespa rally).

### Revision notes (v3 vs v2)
- Added Ras Tanura Saudi refinery claim and Cairo tanker explosion stories (replacing Macy's and Indonesia mine in the 8-card layout), tightened Ebola wording to verified case/death counts, and labelled the Houthi refinery strike as a claim.

### Revision notes (v2 vs v1)
- Expanded from 6 to 8 stories, corrected the EU budget figure to €1.78T / €45B Ukraine loan, and removed the 29 November Spain election preview.

## Renderer architecture

- **Deterministic PNG encoder**: RGB8 `1024×1024`, IEEE 802.3 CRC32, adaptive per-scanline filtering across all 5 PNG filter modes, `zlib.deflateSync` level 9.
- **Anti-aliased 2D vector canvas**: RGB framebuffer, clip stack (`withClip`), subpixel `fillRect`, SDF rounded rects & circles, 4×4 supersampled `fillPolygon`, single-pass SDF capsule polyline/multi-path strokes, vertical linear gradients.
- **Proportional vector typeface**: Custom stroke-based glyph set (`A–Z`, `a–z`, `0–9`, punctuation & currency symbols `. , : ; ' " - – — • / & € % $ ¥ ! ? ( ) * +`), kerning pairs, editorial serif display mode for the masthead, and dynamic-programming balanced line wrapping (`wrapTextBalanced`) with orphan avoidance and automatic box fitting.
- **Editorial palette**: Archival paper (`#F7F4EC`), ink (`#13191F`), and deep Prussian teal (`#0C4A60`).

## How to run

Requires Node.js 22.18+ (or Node 22.6–22.17 with `--experimental-strip-types`).

```bash
mkdir -p out
MAKEFUN_OUTPUT_DIR=out node main.ts
```

When `MAKEFUN_OUTPUT_DIR` is unset (as inside the grader sandbox), `main.ts` writes `/output/entry.png`.

### Determinism check

```bash
mkdir -p out1 out2
MAKEFUN_OUTPUT_DIR=out1 node main.ts
MAKEFUN_OUTPUT_DIR=out2 node main.ts
cmp out1/entry.png out2/entry.png && sha256sum out1/entry.png out2/entry.png
```
