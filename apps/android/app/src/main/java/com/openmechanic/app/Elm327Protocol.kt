package com.openmechanic.app

import java.io.ByteArrayInputStream
import java.io.IOException
import java.io.InputStream
import java.util.Locale
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Pure JVM SAE J1979 / ELM327 read-only protocol allowlist, command builder,
 * prompt-delimited bounded reader, and deterministic frame parsers.
 *
 * Hard invariant: Mode 04 (Clear/Reset DTCs) and all write/actuator/programming
 * commands are strictly blocked by the explicit read-only allowlist.
 */
object Elm327Protocol {
    const val SPP_UUID_STRING = "00001101-0000-1000-8000-00805F9B34FB"
    const val DEFAULT_READ_TIMEOUT_MS = 3500L
    const val INIT_RESET_TIMEOUT_MS = 5000L
    const val MAX_FRAME_RESPONSE_CHARS = 4096
    const val MAX_RAW_SUMMARY_CHARS = 16384

    val ALLOWED_AT_COMMANDS: Set<String> = linkedSetOf(
        "ATZ",
        "ATE0",
        "ATL0",
        "ATS0",
        "ATSP0",
        "ATH0",
        "ATH1",
        "ATRV",
        "ATDPN",
    )

    val ALLOWED_OBD_COMMANDS: Set<String> = linkedSetOf(
        "0100",
        "0101",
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
        "020C00",
        "020D",
        "020D00",
        "03",
        "07",
        "0902",
        "0A",
    )

    val ALLOWED_COMMANDS: Set<String> = ALLOWED_AT_COMMANDS + ALLOWED_OBD_COMMANDS

    val AT_INIT_SEQUENCE: List<String> = listOf(
        "ATZ",
        "ATE0",
        "ATL0",
        "ATS0",
        "ATSP0",
    )

    val CORE_DIAGNOSTIC_SEQUENCE: List<String> = listOf(
        "ATDPN",
        "ATRV",
        "ATH1",
        "0902",
        "0101",
        "01A6",
        "03",
        "07",
        "0A",
    )

    val FREEZE_FRAME_CAN_SEQUENCE: List<String> = listOf(
        "020200",
        "020500",
        "020C00",
        "020D00",
        "020600",
        "020700",
    )

    val FREEZE_FRAME_LEGACY_FALLBACKS: Map<String, String> = mapOf(
        "020200" to "0202",
        "020500" to "0205",
        "020C00" to "020C",
        "020D00" to "020D",
        "020600" to "0206",
        "020700" to "0207",
    )

    private val CONTROL_OR_DELIMITER_REGEX = Regex("[\\r\\n\\u0000;]")
    private val WHITESPACE_REGEX = Regex("\\s+")
    private val VOLTAGE_REGEX = Regex("(\\d+(?:\\.\\d+)?)\\s*V?", RegexOption.IGNORE_CASE)
    private val VALID_VIN_REGEX = Regex("^[A-HJ-NPR-Z0-9]{17}$")
    private val COLON_INDEXED_REGEX = Regex("^([0-9A-Fa-f]+)\\s*:\\s*(.+)$")
    private val HEX_3_REGEX = Regex("^[0-9A-F]{3}$")
    private val HEX_8_REGEX = Regex("^[0-9A-F]{8}$")
    private val HEX_2_REGEX = Regex("^[0-9A-Fa-f]{2}$")
    private val HEX_EVEN_LONG_REGEX = Regex("^[0-9A-Fa-f]{4,}$")

    class ReadOnlyCommandViolationException(val command: String) :
        SecurityException(
            "Read-only OBD-II safety guard blocked forbidden or unrecognized command '$command'. Mode 04 clear and write commands are prohibited.",
        )

    data class ReadPromptResult(
        val response: String,
        val promptReceived: Boolean,
        val timedOut: Boolean,
        val cancelled: Boolean,
        val truncated: Boolean,
    )

    data class ReadinessMonitor(
        val id: String,
        val label: String,
        val category: String,
        val supported: Boolean,
        val ready: Boolean,
    )

