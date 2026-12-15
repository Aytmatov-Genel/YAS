import { randomUUID } from 'node:crypto';
import {
  Store,
  GameError,
  requireThat,
  expireArmyChief,
  installArmyChief,
  requireSingleOffice,
  publish,
} from './store.ts';

export const MILITARY_COUNCIL = Object.freeze({
  sessionMs: 24 * 3_600_000,
  chiefTermMs: 28 * 86_400_000,
  commanderTermMs: 28 * 86_400_000,
  marshalTermMs: 56 * 86_400_000,
  historyLimit: 12,
});
export type SessionKind =
  'chief_appointment' | 'commander_appointment' | 'marshal_appointment' | 'general_promotion';
export type VoteChoice = 'yes' | 'no' | 'abstain';
type SessionStatus = 'open' | 'awaiting_decision' | 'passed' | 'rejected' | 'expired' | 'cancelled';
interface Chair {
  citizenId: string;
  name: string;
  title: string;
  electionId: string | null;
  role: string;
}
interface Seat {
  citizenId: string;
  name: string;
  seat: string;
  title: string;
  termEndsAt: number | null;
}
interface CouncilSession {
  id: string;
  state_id: string;
  kind: SessionKind;
  candidate_id: string;
  municipality_id: string | null;
  opened_by: string;
  chair_id: string;
  chair_title: string;
  opened_at: number;
  expires_at: number;
  status: SessionStatus;
  result: string | null;
  closed_at: number | null;
  member_count: number;
  quorum: number;
  yes_votes: number;
  no_votes: number;
  abstentions: number;
}
interface Vote {
  citizen_id: string;
  choice: VoteChoice;
  created_at: number;
}
interface CouncilTally {
  memberCount: number;
  quorum: number;
  yesVotes: number;
  noVotes: number;
  abstentions: number;
}
interface Candidate {
  citizenId: string;
  name: string;
  rank: number;
  rankTitle: string;
  careerClass: number;
}

const labelOf = (kind: SessionKind): string =>
  ({
    chief_appointment: 'Genelkurmay başkanı ataması',
    commander_appointment: 'Bölge komutanı ataması',
    marshal_appointment: 'Mareşal ataması',
    general_promotion: 'General rütbesi terfisi',
  })[kind];
const seatTitle = (seat: string): string =>
  (
    ({
      chair: 'YAŞ Başkanı',
      defense_minister: 'Savunma Bakanı',
      general_staff_chief: 'Genelkurmay Başkanı',
      marshal: 'Mareşal',
    }) as Record<string, string>
  )[seat] ??
  (seat.startsWith('regional_commander:')
    ? `Bölge Komutanı · ${seat.slice('regional_commander:'.length)}`
    : seat);
const voteChoice = (value: unknown): value is VoteChoice =>
  value === 'yes' || value === 'no' || value === 'abstain';
const sessionKind = (value: unknown): value is SessionKind =>
  value === 'chief_appointment' ||
  value === 'commander_appointment' ||
  value === 'marshal_appointment' ||
  value === 'general_promotion';

