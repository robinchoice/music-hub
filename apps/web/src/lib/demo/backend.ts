// Sample data and request handlers for the demo. They answer the requests of the real pages the way the API
// does, so the landing page can show the current frontend without a server. Changes stay in this browser window.
// When a page starts using a new endpoint, add it to ROUTES; missing ones are logged as "[Demo] … missing".
// The texts come from the area `landing` (sample) in the current language; switching it reseeds the data.
import { COMMENT_REACTIONS, type Locale, REJECTION_PREFIX, rightsOfRoles, type TrackStatus } from '@music-hub/shared';
import type { Review, ReviewVerdict, TrackComment, Version } from '$lib/utils/track.js';
import { locale, t } from '$lib/i18n/index.js';
import { OPEN_EXAMPLE_ID } from './mode.js';

// UUIDs that gen_random_uuid() never produces, so a stray request to the API only gets a 404.
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const COVER = '/demo/nachtbus-cover.svg';

// Measured from static/demo/nachtbus-v1…v4.mp3 with the worker's Meter.
const DEMO_BANDS = [
  [
    -57.3, -55.1, -52.1, -46.8, -20.9, -25.1, -26.2, -24.3, -27.4, -28.1, -22.1,
    -26.8, -22.7, -31.7, -29.9, -29, -33.5, -34.1, -36.1, -37.9, -40, -39.8,
    -39.5, -39.2, -39, -39.1, -39.7, -42.2, -90.9, -119.2, -119.7,
  ],
  [
    -55.1, -53, -50, -44.5, -19.2, -24.1, -25.9, -25, -27.4, -29.7, -24.9,
    -29.5, -25.9, -31.3, -29.3, -28.1, -35.7, -36.8, -38.3, -38.3, -38.8, -38.1,
    -37.1, -36.2, -35.5, -34.9, -34.9, -36.6, -84.6, -119.2, -119.9,
  ],
  [
    -55.9, -53.9, -50.4, -44.7, -19.2, -24.1, -25.8, -24.9, -27.3, -29.6, -24.9,
    -29.5, -25.9, -31.2, -29.3, -28.1, -35.6, -36.8, -38.3, -38.4, -38.9, -38.4,
    -37.4, -36.6, -35.9, -35.4, -35.4, -37, -85.4, -119.2, -119.9,
  ],
  [
    -54.9, -52.7, -49.9, -44.5, -19.4, -23.7, -24.6, -22.4, -26, -27, -23.8,
    -28.3, -25.6, -30.6, -29.2, -28.3, -35.4, -36.9, -38.8, -39.1, -40.2, -39.9,
    -39, -38.1, -37.4, -36.7, -36.7, -38.5, -87.1, -118.8, -119.4,
  ],
];

export const DEMO = {
  userId: uuid(1),
  projectId: uuid(10),
  trackId: uuid(20),
  trackPath: `/projects/${uuid(10)}/tracks/${uuid(20)}`,
  /** Length of the demo recordings in static/demo, in seconds */
  duration: 155,
};

type Person = { id: string; name: string; avatarUrl: string | null };
const MARA: Person = { id: uuid(1), name: 'Mara', avatarUrl: null };
const KAI: Person = { id: uuid(2), name: 'Kai', avatarUrl: null };
const LISA: Person = { id: uuid(3), name: 'Lisa', avatarUrl: null };
const JONAS: Person = { id: uuid(4), name: 'Jonas', avatarUrl: null };

type DemoProject = {
  id: string;
  name: string;
  description: string | null;
  artist: string | null;
  coverUrl: string | null;
  createdAt: string;
  updatedAt: string;
};
type DemoTrack = {
  id: string;
  projectId: string;
  name: string;
  description: string | null;
  coverUrl: string | null;
  status: TrackStatus;
  section: string | null;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
};
type DemoVersion = Omit<Version, 'openCommentCount' | 'rejectionReason'> & {
  trackId: string;
  mimeType: string;
  fileSize: number;
  createdById: string;
  audio: string;
  integratedLufs: number;
  truePeak: number;
  loudnessRange: number;
  bpm: number | null;
  keyRoot: string | null;
  keyScale: string | null;
};
type DemoComment = TrackComment & { versionId: string };
type DemoReview = Review & { versionId: string };
type DemoStem = {
  id: string;
  trackId: string;
  name: string;
  originalFileName: string;
  mimeType: string;
  fileSize: number;
  createdAt: string;
  createdById: string;
};

