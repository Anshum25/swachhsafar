"""Attendance by face, by fingerprint, or both: one record per stage per method.

Revision ID: 0031
Revises: 0030

attendance.method ("face" | "fingerprint"). A division chooses its methods (policy attendance_methods); with
both, every stage is marked twice and each method keeps its own stage order. The unique slot becomes
(journey, employee, stage, method). Existing records are "face", except those whose identity was proved by a
fingerprint, which become "fingerprint".
"""
import sqlalchemy as sa
from alembic import op

revision = "0031"
down_revision = "0030"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("attendance", sa.Column("method", sa.String(12), nullable=False, server_default="face"))
    op.execute("UPDATE attendance SET method = 'fingerprint' WHERE identified_by = 'fingerprint'")
    with op.batch_alter_table("attendance") as t:
        t.drop_constraint(op.f("uq_attendance_journey_id_employee_id_stage"), type_="unique")
        t.create_unique_constraint(op.f("uq_attendance_journey_id_employee_id_stage_method"), ["journey_id", "employee_id", "stage", "method"])
        t.create_check_constraint(op.f("ck_attendance_method_known"), "method IN ('face', 'fingerprint')")


def downgrade() -> None:
    # Only one record per stage fits the old slot: the fingerprint records of a stage that also has a face one go.
    op.execute("DELETE FROM attendance WHERE method = 'fingerprint' AND EXISTS (SELECT 1 FROM attendance f "
               "WHERE f.journey_id = attendance.journey_id AND f.employee_id = attendance.employee_id "
               "AND f.stage = attendance.stage AND f.method = 'face')")
    with op.batch_alter_table("attendance") as t:
        t.drop_constraint(op.f("ck_attendance_method_known"), type_="check")
        t.drop_constraint(op.f("uq_attendance_journey_id_employee_id_stage_method"), type_="unique")
        t.create_unique_constraint(op.f("uq_attendance_journey_id_employee_id_stage"), ["journey_id", "employee_id", "stage"])
        t.drop_column("method")
