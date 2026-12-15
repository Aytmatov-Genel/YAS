CREATE TABLE military_council_sessions(
 id TEXT PRIMARY KEY,
 state_id TEXT NOT NULL REFERENCES states(id),
 kind TEXT NOT NULL CHECK(kind IN('chief_appointment','commander_appointment','marshal_appointment','general_promotion')),
 candidate_id TEXT NOT NULL REFERENCES citizens(id),
 municipality_id TEXT REFERENCES municipalities(id),
 opened_by TEXT NOT NULL REFERENCES citizens(id),
 chair_id TEXT NOT NULL REFERENCES citizens(id),
 chair_title TEXT NOT NULL,
 opened_at INTEGER NOT NULL,
 expires_at INTEGER NOT NULL,
 status TEXT NOT NULL CHECK(status IN('open','awaiting_decision','passed','rejected','expired','cancelled')),
 result TEXT,
 closed_at INTEGER,
 member_count INTEGER NOT NULL DEFAULT 0,
 quorum INTEGER NOT NULL DEFAULT 0,
 yes_votes INTEGER NOT NULL DEFAULT 0,
 no_votes INTEGER NOT NULL DEFAULT 0,
 abstentions INTEGER NOT NULL DEFAULT 0,
 CHECK((kind='commander_appointment' AND municipality_id IS NOT NULL) OR (kind<>'commander_appointment' AND municipality_id IS NULL))
) STRICT;
CREATE INDEX military_council_sessions_state ON military_council_sessions(state_id,status,opened_at DESC);
CREATE UNIQUE INDEX military_council_pending_state ON military_council_sessions(state_id) WHERE status IN('open','awaiting_decision');
CREATE TABLE military_council_members(
 session_id TEXT NOT NULL REFERENCES military_council_sessions(id) ON DELETE CASCADE,
 citizen_id TEXT NOT NULL REFERENCES citizens(id),
 seat TEXT NOT NULL,
 PRIMARY KEY(session_id,citizen_id,seat)
) STRICT;
CREATE INDEX military_council_members_citizen ON military_council_members(citizen_id,session_id);
CREATE TABLE military_council_votes(
 session_id TEXT NOT NULL REFERENCES military_council_sessions(id) ON DELETE CASCADE,
 citizen_id TEXT NOT NULL REFERENCES citizens(id),
 choice TEXT NOT NULL CHECK(choice IN('yes','no','abstain')),
 created_at INTEGER NOT NULL,
 PRIMARY KEY(session_id,citizen_id)
) STRICT;
CREATE TABLE army_commander_terms(
 state_id TEXT NOT NULL,
 municipality_id TEXT NOT NULL,
 citizen_id TEXT NOT NULL REFERENCES citizens(id),
 appointed_at INTEGER NOT NULL,
 term_ends_at INTEGER NOT NULL,
 PRIMARY KEY(state_id,municipality_id),
 FOREIGN KEY(state_id,municipality_id) REFERENCES army_commanders(state_id,municipality_id) ON DELETE CASCADE
) STRICT;
CREATE INDEX army_commander_terms_due ON army_commander_terms(term_ends_at);
CREATE TABLE military_council_marshals(
 state_id TEXT PRIMARY KEY REFERENCES states(id),
 citizen_id TEXT NOT NULL UNIQUE REFERENCES citizens(id),
 appointed_at INTEGER NOT NULL,
 term_ends_at INTEGER NOT NULL,
 session_id TEXT REFERENCES military_council_sessions(id)
) STRICT;
CREATE INDEX military_council_marshals_due ON military_council_marshals(term_ends_at);
