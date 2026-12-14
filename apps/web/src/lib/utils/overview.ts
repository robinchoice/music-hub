// Pure helpers for the overview pages: Übersicht, Für dich, Tracks, Timeline and Mixer.
import { t } from '$lib/i18n/index.js';
import { formatDate, formatTime, initials, isoWeek } from './format.js';

import { REJECTION_PREFIX, type MemberRights, type TrackStatus } from '@music-hub/shared';
import { isDecided, isProcessing } from './track.js';

export type { TrackStatus };

// Demo neutral, the stages in between in the product colour, final green, released in the text colour
export const STATUS_COLORS: Record<TrackStatus, string> = {
  sketch: 'var(--color-text-secondary)',
  in_progress: 'var(--color-accent)',
  recording: 'var(--color-accent)',
  mixing: 'var(--color-accent)',
  mastering: 'var(--color-accent)',
  final: 'var(--color-success)',
  released: 'var(--color-text-primary)',
};

export type OverviewProject = {
  id: string;
  name: string;
  artist: string | null;
  coverUrl: string | null;
  myRole: string;
  myRoles: string[];
  /** The switches of my membership; an overview cached by an older API has none */
  myRights?: MemberRights;
  members: { userId: string; role: string; roles: string[]; canApprove?: boolean }[];
  /** Last visit of the project page; before the first one the old visit of any project counts */
  seenAt?: string | null;
};
type OverviewUser = { id: string; name: string; avatarUrl: string | null };
export type OverviewTrack = {
  id: string;
  projectId: string;
  name: string;
  status: TrackStatus;
  coverUrl: string | null;
  sortOrder: number;
  createdAt: string;
  createdById: string;
};
export type OverviewVersion = {
  id: string;
  trackId: string;
  versionNumber: number;
  label: string | null;
  branchLabel: string | null;
  parentVersionId: string | null;
  status: string;
  createdById: string;
  createdAt: string;
  duration: number | null;
  integratedLufs: number | null;
  decidedById: string | null;
  decidedAt: string | null;
  rejectionReason: string | null;
  hasActiveShareLink: boolean;
};
export type OverviewComment = {
  id: string;
  versionId: string;
  parentId: string | null;
  userId: string | null;
  guestName: string | null;
  timestampSeconds: number | null;
  resolvedAt: string | null;
  createdAt: string;
  body: string;
};
type OverviewListen = {
  versionId: string;
  listenerName: string | null;
  plays: number;
  fullPlays: number;
  maxSeconds: number;
  lastAt: string;
};
export type OverviewStorage = {
  usedBytes: number;
  versionBytes: number;
  stemBytes: number;
  /** Files of projects; older APIs don't send it */
  fileBytes?: number;
  limitBytes: number;
  topTracks: { trackId: string; name: string; bytes: number }[];
};
export type OverviewData = {
  projects: OverviewProject[];
  users: OverviewUser[];
  tracks: OverviewTrack[];
  versions: OverviewVersion[];
  comments: OverviewComment[];
  listens: OverviewListen[];
  storage: OverviewStorage;
  dismissedTaskKeys: string[];
  tracksSeenAt: string | null;
};


const DAY = 86_400_000;
const ms = (iso: string) => new Date(iso).getTime();

/** Comments the reject route writes; the overview carries their text as rejectionReason. */
export const isRejection = (body: string) => body.startsWith(REJECTION_PREFIX);

export const trackHref = (projectId: string, trackId: string, versionId?: string | null) =>
  `/projects/${projectId}/tracks/${trackId}${versionId ? `?v=${versionId}` : ''}`;

// ---------- Lookups ----------

export type OverviewIndex = {
  data: OverviewData;
  me: string;
  users: Map<string, OverviewUser>;
  projects: Map<string, OverviewProject>;
  tracks: Map<string, OverviewTrack>;
  versions: Map<string, OverviewVersion>;
  /** Versions per track, V1 first */
  versionsOf: Map<string, OverviewVersion[]>;
  /** Comments and replies per version, oldest first */
  commentsOf: Map<string, OverviewComment[]>;
  /** Listens per shared version */
  listensOf: Map<string, OverviewListen[]>;
};

