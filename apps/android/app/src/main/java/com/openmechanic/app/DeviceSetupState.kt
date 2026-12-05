package com.openmechanic.app

import android.content.SharedPreferences
import java.net.URI
import java.util.Locale

enum class DeviceSetupMode(
    val storageValue: String,
    val initialPath: String,
    val shortLabel: String,
    val title: String,
    val subtitle: String,
    val displaySubtitle: String,
) {
    SHOP_STAFF_BAY(
        storageValue = "SHOP_STAFF_BAY",
        initialPath = "/?mode=staff",
        shortLabel = "Staff / Bay",
        title = "Shop Staff / Bay Tablet",
        subtitle = "Counter dispatch, Bay queue, DVI photos & VIN barcode scans",
        displaySubtitle = "Shop Staff / Bay",
    ),
    DRIVER_COMPANION(
        storageValue = "DRIVER_COMPANION",
        initialPath = "/drivers",
        shortLabel = "Driver",
        title = "Driver Companion",
        subtitle = "Find trusted local shops, virtual estimates & online booking",
        displaySubtitle = "Driver Companion",
    ),
}

enum class DeviceSetupStep(val stepNumber: Int) {
    DEVICE_MODE(1),
    SERVER_URL(2),
    CAMERA_PERMISSION(3),
    ;

    companion object {
        fun fromStepNumber(stepNumber: Int): DeviceSetupStep {
            val clamped = stepNumber.coerceIn(DeviceSetupState.MIN_STEP, DeviceSetupState.MAX_STEP)
            return entries.first { it.stepNumber == clamped }
        }
    }
}

data class DeviceSetupSnapshot(
    val setupCompleted: Boolean,
    val setupVersion: Int,
    val deviceMode: DeviceSetupMode,
    val serverUrl: String,
)

object DeviceSetupState {
    const val PREFS_NAME = "om_prefs"
    const val KEY_SETUP_COMPLETED = "setup_completed"
    const val KEY_SETUP_VERSION = "setup_version"
    const val KEY_DEVICE_MODE = "device_mode"
    const val KEY_SERVER_URL = "server_url"
    const val KEY_LAST_BUILD_DEFAULT_URL = "last_build_default_url"

    const val CURRENT_SETUP_VERSION = 1
    const val MIN_STEP = 1
    const val MAX_STEP = 3
    const val FALLBACK_SERVER_URL = "http://127.0.0.1:3000"

    fun parseDeviceSetupMode(raw: String?): DeviceSetupMode {
        val normalized = raw?.trim()?.uppercase()
        return DeviceSetupMode.entries.firstOrNull { it.storageValue == normalized }
            ?: DeviceSetupMode.SHOP_STAFF_BAY
    }

    fun normalizeLanServerUrl(raw: String?): String? {
        return ServerUrlValidator.normalizeServerUrl(raw)
    }

    fun resolveDefaultServerUrl(buildDefaultUrl: String?): String {
        return normalizeLanServerUrl(buildDefaultUrl) ?: FALLBACK_SERVER_URL
    }

    private fun extractHost(urlOrHost: String?): String? {
        val raw = urlOrHost?.trim()?.lowercase(Locale.ROOT)?.takeIf { it.isNotEmpty() } ?: return null
        val host = if (raw.contains("://")) {
            try {
                URI(raw).host?.trim()?.lowercase(Locale.ROOT)?.takeIf { it.isNotEmpty() }
            } catch (_: Exception) {
                null
            }
        } else {
            raw
        }
        return host?.removePrefix("[")?.removeSuffix("]")?.takeIf { it.isNotEmpty() }
    }

    private fun parseIpv4Octets(host: String): IntArray? {
        val parts = host.split('.')
        if (parts.size != 4) return null
        val octets = IntArray(4)
        for (i in 0..3) {
            val value = parts[i].toIntOrNull() ?: return null
            if (value !in 0..255) return null
            octets[i] = value
        }
        return octets
    }

    /**
     * Returns true when [host] (raw host or full origin URL) refers to localhost,
     * IPv4/IPv6 loopback, or the Android emulator host alias (`10.0.2.2`).
     */
    fun isLoopbackHost(host: String?): Boolean {
        val h = extractHost(host) ?: return false
        if (h == "localhost" || h == "::1" || h == "0:0:0:0:0:0:0:1" || h == "10.0.2.2") {
            return true
        }
        val octets = parseIpv4Octets(h)
        return octets != null && octets[0] == 127
    }

