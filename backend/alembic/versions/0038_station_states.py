"""Fill missing states on railway_stations from station locations and schedules.

Revision ID: 0038
Revises: 0037

Over half of the stations in the original ntes-rail/DataMeet import (including Bilaspur Jn BSP, Raipur Jn R,
Durg DURG, Bhilai BIA, Balasore BLS) arrived with an empty `state`, so their cities never appeared under
their state in GET /railway/cities or office setup. app/data/railway_stations.json now carries those states;
this backfills existing databases wherever `state = ''`.

Downgrade changes nothing back: only missing station states were filled in.
"""
import json
from collections import defaultdict
from pathlib import Path

import sqlalchemy as sa
from alembic import op

revision = "0038"
down_revision = "0037"
branch_labels = None
depends_on = None

DATA = Path(__file__).resolve().parents[2] / "app" / "data" / "railway_stations.json"


def upgrade() -> None:
    data = json.loads(DATA.read_text(encoding="utf-8"))
    by_state: dict[str, list[str]] = defaultdict(list)
    for row in data["rows"]:
        code, _name, _city, state, _metro = row
        if state:
            by_state[state].append(code)
    t = sa.table("railway_stations", sa.column("code", sa.String()), sa.column("state", sa.String()))
    conn = op.get_bind()
    for state, codes in by_state.items():
        for i in range(0, len(codes), 500):
            conn.execute(sa.update(t).where(t.c.code.in_(codes[i:i + 500]), t.c.state == "").values(state=state))


def downgrade() -> None:
    pass
