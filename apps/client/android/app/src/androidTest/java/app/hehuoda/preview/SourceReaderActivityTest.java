package app.hehuoda.preview;

import static androidx.test.espresso.Espresso.onView;
import static androidx.test.espresso.action.ViewActions.click;
import static androidx.test.espresso.assertion.ViewAssertions.matches;
import static androidx.test.espresso.matcher.ViewMatchers.isDisplayed;
import static androidx.test.espresso.matcher.ViewMatchers.withId;
import static androidx.test.espresso.matcher.ViewMatchers.withText;
import static org.hamcrest.Matchers.not;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.view.View;
import android.webkit.CookieManager;
import android.webkit.WebChromeClient;
import android.app.Activity;
import android.os.SystemClock;
import android.view.ViewGroup;
import androidx.test.runner.MonitoringInstrumentation;
import androidx.test.runner.intercepting.InterceptingActivityFactory;
import org.junit.Before;
import org.junit.After;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.TextView;
import androidx.lifecycle.Lifecycle;
import androidx.test.core.app.ActivityScenario;
import androidx.test.core.app.ApplicationProvider;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.util.Collections;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.Test;
import org.junit.runner.RunWith;

/**
 * Android 独立受控原文阅读器仪器测试（覆盖隔离配置、导航拦截、错误页恢复、返回栈、复制外开及生命周期）。
 * 需要真实受控 HTTPS 服务（301/302、自签证书握手）的场景另列真机手测清单，不降低生产 TLS/网络安全配置。
 */
@RunWith(AndroidJUnit4.class)
public class SourceReaderActivityTest {

    private static final String VALID_URL = "https://example.org/news/article.htm";
    private static final String VALID_TITLE = "2026赛事公告原文";

    private static Intent readerIntent(String url, String title) {
        Context context = ApplicationProvider.getApplicationContext();
        Intent intent = new Intent(context, SourceReaderActivity.class);
        if (url != null) {
            intent.putExtra(SourceReaderActivity.EXTRA_URL, url);
        }
        if (title != null) {
            intent.putExtra(SourceReaderActivity.EXTRA_TITLE, title);
        }
        return intent;
    }

    private static WebResourceRequest fakeRequest(
            final String url,
            final boolean isMainFrame,
            final boolean isRedirect
    ) {
        return new WebResourceRequest() {
            @Override
            public Uri getUrl() {
                return Uri.parse(url);
            }

            @Override
            public boolean isForMainFrame() {
                return isMainFrame;
            }

            @Override
            public boolean isRedirect() {
                return isRedirect;
            }

            @Override
            public boolean hasGesture() {
                return true;
            }

            @Override
            public String getMethod() {
                return "GET";
            }

            @Override
            public Map<String, String> getRequestHeaders() {
                return Collections.emptyMap();
            }
        };
    }

    private final MonitoringInstrumentation runner =
            (MonitoringInstrumentation) InstrumentationRegistry.getInstrumentation();
    private boolean failFirst;
    private Intent external;
    private int loads;
    private final AtomicBoolean sawMainRequest = new AtomicBoolean();
    private final AtomicBoolean sawCredentials = new AtomicBoolean();