export function indexOverview(data: OverviewData, me: string): OverviewIndex {
  const versionsOf = new Map<string, OverviewVersion[]>();
  for (const t of data.tracks) versionsOf.set(t.id, []);
  for (const v of data.versions) versionsOf.get(v.trackId)?.push(v);
  for (const list of versionsOf.values()) list.sort((a, b) => a.versionNumber - b.versionNumber);
  const commentsOf = new Map<string, OverviewComment[]>();
  for (const c of [...data.comments].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
    const list = commentsOf.get(c.versionId);
    if (list) list.push(c);
    else commentsOf.set(c.versionId, [c]);
  }
  const listensOf = new Map<string, OverviewListen[]>();
  for (const l of data.listens) {
    const list = listensOf.get(l.versionId);
    if (list) list.push(l);
    else listensOf.set(l.versionId, [l]);
  }
  return {
    data,
    me,
    users: new Map(data.users.map((u) => [u.id, u])),
    projects: new Map(data.projects.map((p) => [p.id, p])),
    tracks: new Map(data.tracks.map((t) => [t.id, t])),
    versions: new Map(data.versions.map((v) => [v.id, v])),
    versionsOf,
    commentsOf,
    listensOf,
  };
}

// ---------- Names ----------

export const firstName = (name: string) => name.trim().split(/\s+/)[0] || name;

/** "Du" for yourself, first names for members, "Name (Gast)" for guests */
export function personName(ix: OverviewIndex, userId: string | null, guestName: string | null = null): string {
  if (userId === ix.me) return t().common.you;
  if (userId) return firstName(ix.users.get(userId)?.name ?? t().common.someone);
  return guestName ? t().overview.names.guestNamed(guestName) : t().common.guest;
}

/** Full name for avatars and tooltips */
export function fullName(ix: OverviewIndex, userId: string | null, guestName: string | null = null): string {
  if (userId) return ix.users.get(userId)?.name ?? t().common.someone;
  return guestName || t().common.guest;
}

export const avatarOf = (ix: OverviewIndex, userId: string | null) =>
  userId ? (ix.users.get(userId)?.avatarUrl ?? null) : null;

/** "A", "A und B", "A, B und C" */
export const joinNames = (names: string[]): string => t().overview.names.joinNames(names);

/** Guests reached by a share link; '' stands for guests without a name */
const guestLabel = (name: string) => t().overview.names.guestViaLink(name);

export const versionName = (v: { label: string | null; branchLabel: string | null }) => v.label || v.branchLabel || '';

// ---------- Events ----------

export type EventKind = 'created' | 'version' | 'approved' | 'rejected' | 'comment' | 'reply';
export type OverviewEvent = {
  kind: EventKind;
  at: string;
  actorId: string | null;
  guestName: string | null;
  track: OverviewTrack;
  version: OverviewVersion | null;
  comment: OverviewComment | null;
  /** The comment a reply answers */
  parent: OverviewComment | null;
};

/** Everything that happened on the given tracks, newest first */
export function eventsOf(ix: OverviewIndex, tracks: OverviewTrack[] = ix.data.tracks): OverviewEvent[] {
  const out: OverviewEvent[] = [];
  const none = { guestName: null, version: null, comment: null, parent: null };
  for (const track of tracks) {
    out.push({ ...none, kind: 'created', at: track.createdAt, actorId: track.createdById, track });
    for (const version of ix.versionsOf.get(track.id) ?? []) {
      out.push({ ...none, kind: 'version', at: version.createdAt, actorId: version.createdById, track, version });
      // Decisions from before decidedAt existed have no time and stay out
      if (version.decidedAt && isDecided(version)) {
        const kind = version.status === 'approved' ? 'approved' : 'rejected';
        out.push({ ...none, kind, at: version.decidedAt, actorId: version.decidedById, track, version });
      }
      const comments = ix.commentsOf.get(version.id) ?? [];
      for (const comment of comments) {
        out.push({
          kind: comment.parentId ? 'reply' : 'comment',
          at: comment.createdAt,
          actorId: comment.userId,
          guestName: comment.guestName,
          track,
          version,
          comment,
          parent: comment.parentId ? (comments.find((c) => c.id === comment.parentId) ?? null) : null,
        });
      }
    }
  }
  return out.sort((a, b) => b.at.localeCompare(a.at));
}

