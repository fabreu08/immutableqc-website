# Design rules for immutableqc.com

Every page follows this file. Where it conflicts with `docs/build-notes/CONSTRAINTS.md`, the wording rules or the
patent guardrails, those win. Part 1 is what ten well-made sites in our field do and why it works. Part 2 is the rules
we take from them. Part 3 is what we do not take.

Captured 2026-11-29: each site loaded in Chromium at 1440 × 900 and at 390 × 844 (phone), with reduced motion, and
nothing clicked. Type, color and spacing values are measured from the pages' computed styles, not guessed. The
screenshots are not kept in this repository, because they are other companies' pages.

## Landing page plan (approved by the founder 2026-11-29)

**Audience:** QC/QA reviewers and lab managers in regulated labs (Part 11, Annex 11, ISO/IEC 17025, ALCOA+, GMP, TNI)
who sign off on what instruments and AI agents wrote; second, people building AI agents for science.
**Single goal:** the visitor runs a real audit of the demo lab in the browser and sees its verdict.

**Color tokens** (scoped to the landing page until the other pages move):

| Token | Value | Use |
|---|---|---|
| `--bg` | `#060D14` | page |
| `--ink` | `#E6EEF5` | body text |
| `--muted` | `#8FA3B5` | secondary text; lines at low opacity |
| `--pass` | `#00D4AA` | the one accent: the primary action and "verified" (teal always means checked and fine) |
| `--review` | `#F2C46D` | the review verdict only |
| `--fail` | `#FF8F80` | the fail verdict only |

**Type:** IBM Plex Mono 500 for headings, ledger lines and labels; IBM Plex Sans 400 for reading text. The landing
page drops Archivo C.

**Layout:** the audit is the page. Text on the left; the demo lab's real ledger on the right with a reviewer's margin.
Below, short sections that each show real output, not icon cards.

```
DESKTOP 1280
┌────────────────────────────────────────────────────────────────────────┐
│ IMMUTABLE QC        How it works  Regulated labs  For agents  [Audit ▸] │
├───────────────────────────────┬────────────────────────────────────────┤
│ LAB DATA, TOKENIZED.          │ demo-lab · ledger           demo data  │
│ Records that verify           │  ✓ │ 1 file    plate-reader/run-14.csv │
│ themselves.                   │  ✓ │ 2 file    plate-reader/run-15.csv │
│                               │  ✓ │ 3 step    normalize → norm-14.csv │
│ Each file your instruments    │  ✓ │ 4 review  approved · key 7A15…    │
│ and agents write is sealed    │ ───┴───────────────────────────────────│
│ into a signed, tamper-evident │ PASS · exit 0 · 2 files, 1 step,      │
│ ledger. A reviewer checks it  │ 1 approval                             │
│ in one click.                 │                                        │
│ [ Audit the demo lab ]        │ ○ Change one reading, then audit again │
│   Download iqc · SHA-256 …    │                                        │
├───────────────────────────────┴────────────────────────────────────────┤
│ WHAT A REVIEWER GETS    PASS 0  ·  REVIEW 3  ·  FAIL 1   (real output) │
├────────────────────────────────────────────────────────────────────────┤
│ REGULATED LABS   Part 11 · Annex 11 · 17025 · ALCOA+ · GMP · TNI  →    │
├────────────────────────────────────────────────────────────────────────┤
│ FOR AI AGENTS    $ node iqc.mjs audit lab --station-key …   MCP · llms │
├────────────────────────────────────────────────────────────────────────┤
│ WORKS NOW / UPCOMING        built on my own time · joseqc.com · no cookies │
└────────────────────────────────────────────────────────────────────────┘

PHONE 390: headline → sentence → [Audit the demo lab] → ledger card
(margin, number, kind, shortened path) → verdict → sections stacked
```

**Signature element: the reviewer's margin.** As a GMP reviewer ticks each line of a batch record, the audit, run by
the real core code in the browser on click, marks each ledger line ✓, ! or ✗. "Change one reading" edits one value in
the demo data; the audit then marks ✗ on that line ("changed since it was sealed…", exit 1). Nothing moves at rest;
with reduced motion the marks appear at once. Core loads only on that click.

