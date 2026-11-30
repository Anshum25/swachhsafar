package `in`.itfarmer.swachhsafar.stationalerts

import android.Manifest
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import org.json.JSONArray

/**
 * Station alerts (src/services/stationAlertsRuntime.js). JS sends the whole plan on every refresh (sync); the
 * engine does the rest natively, app open or closed. Also: the permissions alerts need (notifications, location,
 * location "all the time") and the URL of a tapped alert ("alertOpened").
 */
@CapacitorPlugin(
    name = "SwachhStationAlerts",
    permissions = [
        Permission(alias = "notifications", strings = [Manifest.permission.POST_NOTIFICATIONS]),
        Permission(alias = "location", strings = [Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION]),
        Permission(alias = "background", strings = [Manifest.permission.ACCESS_BACKGROUND_LOCATION]),
    ]
)
class SwachhStationAlertsPlugin : Plugin() {
    private var openedUrl: String? = null

    override fun load() {
        super.load()
        StationAlertsEngine.ensureChannels(context)
        openedUrl = activity?.intent?.getStringExtra(StationAlertsEngine.EXTRA_URL)
    }

    override fun handleOnNewIntent(intent: Intent) {
        super.handleOnNewIntent(intent)
        val url = intent.getStringExtra(StationAlertsEngine.EXTRA_URL) ?: return
        notifyListeners("alertOpened", JSObject().put("url", url), true)
    }

    @PluginMethod
    fun sync(call: PluginCall) {
        val alerts: JSArray = call.getArray("alerts") ?: JSArray()
        StationAlertsEngine.sync(context, JSONArray(alerts.toString()))
        call.resolve(JSObject().put("live", StationAlertsEngine.live(context).size))
    }

    /** The URL of the alert that opened the app (cold start), once. */
    @PluginMethod
    fun takeOpenedUrl(call: PluginCall) {
        val url = openedUrl
        openedUrl = null
        activity?.intent?.removeExtra(StationAlertsEngine.EXTRA_URL)
        call.resolve(JSObject().put("url", url))
    }

    @PluginMethod
    fun checkStatus(call: PluginCall) = call.resolve(status())

    /** Notifications and foreground location first; then, once location is granted, "all the time". */
    @PluginMethod
    override fun requestPermissions(call: PluginCall) {
        val ask = mutableListOf<String>()
        if (Build.VERSION.SDK_INT >= 33 && !StationAlertsEngine.canNotify(context) &&
            getPermissionState("notifications") != PermissionState.DENIED) ask += "notifications"
        if (!StationAlertsEngine.hasLocation(context)) ask += "location"
        if (ask.isEmpty()) afterForeground(call) else requestPermissionForAliases(ask.toTypedArray(), call, "afterForeground")
    }

    @PermissionCallback
    private fun afterForeground(call: PluginCall) {
        if (StationAlertsEngine.hasLocation(context) && !StationAlertsEngine.hasBackgroundLocation(context)) {
            requestPermissionForAlias("background", call, "afterBackground")
        } else {
            done(call)
        }
    }

    @PermissionCallback
    private fun afterBackground(call: PluginCall) = done(call)

    private fun done(call: PluginCall) {
        StationAlertsEngine.ensureService(context)
        call.resolve(status())
    }

    @PluginMethod
    fun openSettings(call: PluginCall) {
        val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null))
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(intent)
        call.resolve()
    }

    private fun status(): JSObject {
        fun state(granted: Boolean, alias: String): String = when {
            granted -> "granted"
            getPermissionState(alias) == PermissionState.DENIED -> "denied"
            else -> "prompt"
        }
        val notifications = if (Build.VERSION.SDK_INT >= 33) state(StationAlertsEngine.canNotify(context), "notifications")
        else if (StationAlertsEngine.canNotify(context)) "granted" else "denied"
        val location = state(StationAlertsEngine.hasLocation(context), "location")
        val background = if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) location
        else state(StationAlertsEngine.hasBackgroundLocation(context), "background")
        return JSObject()
            .put("notifications", notifications)
            .put("location", location)
            .put("background", background)
            .put("live", StationAlertsEngine.live(context).size)
    }
}
