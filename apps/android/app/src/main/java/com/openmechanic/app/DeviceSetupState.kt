package com.openmechanic.app

import android.content.SharedPreferences

enum class DeviceSetupMode(
    val storageValue: String,
    val initialPath: String,
    val shortLabel: String,
    val title: String,
    val subtitle: String,
) {
    SHOP_STAFF_BAY(
        storageValue = "SHOP_STAFF_BAY",
        initialPath = "/?mode=staff",
        shortLabel = "Staff / Bay",
        title = "Shop Staff / Bay Tablet",
        subtitle = "Counter dispatch, Bay queue, DVI photos & VIN barcode scans",
    ),
    DRIVER_COMPANION(
        storageValue = "DRIVER_COMPANION",
        initialPath = "/drivers",
        shortLabel = "Driver",
        title = "Driver Companion",
        subtitle = "Find trusted local shops, virtual estimates & online booking",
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
        val setupCompleted = prefs.getBoolean(KEY_SETUP_COMPLETED, false)
        val setupVersion = prefs.getInt(KEY_SETUP_VERSION, 0)
        val mode = parseDeviceSetupMode(prefs.getString(KEY_DEVICE_MODE, null))
        val savedUrl = normalizeLanServerUrl(prefs.getString(KEY_SERVER_URL, null))
            ?: resolveDefaultServerUrl(buildDefaultUrl)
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
