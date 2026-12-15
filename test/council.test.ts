import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { sample } from '../examples/world.ts';
import { type SessionKind, MILITARY_COUNCIL as terms } from '../src/council.ts';

function setup(t: TestContext) {
  let time = 0;
  const { store, council: c } = sample(() => time);
  t.after(() => store.close());
  let seq = 0;
  const open = (kind: SessionKind = 'chief_appointment', citizenId = 'arda') =>
    c.open('ece', String(++seq), 'ada', {
      kind,
      citizenId,
      municipalityId: kind === 'commander_appointment' ? 'north' : null,
    }).sessionId;
  const vote = (id: string, actor: string, choice = 'yes') =>
    c.vote(actor, String(++seq), id, { choice });
  const finish = (id: string) => c.finalize('deniz', String(++seq), id);
  const view = () => c.view('deniz', 'ada');
  function pass(kind: SessionKind, person = 'arda') {
    const id = open(kind, person);
    for (const member of view().sessions[0].members) vote(id, member.citizen_id);
    assert.equal(finish(id).status, 'passed');
  }
  return {
    store,
    c,
    open,
    vote,
    finish,
    view,
    pass,
    advance: (ms: number) => {
      time += ms;
      c.tick();
    },
  };
}

test('chair signs after all votes and the appointment expires exactly on day 28', (t) => {
  const { pass, view, advance } = setup(t);
  pass('chief_appointment');
  assert.equal(view().chief?.name, 'Arda');
  advance(terms.chiefTermMs - 1);
  assert.ok(view().chief);
  advance(1);
  assert.equal(view().chief, null);
});

test('a regional appointment creates a seat for 28 days', (t) => {
  const { pass, view, advance } = setup(t);
  pass('commander_appointment', 'duru');
  assert.equal(view().commands[0].commanderId, 'duru');
  assert.equal(view().seats.length, 3);
  advance(terms.commanderTermMs);
  assert.equal(view().commands[0].commanderId, null);
  assert.equal(view().seats.length, 2);
});

test('marshal requires three victories and serves for 56 days', (t) => {
  const { store, open, pass, view, advance } = setup(t);
  store.run("UPDATE citizens SET victories=2 WHERE id='arda'");
  assert.throws(() => open('marshal_appointment'), { code: 'VICTORIES_REQUIRED' });
  assert.equal(view().sessions.length, 0);
  store.run("UPDATE citizens SET victories=3 WHERE id='arda'");
  pass('marshal_appointment');
  assert.equal(view().marshal?.citizenId, 'arda');
  advance(terms.marshalTermMs);
  assert.equal(view().marshal, null);
});

test('promotion advances once and consumes eligibility', (t) => {
  const { pass, store, open } = setup(t);
  pass('general_promotion', 'can');
  assert.equal(store.get("SELECT rank FROM citizens WHERE id='can'")?.rank, 1);
  assert.throws(() => open('general_promotion', 'can'), { code: 'PROMOTION_REQUIREMENTS' });
});

test('a candidate with a seat cannot vote on their own promotion', (t) => {
  const { open, view, vote, finish } = setup(t);
  const id = open('general_promotion', 'ece');
  assert.equal(view().sessions[0].memberCount, 1);
  assert.throws(() => vote(id, 'ece'), { code: 'CANDIDATE_CANNOT_VOTE' });
  vote(id, 'deniz');
  assert.equal(finish(id).status, 'passed');
});

test('request replay is safe, conflicting reuse fails, duplicate ballots fail', (t) => {
  const { c, open, vote, view } = setup(t);
  const id = open();
  const cast = () => c.vote('ece', 'key', id, { choice: 'yes' });
  assert.deepEqual(cast(), cast());
  assert.throws(() => c.vote('ece', 'key', id, { choice: 'no' }), { code: 'KEY_CONFLICT' });
  assert.throws(() => vote(id, 'ece'), { code: 'ALREADY_VOTED' });
  assert.equal(view().sessions[0].yesVotes, 1);
});