    data class ReadinessSummary(
        val milOn: Boolean,
        val confirmedDtcCount: Int,
        val ignitionType: String,
        val monitors: List<ReadinessMonitor>,
        val supportedCount: Int,
        val readyCount: Int,
        val incompleteCount: Int,
    )

    data class ParsedDtc(
        val code: String,
        val system: String,
        val severity: String,
        val status: String,
    )

    data class FreezeFrameSnapshot(
        val triggerDtc: String? = null,
        val coolantTempC: Int? = null,
        val coolantTempF: Int? = null,
        val engineRpm: Int? = null,
        val vehicleSpeedKmh: Int? = null,
        val vehicleSpeedMph: Int? = null,
        val stftB1PctTenths: Int? = null,
        val ltftB1PctTenths: Int? = null,
        val summaryNote: String? = null,
    )

    fun normalizeCommand(rawCommand: String): String {
        return rawCommand.trim().uppercase(Locale.ROOT).replace(WHITESPACE_REGEX, "")
    }

    /**
     * Returns true ONLY for explicitly allowlisted read-only AT init & SAE J1979 commands.
     * Strictly rejects Mode 04 (Clear DTCs), 08, 14, 2E, 31, ATBI, ATPP, ATBRD, ATBRT, and
     * any command containing CR/LF/semicolon/null-byte delimiters.
     */
    fun isAllowedReadOnlyCommand(rawCommand: String): Boolean {
        if (CONTROL_OR_DELIMITER_REGEX.containsMatchIn(rawCommand)) {
            return false
        }
        val normalized = normalizeCommand(rawCommand)
        return normalized.isNotEmpty() && normalized in ALLOWED_COMMANDS
    }

    fun requireAllowedReadOnlyCommand(rawCommand: String): String {
        if (!isAllowedReadOnlyCommand(rawCommand)) {
            throw ReadOnlyCommandViolationException(rawCommand.trim())
        }
        return normalizeCommand(rawCommand)
    }

    /**
     * Builds the ASCII CR-terminated wire frame after verifying the read-only allowlist.
     */
    fun buildWireCommand(rawCommand: String): ByteArray {
        val normalized = requireAllowedReadOnlyCommand(rawCommand)
        return "$normalized\r".toByteArray(Charsets.US_ASCII)
    }

    /**
     * Returns the ordered read-only scan sequence (init + J1979 telemetry + optional freeze frame).
     */
    fun buildReadOnlyScanSequence(includeFreezeFrame: Boolean = true): List<String> {
        val sequence = mutableListOf<String>()
        sequence.addAll(AT_INIT_SEQUENCE)
        sequence.addAll(CORE_DIAGNOSTIC_SEQUENCE)
        if (includeFreezeFrame) {
            sequence.addAll(FREEZE_FRAME_CAN_SEQUENCE)
        }
        return sequence
    }

