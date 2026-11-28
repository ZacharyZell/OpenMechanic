package com.openmechanic.app

import android.Manifest
import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.net.http.SslError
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
import java.net.URI
import java.net.URL
import java.util.concurrent.Executors

class MainActivity : AppCompatActivity() {

    private companion object {
        const val PREFS_NAME = "om_prefs"
        const val KEY_SERVER_URL = "server_url"
        const val HEALTH_TIMEOUT_MS = 4000
    }

    private lateinit var rootLayout: LinearLayout
    private lateinit var serverSubtitleView: TextView
    private lateinit var webView: WebView
    private lateinit var errorOverlay: LinearLayout
    private lateinit var errorDetailView: TextView

    private var activeServerUrl: String = "http://127.0.0.1:3000"
    private val probeExecutor = Executors.newSingleThreadExecutor()

    private var pendingWebPermissionRequest: PermissionRequest? = null
    private var pendingFilePathCallback: ValueCallback<Array<Uri>>? = null
    private var pendingFileChooserParams: WebChromeClient.FileChooserParams? = null
    private var pendingCameraUri: Uri? = null

    private val backCallback = object : OnBackPressedCallback(true) {
        override fun handleOnBackPressed() {
            if (::webView.isInitialized && webView.canGoBack()) {
                hideErrorOverlay()
                webView.goBack()
            } else {
                isEnabled = false
                onBackPressedDispatcher.onBackPressed()
            }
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

        activeServerUrl = loadSavedServerUrl()
        buildContentView()
        applyEdgeToEdgeInsets()
        configureWebView()
        onBackPressedDispatcher.addCallback(this, backCallback)

        if (savedInstanceState != null) {
            webView.restoreState(savedInstanceState)
        } else {
            loadActiveServer()
        }
    }

    override fun onResume() {
        super.onResume()
        backCallback.isEnabled = true
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        if (::webView.isInitialized) {
            webView.saveState(outState)
        }
    }

    override fun onDestroy() {
        pendingFilePathCallback?.onReceiveValue(null)
        pendingFilePathCallback = null
        pendingFileChooserParams = null
        pendingWebPermissionRequest?.deny()
        pendingWebPermissionRequest = null
        probeExecutor.shutdownNow()
        if (::webView.isInitialized) {
            webView.stopLoading()
            webView.destroy()
        }
        super.onDestroy()
    }

    private fun loadSavedServerUrl(): String {
        val prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
        val saved = ServerUrlValidator.normalizeServerUrl(prefs.getString(KEY_SERVER_URL, null))
        if (saved != null) return saved
        return ServerUrlValidator.normalizeServerUrl(BuildConfig.DEFAULT_SERVER_URL)
            ?: "http://127.0.0.1:3000"
    }

    private fun saveServerUrl(normalizedUrl: String) {
        activeServerUrl = normalizedUrl
        getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
            .edit()
            .putString(KEY_SERVER_URL, normalizedUrl)
            .apply()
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
            label = "Reload",
            contentDesc = getString(R.string.header_reload_desc),
        ) {
            hideErrorOverlay()
            if (webView.url.isNullOrBlank()) {
                loadActiveServer()
            } else {
                webView.reload()
            }
        }

        val settingsButton = createHeaderButton(
            label = "Server",
            contentDesc = getString(R.string.header_settings_desc),
        ) {
            showServerSettingsDialog()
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

        contentFrame.addView(webView)
        contentFrame.addView(errorOverlay)

        rootLayout.addView(headerBar)
        rootLayout.addView(contentFrame)

        setContentView(rootLayout)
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
            minHeight = dp(40)
            minimumHeight = dp(40)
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

        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                return handleNavigationUrl(request.url?.toString())
            }

            override fun onPageFinished(view: WebView, url: String?) {
                super.onPageFinished(view, url)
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
                    val detail = "${error.description} ($activeServerUrl)"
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
                showErrorOverlay("TLS certificate verification failed for $activeServerUrl")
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
        webView.loadUrl(activeServerUrl)
    }

    private fun showErrorOverlay(detail: String) {
        errorDetailView.text = detail
        errorOverlay.visibility = View.VISIBLE
    }

    private fun hideErrorOverlay() {
        errorOverlay.visibility = View.GONE
    }

    private fun updateServerSubtitle() {
        val label = try {
            val uri = URI(activeServerUrl)
            val portPart = if (uri.port != -1) ":${uri.port}" else ""
            "${uri.host ?: activeServerUrl}$portPart"
        } catch (_: Exception) {
            activeServerUrl
        }
        serverSubtitleView.text = label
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

        container.addView(urlInput)
        container.addView(statusView)

        val dialog = AlertDialog.Builder(this)
            .setTitle(R.string.settings_title)
            .setView(container)
            .setPositiveButton(R.string.settings_test_and_save, null)
            .setNeutralButton(R.string.settings_save_anyway, null)
            .setNegativeButton(R.string.settings_cancel, null)
            .create()

        dialog.setOnShowListener {
            val testBtn = dialog.getButton(AlertDialog.BUTTON_POSITIVE)
            val saveAnywayBtn = dialog.getButton(AlertDialog.BUTTON_NEUTRAL)
            saveAnywayBtn.visibility = View.GONE

            saveAnywayBtn.setOnClickListener {
                val normalized = ServerUrlValidator.normalizeServerUrl(urlInput.text?.toString())
                if (normalized == null) {
                    statusView.setTextColor(Color.parseColor("#B91C1C"))
                    statusView.text = "Enter a valid http:// or https:// server root URL."
                    return@setOnClickListener
                }
                saveServerUrl(normalized)
                hideErrorOverlay()
                dialog.dismiss()
                loadActiveServer()
            }

            testBtn.setOnClickListener {
                val normalized = ServerUrlValidator.normalizeServerUrl(urlInput.text?.toString())
                if (normalized == null) {
                    statusView.setTextColor(Color.parseColor("#B91C1C"))
                    statusView.text = "Enter a valid http:// or https:// server root URL (no path/query)."
                    return@setOnClickListener
                }

                testBtn.isEnabled = false
                statusView.setTextColor(ContextCompat.getColor(this@MainActivity, R.color.om_text_secondary))
                statusView.text = "Probing $normalized/api/v1/health ..."

                probeExecutor.execute {
                    val result = probeHealth(normalized)
                    runOnUiThread {
                        if (isFinishing || isDestroyed) return@runOnUiThread
                        testBtn.isEnabled = true
                        if (result == null) {
                            saveServerUrl(normalized)
                            hideErrorOverlay()
                            dialog.dismiss()
                            loadActiveServer()
                        } else {
                            statusView.setTextColor(Color.parseColor("#B91C1C"))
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
        var conn: HttpURLConnection? = null
        return try {
            conn = (URL("$normalizedServerUrl/api/v1/health").openConnection() as HttpURLConnection).apply {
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
    ): GradientDrawable {
        return GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = radiusPx
            setColor(fillColor)
            if (strokeColor != null) {
                setStroke(dp(1), strokeColor)
            }
        }
    }

    private fun dp(value: Int): Int {
        return (value * resources.displayMetrics.density).toInt()
    }
}
