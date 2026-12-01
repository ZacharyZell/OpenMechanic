package com.openmechanic.app

import android.Manifest
import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothSocket
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

/**
 * Pure JVM origin and device-mode gate evaluated on every @JavascriptInterface call
 * and every WebView JS event dispatch.
 */
object ObdBridgeOriginGate {
    data class Decision(
        val allowed: Boolean,
        val reason: String? = null,
    )

    fun evaluate(
        liveWebViewUrl: String?,
        lastCommittedUrl: String?,
        activeServerUrl: String,
        activeDeviceMode: DeviceSetupMode,
    ): Decision {
        if (activeDeviceMode != DeviceSetupMode.SHOP_STAFF_BAY) {
            return Decision(allowed = false, reason = "ORIGIN_FORBIDDEN")
        }
        val liveDecision = ServerUrlValidator.classifyNavigation(liveWebViewUrl, activeServerUrl)
        if (liveDecision != NavigationDecision.IN_APP) {
            return Decision(allowed = false, reason = "ORIGIN_FORBIDDEN")
        }
        if (lastCommittedUrl != null) {
            val committedDecision = ServerUrlValidator.classifyNavigation(lastCommittedUrl, activeServerUrl)
            if (committedDecision != NavigationDecision.IN_APP) {
                return Decision(allowed = false, reason = "ORIGIN_FORBIDDEN")
            }
        }
        return Decision(allowed = true, reason = null)
    }
}

/**
 * Origin-verified, read-only Classic Bluetooth SPP (RFCOMM) bridge for ELM327 OBD-II adapters.
 *
 * Security invariants (Part XXXV #4):
 * - Every @JavascriptInterface method and JS callback dispatch verifies on the main thread that
 *   ServerUrlValidator.classifyNavigation(liveWebViewUrl, activeServerUrl) == IN_APP AND
 *   activeDeviceMode == DeviceSetupMode.SHOP_STAFF_BAY.
 * - Every command sent over RFCOMM must pass Elm327Protocol.isAllowedReadOnlyCommand (Mode 04 blocked).
 * - All Bluetooth I/O runs on a single-thread obdIoExecutor, calls cancelDiscovery() before connect(),
 *   handles SecurityException gracefully if BLUETOOTH_CONNECT is denied, and shuts down cleanly in onDestroy().
 */