    /**
     * Reads ELM327 response bytes from [input] until the '>' prompt character (0x3E),
     * bounding total response characters to [maxChars] and total wait duration to [timeoutMs].
     */
    @Throws(IOException::class)
    fun readUntilPrompt(
        input: InputStream,
        timeoutMs: Long = DEFAULT_READ_TIMEOUT_MS,
        maxChars: Int = MAX_FRAME_RESPONSE_CHARS,
        pollIntervalMs: Long = 10L,
        isCancelled: () -> Boolean = { false },
        clockMs: () -> Long = { System.currentTimeMillis() },
    ): ReadPromptResult {
        val effectiveTimeout = timeoutMs.coerceAtLeast(1L)
        val effectiveMaxChars = maxChars.coerceAtLeast(1)
        val deadline = clockMs() + effectiveTimeout
        val buffer = StringBuilder()
        var truncated = false

        while (true) {
            if (isCancelled()) {
                return ReadPromptResult(
                    response = normalizeResponseText(buffer.toString()),
                    promptReceived = false,
                    timedOut = false,
                    cancelled = true,
                    truncated = truncated,
                )
            }

            val available = input.available()
            if (available > 0) {
                val nextByte = input.read()
                if (nextByte == -1) {
                    return ReadPromptResult(
                        response = normalizeResponseText(buffer.toString()),
                        promptReceived = false,
                        timedOut = false,
                        cancelled = false,
                        truncated = truncated,
                    )
                }
                if (nextByte == '>'.code) {
                    return ReadPromptResult(
                        response = normalizeResponseText(buffer.toString()),
                        promptReceived = true,
                        timedOut = false,
                        cancelled = false,
                        truncated = truncated,
                    )
                }
                if (nextByte != 0) {
                    if (buffer.length < effectiveMaxChars) {
                        buffer.append(nextByte.toChar())
                    } else {
                        truncated = true
                    }
                }
                continue
            }

            // In-memory ByteArrayInputStream has no future bytes once available() == 0.
            if (input is ByteArrayInputStream) {
                return ReadPromptResult(
                    response = normalizeResponseText(buffer.toString()),
                    promptReceived = false,
                    timedOut = false,
                    cancelled = false,
                    truncated = truncated,
                )
            }

            val remaining = deadline - clockMs()
            if (remaining <= 0L) {
                return ReadPromptResult(
                    response = normalizeResponseText(buffer.toString()),
                    promptReceived = false,
                    timedOut = true,
                    cancelled = false,
                    truncated = truncated,
                )
            }

            if (pollIntervalMs > 0L) {
                try {
                    Thread.sleep(min(pollIntervalMs, remaining))
                } catch (_: InterruptedException) {
                    Thread.currentThread().interrupt()
                    return ReadPromptResult(
                        response = normalizeResponseText(buffer.toString()),
                        promptReceived = false,
                        timedOut = false,
                        cancelled = true,
                        truncated = truncated,
                    )
                }
            }
        }
    }

    fun normalizeResponseText(raw: String): String {
        return raw
            .replace("\u0000", "")
            .replace("\r\n", "\n")
            .replace('\r', '\n')
            .trim()
    }

    fun isNegativeOrNoDataResponse(raw: String): Boolean {
        val cleaned = cleanElmLines(raw)
        if (cleaned.isEmpty()) return true
        return cleaned.all { line ->
            val upper = line.uppercase(Locale.ROOT)
            upper == "NO DATA" ||
                upper == "?" ||
                upper == "ERROR" ||
                upper.startsWith("7F 02") ||
                upper.startsWith("7F02")
        }
    }

    fun cleanElmLines(raw: String): List<String> {
        return raw
            .replace("\u0000", "")
            .replace('>', '\n')
            .split("\r\n", "\r", "\n")
            .map { it.trim() }
            .filter { line ->
                if (line.isEmpty()) return@filter false
                val upper = line.uppercase(Locale.ROOT)
                !upper.startsWith("SEARCHING") &&
                    upper != "NO DATA" &&
                    upper != "STOPPED" &&
                    upper != "UNABLE TO CONNECT" &&
                    !upper.startsWith("BUS INIT") &&
                    upper != "OK" &&
                    line != "?"
            }
    }

    fun extractProtocolName(rawAtdpn: String?): String? {
        if (rawAtdpn.isNullOrBlank()) return null
        return cleanElmLines(rawAtdpn).firstOrNull()
    }

    /**
     * Parses ELM327 ATRV battery voltage strictly using integer decimal splitting (mV), clamped 0..60000.
     */
    fun parseBatteryMillivolts(raw: String?): Int? {
        if (raw.isNullOrBlank()) return null
        val cleaned = raw.replace("\u0000", "").trim()
        val match = VOLTAGE_REGEX.find(cleaned) ?: return null
        val numberStr = match.groupValues.getOrNull(1)?.takeIf { it.isNotEmpty() } ?: return null
        val parts = numberStr.split('.')
        val whole = parts.getOrNull(0)?.toIntOrNull() ?: return null
        val fracRaw = parts.getOrNull(1) ?: ""
        val fracPadded = fracRaw.padEnd(3, '0').substring(0, 3)
        val fracMv = fracPadded.toIntOrNull() ?: 0
        val mv = whole * 1000 + fracMv
        return mv.coerceIn(0, 60_000)
    }

