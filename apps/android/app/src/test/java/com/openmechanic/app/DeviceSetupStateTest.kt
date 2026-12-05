package com.openmechanic.app

import android.content.SharedPreferences
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class DeviceSetupStateTest {

    @Test
    fun deviceSetupModes_exposeExpectedStorageValuesAndRoutes() {
        assertEquals("SHOP_STAFF_BAY", DeviceSetupMode.SHOP_STAFF_BAY.storageValue)
        assertEquals("/?mode=staff", DeviceSetupMode.SHOP_STAFF_BAY.initialPath)
        assertEquals("DRIVER_COMPANION", DeviceSetupMode.DRIVER_COMPANION.storageValue)
        assertEquals("/drivers", DeviceSetupMode.DRIVER_COMPANION.initialPath)
    }

    @Test
    fun parseDeviceSetupMode_handlesCaseWhitespaceAndInvalidDefaults() {
        assertEquals(DeviceSetupMode.SHOP_STAFF_BAY, DeviceSetupState.parseDeviceSetupMode(null))
        assertEquals(DeviceSetupMode.SHOP_STAFF_BAY, DeviceSetupState.parseDeviceSetupMode(""))
        assertEquals(DeviceSetupMode.SHOP_STAFF_BAY, DeviceSetupState.parseDeviceSetupMode("   "))
        assertEquals(DeviceSetupMode.SHOP_STAFF_BAY, DeviceSetupState.parseDeviceSetupMode("UNKNOWN"))
        assertEquals(DeviceSetupMode.SHOP_STAFF_BAY, DeviceSetupState.parseDeviceSetupMode("shop_staff_bay"))

        assertEquals(DeviceSetupMode.DRIVER_COMPANION, DeviceSetupState.parseDeviceSetupMode("DRIVER_COMPANION"))
        assertEquals(DeviceSetupMode.DRIVER_COMPANION, DeviceSetupState.parseDeviceSetupMode("  driver_companion  "))
    }

    @Test
    fun shouldShowWizardOnLaunch_requiresCompletionAndCurrentVersion() {
        assertTrue(DeviceSetupState.shouldShowWizardOnLaunch(setupCompleted = false, setupVersion = 0))
        assertTrue(DeviceSetupState.shouldShowWizardOnLaunch(setupCompleted = false, setupVersion = 1))
        assertTrue(DeviceSetupState.shouldShowWizardOnLaunch(setupCompleted = true, setupVersion = 0))
        assertFalse(DeviceSetupState.shouldShowWizardOnLaunch(setupCompleted = true, setupVersion = 1))
        assertFalse(DeviceSetupState.shouldShowWizardOnLaunch(setupCompleted = true, setupVersion = 2))
    }

    @Test
    fun stepTransitionsAndClamping_enforceBoundsAndValidServerUrl() {
        assertEquals(1, DeviceSetupState.clampWizardStep(-5))
        assertEquals(1, DeviceSetupState.clampWizardStep(0))
        assertEquals(1, DeviceSetupState.clampWizardStep(1))
        assertEquals(2, DeviceSetupState.clampWizardStep(2))
        assertEquals(3, DeviceSetupState.clampWizardStep(3))
        assertEquals(3, DeviceSetupState.clampWizardStep(99))

        assertEquals(DeviceSetupStep.DEVICE_MODE, DeviceSetupStep.fromStepNumber(0))
        assertEquals(DeviceSetupStep.SERVER_URL, DeviceSetupStep.fromStepNumber(2))
        assertEquals(DeviceSetupStep.CAMERA_PERMISSION, DeviceSetupStep.fromStepNumber(9))

        // Step 1 -> Step 2
        assertTrue(DeviceSetupState.canAdvanceFromStep(1, draftServerUrl = null))
        assertEquals(2, DeviceSetupState.nextStep(1))

        // Step 2 -> Step 3 requires normalized URL + verified-or-bypassed probe
        assertFalse(DeviceSetupState.canAdvanceFromStep(2, draftServerUrl = null))
        assertFalse(DeviceSetupState.canAdvanceFromStep(2, draftServerUrl = "192.168.1.50:3000"))
        assertFalse(DeviceSetupState.canAdvanceFromStep(2, draftServerUrl = "javascript:alert(1)"))
        assertFalse(DeviceSetupState.canAdvanceFromStep(2, draftServerUrl = "https://shop.example.com/counter"))
        assertFalse(DeviceSetupState.canAdvanceFromStep(2, draftServerUrl = "http://192.168.1.50:3000", healthVerifiedOrBypassed = false))
        assertEquals(2, DeviceSetupState.nextStep(2, draftServerUrl = "invalid-url", healthVerifiedOrBypassed = true))
        assertEquals(2, DeviceSetupState.nextStep(2, draftServerUrl = "http://192.168.1.50:3000", healthVerifiedOrBypassed = false))

        assertTrue(DeviceSetupState.canAdvanceFromStep(2, draftServerUrl = "http://192.168.1.50:3000/", healthVerifiedOrBypassed = true))
        assertEquals(3, DeviceSetupState.nextStep(2, draftServerUrl = "http://192.168.1.50:3000/", healthVerifiedOrBypassed = true))

        // Step 3 upper bound & backward transitions
        assertEquals(3, DeviceSetupState.nextStep(3, draftServerUrl = "http://192.168.1.50:3000"))
        assertEquals(2, DeviceSetupState.previousStep(3))
        assertEquals(1, DeviceSetupState.previousStep(2))
        assertEquals(1, DeviceSetupState.previousStep(1))
    }

    @Test
    fun normalizeAndBuildUrls_canonicalizesLanAndHttpsAndRejectsUnsafeInputs() {
        assertEquals(
            "http://192.168.1.50:3000",
            DeviceSetupState.normalizeLanServerUrl("  http://192.168.1.50:3000/  "),
        )
        assertEquals(
            "https://shop.example.com",
            DeviceSetupState.normalizeLanServerUrl("HTTPS://Shop.Example.COM:443/"),
        )
        assertEquals(
            "http://10.0.2.2:3000",
            DeviceSetupState.resolveDefaultServerUrl("http://10.0.2.2:3000/"),
        )
        assertEquals(
            DeviceSetupState.FALLBACK_SERVER_URL,
            DeviceSetupState.resolveDefaultServerUrl("javascript:alert(1)"),
        )

        assertEquals(
            "http://192.168.1.50:3000/?mode=staff",
            DeviceSetupState.buildLaunchUrl("http://192.168.1.50:3000/", DeviceSetupMode.SHOP_STAFF_BAY),
        )
        assertEquals(
            "https://shop.example.com/drivers",
            DeviceSetupState.buildLaunchUrl("HTTPS://Shop.Example.COM:443/", DeviceSetupMode.DRIVER_COMPANION),
        )
        assertEquals(
            "http://192.168.1.50:3000/api/v1/health",
            DeviceSetupState.buildHealthCheckUrl("  http://192.168.1.50:3000/  "),
        )

        val unsafeInputs = listOf(
            null,
            "",
            "   ",
            "192.168.1.50:3000",
            "javascript:alert(1)",
            "file:///etc/passwd",
            "https://user:pass@shop.example.com",
            "https://shop.example.com/counter",
            "https://shop.example.com?mode=staff",
            "https://shop.example.com#hash",
        )
        for (unsafe in unsafeInputs) {
            assertNull("Expected null launch URL for $unsafe", DeviceSetupState.buildLaunchUrl(unsafe, DeviceSetupMode.SHOP_STAFF_BAY))
            assertNull("Expected null health URL for $unsafe", DeviceSetupState.buildHealthCheckUrl(unsafe))
        }
    }

    @Test
    fun sharedPreferencesHelpers_loadPersistAndSanitizeSnapshot() {
        val prefs = FakeSharedPreferences()

        // Fresh prefs uses defaults and requires wizard
        val initial = DeviceSetupState.loadSnapshot(prefs, "http://10.0.2.2:3000/")
        assertFalse(initial.setupCompleted)
        assertEquals(0, initial.setupVersion)
        assertEquals(DeviceSetupMode.SHOP_STAFF_BAY, initial.deviceMode)
        assertEquals("http://10.0.2.2:3000", initial.serverUrl)

        // Unsafe URL cannot be saved
        assertNull(
            DeviceSetupState.saveCompletedSetup(
                prefs,
                DeviceSetupMode.DRIVER_COMPANION,
                "https://shop.example.com/evil",
            ),
        )
        assertFalse(prefs.getBoolean(DeviceSetupState.KEY_SETUP_COMPLETED, false))

        // Valid save persists canonical values
        val saved = DeviceSetupState.saveCompletedSetup(
            prefs,
            DeviceSetupMode.DRIVER_COMPANION,
            "  https://Driver.Shop.Local:443/  ",
        )
        assertEquals(
            DeviceSetupSnapshot(
                setupCompleted = true,
                setupVersion = DeviceSetupState.CURRENT_SETUP_VERSION,
                deviceMode = DeviceSetupMode.DRIVER_COMPANION,
                serverUrl = "https://driver.shop.local",
            ),
            saved,
        )
        assertTrue(prefs.getBoolean(DeviceSetupState.KEY_SETUP_COMPLETED, false))
        assertEquals("DRIVER_COMPANION", prefs.getString(DeviceSetupState.KEY_DEVICE_MODE, null))
        assertEquals("https://driver.shop.local", prefs.getString(DeviceSetupState.KEY_SERVER_URL, null))

        val reloaded = DeviceSetupState.loadSnapshot(prefs, "http://127.0.0.1:3000")
        assertEquals(saved, reloaded)
        assertFalse(DeviceSetupState.shouldShowWizardOnLaunch(reloaded.setupCompleted, reloaded.setupVersion))

        // saveServerUrl updates server_url safely while rejecting unsafe URLs
        assertNull(DeviceSetupState.saveServerUrl(prefs, "javascript:alert(1)"))
        assertEquals(
            "http://192.168.1.88:3000",
            DeviceSetupState.saveServerUrl(prefs, "http://192.168.1.88:3000/"),
        )
        assertEquals("http://192.168.1.88:3000", DeviceSetupState.loadSnapshot(prefs).serverUrl)

        // Corrupted stored URL falls back safely to default
        prefs.edit().putString(DeviceSetupState.KEY_SERVER_URL, "javascript:alert(1)").apply()
        assertEquals("http://127.0.0.1:3000", DeviceSetupState.loadSnapshot(prefs).serverUrl)
    }

    @Test
    fun hostClassificationHelpers_identifyLoopbackPrivateLanAndConfiguredBuildDefaults() {
        assertTrue(DeviceSetupState.isLoopbackHost("127.0.0.1"))
        assertTrue(DeviceSetupState.isLoopbackHost("127.0.1.1"))
        assertTrue(DeviceSetupState.isLoopbackHost("localhost"))
        assertTrue(DeviceSetupState.isLoopbackHost("::1"))
        assertTrue(DeviceSetupState.isLoopbackHost("[::1]"))
        assertTrue(DeviceSetupState.isLoopbackHost("10.0.2.2"))
        assertTrue(DeviceSetupState.isLoopbackHost("http://127.0.0.1:3000/"))
        assertTrue(DeviceSetupState.isLoopbackHost("http://10.0.2.2:3000/"))
        assertFalse(DeviceSetupState.isLoopbackHost("192.168.1.50"))
        assertFalse(DeviceSetupState.isLoopbackHost("10.0.0.5"))
        assertFalse(DeviceSetupState.isLoopbackHost("shop.example.com"))
        assertFalse(DeviceSetupState.isLoopbackHost(null))
        assertFalse(DeviceSetupState.isLoopbackHost(""))

        assertTrue(DeviceSetupState.isPrivateLanHost("10.0.0.5"))
        assertTrue(DeviceSetupState.isPrivateLanHost("172.16.0.1"))
        assertTrue(DeviceSetupState.isPrivateLanHost("172.31.255.254"))
        assertTrue(DeviceSetupState.isPrivateLanHost("192.168.1.50"))
        assertTrue(DeviceSetupState.isPrivateLanHost("169.254.1.10"))
        assertTrue(DeviceSetupState.isPrivateLanHost("shop.local"))
        assertTrue(DeviceSetupState.isPrivateLanHost("shopserver"))
        assertFalse(DeviceSetupState.isPrivateLanHost("127.0.0.1"))
        assertFalse(DeviceSetupState.isPrivateLanHost("10.0.2.2"))
        assertFalse(DeviceSetupState.isPrivateLanHost("172.32.0.1"))
        assertFalse(DeviceSetupState.isPrivateLanHost("8.8.8.8"))
        assertFalse(DeviceSetupState.isPrivateLanHost("shop.example.com"))
        assertFalse(DeviceSetupState.isPrivateLanHost(null))

        assertTrue(DeviceSetupState.isPrivateLanOrigin("http://127.0.0.1:3000"))
        assertTrue(DeviceSetupState.isPrivateLanOrigin("http://10.0.2.2:3000"))
        assertTrue(DeviceSetupState.isPrivateLanOrigin("http://192.168.1.50:3000/"))
        assertTrue(DeviceSetupState.isPrivateLanOrigin("http://shop.local:3100"))
        assertFalse(DeviceSetupState.isPrivateLanOrigin("https://shop.example.com"))
        assertFalse(DeviceSetupState.isPrivateLanOrigin("javascript:alert(1)"))
        assertFalse(DeviceSetupState.isPrivateLanOrigin(null))

        assertFalse(DeviceSetupState.isConfiguredBuildDefaultUrl(null))
        assertFalse(DeviceSetupState.isConfiguredBuildDefaultUrl(""))
        assertFalse(DeviceSetupState.isConfiguredBuildDefaultUrl("javascript:alert(1)"))
        assertFalse(DeviceSetupState.isConfiguredBuildDefaultUrl("http://127.0.0.1:3000"))
        assertFalse(DeviceSetupState.isConfiguredBuildDefaultUrl("http://localhost:3000"))
        assertFalse(DeviceSetupState.isConfiguredBuildDefaultUrl("http://10.0.2.2:3000/"))
        assertTrue(DeviceSetupState.isConfiguredBuildDefaultUrl("https://shop.example.com"))
        assertTrue(DeviceSetupState.isConfiguredBuildDefaultUrl("HTTPS://Shop.Example.COM:443/"))
        assertTrue(DeviceSetupState.isConfiguredBuildDefaultUrl("http://192.168.1.50:3000"))
    }

    @Test
    fun zeroConfigFreshInstall_withConfiguredHttpsDefault_autoCompletesAndSkipsWizard() {
        val prefs = FakeSharedPreferences()
        val snapshot = DeviceSetupState.loadSnapshot(prefs, "https://shop.example.com/")

        assertTrue(snapshot.setupCompleted)
        assertEquals(DeviceSetupState.CURRENT_SETUP_VERSION, snapshot.setupVersion)
        assertEquals(DeviceSetupMode.SHOP_STAFF_BAY, snapshot.deviceMode)
        assertEquals("https://shop.example.com", snapshot.serverUrl)
        assertFalse(DeviceSetupState.shouldShowWizardOnLaunch(snapshot.setupCompleted, snapshot.setupVersion))
        assertEquals(
            "https://shop.example.com/?mode=staff",
            DeviceSetupState.buildLaunchUrl(snapshot.serverUrl, snapshot.deviceMode),
        )

        assertTrue(prefs.getBoolean(DeviceSetupState.KEY_SETUP_COMPLETED, false))
        assertEquals(DeviceSetupState.CURRENT_SETUP_VERSION, prefs.getInt(DeviceSetupState.KEY_SETUP_VERSION, 0))
        assertEquals("SHOP_STAFF_BAY", prefs.getString(DeviceSetupState.KEY_DEVICE_MODE, null))
        assertEquals("https://shop.example.com", prefs.getString(DeviceSetupState.KEY_SERVER_URL, null))
        assertEquals("https://shop.example.com", prefs.getString(DeviceSetupState.KEY_LAST_BUILD_DEFAULT_URL, null))
    }

    @Test
    fun loopbackFreshInstall_preservesWizardOnLaunch() {
        val prefs = FakeSharedPreferences()
        val snapshot = DeviceSetupState.loadSnapshot(prefs, "http://127.0.0.1:3000")

        assertFalse(snapshot.setupCompleted)
        assertEquals(0, snapshot.setupVersion)
        assertEquals(DeviceSetupMode.SHOP_STAFF_BAY, snapshot.deviceMode)
        assertEquals("http://127.0.0.1:3000", snapshot.serverUrl)
        assertTrue(DeviceSetupState.shouldShowWizardOnLaunch(snapshot.setupCompleted, snapshot.setupVersion))
        assertNull(prefs.getString(DeviceSetupState.KEY_LAST_BUILD_DEFAULT_URL, null))
    }

    @Test
    fun upgradeMigration_v127StaleLanAndLoopback_migratesToConfiguredHttps() {
        // V1.27 saved dynamic LAN IP with no KEY_LAST_BUILD_DEFAULT_URL
        val lanPrefs = FakeSharedPreferences()
        DeviceSetupState.saveCompletedSetup(lanPrefs, DeviceSetupMode.DRIVER_COMPANION, "http://192.168.1.50:3000")

        val migratedLan = DeviceSetupState.loadSnapshot(lanPrefs, "https://shop.example.com")
        assertTrue(migratedLan.setupCompleted)
        assertEquals(DeviceSetupMode.DRIVER_COMPANION, migratedLan.deviceMode)
        assertEquals("https://shop.example.com", migratedLan.serverUrl)
        assertEquals("https://shop.example.com", lanPrefs.getString(DeviceSetupState.KEY_LAST_BUILD_DEFAULT_URL, null))

        // V1.27 saved loopback URL with no KEY_LAST_BUILD_DEFAULT_URL
        val loopbackPrefs = FakeSharedPreferences()
        DeviceSetupState.saveCompletedSetup(loopbackPrefs, DeviceSetupMode.SHOP_STAFF_BAY, "http://127.0.0.1:3000")

        val migratedLoopback = DeviceSetupState.loadSnapshot(loopbackPrefs, "https://shop.example.com")
        assertEquals("https://shop.example.com", migratedLoopback.serverUrl)
        assertEquals("https://shop.example.com", loopbackPrefs.getString(DeviceSetupState.KEY_LAST_BUILD_DEFAULT_URL, null))

        // Existing buildDefault changed from old.example.com -> new.example.com while savedUrl was LAN IP
        val changedDefaultPrefs = FakeSharedPreferences()
        changedDefaultPrefs.edit()
            .putBoolean(DeviceSetupState.KEY_SETUP_COMPLETED, true)
            .putInt(DeviceSetupState.KEY_SETUP_VERSION, 1)
            .putString(DeviceSetupState.KEY_SERVER_URL, "http://192.168.1.50:3000")
            .putString(DeviceSetupState.KEY_LAST_BUILD_DEFAULT_URL, "https://old.example.com")
            .apply()

        val migratedChanged = DeviceSetupState.loadSnapshot(changedDefaultPrefs, "https://new.example.com")
        assertEquals("https://new.example.com", migratedChanged.serverUrl)
        assertEquals("https://new.example.com", changedDefaultPrefs.getString(DeviceSetupState.KEY_LAST_BUILD_DEFAULT_URL, null))
    }

    @Test
    fun upgradeMigration_uncustomizedDefaultFollowsNewBuild_andCustomHttpsIsPreserved() {
        // Uncustomized default follows buildDefaultUrl changes
        val uncustomizedPrefs = FakeSharedPreferences()
        val first = DeviceSetupState.loadSnapshot(uncustomizedPrefs, "https://old.example.com")
        assertEquals("https://old.example.com", first.serverUrl)

        val upgraded = DeviceSetupState.loadSnapshot(uncustomizedPrefs, "https://new.example.com")
        assertEquals("https://new.example.com", upgraded.serverUrl)
        assertEquals("https://new.example.com", uncustomizedPrefs.getString(DeviceSetupState.KEY_LAST_BUILD_DEFAULT_URL, null))

        // User-customized HTTPS URL is preserved across build upgrades
        val customPrefs = FakeSharedPreferences()
        DeviceSetupState.loadSnapshot(customPrefs, "https://shop.example.com")
        DeviceSetupState.saveCompletedSetup(customPrefs, DeviceSetupMode.DRIVER_COMPANION, "https://custom.example.com")

        val afterUpgrade = DeviceSetupState.loadSnapshot(customPrefs, "https://new.example.com")
        assertTrue(afterUpgrade.setupCompleted)
        assertEquals(DeviceSetupMode.DRIVER_COMPANION, afterUpgrade.deviceMode)
        assertEquals("https://custom.example.com", afterUpgrade.serverUrl)
        assertEquals("https://new.example.com", customPrefs.getString(DeviceSetupState.KEY_LAST_BUILD_DEFAULT_URL, null))
    }

    @Test
    fun sameBuildManualLanOverride_persistsAcrossRestarts() {
        val prefs = FakeSharedPreferences()
        val initial = DeviceSetupState.loadSnapshot(prefs, "https://shop.example.com")
        assertEquals("https://shop.example.com", initial.serverUrl)

        // Tech manually overrides server URL via Server Settings (Advanced) on the same build
        DeviceSetupState.saveServerUrl(prefs, "http://192.168.1.50:3000")
        val afterRestart = DeviceSetupState.loadSnapshot(prefs, "https://shop.example.com")
        assertEquals("http://192.168.1.50:3000", afterRestart.serverUrl)

        // Tech manually saves a LAN override via Device Setup Wizard on the same build
        DeviceSetupState.saveCompletedSetup(prefs, DeviceSetupMode.SHOP_STAFF_BAY, "http://192.168.1.75:3100")
        val afterSecondRestart = DeviceSetupState.loadSnapshot(prefs, "https://shop.example.com")
        assertEquals("http://192.168.1.75:3100", afterSecondRestart.serverUrl)
    }

    @Test
    fun formatConnectedModeSubtitle_hidesRawHttpsUrlAndShowsLanOverrideHost() {
        assertEquals(
            "Shop Staff / Bay",
            DeviceSetupState.formatConnectedModeSubtitle(
                DeviceSetupMode.SHOP_STAFF_BAY,
                serverUrl = "https://shop.example.com",
                buildDefaultUrl = "https://shop.example.com",
            ),
        )
        assertEquals(
            "Driver Companion",
            DeviceSetupState.formatConnectedModeSubtitle(
                DeviceSetupMode.DRIVER_COMPANION,
                serverUrl = "https://custom.example.com",
                buildDefaultUrl = "https://shop.example.com",
            ),
        )
        assertEquals(
            "Staff / Bay \u00b7 192.168.1.50:3000",
            DeviceSetupState.formatConnectedModeSubtitle(
                DeviceSetupMode.SHOP_STAFF_BAY,
                serverUrl = "http://192.168.1.50:3000",
                buildDefaultUrl = "https://shop.example.com",
            ),
        )
        assertEquals(
            "Driver \u00b7 192.168.1.50:3000",
            DeviceSetupState.formatConnectedModeSubtitle(
                DeviceSetupMode.DRIVER_COMPANION,
                serverUrl = "http://192.168.1.50:3000",
                buildDefaultUrl = "http://127.0.0.1:3000",
            ),
        )
    }

    private class FakeSharedPreferences : SharedPreferences {
        private val data = linkedMapOf<String, Any?>()

        override fun getAll(): MutableMap<String, *> = data.toMutableMap()

        override fun getString(key: String?, defValue: String?): String? =
            (data[key] as? String) ?: defValue

        @Suppress("UNCHECKED_CAST")
        override fun getStringSet(key: String?, defValues: MutableSet<String>?): MutableSet<String>? =
            (data[key] as? MutableSet<String>) ?: defValues

        override fun getInt(key: String?, defValue: Int): Int =
            (data[key] as? Int) ?: defValue

        override fun getLong(key: String?, defValue: Long): Long =
            (data[key] as? Long) ?: defValue

        override fun getFloat(key: String?, defValue: Float): Float =
            (data[key] as? Float) ?: defValue

        override fun getBoolean(key: String?, defValue: Boolean): Boolean =
            (data[key] as? Boolean) ?: defValue

        override fun contains(key: String?): Boolean = data.containsKey(key)

        override fun edit(): SharedPreferences.Editor = EditorImpl()

        override fun registerOnSharedPreferenceChangeListener(listener: SharedPreferences.OnSharedPreferenceChangeListener?) = Unit

        override fun unregisterOnSharedPreferenceChangeListener(listener: SharedPreferences.OnSharedPreferenceChangeListener?) = Unit

        private inner class EditorImpl : SharedPreferences.Editor {
            private val pending = linkedMapOf<String, Any?>()
            private var clearAll = false

            override fun putString(key: String?, value: String?): SharedPreferences.Editor {
                if (key != null) pending[key] = value
                return this
            }

            override fun putStringSet(key: String?, values: MutableSet<String>?): SharedPreferences.Editor {
                if (key != null) pending[key] = values?.toMutableSet()
                return this
            }

            override fun putInt(key: String?, value: Int): SharedPreferences.Editor {
                if (key != null) pending[key] = value
                return this
            }

            override fun putLong(key: String?, value: Long): SharedPreferences.Editor {
                if (key != null) pending[key] = value
                return this
            }

            override fun putFloat(key: String?, value: Float): SharedPreferences.Editor {
                if (key != null) pending[key] = value
                return this
            }

            override fun putBoolean(key: String?, value: Boolean): SharedPreferences.Editor {
                if (key != null) pending[key] = value
                return this
            }

            override fun remove(key: String?): SharedPreferences.Editor {
                if (key != null) pending[key] = null
                return this
            }

            override fun clear(): SharedPreferences.Editor {
                clearAll = true
                return this
            }

            override fun commit(): Boolean {
                apply()
                return true
            }

            override fun apply() {
                if (clearAll) {
                    data.clear()
                }
                for ((k, v) in pending) {
                    if (v == null) data.remove(k) else data[k] = v
                }
            }
        }
    }
}
