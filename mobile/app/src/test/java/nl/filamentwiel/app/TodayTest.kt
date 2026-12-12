package nl.filamentwiel.app

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class TodayTest {
    private val start = Today.parseTime("2026-12-12T10:00:00+00:00")!!

    private fun api(low: String = "[]", backup: String? = null, jobs: String = "[]") = JSONObject(
        """{"printers":[],"drying":[],"recent":[],"low":$low,"jobs":$jobs,"backup":${backup?.let { JSONObject.quote(it) } ?: "null"}}"""
    )

    private val printing = """[
        {"id":7,"name":"houder_v3","printer":"Printer 1","status":"printing","started_at":"2026-12-12T10:00:00+00:00",
         "est_seconds":7200,"filaments":[{"idx":0,"color_hex":null},{"idx":1,"color_hex":"#7A3FD1"}]},
        {"id":8,"name":"later","printer":null,"status":"planned","started_at":null,"est_seconds":null,"filaments":[]}
    ]"""

    private fun low(id: String, state: String = "low", g: Int = 90) =
        """{"filament_id":"$id","name":"PLA Silk $id","color_hex":"#112233","state":"$state","remaining":$g,"spools":1}"""

    @Test fun parsesPrintingJob() {
        val s = Today.parse(api(jobs = printing), start + 45 * 60_000)
        val job = s.job!!
        assertEquals(7L, job.id)
        assertEquals("houder_v3", job.name)
        assertEquals("#7A3FD1", job.color)
        assertEquals(37, job.percent(start + 45 * 60_000))
        assertEquals(75 * 60_000L, job.remainingMs(start + 45 * 60_000))
        assertEquals("nog 1 u 15 min", Today.remainingText(job.remainingMs(start + 45 * 60_000)!!))
        assertEquals("1:15", Today.clock(75 * 60_000L))
    }

    @Test fun plannedJobIsIgnored() {
        val s = Today.parse(api(jobs = """[{"id":8,"name":"x","status":"planned","filaments":[]}]"""), start)
        assertNull(s.job)
    }

    @Test fun firstRunGivesNoStockNotifications() {
        val cur = Today.parse(api(low = "[${low("F001")}]", backup = "Automatische back-up mislukt: schijf vol"), start)
        val e = Today.diff(null, cur, start)
        assertTrue(e.newLow.isEmpty())
        assertEquals("Automatische back-up mislukt: schijf vol", e.backupProblem)
    }

    @Test fun newAndEmptiedFilamentsAreReported() {
        val prev = Today.parse(api(low = "[${low("F001")},${low("F002")}]"), start)
        val cur = Today.parse(api(low = "[${low("F001", "empty", 0)},${low("F002")},${low("F003")}]"), start)
        val e = Today.diff(prev, cur, start)
        assertEquals(listOf("F001", "F003"), e.newLow.map { it.id })
    }

    @Test fun backupProblemOnceAndResolved() {
        val a = Today.parse(api(backup = "Automatische back-up liep al 3 dagen niet"), start)
        assertNull(Today.diff(a, a, start).backupProblem)
        val ok = Today.parse(api(), start)
        assertTrue(Today.diff(a, ok, start).backupResolved)
    }

    @Test fun printDoneOnlyOnce() {
        val prev = Today.parse(api(jobs = printing), start)
        val late = start + 2 * 3600_000 + 60_000
        val cur = Today.parse(api(jobs = printing), late)
        val e = Today.diff(prev, cur, late)
        assertEquals(7L, e.jobDone?.id)
        val stored = Today.carry(prev, cur, e)
        assertEquals(7L, stored.doneJob)
        val again = Today.parse(api(jobs = printing), late + 900_000)
        val e2 = Today.diff(stored, again, late + 900_000)
        assertNull(e2.jobDone)
        assertEquals(7L, Today.carry(stored, again, e2).doneJob)
        // print weg: geen doneJob meer meenemen
        val none = Today.parse(api(), late + 1800_000)
        assertNull(Today.carry(stored, none, Today.diff(stored, none, late + 1800_000)).doneJob)
    }

    @Test fun snapshotRoundTrip() {
        val s = Today.carry(null, Today.parse(api(low = "[${low("F014")}]", backup = "x: y", jobs = printing), start),
            Today.Events(emptyList(), null, false, null))
        assertEquals(s, Today.fromJson(Today.toJson(s)))
        assertNull(Today.fromJson("kapot"))
    }

    @Test fun helpers() {
        assertEquals(0xFF7A3FD1.toInt(), Today.argb("#7A3FD1"))
        assertNull(Today.argb("rood"))
        assertEquals("Automatische back-up mislukt" to "map", Today.splitProblem("Automatische back-up mislukt: map"))
        assertEquals("90 g", Today.grams(90.4))
        assertEquals("1,3 kg", Today.grams(1250.0))
        assertEquals("nog 8 min", Today.remainingText(7 * 60_000L + 1))
        assertEquals(Today.parseTime("2026-12-12T10:00:00+00:00"), Today.parseTime("2026-12-12T10:00:00"))
    }

    @Test fun soonEmptyWithForecast() {
        val soon = """{"filament_id":"F004","name":"eSun PLA Rood","color_hex":"#cc0000","state":"soon","remaining":300,"spools":1,"days_left":10}"""
        val prev = Today.parse(api(low = "[$soon]"), start)
        assertEquals(10L, prev.low[0].daysLeft)
        assertEquals(10L, Today.fromJson(Today.toJson(prev))!!.low[0].daysLeft)
        // van "binnenkort op" naar "bijna op" is een nieuwe melding
        val cur = Today.parse(api(low = "[${low("F004")}]"), start)
        assertEquals(listOf("F004"), Today.diff(prev, cur, start).newLow.map { it.id })
        assertEquals("over ~10 dagen", Today.leftText(10))
        assertEquals("over ~3 weken", Today.leftText(20))
    }
}