/** What someone did last, as the column "Zuletzt" on "Tracks" says it */
export function lastText(e: OverviewEvent, me: string): string {
  const mine = e.actorId === me;
  const v = e.version ? `V${e.version.versionNumber}` : '';
  const last = t().overview.last;
  switch (e.kind) {
    case 'version':
      return last.version(mine, v);
    case 'comment':
      return last.comment(mine);
    case 'reply':
      return last.reply(mine);
    case 'approved':
      return last.approved(mine, v);
    case 'rejected':
      return last.rejected(mine, v);
    case 'created':
      return last.created(mine);
  }
}

// ---------- Stage, turn, new ----------

export type StageKey = 'none' | 'processing' | 'approved' | 'rejected' | 'open' | 'feedback';
export type Stage = { key: StageKey; text: string };

/** Icon of Icon.svelte per stage; colours only ever appear together with icon and text */
export const STAGE_ICON = {
  none: 'music',
  processing: 'upload',
  approved: 'check',
  rejected: 'x',
  open: 'comment',
  feedback: 'clock',
} as const;

export type TrackInfo = {
  track: OverviewTrack;
  project: OverviewProject;
  /** V1 first */
  versions: OverviewVersion[];
  latest: OverviewVersion | null;
  /** Open top-level comments of the latest version */
  open: OverviewComment[];
  stage: Stage;
  /** Users whose turn it is */
  turn: string[];
  /** Guests reached by an active share link; '' for guests without a name */
  guests: string[];
  /** Final, released or latest version approved */
  done: boolean;
  /** It is your turn on a running track */
  mine: boolean;
  /** Someone else did something since your last visit of "Tracks" */
  isNew: boolean;
  /** Latest event, at least the creation of the track */
  last: OverviewEvent;
};

export function trackInfo(ix: OverviewIndex, track: OverviewTrack): TrackInfo {
  const project = ix.projects.get(track.projectId)!;
  const versions = ix.versionsOf.get(track.id) ?? [];
  const latest = versions[versions.length - 1] ?? null;
  const comments = latest ? (ix.commentsOf.get(latest.id) ?? []) : [];
  const open = comments.filter((c) => !c.parentId && !c.resolvedAt);
  const text = t().overview.stage;
  let stage: Stage;
  let turn: string[] = [];
  let guests: string[] = [];
  if (!latest) {
    stage = { key: 'none', text: text.none };
    turn = project.members.filter((m) => m.role === 'owner').map((m) => m.userId);
  } else if (isProcessing(latest)) {
    stage = { key: 'processing', text: text.processing };
  } else if (latest.status === 'approved') {
    stage = { key: 'approved', text: text.approved };
  } else if (latest.status === 'rejected') {
    stage = { key: 'rejected', text: text.rejected };
    turn = [latest.createdById];
  } else if (open.length) {
    stage = { key: 'open', text: text.open(open.length) };
    turn = [latest.createdById];
  } else {
    stage = { key: 'feedback', text: text.feedback };
    turn = project.members
      // Whose feedback a version waits for: everyone who may approve
      .filter((m) => m.canApprove && m.userId !== latest.createdById)
      .map((m) => m.userId);
    if (latest.hasActiveShareLink) {
      const names = new Set<string>();
      for (const l of ix.listensOf.get(latest.id) ?? []) if (l.listenerName) names.add(l.listenerName);
      for (const c of comments) if (c.guestName) names.add(c.guestName);
      guests = names.size ? [...names] : [''];
    }
  }
  const done = track.status === 'final' || track.status === 'released' || latest?.status === 'approved';
  const events = eventsOf(ix, [track]);
  const seen = project.seenAt ?? ix.data.tracksSeenAt;
  return {
    track,
    project,
    versions,
    latest,
    open,
    stage,
    turn,
    guests,
    done,
    mine: !done && turn.includes(ix.me),
    // Without a first visit nothing counts as new
    isNew: seen !== null && events.some((e) => e.actorId !== ix.me && e.at > seen),
    last: events[0],
  };
}

export type ProjectGroup = {
  project: OverviewProject;
  /** Running tracks first, then finished ones, each by last activity */
  list: TrackInfo[];
  active: TrackInfo[];
  done: TrackInfo[];
  lastAt: string;
};

