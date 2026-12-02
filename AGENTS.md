# Independent team evaluator

Do not modify or connect to the barq-hackahon website or database. Use synthetic fixtures for tests.
Never commit applicant data or credentials. All model traffic must pass through src/core/model.ts
and its final privacy check. No real model calls without user authorization and a reviewed preview
hash. Keep the rubric pending until the organizer explicitly approves criteria, anchors and weights.
Run npm test, npm run typecheck, npm run lint and npm run format:check after code changes.
