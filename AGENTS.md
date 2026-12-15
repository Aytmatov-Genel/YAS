# Working on YAŞ

Use Node.js 24 or newer. Run `npm test` and `npm run demo` from the repository root. No install or credentials are required.

- Start with examples/session.ts and examples/world.ts. Keep fixtures synthetic.
- src/council.ts owns election rules. src/store.ts owns transactions, the clock and request replay. SQL schema files are loaded relative to the module.
- Exercise changes with an injected clock. Check membership changes, candidate exclusion, exact deadlines and rollback. Never infer an approval from time passing.
- Keep the Turkish and English guides consistent. Preserve the MIT notice.