/** Projects with their tracks, the most recently active first */
/** Artists of all projects, for suggestions and the artist pages */
// One spelling per artist: "Massimo" and "massimo " count as the same
export function artistNames(ix: OverviewIndex): string[] {
  const byKey = new Map<string, string>();
  for (const p of ix.data.projects) {
    const name = p.artist?.trim();
    if (name && !byKey.has(name.toLowerCase())) byKey.set(name.toLowerCase(), name);
  }
  return [...byKey.values()].sort((a, b) => a.localeCompare(b));
}

// The artist to save: an existing spelling if the input matches one, else the trimmed input
export function artistToSave(names: string[], input: string): string | null {
  const name = input.trim();
  if (!name) return null;
  return names.find((n) => n.toLowerCase() === name.toLowerCase()) ?? name;
}

export function projectGroups(ix: OverviewIndex): ProjectGroup[] {
  const infosOf = new Map<string, TrackInfo[]>();
  for (const track of ix.data.tracks) {
    const info = trackInfo(ix, track);
    const list = infosOf.get(info.project.id);
    if (list) list.push(info);
    else infosOf.set(info.project.id, [info]);
  }
  const byLast = (a: TrackInfo, b: TrackInfo) => b.last.at.localeCompare(a.last.at);
  return ix.data.projects
    .map((project) => {
      const own = infosOf.get(project.id) ?? [];
      const active = own.filter((i) => !i.done).sort(byLast);
      const done = own.filter((i) => i.done).sort(byLast);
      const lastAt = own.reduce((max, i) => (i.last.at > max ? i.last.at : max), '');
      return { project, list: [...active, ...done], active, done, lastAt };
    })
    .sort((a, b) => b.lastAt.localeCompare(a.lastAt) || a.project.name.localeCompare(b.project.name));
}

/** "Du bist dran", "Lena ist dran", "Du, Lena und Tom seid dran"; empty when nobody is */
export function turnText(ix: OverviewIndex, info: TrackInfo): string {
  if (info.done) return '';
  const text = t().overview.turn;
  const others = info.turn
    .filter((id) => id !== ix.me)
    .map((id) => firstName(ix.users.get(id)?.name ?? t().common.someone))
    .concat(info.guests.map(guestLabel));
  if (info.mine) return others.length ? text.mineAndOthers(joinNames(others)) : text.mine;
  if (!others.length) return '';
  return text.others(others, joinNames(others));
}

export type TurnRow = { key: string; label: string; avatarName: string; avatarUrl: string | null; infos: TrackInfo[] };

/** "Wer ist dran": per person the running tracks waiting for them; you first, then by count */
export function turnRows(ix: OverviewIndex, infos: TrackInfo[]): TurnRow[] {
  const rows = new Map<string, TurnRow>();
  const add = (key: string, label: string, avatarName: string, avatarUrl: string | null, info: TrackInfo) => {
    let row = rows.get(key);
    if (!row) rows.set(key, (row = { key, label, avatarName, avatarUrl, infos: [] }));
    row.infos.push(info);
  };
  for (const info of infos) {
    if (info.done) continue;
    for (const id of info.turn) {
      const user = ix.users.get(id);
      const someone = t().common.someone;
      add(id, id === ix.me ? t().common.you : firstName(user?.name ?? someone), user?.name ?? someone, user?.avatarUrl ?? null, info);
    }
    for (const guest of info.guests) add(`guest:${guest}`, guestLabel(guest), guest || t().overview.shared.guests, null, info);
  }
  return [...rows.values()].sort(
    (a, b) => Number(b.key === ix.me) - Number(a.key === ix.me) || b.infos.length - a.infos.length,
  );
}

// ---------- Für dich ----------

type TaskBase = { key: string; at: string; info: TrackInfo; version: OverviewVersion };
export type Task =
  | (TaskBase & { kind: 'listen' })
  | (TaskBase & { kind: 'open'; comments: OverviewComment[]; rejected: boolean })
  | (TaskBase & { kind: 'reply'; comment: OverviewComment; reply: OverviewComment });

/**
 * What waits for you, newest first. Every task has a key; "Erledigt" stores it. New activity
 * produces a new key (another newest open comment, another reply), so the task comes back.
 */