function seed() {
  const d = t().landing.sample;
  const now = Date.now();
  const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
  const HOUR = 60;
  const DAY = 24 * HOUR;

  const projects: DemoProject[] = [
    { id: uuid(10), name: d.project, description: d.projectDescription, artist: d.band, coverUrl: COVER, createdAt: ago(30 * DAY), updatedAt: ago(2 * HOUR) },
    { id: uuid(11), name: d.cellar, description: null, artist: d.band, coverUrl: null, createdAt: ago(60 * DAY), updatedAt: ago(12 * DAY) },
    { id: uuid(12), name: d.podcast, description: null, artist: null, coverUrl: null, createdAt: ago(20 * DAY), updatedAt: ago(9 * DAY) },
  ];
  const track = (n: number, projectId: string, name: string, status: TrackStatus, sortOrder: number, coverUrl: string | null = null): DemoTrack =>
    ({ id: uuid(n), projectId, name, description: null, coverUrl, status, section: null, sortOrder, createdAt: ago(30 * DAY), updatedAt: ago(2 * HOUR) });
  const tracks: DemoTrack[] = [
    track(20, uuid(10), d.nightBus, 'in_progress', 0, COVER),
    track(21, uuid(10), d.circles, 'sketch', 1),
    track(22, uuid(10), d.halfMoon, 'final', 2),
    track(23, uuid(11), d.encore, 'in_progress', 0),
    track(24, uuid(12), 'Jingle', 'final', 0),
  ];

  const version = (n: number, versionNumber: number, label: string | null, status: string, minutesAgo: number, notes: string, file: string, loudness: Pick<DemoVersion, 'integratedLufs' | 'truePeak' | 'loudnessRange'>, branch?: { of: number; label: string }): DemoVersion => ({
    id: uuid(n),
    trackId: uuid(20),
    versionNumber,
    label,
    notes,
    status,
    originalFileName: file,
    mimeType: 'audio/wav',
    fileSize: 54_700_000,
    duration: DEMO.duration,
    sampleRate: 48_000,
    bitDepth: 24,
    createdAt: ago(minutesAgo),
    createdById: KAI.id,
    parentVersionId: branch ? uuid(branch.of) : null,
    branchLabel: branch?.label ?? null,
    audio: `/demo/nachtbus-v${versionNumber}.mp3`,
    // Measured from the files in static/demo with ffmpeg's ebur128 filter
    ...loudness,
    measurements: { bands: DEMO_BANDS[versionNumber - 1]!, correlation: 1, width: 0, monoLossLu: 0, monoLossBands: Array(31).fill(0) },
    // What the worker's Essentia analysis finds in them
    bpm: 96,
    keyRoot: 'A',
    keyScale: 'minor',
  });
  const versions: DemoVersion[] = [
    version(104, 4, d.v4Label, 'ready', 2 * HOUR, d.v4Notes, `${d.fileName}_Mix2.wav`, { integratedLufs: -15.3, truePeak: -0.49, loudnessRange: 8.7 }),
    version(103, 3, null, 'ready', 26 * HOUR, d.v3Notes, d.v3File, { integratedLufs: -15.9, truePeak: -0.35, loudnessRange: 10.3 }, { of: 102, label: d.v3Branch }),
    version(102, 2, 'Mix 1', 'rejected', 3 * DAY, d.v2Notes, `${d.fileName}_Mix1.wav`, { integratedLufs: -15.9, truePeak: 0.33, loudnessRange: 10.1 }),
    version(101, 1, 'Rough Mix', 'ready', 7 * DAY, d.v1Notes, `${d.fileName}_rough.wav`, { integratedLufs: -15.5, truePeak: -1.22, loudnessRange: 7.5 }),
  ];

  const comment = (n: number, versionN: number, by: Person | string, body: string, t: number | null, minutesAgo: number, extra: { resolved?: number; parent?: number } = {}): DemoComment => ({
    id: uuid(n),
    versionId: uuid(versionN),
    body,
    timestampSeconds: t,
    parentId: extra.parent ? uuid(extra.parent) : null,
    resolvedAt: extra.resolved !== undefined ? ago(extra.resolved) : null,
    createdAt: ago(minutesAgo),
    guestName: typeof by === 'string' ? by : null,
    user: typeof by === 'string' ? null : by,
  });
  const comments: DemoComment[] = [
    comment(401, 104, MARA, d.comments.c401, null, 10),
    comment(402, 104, LISA, d.comments.c402, 42, 60),
    comment(403, 104, JONAS, d.comments.c403, 65, 58, { resolved: 30 }),
    comment(404, 104, JONAS, d.comments.c404, 72, 40),
    comment(405, 104, KAI, d.comments.c405, null, 20, { parent: 404 }),
    comment(406, 104, 'Tom (Label)', d.comments.c406, 112, 25),
    comment(407, 104, LISA, d.comments.c407, 126, 30),
    comment(301, 103, MARA, d.comments.c301, 64, 25 * HOUR),
    comment(302, 103, JONAS, d.comments.c302, 82, 24 * HOUR, { resolved: 20 * HOUR }),
    comment(201, 102, MARA, `${REJECTION_PREFIX}${d.comments.c201}`, null, 3 * DAY - 60),
    comment(202, 102, JONAS, d.comments.c202, 33, 3 * DAY - 180),
    comment(203, 102, LISA, d.comments.c203, 63, 3 * DAY - 150, { resolved: 3 * DAY - 100 }),
    comment(204, 102, LISA, d.comments.c204, 144, 3 * DAY - 120),
    comment(101, 101, JONAS, d.comments.c101, 22, 7 * DAY - 60, { resolved: 6 * DAY }),
    comment(102, 101, MARA, d.comments.c102, 94, 7 * DAY - 30, { resolved: 4 * DAY }),
  ];
  const react = (n: number, emoji: string, people: Person[]) =>
    (comments.find((c) => c.id === uuid(n))!.reactions = [{ emoji, users: people.map(({ id, name }) => ({ id, name })) }]);
  react(404, '👍', [LISA, MARA]);
  react(405, '🔥', [JONAS]);
  react(406, '❤️', [KAI, JONAS, LISA]);

  const stem = (n: number, name: string, mb: number): DemoStem => ({
    id: uuid(n),
    trackId: uuid(20),
    name: `${d.nightBus} ${name}`,
    originalFileName: `${d.fileName}_${name.replace(/ /g, '_')}.wav`,
    mimeType: 'audio/wav',
    fileSize: Math.round(mb * 1024 * 1024),
    createdAt: ago(5 * DAY),
    createdById: KAI.id,
  });
  const stems: DemoStem[] = [
    stem(501, 'Kick In', 41.2), stem(502, 'Kick Out', 41.2), stem(503, 'Snare Top', 40.9), stem(504, 'Snare Bottom', 40.9),
    stem(505, d.stems.tom, 40.9), stem(506, 'Overheads', 81.7), stem(507, 'Room', 81.7), stem(508, 'Bass DI', 40.9),
    stem(509, d.stems.guitarL, 40.9), stem(510, d.stems.guitarR, 40.9), stem(511, 'Lead Vocal', 52.4), stem(512, d.stems.backings, 48.1),
  ];

  // Jonas has finished V4; Lisa forgot "Fertig", so her comments went out on their own
  const review = (n: number, versionN: number, by: Person, verdict: ReviewVerdict | null, commentCount: number, minutesAgo: number, note: string | null = null): DemoReview => ({
    id: uuid(n),
    versionId: uuid(versionN),
    verdict,
    note,
    commentCount,
    createdAt: ago(minutesAgo),
    guestName: null,
    user: by,
  });
  const reviews: DemoReview[] = [
    review(601, 104, JONAS, 'notes', 2, 35, d.reviewNote),
    review(602, 104, LISA, null, 2, 15),
    review(603, 102, MARA, 'changes', 1, 3 * DAY - 60, d.comments.c201),
  ];

  return { projects, tracks, versions, comments, stems, reviews };
}