    /**
     * Parses SAE J1979 PID 01A6 odometer using unsigned 32-bit math (0.1 km units -> integer km).
     */
    fun parseOdometerKm01A6(raw: String?): Int? {
        if (raw.isNullOrBlank()) return null
        val groups = preferPrimaryEcuGroups(splitIntoEcuGroups(raw))
        for (group in groups) {
            val bytes = reassembleCanGroupBytes(group).bytes
            for (i in 0..bytes.size - 6) {
                if (bytes[i] == 0x41 && bytes[i + 1] == 0xA6) {
                    val a = bytes[i + 2].toLong() and 0xFFL
                    val b = bytes[i + 3].toLong() and 0xFFL
                    val c = bytes[i + 4].toLong() and 0xFFL
                    val d = bytes[i + 5].toLong() and 0xFFL
                    val deciKm = (a shl 24) or (b shl 16) or (c shl 8) or d
                    val km = ((deciKm + 5L) / 10L).coerceIn(0L, 5_000_000L)
                    return km.toInt()
                }
            }
        }
        return null
    }

    /**
     * Parses Mode 09 PID 02 VIN across 11-bit CAN (7E8), 29-bit CAN (18DAF110),
     * ATH0 colon-indexed ISO-TP, and legacy KWP2000/ISO-9141/J1850 framing.
     */
    fun parseIsoTpVin0902(raw: String?): String? {
        if (raw.isNullOrBlank()) return null
        val groups = preferPrimaryEcuGroups(splitIntoEcuGroups(raw))

        for (group in groups) {
            val reassembled = reassembleCanGroupBytes(group)
            val bytes = reassembled.bytes
            if (reassembled.isCan && bytes.size >= 19) {
                for (i in 0..bytes.size - 3) {
                    if (bytes[i] == 0x49 && bytes[i + 1] == 0x02) {
                        val offset = if (bytes[i + 2] == 0x01) i + 3 else i + 2
                        val chars = StringBuilder()
                        for (j in offset until bytes.size) {
                            val b = bytes[j]
                            if (b == 0x00 || b == 0x55 || b == 0xAA) continue
                            if (isValidVinAsciiByte(b)) {
                                chars.append(b.toChar())
                            }
                        }
                        val candidate = chars.toString().trim().uppercase(Locale.ROOT)
                        if (VALID_VIN_REGEX.matches(candidate)) {
                            return candidate
                        }
                    }
                }
            }

            // Legacy KWP2000 / ISO 9141-2 / J1850 per-message 49 02 <msg_idx>
            val legacyChars = StringBuilder()
            for (line in group.lines) {
                val lineBytes = parseHexTokenBytes(line.split(WHITESPACE_REGEX))
                for (i in 0..lineBytes.size - 3) {
                    if (lineBytes[i] == 0x49 && lineBytes[i + 1] == 0x02) {
                        for (j in (i + 3) until lineBytes.size) {
                            val b = lineBytes[j]
                            if (b == 0x00 || b == 0x55 || b == 0xAA) continue
                            if (isValidVinAsciiByte(b)) {
                                legacyChars.append(b.toChar())
                            }
                        }
                        break
                    }
                }
            }
            if (legacyChars.length >= 17) {
                val candidate = legacyChars.substring(0, 17).uppercase(Locale.ROOT)
                if (VALID_VIN_REGEX.matches(candidate)) {
                    return candidate
                }
            }
        }

        return null
    }