export function tasksFor(ix: OverviewIndex): Task[] {
  const out: Task[] = [];
  for (const track of ix.data.tracks) {
    const info = trackInfo(ix, track);
    const v = info.latest;
    if (!v) continue;
    const comments = ix.commentsOf.get(v.id) ?? [];
    if (v.createdById !== ix.me) {
      const heard = comments.some((c) => c.userId === ix.me);
      if (v.status === 'ready' && info.project.myRights?.canApprove && !heard) {
        out.push({ kind: 'listen', key: `listen:${v.id}`, at: v.createdAt, info, version: v });
      }
    } else if (v.status === 'rejected') {
      out.push({ kind: 'open', key: `rejected:${v.id}`, at: v.decidedAt ?? v.createdAt, info, version: v, comments: info.open, rejected: true });
    } else if (info.open.length) {
      const newest = info.open.reduce((a, b) => (b.createdAt > a.createdAt ? b : a));
      out.push({ kind: 'open', key: `open:${v.id}:${newest.id}`, at: newest.createdAt, info, version: v, comments: info.open, rejected: false });
    }
    for (const reply of comments) {
      if (!reply.parentId || reply.userId === ix.me) continue;
      const comment = comments.find((c) => c.id === reply.parentId);
      if (comment?.userId === ix.me) {
        out.push({ kind: 'reply', key: `reply:${reply.id}`, at: reply.createdAt, info, version: v, comment, reply });
      }
    }
  }
  const dismissed = new Set(ix.data.dismissedTaskKeys);
  return out.filter((t) => !dismissed.has(t.key)).sort((a, b) => b.at.localeCompare(a.at));
}

// ---------- Übersicht ----------

function startOfWeek(d: Date): Date {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
  return x;
}

export type WeekBucket = { start: Date; end: Date; week: number; versions: number; comments: number; current: boolean };

/** Versions and comments (with replies) per calendar week, oldest week first */
export function weekBuckets(events: { kind: EventKind; at: string }[], weeks: number, now = new Date()): WeekBucket[] {
  const first = startOfWeek(now);
  const buckets: WeekBucket[] = [];
  for (let i = weeks - 1; i >= 0; i--) {
    const start = new Date(first);
    start.setDate(start.getDate() - 7 * i);
    const end = new Date(start);
    end.setDate(end.getDate() + 7);
    buckets.push({ start, end, week: isoWeek(start), versions: 0, comments: 0, current: i === 0 });
  }
  for (const e of events) {
    const t = ms(e.at);
    const bucket = buckets.find((b) => t >= b.start.getTime() && t < b.end.getTime());
    if (!bucket) continue;
    if (e.kind === 'version') bucket.versions++;
    else if (e.kind === 'comment' || e.kind === 'reply') bucket.comments++;
  }
  return buckets;
}

/** The numbers of the head line: the last seven days */
export function weekSummary(events: { kind: EventKind; at: string }[], now = Date.now()) {
  const recent = events.filter((e) => ms(e.at) >= now - 7 * DAY);
  return {
    versions: recent.filter((e) => e.kind === 'version').length,
    comments: recent.filter((e) => e.kind === 'comment' || e.kind === 'reply').length,
    approvals: recent.filter((e) => e.kind === 'approved').length,
  };
}

/** Nobody else is a member of any of your projects, or you have none yet */
export const isAlone = (ix: OverviewIndex) =>
  ix.data.projects.every((p) => p.members.every((m) => m.userId === ix.me));

/** "Neu zum Anhören": per track only its newest version, and only those of the others, newest first */
export function freshVersions(ix: OverviewIndex, groups: ProjectGroup[]): TrackInfo[] {
  return groups
    .flatMap((g) => g.list)
    .filter((i) => i.latest && i.latest.createdById !== ix.me && i.latest.status !== 'uploaded' && i.latest.status !== 'processing')
    .sort((a, b) => b.latest!.createdAt.localeCompare(a.latest!.createdAt));
}

/** "Per Link gehört": per listener and shared version, the latest four */
export function listenRows(ix: OverviewIndex) {
  return ix.data.listens
    .flatMap((l) => {
      const version = ix.versions.get(l.versionId);
      const track = version ? ix.tracks.get(version.trackId) : undefined;
      return version && track ? [{ ...l, version, track, name: l.listenerName ?? t().common.guest }] : [];
    })
    .sort((a, b) => b.lastAt.localeCompare(a.lastAt))
    .slice(0, 4);
}

/** Latest versions with a measurement, grouped by project; versions without one stay out */
export function loudnessGroups(groups: ProjectGroup[]) {
  return groups
    .map((g) => ({ project: g.project, rows: g.list.filter((i) => i.latest?.integratedLufs != null) }))
    .filter((g) => g.rows.length);
}

