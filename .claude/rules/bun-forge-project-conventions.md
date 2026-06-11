---
paths:
  - "src/**/*.ts"
---

## src/ Conventions

- Runtime: Bun; ESM-only imports with explicit `.js` extensions
- Layer discipline: core (0) → pipeline (1) → locator (2) → loop (3), with cli on top; never import a higher layer from a lower one
- Leaf imports only — no barrel files inside src/; external consumers import from src/index.ts
- Types with runtime validation live in core/schema.ts (Effect Schema); core/types.ts re-exports them — don't duplicate definitions
- If the repo layout changes, update lefthook.yml globs and validation scripts in the same change
