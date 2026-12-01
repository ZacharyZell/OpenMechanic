package com.openmechanic.app

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.InputStream
import java.nio.charset.StandardCharsets

class Elm327ProtocolTest {

    @Test
    fun allowlist_acceptsAllReadOnlyInitAndJ1979Commands() {
        val allowed = listOf(
            "ATZ",
            " atz ",
            "ATE0",
            "ATL0",
            "ATS0",
            "ATSP0",
            "ATH0",
            "ATH1",
            "ATRV",
            "ATDPN",
            "0100",
            "01 01",
            "01A6",
            "0202",
            "020200",
            "0205",
            "020500",
            "0206",
            "020600",
            "0207",
            "020700",
            "020C",
            "020c00",
            "020D",
            "020d00",
            "03",
            "07",
            "0902",
            "0A",
            "0a",
        )
        for (cmd in allowed) {
            assertTrue("Expected allowed command: $cmd", Elm327Protocol.isAllowedReadOnlyCommand(cmd))
        }
    }

    @Test
    fun allowlist_strictlyRejectsMode04ClearWritesAndInjection() {
        val forbidden = listOf(
            "04",
            "0400",
            " 04 ",
            "08",
            "14",
            "2E",
            "31",
            "ATBI",
            "AT BI",
            "ATPP",
            "AT PP 0C 01",
            "ATBRD",
            "ATBRT",
            "ATZ\r04",
            "ATZ\n04",
            "03;04",
            "ATZ\u0000",
            "",
            "   ",
            "010C",
        )
        for (cmd in forbidden) {
            assertFalse("Expected forbidden command to be rejected: $cmd", Elm327Protocol.isAllowedReadOnlyCommand(cmd))
            try {
                Elm327Protocol.buildWireCommand(cmd)
                fail("Expected ReadOnlyCommandViolationException for '$cmd'")
            } catch (_: Elm327Protocol.ReadOnlyCommandViolationException) {
                // Expected
            }
        }
    }

    @Test
    fun commandBuilders_produceCrTerminatedReadOnlySequences() {
        assertArrayEquals("ATZ\r".toByteArray(StandardCharsets.US_ASCII), Elm327Protocol.buildWireCommand(" atz "))
        assertArrayEquals("0902\r".toByteArray(StandardCharsets.US_ASCII), Elm327Protocol.buildWireCommand("09 02"))

        val fullSeq = Elm327Protocol.buildReadOnlyScanSequence(includeFreezeFrame = true)
        assertTrue(fullSeq.containsAll(listOf("ATZ", "ATE0", "ATL0", "ATS0", "ATSP0", "ATRV", "0902", "0101", "01A6", "03", "07", "0A")))
        assertTrue(fullSeq.containsAll(listOf("020200", "020500", "020C00", "020D00", "020600", "020700")))
        assertFalse(fullSeq.any { Elm327Protocol.normalizeCommand(it).startsWith("04") })
        assertTrue(fullSeq.all { Elm327Protocol.isAllowedReadOnlyCommand(it) })

        val coreOnly = Elm327Protocol.buildReadOnlyScanSequence(includeFreezeFrame = false)
        assertFalse(coreOnly.any { it.startsWith("02") })
        assertTrue(coreOnly.all { Elm327Protocol.isAllowedReadOnlyCommand(it) })
    }

    @Test
    fun readUntilPrompt_parsesPromptStripsNullsAndStopsAtPrompt() {
        val raw = "ELM327 v1.5\u0000\r\r>TRAILING_IGNORED"
        val result = Elm327Protocol.readUntilPrompt(
            input = ByteArrayInputStream(raw.toByteArray(StandardCharsets.US_ASCII)),
        )
        assertTrue(result.promptReceived)
        assertFalse(result.timedOut)
        assertFalse(result.cancelled)
        assertFalse(result.truncated)
        assertEquals("ELM327 v1.5", result.response)
    }

    @Test
    fun readUntilPrompt_handlesTimeoutTruncationAndCancellation() {
        // Bounded truncation up to '>'
        val oversized = "A".repeat(40) + ">"
        val truncResult = Elm327Protocol.readUntilPrompt(
            input = ByteArrayInputStream(oversized.toByteArray(StandardCharsets.US_ASCII)),
            maxChars = 12,
        )
        assertTrue(truncResult.promptReceived)
        assertTrue(truncResult.truncated)
        assertEquals("A".repeat(12), truncResult.response)

        // Bounded timeout on a stalling stream
        var fakeTime = 0L
        val stallingStream = object : InputStream() {
            override fun available(): Int = 0
            override fun read(): Int = -1
        }
        val timeoutResult = Elm327Protocol.readUntilPrompt(
            input = stallingStream,
            timeoutMs = 500L,
            pollIntervalMs = 0L,
            clockMs = {
                fakeTime += 100L
                fakeTime
            },
        )
        assertFalse(timeoutResult.promptReceived)
        assertTrue(timeoutResult.timedOut)
        assertFalse(timeoutResult.cancelled)

        // Immediate cancellation
        val cancelResult = Elm327Protocol.readUntilPrompt(
            input = ByteArrayInputStream("OK\r>".toByteArray(StandardCharsets.US_ASCII)),
            isCancelled = { true },
        )
        assertTrue(cancelResult.cancelled)
        assertFalse(cancelResult.promptReceived)
    }

