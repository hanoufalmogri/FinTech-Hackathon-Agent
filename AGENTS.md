# Independent team evaluator

Do not modify or connect to the barq-hackahon website or database. Use synthetic fixtures for tests.
Never commit applicant data or credentials. All model traffic must pass through src/core/model.ts
and its final privacy check. No real model calls without user authorization and a reviewed preview
hash. Rubric v2-2026-12 is approved; change criteria, anchors or weights only with the organisers'
explicit approval. Run npm test, npm run typecheck, npm run lint and npm run format:check after code
changes.