    /**
     * Returns true when [host] is a non-loopback private/LAN host (RFC 1918,
     * link-local `169.254.*`, `.local` mDNS, or single-label local hostname).
     */
    fun isPrivateLanHost(host: String?): Boolean {
        val h = extractHost(host) ?: return false
        if (isLoopbackHost(h)) return false
        if (h.endsWith(".local") || !h.contains('.')) return true

        val octets = parseIpv4Octets(h) ?: return false
        val o1 = octets[0]
        val o2 = octets[1]
        return o1 == 10 ||
            (o1 == 172 && o2 in 16..31) ||
            (o1 == 192 && o2 == 168) ||
            (o1 == 169 && o2 == 254)
    }

    /**
     * Returns true when [url] is a valid normalized origin pointing to a loopback or private LAN host.
     */
    fun isPrivateLanOrigin(url: String?): Boolean {
        val normalized = normalizeLanServerUrl(url) ?: return false
        val host = extractHost(normalized) ?: return false
        return isLoopbackHost(host) || isPrivateLanHost(host)
    }

    /**
     * Returns true when [raw] normalizes to a valid non-loopback server origin (zero-config build).
     */
    fun isConfiguredBuildDefaultUrl(raw: String?): Boolean {
        val normalized = normalizeLanServerUrl(raw) ?: return false
        val host = extractHost(normalized) ?: return false
        return !isLoopbackHost(host)
    }

    fun formatHostPort(serverUrl: String): String {
        return try {
            val uri = URI(serverUrl)
            val portPart = if (uri.port != -1) ":${uri.port}" else ""
            val host = uri.host ?: serverUrl
            "$host$portPart"
        } catch (_: Exception) {
            serverUrl
        }
    }

    /**
     * Formats the native top-bar subtitle cleanly: hides raw URLs on configured or HTTPS
     * deployments while preserving host:port detail for custom LAN HTTP overrides.
     */
    fun formatConnectedModeSubtitle(
        mode: DeviceSetupMode,
        serverUrl: String,
        buildDefaultUrl: String? = null,
    ): String {
        val normalizedServer = normalizeLanServerUrl(serverUrl)
        val normalizedDefault = normalizeLanServerUrl(buildDefaultUrl)
        val usingConfiguredDefault = isConfiguredBuildDefaultUrl(normalizedDefault) &&
            normalizedServer == normalizedDefault
        if (usingConfiguredDefault || normalizedServer?.startsWith("https://") == true) {
            return mode.displaySubtitle
        }
        return "${mode.shortLabel} \u00b7 ${formatHostPort(normalizedServer ?: serverUrl)}"
    }

    fun shouldShowWizardOnLaunch(setupCompleted: Boolean, setupVersion: Int): Boolean {
        return !setupCompleted || setupVersion < CURRENT_SETUP_VERSION
    }

    fun clampWizardStep(step: Int): Int {
        return step.coerceIn(MIN_STEP, MAX_STEP)
    }

    fun canAdvanceFromStep(
        step: Int,
        draftServerUrl: String?,
        healthVerifiedOrBypassed: Boolean = true,
    ): Boolean {
        return when (clampWizardStep(step)) {
            1 -> true
            2 -> normalizeLanServerUrl(draftServerUrl) != null && healthVerifiedOrBypassed
            3 -> normalizeLanServerUrl(draftServerUrl) != null
            else -> false
        }
    }

    fun nextStep(
        currentStep: Int,
        draftServerUrl: String? = null,
        healthVerifiedOrBypassed: Boolean = true,
    ): Int {
        val clamped = clampWizardStep(currentStep)
        if (clamped >= MAX_STEP) return MAX_STEP
        if (!canAdvanceFromStep(clamped, draftServerUrl, healthVerifiedOrBypassed)) {
            return clamped
        }
        return clampWizardStep(clamped + 1)
    }

    fun previousStep(currentStep: Int): Int {
        return clampWizardStep(currentStep - 1)
    }

    fun buildLaunchUrl(serverUrl: String?, mode: DeviceSetupMode): String? {
        val normalizedOrigin = normalizeLanServerUrl(serverUrl) ?: return null
        return "$normalizedOrigin${mode.initialPath}"
    }

