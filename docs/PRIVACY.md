# Privacy

How the evaluator handles applicant data. Field lists are checked against `src/core/schema.ts` by
`tests/schema.test.ts`, so this page and the code cannot drift apart.

## Where data goes

- The tool never writes to the website or its database, and never accepts, rejects, notifies or
  contacts anyone. It reads an exported CSV file only.
- By default everything runs on the organiser's machine, with the local loopback endpoint
  `http://127.0.0.1:11434/v1` (Ollama).
- The organisers and Barq approved one remote provider: Claude through Anthropic's OpenAI-compatible
  endpoint (`https://api.anthropic.com/v1`). With it, masked application answers are sent to
  Anthropic. The applicant privacy notice must say so.
- Any non-local endpoint is refused unless `ALLOW_REMOTE_PROVIDER=yes` is set, and the tool prints a
  warning on every run that uses one.
- CVs are not read unless `--include-cvs` is given, and are refused for any non-local endpoint.
- Optional GitHub README retrieval (`--fetch-github`) sends the repository name to GitHub, never to
  the model.

## Fields that reach the model (after masking)

Team answers:

<!-- fields:team-evidence -->

- `team_idea`
- `prototype_plan` (no longer asked; used when an older row has it)
- `worked_together_details` (optional; empty is not a penalty)
- `track`
- `challenge_1`
- `challenge_2` (optional; empty is not a penalty)

<!-- /fields -->

Each member's answers, labelled `MEMBER-01`, `MEMBER-02`, …:

<!-- fields:member-evidence -->

- `team_role` (optional)
- `job_title` (optional; questions version 4)
- `responsibility`
- `skills`
- `best_project`
- `hackathon_experience`
- `fintech_experience`

<!-- /fields -->

## Fields used only for masking (never sent)

<!-- fields:mask-only -->

- `team_name` — the whole name, and each distinctive word in it (masks that team's own text only)
- `name_ar`, `name_en` — the full name and each name part
- `email` — the address and the name parts before `@`
- `mobile` — the number in any spacing or digit script
- `city`, `university`, `employer` — the whole value and each distinctive word
- `profile_urls` — each link (split on `|`) and the words in its path

<!-- /fields -->

## Fields used only for local checks (never sent)

<!-- fields:local-check -->

- `team_code` — grouping rows; stored only in the local alias mapping
- `team_size`, `members_registered`, `team_complete` — completeness checks
- `is_leader` — recorded locally

<!-- /fields -->

## Fields never used

These are never read for evaluation. Reasons: prestige and demographic bias, recruitment and
marketing data, and leaking earlier human decisions.

<!-- fields:never-used -->

- `team_status` — an earlier human decision
- `worked_together_before` — the details field carries the evidence
- `team_file` — attachment name only; contents are not imported
- `team_created_at`, `joined_at` — registration order must not matter
- `academic_status`, `major` — education and prestige signals
- `years_of_experience` — not a criterion (see the open decision below)
- `source`, `utm_source`, `utm_medium`, `utm_campaign`, `referrer` — marketing data
- `consent_share_profile` — sharing consent is not consent to AI processing
- `cv_attached` — presence of optional material earns nothing

<!-- /fields -->

Open decision: whether `years_of_experience` should count. It is not used. Adding it would need an
organiser decision, a rubric change and a bias check.

## Masking rules

Applied to every source before it reaches the preview or the model:

- **Person names:** the full name and each part (first, father, family) on its own, in Arabic and
  Latin script.
- **Arabic variants:** with or without «ال» on family names; letters joined in front (و، ف، ب، ك، ل،
  لل); ة written as ه; final ي written as ى (parts of four letters or more); diacritics, tatweel and
  invisible characters removed; alef forms unified; Arabic-Indic digits converted.
- **Latin variants:** "Al-", "Al ", "El-" and a glued "Al" prefix; "bin"/"bint" left visible on
  their own; a final "a"/"ah" spelling (Sara/Sarah, Noura/Nourah); English possessives (Noura's);
  joined forms such as `NouraAlotaibi` and `noura2024`.
- **«عبد» names:** «عبد» and the next word are kept together (عبدالرحمن، عبد الرحمن، Abdulrahman,
  Abdul Rahman, Abd Al-Rahman). «عبد» alone is never masked.
- **Never masked alone:** parts shorter than two letters, and connecting words (بن، بنت، ابن، ابو،
  عبد، al, el, bin, bint, ibn, abu, abd, abdul).
- **Scope:** person names, emails, phones, links, cities, universities, employers and team codes
  mask every team's text, so no team can leak another applicant. A **team name masks only its own
  team's text**: names made of ordinary words («أثر», «نبض التجار») would otherwise wipe those words
  from every other team's answers.
- **Team names, cities, universities, employers:** the whole value, plus each distinctive word.
  Numbers and a short stop list of generic words stay visible (فريق، team, the, university, bank,
  data, جامعة، شركة، …) so ordinary application text is not wiped out.
- **Contact patterns:** emails (also "name at gmail dot com" and "[at]/[dot]" forms), links with or
  without `https://` (e.g. `linkedin.com/in/x`), phone numbers of 8–15 digits with spaces, dashes or
  Arabic-Indic digits, `@handles`, and lines starting with labels such as "Name:" or «الاسم:».
- **Final gate:** immediately before sending, the exact request bytes are scanned for every known
  identity value and part and every contact pattern. Anything beyond what already appears in
  organiser-written text (system prompt, rubric, official challenge text) blocks the request. The
  model's reply is checked the same way before it is saved.

### What masking cannot catch

- Nicknames, short forms or spellings that are not in the export.
- A name inside a longer lower-case word, e.g. `nouraalotaibi`.
- Feminine forms of family names (العتيبية) — not added because they also match ordinary adjectives
  (الشهري would wipe شهرية, "monthly").
- The name «علي» written as «على» — not masked, because «على» is the common preposition "on".
- Another team's name mentioned in a team's answers (team names are team-scoped by design, so the
  words of one team's name stay visible in other teams' text).
- Rare achievements, a small or unusual employer named indirectly, relatives, unique projects or any
  other indirect clue.
- Over-masking also happens: a name that is an ordinary word (نور, "light") is masked everywhere,
  and 8–15 digit numbers such as `2023-2024` become `[NUMBER REMOVED]`.

**The redacted preview stays mandatory.** A person reads every team's preview before approving a
run.

## Retention and deletion

- `RETENTION_DAYS` (1–365) must be set before importing real data. Each run folder records its
  expiry date.
- `npm run prune` deletes every expired run folder. There is no background job: run it yourself, for
  example daily during screening.
- `npm run delete-team -- --team ORIGINAL_CODE` deletes that team's previews, reports and worksheets
  from every run and removes it from the alias mapping.
- Run folders are created with permissions 700 and files with 600. `DATA_DIR` cannot be the project
  folder or inside the website repository.
- Not covered by these commands: the input CSV itself, CSV exports and shortlist files copied
  elsewhere, backups, and any retention at a remote provider. Delete those separately.
