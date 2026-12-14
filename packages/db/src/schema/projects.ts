import {
  pgTable,
  pgEnum,
  uuid,
  varchar,
  text,
  boolean,
  timestamp,
  unique,
  index,
} from 'drizzle-orm/pg-core';
import { users } from './users.js';

export const projectRoleEnum = pgEnum('project_role', [
  'owner',
  'producer',
  'recording_engineer',
  'mixing_engineer',
  'mastering_engineer',
  'artist',
  'label',
  'management',
  'viewer',
]);

export const projects = pgTable('projects', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: varchar('name', { length: 255 }).notNull(),
  description: text('description'),
  artist: varchar('artist', { length: 255 }),
  coverImageUrl: text('cover_image_url'),
  createdById: uuid('created_by_id')
    .references(() => users.id)
    .notNull(),
  isArchived: boolean('is_archived').default(false).notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
}, (t) => [index().on(t.coverImageUrl)]);

export const projectMembers = pgTable(
  'project_members',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    projectId: uuid('project_id')
      .references(() => projects.id, { onDelete: 'cascade' })
      .notNull(),
    userId: uuid('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    role: projectRoleEnum('role').notNull(),
    // A person can hold several roles in one project, role is the first of them
    extraRoles: projectRoleEnum('extra_roles').array().default([]).notNull(),
    canUpload: boolean('can_upload').default(false).notNull(),
    canComment: boolean('can_comment').default(true).notNull(),
    canApprove: boolean('can_approve').default(false).notNull(),
    // Downloading originals and inviting: preset by the roles like the three above (rightsOfRoles)
    canDownload: boolean('can_download').default(false).notNull(),
    canInvite: boolean('can_invite').default(false).notNull(),
    invitedAt: timestamp('invited_at').defaultNow().notNull(),
    // Leaving the project page; newer activity there shows as new. Null: users.tracks_seen_at counts
    seenAt: timestamp('seen_at'),
  },
  (table) => [unique().on(table.projectId, table.userId), index().on(table.userId)],
);