// Seeded on the first request: the language is only known once a page is rendering
let db!: ReturnType<typeof seed>;
let seededIn: Locale | undefined;
let nextId = 900;

// The sample data is in the language of the page; after a switch it starts over
function ensureLanguage() {
  if (seededIn === locale()) return;
  db = seed();
  seededIn = locale();
}

// "Erledigt" and the last visit of each project; like every change in the demo they stay in this window
const overviewState = { dismissed: new Set<string>(), seenAt: new Map<string, string>() };

// Roles in the demo projects: Jonas owns them, Kai mixes and masters, Mara and Lisa are the band
const MEMBERS = [
  { userId: JONAS.id, role: 'owner', roles: ['owner'], canApprove: true },
  { userId: MARA.id, role: 'artist', roles: ['artist'], canApprove: true },
  { userId: LISA.id, role: 'artist', roles: ['artist'], canApprove: true },
  { userId: KAI.id, role: 'mixing_engineer', roles: ['mixing_engineer', 'mastering_engineer'], canApprove: false },
];
// The visitor is Mara, an artist with the rights the role presets
const MY_RIGHTS = rightsOfRoles(['artist']);

function overview() {
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  return {
    projects: db.projects.map((p) => ({ id: p.id, name: p.name, artist: p.artist, coverUrl: p.coverUrl, myRole: 'artist', myRoles: ['artist'], myRights: MY_RIGHTS, members: MEMBERS, seenAt: overviewState.seenAt.get(p.id) ?? null })),
    users: [MARA, KAI, LISA, JONAS],
    tracks: db.tracks.map((t) => ({ id: t.id, projectId: t.projectId, name: t.name, status: t.status, coverUrl: t.coverUrl, sortOrder: t.sortOrder, createdAt: t.createdAt, createdById: JONAS.id })),
    versions: db.versions.map((v) => ({
      id: v.id,
      trackId: v.trackId,
      versionNumber: v.versionNumber,
      label: v.label,
      branchLabel: v.branchLabel,
      parentVersionId: v.parentVersionId,
      status: v.status,
      createdById: v.createdById,
      createdAt: v.createdAt,
      duration: v.duration,
      integratedLufs: v.integratedLufs,
      decidedById: null,
      decidedAt: null,
      rejectionReason: withCounts(v).rejectionReason,
      hasActiveShareLink: v.id === uuid(104),
    })),
    comments: db.comments
      .filter((c) => !c.deletedAt && (c.parentId ? !find(db.comments, c.parentId).deletedAt : !c.body.startsWith(REJECTION_PREFIX)))
      .map((c) => ({
        id: c.id,
        versionId: c.versionId,
        parentId: c.parentId,
        userId: c.user?.id ?? null,
        guestName: c.guestName ?? null,
        timestampSeconds: c.timestampSeconds,
        resolvedAt: c.resolvedAt,
        createdAt: c.createdAt,
        body: c.body.slice(0, 200),
      })),
    // The two named listeners of the share link analytics below
    listens: [
      { versionId: uuid(104), listenerName: 'Tom (Label)', plays: 1, fullPlays: 1, maxSeconds: DEMO.duration, lastAt: ago(32) },
      { versionId: uuid(104), listenerName: 'Jonas', plays: 1, fullPlays: 0, maxSeconds: 130, lastAt: ago(70) },
    ],
    storage: { usedBytes: 0, versionBytes: 0, stemBytes: 0, limitBytes: 20 * 1024 ** 3, topTracks: [] },
    dismissedTaskKeys: [...overviewState.dismissed],
    tracksSeenAt: null,
  };
}

