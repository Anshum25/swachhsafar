package `in`.itfarmer.swachhsafar.stationalerts

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

// The same cases as tests/unit/stationAlerts.test.js: the native rules must agree with stationAlerts.js.
class AlertLogicTest {
    private val nadiad = 22.694106 to 72.855718
    private val t0 = 1_800_000_000_000L
    private fun alert(trigger: String = "arrive", place: Boolean = true, fallbackAt: Long? = t0) = Alert(
        id = "j:1:BRC", title = "", body = "", url = "", prevName = "Nadiad Jn", stationName = "Vadodara Jn",
        latitude = if (place) nadiad.first else null, longitude = if (place) nadiad.second else null,
        radiusM = 2000.0, trigger = trigger, fallbackAt = fallbackAt,
        watchFrom = (fallbackAt ?: t0) - 3 * 3_600_000L, watchUntil = (fallbackAt ?: t0) + 12 * 3_600_000L,
    )

    @Test fun arriveFiresInsideTheRadiusOnly() {
        assertFalse(AlertLogic.onFix(alert(), false, 22.80, 72.80, 10f).first)            // ~13 km out
        assertTrue(AlertLogic.onFix(alert(), false, 22.7000, 72.8600, 10f).first)         // ~750 m
    }

    @Test fun aPoorFixDecidesNothing() {
        assertFalse(AlertLogic.onFix(alert(), false, nadiad.first, nadiad.second, 5000f).first)
    }

    @Test fun departFiresOnlyAfterHavingBeenInside() {
        val a = alert("depart")
        assertEquals(false to false, AlertLogic.onFix(a, false, 22.80, 72.80, 10f))
        assertEquals(false to true, AlertLogic.onFix(a, false, nadiad.first, nadiad.second, 10f))
        assertEquals(true to true, AlertLogic.onFix(a, true, 22.80, 72.80, 10f))
    }

    @Test fun fallbackWaitsWhileGpsWorks() {
        val a = alert()
        assertFalse(AlertLogic.fallbackDue(a, null, t0 - 1))                                // not yet
        assertFalse(AlertLogic.fallbackDue(a, t0 - 60_000, t0 + 60_000))                    // GPS fresh: trust it
        assertTrue(AlertLogic.fallbackDue(a, t0 - 20 * 60_000, t0 + 60_000))                // GPS quiet 21 min
        assertTrue(AlertLogic.fallbackDue(a, null, t0))                                      // never had a fix
        assertTrue(AlertLogic.fallbackDue(alert(place = false), t0, t0))                     // GPS cannot decide
        assertFalse(AlertLogic.fallbackDue(a, null, a.watchUntil + 1))                       // lapsed
        assertFalse(AlertLogic.fallbackDue(alert(fallbackAt = null), null, t0))              // no planned time
    }

    @Test fun nextWakeIsTheEarliestChange() {
        val a = alert()
        assertEquals(a.watchFrom, AlertLogic.nextWake(listOf(a), emptySet(), null, a.watchFrom - 1000))
        assertEquals(t0, AlertLogic.nextWake(listOf(a), emptySet(), null, t0 - 1000))
        assertNull(AlertLogic.nextWake(listOf(a), setOf(a.id), null, t0))
    }
}