    /**
     * Parses SAE J1979 Mode 01 PID 01 MIL state, confirmed DTC count, ignition type, and readiness monitors.
     */
    fun parseReadiness0101(raw: String?): ReadinessSummary? {
        if (raw.isNullOrBlank()) return null
        val groups = preferPrimaryEcuGroups(splitIntoEcuGroups(raw))

        for (group in groups) {
            val bytes = reassembleCanGroupBytes(group).bytes
            for (i in 0..bytes.size - 6) {
                if (bytes[i] == 0x41 && bytes[i + 1] == 0x01) {
                    val a = bytes[i + 2]
                    val b = bytes[i + 3]
                    val c = bytes[i + 4]
                    val d = bytes[i + 5]

                    val milOn = (a and 0x80) != 0
                    val confirmedDtcCount = a and 0x7F
                    val ignitionType = if ((b and 0x08) != 0) "COMPRESSION" else "SPARK"

                    val monitors = mutableListOf(
                        ReadinessMonitor(
                            id = "misfire",
                            label = "Misfire",
                            category = "CONTINUOUS",
                            supported = (b and 0x01) != 0,
                            ready = (b and 0x01) != 0 && (b and 0x10) == 0,
                        ),
                        ReadinessMonitor(
                            id = "fuel_system",
                            label = "Fuel System",
                            category = "CONTINUOUS",
                            supported = (b and 0x02) != 0,
                            ready = (b and 0x02) != 0 && (b and 0x20) == 0,
                        ),
                        ReadinessMonitor(
                            id = "components",
                            label = "Comprehensive Components",
                            category = "CONTINUOUS",
                            supported = (b and 0x04) != 0,
                            ready = (b and 0x04) != 0 && (b and 0x40) == 0,
                        ),
                    )

                    val table = if (ignitionType == "COMPRESSION") {
                        COMPRESSION_NON_CONTINUOUS_BITS
                    } else {
                        SPARK_NON_CONTINUOUS_BITS
                    }
                    for (item in table) {
                        val mask = 1 shl item.bit
                        val supported = (c and mask) != 0
                        val notReady = (d and mask) != 0
                        monitors.add(
                            ReadinessMonitor(
                                id = item.id,
                                label = item.label,
                                category = "NON_CONTINUOUS",
                                supported = supported,
                                ready = supported && !notReady,
                            ),
                        )
                    }

                    val supportedCount = monitors.count { it.supported }
                    val readyCount = monitors.count { it.supported && it.ready }
                    return ReadinessSummary(
                        milOn = milOn,
                        confirmedDtcCount = confirmedDtcCount,
                        ignitionType = ignitionType,
                        monitors = monitors,
                        supportedCount = supportedCount,
                        readyCount = readyCount,
                        incompleteCount = supportedCount - readyCount,
                    )
                }
            }
        }
        return null
    }

    /**
     * Decodes Mode 03 (ACTIVE), Mode 07 (PENDING), or Mode 0A (PERMANENT) DTC bytes
     * across CAN ISO-TP single/multi-frame and legacy unframed ELM327 responses.
     */
    fun parseDtcs(raw: String?, mode: String): List<ParsedDtc> {
        if (raw.isNullOrBlank()) return emptyList()
        val normMode = mode.trim().uppercase(Locale.ROOT)
        val expectedSid = when (normMode) {
            "03" -> 0x43
            "07" -> 0x47
            "0A" -> 0x4A
            else -> return emptyList()
        }
        val status = when (normMode) {
            "03" -> "ACTIVE"
            "07" -> "PENDING"
            else -> "PERMANENT"
        }
        val severity = if (status == "PENDING") "WARNING" else "CRITICAL"

        val groups = splitIntoEcuGroups(raw)
        val seen = linkedSetOf<String>()
        val results = mutableListOf<ParsedDtc>()

        for (group in groups) {
            val reassembled = reassembleCanGroupBytes(group)
            val bytes = reassembled.bytes
            if (reassembled.isCan) {
                val sidIdx = bytes.indexOf(expectedSid)
                if (sidIdx == -1 || sidIdx + 1 >= bytes.size) continue
                val dtcCount = bytes[sidIdx + 1]
                val startIdx = sidIdx + 2
                val endIdx = if (dtcCount > 0) min(bytes.size, startIdx + dtcCount * 2) else startIdx
                var i = startIdx
                while (i + 1 < endIdx) {
                    val decoded = decodeDtcWord(bytes[i], bytes[i + 1])
                    if (decoded != null) {
                        val key = "${decoded.first}:$status"
                        if (seen.add(key)) {
                            results.add(
                                ParsedDtc(
                                    code = decoded.first,
                                    system = decoded.second,
                                    severity = severity,
                                    status = status,
                                ),
                            )
                        }
                    }
                    i += 2
                }
            } else {
                for (line in group.lines) {
                    val lineBytes = parseHexTokenBytes(line.split(WHITESPACE_REGEX))
                    val sidIdx = lineBytes.indexOf(expectedSid)
                    if (sidIdx == -1) continue
                    val afterSid = lineBytes.subList(sidIdx + 1, lineBytes.size)
                    val startIdx = if (afterSid.size % 2 == 1) 1 else 0
                    var i = startIdx
                    while (i + 1 < afterSid.size) {
                        val decoded = decodeDtcWord(afterSid[i], afterSid[i + 1])
                        if (decoded != null) {
                            val key = "${decoded.first}:$status"
                            if (seen.add(key)) {
                                results.add(
                                    ParsedDtc(
                                        code = decoded.first,
                                        system = decoded.second,
                                        severity = severity,
                                        status = status,
                                    ),
                                )
                            }
                        }
                        i += 2
                    }
                }
            }
        }

        return results
    }

