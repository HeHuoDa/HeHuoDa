package app.hehuoda.preview;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;
import org.junit.Test;

public class SourceUrlPolicyTest {

    @Test
    public void queryOnlyRedirectPreservesFilename() {
        SourceUrlPolicy.ValidationResult res = SourceUrlPolicy.resolveNext(
                "https://example.org/news/article.htm",
                "?page=2",
                null
        );
        assertTrue(res.allowed);
        assertEquals("https://example.org/news/article.htm?page=2", res.url);
    }

    @Test
    public void acceptsValidSicauAndNonSicauHttpsUrls() {
        for (String url : Arrays.asList(
                "https://news.sicau.edu.cn/info/1024/12345.htm",
                "https://example.org/news/article.htm",
                "https://competition.edu.cn/notice?id=42#stage-2",
                "https://sub.example.com:443/path",
                "https://example.org/a%20b?x=1%262"
        )) {
            SourceUrlPolicy.ValidationResult res = SourceUrlPolicy.resolvePublicUrl(url);
            assertTrue("Expected valid: " + url, res.allowed);
            assertEquals(url, res.url);
        }
    }

    @Test
    public void rejectsUnsafeUrlsOnFirstHop() {
        for (String url : Arrays.asList(
                "",
                "   ",
                "http://example.org/a",
                "javascript:alert(1)",
                "file:///etc/passwd",
                "content://com.example/x",
                "intent://scan/#Intent;scheme=zxing;end",
                "data:text/html,<script>alert(1)</script>",
                "https://user:pass@example.org/a",
                "https://user@example.org/a",
                "https://localhost/a",
                "https://intranet/a",
                "https://service.internal/a",
                "https://printer.local/a",
                "https://app.test/a",
                "https://portal.example/a",
                "https://127.0.0.1/a",
                "https://10.0.0.1/a",
                "https://192.168.1.1/a",
                "https://172.16.0.1/a",
                "https://169.254.169.254/latest/meta-data",
                "https://[::1]/a",
                "https://2130706433/a",
                "https://0x7f.0x0.0x0.0x1/a",
                "https://example.org:8443/a",
                "https://example.org/a\\b",
                "https://example.org/a<b>",
                "https://example.org/a\nb",
                "https://example.org/a\u0000b",
                "https://example.org/%ZZ",
                "/relative/path",
                "?page=2"
        )) {
            assertFalse("Expected rejected: " + url, SourceUrlPolicy.resolvePublicUrl(url).allowed);
        }
    }

    @Test
    public void validatesRelativeAndCrossHostRedirects() {
        SourceUrlPolicy.ValidationResult sibling = SourceUrlPolicy.resolveNext(
                "https://example.org/news/article.htm",
                "sub.htm",
                null
        );
        assertTrue(sibling.allowed);
        assertEquals("https://example.org/news/sub.htm", sibling.url);

        SourceUrlPolicy.ValidationResult parent = SourceUrlPolicy.resolveNext(
                "https://example.org/news/article.htm",
                "../other/page.htm",
                null
        );
        assertTrue(parent.allowed);
        assertEquals("https://example.org/other/page.htm", parent.url);

        assertFalse(SourceUrlPolicy.resolveNext(
                "https://example.org/news/article.htm",
                "http://example.org/downgrade",
                null
        ).allowed);

        assertFalse(SourceUrlPolicy.resolveNext(
                "https://example.org/news/article.htm",
                "//127.0.0.1/admin",
                null
        ).allowed);
    }

    @Test
    public void rejectsRedirectLoops() {
        Set<String> chain = new HashSet<>(Arrays.asList(
                "https://example.org/a",
                "https://example.org/b"
        ));
        SourceUrlPolicy.ValidationResult res = SourceUrlPolicy.resolveNext(
                "https://example.org/b",
                "https://example.org/a",
                chain
        );
        assertFalse(res.allowed);
        assertEquals("redirect-loop", res.reason);

        Set<String> mixedCaseChain = new HashSet<>(Arrays.asList("https://EXAMPLE.ORG:443/a"));
        SourceUrlPolicy.ValidationResult caseLoop = SourceUrlPolicy.resolveNext(
                "https://example.org/b",
                "https://example.org/a",
                mixedCaseChain
        );
        assertFalse(caseLoop.allowed);
        assertEquals("redirect-loop", caseLoop.reason);
    }

    @Test
    public void alignsEdgeCasesWithTypeScriptAndMainDocSslCheck() {
        SourceUrlPolicy.ValidationResult idn = SourceUrlPolicy.resolvePublicUrl("https://川农.中国/notice");
        assertTrue(idn.allowed);
        assertTrue(idn.hostname.startsWith("xn--"));

        assertTrue(SourceUrlPolicy.resolvePublicUrl("https://example.org:000443/a").allowed);
        assertFalse(SourceUrlPolicy.resolvePublicUrl("https://example.org:999999/a").allowed);
        assertFalse(SourceUrlPolicy.resolvePublicUrl("https:///example.org/path").allowed);
        assertFalse(SourceUrlPolicy.resolveNext("https://example.org/news/article.htm", "https:relative", null).allowed);
        assertFalse(SourceUrlPolicy.resolveNext("https://example.org/news/article.htm", "///example.org/path", null).allowed);

        assertFalse(SourceReaderActivity.isMainDocumentSslFailure(
                false, "https://cdn.other.org/img.png", "https://example.org/a", "https://example.org/a"));
        assertTrue(SourceReaderActivity.isMainDocumentSslFailure(
                false, "https://example.org/a", "https://example.org/a", "https://example.org/a"));
        assertTrue(SourceReaderActivity.isMainDocumentSslFailure(
                false, null, "https://example.org/a", "https://example.org/a"));
        assertFalse(SourceReaderActivity.isMainDocumentSslFailure(
                true, null, "https://example.org/a", "https://example.org/a"));
        assertTrue(SourceReaderActivity.isMainDocumentSslFailure(
                true, "https://EXAMPLE.ORG:443/a#top", "https://example.org/a", "https://example.org/a"));
        assertFalse(SourceReaderActivity.isMainDocumentSslFailure(
                true, "https://tracker.thirdparty.net/stat.js", "https://example.org/a", "https://example.org/a"));
    }
}