    @Test
    fun parsers_decodeBatteryMillivoltsAndUnsigned01A6Odometer() {
        assertEquals(12600, Elm327Protocol.parseBatteryMillivolts("12.6V"))
        assertEquals(14180, Elm327Protocol.parseBatteryMillivolts("14.18 V"))
        assertEquals(12000, Elm327Protocol.parseBatteryMillivolts("12"))
        assertEquals(60000, Elm327Protocol.parseBatteryMillivolts("88.5V"))
        assertNull(Elm327Protocol.parseBatteryMillivolts("NO DATA"))

        // 0x0012D687 = 1,234,567 * 0.1 km = 123,457 km
        assertEquals(123457, Elm327Protocol.parseOdometerKm01A6("7E8 06 41 A6 00 12 D6 87"))
        // High bit set (0x80000000) must be treated unsigned and clamped, never negative
        assertEquals(5_000_000, Elm327Protocol.parseOdometerKm01A6("7E8 06 41 A6 80 00 00 00"))
    }

    @Test
    fun parseIsoTpVin0902_supports11Bit29BitAth0AndLegacyFraming() {
        // 11-bit CAN 7E8 + secondary 7E9
        val can11 = """
            7E8 10 14 49 02 01 31 48 47
            7E8 21 43 56 31 46 33 37 4A
            7E8 22 41 30 30 30 30 30 31
            7E9 10 14 49 02 01 32 48 47
            7E9 21 43 56 31 46 33 37 4A
            7E9 22 41 30 30 30 30 30 39
        """.trimIndent()
        assertEquals("1HGCV1F37JA000001", Elm327Protocol.parseIsoTpVin0902(can11))

        // 29-bit CAN 18DAF110
        val can29 = """
            18DAF110 10 14 49 02 01 31 46 54
            18DAF110 21 46 57 31 45 38 30 4D
            18DAF110 22 46 41 30 30 30 30 31
        """.trimIndent()
        assertEquals("1FTFW1E80MFA00001", Elm327Protocol.parseIsoTpVin0902(can29))

        // ATH0 colon-indexed
        val ath0 = """
            014
            0: 49 02 01 31 48 47
            1: 43 56 31 46 33 37 4A
            2: 41 30 30 30 30 30 31
        """.trimIndent()
        assertEquals("1HGCV1F37JA000001", Elm327Protocol.parseIsoTpVin0902(ath0))

        // Legacy KWP/ISO-9141
        val legacy = """
            49 02 01 00 00 00 31
            49 02 02 48 47 43 56
            49 02 03 31 46 33 37
            49 02 04 4A 41 30 30
            49 02 05 30 30 30 31
        """.trimIndent()
        assertEquals("1HGCV1F37JA000001", Elm327Protocol.parseIsoTpVin0902(legacy))
    }

    @Test
    fun parseReadiness0101_decodesSparkAndCompressionMonitors() {
        val spark = Elm327Protocol.parseReadiness0101("7E8 06 41 01 82 07 65 04")
        assertNotNull(spark)
        assertTrue(spark!!.milOn)
        assertEquals(2, spark.confirmedDtcCount)
        assertEquals("SPARK", spark.ignitionType)
        val evap = spark.monitors.first { it.id == "evap" }
        assertTrue(evap.supported)
        assertFalse(evap.ready)

        val diesel = Elm327Protocol.parseReadiness0101("7E8 06 41 01 81 0F EB 40")
        assertNotNull(diesel)
        assertEquals("COMPRESSION", diesel!!.ignitionType)
        val pmFilter = diesel.monitors.first { it.id == "pm_filter" }
        assertTrue(pmFilter.supported)
        assertFalse(pmFilter.ready)
    }

