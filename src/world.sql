-- Minimal simulation data. All identifiers are local to the host application.
CREATE TABLE states(
 id TEXT PRIMARY KEY, chair_id TEXT, defense_id TEXT,
 title TEXT NOT NULL DEFAULT 'Yürütme Başkanı'
) STRICT;
CREATE TABLE municipalities(
 id TEXT PRIMARY KEY, state_id TEXT NOT NULL REFERENCES states(id), name TEXT NOT NULL
) STRICT;
CREATE TABLE citizens(
 id TEXT PRIMARY KEY, state_id TEXT NOT NULL REFERENCES states(id), name TEXT NOT NULL,
 active INTEGER NOT NULL DEFAULT 0 CHECK(active IN(0,1)),
 diploma INTEGER NOT NULL DEFAULT 0 CHECK(diploma IN(0,1)),
 rank INTEGER NOT NULL DEFAULT 0 CHECK(rank BETWEEN 0 AND 4),
 victories INTEGER NOT NULL DEFAULT 0 CHECK(victories>=0),
 promotion_ready INTEGER NOT NULL DEFAULT 0 CHECK(promotion_ready IN(0,1))
) STRICT;
CREATE TABLE army_chiefs(
 state_id TEXT PRIMARY KEY REFERENCES states(id), citizen_id TEXT NOT NULL REFERENCES citizens(id),
 appointed_by TEXT NOT NULL REFERENCES citizens(id)
) STRICT;
CREATE TABLE army_chief_terms(
 state_id TEXT PRIMARY KEY REFERENCES army_chiefs(state_id) ON DELETE CASCADE,
 citizen_id TEXT NOT NULL REFERENCES citizens(id), term_ends_at INTEGER NOT NULL
) STRICT;
CREATE TABLE army_commanders(
 state_id TEXT NOT NULL REFERENCES states(id), municipality_id TEXT NOT NULL REFERENCES municipalities(id),
 citizen_id TEXT NOT NULL REFERENCES citizens(id), appointed_by TEXT NOT NULL REFERENCES citizens(id),
 PRIMARY KEY(state_id,municipality_id)
) STRICT;
CREATE TABLE commands(
 actor TEXT NOT NULL, request_id TEXT NOT NULL, signature TEXT NOT NULL,
 response TEXT NOT NULL, PRIMARY KEY(actor,request_id)
) STRICT;
CREATE TABLE events(
 id INTEGER PRIMARY KEY, created_at INTEGER NOT NULL, channel TEXT NOT NULL,
 topic TEXT NOT NULL, payload TEXT NOT NULL
) STRICT;