// Peaks of the files in static/demo, computed like the API does (ffmpeg, mono at 8 kHz,
// 800 block maxima), one byte per peak
const DEMO_PEAKS: Record<number, string> = {
  1: 'HD08RFFBUk07RFJAVjw8MUw8PjhEPkQzPD00ST81MkI4NzA9L0E2KlVWP15QSkhQTFFVh3RcWllZa391U0pnbJJuZlNJRlGdWFVFOUp9WF9dSliIdWlGUVdlhVp5XW94j4lzYWNwY7CDcYmqbaONh6WYcm6cWFVuroCYd1WnoWuhpF1Wc590inZtqoB0oYJfcIqyZLGBdLagerWqdoCsn3O1f2mylXOpjnZUp4NnmWVorXCPpXBsd6eOf5KLX6lxdpJweZq2kHWsimu1k6i7c3V5noink2eCtnpsnnRkeal5iYxdYap8oJpiboyqioeIgKmehWaPb3yPraWlg3Odo229smN/e7Vur5ZnsKBZbKFaYmuabJqCWa6vX6KWX1ual2eQi4Wpg2WQhINalY97oIdyuI24u7GJn7Cfq8GglbWutbqZhp26vK++n5a0osK7d5S1uMK5usOUv7fAw5+Np8C2trq0oL2tvL50l7S8qLbBiY20qb6+koyzvai/uI2utbO9uZajk8CUvbyWuLS1wMClu6DFnsO+mLe4mLeWeJNlbn1wjqJ1dY11X2p9bHBvZIeDdXBqc0VueH2Ga2V0eFRtYmdZcnKHlY+MkoF7kHKyp2V7rZKErYVnpYd1oIZdjKmGi4poabd0mpdqY2i0eJyQe1uobVykalZ3poG1hGq0oHW7smZpi7KCr5Zysa5zcKJlW3+odpGJhLCWcZqta214qmWam1ytfW+UkmBataCGonx2r4qzu62ajcDAmMOurbSouryXgo+7vpTAp5e4rrfCipWNxLaYw8ievKe+v7XCn8C7sr60kr6xyr6Yf6C/oLu5nYq9pbvAkaKUuqu7u6m0yKK3t5GgncCwucSXurKkucC+tK29u7nAtbuwo7q6kJKxtpzCvbCxuJO8vIyHwLimu7GMx7Skvr6htrq5pcCVm9K4ub+ekKK6wL3MuK+1uLu+fmlUV15qcGtJX1lPXkNVUkFORU9LVkxSQUw0RkhWSEtOUFdKQkBKOW1bRlhhWFVSY0VGTTlDQ1g8PDs9SE40KiEYGRYWDRAOCQoIBAI=',
  2: 'FCwoMTktOzkoMTorPSorIzcqLCYvLjAlJiskNC0nIy8oKiYrIi4nGz0/LkI7NjQ3NTg4jnNGPz9CUIxfPTNHToxoTz0yM0WnR0IzKDWLW049PDyOeF03Oj9GjlRaQFJXlYNdQ0ZNRatqWH+xaKmDZ6CgW1KhUEJ0qXmbeUqel1ObtUlHeqRolXVetoxfqYlOV4CnVqJ0WbeWYresWmCml2Cwb0+9jGaff10+oIVXqWFOqnGbr3VVhKN/aJJ1SZ51WZVzXZuqkVqnc0imfKmwYFuGqXmkp1xivmlQnXRMjKdumodTSp15oKtUVYixfpWDaaGkdVGYYVmQrYqigmOSmFi1r0lebalfp4ZZq5ZOZJtNS3OZYp1/SJukWaCcT0OjmVube2iigluVfGxHn5Vlq3ZWq46yurSJhbmokLqnga+vuMGYgJWwsp26lJm7msC/jHGaurO5v7iBp66/u4ySpr6wusG7hLClvrmNf622rrfAlI+zrMC6g5Sitae4vo2vuLO+v5J/lMO2urSNt6qswb2Lk4u/oL60pLGxhb2hZGNPVllPa3xVUmRXRE1WSU9WR2BpVlhNUFBbZ2FsUVFZWj9QR0dAT1dlb2Rwa1tYbFWqkFJ6rn9tsGZNoHpcpn5CjaJxl5NaWbZipqVWTXGycp6IYUarXk2UW0B0r3WliU+pmHG2uVNPe6V2ropasqNZWKZWSG6lXpdzY62RXJa5TlJqrl2ThkqpiF+ZiklFsJtooWtbn3q0sq2KhLe5mr+uirqlubydmYrBt5vAp5m6p7DMkIqPsLKZtKSDvqO+vaOIn768tbq3gaiqtb2RgZ27pa28lHDItbu+lHykuLm4vqWywae4u4COqLmpu8CHtbGZvL2umprCqMnBmLGpnbfBhpyxu5m+vW+msJ+7uo1mtLuZwbyKsLieubuMnsDAkcGgira1s8W4e6uvuqfDnJSssbSsflFIST9MSUg1QD43Qi08OCo3MDgxQzg8LT4zPDxKODY5OD04MCw2Kkw+ND9EPT05RDA0PSwxMz8pKCgsMzMmHhgQEhAPCQsKBgcFAwI=',
  3: 'FCwoMjktOzopMjgrPCorIzcqLSYvLjAkJiokMy0oIi4oKiYsIi8nGz0/LUE6NTY3NTc5jHNFPkBBTo1lPDNLTYxoUD0xMUWcR0EzKTWHXE5ANj2MfF06OkFHllZaP1NXlIJcQ0RNRqVxVYWlZaeIZ52eYFKfUUBxrHSedEqlnVGasUpFe6FqlnVesI9gqIpVTIavWKh0W6GXX7irWV6spWCvb1Gqg2aZiFs+rYhXpVtQq3WbqXdShKCRaJF0SaN0YJlvXJyph1qlckqldbG4YFySpXulmFlgu2lPoXRMkaxzlolUSp5snbVVVYSyeJV+aKaZeVGcW1mOs4qqf1yXq1W1t0lfb6pdpYRZpZhRZ51PSHqaXpl/R5mgWJ2hUEWxol6Ye2irgl2Xf21GqZRlsnlVnYyzs7aGd7Kyk8Cifq2wxbuYfZa1sp29lJ61qcHAkXuntLCvtryBuKm8wIyJlb+wtsLChLSrvraMf6OzrL3Bk5K1n7++hYyivLO7wZWhu6u/vI+Ckr62ub+NtquovsGSkom5or67rrSziMKWYGZOV1dPanpUVWVXR09UTE5PRmBmWVlPVk9cZ2JtUk1cWkBQR0k8UFFebmdpa1dXaFOmkVJ9rX5tp2VLoH5cnXxCiaJwiZVYWLJfn6NXTYCzbqSEZUakXkiVV0F1pXOqiE6mnG21sFNNe7R3rYhYuqJaWKJUSHWpX5Z1ZrCUWpywUFFqrV6TikqriFubjkpAsKJqoGddoYCvuK+MhL65m8GxiLKnvb6hmYK4vZ6/sZq2qL/LjoqQtbiZt6KFsqC/wKKKnrXAu7rAgqeww76PeJ+/qrjDmWbItLy/kXqit624wqWrt5/AvnmeoMOkwcCGs7Cawb+smKa7qL69la2pmrfChpKlw5i8vm6ltp/FvI1pvbuVwrmNrreRvrmHnry/lb+dirS2uce7eqO8taTElpSytrOufFFIRTxOS0Y0Pzo3QC06OSw2LzgxPTc6Kz40Oz1INzY0Nzw2Lyw3KUs9Nj5DPj05RS80PysxNUAoKScsMzMjHRgQEhAPCQsKBgcFAwI=',
  4: 'FCsnMTwrPDopMjctOyosJDcpLicvLzAmJy4kNS8qJS4nLCcsIy4oGj9BL0M6NTU4MDg5kHRIOz5CTotkPzJJTo5rTz8xM0qZSEE1KDiMaGBXSFuOlW9LXVJWkmBjTFNir4tlU1JXYKiDa4ewgrScebWedVq4Z1mOq3+pileprG2srGhWdayEjJFrqJV8qo9cXnGseaN1dLKaab+6d3e5pGm6jV+glGSzmnZOsZlwpHpjrIOiuHtoaq6Jd5mJZ5xvcaJ6dYW2lXSsg16ofLa7e26EuX2nm3J5pnlrq5BqeLODo55yaqGJrKNrc5Kzi5SZgqalcmCebHGEwaKzjGubpHazvl59frtst5l0o6Bga7prVW2ibLCHY7axYqejZFmpnmqhjICshG6kmXRcqKaFrndupImvtLmjorS1nr+olrC+uryrj5a0t7a6pqy4sb/ImI+bub68v7+duri9vqa3tsa408PHirK0ub6brLa4t7+8p6O2rL69oJyrvK6wv6S0vLW+vpiKocW7urivt8i9wc+uqZDFqsG7tLW3nMajcHZlZ1ZbfoRvZ2dVV15iV1daVW95bWlWW19obHyCVVltakpXSl1TX2JweW97c3BhdVa4lWGIspl2u3NZnIx9uJpcnrmLlJ5vc7d8qaRxanGocqWfd1qqcGmjcF2BrZmykl+5o2+4s3NhlrZ+v5plsZxsZbVvX4SzfKiMfbOnbrOucWturmqmnGWckF+koWBLraJqqX9op4q3s7Ghlba4ssDBnbqyvb6gqoi1ua+/say8sbvGp6OLtcC0uLmnwKq/vb2xvr/EtsK1oLCvur6llLDFssC+tY3Mtrq+uKSyyL3DvsG5xqnEwJqutcayvb+ds8+vvb69uKi8vsm+pa65tr3DnrS+vK6+vJGww67Au6aQscGuv8Cltrirurmntr23sr6rob67tc/Ao6e7uru9paexwLaygGBXY1lfZWVJVE01WEJQUkVIQkxJT1FSLE5OQ1ViPD9QTk1BPC1VO1ZISE5XSUxLUkYzTDw8TVk+NjVETUs4HhgQExAPCQsJBgcFAwI=',
};

