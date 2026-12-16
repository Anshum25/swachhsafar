"""Permission catalog and default role grants. Seeded by migration 0001; divisions may override per role
through role_permissions rows with a division_id."""

from app.models.org import RoleId

ROLES = [
    (RoleId.SUPER_ADMIN, "super_admin", "Super Admin", 1),
    (RoleId.ADMIN, "admin", "Admin", 2),
    (RoleId.DIVISION_MANAGER, "division_manager", "Division Manager", 3),
    (RoleId.MANAGER, "manager", "Manager", 3),
    (RoleId.SUPERVISOR, "supervisor", "Supervisor/EHK", 4),
    (RoleId.ACCA_SUPERVISOR, "acca_supervisor", "ACCA-CUM-Supervisor", 4),
    (RoleId.JANITOR, "janitor", "Janitor", 5),
    (RoleId.ACCA, "acca", "ACCA", 5),
    (RoleId.CONTRACTOR, "contractor", "Contractor", 6),
    (RoleId.EMPLOYEE, "employee", "Employee", 5),
]

# Who may be a journey's supervisor; the reports call them EHK. The rest of its staff are FIELD_STAFF_ROLES.
SUPERVISOR_ROLES = {RoleId.SUPERVISOR, RoleId.ACCA_SUPERVISOR}
FIELD_STAFF_ROLES = {RoleId.JANITOR, RoleId.ACCA}

# One right per report of the Reports page (migration 0053), so an office or a station can be given some of them.
# Every role starts with all of them; they count only together with reports.read (principal.permissions_in), which
# stays the switch for the page as a whole.
REPORT_RIGHTS: dict[str, str] = {
    "reports.attendance_summary": "Attendance summary report",
    "reports.journey_full": "Full journey report",
    "reports.passenger_feedback": "Passenger feedback report",
    "reports.railway_feedback": "Railway feedback report",
    "reports.inspection_list": "Inspection list report",
    "reports.psi_statement": "PSI statement report",
    "reports.journey_summary": "Journey summary report",
    "reports.inspections": "Inspections report",
    "reports.psi": "PSI report",
    "reports.verification": "PNR / OTP report",
    "reports.timetables": "Timetables report",
    "reports.complaints": "Complaints report",
    "reports.inventory": "Inventory report",
    "reports.station_activities": "Station activities report",
    "reports.feedback_forms": "Feedback forms (official format) report",
}

# Reports still being tried out: only the Super Admin has them until Role rights gives them to a role
# (migration 0066 grants reports.feedback_forms to the Super Admin alone).
SUPER_ADMIN_FIRST = {"reports.feedback_forms"}

