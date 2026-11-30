package `in`.itfarmer.swachhsafar.stationalerts

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** The engine's single alarm: fire due timetable fallbacks, nudge the service, set the next alarm. */
class AlertAlarmReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        StationAlertsEngine.tick(context.applicationContext)
    }
}

/**
 * Alarms do not survive a reboot or an app update: set them again. The GPS service is tried too; if Android
 * refuses to start it from here, the timetable fallback still fires, and the service starts again when the app
 * is next opened.
 */
class AlertBootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED && intent.action != Intent.ACTION_MY_PACKAGE_REPLACED) return
        val ctx = context.applicationContext
        StationAlertsEngine.tick(ctx)
        StationAlertsEngine.ensureService(ctx)
    }
}
