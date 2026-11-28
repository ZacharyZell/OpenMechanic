package com.openmechanic.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ServerUrlValidatorTest {

    @Test
    fun normalizeServerUrl_acceptsAndCanonicalizesValidOrigins() {
        assertEquals("http://127.0.0.1:3000", ServerUrlValidator.normalizeServerUrl("http://127.0.0.1:3000"))
        assertEquals("http://192.168.1.50:3000", ServerUrlValidator.normalizeServerUrl("  http://192.168.1.50:3000/  "))
        assertEquals("https://shop.example.com", ServerUrlValidator.normalizeServerUrl("HTTPS://Shop.Example.COM/"))
        assertEquals("https://shop.example.com", ServerUrlValidator.normalizeServerUrl("https://shop.example.com:443"))
        assertEquals("http://shop.local", ServerUrlValidator.normalizeServerUrl("http://shop.local:80/"))
        assertEquals("http://[::1]:3000", ServerUrlValidator.normalizeServerUrl("http://[::1]:3000/"))
        assertEquals("https://bay.example.com:8443", ServerUrlValidator.normalizeServerUrl("https://bay.example.com:8443"))
    }

    @Test
    fun normalizeServerUrl_rejectsInvalidOrUnsafeUrls() {
        assertNull(ServerUrlValidator.normalizeServerUrl(null))
        assertNull(ServerUrlValidator.normalizeServerUrl(""))
        assertNull(ServerUrlValidator.normalizeServerUrl("   "))
        assertNull(ServerUrlValidator.normalizeServerUrl("192.168.1.50:3000"))
        assertNull(ServerUrlValidator.normalizeServerUrl("javascript:alert(1)"))
        assertNull(ServerUrlValidator.normalizeServerUrl("file:///etc/passwd"))
        assertNull(ServerUrlValidator.normalizeServerUrl("ftp://shop.example.com"))
        assertNull(ServerUrlValidator.normalizeServerUrl("https://user:pass@shop.example.com"))
        assertNull(ServerUrlValidator.normalizeServerUrl("https://shop.example.com?foo=bar"))
        assertNull(ServerUrlValidator.normalizeServerUrl("https://shop.example.com#frag"))
        assertNull(ServerUrlValidator.normalizeServerUrl("https://shop.example.com/counter"))
        assertNull(ServerUrlValidator.normalizeServerUrl("http://shop.example.com:70000"))
        assertNull(ServerUrlValidator.normalizeServerUrl("http://shop.example.com:0"))
        assertNull(ServerUrlValidator.normalizeServerUrl("http://bad host.example.com"))
        assertNull(ServerUrlValidator.normalizeServerUrl("http://bad_host.example.com"))
    }

    @Test
    fun classifyNavigation_allowsSameOriginInApp() {
        val configured = "https://shop.example.com"
        assertEquals(NavigationDecision.IN_APP, ServerUrlValidator.classifyNavigation("https://shop.example.com/", configured))
        assertEquals(NavigationDecision.IN_APP, ServerUrlValidator.classifyNavigation("https://SHOP.example.com:443/counter", configured))
        assertEquals(NavigationDecision.IN_APP, ServerUrlValidator.classifyNavigation("https://shop.example.com/bay?ro=123", configured))
        assertEquals(NavigationDecision.IN_APP, ServerUrlValidator.classifyNavigation("https://shop.example.com/approve/token_123", configured))

        val lanConfigured = "http://192.168.1.50:3000"
        assertEquals(NavigationDecision.IN_APP, ServerUrlValidator.classifyNavigation("http://192.168.1.50:3000/drivers", lanConfigured))
    }

    @Test
    fun classifyNavigation_isolatesCrossOriginAndCommunicationIntents() {
        val configured = "https://shop.example.com"
        assertEquals(NavigationDecision.EXTERNAL_INTENT, ServerUrlValidator.classifyNavigation("https://checkout.stripe.com/c/pay/cs_test", configured))
        assertEquals(NavigationDecision.EXTERNAL_INTENT, ServerUrlValidator.classifyNavigation("https://my.alldata.com/repair", configured))
        assertEquals(NavigationDecision.EXTERNAL_INTENT, ServerUrlValidator.classifyNavigation("https://www2.prodemand.com/", configured))
        // Scheme downgrade or port mismatch is NOT same-origin
        assertEquals(NavigationDecision.EXTERNAL_INTENT, ServerUrlValidator.classifyNavigation("http://shop.example.com/", configured))
        assertEquals(NavigationDecision.EXTERNAL_INTENT, ServerUrlValidator.classifyNavigation("https://shop.example.com:8443/", configured))

        assertEquals(NavigationDecision.EXTERNAL_INTENT, ServerUrlValidator.classifyNavigation("tel:+14155550100", configured))
        assertEquals(NavigationDecision.EXTERNAL_INTENT, ServerUrlValidator.classifyNavigation("sms:+14155550100?body=Hi", configured))
        assertEquals(NavigationDecision.EXTERNAL_INTENT, ServerUrlValidator.classifyNavigation("mailto:service@shop.example.com", configured))
    }

    @Test
    fun classifyNavigation_blocksDangerousAndMalformedSchemes() {
        val configured = "https://shop.example.com"
        assertEquals(NavigationDecision.BLOCKED, ServerUrlValidator.classifyNavigation(null, configured))
        assertEquals(NavigationDecision.BLOCKED, ServerUrlValidator.classifyNavigation("", configured))
        assertEquals(NavigationDecision.BLOCKED, ServerUrlValidator.classifyNavigation("   ", configured))
        assertEquals(NavigationDecision.BLOCKED, ServerUrlValidator.classifyNavigation("/counter", configured))
        assertEquals(NavigationDecision.BLOCKED, ServerUrlValidator.classifyNavigation("javascript:alert(1)", configured))
        assertEquals(NavigationDecision.BLOCKED, ServerUrlValidator.classifyNavigation("JAVASCRIPT:void(0)", configured))
        assertEquals(NavigationDecision.BLOCKED, ServerUrlValidator.classifyNavigation("file:///etc/hosts", configured))
        assertEquals(NavigationDecision.BLOCKED, ServerUrlValidator.classifyNavigation("data:text/html,<script>alert(1)</script>", configured))
        assertEquals(NavigationDecision.BLOCKED, ServerUrlValidator.classifyNavigation("content://com.example/file", configured))
        assertEquals(NavigationDecision.BLOCKED, ServerUrlValidator.classifyNavigation("blob:https://shop.example.com/123", configured))
        assertEquals(NavigationDecision.BLOCKED, ServerUrlValidator.classifyNavigation("intent://scan/#Intent;end", configured))
        assertEquals(NavigationDecision.BLOCKED, ServerUrlValidator.classifyNavigation("vbscript:msgbox(1)", configured))
        assertEquals(NavigationDecision.BLOCKED, ServerUrlValidator.classifyNavigation("about:blank", configured))
        assertEquals(NavigationDecision.BLOCKED, ServerUrlValidator.classifyNavigation("tel:", configured))
        assertEquals(NavigationDecision.BLOCKED, ServerUrlValidator.classifyNavigation("mailto:   ", configured))
        assertEquals(NavigationDecision.BLOCKED, ServerUrlValidator.classifyNavigation("https://shop.example.com@evil.com/", configured))
        assertEquals(NavigationDecision.BLOCKED, ServerUrlValidator.classifyNavigation("tel:+14155550100\n", configured))
        assertEquals(NavigationDecision.BLOCKED, ServerUrlValidator.classifyNavigation("customapp://open", configured))
        assertEquals(NavigationDecision.BLOCKED, ServerUrlValidator.classifyNavigation("https://shop.example.com/", "not-a-url"))
    }
}