**Kept from the shared patterns:** one plain sentence first; real evidence in the first screen; one accent on the main
action; mono voice; generous spacing; a narrow reading column. **Changed:** the evidence is the real audit, not a
mock-up (honest demos); the accent carries a meaning (verified); no logo wall (no customers): the frameworks row names
what reviewers are held to and links to the Regulatory page, with no certification claim; left-aligned, because the
ledger needs width. **Rejected:** a horizontal strip of linked record blocks (a blockchain picture, and generic).

## Part 1. Ten references

### 1. Emerald Cloud Lab · emeraldcloudlab.com · automated cloud lab
- **Layout:** full-bleed dark photo hero (a microscope objective, close up), centered paragraph, an outline button,
  then a customer-logo strip and a teal band. Real photos of their automated lab further down.
- **Type:** a condensed display face (Ringside Narrow) in a very thin weight; the paragraph is small, white, on the
  photo.
- **Colors:** black, white, and a teal brand band with hexagon motifs. The closest palette to ours: teal on dark.
- **Spacing:** text columns 580–980 px wide.
- **Works:** the photos are of their own lab: proof, not stock. **Weak:** a long centered paragraph on a busy photo is
  hard to read, and the outline button barely registers.

### 2. Automata · automata.tech · lab automation platform
- **Layout:** left-aligned hero on a near-black panel, generous empty space, one headline, one line, one button.
  Alternating light gray (#F5F5F5) and near-black (#25282A) sections. Container 1280 px.
- **Type:** the headline is set in a monospace font (JetBrains Mono 64/74 px, weight 600, upper case); the body is
  Roboto 16/24 px. Mono says "engineering" before a word is read.
- **Colors:** one hot accent (#DE2A6C) used only on the main contact button; everything else is gray scale.
- **Spacing:** buttons 40 px tall, 4 px radius.
- **Works:** restraint: one accent, one action, one sentence of what it is ("the fully integrated, AI-ready, lab
  automation platform"). It names MCP connectivity in plain words. **Weak:** a second screen that is mostly empty.

### 3. Opentrons · opentrons.com · lab robots
- **Layout:** a dark navy (#16212D) frame around a rounded illustrated hero card; centered headline; two buttons
  (play video, learn more). Then a four-card value grid, then large proof numbers ("256,945 + hours saved manually
  pipetting", "5,152 + robots in labs since 2015").
- **Type:** Public Sans 60/60 px, weight 700, centered; body 22/30 px on dark.
- **Colors:** navy, white, a bright blue (#006CFA) action color, a blue-to-purple gradient band.
- **Spacing:** container 1280 px; buttons 40 px tall.
- **Works:** concrete counted numbers with units and a start year are believable. **Weak:** the gradient band and
  icon cards look like any SaaS site.

### 4. Synthace · synthace.com · lab experiment software
- **Layout:** left headline with a 3D data surface plot on the right; a curved purple section; an eyebrow label
  ("HOW WE HELP") over a centered heading; photos of named staff ("Ross and Erika").
- **Type:** Inter 60/72 px at weight 900; body 18/32 px (line height 1.78).
- **Colors:** white, purple for one phrase of the headline, yellow pill buttons.
- **Spacing:** sections 120 px top and bottom; containers 1100–1300 px.
- **Works:** the hero image is a data plot, on topic; named people make support real; eyebrow labels orient the
  reader. **Weak:** a broken image icon inside the main button (seen in the capture), and weight 900 shouts.

### 5. Benchling · benchling.com · lab data platform
- **Layout:** announcement bar, blurred photo hero, centered headline, one pill button, then a product card that
  overlaps the hero: a prompt box with tabs ("Agentic Workflows", "Historical Context"…). Tabs again further down, with
  a customer quote and photo.
- **Type:** Graphik 60/60 px, weight 500, letter spacing −2.4 px (tight); body 24/28 px in the hero.
- **Colors:** white, warm off-white (#F9F7F6), deep navy text (#000650), purple and blue actions.
- **Spacing:** text column 800 px; sections 60–120 px.
- **Works:** the product is in the first screen, as something you could use. Tabs fit three stories in one block.
  **Weak:** the blurred stock photo says nothing; many purples compete.

### 6. TetraScience · tetrascience.com · scientific data cloud
- **Layout:** centered thin headline over a particle wave, two paragraphs, a pill button, pharma logos; later, three
  huge figures ("10x", "40x", "60%").
- **Type:** Inter Tight 54/65 px at weight 300 in a blue gradient; body 14/22 px gray (#465364).
- **Colors:** white, lavender tints, one blue (#2F45B5).
- **Spacing:** sections 100–160 px; text column 480 px; container 1180 px.
- **Works:** very large light-weight numbers are striking. **Weak:** a pop-up and a top banner cover the page; 14 px
  gray body text is hard to read; the multipliers have no source on the page; "Reimagine and replatform science" says
  nothing concrete.

### 7. FutureHouse · futurehouse.org · AI agents for science (non-profit)
- **Layout:** pure black, left-aligned headline and a two-line mission, one outline button, a pixelated protein
  rendering as hero art. Research cards in three columns, each with a colored tag and a date.
- **Type:** Space Grotesk 48/53 px, weight 400; Space Mono (italic) for navigation, tags and buttons; body 16/24 px.
- **Colors:** black, white, light gray text (#D6D6D6), one red accent (#8D312C) on tags and the button border.
- **Spacing:** sections 96 px; container 1400 px; button 44 px tall, square corners.
- **Works:** the mission is one plain sentence ("a non-profit building AI agents to automate research in biology");
  dated research cards are evidence; the art is drawn from scientific data. **Weak:** tiny italic mono navigation.

### 8. Arcadia Science · arcadiascience.com · open biology research
- **Layout:** centered headline among hand-drawn organisms; navigation split around a centered logo; pale tinted
  sections (cream, sky, mint) alternating with line illustrations.
- **Type:** Raleway 48/54 px at weight 300; Lora (serif) for section heads; Atkinson Hyperlegible Mono for labels, a
  font designed for legibility.
- **Colors:** warm off-white (#FAF5F2), pale blue (#F4FBFF), soft illustration colors.
- **Spacing:** hero 300 px from the top; text column 672 px.
- **Works:** a distinctive, calm identity from original illustration; a legibility-first mono. **Weak:** a cookie
  banner covers the bottom of every screen; weight 300 on cream is low contrast.

### 9. Sigstore · sigstore.dev · signing and verifying software (open source)
- **Layout:** a three-word headline, one sentence, collaborator logos; then a deep indigo band and a pale cyan
  section with a centered "What is Sigstore?" answer.
- **Type:** GT Maru 54/60 px, weight 500, lower case ("sign. verify. protect."); body Inter 16/24 px.
- **Colors:** peach (#FFEAD7), deep indigo (#2A1E71), pale cyan (#DDEFF1).
- **Spacing:** sections 160 px top and bottom; text column 690–700 px.
- **Works:** the headline is the product's verbs, and the sentence under it is a plain promise ("Making sure your
  software is what it claims to be"). The closest product to ours. **Weak:** at 1440 px most of the first screen is
  empty.

### 10. Elicit · elicit.com · AI for scientific research
- **Layout:** centered serif headline, one line, one button, then the product (a question box with a result) on a
  dotted teal panel. A dark teal band; feature sections with a small pill label ("FEATURES").
- **Type:** a serif display (Martina Plantijn 64/77 px, weight 400, letter spacing −1.3 px); DM Mono for small upper
  case labels ("TRUSTED BY OVER 5 MILLION RESEARCHERS"); body 16/26 px.
- **Colors:** warm off-white (#FCFCF8), dark teal (#173A43), a teal button (#026370), a pale lime label.
- **Spacing:** containers 1200–1400 px; button 54 px tall, 8 px radius.
- **Works:** the product is the hero image; a mono label voice; a teal palette near ours. **Weak:** none in the first
  two screens.

## Part 2. Our rules

### What the best of them share
1. **The first screen says what it is in one plain sentence** (Automata, FutureHouse, Sigstore, Elicit), not a slogan
   (TetraScience).
2. **The first screen shows the product or real evidence** (Elicit's question box, Benchling's prompt card, Emerald's
   own lab).
3. **One accent color, spent on the main action** (Automata, FutureHouse, Elicit).
4. **Monospace carries the engineering voice** in headlines or labels (Automata, FutureHouse, Elicit, Arcadia).
5. **Numbers are counted and dated** (Opentrons), never bare multipliers (TetraScience).
6. **Generous vertical space:** 96–160 px between sections on desktop.
7. **Reading text sits in a 580–800 px column**, whatever the container width.

### Brand constants (from the redesign brief)
- Background `#060D14`, accent teal `#00D4AA`, IBM Plex Mono: the visual handshake with joseqc.com.
- Self-hosted OFL fonts only: IBM Plex Mono and IBM Plex Sans (in `fonts/`). Archivo C, the current display face,
  is dropped from the landing page (plan above); the other pages decide when they move.
- Status colors keep their meaning everywhere: teal for pass, amber for review, red for fail (`ui/theme.css`).
- `ui/theme.css` today uses `#05080F` and its own teal; the redesign moves its tokens to the values above.

### Layout
- First screen: one sentence of what it is, one primary action, and one piece of real evidence (a verify demo or a
  real audit result), all visible at 390 × 844 without scrolling.
- Container at most 1200 px; side gutter 24 px on desktop, 16 px on a phone; no horizontal scroll at 320 px.
- Reading text in a column of at most 68 characters (about 640–720 px). Left-aligned; center only single short lines.
- One primary action per screen; anything else is secondary.

### Type
- Headings in IBM Plex Mono, weight 500. Reading text in IBM Plex Sans, weight 400. Data, ledger lines, commands and
  labels in IBM Plex Mono.
- Desktop: h1 48–64 px with line height 1.1; h2 32–40 px; body 17–18 px with line height 1.6. Phone: h1 32–40 px,
  body 16–17 px.
- Labels: Plex Mono 12–13 px, upper case, letter spacing +0.04em. No text under 12 px on new pages.
- Weights 400 and 500 (600 at most for one emphasis). No 300 (low contrast on dark), no 900.

### Color
- One accent: `#00D4AA` for the primary action, links and the "verified" state. Never as a large background band.
- Text: near-white on `#060D14` for body; secondary text at least 4.5:1 contrast; large text at least 3:1.
- No gradients, glows or particle fields.

### Spacing
- An 8 px scale: 4, 8, 12, 16, 24, 32, 48, 64, 96, 128.
- Sections: 96–128 px top and bottom on desktop, 64 px on a phone.
- Radii from `ui/theme.css`: 4, 8, 14, 22 px and pill; buttons use 8 px.

### Components
- Primary button: teal background, dark ink, at least 44 px tall, sentence case, a verb ("Verify a folder").
  Secondary: an outline in the line color. Focus ring always visible.
- Proof blocks: real output (an audit result, a ledger line, a command) in Plex Mono, labeled "demo data" when it
  is.
- Cards only for things that are one item each (a record, a step, a page); no icon-card grids of adjectives.

### Imagery and motion
- No stock photos, no AI-generated imagery. Images are real product output or diagrams drawn in code (SVG, canvas,
  three.js only where a figure earns it).
- Zero animation frames at rest; honor reduced motion; no scroll-driven or cursor-following effects.

### Checks (every page, before it ships)
- `node site/build.mjs --check` and `node site/tools/check.mjs` pass.
- WCAG 1.4.12 text spacing at 320, 390 and 1280 px; a full Tab walk with visible focus; targets at least 44 px.

## Part 3. What we do not take
- Pop-ups, announcement bars and cookie banners. We set no tracking, so we need no banner: say so.
- Customer-logo walls: we have no customers to show, and implying any is against the rules.
- Blurred photos, gradient bands, particle "AI" art, unsourced multipliers.
- Any site's own look: no copied layouts, fonts, illustrations or wording. These are lessons, not templates.