class AndroidObdBridge(
    private val context: Context,
    private val webView: WebView,
    private val activeServerUrlProvider: () -> String,
    private val activeDeviceModeProvider: () -> DeviceSetupMode,
    private val lastCommittedUrlProvider: () -> String?,
    private val onRequestBluetoothPermissions: () -> Unit,
) {
    private companion object {
        const val MAIN_URL_QUERY_TIMEOUT_MS = 500L
        const val ERROR_ORIGIN_FORBIDDEN = "ORIGIN_FORBIDDEN"
        const val ERROR_PERMISSION_REQUIRED = "PERMISSION_REQUIRED"
        const val ERROR_BLUETOOTH_UNAVAILABLE = "BLUETOOTH_UNAVAILABLE"
        const val ERROR_BLUETOOTH_DISABLED = "BLUETOOTH_DISABLED"
        const val ERROR_INVALID_ADDRESS = "INVALID_DEVICE_ADDRESS"
        const val ERROR_SCAN_RUNNING = "SCAN_ALREADY_RUNNING"
        const val ERROR_BRIDGE_DESTROYED = "BRIDGE_DESTROYED"
    }

    private val mainHandler = Handler(Looper.getMainLooper())
    private val obdIoExecutor: ExecutorService = Executors.newSingleThreadExecutor { runnable ->
        Thread(runnable, "OpenMechanicObdIo").apply {
            isDaemon = true
        }
    }

    private val activeSocket = AtomicReference<BluetoothSocket?>(null)
    private val scanInProgress = AtomicBoolean(false)
    private val cancelRequested = AtomicBoolean(false)
    private val activeScanId = AtomicReference<String?>(null)

    @Volatile
    private var destroyed: Boolean = false

    @JavascriptInterface
    fun isBridgeAvailable(): Boolean {
        if (destroyed) return false
        return evaluateCurrentAccess().allowed
    }

    @JavascriptInterface
    fun listPairedDevices(): String {
        if (destroyed) {
            return errorJson(ERROR_BRIDGE_DESTROYED, "Bridge has been shut down.")
        }
        val access = evaluateCurrentAccess()
        if (!access.allowed) {
            return errorJson(ERROR_ORIGIN_FORBIDDEN, "OBD bridge is restricted to Shop Staff / Bay mode on the active server origin.")
        }

        val adapter = getBluetoothAdapter()
            ?: return errorJson(ERROR_BLUETOOTH_UNAVAILABLE, "Bluetooth adapter is not available on this device.")

        if (!hasBluetoothConnectPermission()) {
            triggerPermissionPrompt()
            return errorJson(
                ERROR_PERMISSION_REQUIRED,
                context.getString(R.string.obd_bluetooth_permission_requested),
            )
        }

        return try {
            if (!isAdapterEnabledSafe(adapter)) {
                return errorJson(ERROR_BLUETOOTH_DISABLED, "Bluetooth is turned off. Enable Bluetooth in Android Settings.")
            }

            val bonded = getBondedDevicesSafe(adapter)
            val devicesArray = JSONArray()
            for (device in bonded.sortedBy { safeDeviceName(it) }) {
                val obj = JSONObject()
                obj.put("name", safeDeviceName(device))
                obj.put("address", device.address)
                obj.put("type", "CLASSIC_SPP")
                devicesArray.put(obj)
            }

            JSONObject().apply {
                put("ok", true)
                put("devices", devicesArray)
            }.toString()
        } catch (_: SecurityException) {
            triggerPermissionPrompt()
            errorJson(
                ERROR_PERMISSION_REQUIRED,
                context.getString(R.string.obd_bluetooth_permission_denied),
            )
        }
    }

    @JavascriptInterface
    fun listBondedAdapters(): String {
        return listPairedDevices()
    }

    @JavascriptInterface
    fun startReadOnlyScan(deviceAddress: String?): String {
        if (destroyed) {
            return errorJson(ERROR_BRIDGE_DESTROYED, "Bridge has been shut down.")
        }
        val access = evaluateCurrentAccess()
        if (!access.allowed) {
            return errorJson(ERROR_ORIGIN_FORBIDDEN, "OBD bridge is restricted to Shop Staff / Bay mode on the active server origin.")
        }

        val normalizedAddress = deviceAddress?.trim().orEmpty()
        if (normalizedAddress.isEmpty() || !BluetoothAdapter.checkBluetoothAddress(normalizedAddress)) {
            return errorJson(ERROR_INVALID_ADDRESS, "Invalid Bluetooth MAC address.")
        }

        val adapter = getBluetoothAdapter()
            ?: return errorJson(ERROR_BLUETOOTH_UNAVAILABLE, "Bluetooth adapter is not available on this device.")

        if (!hasBluetoothConnectPermission()) {
            triggerPermissionPrompt()
            return errorJson(
                ERROR_PERMISSION_REQUIRED,
                context.getString(R.string.obd_bluetooth_permission_requested),
            )
        }

        try {
            if (!isAdapterEnabledSafe(adapter)) {
                return errorJson(ERROR_BLUETOOTH_DISABLED, "Bluetooth is turned off. Enable Bluetooth in Android Settings.")
            }
        } catch (_: SecurityException) {
            triggerPermissionPrompt()
            return errorJson(
                ERROR_PERMISSION_REQUIRED,
                context.getString(R.string.obd_bluetooth_permission_denied),
            )
        }

        if (!scanInProgress.compareAndSet(false, true)) {
            return errorJson(ERROR_SCAN_RUNNING, "An OBD-II scan is already in progress.")
        }

        val scanId = "om-obd-${UUID.randomUUID().toString().take(8)}"
        activeScanId.set(scanId)
        cancelRequested.set(false)

        try {
            obdIoExecutor.execute {
                executeReadOnlyScan(scanId, adapter, normalizedAddress)
            }
        } catch (_: Exception) {
            scanInProgress.set(false)
            activeScanId.set(null)
            return errorJson(ERROR_BRIDGE_DESTROYED, "Unable to schedule OBD-II scan task.")
        }

        return JSONObject().apply {
            put("ok", true)
            put("scanId", scanId)
            put("readOnly", true)
        }.toString()
    }

    @JavascriptInterface
    fun cancelScan(): String {
        if (destroyed) {
            return errorJson(ERROR_BRIDGE_DESTROYED, "Bridge has been shut down.")
        }
        val access = evaluateCurrentAccess()
        if (!access.allowed) {
            return errorJson(ERROR_ORIGIN_FORBIDDEN, "OBD bridge is restricted to Shop Staff / Bay mode on the active server origin.")
        }

        val currentId = activeScanId.get()
        cancelRequested.set(true)
        closeActiveSocketQuietly()

        return JSONObject().apply {
            put("ok", true)
            put("cancelled", true)
            if (currentId != null) {
                put("scanId", currentId)
            }
        }.toString()
    }

    fun onBluetoothPermissionResult(connectGranted: Boolean, scanGranted: Boolean) {
        if (destroyed) return
        val payload = JSONObject().apply {
            if (connectGranted) {
                put("type", "permission_granted")
                put("connectGranted", true)
                put("scanGranted", scanGranted)
                put("message", "Bluetooth permission granted. Select your adapter to scan.")
            } else {
                put("type", "permission_required")
                put("connectGranted", false)
                put("scanGranted", scanGranted)
                put("message", context.getString(R.string.obd_bluetooth_permission_denied))
            }
        }
        dispatchEventToWebView(payload)
    }

    fun shutdown() {
        destroyed = true
        cancelRequested.set(true)
        closeActiveSocketQuietly()
        obdIoExecutor.shutdownNow()
    }

    private fun executeReadOnlyScan(
        scanId: String,
        adapter: BluetoothAdapter,
        deviceAddress: String,
    ) {
        var socket: BluetoothSocket? = null
        try {
            if (destroyed || cancelRequested.get()) {
                emitCancelled(scanId)
                return
            }

            emitProgress(scanId, 0, 15, "CONNECT", "Connecting to OBD-II adapter $deviceAddress...", 5)

            val device = try {
                adapter.getRemoteDevice(deviceAddress)
            } catch (_: SecurityException) {
                emitError(scanId, ERROR_PERMISSION_REQUIRED, context.getString(R.string.obd_bluetooth_permission_denied))
                return
            }

            val adapterName = try {
                safeDeviceName(device)
            } catch (_: SecurityException) {
                deviceAddress
            }

            // Always cancel discovery before RFCOMM connect so pairing/discovery does not stall SPP throughput.
            try {
                adapter.cancelDiscovery()
            } catch (_: SecurityException) {
                emitError(scanId, ERROR_PERMISSION_REQUIRED, context.getString(R.string.obd_bluetooth_permission_denied))
                return
            }

            socket = connectRfcommSocket(device)
            if (destroyed || cancelRequested.get()) {
                emitCancelled(scanId)
                return
            }

            val input = socket.inputStream
            val output = socket.outputStream
            val commandsExecuted = mutableListOf<String>()
            val transcript = StringBuilder()
            val freezeFrame = linkedMapOf<String, String>()

            var atrvRaw: String? = null
            var atdpnRaw: String? = null
            var mode0902Raw: String? = null
            var pid0101Raw: String? = null
            var pid01A6Raw: String? = null
            var mode03Raw: String? = null
            var mode07Raw: String? = null
            var mode0ARaw: String? = null

            val baseCommands = Elm327Protocol.AT_INIT_SEQUENCE + Elm327Protocol.CORE_DIAGNOSTIC_SEQUENCE
            val totalEstimatedSteps = baseCommands.size + Elm327Protocol.FREEZE_FRAME_CAN_SEQUENCE.size
            var stepIndex = 0

            fun runCommand(cmd: String, timeoutMs: Long): String {
                stepIndex += 1
                val pct = ((stepIndex * 90) / totalEstimatedSteps).coerceIn(10, 95)
                emitProgress(scanId, stepIndex, totalEstimatedSteps, cmd, "Executing $cmd...", pct)

                val wireBytes = Elm327Protocol.buildWireCommand(cmd)
                output.write(wireBytes)
                output.flush()

                val result = Elm327Protocol.readUntilPrompt(
                    input = input,
                    timeoutMs = timeoutMs,
                    isCancelled = { destroyed || cancelRequested.get() },
                )
                commandsExecuted.add(Elm327Protocol.normalizeCommand(cmd))

                if (result.cancelled) {
                    throw InterruptedException("Scan cancelled")
                }

                if (transcript.length < Elm327Protocol.MAX_RAW_SUMMARY_CHARS) {
                    val block = "> $cmd\n${result.response}\n"
                    val remaining = Elm327Protocol.MAX_RAW_SUMMARY_CHARS - transcript.length
                    transcript.append(block.take(remaining))
                }
                return result.response
            }

            for (cmd in baseCommands) {
                if (destroyed || cancelRequested.get()) {
                    emitCancelled(scanId)
                    return
                }
                val timeout = when (cmd) {
                    "ATZ", "ATSP0", "0902" -> Elm327Protocol.INIT_RESET_TIMEOUT_MS
                    else -> Elm327Protocol.DEFAULT_READ_TIMEOUT_MS
                }
                val resp = runCommand(cmd, timeout)
                if (cmd == "ATZ") {
                    try {
                        Thread.sleep(200L)
                    } catch (_: InterruptedException) {
                        emitCancelled(scanId)
                        return
                    }
                }
                when (cmd) {
                    "ATDPN" -> atdpnRaw = resp
                    "ATRV" -> atrvRaw = resp
                    "0902" -> mode0902Raw = resp
                    "0101" -> pid0101Raw = resp
                    "01A6" -> pid01A6Raw = resp
                    "03" -> mode03Raw = resp
                    "07" -> mode07Raw = resp
                    "0A" -> mode0ARaw = resp
                }
            }

            // Query freeze-frame PIDs if DTCs are present or trigger DTC 020200 returns data
            val hasConfirmedOrPending =
                Elm327Protocol.parseDtcs(mode03Raw, "03").isNotEmpty() ||
                    Elm327Protocol.parseDtcs(mode07Raw, "07").isNotEmpty()

            if (hasConfirmedOrPending) {
                for (canCmd in Elm327Protocol.FREEZE_FRAME_CAN_SEQUENCE) {
                    if (destroyed || cancelRequested.get()) {
                        emitCancelled(scanId)
                        return
                    }
                    var resp = runCommand(canCmd, Elm327Protocol.DEFAULT_READ_TIMEOUT_MS)
                    var recordedKey = canCmd
                    if (Elm327Protocol.isNegativeOrNoDataResponse(resp)) {
                        val legacyCmd = Elm327Protocol.FREEZE_FRAME_LEGACY_FALLBACKS[canCmd]
                        if (legacyCmd != null) {
                            resp = runCommand(legacyCmd, Elm327Protocol.DEFAULT_READ_TIMEOUT_MS)
                            recordedKey = legacyCmd
                        }
                    }
                    if (!Elm327Protocol.isNegativeOrNoDataResponse(resp)) {
                        freezeFrame[recordedKey] = resp.take(Elm327Protocol.MAX_FRAME_RESPONSE_CHARS)
                    }
                }
            }

            if (destroyed || cancelRequested.get()) {
                emitCancelled(scanId)
                return
            }

            val rawFramesJson = JSONObject().apply {
                atrvRaw?.takeIf { it.isNotBlank() }?.let { put("atrv", it.take(Elm327Protocol.MAX_FRAME_RESPONSE_CHARS)) }
                atdpnRaw?.takeIf { it.isNotBlank() }?.let { put("atdpn", it.take(Elm327Protocol.MAX_FRAME_RESPONSE_CHARS)) }
                pid0101Raw?.takeIf { it.isNotBlank() }?.let { put("pid0101", it.take(Elm327Protocol.MAX_FRAME_RESPONSE_CHARS)) }
                pid01A6Raw?.takeIf { it.isNotBlank() }?.let { put("pid01A6", it.take(Elm327Protocol.MAX_FRAME_RESPONSE_CHARS)) }
                mode03Raw?.takeIf { it.isNotBlank() }?.let { put("mode03", it.take(Elm327Protocol.MAX_FRAME_RESPONSE_CHARS)) }
                mode07Raw?.takeIf { it.isNotBlank() }?.let { put("mode07", it.take(Elm327Protocol.MAX_FRAME_RESPONSE_CHARS)) }
                mode0ARaw?.takeIf { it.isNotBlank() }?.let { put("mode0A", it.take(Elm327Protocol.MAX_FRAME_RESPONSE_CHARS)) }
                mode0902Raw?.takeIf { it.isNotBlank() }?.let { put("mode0902", it.take(Elm327Protocol.MAX_FRAME_RESPONSE_CHARS)) }
                if (freezeFrame.isNotEmpty()) {
                    val ffObj = JSONObject()
                    for ((k, v) in freezeFrame) {
                        ffObj.put(k, v)
                    }
                    put("freezeFrame", ffObj)
                }
                if (transcript.isNotEmpty()) {
                    put("rawTranscript", transcript.toString().take(Elm327Protocol.MAX_RAW_SUMMARY_CHARS))
                }
            }

            val protocolName = Elm327Protocol.extractProtocolName(atdpnRaw)
            val completePayload = JSONObject().apply {
                put("type", "scan_complete")
                put("scanId", scanId)
                put("adapter_name", adapterName)
                put("protocol_name", protocolName ?: JSONObject.NULL)
                put("commands_executed", JSONArray(commandsExecuted))
                put("raw_frames", rawFramesJson)
            }
            emitProgress(scanId, totalEstimatedSteps, totalEstimatedSteps, "DONE", "Read-only OBD-II scan complete.", 100)
            dispatchEventToWebView(completePayload)
        } catch (_: InterruptedException) {
            emitCancelled(scanId)
        } catch (_: SecurityException) {
            triggerPermissionPrompt()
            emitError(scanId, ERROR_PERMISSION_REQUIRED, context.getString(R.string.obd_bluetooth_permission_denied))
        } catch (ex: Elm327Protocol.ReadOnlyCommandViolationException) {
            emitError(scanId, "COMMAND_FORBIDDEN_READ_ONLY", ex.message ?: "Command blocked by read-only allowlist.")
        } catch (ex: IOException) {
            if (destroyed || cancelRequested.get()) {
                emitCancelled(scanId)
            } else {
                emitError(scanId, "RFCOMM_IO_ERROR", ex.message ?: "Bluetooth SPP connection failed.")
            }
        } catch (ex: Exception) {
            emitError(scanId, "OBD_SCAN_FAILED", ex.message ?: "Unexpected OBD-II scan failure.")
        } finally {
            try {
                socket?.close()
            } catch (_: Exception) {
            }
            activeSocket.compareAndSet(socket, null)
            activeScanId.compareAndSet(scanId, null)
            scanInProgress.set(false)
        }
    }

    @SuppressLint("MissingPermission")
    @Throws(IOException::class, SecurityException::class)
    private fun connectRfcommSocket(device: BluetoothDevice): BluetoothSocket {
        val sppUuid = UUID.fromString(Elm327Protocol.SPP_UUID_STRING)
        var primary: BluetoothSocket? = null
        try {
            primary = device.createRfcommSocketToServiceRecord(sppUuid)
            activeSocket.set(primary)
            primary.connect()
            return primary
        } catch (primaryErr: IOException) {
            try {
                primary?.close()
            } catch (_: Exception) {
            }
            activeSocket.compareAndSet(primary, null)
            if (destroyed || cancelRequested.get()) {
                throw primaryErr
            }
            val fallback = device.createInsecureRfcommSocketToServiceRecord(sppUuid)
            activeSocket.set(fallback)
            try {
                fallback.connect()
                return fallback
            } catch (fallbackErr: IOException) {
                try {
                    fallback.close()
                } catch (_: Exception) {
                }
                activeSocket.compareAndSet(fallback, null)
                throw fallbackErr
            }
        }
    }

    private fun evaluateCurrentAccess(): ObdBridgeOriginGate.Decision {
        val liveUrl = queryLiveWebViewUrlOnMainThread()
        return ObdBridgeOriginGate.evaluate(
            liveWebViewUrl = liveUrl,
            lastCommittedUrl = lastCommittedUrlProvider(),
            activeServerUrl = activeServerUrlProvider(),
            activeDeviceMode = activeDeviceModeProvider(),
        )
    }

    private fun queryLiveWebViewUrlOnMainThread(): String? {
        if (Looper.myLooper() == Looper.getMainLooper()) {
            return webView.url
        }
        val urlRef = AtomicReference<String?>(null)
        val latch = CountDownLatch(1)
        val posted = mainHandler.post {
            try {
                if (!destroyed) {
                    urlRef.set(webView.url)
                }
            } finally {
                latch.countDown()
            }
        }
        if (!posted) return null
        return try {
            if (latch.await(MAIN_URL_QUERY_TIMEOUT_MS, TimeUnit.MILLISECONDS)) {
                urlRef.get()
            } else {
                null
            }
        } catch (_: InterruptedException) {
            Thread.currentThread().interrupt()
            null
        }
    }

    private fun dispatchEventToWebView(payload: JSONObject) {
        if (destroyed) return
        val quotedPayload = JSONObject.quote(payload.toString())
        mainHandler.post {
            if (destroyed) return@post
            val access = ObdBridgeOriginGate.evaluate(
                liveWebViewUrl = webView.url,
                lastCommittedUrl = lastCommittedUrlProvider(),
                activeServerUrl = activeServerUrlProvider(),
                activeDeviceMode = activeDeviceModeProvider(),
            )
            if (!access.allowed) return@post
            webView.evaluateJavascript(
                "window.__onOmObdEvent && window.__onOmObdEvent($quotedPayload);",
                null,
            )
        }
    }

    private fun emitProgress(
        scanId: String,
        step: Int,
        totalSteps: Int,
        command: String,
        message: String,
        pct: Int,
    ) {
        dispatchEventToWebView(
            JSONObject().apply {
                put("type", "progress")
                put("scanId", scanId)
                put("step", step)
                put("totalSteps", totalSteps)
                put("command", command)
                put("message", message)
                put("pct", pct)
            },
        )
    }

    private fun emitError(scanId: String, code: String, message: String) {
        dispatchEventToWebView(
            JSONObject().apply {
                put("type", "error")
                put("scanId", scanId)
                put("code", code)
                put("message", message)
            },
        )
    }

    private fun emitCancelled(scanId: String) {
        dispatchEventToWebView(
            JSONObject().apply {
                put("type", "cancelled")
                put("scanId", scanId)
            },
        )
    }

    private fun triggerPermissionPrompt() {
        mainHandler.post {
            if (!destroyed) {
                onRequestBluetoothPermissions()
            }
        }
        dispatchEventToWebView(
            JSONObject().apply {
                put("type", "permission_required")
                put("message", context.getString(R.string.obd_bluetooth_permission_requested))
            },
        )
    }

    private fun closeActiveSocketQuietly() {
        val sock = activeSocket.getAndSet(null) ?: return
        try {
            sock.close()
        } catch (_: Exception) {
        }
    }

    private fun getBluetoothAdapter(): BluetoothAdapter? {
        val manager = context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager
        return manager?.adapter
    }

    private fun hasBluetoothConnectPermission(): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            ContextCompat.checkSelfPermission(context, Manifest.permission.BLUETOOTH_CONNECT) ==
                PackageManager.PERMISSION_GRANTED
        } else {
            true
        }
    }

    @SuppressLint("MissingPermission")
    private fun isAdapterEnabledSafe(adapter: BluetoothAdapter): Boolean {
        return adapter.isEnabled
    }

    @SuppressLint("MissingPermission")
    private fun getBondedDevicesSafe(adapter: BluetoothAdapter): Set<BluetoothDevice> {
        return adapter.bondedDevices ?: emptySet()
    }

    @SuppressLint("MissingPermission")
    private fun safeDeviceName(device: BluetoothDevice): String {
        return device.name?.takeIf { it.isNotBlank() } ?: device.address
    }

    private fun errorJson(code: String, message: String): String {
        return JSONObject().apply {
            put("ok", false)
            put("error", code)
            put("message", message)
        }.toString()
    }
}