function demoPeaks(v: DemoVersion): number[] {
  return Array.from(atob(DEMO_PEAKS[v.versionNumber]), (c) => Math.round((c.charCodeAt(0) / 255) * 1000) / 1000);
}

class NotFound extends Error {
  constructor() {
    super(t().landing.sample.notFound);
  }
}
const find = <T extends { id: string }>(list: T[], id: string): T => {
  const item = list.find((x) => x.id === id);
  if (!item) throw new NotFound();
  return item;
};

function withCounts(v: DemoVersion): Version & DemoVersion {
  const topLevel = db.comments
    .filter((c) => c.versionId === v.id && !c.parentId && !c.deletedAt)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const rejection = topLevel.find((c) => c.body.startsWith(REJECTION_PREFIX));
  const change = db.reviews
    .filter((r) => r.versionId === v.id && r.verdict === 'changes' && r.note)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  return {
    ...v,
    streamFileKey: v.audio,
    openCommentCount: topLevel.filter((c) => !c.resolvedAt).length,
    rejectionReason: v.status === 'rejected' ? (change?.note ?? (rejection ? rejection.body.slice(REJECTION_PREFIX.length) : null)) : null,
  };
}

function trackRow(t: DemoTrack) {
  const own = db.versions.filter((v) => v.trackId === t.id);
  return {
    ...t,
    coverImageUrl: t.coverUrl,
    versionCount: own.length,
    branchCount: new Set(own.map((v) => v.branchLabel).filter(Boolean)).size,
  };
}