// ---------- Timeline ----------

/** Range from the Monday `weeks` weeks back to a day and a half after now, with a tick per Monday */
export function timelineRange(weeks: number, now = Date.now()) {
  const start = startOfWeek(new Date(now - (weeks * 7 - 1) * DAY)).getTime();
  const end = now + 1.5 * DAY;
  const ticks: number[] = [];
  for (const t = new Date(start); t.getTime() < end; t.setDate(t.getDate() + 7)) ticks.push(t.getTime());
  return { start, end, ticks, pct: (t: number) => ((t - start) / (end - start)) * 100 };
}
export type TimelineRange = ReturnType<typeof timelineRange>;

// ---------- Mixer ----------

/** Loudness match in dB: down to the quietest measured version, never up; 0 without a measurement */
export function matchGains(versions: { id: string; integratedLufs: number | null }[], match: boolean): Map<string, number> {
  const measured = versions.map((v) => v.integratedLufs).filter((x): x is number => x !== null);
  const ref = measured.length ? Math.min(...measured) : null;
  return new Map(
    versions.map((v) => [v.id, match && ref !== null && v.integratedLufs !== null ? ref - v.integratedLufs : 0]),
  );
}

/** Lit segments of an LED meter from −36 to 0 dBFS */
export function ledCount(amplitude: number, segments = 16): number {
  if (amplitude <= 0) return 0;
  const db = 20 * Math.log10(amplitude);
  return Math.round(Math.max(0, Math.min(1, (db + 36) / 36)) * segments);
}

/** The lamp of a channel strip */
export function versionLamp(v: { status: string }, isLatest: boolean, topLevel: { resolvedAt: string | null }[]): Stage {
  const text = t().overview.lamp;
  if (v.status === 'approved') return { key: 'approved', text: text.approved };
  if (v.status === 'rejected') return { key: 'rejected', text: text.rejected };
  const open = topLevel.filter((c) => !c.resolvedAt).length;
  if (open) return { key: 'open', text: text.open(open) };
  if (isLatest) return { key: 'feedback', text: text.feedback };
  return { key: 'none', text: topLevel.length ? text.resolved : text.none };
}

/** "Freigegeben von Robin, Sa., 3. Okt." or "Abgelehnt von Robin: „…“"; old decisions have no person */
export function decisionText(ix: OverviewIndex, v: OverviewVersion): string {
  const who = v.decidedById ? firstName(ix.users.get(v.decidedById)?.name ?? t().common.someone) : null;
  const text = t().overview.decision;
  if (v.status === 'approved') return text.approved(who, v.decidedAt ? formatDate(v.decidedAt) : null);
  if (v.status === 'rejected') return text.rejected(who, v.rejectionReason || null);
  return '';
}

// ---------- Waveforms ----------

/** About 800 peaks reduced to `count` bars, scaled to the loudest; flat without peaks */
export function downsample(peaks: number[], count: number): number[] {
  if (!peaks.length) return new Array<number>(count).fill(0);
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    const from = Math.floor((i * peaks.length) / count);
    const to = Math.max(from + 1, Math.floor(((i + 1) * peaks.length) / count));
    let max = 0;
    for (let j = from; j < to && j < peaks.length; j++) max = Math.max(max, peaks[j]);
    out.push(max);
  }
  const top = Math.max(...out);
  return top > 0 ? out.map((x) => x / top) : out;
}

export type Marker = { id: string; seconds: number; tip: string; done: boolean; initials?: string | undefined };

/** Comment markers on a waveform; replies have no position of their own */
export function markersFor(ix: OverviewIndex, comments: OverviewComment[], withInitials = false): Marker[] {
  return comments
    .filter((c) => !c.parentId && c.timestampSeconds !== null)
    .map((c) => {
      const seconds = c.timestampSeconds!;
      const body = c.body.length > 46 ? `${c.body.slice(0, 45)}…` : c.body;
      return {
        id: c.id,
        seconds,
        tip: t().overview.marker(personName(ix, c.userId, c.guestName), formatTime(seconds), body),
        done: c.resolvedAt !== null,
        initials: withInitials ? initials(fullName(ix, c.userId, c.guestName)) : undefined,
      };
    });
}