export class MilitaryCouncil {
  private readonly s: Store;
  constructor(store: Store) {
    this.s = store;
  }
  private stateOf(citizen: string): string | null {
    return (
      this.s.get<{ state_id: string }>('SELECT state_id FROM citizens WHERE id=?', citizen)
        ?.state_id ?? null
    );
  }
  private chair(state: string): Chair | null {
    const row = this.s.get<{ id: string; name: string; title: string }>(
      'SELECT c.id,c.name,s.title FROM states s JOIN citizens c ON c.id=s.chair_id AND c.state_id=s.id WHERE s.id=?',
      state,
    );
    return row
      ? { citizenId: row.id, name: row.name, title: row.title, electionId: null, role: 'executive' }
      : null;
  }
  private addSeat(
    out: Seat[],
    state: string,
    citizenId: string | null | undefined,
    seat: string,
    termEndsAt: number | null = null,
  ): void {
    if (!citizenId || this.stateOf(citizenId) !== state) return;
    const name = this.s.get<{ name: string }>(
      'SELECT name FROM citizens WHERE id=?',
      citizenId,
    )?.name;
    if (!name) return;
    out.push({ citizenId, name, seat, title: seatTitle(seat), termEndsAt });
  }
  private seats(state: string): Seat[] {
    const out: Seat[] = [],
      chair = this.chair(state);
    this.addSeat(out, state, chair?.citizenId, 'chair');
    const cabinet = this.s.get<{ defense_id: string | null }>(
      'SELECT defense_id FROM states WHERE id=?',
      state,
    );
    this.addSeat(out, state, cabinet?.defense_id, 'defense_minister');
    const chief = this.s.get<{ citizen_id: string; term_ends_at: number }>(
      'SELECT a.citizen_id,t.term_ends_at FROM army_chiefs a LEFT JOIN army_chief_terms t ON t.state_id=a.state_id AND t.citizen_id=a.citizen_id WHERE a.state_id=? AND (t.term_ends_at IS NULL OR t.term_ends_at>?)',
      state,
      this.s.clock(),
    );
    this.addSeat(out, state, chief?.citizen_id, 'general_staff_chief', chief?.term_ends_at ?? null);
    for (const row of this.s.all<{
      citizen_id: string;
      municipality: string;
      term_ends_at: number | null;
    }>(
      'SELECT a.citizen_id,m.name municipality,t.term_ends_at FROM army_commanders a JOIN municipalities m ON m.id=a.municipality_id LEFT JOIN army_commander_terms t ON t.state_id=a.state_id AND t.municipality_id=a.municipality_id AND t.citizen_id=a.citizen_id WHERE a.state_id=? AND (t.term_ends_at IS NULL OR t.term_ends_at>?) ORDER BY m.name',
      state,
      this.s.clock(),
    ))
      this.addSeat(
        out,
        state,
        row.citizen_id,
        `regional_commander:${row.municipality}`,
        row.term_ends_at,
      );
    for (const row of this.s.all<{ citizen_id: string; term_ends_at: number }>(
      'SELECT citizen_id,term_ends_at FROM military_council_marshals WHERE state_id=? AND term_ends_at>? ',
      state,
      this.s.clock(),
    ))
      this.addSeat(out, state, row.citizen_id, 'marshal', row.term_ends_at);
    return out;
  }
  private canPropose(actor: string, state: string, seats = this.seats(state)): boolean {
    return seats.some(
      (seat) =>
        seat.citizenId === actor &&
        ['chair', 'defense_minister', 'general_staff_chief'].includes(seat.seat),
    );
  }
  private activeService(citizen: string, state: string): boolean {
    return Boolean(
      this.s.get('SELECT 1 FROM citizens WHERE id=? AND state_id=? AND active=1', citizen, state),
    );
  }
  private educated(citizen: string) {
    return Boolean(this.s.get('SELECT 1 FROM citizens WHERE id=? AND diploma=1', citizen));
  }
  private rankTitle(rank: number) {
    return ['Albay', 'Tuğgeneral', 'Tümgeneral', 'Korgeneral', 'Orgeneral'][rank] ?? String(rank);
  }
  private topRank(state: string) {
    return this.s.get<{ top: number }>(
      'SELECT coalesce(max(rank),0) top FROM citizens WHERE state_id=? AND active=1',
      state,
    )!.top;
  }
  private promotionEligible(citizen: string, state: string) {
    return Boolean(
      this.s.get(
        'SELECT 1 FROM citizens WHERE id=? AND state_id=? AND active=1 AND promotion_ready=1 AND rank<4',
        citizen,
        state,
      ),
    );
  }
  private validateCandidate(
    state: string,
    kind: SessionKind,
    citizen: string,
    municipality: string | null,
  ): void {
    requireThat(
      this.stateOf(citizen) === state,
      'FOREIGN_CANDIDATE',
      'Aday bu devletin gerçek oyuncusu olmalı.',
      409,
    );
    if (kind === 'chief_appointment') {
      requireThat(
        this.activeService(citizen, state),
        'NOT_ENLISTED',
        'Genelkurmay adayı etkin askerlik hizmetinde olmalı.',
        409,
      );
      const rank =
        this.s.get<{ rank: number }>('SELECT rank FROM citizens WHERE id=?', citizen)?.rank ?? -1;
      requireThat(
        rank === this.topRank(state),
        'RANK_NOT_HIGHEST',
        'Genelkurmay başkanı devletteki en yüksek etkin rütbeyi taşımalı.',
        409,
      );
      requireThat(
        this.educated(citizen),
        'EDUCATION_REQUIRED',
        'Askerî eğitim diploması gerekli.',
        409,
      );
      requireSingleOffice(this.s, state, citizen, 'army_chief');
      return;
    }
    if (kind === 'commander_appointment') {
      requireThat(
        typeof municipality === 'string' &&
          this.s.get('SELECT 1 FROM municipalities WHERE id=? AND state_id=?', municipality, state),
        'NOT_FOUND',
        'Devletin askerî bölgesi gerekli.',
        404,
      );
      requireThat(
        this.activeService(citizen, state) &&
          this.s.get<{ rank: number }>('SELECT rank FROM citizens WHERE id=?', citizen)!.rank >= 1,
        'GENERAL_REQUIRED',
        'Bölge komutanı için etkin hizmet ve general kariyer sınıfı gerekli.',
        409,
      );
      requireThat(
        this.educated(citizen),
        'EDUCATION_REQUIRED',
        'Askerî eğitim diploması gerekli.',
        409,
      );
      requireSingleOffice(this.s, state, citizen, 'army_commander');
      return;
    }
    if (kind === 'marshal_appointment') {
      requireThat(
        this.activeService(citizen, state) &&
          this.s.get<{ rank: number }>('SELECT rank FROM citizens WHERE id=?', citizen)!.rank >= 1,
        'GENERAL_REQUIRED',
        'Mareşal için etkin hizmet ve general kariyer sınıfı gerekli.',
        409,
      );
      const victories =
        this.s.get<{ n: number }>('SELECT victories n FROM citizens WHERE id=?', citizen)?.n ?? 0;
      requireThat(victories >= 3, 'VICTORIES_REQUIRED', 'En az üç kazanılmış savaş gerekli.', 409);
      requireThat(
        this.educated(citizen),
        'EDUCATION_REQUIRED',
        'Askerî eğitim diploması gerekli.',
        409,
      );
      requireSingleOffice(this.s, state, citizen, 'marshal');
      return;
    }
    requireThat(
      this.promotionEligible(citizen, state),
      'PROMOTION_REQUIREMENTS',
      'General terfisinin askerlik, rütbe süresi ve hizmet şartları tamamlanmalı.',
      409,
    );
  }
  private candidates(state: string, kind: SessionKind, chairId: string): Candidate[] {
    const rows = this.s.all<{ id: string; name: string; rank: number; career_class: number }>(
      'SELECT id,name,rank,CASE WHEN rank>0 THEN 3 ELSE 2 END career_class FROM citizens WHERE active=1 AND state_id=? AND id<>? ORDER BY rank DESC,name,id',
      state,
      chairId,
    );
    const chiefRank = this.topRank(state);
    return rows
      .filter((row) => {
        const candidateKind =
          kind === 'chief_appointment'
            ? 'chief_appointment'
            : kind === 'commander_appointment'
              ? 'commander_appointment'
              : kind === 'marshal_appointment'
                ? 'marshal_appointment'
                : 'general_promotion';
        if (kind === 'chief_appointment' && row.rank !== chiefRank) return false;
        if (kind === 'commander_appointment' && row.career_class < 3) return false;
        if (kind === 'marshal_appointment' && row.career_class < 3) return false;
        if (kind === 'general_promotion' && !this.promotionEligible(row.id, state)) return false;
        if (kind !== 'general_promotion' && !this.educated(row.id)) return false;
        if (
          kind === 'marshal_appointment' &&
          (this.s.get<{ n: number }>('SELECT victories n FROM citizens WHERE id=?', row.id)?.n ??
            0) < 3
        )
          return false;
        if (kind === 'general_promotion') return true;
        try {
          requireSingleOffice(
            this.s,
            state,
            row.id,
            candidateKind === 'chief_appointment'
              ? 'army_chief'
              : candidateKind === 'commander_appointment'
                ? 'army_commander'
                : 'marshal',
          );
          return true;
        } catch (error) {
          if (error instanceof GameError) return false;
          throw error;
        }
      })
      .map((row) => ({
        citizenId: row.id,
        name: row.name,
        rank: row.rank,
        rankTitle: this.rankTitle(row.rank),
        careerClass: row.career_class,
      }));
  }
  view(actor: string, state: string) {
    requireThat(
      typeof state === 'string' && this.s.get('SELECT 1 FROM states WHERE id=?', state),
      'NOT_FOUND',
      'Devlet bulunamadı.',
      404,
    );
    const seats = this.seats(state),
      chair = this.chair(state),
      rows = this.s.all<CouncilSession>(
        'SELECT * FROM military_council_sessions WHERE state_id=? ORDER BY opened_at DESC,rowid DESC LIMIT ?',
        state,
        MILITARY_COUNCIL.historyLimit,
      );
    const sessions = rows.map((session) => {
      const members = this.s.all<{ citizen_id: string; name: string; seat: string }>(
        'SELECT m.citizen_id,c.name,m.seat FROM military_council_members m JOIN citizens c ON c.id=m.citizen_id WHERE m.session_id=? ORDER BY m.seat,c.name',
        session.id,
      );
      const votes = this.s.all<Vote & { name: string }>(
        'SELECT v.citizen_id,v.choice,v.created_at,c.name FROM military_council_votes v JOIN citizens c ON c.id=v.citizen_id WHERE v.session_id=? ORDER BY v.created_at,c.name',
        session.id,
      );
      const tally = this.sessionTally(session);
      const active = this.activeMemberIds(session),
        activeVotes = votes.filter((vote) => active.includes(vote.citizen_id)),
        allVoted = this.allActiveMembersVoted(session);
      return {
        ...session,
        label: labelOf(session.kind),
        candidateName:
          this.s.get<{ name: string }>('SELECT name FROM citizens WHERE id=?', session.candidate_id)
            ?.name ?? session.candidate_id,
        municipalityName: session.municipality_id
          ? (this.s.get<{ name: string }>(
              'SELECT name FROM municipalities WHERE id=?',
              session.municipality_id,
            )?.name ?? null)
          : null,
        memberCount: tally.memberCount,
        quorum: tally.quorum,
        yesVotes: tally.yesVotes,
        noVotes: tally.noVotes,
        abstentions: tally.abstentions,
        members: members.map((member) => ({ ...member, title: seatTitle(member.seat) })),
        votes: session.status === 'open' ? activeVotes : votes,
        myChoice: votes.find((vote) => vote.citizen_id === actor)?.choice ?? null,
        mayVote:
          session.status === 'open' &&
          session.expires_at > this.s.clock() &&
          session.chair_id === chair?.citizenId &&
          !votes.some((vote) => vote.citizen_id === actor) &&
          active.includes(actor),
        mayFinalize:
          (session.status === 'awaiting_decision' || (session.status === 'open' && allVoted)) &&
          chair?.citizenId === actor &&
          session.chair_id === actor,
        allVoted,
      };
    });
    const municipalities = this.s.all<{ id: string; name: string }>(
      'SELECT id,name FROM municipalities WHERE state_id=? ORDER BY name',
      state,
    );
    const commands = municipalities.map((municipality) => {
      const officer = this.s.get<{ citizen_id: string; name: string; term_ends_at: number | null }>(
        'SELECT a.citizen_id,c.name,t.term_ends_at FROM army_commanders a JOIN citizens c ON c.id=a.citizen_id LEFT JOIN army_commander_terms t ON t.state_id=a.state_id AND t.municipality_id=a.municipality_id AND t.citizen_id=a.citizen_id WHERE a.state_id=? AND a.municipality_id=? AND (t.term_ends_at IS NULL OR t.term_ends_at>?)',
        state,
        municipality.id,
        this.s.clock(),
      );
      return {
        ...municipality,
        commanderId: officer?.citizen_id ?? null,
        commanderName: officer?.name ?? null,
        termEndsAt: officer?.term_ends_at ?? null,
      };
    });
    const chief = this.s.get<{ citizen_id: string; name: string; term_ends_at: number | null }>(
      'SELECT a.citizen_id,c.name,t.term_ends_at FROM army_chiefs a JOIN citizens c ON c.id=a.citizen_id LEFT JOIN army_chief_terms t ON t.state_id=a.state_id AND t.citizen_id=a.citizen_id WHERE a.state_id=? AND (t.term_ends_at IS NULL OR t.term_ends_at>?)',
      state,
      this.s.clock(),
    );
    const marshal = this.s.get<{ citizen_id: string; name: string; term_ends_at: number }>(
      'SELECT a.citizen_id,c.name,a.term_ends_at FROM military_council_marshals a JOIN citizens c ON c.id=a.citizen_id WHERE a.state_id=? AND a.term_ends_at>?',
      state,
      this.s.clock(),
    );
    const defenseMinister = seats.find((seat) => seat.seat === 'defense_minister') ?? null;
    const kinds: SessionKind[] = [
      'chief_appointment',
      'commander_appointment',
      'marshal_appointment',
      'general_promotion',
    ];
    const proposalKinds = chair && this.canPropose(actor, state, seats) ? kinds : [];
    const eligible = (kind: SessionKind) =>
      chair && proposalKinds.includes(kind) ? this.candidates(state, kind, chair.citizenId) : [];
    return {
      stateId: state,
      title: 'Yüksek Askerî Şûra (YAŞ)',
      chair,
      reportsTo: chair?.title ?? null,
      available: Boolean(chair),
      sessionDurationMs: MILITARY_COUNCIL.sessionMs,
      terms: {
        chiefMs: MILITARY_COUNCIL.chiefTermMs,
        commanderMs: MILITARY_COUNCIL.commanderTermMs,
        marshalMs: MILITARY_COUNCIL.marshalTermMs,
      },
      seats,
      defenseMinister: defenseMinister
        ? { citizenId: defenseMinister.citizenId, name: defenseMinister.name }
        : null,
      chief: chief
        ? { citizenId: chief.citizen_id, name: chief.name, termEndsAt: chief.term_ends_at }
        : null,
      marshal: marshal
        ? { citizenId: marshal.citizen_id, name: marshal.name, termEndsAt: marshal.term_ends_at }
        : null,
      commands,
      sessions,
      candidates: {
        chief: eligible('chief_appointment'),
        commander: eligible('commander_appointment'),
        marshal: eligible('marshal_appointment'),
        generalPromotion: eligible('general_promotion'),
      },
      permissions: { proposalKinds, canCancelChair: chair?.citizenId === actor },
    };
  }
  open(actor: string, key: string, state: string, body: Record<string, unknown>) {
    const kind = body?.kind,
      citizenId = body?.citizenId,
      rawMunicipalityId = body?.municipalityId;
    requireThat(sessionKind(kind), 'INVALID_INPUT', 'YAŞ oturum türü geçersiz.');
    requireThat(
      typeof citizenId === 'string' && citizenId.trim().length > 0,
      'INVALID_INPUT',
      'Aday oyuncu gerekli.',
    );
    requireThat(
      kind === 'commander_appointment'
        ? typeof rawMunicipalityId === 'string'
        : rawMunicipalityId === undefined || rawMunicipalityId === null,
      'INVALID_INPUT',
      'Komutan ataması için bölge; diğer oturumlarda bölge gönderilmemeli.',
    );
    const municipalityId: string | null =
      kind === 'commander_appointment' ? (rawMunicipalityId as string) : null;
    const payload = { kind, citizenId: citizenId.trim(), municipalityId };
    return this.s.command(actor, key, `military.council.open:${state}`, payload, () => {
      requireThat(
        this.s.get('SELECT 1 FROM states WHERE id=?', state),
        'NOT_FOUND',
        'Devlet bulunamadı.',
        404,
      );
      const existing = this.s.get<CouncilSession>(
        "SELECT * FROM military_council_sessions WHERE state_id=? AND status IN('open','awaiting_decision')",
        state,
      );
      if (existing) this.advance(existing);
      requireThat(
        !this.s.get(
          "SELECT 1 FROM military_council_sessions WHERE state_id=? AND status IN('open','awaiting_decision')",
          state,
        ),
        'SESSION_PENDING',
        'YAŞ gündeminde sonuçlanmamış bir oturum var.',
        409,
      );
      const chair = this.chair(state);
      requireThat(chair, 'NO_CHAIR', 'Anayasal yürütme başı belirlenmeden YAŞ toplanamaz.', 409);
      requireThat(
        this.canPropose(actor, state),
        'NOT_COUNCIL_MEMBER',
        'Gündemi yalnız YAŞ Başkanı, Savunma Bakanı veya Genelkurmay Başkanı açabilir.',
        403,
      );
      requireThat(
        this.stateOf(actor) === state,
        'FOREIGN_CITIZEN',
        'YAŞ gündemini yalnız devletin oyuncusu açabilir.',
        403,
      );
      this.validateCandidate(
        state,
        kind,
        payload.citizenId,
        typeof municipalityId === 'string' ? municipalityId : null,
      );
      requireThat(
        chair.citizenId !== payload.citizenId,
        'SELF_NOMINATION',
        'YAŞ başkanı kendisini aday gösteremez.',
        409,
      );
      const seats = this.seats(state).filter((seat) => seat.citizenId !== payload.citizenId);
      requireThat(
        seats.some((seat) => seat.citizenId === chair.citizenId),
        'NO_CHAIR',
        'YAŞ başkanı oy kullanabilecek gerçek oyuncu olmalı.',
        409,
      );
      const id = randomUUID(),
        now = this.s.clock();
      this.s.run(
        "INSERT INTO military_council_sessions(id,state_id,kind,candidate_id,municipality_id,opened_by,chair_id,chair_title,opened_at,expires_at,status) VALUES(?,?,?,?,?,?,?,?,?,?,'open')",
        id,
        state,
        kind,
        payload.citizenId,
        municipalityId,
        actor,
        chair.citizenId,
        chair.title,
        now,
        now + MILITARY_COUNCIL.sessionMs,
      );
      for (const seat of seats)
        this.s.run(
          'INSERT OR IGNORE INTO military_council_members VALUES(?,?,?)',
          id,
          seat.citizenId,
          seat.seat,
        );
      publish(this.s, `state:${state}`, 'military.council.opened', {
        sessionId: id,
        kind,
        candidateId: payload.citizenId,
        openedBy: actor,
        chairId: chair.citizenId,
        expiresAt: now + MILITARY_COUNCIL.sessionMs,
      });
      return { sessionId: id, status: 'open', kind, expiresAt: now + MILITARY_COUNCIL.sessionMs };
    });
  }
  vote(actor: string, key: string, id: string, body: Record<string, unknown>) {
    const choice = body?.choice;
    requireThat(voteChoice(choice), 'INVALID_INPUT', 'Oy evet, hayır veya çekimser olmalı.');
    return this.s.command(actor, key, `military.council.vote:${id}`, { choice }, () => {
      const session = this.session(id);
      this.advance(session);
      const current = this.session(id);
      if (current.status !== 'open' || current.expires_at <= this.s.clock())
        return {
          sessionId: id,
          status: current.status,
          result: current.result,
          yesVotes: current.yes_votes,
          noVotes: current.no_votes,
          quorum: current.quorum,
        };
      requireThat(
        current.candidate_id !== actor,
        'CANDIDATE_CANNOT_VOTE',
        'Aday, kendi atama veya terfi oturumunda oy kullanamaz.',
        403,
      );
      requireThat(
        this.s.get(
          'SELECT 1 FROM military_council_members WHERE session_id=? AND citizen_id=?',
          id,
          actor,
        ),
        'NOT_COUNCIL_MEMBER',
        'Bu oturumun YAŞ üyesi değilsiniz.',
        403,
      );
      requireThat(
        this.seats(current.state_id).some((seat) => seat.citizenId === actor),
        'SEAT_ENDED',
        'YAŞ üyeliğiniz sona erdi.',
        403,
      );
      requireThat(
        !this.s.get(
          'SELECT 1 FROM military_council_votes WHERE session_id=? AND citizen_id=?',
          id,
          actor,
        ),
        'ALREADY_VOTED',
        'Bu oturumda oyunuzu kullandınız.',
        409,
      );
      this.s.run(
        'INSERT INTO military_council_votes VALUES(?,?,?,?)',
        id,
        actor,
        choice,
        this.s.clock(),
      );
      const updated = this.session(id),
        tally = this.tally(updated);
      return {
        sessionId: id,
        status: updated.status,
        result: updated.result,
        yesVotes: tally.yesVotes,
        noVotes: tally.noVotes,
        quorum: tally.quorum,
      };
    });
  }
  cancel(actor: string, key: string, id: string) {
    return this.s.command(actor, key, `military.council.cancel:${id}`, {}, () => {
      let session = this.session(id);
      this.advance(session);
      session = this.session(id);
      if (session.status !== 'open' && session.status !== 'awaiting_decision')
        return { sessionId: id, status: session.status, result: session.result };
      requireThat(
        actor === session.opened_by || actor === session.chair_id,
        'NOT_SESSION_OWNER',
        'Oturumu yalnız gündemi açan oyuncu veya YAŞ Başkanı kapatabilir.',
        403,
      );
      this.close(session, 'cancelled', 'withdrawn');
      return { sessionId: id, status: 'cancelled' };
    });
  }
  finalize(actor: string, key: string, id: string) {
    return this.s.command(actor, key, 'military.council.finalize:' + id, {}, () => {
      let session = this.session(id),
        chair = this.chair(session.state_id);
      requireThat(
        chair?.citizenId === actor && session.chair_id === actor,
        'NOT_COUNCIL_CHAIR',
        'YAŞ sonucunu yalnız görevdeki YAŞ Başkanı kesinleştirebilir.',
        403,
      );
      this.advance(session);
      session = this.session(id);
      if (session.status !== 'open' && session.status !== 'awaiting_decision')
        return { sessionId: id, status: session.status, result: session.result };
      const tally = this.sessionTally(session);
      requireThat(
        session.status === 'awaiting_decision' || this.allActiveMembersVoted(session),
        'VOTE_INCOMPLETE',
        'Süre dolmadan sonucu kesinleştirmek için görevdeki tüm YAŞ üyeleri oy kullanmalı.',
        409,
      );
      requireThat(
        tally.memberCount > 0 && tally.yesVotes + tally.noVotes + tally.abstentions >= tally.quorum,
        'NO_QUORUM',
        'Yeterli katılım olmadı; YAŞ atama yapamaz.',
        409,
      );
      try {
        this.validateCandidate(
          session.state_id,
          session.kind,
          session.candidate_id,
          session.municipality_id,
        );
      } catch (error) {
        if (error instanceof GameError) {
          this.close(session, 'cancelled', 'candidate_ineligible', tally);
          return { sessionId: id, status: 'cancelled', result: 'candidate_ineligible' };
        }
        throw error;
      }
      if (tally.yesVotes > tally.noVotes) {
        this.approve(session);
        this.close(session, 'passed', 'approved', tally);
        return { sessionId: id, status: 'passed', result: 'approved' };
      }
      const result = tally.yesVotes === tally.noVotes ? 'tie' : 'voted_down';
      this.close(session, 'rejected', result, tally);
      return { sessionId: id, status: 'rejected', result };
    });
  }
  private session(id: string): CouncilSession {
    const session = this.s.get<CouncilSession>(
      'SELECT * FROM military_council_sessions WHERE id=?',
      id,
    );
    requireThat(session, 'NOT_FOUND', 'YAŞ oturumu bulunamadı.', 404);
    return session;
  }
  private voteRows(id: string): Vote[] {
    return this.s.all<Vote>(
      'SELECT citizen_id,choice,created_at FROM military_council_votes WHERE session_id=?',
      id,
    );
  }
  private activeMemberIds(session: CouncilSession): string[] {
    const snapshot = this.s.all<{ citizen_id: string }>(
        'SELECT DISTINCT citizen_id FROM military_council_members WHERE session_id=?',
        session.id,
      ),
      current = new Set(this.seats(session.state_id).map((seat) => seat.citizenId));
    return snapshot
      .map((row) => row.citizen_id)
      .filter((citizen) => citizen !== session.candidate_id && current.has(citizen));
  }
  private tally(session: CouncilSession): CouncilTally {
    const active = this.activeMemberIds(session),
      votes = this.voteRows(session.id).filter((vote) => active.includes(vote.citizen_id));
    return {
      memberCount: active.length,
      quorum: Math.floor(active.length / 2) + 1,
      yesVotes: votes.filter((v) => v.choice === 'yes').length,
      noVotes: votes.filter((v) => v.choice === 'no').length,
      abstentions: votes.filter((v) => v.choice === 'abstain').length,
    };
  }
  private allActiveMembersVoted(session: CouncilSession): boolean {
    const active = this.activeMemberIds(session),
      votes = new Set(this.voteRows(session.id).map((vote) => vote.citizen_id));
    return active.length > 0 && active.every((citizen) => votes.has(citizen));
  }
  private close(
    session: CouncilSession,
    status: SessionStatus,
    result: string,
    tally = this.sessionTally(session),
  ): void {
    this.s.run(
      "UPDATE military_council_sessions SET status=?,result=?,closed_at=?,member_count=?,quorum=?,yes_votes=?,no_votes=?,abstentions=? WHERE id=? AND status IN('open','awaiting_decision')",
      status,
      result,
      this.s.clock(),
      tally.memberCount,
      tally.quorum,
      tally.yesVotes,
      tally.noVotes,
      tally.abstentions,
      session.id,
    );
    publish(this.s, `state:${session.state_id}`, 'military.council.closed', {
      sessionId: session.id,
      status,
      result,
      candidateId: session.candidate_id,
    });
  }
  private approve(session: CouncilSession): void {
    const citizen = session.candidate_id,
      now = this.s.clock();
    if (session.kind === 'chief_appointment') {
      expireArmyChief(this.s, session.state_id);
      requireSingleOffice(this.s, session.state_id, citizen, 'army_chief');
      installArmyChief(
        this.s,
        session.state_id,
        citizen,
        session.chair_id,
        MILITARY_COUNCIL.chiefTermMs,
      );
    } else if (session.kind === 'commander_appointment') {
      const municipality = session.municipality_id!;
      requireSingleOffice(this.s, session.state_id, citizen, 'army_commander');
      for (const old of this.s.all<{ municipality_id: string }>(
        'SELECT municipality_id FROM army_commanders WHERE state_id=? AND citizen_id=? AND municipality_id<>?',
        session.state_id,
        citizen,
        municipality,
      ))
        this.s.run(
          'DELETE FROM army_commanders WHERE state_id=? AND municipality_id=?',
          session.state_id,
          old.municipality_id,
        );
      this.s.run(
        'INSERT INTO army_commanders VALUES(?,?,?,?) ON CONFLICT(state_id,municipality_id) DO UPDATE SET citizen_id=excluded.citizen_id,appointed_by=excluded.appointed_by',
        session.state_id,
        municipality,
        citizen,
        session.chair_id,
      );
      this.s.run(
        'INSERT INTO army_commander_terms VALUES(?,?,?,?,?) ON CONFLICT(state_id,municipality_id) DO UPDATE SET citizen_id=excluded.citizen_id,appointed_at=excluded.appointed_at,term_ends_at=excluded.term_ends_at',
        session.state_id,
        municipality,
        citizen,
        now,
        now + MILITARY_COUNCIL.commanderTermMs,
      );
      publish(this.s, `user:${citizen}`, 'career.appointed', {
        kind: 'commander',
        stateId: session.state_id,
      });
    } else if (session.kind === 'marshal_appointment') {
      requireSingleOffice(this.s, session.state_id, citizen, 'marshal');
      this.s.run(
        'INSERT INTO military_council_marshals VALUES(?,?,?,?,?) ON CONFLICT(state_id) DO UPDATE SET citizen_id=excluded.citizen_id,appointed_at=excluded.appointed_at,term_ends_at=excluded.term_ends_at,session_id=excluded.session_id',
        session.state_id,
        citizen,
        now,
        now + MILITARY_COUNCIL.marshalTermMs,
        session.id,
      );
      publish(this.s, `user:${citizen}`, 'career.appointed', {
        kind: 'marshal',
        stateId: session.state_id,
      });
    } else this.s.run('UPDATE citizens SET rank=rank+1,promotion_ready=0 WHERE id=?', citizen);
  }
  private sessionTally(session: CouncilSession): CouncilTally {
    if (session.status === 'open') return this.tally(session);
    return {
      memberCount: session.member_count,
      quorum: session.quorum,
      yesVotes: session.yes_votes,
      noVotes: session.no_votes,
      abstentions: session.abstentions,
    };
  }
  private advance(session: CouncilSession): void {
    if (session.status !== 'open' && session.status !== 'awaiting_decision') return;
    const chair = this.chair(session.state_id);
    if (!chair || chair.citizenId !== session.chair_id) {
      this.close(session, 'cancelled', 'chair_changed');
      return;
    }
    try {
      this.validateCandidate(
        session.state_id,
        session.kind,
        session.candidate_id,
        session.municipality_id,
      );
    } catch (error) {
      if (error instanceof GameError) {
        this.close(session, 'cancelled', 'candidate_ineligible');
        return;
      }
      throw error;
    }
    if (session.status === 'awaiting_decision' || session.expires_at > this.s.clock()) return;
    const tally = this.tally(session),
      participated = tally.yesVotes + tally.noVotes + tally.abstentions;
    if (participated < tally.quorum) {
      this.close(session, 'expired', 'no_quorum', tally);
      return;
    }
    this.s.run(
      "UPDATE military_council_sessions SET status='awaiting_decision',member_count=?,quorum=?,yes_votes=?,no_votes=?,abstentions=? WHERE id=? AND status='open'",
      tally.memberCount,
      tally.quorum,
      tally.yesVotes,
      tally.noVotes,
      tally.abstentions,
      session.id,
    );
    publish(this.s, 'state:' + session.state_id, 'military.council.awaiting_decision', {
      sessionId: session.id,
      ...tally,
    });
  }
  tick(): number {
    return this.s.tx(() => {
      let changed = 0;
      const now = this.s.clock(),
        states = this.s.all<{ id: string }>('SELECT id FROM states');
      for (const state of states) {
        expireArmyChief(this.s, state.id);
        const chief = this.s.get<{ citizen_id: string }>(
          'SELECT citizen_id FROM army_chiefs WHERE state_id=?',
          state.id,
        );
        if (chief && this.stateOf(chief.citizen_id) !== state.id) {
          this.s.run('DELETE FROM army_chiefs WHERE state_id=?', state.id);
          this.s.run('DELETE FROM army_chief_terms WHERE state_id=?', state.id);
          publish(this.s, `state:${state.id}`, 'army.chief_term_ended', {
            citizenId: chief.citizen_id,
            reason: 'left_state',
          });
          changed++;
        }
        for (const officer of this.s.all<{ municipality_id: string; citizen_id: string }>(
          'SELECT municipality_id,citizen_id FROM army_commanders WHERE state_id=?',
          state.id,
        ))
          if (this.stateOf(officer.citizen_id) !== state.id) {
            this.s.run(
              'DELETE FROM army_commanders WHERE state_id=? AND municipality_id=?',
              state.id,
              officer.municipality_id,
            );
            publish(this.s, `state:${state.id}`, 'army.commander_term_ended', {
              municipalityId: officer.municipality_id,
              citizenId: officer.citizen_id,
              reason: 'left_state',
            });
            changed++;
          }
        for (const row of this.s.all<{ municipality_id: string; citizen_id: string }>(
          'SELECT municipality_id,citizen_id FROM army_commander_terms WHERE state_id=? AND term_ends_at<=?',
          state.id,
          now,
        )) {
          this.s.run(
            'DELETE FROM army_commanders WHERE state_id=? AND municipality_id=? AND citizen_id=?',
            state.id,
            row.municipality_id,
            row.citizen_id,
          );
          publish(this.s, `state:${state.id}`, 'army.commander_term_ended', {
            municipalityId: row.municipality_id,
            citizenId: row.citizen_id,
          });
          changed++;
        }
        const marshal = this.s.get<{ citizen_id: string; term_ends_at: number }>(
          'SELECT citizen_id,term_ends_at FROM military_council_marshals WHERE state_id=?',
          state.id,
        );
        if (
          marshal &&
          (marshal.term_ends_at <= now || this.stateOf(marshal.citizen_id) !== state.id)
        ) {
          this.s.run(
            'DELETE FROM military_council_marshals WHERE state_id=? AND citizen_id=?',
            state.id,
            marshal.citizen_id,
          );
          publish(this.s, `state:${state.id}`, 'army.marshal_term_ended', {
            citizenId: marshal.citizen_id,
            reason: marshal.term_ends_at <= now ? 'term_ended' : 'left_state',
          });
          changed++;
        }
      }
      for (const session of this.s.all<CouncilSession>(
        "SELECT * FROM military_council_sessions WHERE status IN('open','awaiting_decision') ORDER BY opened_at,id",
      )) {
        const before = session.status;
        this.advance(session);
        if (this.session(session.id).status !== before) changed++;
      }
      return changed;
    });
  }
}