// Like the API: closes Mara's pass, approving and "Änderungen nötig" decide the version
function addReview(versionId: string, verdict: ReviewVerdict, note: string | null) {
  const v = find(db.versions, versionId);
  const last = db.reviews.filter((r) => r.versionId === versionId && r.user?.id === MARA.id).reduce((max, r) => (r.createdAt > max ? r.createdAt : max), '');
  const commentCount = db.comments.filter((c) => c.versionId === versionId && c.user?.id === MARA.id && !c.deletedAt && c.createdAt > last).length;
  if (verdict === 'approve') v.status = 'approved';
  if (verdict === 'changes') v.status = 'rejected';
  const review: DemoReview = { id: uuid(nextId++), versionId, verdict, note: note || null, commentCount, createdAt: new Date().toISOString(), guestName: null, user: MARA };
  db.reviews.push(review);
  return review;
}

function addComment(versionId: string, input: { body: string; timestampSeconds?: number; parentId?: string }) {
  find(db.versions, versionId);
  const c: DemoComment = {
    id: uuid(nextId++),
    versionId,
    body: input.body,
    timestampSeconds: input.timestampSeconds ?? null,
    parentId: input.parentId ?? null,
    resolvedAt: null,
    createdAt: new Date().toISOString(),
    guestName: null,
    user: MARA,
  };
  db.comments.push(c);
  return c;
}

