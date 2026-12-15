# YAŞ · Council voting engine

This standalone edition of my original council design models four decisions in a multiplayer simulation. A chief or regional commander serves 28 days, a marshal serves 56 days, and a promotion advances one rank. The host supplies citizens, offices and promotion eligibility.

Run `npm run demo` and `npm test` with Node.js 24 or newer. No installation or external service is required. The [example](examples/session.ts) nominates Arda, records two votes and signs the appointment.

## Design

- **Eligibility changes during a vote.** Only current members from the opening roster count. The candidate cannot vote. A change of chair or loss of eligibility cancels a pending session.
- **Timing matters.** A vote lasts 24 hours. An absolute majority must participate, including abstentions. A tie rejects the proposal. Once everyone votes or a quorum survives the deadline, the chair can finalize.
- **Retries must be harmless.** Each write uses an actor and request key. SQLite commits the outcome and event together. A [regression test](test/council.test.ts) deliberately fails event insertion to check rollback.

Use [sample data](examples/world.ts) to explore the API. Pass a new file path to `Store` for persistence. Call `tick()` periodically to process deadlines. This library expects a trusted host to authenticate the actor, protect read access to named votes and maintain eligibility. SQL helpers belong on the server.

[Turkish documentation](README.md) · [MIT license](LICENSE)
