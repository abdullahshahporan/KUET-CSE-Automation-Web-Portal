# Public release verification: 23 November 2026

This records local work against `DeptFlow_Revision_Verification_Review.md`.
The review checked public documentation and explicitly did not audit all routes.
Its “resolved” labels are not an independent security certification.

## What changed

- Removed the blanket README assertion that all sensitive tables have verified RLS.
- Kept the accurate statement that no enforced CSP is claimed. `next.config.ts`
  has other response headers, but no Content-Security-Policy header.
- Documented test, type-check, fixture, and release-verification commands in the
  README Testing section. Node 22-24 (tested 24.19.0) was already corrected locally.
- Distinguished TV source 1.1.0 from the historical 1.0.0 Windows installer.
  The old tag is not moved or relabeled to claim it contains the newer source.
- Updated the remaining README repository links, draft-lock wording, and private
  notification update description. Cookie settings are no longer called a full
  CSRF defense.
- Versioned all twelve authoritative academic migrations and the separate CMS
  baseline and security boundary. Historical SQL snapshots are not an
  alternative installation path for this revision.
- Added `migration-manifest.json` with filenames and LF-normalized SHA-256 hashes.
  `npm run check:migrations` rejects missing, additional, or modified academic SQL
  and requires both CMS files. `npm run verify:release` runs this check before
  lint, type checks, tests, production compilation, and the real PostgreSQL test.
- Added stable `activity_id` values to generated draft slots. Draft edits now
  validate unique in-draft IDs, move every linked row together, retain the
  original Saturday option, and commit rows and metrics through one RPC.
- Added a service-only publication RPC that locks the actor, draft, teachers,
  rooms, offerings, and existing slots; rejects stale revisions; rechecks current
  conflicts; and replaces slots, records the immutable version, selects the
  draft, and queues notification outbox rows in one transaction.
- Published the complete 56-activity synthetic benchmark under `validation/`,
  including input, baseline, runner, output, environment metadata, and usage notes.

## Route inspection and tested scope

| Route or component | What was inspected or tested |
|---|---|
| `src/lib/serverAuth.ts` | Signature and expiry validation, current profile role/active state/session version, administrator permissions, and requested role restrictions. Existing tests cover token failures and revocation. |
| `teacher-portal/marks` | Both handlers require teacher/head. `teachingScope` filters an active offering by the session user's teacher ID and loads active enrolments. POST rejects a course or student outside that scope; GET filters by offering and enrolled rolls. |
| `teacher-portal/geo-attendance` | Handlers require teacher/head, derive teacher identity from the session, and check assigned offering or owned room. |
| `geo-room-locations` | All handlers require admin/head before resource queries. |
| `student/geo-attendance` | Both handlers require student. POST passes `auth.user.id` to the attendance transaction rather than a submitted student ID. GET filters offerings by active enrolment. |

The unauthenticated-handler tests cover all exported GET/POST/PATCH/DELETE
handlers in the named routes. Added checks verify that a valid student session
gets 403 on the marks, teacher geo-attendance, and room-location handlers.
This is not a complete test matrix for every authenticated cross-resource case.

The isolated PGlite database test explicitly checks `relrowsecurity` for
`profiles`, `students`, `notifications`, `device_push_tokens`,
`geo_attendance_logs`, and `password_recovery_tokens`. It tests denied anonymous
reads of those tables, private inbox visibility, forbidden password-column access,
and token ownership. Other checks cover attendance rollback, bookings, session
revocation, and outbox creation. This does not certify all tables, Storage policies,
hosted grants, or production deployment behavior.

## Executed verification

The public SQL manifest matched 12 academic migrations and two CMS files.
`npm run verify` passed locally: lint and TypeScript passed, all 42 tests passed
with zero skips, and the Next.js production build completed. The database cases
install the entire migration sequence in isolated PGlite instances. The TV
package also passed 10 tests, type checking, and its renderer/Electron build.
`npm run reproduce:benchmark` reproduced 57 optimized nodes, 5,795 pruned
values, zero hard conflicts, and exhaustion of the 1,000,000-node chronological
baseline budget. The local PostgreSQL service was reachable but its credentials
were not available to this workspace, so the multi-connection test is configured
in GitHub Actions with an isolated PostgreSQL 16 service and is not represented
as a local pass here.

## Release requirements

The source tree now contains the matching schema, migrations, configuration
templates, tests, and fixtures needed for verification. Before a tagged release,
run `npm run verify:release` against the exact archive and record the successful
GitHub Actions run. Hosted Supabase deployment and existing-data migration still
require a reviewed staging rehearsal and backup.

Run the TV and mobile checks in their own packages and record the final source
revisions and artifact checksums. Verify the hosted configuration and workflows
in staging before deploying a coordinated server, policy, and client update.
Local PGlite tests do not verify production records, Storage policies, real-device
push delivery, or every route's authenticated cross-resource behavior.

The TV source version is 1.1.0; the historical 1.0.0 installer is a different
artifact. Optimized Android testing APKs use debug signing. A production Android
release requires a registered application ID, matching Firebase registration,
and a private signing key. Do not use a debug key for a store release.
