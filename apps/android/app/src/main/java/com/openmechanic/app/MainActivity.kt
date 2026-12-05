package com.openmechanic.app

import android.Manifest
import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.SharedPreferences
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.net.http.SslError
import android.os.Build
import android.os.Bundle
import android.os.Message
import android.provider.MediaStore
import android.text.InputType
import android.text.TextUtils
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.webkit.PermissionRequest
import android.webkit.SslErrorHandler
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

class MainActivity : AppCompatActivity() {

    private companion object {
        const val HEALTH_TIMEOUT_MS = 4000
        const val STATE_WIZARD_VISIBLE = "wizard_visible"
        const val STATE_WIZARD_STEP = "wizard_step"
        const val STATE_DRAFT_DEVICE_MODE = "draft_device_mode"
        const val STATE_DRAFT_SERVER_URL = "draft_server_url"
        const val STATE_DRAFT_HEALTH_VERIFIED = "draft_health_verified"
    }

    private lateinit var rootLayout: LinearLayout
    private lateinit var serverSubtitleView: TextView
    private lateinit var webView: WebView
    private lateinit var errorOverlay: LinearLayout
    private lateinit var errorDetailView: TextView

    // 3-step Device Setup Wizard views
    private lateinit var setupOverlay: ScrollView
    private lateinit var wizardStepPill: TextView
    private lateinit var wizardCancelBtn: Button

    private lateinit var step1Container: LinearLayout
    private lateinit var modeStaffCard: LinearLayout
    private lateinit var modeStaffBadge: TextView
    private lateinit var modeDriverCard: LinearLayout
    private lateinit var modeDriverBadge: TextView

    private lateinit var step2Container: LinearLayout
    private lateinit var wizardUrlInput: EditText
    private lateinit var step2StatusBanner: TextView
    private lateinit var step2TestBtn: Button
    private lateinit var step2ContinueAnywayBtn: Button
    private lateinit var step2BackBtn: Button

    private lateinit var step3Container: LinearLayout
    private lateinit var step3DescView: TextView
    private lateinit var step3SummaryView: TextView
    private lateinit var step3CameraBadge: TextView
    private lateinit var step3AllowCameraBtn: Button
    private lateinit var step3LaunchBtn: Button
    private lateinit var step3BackBtn: Button

    private var activeSetupCompleted: Boolean = false
    private var activeSetupVersion: Int = 0
    private var activeDeviceMode: DeviceSetupMode = DeviceSetupMode.SHOP_STAFF_BAY
    private var activeServerUrl: String = DeviceSetupState.FALLBACK_SERVER_URL

    private var wizardVisible: Boolean = false
    private var wizardStep: Int = DeviceSetupState.MIN_STEP
    private var draftDeviceMode: DeviceSetupMode = DeviceSetupMode.SHOP_STAFF_BAY
    private var draftServerUrl: String = DeviceSetupState.FALLBACK_SERVER_URL
    private var draftHealthVerified: Boolean = false
    private var probeGeneration: Int = 0

    private val probeExecutor = Executors.newSingleThreadExecutor()

    private var pendingWebPermissionRequest: PermissionRequest? = null
    private var pendingFilePathCallback: ValueCallback<Array<Uri>>? = null
    private var pendingFileChooserParams: WebChromeClient.FileChooserParams? = null
    private var pendingCameraUri: Uri? = null

    @Volatile
    private var lastCommittedWebUrl: String? = null
    private var bluetoothPermissionRequestInFlight: Boolean = false
    private lateinit var androidObdBridge: AndroidObdBridge

    private val backCallback = object : OnBackPressedCallback(true) {
        override fun handleOnBackPressed() {
            if (wizardVisible) {
                if (wizardStep > DeviceSetupState.MIN_STEP) {
                    if (wizardStep == 2) {
                        syncDraftUrlFromInput()
                        probeGeneration++
                    }
                    wizardStep = DeviceSetupState.previousStep(wizardStep)
                    renderWizardStep()
                    return
                }
                if (activeSetupCompleted) {
                    closeSetupWizard()
                    return
                }
            }

            if (::webView.isInitialized && webView.canGoBack()) {
                hideErrorOverlay()
                webView.goBack()
            } else {
                isEnabled = false
                onBackPressedDispatcher.onBackPressed()
            }
        }
    }

    private val setupCameraPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { _ ->
        if (wizardVisible && wizardStep == 3) {
            renderWizardStep()
        }
    }

    private val webCameraPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { granted ->
        val req = pendingWebPermissionRequest
        pendingWebPermissionRequest = null
        if (req == null) return@registerForActivityResult

        val originAllowed = ServerUrlValidator.classifyNavigation(
            req.origin?.toString(),
            activeServerUrl,
        ) == NavigationDecision.IN_APP

        if (granted && originAllowed && req.resources.contains(PermissionRequest.RESOURCE_VIDEO_CAPTURE)) {
            req.grant(arrayOf(PermissionRequest.RESOURCE_VIDEO_CAPTURE))
        } else {
            req.deny()
        }
    }

    private val fileChooserCameraPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { granted ->
        val params = pendingFileChooserParams
        pendingFileChooserParams = null
        launchChooserIntent(params, includeCamera = granted)
    }