    /**
     * Decodes Mode 02 freeze-frame PIDs (0202, 0205, 020C, 020D, 0206, 0207).
     */
    fun parseFreezeFrame(frames: Map<String, String>): FreezeFrameSnapshot {
        val byNormKey = linkedMapOf<String, String>()
        for ((k, v) in frames) {
            if (v.isNotBlank()) {
                byNormKey[normalizeCommand(k)] = v
            }
        }

        fun pick(shortPid: String, longPid: String): String? =
            byNormKey[longPid] ?: byNormKey[shortPid]

        var triggerDtc: String? = null
        var coolantC: Int? = null
        var coolantF: Int? = null
        var engineRpm: Int? = null
        var speedKmh: Int? = null
        var speedMph: Int? = null
        var stftTenths: Int? = null
        var ltftTenths: Int? = null
        val notes = mutableListOf<String>()

        pick("0202", "020200")?.let { raw ->
            val data = extractMode02Bytes(raw, 0x02)
            if (data != null && data.size >= 2) {
                decodeDtcWord(data[0], data[1])?.let { (code, _) ->
                    triggerDtc = code
                    notes.add("DTC $code")
                }
            }
        }

        pick("0205", "020500")?.let { raw ->
            val data = extractMode02Bytes(raw, 0x05)
            if (data != null && data.isNotEmpty()) {
                val c = data[0] - 40
                val f = ((c * 9.0) / 5.0 + 32.0).roundToInt()
                coolantC = c
                coolantF = f
                notes.add("Coolant ${c}°C (${f}°F)")
            }
        }

        pick("020C", "020C00")?.let { raw ->
            val data = extractMode02Bytes(raw, 0x0C)
            if (data != null && data.size >= 2) {
                val rpm = (((data[0] shl 8) or data[1]) / 4.0).roundToInt()
                engineRpm = rpm
                notes.add("$rpm RPM")
            }
        }

        pick("020D", "020D00")?.let { raw ->
            val data = extractMode02Bytes(raw, 0x0D)
            if (data != null && data.isNotEmpty()) {
                val kmh = data[0]
                val mph = (kmh * 0.621371).roundToInt()
                speedKmh = kmh
                speedMph = mph
                notes.add("$mph MPH ($kmh km/h)")
            }
        }

        pick("0206", "020600")?.let { raw ->
            val data = extractMode02Bytes(raw, 0x06)
            if (data != null && data.isNotEmpty()) {
                val tenths = (((data[0] - 128) * 1000.0) / 128.0).roundToInt()
                stftTenths = tenths
                notes.add("STFT ${formatTenthsPercent(tenths)}%")
            }
        }

        pick("0207", "020700")?.let { raw ->
            val data = extractMode02Bytes(raw, 0x07)
            if (data != null && data.isNotEmpty()) {
                val tenths = (((data[0] - 128) * 1000.0) / 128.0).roundToInt()
                ltftTenths = tenths
                notes.add("LTFT ${formatTenthsPercent(tenths)}%")
            }
        }

        return FreezeFrameSnapshot(
            triggerDtc = triggerDtc,
            coolantTempC = coolantC,
            coolantTempF = coolantF,
            engineRpm = engineRpm,
            vehicleSpeedKmh = speedKmh,
            vehicleSpeedMph = speedMph,
            stftB1PctTenths = stftTenths,
            ltftB1PctTenths = ltftTenths,
            summaryNote = if (notes.isNotEmpty()) notes.joinToString(" | ") else null,
        )
    }