PERMISSIONS: dict[str, tuple[str, str]] = {
    "divisions.manage": ("admin", "Create and modify divisions"),
    "clients.read": ("admin", "View clients, their modules and credit balance"),
    "clients.manage": ("admin", "Create and modify clients and their module subscription"),
    "credits.manage": ("admin", "Add credits, set the per-journey rate, adjust a balance"),
    "setup.manage": ("admin", "Pick the office's stations and the trains planned from them (Stations & trains)"),
    "policies.manage": ("admin", "Modify division operational policies"),
    "permissions.manage": ("admin", "Modify role permission grants"),
    "charge.manage": ("admin", "Manage temporary division charge"),
    "audit.read": ("admin", "Read audit logs"),
    "users.read": ("users", "List and view users"),
    "users.manage": ("users", "Create, update, deactivate users"),
    "users.kyc.read": ("users", "Read restricted employee KYC data"),
    "users.kyc.manage": ("users", "Modify restricted employee KYC data"),
    "trains.read": ("masters", "View trains and coaches"),
    "trains.manage": ("masters", "Manage trains, coaches and inspection configuration"),
    # The heading printed on downloaded reports, apart from the division's working rules (migration 0051).
    "report_header.manage": ("masters", "Edit the report header printed on downloaded reports"),
    # The master lists of a module belong to that module (migration 0041): an office that has not
    # subscribed to complaints, feedback or inventory has no use for their categories, questions or items.
    "questions.manage": ("feedback", "Manage feedback question banks"),
    "inventory.items.manage": ("inventory", "Manage inventory item master"),
    "complaints.masters.manage": ("complaints", "Manage complaint categories and departments"),
    "journeys.read": ("journeys", "View journeys the user is involved in"),
    "journeys.read_all": ("journeys", "View all journeys in the division"),
    "journeys.manage": ("journeys", "Create, update, cancel journeys and assign supervisors"),
    "staff.manage": ("journeys", "Allocate and remove journey staff"),
    "attendance.submit": ("attendance", "Submit attendance for allocated staff"),
    "attendance.read": ("attendance", "View attendance"),
    "attendance.review": ("attendance", "Verify or reject attendance"),
    # Migration 0076: given to the Super Admin alone; Role rights hands it to other roles.
    "attendance.delete": ("attendance", "Delete attendance records (the stage opens again to be retaken)"),
    "inspections.submit": ("inspections", "Submit coach inspections"),
    "inspections.read": ("inspections", "View inspections"),
    "inspections.review": ("inspections", "Verify or reject inspections"),
    # Migration 0065: given to Super Admin and Admin; offices hand it to other roles in Role rights.
    "inspections.delete": ("inspections", "Delete inspection records (the slot opens again to be retaken)"),
    "feedback.collect": ("feedback", "Collect passenger feedback"),
    "feedback.railway.submit": ("feedback", "Record railway official feedback"),
    "feedback.read": ("feedback", "View feedback"),
    "feedback.review": ("feedback", "Void passenger feedback"),
    "complaints.create": ("complaints", "Raise complaints"),
    "complaints.read": ("complaints", "View complaints"),
    "complaints.manage": ("complaints", "Process, forward and close complaints"),
    "inventory.read": ("inventory", "View journey inventory"),
    "inventory.transact": ("inventory", "Record inventory issue/return"),
    "reports.read": ("reports", "Read reports"),
    **{code: ("reports", description) for code, description in REPORT_RIGHTS.items()},
    # Its own module, so only the offices given it in Clients & Credits see this report (migration 0072).
    "reports.feedback_forms": ("feedback_forms", REPORT_RIGHTS["reports.feedback_forms"]),
    # Masters > Feedback forms, apart from the report (migration 0074): a role can print the forms without
    # being able to change their words or where each is used.
    "feedback_forms.manage": ("feedback_forms", "Word the office's paper feedback forms and choose where each is used"),
    "dashboard.read": ("reports", "Read dashboard metrics"),
    "media.upload": ("media", "Upload media evidence"),
    # Station activities (migration 0032). Each is its own module, so an office may subscribe to either.
    "garbage.config.manage": ("garbage", "Switch garbage collection on for trains and choose its stations"),
    "garbage.submit": ("garbage", "Record garbage collection at a journey's stations"),
    "garbage.read": ("garbage", "View garbage collection records and reports"),
    "watering.config.manage": ("watering", "Switch carriage watering on for trains and choose its stations"),
    "watering.submit": ("watering", "Record carriage watering at a journey's stations"),
    "watering.read": ("watering", "View carriage watering records and reports"),
    # Employee attendance (migration 0059): office staff, apart from journeys.
    "employee_attendance.submit": ("employee_attendance", "Check in and out at your work location"),
    "employee_attendance.read": ("employee_attendance", "View employee attendance and its report"),
    "employee_attendance.locations.manage": ("employee_attendance", "Manage work locations and who checks in at them"),
}

# Which module each permission belongs to, and every module there is. A client's subscription is checked
# against these (app/security/principal.py), so a new permission is gated by its module automatically.
PERMISSION_MODULE: dict[str, str] = {code: module for code, (module, _) in PERMISSIONS.items()}
ALL_MODULES: frozenset[str] = frozenset(PERMISSION_MODULE.values())

_ALL = set(PERMISSIONS)
_FIELD = {
    "trains.read", "journeys.read", "attendance.submit", "attendance.read", "inspections.submit", "inspections.read",
    "feedback.collect", "feedback.railway.submit", "feedback.read", "complaints.create", "complaints.read",
    "inventory.read", "inventory.transact", "media.upload",
    "garbage.submit", "garbage.read", "watering.submit", "watering.read",
}

