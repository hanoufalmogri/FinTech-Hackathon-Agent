# Reviewer guide

For organisers reviewing team applications with this tool. No technical knowledge needed.

## The one rule

**Every rating is advisory. You make the decision.** The tool never accepts, rejects or contacts a
team. It reads what teams wrote, points to the exact sentences it relied on, and suggests where each
team might sit. You can disagree with any of it, and you should whenever the evidence says something
different.

The tool has not yet been checked against organisers' own judgements (see
[VALIDATION_PLAN.md](VALIDATION_PLAN.md)). Until that check passes, treat its ratings as a second
opinion, not a measurement.

## What you receive

For each team, a folder named `TEAM-001`, `TEAM-002`, … with:

- `report.txt` — the readable report.
- `report.json` — the same report for tools.
- `preview.json` — exactly what was sent to the model, after names and contacts were hidden.

Teams are shown by alias only. Names, emails, phones, cities, universities, employers and team names
are replaced with `[REDACTED]` and similar markers.

## How to read a report

1. **Summary** — a short description of what the team says it will build.
2. **Challenge assessment** — whether the idea fits the official Barq challenge the team chose:
   `aligned`, `partial`, `misaligned` or `needs_clarification`. It quotes Barq's official question.
   A suggested alternative challenge is only a suggestion; it never changes the team's choice.
3. **Evidence** — exact quotes from the application, each with its source (`SOURCE-3` and so on).
   Every quote has been checked to exist word for word. That proves the team wrote it, not that it
   is true: all answers are self-reported.
4. **Criterion ratings** — for each criterion of the approved rubric, a rating from 0 to 4, the
   rubric description it matched, why, what was missing, and any contradictions.
5. **Unknowns and questions** — what the application does not say, and questions you might ask.
6. **Warnings** — for example, possible instructions hidden in an answer. A warning is a reason to
   look, never an accusation.

## "Not enough evidence" is not a negative

When a criterion says **not enough evidence**, the tool could not find an answer that lets it rate
that criterion. It is **not** a zero and **not** a mark against the team. It means a person needs to
look. Such a team is not given a total score and is not ranked; it goes to the **needs human
review** list.

Also not negatives:

- An empty optional answer: `worked_together_details`, `profile_urls`, `team_file`, `challenge_2`.
- Writing in Arabic, English or both.
- A smaller team, or no previous hackathons.

## The "needs human review" list

These teams were not scored by the tool. Each comes with a reason, for example:

- `incomplete_team` — fewer members registered than the team size, or the team is marked incomplete.
- `missing_required_answer` — the idea (`team_idea`), or a member's `responsibility` or
  `best_project`, is empty (the field is named). An empty prototype plan is never a reason: that
  question is no longer asked.
- `conflicting_team_fields` — the export shows different team answers on different member rows.
- `not_scorable` — the model could not assess a required criterion.
- `idea too unclear to judge challenge relevance` — the idea does not say enough to tell whether it
  fits the chosen challenge. Read the idea and decide, or ask the team.
- `unresolved_tie in the borderline band` — two teams are exactly level near the cut.

Look at each one yourself. Nobody on this list is cut by the tool.

## Recording your decision

After a shortlist run you get a folder `shortlist-<date>` with:

- `decisions.csv` — one row per ranked team: rank, score, band (`clearly_in`, `borderline`,
  `clearly_out`), whether the tool proposed it, and two empty columns: **organiser_decision** and
  **organiser_reason**.
- `needs-human-review.csv` — the teams above, with the same two empty columns.
- `decision-records.json` — for every team: rank, score per criterion, the quotes relied on, the
  versions used, and a plain-language summary you can use to answer "why weren't we selected?".

Fill in **organiser_decision** (for example `selected`, `not selected`, `waitlist`) and a short
**organiser_reason** for every team, including those on the review list. Spend most of your time on
the borderline band. Keep the filled-in files: they are the record of what people decided.

When answering a team that asks why it was not selected, use the plain-language summary as a
starting point, check it against the quotes, and add your own reason. Do not quote the tool as the
decision-maker: the decision is the organisers'.

## Privacy while reviewing

- Do not paste report contents into chat tools or outside AI services.
- Do not add names or contact details to your notes or reasons.
- If you spot a name or contact detail that was not hidden, stop and tell the person running the
  tool. They add it to the redaction list and re-run the preview.