    private fun formatTenthsPercent(tenths: Int): String {
        val sign = if (tenths < 0) "-" else ""
        val absVal = kotlin.math.abs(tenths)
        return "$sign${absVal / 10}.${absVal % 10}"
    }

    private data class MonitorBitDef(val bit: Int, val id: String, val label: String)

    private val SPARK_NON_CONTINUOUS_BITS = listOf(
        MonitorBitDef(0, "catalyst", "Catalyst"),
        MonitorBitDef(1, "heated_catalyst", "Heated Catalyst"),
        MonitorBitDef(2, "evap", "Evaporative System (EVAP)"),
        MonitorBitDef(3, "secondary_air", "Secondary Air System"),
        MonitorBitDef(5, "o2_sensor", "O2 Sensor"),
        MonitorBitDef(6, "o2_sensor_heater", "O2 Sensor Heater"),
        MonitorBitDef(7, "egr_vvt", "EGR / VVT System"),
    )

    private val COMPRESSION_NON_CONTINUOUS_BITS = listOf(
        MonitorBitDef(0, "nmhc_catalyst", "NMHC Catalyst"),
        MonitorBitDef(1, "nox_scr", "NOx / SCR Monitor"),
        MonitorBitDef(3, "boost_pressure", "Boost Pressure System"),
        MonitorBitDef(5, "exhaust_gas_sensor", "Exhaust Gas Sensor"),
        MonitorBitDef(6, "pm_filter", "PM Filter Monitor"),
        MonitorBitDef(7, "egr_vvt", "EGR / VVT System"),
    )

    private val DTC_SYSTEM_CHARS = charArrayOf('P', 'C', 'B', 'U')

    private fun decodeDtcWord(b1: Int, b2: Int): Pair<String, String>? {
        if (b1 == 0 && b2 == 0) return null
        val sysIdx = (b1 shr 6) and 0x03
        val sysChar = DTC_SYSTEM_CHARS[sysIdx]
        val secondDigit = (b1 shr 4) and 0x03
        val thirdDigit = (b1 and 0x0F).toString(16).uppercase(Locale.ROOT)
        val tail = (b2 and 0xFF).toString(16).uppercase(Locale.ROOT).padStart(2, '0')
        val code = "$sysChar$secondDigit$thirdDigit$tail"
        val system = when (sysChar) {
            'P' -> "POWERTRAIN"
            'C' -> "CHASSIS"
            'B' -> "BODY"
            else -> "NETWORK"
        }
        return code to system
    }

    private fun extractMode02Bytes(raw: String, pid: Int): List<Int>? {
        val groups = preferPrimaryEcuGroups(splitIntoEcuGroups(raw))
        for (group in groups) {
            val bytes = reassembleCanGroupBytes(group).bytes
            for (i in 0..bytes.size - 4) {
                if (bytes[i] == 0x42 && bytes[i + 1] == pid) {
                    val next = bytes[i + 2]
                    return if (next == 0x00 && i + 3 < bytes.size) {
                        bytes.subList(i + 3, bytes.size)
                    } else {
                        bytes.subList(i + 2, bytes.size)
                    }
                }
            }
        }
        return null
    }

    private fun isValidVinAsciiByte(b: Int): Boolean {
        if (b in 0x30..0x39) return true
        return b in 0x41..0x5A && b != 0x49 && b != 0x4F && b != 0x51
    }

    private fun parseHexTokenBytes(tokens: List<String>): List<Int> {
        val bytes = mutableListOf<Int>()
        for (tok in tokens) {
            val clean = tok.trim()
            if (HEX_2_REGEX.matches(clean)) {
                bytes.add(clean.toInt(16))
            } else if (HEX_EVEN_LONG_REGEX.matches(clean) && clean.length % 2 == 0) {
                var idx = 0
                while (idx + 1 < clean.length) {
                    bytes.add(clean.substring(idx, idx + 2).toInt(16))
                    idx += 2
                }
            }
        }
        return bytes
    }

    private data class EcuFrameGroup(
        val header: String?,
        val lines: MutableList<String>,
        val isCanHeader: Boolean,
        val isColonIndexed: Boolean,
    )

