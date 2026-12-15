import { sample } from './world.ts';

const { store, council } = sample();
try {
  const { sessionId } = council.open('ece', 'proposal', 'ada', {
    kind: 'chief_appointment',
    citizenId: 'arda',
  });
  council.vote('deniz', 'vote-1', sessionId, { choice: 'yes' });
  council.vote('ece', 'vote-2', sessionId, { choice: 'yes' });
  const result = council.finalize('deniz', 'decision', sessionId);
  const { sessions, chief } = council.view('deniz', 'ada');
  const { label, yesVotes, noVotes, abstentions, quorum } = sessions[0];
  console.log(
    JSON.stringify(
      { label, yesVotes, noVotes, abstentions, quorum, status: result.status, chief: chief?.name },
      null,
      2,
    ),
  );
} finally {
  store.close();
}
