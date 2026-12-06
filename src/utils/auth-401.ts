/**
 * Which 401 responses mean "your login token is the problem" (so the app should
 * ask the user to unlock) versus a 401 about something else, such as a wrong PIN
 * typed into Settings, which must stay an inline error.
 *
 * The details below are the exact strings FastAPI/backend/auth.py send for a
 * missing or invalid/expired bearer token.
 */
export type Reauth401Reason = 'expired' | 'no-token';

export const TOKEN_PROBLEM_DETAILS: readonly string[] = [
  'Not authenticated',
  'Could not validate credentials',
];

export function reauthReasonFor(status: number, detail: string, hadToken: boolean): Reauth401Reason | null {
  if (status !== 401 || !TOKEN_PROBLEM_DETAILS.includes(detail)) return null;
  return hadToken ? 'expired' : 'no-token';
}