    private data class ReassembledGroup(
        val bytes: List<Int>,
        val isCan: Boolean,
    )

    private fun splitIntoEcuGroups(raw: String): List<EcuFrameGroup> {
        val lines = cleanElmLines(raw)
        val groups = linkedMapOf<String, EcuFrameGroup>()

        for (line in lines) {
            if (HEX_3_REGEX.matches(line.uppercase(Locale.ROOT)) && !line.contains(' ')) {
                continue
            }

            val colonMatch = COLON_INDEXED_REGEX.find(line)
            if (colonMatch != null) {
                val payload = colonMatch.groupValues[2]
                val group = groups.getOrPut("__ATH0__") {
                    EcuFrameGroup(null, mutableListOf(), isCanHeader = true, isColonIndexed = true)
                }
                group.lines.add(payload)
                continue
            }

            val parts = line.split(WHITESPACE_REGEX)
            val first = parts.firstOrNull()?.uppercase(Locale.ROOT) ?: ""
            if ((HEX_3_REGEX.matches(first) || HEX_8_REGEX.matches(first)) && parts.size >= 2) {
                val payload = parts.drop(1).joinToString(" ")
                val group = groups.getOrPut(first) {
                    EcuFrameGroup(first, mutableListOf(), isCanHeader = true, isColonIndexed = false)
                }
                group.lines.add(payload)
                continue
            }

            val group = groups.getOrPut("__DEFAULT__") {
                EcuFrameGroup(null, mutableListOf(), isCanHeader = false, isColonIndexed = false)
            }
            group.lines.add(line)
        }

        return groups.values.toList()
    }

    private fun reassembleCanGroupBytes(group: EcuFrameGroup): ReassembledGroup {
        if (group.isColonIndexed) {
            val all = mutableListOf<Int>()
            for (line in group.lines) {
                all.addAll(parseHexTokenBytes(line.split(WHITESPACE_REGEX)))
            }
            return ReassembledGroup(all, isCan = true)
        }

        val lineBytesList = group.lines.map { parseHexTokenBytes(it.split(WHITESPACE_REGEX)) }
        if (group.isCanHeader) {
            val firstLine = lineBytesList.firstOrNull().orEmpty()
            val firstByte = firstLine.firstOrNull()

            if (firstByte != null && (firstByte and 0xF0) == 0x10 && firstLine.size >= 3) {
                val totalLen = ((firstByte and 0x0F) shl 8) or firstLine[1]
                val assembled = mutableListOf<Int>()
                assembled.addAll(firstLine.drop(2))
                for (i in 1 until lineBytesList.size) {
                    val frame = lineBytesList[i]
                    val pci = frame.firstOrNull()
                    if (pci != null && (pci and 0xF0) == 0x20) {
                        assembled.addAll(frame.drop(1))
                    } else {
                        assembled.addAll(frame)
                    }
                }
                return ReassembledGroup(assembled.take(totalLen), isCan = true)
            }

            if (lineBytesList.size == 1 && firstByte != null && firstByte in 0x01..0x07 && firstLine.size > firstByte) {
                return ReassembledGroup(firstLine.subList(1, 1 + firstByte), isCan = true)
            }

            return ReassembledGroup(lineBytesList.flatten(), isCan = true)
        }

        if (lineBytesList.size == 1) {
            val row = lineBytesList[0]
            val pci = row.firstOrNull()
            if (
                pci != null &&
                pci in 0x01..0x07 &&
                row.size > pci &&
                row[1] in setOf(0x41, 0x42, 0x43, 0x47, 0x49, 0x4A)
            ) {
                return ReassembledGroup(row.subList(1, 1 + pci), isCan = true)
            }
        }

        return ReassembledGroup(lineBytesList.flatten(), isCan = false)
    }

    private fun preferPrimaryEcuGroups(groups: List<EcuFrameGroup>): List<EcuFrameGroup> {
        return groups.sortedBy { g ->
            when {
                g.header == "7E8" || g.header == "18DAF110" -> 0
                g.header != null -> 1
                else -> 2
            }
        }
    }
}