# Only the Super Admin creates clients and moves credits: an administrator inside a client must not be
# able to subscribe their own office to another module or top up its own wallet. Reading the balance is
# fine, and is what shows them when to ask for a top-up.
SUPER_ADMIN_ONLY = {"divisions.manage", "clients.manage", "credits.manage"}

# Rights only the Super Admin starts with, which Role rights may still give to other roles: deleting attendance
# removes proof that someone was on board, so no office role has it until someone decides it should.
SUPER_ADMIN_DEFAULT = {"attendance.delete"}

DEFAULT_GRANTS: dict[RoleId, set[str]] = {
    RoleId.SUPER_ADMIN: _ALL,
    RoleId.ADMIN: _ALL - SUPER_ADMIN_ONLY - SUPER_ADMIN_FIRST - SUPER_ADMIN_DEFAULT,
    RoleId.MANAGER: {
        "users.read", "users.manage", "trains.read", "trains.manage", "journeys.read", "journeys.read_all",
        "journeys.manage", "staff.manage", "attendance.read", "attendance.review", "inspections.read",
        "inspections.review", "feedback.read", "feedback.review", "complaints.create", "complaints.read",
        "complaints.manage", "inventory.read", "inventory.transact", "reports.read", "dashboard.read", "media.upload",
        "garbage.config.manage", "garbage.read", "watering.config.manage", "watering.read",
        "employee_attendance.read", "employee_attendance.locations.manage",
    },
    RoleId.SUPERVISOR: _FIELD,
    RoleId.JANITOR: {"journeys.read", "attendance.submit", "attendance.read", "media.upload",
                     "garbage.submit", "garbage.read", "watering.submit", "watering.read"},
    RoleId.CONTRACTOR: {
        "trains.read", "journeys.read", "journeys.read_all", "attendance.read", "inspections.read", "feedback.read",
        "complaints.read", "inventory.read", "reports.read", "dashboard.read", "garbage.read", "watering.read",
    },
}

for _role, _grants in DEFAULT_GRANTS.items():
    _grants |= set(REPORT_RIGHTS) - (set() if _role == RoleId.SUPER_ADMIN else SUPER_ADMIN_FIRST)

# Not in DEFAULT_GRANTS: migration 0002 seeds that dict with its own fixed list of roles, and this role came
# later (migration 0039 inserts it with these grants). A Division Manager starts as a Manager who may also run
# Managers and work across several stations; office Admins tune it in Role rights.
DIVISION_MANAGER_GRANTS: set[str] = set(DEFAULT_GRANTS[RoleId.MANAGER])

# The Employee role (migration 0059) is not in DEFAULT_GRANTS either: it checks in and out, nothing more.
EMPLOYEE_GRANTS: set[str] = {"employee_attendance.submit", "media.upload"}

# The ACCA roles are not in DEFAULT_GRANTS either: migration 0054 copies the rights Janitor and Supervisor have by then.

# Who may create/modify/see whom (visibility hierarchy).
_CREW = SUPERVISOR_ROLES | FIELD_STAFF_ROLES | {RoleId.EMPLOYEE}
MANAGEABLE_ROLES: dict[RoleId, set[RoleId]] = {
    RoleId.SUPER_ADMIN: {RoleId.ADMIN, RoleId.DIVISION_MANAGER, RoleId.MANAGER, RoleId.CONTRACTOR} | _CREW,
    RoleId.ADMIN: {RoleId.DIVISION_MANAGER, RoleId.MANAGER, RoleId.CONTRACTOR} | _CREW,
    RoleId.DIVISION_MANAGER: {RoleId.MANAGER} | _CREW,
    RoleId.MANAGER: set(_CREW),
    RoleId.SUPERVISOR: set(),
    RoleId.ACCA_SUPERVISOR: set(),
    RoleId.JANITOR: set(),
    RoleId.ACCA: set(),
    RoleId.CONTRACTOR: set(),
    RoleId.EMPLOYEE: set(),
}

# Roles that may hold temporary charge of another division.
CHARGE_ELIGIBLE_ROLES = {RoleId.ADMIN, RoleId.DIVISION_MANAGER, RoleId.MANAGER, RoleId.CONTRACTOR}

# Most stations one employee may be assigned to (user_divisions), besides the home one.
MAX_USER_DIVISIONS = 20
