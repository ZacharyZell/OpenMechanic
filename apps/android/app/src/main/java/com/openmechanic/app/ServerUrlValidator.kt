package com.openmechanic.app

import java.net.URI
import java.net.URISyntaxException
import java.util.Locale

enum class NavigationDecision {
    IN_APP,
    EXTERNAL_INTENT,
    BLOCKED,
}

object ServerUrlValidator {
    private val ALLOWED_WEB_SCHEMES = setOf("http", "https")
    private val EXTERNAL_APP_SCHEMES = setOf("tel", "sms", "mailto")
    private val BLOCKED_SCHEMES = setOf(
        "javascript",
        "file",
        "data",
        "content",
        "blob",
        "intent",
        "vbscript",
        "about",
    )
    private val VALID_SCHEME_REGEX = Regex("^[a-z][a-z0-9+.-]*$")

    /**
     * Normalizes a user-configured OpenMechanic server URL into canonical origin form
     * (`scheme://host[:port]`) or returns null if invalid/unsafe.
     */
    fun normalizeServerUrl(raw: String?): String? {
        val trimmed = raw?.trim() ?: return null
        if (trimmed.isEmpty() || containsWhitespaceOrControl(trimmed)) {
            return null
        }

        val uri = try {
            URI(trimmed)
        } catch (_: URISyntaxException) {
            return null
        }

        val scheme = uri.scheme?.lowercase(Locale.ROOT) ?: return null
        if (scheme !in ALLOWED_WEB_SCHEMES) {
            return null
        }
        if (uri.rawUserInfo != null || uri.rawQuery != null || uri.rawFragment != null) {
            return null
        }

        val path = uri.rawPath ?: ""
        if (path.isNotEmpty() && path != "/") {
            return null
        }

        val host = uri.host?.trim()?.lowercase(Locale.ROOT) ?: return null
        if (host.isEmpty()) {
            return null
        }

        val port = uri.port
        if (port != -1 && (port < 1 || port > 65535)) {
            return null
        }

        val portSuffix = when {
            port == -1 -> ""
            scheme == "http" && port == 80 -> ""
            scheme == "https" && port == 443 -> ""
            else -> ":$port"
        }

        return "$scheme://$host$portSuffix"
    }

    /**
     * Classifies a WebView navigation target against the configured OpenMechanic origin.
     * Same-origin HTTP(S) loads IN_APP; external HTTP(S) and tel/sms/mailto dispatch to
     * EXTERNAL_INTENT; dangerous/unknown schemes and malformed URIs are BLOCKED.
     */
    fun classifyNavigation(targetUrl: String?, configuredServerUrl: String): NavigationDecision {
        if (targetUrl == null || containsControlChar(targetUrl)) {
            return NavigationDecision.BLOCKED
        }
        val trimmed = targetUrl.trim()
        if (trimmed.isEmpty()) {
            return NavigationDecision.BLOCKED
        }

        val colonIdx = trimmed.indexOf(':')
        if (colonIdx <= 0) {
            return NavigationDecision.BLOCKED
        }

        val scheme = trimmed.substring(0, colonIdx).lowercase(Locale.ROOT)
        if (!VALID_SCHEME_REGEX.matches(scheme)) {
            return NavigationDecision.BLOCKED
        }

        if (scheme in BLOCKED_SCHEMES) {
            return NavigationDecision.BLOCKED
        }

        if (scheme in EXTERNAL_APP_SCHEMES) {
            val rest = trimmed.substring(colonIdx + 1)
            return if (rest.isNotBlank()) {
                NavigationDecision.EXTERNAL_INTENT
            } else {
                NavigationDecision.BLOCKED
            }
        }

        if (scheme !in ALLOWED_WEB_SCHEMES) {
            return NavigationDecision.BLOCKED
        }

        if (containsWhitespaceOrControl(trimmed)) {
            return NavigationDecision.BLOCKED
        }

        val targetUri = try {
            URI(trimmed)
        } catch (_: URISyntaxException) {
            return NavigationDecision.BLOCKED
        }

        if (targetUri.rawUserInfo != null) {
            return NavigationDecision.BLOCKED
        }

        val targetHost = targetUri.host?.trim()?.lowercase(Locale.ROOT) ?: return NavigationDecision.BLOCKED
        if (targetHost.isEmpty()) {
            return NavigationDecision.BLOCKED
        }

        val targetPort = targetUri.port
        if (targetPort != -1 && (targetPort < 1 || targetPort > 65535)) {
            return NavigationDecision.BLOCKED
        }

        val configuredOrigin = normalizeServerUrl(configuredServerUrl) ?: return NavigationDecision.BLOCKED
        val configuredUri = try {
            URI(configuredOrigin)
        } catch (_: URISyntaxException) {
            return NavigationDecision.BLOCKED
        }

        val configuredScheme = configuredUri.scheme?.lowercase(Locale.ROOT) ?: return NavigationDecision.BLOCKED
        val configuredHost = configuredUri.host?.lowercase(Locale.ROOT) ?: return NavigationDecision.BLOCKED

        val sameOrigin =
            scheme == configuredScheme &&
                targetHost == configuredHost &&
                effectivePort(scheme, targetPort) == effectivePort(configuredScheme, configuredUri.port)

        return if (sameOrigin) {
            NavigationDecision.IN_APP
        } else {
            NavigationDecision.EXTERNAL_INTENT
        }
    }

    private fun effectivePort(scheme: String, port: Int): Int {
        if (port != -1) return port
        return if (scheme == "https") 443 else 80
    }

    private fun containsControlChar(value: String): Boolean {
        return value.any { ch -> ch.code < 0x20 || ch.code == 0x7F }
    }

    private fun containsWhitespaceOrControl(value: String): Boolean {
        return value.any { ch -> ch.code <= 0x20 || ch.code == 0x7F }
    }
}