    fun buildHealthCheckUrl(serverUrl: String?): String? {
        val normalizedOrigin = normalizeLanServerUrl(serverUrl) ?: return null
        return "$normalizedOrigin/api/v1/health"
    }

    fun loadSnapshot(
        prefs: SharedPreferences,
        buildDefaultUrl: String? = FALLBACK_SERVER_URL,
    ): DeviceSetupSnapshot {
        var setupCompleted = prefs.getBoolean(KEY_SETUP_COMPLETED, false)
        var setupVersion = prefs.getInt(KEY_SETUP_VERSION, 0)
        val mode = parseDeviceSetupMode(prefs.getString(KEY_DEVICE_MODE, null))
        val rawSavedUrl = normalizeLanServerUrl(prefs.getString(KEY_SERVER_URL, null))
        val lastBuildDefault = normalizeLanServerUrl(prefs.getString(KEY_LAST_BUILD_DEFAULT_URL, null))
        val normalizedBuildDefault = normalizeLanServerUrl(buildDefaultUrl)

        if (isConfiguredBuildDefaultUrl(normalizedBuildDefault) && normalizedBuildDefault != null) {
            val buildDefaultChangedOrUnstamped = lastBuildDefault != normalizedBuildDefault
            val shouldMigrateUrl = when {
                rawSavedUrl == null -> true
                lastBuildDefault != null &&
                    rawSavedUrl == lastBuildDefault &&
                    lastBuildDefault != normalizedBuildDefault -> true
                // Guardrail #1: gate stale-LAN/loopback auto-migration on buildDefaultChangedOrUnstamped
                // so same-build manual LAN overrides in Server Settings persist across restarts.
                buildDefaultChangedOrUnstamped &&
                    normalizedBuildDefault.startsWith("https://") &&
                    rawSavedUrl != normalizedBuildDefault &&
                    isPrivateLanOrigin(rawSavedUrl) -> true
                else -> false
            }

            val resolvedUrl = if (shouldMigrateUrl) normalizedBuildDefault else rawSavedUrl!!
            if (!setupCompleted ||
                setupVersion < CURRENT_SETUP_VERSION ||
                shouldMigrateUrl ||
                buildDefaultChangedOrUnstamped
            ) {
                setupCompleted = true
                setupVersion = maxOf(setupVersion, CURRENT_SETUP_VERSION)
                prefs.edit()
                    .putBoolean(KEY_SETUP_COMPLETED, true)
                    .putInt(KEY_SETUP_VERSION, setupVersion)
                    .putString(KEY_DEVICE_MODE, mode.storageValue)
                    .putString(KEY_SERVER_URL, resolvedUrl)
                    .putString(KEY_LAST_BUILD_DEFAULT_URL, normalizedBuildDefault)
                    .apply()
            }

            return DeviceSetupSnapshot(
                setupCompleted = setupCompleted,
                setupVersion = setupVersion,
                deviceMode = mode,
                serverUrl = resolvedUrl,
            )
        }

        val savedUrl = rawSavedUrl ?: resolveDefaultServerUrl(buildDefaultUrl)
        return DeviceSetupSnapshot(
            setupCompleted = setupCompleted,
            setupVersion = setupVersion,
            deviceMode = mode,
            serverUrl = savedUrl,
        )
    }

    fun saveCompletedSetup(
        prefs: SharedPreferences,
        mode: DeviceSetupMode,
        serverUrl: String?,
    ): DeviceSetupSnapshot? {
        val normalizedUrl = normalizeLanServerUrl(serverUrl) ?: return null
        prefs.edit()
            .putBoolean(KEY_SETUP_COMPLETED, true)
            .putInt(KEY_SETUP_VERSION, CURRENT_SETUP_VERSION)
            .putString(KEY_DEVICE_MODE, mode.storageValue)
            .putString(KEY_SERVER_URL, normalizedUrl)
            .apply()
        return DeviceSetupSnapshot(
            setupCompleted = true,
            setupVersion = CURRENT_SETUP_VERSION,
            deviceMode = mode,
            serverUrl = normalizedUrl,
        )
    }

    fun saveServerUrl(
        prefs: SharedPreferences,
        serverUrl: String?,
    ): String? {
        val normalizedUrl = normalizeLanServerUrl(serverUrl) ?: return null
        prefs.edit()
            .putString(KEY_SERVER_URL, normalizedUrl)
            .apply()
        return normalizedUrl
    }
}
