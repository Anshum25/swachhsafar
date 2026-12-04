from datetime import datetime

from app.schemas.common import StrictModel


class MasterSettings(StrictModel):
    """App-wide switches Super Admin sets on the dashboard. They override every division's policy.

    pnr_fetch_enabled: off, no PNR is sent to the PNR service. A PNR the collector types is still kept on the
    record but not checked (pnr_status "not_required"), so feedback carries on without the provider.
    sms_enabled: off, no SMS is sent anywhere in the app. Passenger feedback then asks no OTP (otp_status
    "not_required"), and sign-in by mobile OTP is refused with the usual "use your Employee ID" answer.
    """

    pnr_fetch_enabled: bool = True
    sms_enabled: bool = True


class MasterSettingsOut(MasterSettings):
    updated_at: datetime | None = None