function activity() {
  const versionById = new Map(db.versions.map((v) => [v.id, v]));
  const nachtbus = find(db.tracks, DEMO.trackId);
  const project = find(db.projects, nachtbus.projectId);
  const base = { project: { id: project.id, name: project.name }, track: { id: nachtbus.id, name: nachtbus.name } };
  const versionRef = (v: DemoVersion) => ({ id: v.id, versionNumber: v.versionNumber, label: v.label });
  const events = [
    ...db.comments.filter((c) => !c.deletedAt).map((c) => ({
      type: 'comment' as const,
      id: c.id,
      createdAt: c.createdAt,
      user: c.user,
      guestName: c.guestName ?? null,
      ...base,
      version: versionRef(versionById.get(c.versionId)!),
      body: c.body,
      timestampSeconds: c.timestampSeconds,
    })),
    ...db.versions.map((v) => ({
      type: 'version' as const,
      id: v.id,
      createdAt: v.createdAt,
      user: KAI,
      guestName: null,
      ...base,
      version: versionRef(v),
      status: v.status,
    })),
  ];
  return events.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

type Body = Record<string, unknown> | undefined;
type Handler = (params: string[], body: Body) => unknown;

const ROUTES: [string, RegExp, Handler][] = [
  ['GET', /^\/tracks\/([\w-]+)$/, ([id]) => ({ track: find(db.tracks, id) })],
  ['GET', /^\/auth\/me$/, () => ({ user: { id: MARA.id, email: 'mara@example.org', name: MARA.name, avatarUrl: null } })],
  ['GET', /^\/projects$/, () => ({
    projects: db.projects.map((project) => ({
      project: { ...project, coverImageUrl: project.coverUrl, createdById: KAI.id, isArchived: false },
      role: 'artist',
      roles: ['artist'],
      rights: MY_RIGHTS,
      trackCount: db.tracks.filter((t) => t.projectId === project.id).length,
    })),
  })],
  ['GET', /^\/projects\/([\w-]+)$/, ([id]) => {
    const project = find(db.projects, id);
    return { project: { ...project, coverImageUrl: project.coverUrl }, role: 'artist', roles: ['artist'], rights: MY_RIGHTS };
  }],
  ['GET', /^\/tracks\/project\/([\w-]+)$/, ([id]) => ({
    tracks: db.tracks.filter((t) => t.projectId === id).sort((a, b) => a.sortOrder - b.sortOrder).map(trackRow),
  })],
  ['POST', /^\/tracks\/([\w-]+)$/, ([projectId], body) => {
    const now = new Date().toISOString();
    const track: DemoTrack = { id: uuid(1000 + db.tracks.length), projectId, name: String(body?.name ?? ''), description: null, coverUrl: null, status: 'sketch', section: null, sortOrder: db.tracks.length, createdAt: now, updatedAt: now };
    db.tracks.push(track);
    return { track: trackRow(track) };
  }],
  ['PATCH', /^\/tracks\/([\w-]+)$/, ([id], body) => {
    const t = find(db.tracks, id);
    if (typeof body?.name === 'string') t.name = body.name;
    if (typeof body?.status === 'string') t.status = body.status as TrackStatus;
    return { track: trackRow(t) };
  }],
  ['GET', /^\/versions\/track\/([\w-]+)$/, ([id]) => ({
    versions: db.versions.filter((v) => v.trackId === id).sort((a, b) => b.versionNumber - a.versionNumber).map(withCounts),
  })],
  ['POST', /^\/versions\/(?:project|track)\/([\w-]+)\/upload-url$/, ([id], body) => ({ uploadUrl: '', fileKey: `demo/${id}/${String(body?.fileName)}` })],
  ['POST', /^\/versions\/track\/([\w-]+)$/, ([trackId], body) => {
    const { audio, integratedLufs, truePeak, loudnessRange, bpm, keyRoot, keyScale } = find(db.versions, uuid(101));
    const version: DemoVersion = {
      id: uuid(2000 + db.versions.length), trackId,
      versionNumber: Math.max(0, ...db.versions.filter((v) => v.trackId === trackId).map((v) => v.versionNumber)) + 1,
      label: (body?.label as string) || null, notes: null, status: 'ready', originalFileName: String(body?.originalFileName),
      mimeType: String(body?.mimeType), fileSize: Number(body?.fileSize), duration: DEMO.duration,
      createdAt: new Date().toISOString(), createdById: MARA.id, parentVersionId: (body?.parentVersionId as string) ?? null,
      branchLabel: (body?.branchLabel as string) ?? null, audio, integratedLufs, truePeak, loudnessRange, bpm, keyRoot, keyScale,
    };
    db.versions.push(version);
    return { version: withCounts(version) };
  }],
  ['GET', /^\/versions\/([\w-]+)\/(?:stream|download)-url$/, ([id]) => ({ url: find(db.versions, id).audio })],
  ['GET', /^\/versions\/([\w-]+)\/waveform-data$/, ([id]) => demoPeaks(find(db.versions, id))],
  ['POST', /^\/versions\/([\w-]+)\/approve$/, ([id]) => {
    addReview(id, 'approve', null);
    return { version: withCounts(find(db.versions, id)) };
  }],
  ['POST', /^\/versions\/([\w-]+)\/unapprove$/, ([id]) => {
    const v = find(db.versions, id);
    v.status = 'ready';
    // Like the API: the verdict goes, what was already sent stays
    for (const r of db.reviews) if (r.versionId === id && r.user?.id === MARA.id && r.verdict === 'approve') r.verdict = null;
    db.reviews = db.reviews.filter((r) => r.verdict || r.commentCount || r.note);
    return { version: withCounts(v) };
  }],
  ['POST', /^\/versions\/([\w-]+)\/reject$/, ([id], body) => {
    addReview(id, 'changes', String(body?.reason ?? ''));
    return { version: withCounts(find(db.versions, id)) };
  }],
  ['POST', /^\/versions\/([\w-]+)\/reviews$/, ([id], body) => ({
    review: addReview(id, body?.verdict as ReviewVerdict, (body?.note as string | undefined) ?? null),
  })],
  // Nobody gets a push in the demo
  ['POST', /^\/versions\/([\w-]+)\/reviews\/remind\/([\w-]+)$/, () => ({ message: 'Reminded' })],
  ['POST', /^\/versions\/([\w-]+)\/promote$/, ([id]) => {
    const v = find(db.versions, id);
    v.branchLabel = null;
    return { version: withCounts(v) };
  }],
  ['PATCH', /^\/versions\/([\w-]+)$/, ([id], body) => {
    const v = find(db.versions, id);
    if (body && 'label' in body) v.label = (body.label as string | null) ?? null;
    if (body && 'notes' in body) v.notes = (body.notes as string | null) ?? null;
    if (body && 'bpm' in body) v.bpm = (body.bpm as number | null) ?? null;
    if (body && 'keyRoot' in body) v.keyRoot = (body.keyRoot as string | null) ?? null;
    if (body && 'keyScale' in body) v.keyScale = (body.keyScale as string | null) ?? null;
    return { version: withCounts(v) };
  }],
  ['GET', /^\/comments\/version\/([\w-]+)$/, ([id]) => {
    // Like the API: a deleted comment with replies stays as an empty placeholder
    const own = db.comments.filter((c) => c.versionId === id);
    const answered = new Set(own.filter((c) => !c.deletedAt && c.parentId).map((c) => c.parentId));
    const v = find(db.versions, id);
    const reviewed = new Set(db.reviews.filter((r) => r.versionId === id && r.verdict).map((r) => r.user?.id));
    return {
      comments: own
        .filter((c) => !c.deletedAt || (!c.parentId && answered.has(c.id)))
        .map((c) => (c.deletedAt ? { ...c, body: '', guestName: null, restorable: c.user?.id === MARA.id } : c))
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
      reviews: db.reviews.filter((r) => r.versionId === id).sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
      // Mara, Lisa and Jonas may approve in the demo; Kai uploads
      waiting: [JONAS, LISA, MARA].filter((p) => p.id !== v.createdById && !reviewed.has(p.id)),
      uploader: [MARA, KAI, LISA, JONAS].find((p) => p.id === v.createdById) ?? null,
    };
  }],
  ['POST', /^\/comments\/version\/([\w-]+)$/, ([id], body) => ({
    comment: addComment(id, body as { body: string; timestampSeconds?: number; parentId?: string }),
  })],
  ['POST', /^\/comments\/([\w-]+)\/resolve$/, ([id]) => {
    const c = find(db.comments, id);
    c.resolvedAt = new Date().toISOString();
    return { comment: c };
  }],
  ['POST', /^\/comments\/([\w-]+)\/reopen$/, ([id]) => {
    const c = find(db.comments, id);
    c.resolvedAt = null;
    return { comment: c };
  }],
  ['POST', /^\/comments\/([\w-]+)\/reactions$/, ([id], body) => {
    // Like the API: Mara's reaction comes or goes, the groups stay in picker order
    const c = find(db.comments, id);
    const emoji = String(body?.emoji);
    const groups = c.reactions ?? [];
    const group = groups.find((r) => r.emoji === emoji);
    const reacted = !group?.users.some((u) => u.id === MARA.id);
    if (group && !reacted) group.users = group.users.filter((u) => u.id !== MARA.id);
    else if (group) group.users.push({ id: MARA.id, name: MARA.name });
    else groups.push({ emoji, users: [{ id: MARA.id, name: MARA.name }] });
    c.reactions = groups
      .filter((r) => r.users.length > 0)
      .sort((a, b) => COMMENT_REACTIONS.indexOf(a.emoji as never) - COMMENT_REACTIONS.indexOf(b.emoji as never));
    return { reacted, reactions: c.reactions };
  }],
  ['PATCH', /^\/comments\/([\w-]+)$/, ([id], body) => {
    const c = find(db.comments, id);
    c.body = String(body?.body ?? c.body);
    return { comment: c };
  }],
  ['DELETE', /^\/comments\/([\w-]+)$/, ([id]) => {
    find(db.comments, id).deletedAt = new Date().toISOString();
    return { message: 'Comment deleted' };
  }],
  ['POST', /^\/trash\/comment\/([\w-]+)\/restore$/, ([id]) => {
    find(db.comments, id).deletedAt = null;
    return { ok: true };
  }],
  ['GET', /^\/stems\/track\/([\w-]+)$/, ([id]) => ({ stems: db.stems.filter((s) => s.trackId === id) })],
  // The track page counts the files next to the track; the demo has none
  ['GET', /^\/files\/project\/([\w-]+)$/, () => ({ files: [], canDownload: false })],
  ['GET', /^\/tracks\/([\w-]+)\/open$/, ([id]) => {
    const approved = db.versions.find((v) => v.trackId === id && v.status === 'approved');
    const people = [MARA, KAI, LISA, JONAS].filter((p) => p.id === approved?.createdById || db.stems.some((s) => s.trackId === id && s.createdById === p.id));
    return {
      open: {
        license: null,
        openedAt: null,
        requestedById: null,
        versionId: approved?.id ?? null,
        allowedLicenses: ['cc-by-sa', 'cc-by', 'cc0'],
        contributors: people.map((p) => ({ ...p, stemCount: db.stems.filter((s) => s.trackId === id && s.createdById === p.id).length, consented: false })),
      },
    };
  }],
  ['GET', /^\/activity$/, () => ({ events: activity() })],
  ['GET', /^\/share\/version\/([\w-]+)$/, () => ({
    links: [{ id: uuid(601), token: '7f3a9c41e2d0b8a64c1f', expiresAt: null, allowComments: true, allowDownload: false, hasPassword: false, createdAt: new Date(Date.now() - 50 * 60_000).toISOString() }],
  })],
  ['GET', /^\/share\/version\/([\w-]+)\/analytics$/, () => {
    const at = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
    return {
      totalOpens: 6,
      totalPlays: 5,
      uniqueListeners: 4,
      avgListenSeconds: 118,
      completionRate: 60,
      events: [
        { id: uuid(701), listenerName: 'Tom (Label)', openedAt: at(32), firstPlayAt: at(31), listenSeconds: 155, completed: true },
        { id: uuid(702), listenerName: 'Jonas', openedAt: at(70), firstPlayAt: at(69), listenSeconds: 130, completed: false },
        { id: uuid(703), listenerName: null, openedAt: at(95), firstPlayAt: null, listenSeconds: 0, completed: false },
      ],
    };
  }],
  ['GET', /^\/overview$/, () => overview()],
  ['GET', /^\/requests$/, () => ({ requests: [] })],
  // The project page's "Auftrag" tab; the demo has no plan, so it explains deliveries
  ['GET', /^\/deliveries\/project\/([\w-]+)$/, () => ({ deliveries: [], canCreate: false })],
  ['GET', /^\/mcp\/connections$/, () => ({ connections: [], scope: 'music:read' })],
  ['GET', /^\/payment-account$/, () => ({
    account: { lightningAvailable: false, lightning: { connected: false, alias: null }, transfer: null, updatedAt: null },
  })],
  ['GET', /^\/studio-brand$/, () => ({
    brand: { name: null, line: null, logoKey: null, logoUrl: null, shown: false, allowed: false },
  })],
  ['POST', /^\/overview\/dismissals$/, (_, body) => {
    overviewState.dismissed.add(String(body?.taskKey));
    return { ok: true };
  }],
  ['DELETE', /^\/overview\/dismissals$/, (_, body) => {
    overviewState.dismissed.delete(String(body?.taskKey));
    return { ok: true };
  }],
  ['POST', /^\/overview\/seen$/, (_, body) => {
    const projectId = String(body?.projectId);
    const seenAt = new Date().toISOString();
    overviewState.seenAt.set(projectId, seenAt);
    return { projectId, seenAt };
  }],
];

/** The example on /offen: Nachtbus as GET /open/:trackId would return it once opened. */
export function demoOpenTrack() {
  ensureLanguage();
  const d = t().landing.sample;
  const mix = find(db.versions, uuid(104));
  const people = [JONAS, KAI, LISA, MARA];
  return {
    track: { id: OPEN_EXAMPLE_ID, name: d.nightBus, description: null, credit: null, forkedFromId: null },
    artist: d.band,
    people: people.map((p) => ({ ...p, handle: null })),
    stars: 12,
    starred: false,
    license: 'cc-by' as const,
    credit: d.credit(d.nightBus, d.band, people.map((p) => p.name).join(', '), `${location.origin}/offen/${OPEN_EXAMPLE_ID}`),
    coverUrl: COVER,
    version: { duration: mix.duration },
    streamUrl: mix.audio,
    waveformUrl: null,
    peaks: demoPeaks(mix),
    stems: db.stems.filter((s) => s.trackId === DEMO.trackId).map((s) => ({ id: s.id, name: s.name, fileSize: s.fileSize })),
    remixes: { count: 0, open: [] },
  };
}

/** Answers a request like the API under /api/v1 would, from the sample data. */
export async function demoRequest<T>(method: string, path: string, body?: unknown): Promise<T> {
  await new Promise((resolve) => setTimeout(resolve, 80));
  ensureLanguage();
  const pathname = path.split('?')[0];
  for (const [m, pattern, handler] of ROUTES) {
    const match = m === method ? pattern.exec(pathname) : null;
    if (match) return structuredClone(handler(match.slice(1), body as Body)) as T;
  }
  console.warn(`[Demo] ${method} ${pathname} is missing in the demo data`);
  throw new Error(t().landing.sample.unavailable);
}