    // 仅在测试进程替换网络入口。保留原 Activity 的客户端、按钮和返回处理。
    private class LocalReader extends SourceReaderActivity {
        @Override public void setContentView(int layout) {
            super.setContentView(layout);
            WebView old = findViewById(R.id.reader_webview);
            ViewGroup parent = (ViewGroup) old.getParent();
            int index = parent.indexOfChild(old);
            ViewGroup.LayoutParams params = old.getLayoutParams();
            parent.removeView(old);
            old.destroy();
            WebView local = new WebView(this) {
                @Override public void destroy() {
                    assertFalse("销毁前应从窗口移除阅读器", isAttachedToWindow());
                    super.destroy();
                }

                @Override public void loadUrl(String url) {
                    assertEquals(VALID_URL, url);
                    if (++loads == 1 && failFirst) {
                        getWebViewClient().onReceivedError(this, fakeRequest(url, true, false), null);
                        return;
                    }
                    super.loadUrl(url);
                }

                @Override public void setWebViewClient(WebViewClient reader) {
                    // 在资源请求层返回本地 HTML。保留生产端校验和提交回调，不访问外网。
                    super.setWebViewClient(new WebViewClient() {
                        @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
                            WebResourceResponse blocked = reader.shouldInterceptRequest(view, req);
                            if (blocked != null) return blocked;
                            if (req.isForMainFrame()) sawMainRequest.set(true);
                            for (String key : req.getRequestHeaders().keySet()) {
                                if ("Authorization".equalsIgnoreCase(key) || "Cookie".equalsIgnoreCase(key)) {
                                    sawCredentials.set(true);
                                }
                            }
                            String html = req.isForMainFrame() && "example.org".equals(req.getUrl().getHost())
                                    ? "<meta charset=utf-8><title>正文标题</title><body style='margin:0'><a style='display:block;height:100vh' href='?page=2'>比赛通知正文首段</a></body>" : "";
                            return new WebResourceResponse("text/html", "utf-8",
                                    new ByteArrayInputStream(html.getBytes(StandardCharsets.UTF_8)));
                        }

                        @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                            return reader.shouldOverrideUrlLoading(view, req);
                        }

                        @Override public void onReceivedError(WebView view, WebResourceRequest req,
                                                              android.webkit.WebResourceError error) {
                            reader.onReceivedError(view, req, error);
                        }

                        @Override public void doUpdateVisitedHistory(WebView view, String url, boolean reload) {
                            reader.doUpdateVisitedHistory(view, url, reload);
                        }

                        @Override public void onPageStarted(WebView view, String url, android.graphics.Bitmap icon) {
                            reader.onPageStarted(view, url, icon);
                        }

                        @Override public void onPageFinished(WebView view, String url) {
                            reader.onPageFinished(view, url);
                        }
                    });
                }