    @Test
    fun parseDtcs_andFreezeFrame_decodeModesAndTelemetry() {
        // Multi-frame ISO-TP Mode 03 with 4 codes (P0300, C0035, B1000, U0100)
        val multiFrame03 = """
            7E8 10 0A 43 04 03 00 40 35
            7E8 21 90 00 C1 00 00 00 00
        """.trimIndent()
        val confirmed = Elm327Protocol.parseDtcs(multiFrame03, "03")
        assertEquals(listOf("P0300", "C0035", "B1000", "U0100"), confirmed.map { it.code })
        assertEquals(listOf("POWERTRAIN", "CHASSIS", "BODY", "NETWORK"), confirmed.map { it.system })
        assertTrue(confirmed.all { it.status == "ACTIVE" && it.severity == "CRITICAL" })

        val pending = Elm327Protocol.parseDtcs("7E8 05 47 01 01 71 00", "07")
        assertEquals(1, pending.size)
        assertEquals("P0171", pending[0].code)
        assertEquals("PENDING", pending[0].status)
        assertEquals("WARNING", pending[0].severity)

        val permanent = Elm327Protocol.parseDtcs("7E8 05 4A 01 04 20 00", "0A")
        assertEquals(1, permanent.size)
        assertEquals("P0420", permanent[0].code)
        assertEquals("PERMANENT", permanent[0].status)

        // Legacy non-CAN response without count byte
        val legacy03 = Elm327Protocol.parseDtcs("43 03 00 04 20 00 00", "03")
        assertEquals(listOf("P0300", "P0420"), legacy03.map { it.code })

        val ff = Elm327Protocol.parseFreezeFrame(
            mapOf(
                "020200" to "7E8 05 42 02 00 03 00",
                "020500" to "7E8 04 42 05 00 83",
                "020C00" to "7E8 05 42 0C 00 26 48",
                "020D00" to "7E8 04 42 0D 00 40",
                "020600" to "7E8 04 42 06 00 86",
                "020700" to "7E8 04 42 07 00 95",
            ),
        )
        assertEquals("P0300", ff.triggerDtc)
        assertEquals(91, ff.coolantTempC)
        assertEquals(2450, ff.engineRpm)
        assertEquals(64, ff.vehicleSpeedKmh)
        assertEquals(47, ff.stftB1PctTenths)
        assertEquals(164, ff.ltftB1PctTenths)
        assertNotNull(ff.summaryNote)
    }

    @Test
    fun originGate_requiresInAppOriginAndShopStaffBayMode() {
        val server = "https://shop.openmechanic.local"
        val inAppUrl = "https://shop.openmechanic.local/bay/dvi/ro-123"

        // Allowed: IN_APP + SHOP_STAFF_BAY
        val allowed = ObdBridgeOriginGate.evaluate(
            liveWebViewUrl = inAppUrl,
            lastCommittedUrl = inAppUrl,
            activeServerUrl = server,
            activeDeviceMode = DeviceSetupMode.SHOP_STAFF_BAY,
        )
        assertTrue(allowed.allowed)
        assertNull(allowed.reason)

        // Denied: DRIVER_COMPANION mode
        val wrongMode = ObdBridgeOriginGate.evaluate(
            liveWebViewUrl = inAppUrl,
            lastCommittedUrl = inAppUrl,
            activeServerUrl = server,
            activeDeviceMode = DeviceSetupMode.DRIVER_COMPANION,
        )
        assertFalse(wrongMode.allowed)
        assertEquals("ORIGIN_FORBIDDEN", wrongMode.reason)

        // Denied: external, downgraded, null, or dangerous URLs
        val badUrls = listOf(
            null,
            "",
            "about:blank",
            "https://evil.example.com/bay",
            "http://shop.openmechanic.local/bay",
            "https://shop.openmechanic.local:8443/bay",
            "javascript:alert(1)",
            "file:///android_asset/index.html",
            "data:text/html,<script>alert(1)</script>",
        )
        for (badUrl in badUrls) {
            val res = ObdBridgeOriginGate.evaluate(
                liveWebViewUrl = badUrl,
                lastCommittedUrl = inAppUrl,
                activeServerUrl = server,
                activeDeviceMode = DeviceSetupMode.SHOP_STAFF_BAY,
            )
            assertFalse("Expected gate to block liveUrl=$badUrl", res.allowed)
            assertEquals("ORIGIN_FORBIDDEN", res.reason)
        }

        // Denied: lastCommittedUrl moved off-origin
        val staleCommitted = ObdBridgeOriginGate.evaluate(
            liveWebViewUrl = inAppUrl,
            lastCommittedUrl = "https://evil.example.com/",
            activeServerUrl = server,
            activeDeviceMode = DeviceSetupMode.SHOP_STAFF_BAY,
        )
        assertFalse(staleCommitted.allowed)
        assertEquals("ORIGIN_FORBIDDEN", staleCommitted.reason)
    }
}
