import { Store } from '../src/store.ts';
import { MilitaryCouncil } from '../src/council.ts';

export function sample(now: () => number = Date.now) {
  const store = new Store(':memory:', now);
  store.run("INSERT INTO states(id,chair_id,defense_id) VALUES('ada','deniz','ece')");
  store.run("INSERT INTO municipalities VALUES('north','ada','Kuzey')");
  for (const [id, name, rank] of [
    ['deniz', 'Deniz', 0],
    ['ece', 'Ece', 0],
    ['arda', 'Arda', 3],
    ['duru', 'Duru', 1],
    ['can', 'Can', 0],
  ] as const) {
    store.run(
      "INSERT INTO citizens(id,state_id,name,active,diploma,rank,victories,promotion_ready) VALUES(?,'ada',?,1,1,?,3,1)",
      id,
      name,
      rank,
    );
  }
  return { store, council: new MilitaryCouncil(store) };
}