test('tie rejects, abstention counts for quorum only', (t) => {
  const { open, vote, finish, view } = setup(t);
  let id = open();
  vote(id, 'deniz');
  vote(id, 'ece', 'no');
  assert.equal(finish(id).result, 'tie');
  assert.equal(view().chief, null);
  id = open();
  vote(id, 'deniz');
  vote(id, 'ece', 'abstain');
  assert.equal(finish(id).status, 'passed');
});

test('no quorum at the deadline expires without appointment', (t) => {
  const { open, vote, finish, advance, view } = setup(t);
  const id = open();
  vote(id, 'ece');
  assert.throws(() => finish(id), { code: 'VOTE_INCOMPLETE' });
  advance(terms.sessionMs);
  assert.equal(vote(id, 'deniz').status, 'expired');
  assert.equal(view().sessions[0].result, 'no_quorum');
  assert.equal(view().chief, null);
});

test('partial turnout with quorum waits for an explicit decision', (t) => {
  const { pass, open, vote, advance, view, finish } = setup(t);
  pass('commander_appointment', 'duru');
  const id = open();
  vote(id, 'deniz');
  vote(id, 'ece');
  advance(terms.sessionMs);
  assert.equal(view().sessions[0].status, 'awaiting_decision');
  assert.equal(view().chief, null);
  assert.equal(finish(id).status, 'passed');
});

test('a change of chair cancels a pending session', (t) => {
  const { store, open, c, view } = setup(t);
  open();
  store.run("UPDATE states SET chair_id='can'");
  c.tick();
  assert.equal(view().sessions[0].result, 'chair_changed');
});

test('only active original members count', (t) => {
  const { store, open, vote, view } = setup(t);
  const id = open();
  vote(id, 'ece');
  store.run("UPDATE states SET defense_id='can'");
  assert.throws(() => vote(id, 'can'), { code: 'NOT_COUNCIL_MEMBER' });
  assert.equal(view().sessions[0].yesVotes, 0);
});

test('ineligibility prevents the appointment even after unanimous votes', (t) => {
  const { store, open, vote, finish, view } = setup(t);
  const id = open();
  vote(id, 'deniz');
  vote(id, 'ece');
  store.run("UPDATE citizens SET active=0 WHERE id='arda'");
  assert.equal(finish(id).result, 'candidate_ineligible');
  assert.equal(view().chief, null);
});

test('permissions, incompatible offices and concurrent proposals', (t) => {
  const { c, open, vote, pass } = setup(t);
  assert.throws(() => c.open('can', 'p', 'ada', { kind: 'chief_appointment', citizenId: 'arda' }), {
    code: 'NOT_COUNCIL_MEMBER',
  });
  pass('chief_appointment');
  assert.throws(() => open('marshal_appointment'), { code: 'OFFICE_CONFLICT' });
  const id = open('commander_appointment', 'duru');
  assert.throws(() => open(), { code: 'SESSION_PENDING' });
  assert.throws(() => vote(id, 'can'), { code: 'NOT_COUNCIL_MEMBER' });
  assert.throws(() => c.finalize('ece', 'f', id), { code: 'NOT_COUNCIL_CHAIR' });
  assert.throws(() => c.cancel('can', 'x', id), { code: 'NOT_SESSION_OWNER' });
  assert.equal(c.cancel('ece', 'x', id).status, 'cancelled');
});

test('failed event recording rolls back the entire decision', (t) => {
  const { store, open, vote, finish, view } = setup(t);
  const id = open();
  vote(id, 'deniz');
  vote(id, 'ece');
  store.run(
    "CREATE TRIGGER reject_event BEFORE INSERT ON events BEGIN SELECT RAISE(ABORT,'unavailable'); END",
  );
  assert.throws(() => finish(id), /unavailable/);
  assert.equal(view().chief, null);
  assert.equal(view().sessions[0].status, 'open');
  store.run('DROP TRIGGER reject_event');
  assert.equal(finish(id).status, 'passed');
});