    private val bluetoothPermissionsLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions(),
    ) { results ->
        bluetoothPermissionRequestInFlight = false
        val connectGranted = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            results[Manifest.permission.BLUETOOTH_CONNECT] == true || hasBluetoothConnectPermission()
        } else {
            true
        }
        val scanGranted = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            results[Manifest.permission.BLUETOOTH_SCAN] == true || hasBluetoothScanPermission()
        } else {
            true
        }
        if (::androidObdBridge.isInitialized) {
            androidObdBridge.onBluetoothPermissionResult(connectGranted, scanGranted)
        }
    }

    private val fileChooserLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult(),
    ) { result ->
        val callback = pendingFilePathCallback
        val cameraUri = pendingCameraUri
        pendingFilePathCallback = null
        pendingCameraUri = null

        if (callback == null) return@registerForActivityResult

        if (result.resultCode != RESULT_OK) {
            callback.onReceiveValue(null)
            return@registerForActivityResult
        }

        val data = result.data
        val uris = mutableListOf<Uri>()
        val clipData = data?.clipData
        if (clipData != null && clipData.itemCount > 0) {
            for (i in 0 until clipData.itemCount) {
                clipData.getItemAt(i)?.uri?.let { uris.add(it) }
            }
        } else if (data?.data != null) {
            data.data?.let { uris.add(it) }
        } else if (cameraUri != null) {
            uris.add(cameraUri)
        }

        callback.onReceiveValue(if (uris.isNotEmpty()) uris.toTypedArray() else null)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)

        val snapshot = DeviceSetupState.loadSnapshot(prefs(), BuildConfig.DEFAULT_SERVER_URL)
        activeSetupCompleted = snapshot.setupCompleted
        activeSetupVersion = snapshot.setupVersion
        activeDeviceMode = snapshot.deviceMode
        activeServerUrl = snapshot.serverUrl

        buildContentView()
        applyEdgeToEdgeInsets()
        configureWebView()
        onBackPressedDispatcher.addCallback(this, backCallback)

        if (savedInstanceState != null) {
            webView.restoreState(savedInstanceState)
            wizardVisible = savedInstanceState.getBoolean(STATE_WIZARD_VISIBLE, false)
            wizardStep = DeviceSetupState.clampWizardStep(
                savedInstanceState.getInt(STATE_WIZARD_STEP, DeviceSetupState.MIN_STEP),
            )
            draftDeviceMode = DeviceSetupState.parseDeviceSetupMode(
                savedInstanceState.getString(STATE_DRAFT_DEVICE_MODE),
            )
            draftServerUrl = savedInstanceState.getString(STATE_DRAFT_SERVER_URL) ?: activeServerUrl
            draftHealthVerified = savedInstanceState.getBoolean(STATE_DRAFT_HEALTH_VERIFIED, false)

            if (wizardVisible) {
                showWizardOverlay()
            } else {
                setupOverlay.visibility = View.GONE
                if (webView.url.isNullOrBlank()) {
                    loadActiveServer()
                }
            }
        } else if (DeviceSetupState.shouldShowWizardOnLaunch(activeSetupCompleted, activeSetupVersion)) {
            openSetupWizard(startStep = DeviceSetupState.MIN_STEP)
        } else {
            setupOverlay.visibility = View.GONE
            loadActiveServer()
        }
    }

    override fun onResume() {
        super.onResume()
        backCallback.isEnabled = true
        if (wizardVisible && wizardStep == 3) {
            renderWizardStep()
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        if (::webView.isInitialized) {
            webView.saveState(outState)
        }
        if (wizardVisible && wizardStep == 2 && ::wizardUrlInput.isInitialized) {
            draftServerUrl = wizardUrlInput.text?.toString() ?: draftServerUrl
        }
        outState.putBoolean(STATE_WIZARD_VISIBLE, wizardVisible)
        outState.putInt(STATE_WIZARD_STEP, wizardStep)
        outState.putString(STATE_DRAFT_DEVICE_MODE, draftDeviceMode.storageValue)
        outState.putString(STATE_DRAFT_SERVER_URL, draftServerUrl)
        outState.putBoolean(STATE_DRAFT_HEALTH_VERIFIED, draftHealthVerified)
    }

    override fun onDestroy() {
        pendingFilePathCallback?.onReceiveValue(null)
        pendingFilePathCallback = null
        pendingFileChooserParams = null
        pendingWebPermissionRequest?.deny()
        pendingWebPermissionRequest = null
        probeExecutor.shutdownNow()
        if (::androidObdBridge.isInitialized) {
            androidObdBridge.shutdown()
        }
        if (::webView.isInitialized) {
            webView.removeJavascriptInterface("AndroidObdBridge")
            webView.removeJavascriptInterface("OpenMechanicObdBridge")
            webView.stopLoading()
            webView.destroy()
        }
        super.onDestroy()
    }

    private fun prefs(): SharedPreferences {
        return getSharedPreferences(DeviceSetupState.PREFS_NAME, MODE_PRIVATE)
    }

    private fun saveServerUrlOnly(normalizedUrl: String) {
        DeviceSetupState.saveServerUrl(prefs(), normalizedUrl)
        activeServerUrl = normalizedUrl
        updateServerSubtitle()
    }

    private fun buildContentView() {
        val primaryColor = ContextCompat.getColor(this, R.color.om_primary)
        val surfaceColor = ContextCompat.getColor(this, R.color.om_surface)
        val textPrimary = ContextCompat.getColor(this, R.color.om_text_primary)
        val textSecondary = ContextCompat.getColor(this, R.color.om_text_secondary)

        rootLayout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(primaryColor)
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )
        }

        val headerBar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setBackgroundColor(primaryColor)
            setPadding(dp(12), dp(2), dp(8), dp(2))
            minimumHeight = dp(44)
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            )
        }

        val titleStack = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        }

        val titleView = TextView(this).apply {
            text = getString(R.string.app_name)
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
            setTypeface(typeface, Typeface.BOLD)
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
        }

        serverSubtitleView = TextView(this).apply {
            setTextColor(Color.parseColor("#DBEAFE"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 11f)
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
        }
        updateServerSubtitle()

        titleStack.addView(titleView)
        titleStack.addView(serverSubtitleView)

        val reloadButton = createHeaderButton(
            label = getString(R.string.header_reload_label),
            contentDesc = getString(R.string.header_reload_desc),
        ) {
            if (wizardVisible) return@createHeaderButton
            hideErrorOverlay()
            if (webView.url.isNullOrBlank()) {
                loadActiveServer()
            } else {
                webView.reload()
            }
        }

        val settingsButton = createHeaderButton(
            label = getString(R.string.header_setup_label),
            contentDesc = getString(R.string.header_settings_desc),
        ) {
            openSetupWizard(startStep = DeviceSetupState.MIN_STEP)
        }

        headerBar.addView(titleStack)
        headerBar.addView(reloadButton)
        headerBar.addView(settingsButton)

        val contentFrame = FrameLayout(this).apply {
            setBackgroundColor(surfaceColor)
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                0,
                1f,
            )
        }

        webView = WebView(this).apply {
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )
        }

        errorOverlay = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setBackgroundColor(surfaceColor)
            setPadding(dp(24), dp(24), dp(24), dp(24))
            visibility = View.GONE
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )
        }

        val errorTitle = TextView(this).apply {
            text = getString(R.string.error_title)
            setTextColor(textPrimary)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 20f)
            setTypeface(typeface, Typeface.BOLD)
            gravity = Gravity.CENTER
        }

        errorDetailView = TextView(this).apply {
            setTextColor(textSecondary)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
            gravity = Gravity.CENTER
            setPadding(0, dp(10), 0, dp(20))
        }

        val retryBtn = Button(this).apply {
            text = getString(R.string.error_retry)
            isAllCaps = false
            setTextColor(Color.WHITE)
            background = roundedDrawable(primaryColor, dp(8).toFloat())
            minimumHeight = dp(48)
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            ).apply {
                bottomMargin = dp(10)
            }
            setOnClickListener {
                hideErrorOverlay()
                loadActiveServer()
            }
        }

        val openSettingsBtn = Button(this).apply {
            text = getString(R.string.error_open_settings)
            isAllCaps = false
            setTextColor(textPrimary)
            background = roundedDrawable(
                ContextCompat.getColor(this@MainActivity, R.color.om_surface_alt),
                dp(8).toFloat(),
                strokeColor = ContextCompat.getColor(this@MainActivity, R.color.om_border),
            )
            minimumHeight = dp(48)
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            )
            setOnClickListener {
                showServerSettingsDialog()
            }
        }

        errorOverlay.addView(errorTitle)
        errorOverlay.addView(errorDetailView)
        errorOverlay.addView(retryBtn)
        errorOverlay.addView(openSettingsBtn)

        setupOverlay = buildSetupOverlay()

        contentFrame.addView(webView)
        contentFrame.addView(errorOverlay)
        contentFrame.addView(setupOverlay)

        rootLayout.addView(headerBar)
        rootLayout.addView(contentFrame)

        setContentView(rootLayout)
    }

    private fun buildSetupOverlay(): ScrollView {
        val primaryColor = ContextCompat.getColor(this, R.color.om_primary)
        val primarySoft = ContextCompat.getColor(this, R.color.om_primary_soft)
        val surfaceColor = ContextCompat.getColor(this, R.color.om_surface)
        val surfaceAlt = ContextCompat.getColor(this, R.color.om_surface_alt)
        val textPrimary = ContextCompat.getColor(this, R.color.om_text_primary)
        val textSecondary = ContextCompat.getColor(this, R.color.om_text_secondary)
        val borderColor = ContextCompat.getColor(this, R.color.om_border)

        val scrollView = ScrollView(this).apply {
            isFillViewport = true
            setBackgroundColor(surfaceColor)
            visibility = View.GONE
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )
        }

        val container = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(20), dp(20), dp(20), dp(24))
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            )
        }

        // Wizard top bar (title + step badge + optional Cancel)
        val topRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            ).apply {
                bottomMargin = dp(16)
            }
        }

        val topLeft = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        }

        val wizardTitle = TextView(this).apply {
            text = getString(R.string.setup_wizard_title)
            setTextColor(textPrimary)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 20f)
            setTypeface(typeface, Typeface.BOLD)
        }

        wizardStepPill = TextView(this).apply {
            setTextColor(primaryColor)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            setTypeface(typeface, Typeface.BOLD)
            background = roundedDrawable(primarySoft, dp(999).toFloat(), strokeColor = primaryColor)
            setPadding(dp(10), dp(4), dp(10), dp(4))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            ).apply {
                topMargin = dp(6)
            }
        }

        topLeft.addView(wizardTitle)
        topLeft.addView(wizardStepPill)

        wizardCancelBtn = Button(this).apply {
            text = getString(R.string.setup_cancel)
            isAllCaps = false
            setTextColor(textPrimary)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
            background = roundedDrawable(surfaceAlt, dp(8).toFloat(), strokeColor = borderColor)
            minHeight = dp(44)
            minimumHeight = dp(44)
            setPadding(dp(14), dp(6), dp(14), dp(6))
            setOnClickListener { closeSetupWizard() }
        }

        topRow.addView(topLeft)
        topRow.addView(wizardCancelBtn)
        container.addView(topRow)

        // ====================================================================
        // Step 1: Device Mode Selection
        // ====================================================================
        step1Container = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            )
        }

        val step1Title = TextView(this).apply {
            text = getString(R.string.setup_step1_title)
            setTextColor(textPrimary)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 18f)
            setTypeface(typeface, Typeface.BOLD)
        }

        val step1Subtitle = TextView(this).apply {
            text = getString(R.string.setup_step1_subtitle)
            setTextColor(textSecondary)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
            setPadding(0, dp(6), 0, dp(16))
        }

        val staffPair = createModeOptionCard(
            title = getString(R.string.setup_mode_staff_title),
            subtitle = getString(R.string.setup_mode_staff_subtitle),
        ) {
            draftDeviceMode = DeviceSetupMode.SHOP_STAFF_BAY
            renderWizardStep()
        }
        modeStaffCard = staffPair.first
        modeStaffBadge = staffPair.second

        val driverPair = createModeOptionCard(
            title = getString(R.string.setup_mode_driver_title),
            subtitle = getString(R.string.setup_mode_driver_subtitle),
        ) {
            draftDeviceMode = DeviceSetupMode.DRIVER_COMPANION
            renderWizardStep()
        }
        modeDriverCard = driverPair.first
        modeDriverBadge = driverPair.second

        val step1ContinueBtn = createPrimaryWizardButton(getString(R.string.setup_continue)) {
            wizardStep = DeviceSetupState.nextStep(1)
            renderWizardStep()
        }

        step1Container.addView(step1Title)
        step1Container.addView(step1Subtitle)
        step1Container.addView(modeStaffCard)
        step1Container.addView(modeDriverCard)
        step1Container.addView(step1ContinueBtn)

        // ====================================================================
        // Step 2: Shop Server URL & Live /api/v1/health Probe
        // ====================================================================
        step2Container = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            visibility = View.GONE
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            )
        }

        val step2Title = TextView(this).apply {
            text = getString(R.string.setup_step2_title)
            setTextColor(textPrimary)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 18f)
            setTypeface(typeface, Typeface.BOLD)
        }

        val step2Subtitle = TextView(this).apply {
            text = getString(R.string.setup_step2_subtitle)
            setTextColor(textSecondary)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
            setPadding(0, dp(6), 0, dp(14))
        }

        wizardUrlInput = EditText(this).apply {
            hint = getString(R.string.settings_url_hint)
            setTextColor(textPrimary)
            setHintTextColor(textSecondary)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            setSingleLine(true)
            minimumHeight = dp(48)
            background = roundedDrawable(surfaceAlt, dp(8).toFloat(), strokeColor = borderColor)
            setPadding(dp(12), dp(10), dp(12), dp(10))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            ).apply {
                bottomMargin = dp(10)
            }
        }

        val useDefaultBtn = Button(this).apply {
            text = getString(R.string.setup_use_default_url)
            isAllCaps = false
            setTextColor(primaryColor)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
            setTypeface(typeface, Typeface.BOLD)
            background = roundedDrawable(primarySoft, dp(8).toFloat(), strokeColor = primaryColor)
            minimumHeight = dp(44)
            setPadding(dp(12), dp(6), dp(12), dp(6))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            ).apply {
                bottomMargin = dp(12)
            }
            setOnClickListener {
                val defaultUrl = DeviceSetupState.resolveDefaultServerUrl(BuildConfig.DEFAULT_SERVER_URL)
                wizardUrlInput.setText(defaultUrl)
                wizardUrlInput.setSelection(defaultUrl.length)
                draftServerUrl = defaultUrl
                draftHealthVerified = false
                step2ContinueAnywayBtn.visibility = View.GONE
                setBannerMessage(
                    step2StatusBanner,
                    "Default URL filled ($defaultUrl). Tap Test Connection & Continue.",
                    BannerTone.NEUTRAL,
                )
            }
        }

        step2StatusBanner = TextView(this).apply {
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
            setPadding(dp(12), dp(10), dp(12), dp(10))
            visibility = View.GONE
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            ).apply {
                bottomMargin = dp(12)
            }
        }

        step2TestBtn = createPrimaryWizardButton(getString(R.string.setup_test_connection)) {
            runStep2ConnectionProbe()
        }

        step2ContinueAnywayBtn = createSecondaryWizardButton(getString(R.string.setup_continue_offline)) {
            val normalized = DeviceSetupState.normalizeLanServerUrl(wizardUrlInput.text?.toString())
            if (normalized == null) {
                setBannerMessage(
                    step2StatusBanner,
                    getString(R.string.setup_url_invalid),
                    BannerTone.ERROR,
                )
                return@createSecondaryWizardButton
            }
            draftServerUrl = normalized
            draftHealthVerified = false
            wizardStep = DeviceSetupState.nextStep(2, normalized, healthVerifiedOrBypassed = true)
            renderWizardStep()
        }.apply {
            visibility = View.GONE
        }

        step2BackBtn = createSecondaryWizardButton(getString(R.string.setup_back)) {
            syncDraftUrlFromInput()
            probeGeneration++
            wizardStep = DeviceSetupState.previousStep(2)
            renderWizardStep()
        }

        step2Container.addView(step2Title)
        step2Container.addView(step2Subtitle)
        step2Container.addView(wizardUrlInput)
        step2Container.addView(useDefaultBtn)
        step2Container.addView(step2StatusBanner)
        step2Container.addView(step2TestBtn)
        step2Container.addView(step2ContinueAnywayBtn)
        step2Container.addView(step2BackBtn)

        // ====================================================================
        // Step 3: Camera Permission & Launch
        // ====================================================================
        step3Container = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            visibility = View.GONE
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            )
        }

        val step3Title = TextView(this).apply {
            text = getString(R.string.setup_step3_title)
            setTextColor(textPrimary)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 18f)
            setTypeface(typeface, Typeface.BOLD)
        }

        step3DescView = TextView(this).apply {
            setTextColor(textSecondary)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
            setPadding(0, dp(6), 0, dp(14))
        }

        step3SummaryView = TextView(this).apply {
            setTextColor(textPrimary)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
            background = roundedDrawable(surfaceAlt, dp(10).toFloat(), strokeColor = borderColor)
            setPadding(dp(14), dp(12), dp(14), dp(12))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            ).apply {
                bottomMargin = dp(12)
            }
        }

        step3CameraBadge = TextView(this).apply {
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
            setTypeface(typeface, Typeface.BOLD)
            setPadding(dp(14), dp(10), dp(14), dp(10))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            ).apply {
                bottomMargin = dp(14)
            }
        }

        step3AllowCameraBtn = createSecondaryWizardButton(getString(R.string.setup_grant_camera)) {
            setupCameraPermissionLauncher.launch(Manifest.permission.CAMERA)
        }

        step3LaunchBtn = createPrimaryWizardButton(getString(R.string.setup_launch)) {
            completeSetupAndLaunch()
        }

        step3BackBtn = createSecondaryWizardButton(getString(R.string.setup_back)) {
            wizardStep = DeviceSetupState.previousStep(3)
            renderWizardStep()
        }

        step3Container.addView(step3Title)
        step3Container.addView(step3DescView)
        step3Container.addView(step3SummaryView)
        step3Container.addView(step3CameraBadge)
        step3Container.addView(step3AllowCameraBtn)
        step3Container.addView(step3LaunchBtn)
        step3Container.addView(step3BackBtn)

        container.addView(step1Container)
        container.addView(step2Container)
        container.addView(step3Container)
        scrollView.addView(container)

        return scrollView
    }

    private fun createModeOptionCard(
        title: String,
        subtitle: String,
        onClick: () -> Unit,
    ): Pair<LinearLayout, TextView> {
        val textPrimary = ContextCompat.getColor(this, R.color.om_text_primary)
        val textSecondary = ContextCompat.getColor(this, R.color.om_text_secondary)

        val card = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            minimumHeight = dp(64)
            setPadding(dp(14), dp(14), dp(14), dp(14))
            isClickable = true
            isFocusable = true
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            ).apply {
                bottomMargin = dp(12)
            }
            setOnClickListener { onClick() }
        }

        val headerRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            )
        }

        val titleView = TextView(this).apply {
            text = title
            setTextColor(textPrimary)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
            setTypeface(typeface, Typeface.BOLD)
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        }

        val badgeView = TextView(this).apply {
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            setTypeface(typeface, Typeface.BOLD)
            setPadding(dp(8), dp(2), dp(8), dp(2))
        }

        val subtitleView = TextView(this).apply {
            text = subtitle
            setTextColor(textSecondary)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
            setPadding(0, dp(4), 0, 0)
        }

        headerRow.addView(titleView)
        headerRow.addView(badgeView)
        card.addView(headerRow)
        card.addView(subtitleView)
        return card to badgeView
    }

    private fun createPrimaryWizardButton(label: String, onClick: () -> Unit): Button {
        val primaryColor = ContextCompat.getColor(this, R.color.om_primary)
        return Button(this).apply {
            text = label
            isAllCaps = false
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
            setTypeface(typeface, Typeface.BOLD)
            background = roundedDrawable(primaryColor, dp(8).toFloat())
            minimumHeight = dp(48)
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            ).apply {
                topMargin = dp(4)
                bottomMargin = dp(10)
            }
            setOnClickListener { onClick() }
        }
    }

    private fun createSecondaryWizardButton(label: String, onClick: () -> Unit): Button {
        val textPrimary = ContextCompat.getColor(this, R.color.om_text_primary)
        val surfaceAlt = ContextCompat.getColor(this, R.color.om_surface_alt)
        val borderColor = ContextCompat.getColor(this, R.color.om_border)
        return Button(this).apply {
            text = label
            isAllCaps = false
            setTextColor(textPrimary)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
            setTypeface(typeface, Typeface.BOLD)
            background = roundedDrawable(surfaceAlt, dp(8).toFloat(), strokeColor = borderColor)
            minimumHeight = dp(48)
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            ).apply {
                bottomMargin = dp(10)
            }
            setOnClickListener { onClick() }
        }
    }

    private fun openSetupWizard(startStep: Int) {
        draftDeviceMode = activeDeviceMode
        draftServerUrl = activeServerUrl
        draftHealthVerified = false
        probeGeneration++
        wizardStep = DeviceSetupState.clampWizardStep(startStep)
        wizardVisible = true
        showWizardOverlay()
    }

    private fun showWizardOverlay() {
        setupOverlay.visibility = View.VISIBLE
        renderWizardStep()
    }

    private fun closeSetupWizard() {
        probeGeneration++
        wizardVisible = false
        setupOverlay.visibility = View.GONE
        if (webView.url.isNullOrBlank()) {
            loadActiveServer()
        }
    }

    private fun renderWizardStep() {
        wizardStepPill.text = getString(
            R.string.setup_step_progress,
            wizardStep,
            DeviceSetupState.MAX_STEP,
        )
        wizardCancelBtn.visibility = if (activeSetupCompleted) View.VISIBLE else View.GONE

        step1Container.visibility = if (wizardStep == 1) View.VISIBLE else View.GONE
        step2Container.visibility = if (wizardStep == 2) View.VISIBLE else View.GONE
        step3Container.visibility = if (wizardStep == 3) View.VISIBLE else View.GONE

        when (DeviceSetupStep.fromStepNumber(wizardStep)) {
            DeviceSetupStep.DEVICE_MODE -> renderStep1()
            DeviceSetupStep.SERVER_URL -> renderStep2()
            DeviceSetupStep.CAMERA_PERMISSION -> renderStep3()
        }
    }

    private fun renderStep1() {
        val primaryColor = ContextCompat.getColor(this, R.color.om_primary)
        val primarySoft = ContextCompat.getColor(this, R.color.om_primary_soft)
        val surfaceColor = ContextCompat.getColor(this, R.color.om_surface)
        val borderColor = ContextCompat.getColor(this, R.color.om_border)
        val textSecondary = ContextCompat.getColor(this, R.color.om_text_secondary)

        val staffSelected = draftDeviceMode == DeviceSetupMode.SHOP_STAFF_BAY
        modeStaffCard.background = if (staffSelected) {
            roundedDrawable(primarySoft, dp(10).toFloat(), strokeColor = primaryColor, strokeWidthDp = 2)
        } else {
            roundedDrawable(surfaceColor, dp(10).toFloat(), strokeColor = borderColor, strokeWidthDp = 1)
        }
        modeStaffBadge.text = if (staffSelected) "Selected" else "Select"
        modeStaffBadge.setTextColor(if (staffSelected) primaryColor else textSecondary)

        val driverSelected = draftDeviceMode == DeviceSetupMode.DRIVER_COMPANION
        modeDriverCard.background = if (driverSelected) {
            roundedDrawable(primarySoft, dp(10).toFloat(), strokeColor = primaryColor, strokeWidthDp = 2)
        } else {
            roundedDrawable(surfaceColor, dp(10).toFloat(), strokeColor = borderColor, strokeWidthDp = 1)
        }
        modeDriverBadge.text = if (driverSelected) "Selected" else "Select"
        modeDriverBadge.setTextColor(if (driverSelected) primaryColor else textSecondary)
    }

    private fun renderStep2() {
        if (wizardUrlInput.text?.toString() != draftServerUrl) {
            wizardUrlInput.setText(draftServerUrl)
            wizardUrlInput.setSelection(draftServerUrl.length)
        }
        step2TestBtn.isEnabled = true
        if (draftHealthVerified) {
            setBannerMessage(
                step2StatusBanner,
                getString(R.string.setup_probe_ok, draftServerUrl),
                BannerTone.PASS,
            )
            step2ContinueAnywayBtn.visibility = View.GONE
        } else {
            step2StatusBanner.visibility = View.GONE
        }
    }

    private fun renderStep3() {
        step3DescView.text = if (draftDeviceMode == DeviceSetupMode.SHOP_STAFF_BAY) {
            getString(R.string.setup_step3_staff_desc)
        } else {
            getString(R.string.setup_step3_driver_desc)
        }

        val normalizedUrl = DeviceSetupState.normalizeLanServerUrl(draftServerUrl) ?: activeServerUrl
        val healthLabel = if (draftHealthVerified) "Verified (/api/v1/health OK)" else "Saved (unverified)"
        val launchTarget = DeviceSetupState.buildLaunchUrl(normalizedUrl, draftDeviceMode) ?: normalizedUrl
        step3SummaryView.text = buildString {
            append("Mode: ${draftDeviceMode.title}\n")
            append("Server: $normalizedUrl ($healthLabel)\n")
            append("Launch URL: $launchTarget")
        }

        val granted = hasCameraPermission()
        if (granted) {
            step3CameraBadge.text = getString(R.string.setup_camera_granted)
            step3CameraBadge.setTextColor(ContextCompat.getColor(this, R.color.om_pass_fg))
            step3CameraBadge.background = roundedDrawable(
                ContextCompat.getColor(this, R.color.om_pass_bg),
                dp(8).toFloat(),
                strokeColor = ContextCompat.getColor(this, R.color.om_pass_border),
            )
            step3AllowCameraBtn.visibility = View.GONE
            step3LaunchBtn.text = getString(R.string.setup_launch)
        } else {
            step3CameraBadge.text = getString(R.string.setup_camera_not_granted)
            step3CameraBadge.setTextColor(ContextCompat.getColor(this, R.color.om_warn_fg))
            step3CameraBadge.background = roundedDrawable(
                ContextCompat.getColor(this, R.color.om_warn_bg),
                dp(8).toFloat(),
                strokeColor = ContextCompat.getColor(this, R.color.om_warn_border),
            )
            step3AllowCameraBtn.visibility = View.VISIBLE
            step3LaunchBtn.text = getString(R.string.setup_skip_and_launch)
        }
    }

    private fun syncDraftUrlFromInput() {
        val raw = wizardUrlInput.text?.toString()
        val normalized = DeviceSetupState.normalizeLanServerUrl(raw)
        if (normalized != null) {
            if (normalized != draftServerUrl) {
                draftHealthVerified = false
            }
            draftServerUrl = normalized
        } else if (!raw.isNullOrBlank()) {
            draftServerUrl = raw.trim()
            draftHealthVerified = false
        }
    }

    private fun runStep2ConnectionProbe() {
        val normalized = DeviceSetupState.normalizeLanServerUrl(wizardUrlInput.text?.toString())
        if (normalized == null) {
            setBannerMessage(
                step2StatusBanner,
                getString(R.string.setup_url_invalid),
                BannerTone.ERROR,
            )
            return
        }

        val healthUrl = DeviceSetupState.buildHealthCheckUrl(normalized)
        if (healthUrl == null) {
            setBannerMessage(
                step2StatusBanner,
                getString(R.string.setup_url_invalid),
                BannerTone.ERROR,
            )
            return
        }

        draftServerUrl = normalized
        step2TestBtn.isEnabled = false
        step2ContinueAnywayBtn.visibility = View.GONE
        setBannerMessage(
            step2StatusBanner,
            getString(R.string.setup_probe_checking, normalized),
            BannerTone.NEUTRAL,
        )

        val generation = ++probeGeneration
        probeExecutor.execute {
            val result = probeHealth(normalized)
            runOnUiThread {
                if (isFinishing || isDestroyed || generation != probeGeneration) return@runOnUiThread
                step2TestBtn.isEnabled = true
                if (result == null) {
                    draftServerUrl = normalized
                    draftHealthVerified = true
                    setBannerMessage(
                        step2StatusBanner,
                        getString(R.string.setup_probe_ok, normalized),
                        BannerTone.PASS,
                    )
                    wizardStep = DeviceSetupState.nextStep(2, normalized, healthVerifiedOrBypassed = true)
                    renderWizardStep()
                } else {
                    draftHealthVerified = false
                    setBannerMessage(
                        step2StatusBanner,
                        getString(R.string.setup_probe_failed, result),
                        BannerTone.ERROR,
                    )
                    step2ContinueAnywayBtn.visibility = View.VISIBLE
                }
            }
        }
    }

    private fun completeSetupAndLaunch() {
        val saved = DeviceSetupState.saveCompletedSetup(
            prefs(),
            draftDeviceMode,
            draftServerUrl,
        ) ?: return

        activeSetupCompleted = saved.setupCompleted
        activeSetupVersion = saved.setupVersion
        activeDeviceMode = saved.deviceMode
        activeServerUrl = saved.serverUrl

        updateServerSubtitle()
        wizardVisible = false
        setupOverlay.visibility = View.GONE
        hideErrorOverlay()
        loadActiveServer()
    }

    private enum class BannerTone {
        NEUTRAL,
        PASS,
        ERROR,
    }

    private fun setBannerMessage(view: TextView, message: String, tone: BannerTone) {
        view.text = message
        view.visibility = View.VISIBLE
        when (tone) {
            BannerTone.NEUTRAL -> {
                view.setTextColor(ContextCompat.getColor(this, R.color.om_text_secondary))
                view.background = roundedDrawable(
                    ContextCompat.getColor(this, R.color.om_surface_alt),
                    dp(8).toFloat(),
                    strokeColor = ContextCompat.getColor(this, R.color.om_border),
                )
            }
            BannerTone.PASS -> {
                view.setTextColor(ContextCompat.getColor(this, R.color.om_pass_fg))
                view.background = roundedDrawable(
                    ContextCompat.getColor(this, R.color.om_pass_bg),
                    dp(8).toFloat(),
                    strokeColor = ContextCompat.getColor(this, R.color.om_pass_border),
                )
            }
            BannerTone.ERROR -> {
                view.setTextColor(ContextCompat.getColor(this, R.color.om_error_fg))
                view.background = roundedDrawable(
                    ContextCompat.getColor(this, R.color.om_error_bg),
                    dp(8).toFloat(),
                    strokeColor = ContextCompat.getColor(this, R.color.om_error_border),
                )
            }
        }
    }

    private fun createHeaderButton(
        label: String,
        contentDesc: String,
        onClick: () -> Unit,
    ): Button {
        return Button(this).apply {
            text = label
            contentDescription = contentDesc
            isAllCaps = false
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            setTypeface(typeface, Typeface.BOLD)
            background = roundedDrawable(Color.parseColor("#1E40AF"), dp(8).toFloat())
            minWidth = dp(44)
            minimumWidth = dp(44)
            minHeight = dp(44)
            minimumHeight = dp(44)
            setPadding(dp(12), dp(6), dp(12), dp(6))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            ).apply {
                marginStart = dp(8)
            }
            setOnClickListener { onClick() }
        }
    }

    private fun applyEdgeToEdgeInsets() {
        ViewCompat.setOnApplyWindowInsetsListener(rootLayout) { view, windowInsets ->
            val insets = windowInsets.getInsets(
                WindowInsetsCompat.Type.systemBars()
                    or WindowInsetsCompat.Type.displayCutout()
                    or WindowInsetsCompat.Type.ime(),
            )
            view.setPadding(insets.left, insets.top, insets.right, insets.bottom)
            WindowInsetsCompat.CONSUMED
        }
        val controller = WindowInsetsControllerCompat(window, rootLayout)
        controller.isAppearanceLightStatusBars = false
        controller.isAppearanceLightNavigationBars = false
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun configureWebView() {
        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            @Suppress("DEPRECATION")
            databaseEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            @Suppress("DEPRECATION")
            allowFileAccessFromFileURLs = false
            @Suppress("DEPRECATION")
            allowUniversalAccessFromFileURLs = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            setSupportMultipleWindows(true)
            javaScriptCanOpenWindowsAutomatically = true
            mediaPlaybackRequiresUserGesture = false
            useWideViewPort = true
            loadWithOverviewMode = true
        }

        androidObdBridge = AndroidObdBridge(
            context = this,
            webView = webView,
            activeServerUrlProvider = { activeServerUrl },
            activeDeviceModeProvider = { activeDeviceMode },
            lastCommittedUrlProvider = { lastCommittedWebUrl },
            onRequestBluetoothPermissions = { requestBluetoothPermissionsIfNeeded() },
        )
        webView.addJavascriptInterface(androidObdBridge, "AndroidObdBridge")
        webView.addJavascriptInterface(androidObdBridge, "OpenMechanicObdBridge")

        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                return handleNavigationUrl(request.url?.toString())
            }

            override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
                super.onPageStarted(view, url, favicon)
                lastCommittedWebUrl = url
            }

            override fun doUpdateVisitedHistory(view: WebView, url: String?, isReload: Boolean) {
                super.doUpdateVisitedHistory(view, url, isReload)
                lastCommittedWebUrl = url
            }

            override fun onPageFinished(view: WebView, url: String?) {
                super.onPageFinished(view, url)
                lastCommittedWebUrl = url
                if (url != null && url != "about:blank") {
                    hideErrorOverlay()
                }
            }

            override fun onReceivedError(
                view: WebView,
                request: WebResourceRequest,
                error: WebResourceError,
            ) {
                super.onReceivedError(view, request, error)
                if (request.isForMainFrame) {
                    val configuredDefault = DeviceSetupState.normalizeLanServerUrl(BuildConfig.DEFAULT_SERVER_URL)
                    val usingConfiguredDefault = DeviceSetupState.isConfiguredBuildDefaultUrl(configuredDefault) &&
                        activeServerUrl == configuredDefault
                    val detail = if (usingConfiguredDefault) {
                        getString(R.string.error_detail_configured)
                    } else {
                        getString(R.string.error_detail_custom, error.description, activeServerUrl)
                    }
                    showErrorOverlay(detail)
                }
            }

            override fun onReceivedSslError(
                view: WebView,
                handler: SslErrorHandler,
                error: SslError,
            ) {
                // Fail closed on untrusted/invalid TLS certificates
                handler.cancel()
                showErrorOverlay(getString(R.string.error_detail_tls, activeServerUrl))
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onCreateWindow(
                view: WebView,
                isDialog: Boolean,
                isUserGesture: Boolean,
                resultMsg: Message?,
            ): Boolean {
                val transport = resultMsg?.obj as? WebView.WebViewTransport ?: return false
                val tempWebView = WebView(this@MainActivity)
                tempWebView.webViewClient = object : WebViewClient() {
                    override fun shouldOverrideUrlLoading(
                        popupView: WebView,
                        request: WebResourceRequest,
                    ): Boolean {
                        val url = request.url?.toString()
                        when (ServerUrlValidator.classifyNavigation(url, activeServerUrl)) {
                            NavigationDecision.IN_APP -> {
                                if (!url.isNullOrBlank()) {
                                    webView.loadUrl(url)
                                }
                            }
                            NavigationDecision.EXTERNAL_INTENT -> launchExternalIntent(url)
                            NavigationDecision.BLOCKED -> Unit
                        }
                        tempWebView.destroy()
                        return true
                    }
                }
                transport.webView = tempWebView
                resultMsg.sendToTarget()
                return true
            }

            override fun onPermissionRequest(request: PermissionRequest) {
                val originAllowed = ServerUrlValidator.classifyNavigation(
                    request.origin?.toString(),
                    activeServerUrl,
                ) == NavigationDecision.IN_APP

                if (!originAllowed || !request.resources.contains(PermissionRequest.RESOURCE_VIDEO_CAPTURE)) {
                    request.deny()
                    return
                }

                if (hasCameraPermission()) {
                    request.grant(arrayOf(PermissionRequest.RESOURCE_VIDEO_CAPTURE))
                } else {
                    pendingWebPermissionRequest?.deny()
                    pendingWebPermissionRequest = request
                    webCameraPermissionLauncher.launch(Manifest.permission.CAMERA)
                }
            }

            override fun onShowFileChooser(
                webView: WebView,
                filePathCallback: ValueCallback<Array<Uri>>,
                fileChooserParams: FileChooserParams,
            ): Boolean {
                pendingFilePathCallback?.onReceiveValue(null)
                pendingFilePathCallback = filePathCallback

                val acceptsImage = fileChooserParams.acceptTypes.isNullOrEmpty() ||
                    fileChooserParams.acceptTypes.any {
                        it.isNullOrBlank() || it.contains("image", ignoreCase = true) || it == "*/*"
                    }

                if ((fileChooserParams.isCaptureEnabled || acceptsImage) && !hasCameraPermission()) {
                    pendingFileChooserParams = fileChooserParams
                    fileChooserCameraPermissionLauncher.launch(Manifest.permission.CAMERA)
                } else {
                    launchChooserIntent(fileChooserParams, includeCamera = hasCameraPermission() && acceptsImage)
                }
                return true
            }
        }
    }

    private fun handleNavigationUrl(url: String?): Boolean {
        return when (ServerUrlValidator.classifyNavigation(url, activeServerUrl)) {
            NavigationDecision.IN_APP -> false
            NavigationDecision.EXTERNAL_INTENT -> {
                launchExternalIntent(url)
                true
            }
            NavigationDecision.BLOCKED -> true
        }
    }

    private fun launchExternalIntent(url: String?) {
        if (url.isNullOrBlank()) return
        try {
            startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
        } catch (_: ActivityNotFoundException) {
            Toast.makeText(this, "No app available to open link", Toast.LENGTH_SHORT).show()
        }
    }

    private fun hasCameraPermission(): Boolean {
        return ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) ==
            PackageManager.PERMISSION_GRANTED
    }

    private fun hasBluetoothConnectPermission(): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            ContextCompat.checkSelfPermission(this, Manifest.permission.BLUETOOTH_CONNECT) ==
                PackageManager.PERMISSION_GRANTED
        } else {
            true
        }
    }

    private fun hasBluetoothScanPermission(): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            ContextCompat.checkSelfPermission(this, Manifest.permission.BLUETOOTH_SCAN) ==
                PackageManager.PERMISSION_GRANTED
        } else {
            true
        }
    }

    private fun requestBluetoothPermissionsIfNeeded() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return
        if (bluetoothPermissionRequestInFlight) return
        val needed = mutableListOf<String>()
        if (!hasBluetoothConnectPermission()) {
            needed.add(Manifest.permission.BLUETOOTH_CONNECT)
        }
        if (!hasBluetoothScanPermission()) {
            needed.add(Manifest.permission.BLUETOOTH_SCAN)
        }
        if (needed.isEmpty()) return
        bluetoothPermissionRequestInFlight = true
        bluetoothPermissionsLauncher.launch(needed.toTypedArray())
    }

    private fun launchChooserIntent(
        params: WebChromeClient.FileChooserParams?,
        includeCamera: Boolean,
    ) {
        val getContentIntent = Intent(Intent.ACTION_GET_CONTENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            val acceptTypes = params?.acceptTypes
                ?.mapNotNull { it?.trim() }
                ?.filter { it.isNotEmpty() }
                .orEmpty()

            if (acceptTypes.size == 1) {
                type = acceptTypes.first()
            } else if (acceptTypes.size > 1) {
                type = "*/*"
                putExtra(Intent.EXTRA_MIME_TYPES, acceptTypes.toTypedArray())
            } else {
                type = "*/*"
            }

            if (params?.mode == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE) {
                putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
            }
        }

        val cameraIntents = mutableListOf<Intent>()
        if (includeCamera) {
            createCameraCaptureIntent()?.let { cameraIntents.add(it) }
        }

        val chooser = Intent.createChooser(getContentIntent, "Select file or photo").apply {
            if (cameraIntents.isNotEmpty()) {
                putExtra(Intent.EXTRA_INITIAL_INTENTS, cameraIntents.toTypedArray())
            }
        }

        try {
            fileChooserLauncher.launch(chooser)
        } catch (_: ActivityNotFoundException) {
            pendingFilePathCallback?.onReceiveValue(null)
            pendingFilePathCallback = null
            pendingCameraUri = null
            Toast.makeText(this, "No file picker available", Toast.LENGTH_SHORT).show()
        }
    }

    private fun createCameraCaptureIntent(): Intent? {
        return try {
            val cameraDir = File(cacheDir, "camera").apply { mkdirs() }
            val photoFile = File(cameraDir, "om_capture_${System.currentTimeMillis()}.jpg")
            val photoUri = FileProvider.getUriForFile(
                this,
                "${BuildConfig.APPLICATION_ID}.fileprovider",
                photoFile,
            )
            pendingCameraUri = photoUri
            Intent(MediaStore.ACTION_IMAGE_CAPTURE).apply {
                putExtra(MediaStore.EXTRA_OUTPUT, photoUri)
                addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
        } catch (_: Exception) {
            pendingCameraUri = null
            null
        }
    }

    private fun loadActiveServer() {
        val launchUrl = DeviceSetupState.buildLaunchUrl(activeServerUrl, activeDeviceMode)
            ?: activeServerUrl
        webView.loadUrl(launchUrl)
    }

    private fun showErrorOverlay(detail: String) {
        errorDetailView.text = detail
        errorOverlay.visibility = View.VISIBLE
    }

    private fun hideErrorOverlay() {
        errorOverlay.visibility = View.GONE
    }

    private fun updateServerSubtitle() {
        serverSubtitleView.text = if (activeSetupCompleted) {
            DeviceSetupState.formatConnectedModeSubtitle(
                mode = activeDeviceMode,
                serverUrl = activeServerUrl,
                buildDefaultUrl = BuildConfig.DEFAULT_SERVER_URL,
            )
        } else {
            "Setup \u00b7 ${DeviceSetupState.formatHostPort(activeServerUrl)}"
        }
    }

    private fun showServerSettingsDialog() {
        val container = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(20), dp(12), dp(20), dp(4))
        }

        val urlInput = EditText(this).apply {
            setText(activeServerUrl)
            hint = getString(R.string.settings_url_hint)
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            setSingleLine(true)
        }

        val statusView = TextView(this).apply {
            setTextColor(ContextCompat.getColor(this@MainActivity, R.color.om_text_secondary))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
            setPadding(0, dp(8), 0, 0)
        }

        val saveAnywayBtn = Button(this).apply {
            text = getString(R.string.settings_save_anyway)
            isAllCaps = false
            visibility = View.GONE
            minimumHeight = dp(44)
        }

        container.addView(urlInput)
        container.addView(statusView)
        container.addView(saveAnywayBtn)

        val dialog = AlertDialog.Builder(this)
            .setTitle(R.string.settings_title)
            .setView(container)
            .setPositiveButton(R.string.settings_test_and_save, null)
            .setNeutralButton(R.string.settings_open_wizard, null)
            .setNegativeButton(R.string.settings_cancel, null)
            .create()

        dialog.setOnShowListener {
            val testBtn = dialog.getButton(AlertDialog.BUTTON_POSITIVE)
            val wizardBtn = dialog.getButton(AlertDialog.BUTTON_NEUTRAL)

            wizardBtn.setOnClickListener {
                dialog.dismiss()
                openSetupWizard(startStep = DeviceSetupState.MIN_STEP)
            }

            saveAnywayBtn.setOnClickListener {
                val normalized = DeviceSetupState.normalizeLanServerUrl(urlInput.text?.toString())
                if (normalized == null) {
                    statusView.setTextColor(ContextCompat.getColor(this@MainActivity, R.color.om_error_fg))
                    statusView.text = getString(R.string.setup_url_invalid)
                    return@setOnClickListener
                }
                saveServerUrlOnly(normalized)
                hideErrorOverlay()
                dialog.dismiss()
                loadActiveServer()
            }

            testBtn.setOnClickListener {
                val normalized = DeviceSetupState.normalizeLanServerUrl(urlInput.text?.toString())
                if (normalized == null) {
                    statusView.setTextColor(ContextCompat.getColor(this@MainActivity, R.color.om_error_fg))
                    statusView.text = getString(R.string.setup_url_invalid)
                    return@setOnClickListener
                }

                testBtn.isEnabled = false
                statusView.setTextColor(ContextCompat.getColor(this@MainActivity, R.color.om_text_secondary))
                statusView.text = getString(R.string.setup_probe_checking, normalized)

                probeExecutor.execute {
                    val result = probeHealth(normalized)
                    runOnUiThread {
                        if (isFinishing || isDestroyed) return@runOnUiThread
                        testBtn.isEnabled = true
                        if (result == null) {
                            saveServerUrlOnly(normalized)
                            hideErrorOverlay()
                            dialog.dismiss()
                            loadActiveServer()
                        } else {
                            statusView.setTextColor(ContextCompat.getColor(this@MainActivity, R.color.om_error_fg))
                            statusView.text = "Could not reach /api/v1/health ($result). Check URL or tap Save Anyway."
                            saveAnywayBtn.visibility = View.VISIBLE
                        }
                    }
                }
            }
        }

        dialog.show()
    }

    private fun probeHealth(normalizedServerUrl: String): String? {
        val healthUrl = DeviceSetupState.buildHealthCheckUrl(normalizedServerUrl)
            ?: return "Invalid server URL"
        var conn: HttpURLConnection? = null
        return try {
            conn = (URL(healthUrl).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = HEALTH_TIMEOUT_MS
                readTimeout = HEALTH_TIMEOUT_MS
                instanceFollowRedirects = false
            }
            val code = conn.responseCode
            if (code in 200..299) null else "HTTP $code"
        } catch (err: Exception) {
            err.message ?: err.javaClass.simpleName
        } finally {
            conn?.disconnect()
        }
    }

    private fun roundedDrawable(
        fillColor: Int,
        radiusPx: Float,
        strokeColor: Int? = null,
        strokeWidthDp: Int = 1,
    ): GradientDrawable {
        return GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = radiusPx
            setColor(fillColor)
            if (strokeColor != null) {
                setStroke(dp(strokeWidthDp), strokeColor)
            }
        }
    }

    private fun dp(value: Int): Int {
        return (value * resources.displayMetrics.density).toInt()
    }
}