                @Override public void loadUrl(String url, Map<String, String> headers) {
                    assertTrue(headers == null || headers.isEmpty());
                    loadUrl(url);
                }
            };
            local.setId(R.id.reader_webview);
            parent.addView(local, index, params);
        }

        @Override public void startActivity(Intent intent) {
            external = intent;
        }
    }

    @Before public void interceptReader() {
        runner.interceptActivityUsing(new InterceptingActivityFactory() {
            @Override public boolean shouldIntercept(ClassLoader loader, String name, Intent intent) {
                return SourceReaderActivity.class.getName().equals(name);
            }
            @Override public Activity create(ClassLoader loader, String name, Intent intent) {
                return new LocalReader();
            }
        });
    }

    @After public void restoreFactory() {
        runner.useDefaultInterceptingActivityFactory();
    }

    private void awaitPage(ActivityScenario<SourceReaderActivity> scenario, String url) {
        AtomicBoolean ready = new AtomicBoolean();
        long deadline = SystemClock.elapsedRealtime() + 10000;
        do {
            scenario.onActivity(activity -> {
                WebView web = activity.findViewById(R.id.reader_webview);
                ready.set(url.equals(web.getUrl()) && "正文标题".equals(web.getTitle())
                        && web.isShown() && web.getProgress() == 100
                        && activity.findViewById(R.id.reader_progress).getVisibility() == View.GONE);
            });
            if (ready.get()) return;
            SystemClock.sleep(50);
        } while (SystemClock.elapsedRealtime() < deadline);
        scenario.onActivity(activity -> {
            WebView web = activity.findViewById(R.id.reader_webview);
            throw new AssertionError("未完成加载 " + url + " actual=" + web.getUrl()
                    + " title=" + web.getTitle() + " progress=" + web.getProgress()
                    + " visible=" + web.isShown() + " loads=" + loads);
        });
    }

    @Test public void initialFailureRetriesInSameReader() {
        failFirst = true;
        try (ActivityScenario<SourceReaderActivity> scenario =
                     ActivityScenario.launch(readerIntent(VALID_URL, VALID_TITLE))) {
            onView(withId(R.id.reader_error_panel)).check(matches(isDisplayed()));
            onView(withId(R.id.reader_error_url)).check(matches(withText(VALID_URL)));
            onView(withId(R.id.reader_title)).check(matches(withText(VALID_TITLE)));
            onView(withId(R.id.reader_retry_btn)).perform(click());
            awaitPage(scenario, VALID_URL);
            assertEquals(2, loads);
            onView(withId(R.id.reader_error_panel)).check(matches(not(isDisplayed())));
        }
    }

    @Test
    public void rejectsInvalidUrlsOnLaunchWithoutShowingWebView() {
        String[] invalidUrls = new String[] {
                null,
                "http://sicau.edu.cn/notice.htm",
                "javascript:alert(1)",
                "file:///etc/passwd",
                "content://com.example/item",
                "https://127.0.0.1/admin",
                "https://localhost/admin",
                "https://user:pass@example.org/secret"
        };
        for (String url : invalidUrls) {
            try (ActivityScenario<SourceReaderActivity> scenario =
                         ActivityScenario.launch(readerIntent(url, "非法测试"))) {
                assertEquals(
                        "Expected rejected URL to finish immediately: " + url,
                        Lifecycle.State.DESTROYED,
                        scenario.getState()
                );
            }
        }
        assertEquals(0, loads);
    }

    @Test
    public void launchesIsolatedWebViewWithoutCapacitorBridgeOrUnsafePermissions()
            throws InterruptedException {
        try (ActivityScenario<SourceReaderActivity> scenario =
                     ActivityScenario.launch(readerIntent(VALID_URL, VALID_TITLE))) {
            onView(withId(R.id.reader_host)).check(matches(withText("example.org")));
            onView(withId(R.id.reader_error_panel)).check(matches(not(isDisplayed())));

            final AtomicReference<String> bridgeType = new AtomicReference<>("");
            final CountDownLatch evalLatch = new CountDownLatch(1);

            awaitPage(scenario, VALID_URL);
            scenario.onActivity(activity -> {
                WebView webView = activity.findViewById(R.id.reader_webview);
                WebSettings settings = webView.getSettings();
                assertFalse(settings.getAllowFileAccess());
                assertFalse(settings.getAllowContentAccess());
                assertFalse(settings.getAllowFileAccessFromFileURLs());
                assertFalse(settings.getAllowUniversalAccessFromFileURLs());
                assertEquals(WebSettings.MIXED_CONTENT_NEVER_ALLOW, settings.getMixedContentMode());
                assertFalse(settings.supportMultipleWindows());
                assertFalse(CookieManager.getInstance().acceptThirdPartyCookies(webView));

                webView.evaluateJavascript("[typeof window.Capacitor,typeof window.androidBridge,document.body.innerText.trim()].join(',')", value -> {
                    bridgeType.set(value);
                    evalLatch.countDown();
                });
            });

            assertTrue(evalLatch.await(5, TimeUnit.SECONDS));
            assertTrue(sawMainRequest.get());
            assertFalse(sawCredentials.get());
            assertEquals("\"undefined,undefined,比赛通知正文首段\"", bridgeType.get());
            onView(withId(R.id.reader_title)).check(matches(withText("正文标题")));
        }
    }

    @Test
    public void copyAndBrowserButtonsValidateAndUseOriginalHttpsUrl() {
        try (ActivityScenario<SourceReaderActivity> scenario =
                     ActivityScenario.launch(readerIntent(VALID_URL, VALID_TITLE))) {
            awaitPage(scenario, VALID_URL);
            navigateChild(scenario);
            onView(withId(R.id.reader_copy_btn)).perform(click());
            onView(withId(R.id.reader_banner))
                    .check(matches(isDisplayed()))
                    .check(matches(withText("已复制官方链接。")));

            scenario.onActivity(activity -> {
                ClipboardManager clipboard =
                        (ClipboardManager) activity.getSystemService(Context.CLIPBOARD_SERVICE);
                assertNotNull(clipboard);
                ClipData clip = clipboard.getPrimaryClip();
                assertNotNull(clip);
                assertEquals(VALID_URL, clip.getItemAt(0).getText().toString());

            });
            onView(withId(R.id.reader_browser_btn)).perform(click());
            assertNotNull(external);
            assertEquals(Intent.ACTION_VIEW, external.getAction());
            assertTrue(external.hasCategory(Intent.CATEGORY_BROWSABLE));
            assertEquals(VALID_URL, external.getDataString());
            assertTrue(external.getExtras() == null || external.getExtras().isEmpty());
        }
    }

    @Test
    public void blocksUnsafeSubRedirectRestoresHostAndKeepsErrorProgressHidden()
            throws InterruptedException {
        try (ActivityScenario<SourceReaderActivity> scenario =
                     ActivityScenario.launch(readerIntent(VALID_URL, VALID_TITLE))) {
            awaitPage(scenario, VALID_URL);
            scenario.onActivity(activity -> {
                WebView webView = activity.findViewById(R.id.reader_webview);
                WebViewClient client = webView.getWebViewClient();
                WebChromeClient chrome = webView.getWebChromeClient();
                TextView hostView = activity.findViewById(R.id.reader_host);
                View progressBar = activity.findViewById(R.id.reader_progress);

                // 子框架被拒不得弹出横幅干扰正文
                assertTrue(client.shouldOverrideUrlLoading(
                        webView, fakeRequest("http://127.0.0.1/frame", false, false)));
                assertEquals(View.GONE, activity.findViewById(R.id.reader_banner).getVisibility());

                // 主框架合法跳转后立即遇 302 跳转到受阻地址，必须还原为已提交站点 example.org 并关闭进度条
                assertFalse(client.shouldOverrideUrlLoading(
                        webView, fakeRequest("https://other.edu.cn/hop", true, false)));
                assertEquals("other.edu.cn", hostView.getText().toString());
                assertTrue(client.shouldOverrideUrlLoading(
                        webView, fakeRequest("http://127.0.0.1/evil", true, true)));
                assertEquals("example.org", hostView.getText().toString());
                assertEquals(View.GONE, progressBar.getVisibility());
                assertEquals(View.VISIBLE, activity.findViewById(R.id.reader_banner).getVisibility());

                // 模拟主文档错误态，并校验后续滞后进度条回调不得重新显示进度条
                client.onReceivedError(webView, fakeRequest("https://example.org/img", false, false), null);
                assertEquals(View.GONE, activity.findViewById(R.id.reader_error_panel).getVisibility());
                client.onReceivedError(webView, fakeRequest(VALID_URL, true, false), null);
                assertEquals(View.VISIBLE, activity.findViewById(R.id.reader_error_panel).getVisibility());
                assertEquals(View.GONE, progressBar.getVisibility());
                chrome.onProgressChanged(webView, 45);
                assertEquals(View.GONE, progressBar.getVisibility());

                // 首跳或已提交态第三方子资源 SSL 失败不得触发主文档错误页
                assertFalse(SourceReaderActivity.isMainDocumentSslFailure(
                        false, "https://cdn.other.org/img.png", VALID_URL, VALID_URL));
                assertFalse(SourceReaderActivity.isMainDocumentSslFailure(
                        true, "https://tracker.thirdparty.net/stat.js", VALID_URL, VALID_URL));
                assertTrue(SourceReaderActivity.isMainDocumentSslFailure(
                        false, VALID_URL, VALID_URL, VALID_URL));
            });

            // 错误页上仍可使用原链接复制按钮，且点击重试加载恢复显示 WebView
            onView(withId(R.id.reader_error_copy_btn)).perform(click());
            onView(withId(R.id.reader_banner)).check(matches(withText("已复制官方链接。")));

            onView(withId(R.id.reader_retry_btn)).perform(click());
            onView(withId(R.id.reader_error_panel)).check(matches(not(isDisplayed())));
            awaitPage(scenario, VALID_URL);
        }
    }

    private void navigateChild(ActivityScenario<SourceReaderActivity> scenario) {
        String child = VALID_URL + "?page=2";
        onView(withId(R.id.reader_webview)).perform(click());
        awaitPage(scenario, child);
        scenario.onActivity(activity -> {
            WebView web = activity.findViewById(R.id.reader_webview);
            assertTrue(web.canGoBack());
        });
    }

    @Test public void backNavigatesSubpageBeforeExitingAndRecreateLeavesCleanState() {
        try (ActivityScenario<SourceReaderActivity> scenario =
                     ActivityScenario.launch(readerIntent(VALID_URL, VALID_TITLE))) {
            awaitPage(scenario, VALID_URL);
            navigateChild(scenario);
            scenario.onActivity(activity -> activity.getOnBackPressedDispatcher().onBackPressed());
            awaitPage(scenario, VALID_URL);
            assertEquals(Lifecycle.State.RESUMED, scenario.getState());
            onView(withId(R.id.reader_copy_btn)).perform(click());
            scenario.recreate();
            awaitPage(scenario, VALID_URL);
            onView(withId(R.id.reader_banner)).check(matches(not(isDisplayed())));
            onView(withId(R.id.reader_error_panel)).check(matches(not(isDisplayed())));
            onView(withId(R.id.reader_host)).check(matches(withText("example.org")));
            scenario.onActivity(activity -> activity.getOnBackPressedDispatcher().onBackPressed());
            // finish() 后窗口退出动画可能跨越多个主线程空闲周期。
            long deadline = SystemClock.elapsedRealtime() + 5000;
            while (scenario.getState() != Lifecycle.State.DESTROYED && SystemClock.elapsedRealtime() < deadline) {
                SystemClock.sleep(50);
            }
            assertEquals(Lifecycle.State.DESTROYED, scenario.getState());
        }
    }
}
