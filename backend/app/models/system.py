import uuid

from sqlalchemy import ForeignKey, String
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, Timestamps
from app.models.org import JSONType


class AppSetting(Timestamps, Base):
    """App-wide master settings, set by Super Admin only (schemas.system.MasterSettings). One row per key; the
    "master" row holds the switches that override every division's policy (PNR fetching, SMS)."""

    __tablename__ = "app_settings"

    key: Mapped[str] = mapped_column(String(32), primary_key=True)
    settings: Mapped[dict] = mapped_column(JSONType, nullable=False, default=dict)
    updated_by_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))

    @property
    def id(self) -> str:  # what the audit log names the row by
        return self.key
