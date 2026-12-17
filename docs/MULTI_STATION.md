# Multi-station users and the Division Manager role

## What it does

An employee has one **home station** (`users.division_id`, unchanged) and may be assigned **further stations**
of the same office (`user_divisions`, migration 0039). They can switch between all of them with the station
picker in the app, also offline, and every permission is checked in the station of the record being touched,
exactly as before.

"Station" here is a division (`divisions`, kind `station` or `headquarters`), not a railway stop
(`railway_stations`).

| Role | Stations |
|---|---|
| Super Admin | Every division (unchanged) |
| Admin | Every division of their office, automatically (unchanged). Assignments add nothing. |
| Division Manager (new, id 7) | Home + assigned stations |
| Manager, Supervisor/EHK, Janitor, Contractor | Home + assigned stations (the screens offer it for Manager; the API accepts any role) |

Temporary charge (`charge_maps`, dated) still works alongside.

## Division Manager

Role id 7, appended so existing ids keep their meaning. It ranks between Admin and Manager:

- Admin and Super Admin may create and manage Division Managers.
- A Division Manager manages Managers, Supervisors/EHK and Janitors, in every station they hold.
- Its rights start as Manager's (`catalog.DIVISION_MANAGER_GRANTS`, global grants inserted by migration 0039).
  Office Admins tune them in Master data → Role rights like any other role.
- It may hold temporary charge.

## ACCA and ACCA-CUM-Supervisor

Role ids 8 and 9 (migration 0054, app database v32). An ACCA (AC coach attendant) works as a Janitor does: allocated to
journeys, and counted with the janitors (G1, G2, "Target Janitor") in the reports. An ACCA-CUM-Supervisor works as a
Supervisor/EHK: may be a journey's supervisor and is the EHK in the reports (`catalog.SUPERVISOR_ROLES`). The people who
may create Janitors and Supervisors may create them. Each started with a copy of that role's rights, those set for an
office or a station included. Role rights changes the ACCA-CUM-Supervisor's on their own from then on; it does not list
Janitor and ACCA, who do not sign in.

## Assigning stations

Master data → Users: **Add user** (for Admin, Division Manager and Manager roles, an "Other stations" list),
the row menu **Stations…**, and the user's profile (**Edit stations** in Employment). API:
`PUT /users/{id}/divisions {division_ids}`, or `division_ids` on `POST /users` / `PATCH /users/{id}`.
`division_ids` is every station including home; the home station is always kept.

**Several users at once:** tick them in the Users list (also across pages, or "Select all") and choose **Move to
station / client**. Their home station and further stations are replaced by the ones ticked there, which may be of
another office. API: `POST /users/move {user_ids, home_division_id, division_ids, allow_open_work}`. All are moved or
none; `users_not_moved` lists each employee who cannot be, with the reason. An employee on a journey not yet over at a
station they would leave is listed too, unless `allow_open_work` is true: they can then no longer open that journey.

A registered face follows the home station, for a single move as well.

Rules (server-side):
- Only stations of the home station's office (`cross_office` otherwise), at most 20 besides home.
- The person assigning must manage users in every station they add or remove and must be allowed to manage the
  employee's role. Stations they do not manage are left as they were.
- Removing a station where the employee supervises or is allocated to a journey not yet over is refused
  (`division_has_open_work`). Removal deactivates the row; records made there keep their `division_id`.
- Every change is audited (`user.divisions.update`, before and after).
- Moving the home station drops further stations of the old office.

The employee is managed from their home station: a station's Users list also shows people assigned to it
("Assigned here"), but only their home station's managers get the edit actions.

## When changes take effect

- **Server:** immediately. Divisions are resolved from the database on every request, so a removed station is
  refused at the next call, including `/sync/batch` uploads.
- **App:** at its next `/auth/me` (sign-in, refresh or reconnect). Until then an offline device may still show the
  removed station; anything captured there is refused by the server when it syncs, with a message, and is not
  deleted from the device. The offline lease carries no division list, so the lease's 24 hours play no part.
- **Sync download** covers every station the employee holds (it always used the full division scope).

## Rollout

1. Back up the database.
2. Deploy the server (runs migration 0039). No backfill: existing users keep exactly their home station.
3. Publish the app bundle (adds local migration v30 for the Division Manager role, so a Division Manager's
   profile can be cached offline). Older app builds keep working: the API changes only add fields.

Downgrade of 0039 refuses while any user is a Division Manager.
