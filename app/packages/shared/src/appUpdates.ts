// OBI updates (migration 0209, Elise 2026-12-04): what changed in OBI, told to
// the people who use it. A popup closed with OK, then kept in Notifications ›
// OBI updates. A super admin posts one in Admin › Settings › OBI updates, or
// scripts/post-update.mts does after a release.

export const APP_UPDATE_TITLE_MAX = 120;
export const APP_UPDATE_BODY_MAX = 4000;
/** An update older than this no longer pops up; it stays in Notifications. */
export const APP_UPDATE_POPUP_DAYS = 30;

export interface AppUpdate {
  id: string;
  title: string;
  /** Plain text; a line starting "- " is drawn as a bullet. */
  body: string;
  created_at: string;
  /** Still to be closed with OK by the person signed in. */
  pending: boolean;
}

export interface AppUpdateInput {
  title: string;
  body: string;
  /** Role codes it is for; empty = everyone. */
  roles: string[];
}

export interface AdminAppUpdate extends AppUpdateInput {
  id: string;
  created_at: string;
  created_by_name: string | null;
  /** How many people clicked OK. */
  seen: number;
}

export function appUpdateProblem(input: Pick<AppUpdateInput, 'title' | 'body'>): string | null {
  const title = input.title.trim();
  const body = input.body.trim();
  if (!title) return 'The update needs a title.';
  if (title.length > APP_UPDATE_TITLE_MAX) return `The title can be at most ${APP_UPDATE_TITLE_MAX} characters.`;
  if (!body) return 'Write what changed.';
  if (body.length > APP_UPDATE_BODY_MAX) return `The text can be at most ${APP_UPDATE_BODY_MAX} characters.`;
  return null;
}
