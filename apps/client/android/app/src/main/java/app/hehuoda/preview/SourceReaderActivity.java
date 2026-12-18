package app.hehuoda.preview;

import android.annotation.SuppressLint;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Bundle;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.SslErrorHandler;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import androidx.activity.EdgeToEdge;
import androidx.activity.OnBackPressedCallback;
import androidx.annotation.Nullable;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import java.io.ByteArrayInputStream;
import java.util.LinkedHashSet;
import java.util.Set;

/**
 * 独立受控官方原文阅读器：
 * 与 Capacitor 主业务 WebView 隔离，不注入业务桥接、认证头或应用会话，
 * 每次首跳、子跳转与重定向均重新执行公开 HTTPS 校验，拒绝证书异常与不安全协议。
 */
public class SourceReaderActivity extends AppCompatActivity {
    public static final String EXTRA_URL = "extra_source_url";
    public static final String EXTRA_TITLE = "extra_source_title";

    private WebView webView;
    private ProgressBar progressBar;
    private TextView titleView;
    private TextView hostView;
    private TextView bannerView;
    private LinearLayout errorPanel;
    private TextView errorTitleView;
    private TextView errorMessageView;
    private TextView errorUrlView;

    private String originalValidatedUrl = "";
    private String currentValidatedUrl = "";
    private String committedValidatedUrl = "";
    private String committedHostname = "";
    private String pendingFailedUrl = "";
    private boolean hasLoadError = false;
    private boolean hasCommittedMainPage = false;
    private boolean clearHistoryOnNextFinish = false;
    private final Set<String> redirectChain = new LinkedHashSet<>();

    @Override
    protected void onCreate(@Nullable Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        setContentView(R.layout.activity_source_reader);

        String rawUrl = getIntent().getStringExtra(EXTRA_URL);
        String rawTitle = getIntent().getStringExtra(EXTRA_TITLE);
        SourceUrlPolicy.ValidationResult initial = SourceUrlPolicy.resolvePublicUrl(rawUrl);
        if (!initial.allowed) {
            finish();
            return;
        }
        originalValidatedUrl = initial.url;
        currentValidatedUrl = initial.url;
        committedValidatedUrl = initial.url;
        committedHostname = initial.hostname;
        pendingFailedUrl = initial.url;

        bindViews(rawTitle, initial.hostname);
        applyWindowInsets();
        configureWebView();
        bindBackPressed();
        loadValidatedUrl(originalValidatedUrl, false);
    }

    private void bindViews(@Nullable String rawTitle, String hostname) {
        titleView = findViewById(R.id.reader_title);
        hostView = findViewById(R.id.reader_host);
        progressBar = findViewById(R.id.reader_progress);
        bannerView = findViewById(R.id.reader_banner);
        webView = findViewById(R.id.reader_webview);
        errorPanel = findViewById(R.id.reader_error_panel);
        errorTitleView = findViewById(R.id.reader_error_title);
        errorMessageView = findViewById(R.id.reader_error_message);
        errorUrlView = findViewById(R.id.reader_error_url);

        String title = (rawTitle != null && !rawTitle.trim().isEmpty()) ? rawTitle.trim() : "官方原文";
        titleView.setText(title);
        hostView.setText(hostname);
        errorUrlView.setText(originalValidatedUrl);

        findViewById(R.id.reader_close_btn).setOnClickListener(v -> finish());
        findViewById(R.id.reader_error_close_btn).setOnClickListener(v -> finish());
        findViewById(R.id.reader_copy_btn).setOnClickListener(v -> copyOriginalUrl());
        findViewById(R.id.reader_error_copy_btn).setOnClickListener(v -> copyOriginalUrl());
        findViewById(R.id.reader_browser_btn).setOnClickListener(v -> openOriginalInSystemBrowser());
        findViewById(R.id.reader_error_browser_btn).setOnClickListener(v -> openOriginalInSystemBrowser());

        Button retryBtn = findViewById(R.id.reader_retry_btn);
        retryBtn.setOnClickListener(v -> retryFromErrorPage());
    }

    private void applyWindowInsets() {
        View root = findViewById(R.id.reader_root);
        ViewCompat.setOnApplyWindowInsetsListener(root, (v, windowInsets) -> {
            Insets insets = windowInsets.getInsets(WindowInsetsCompat.Type.systemBars());
            v.setPadding(insets.left, insets.top, insets.right, insets.bottom);
            return windowInsets;
        });
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void configureWebView() {
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setAllowFileAccessFromFileURLs(false);
        settings.setAllowUniversalAccessFromFileURLs(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setGeolocationEnabled(false);
        settings.setSaveFormData(false);
        settings.setSupportMultipleWindows(false);
        settings.setBuiltInZoomControls(true);
        settings.setDisplayZoomControls(false);
        CookieManager.getInstance().setAcceptThirdPartyCookies(webView, false);

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onProgressChanged(WebView view, int newProgress) {
                if (hasLoadError || newProgress >= 100) {
                    progressBar.setVisibility(View.GONE);
                } else {
                    progressBar.setVisibility(View.VISIBLE);
                    progressBar.setProgress(newProgress);
                }
            }

            @Override
            public void onReceivedTitle(WebView view, String title) {
                if (title == null) return;
                String trimmed = title.trim();
                if (!trimmed.isEmpty()
                        && !"about:blank".equalsIgnoreCase(trimmed)
                        && !trimmed.startsWith("Webpage not available")
                        && !trimmed.contains("网页无法打开")
                        && !trimmed.equals(originalValidatedUrl)
                        && !trimmed.equals(currentValidatedUrl)) {
                    titleView.setText(trimmed);
                }
            }
        });

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                String target = request.getUrl() != null ? request.getUrl().toString() : "";
                if (!request.isForMainFrame()) {
                    SourceUrlPolicy.ValidationResult subCheck = SourceUrlPolicy.resolveNext(currentValidatedUrl, target, null);
                    return !subCheck.allowed;
                }
                Set<String> chain = request.isRedirect() ? redirectChain : null;
                SourceUrlPolicy.ValidationResult check = SourceUrlPolicy.resolveNext(currentValidatedUrl, target, chain);
                if (!check.allowed) {
                    redirectChain.clear();
                    progressBar.setVisibility(View.GONE);
                    if (!hasCommittedMainPage) {
                        showErrorState("链接已拦截", check.message);
                    } else {
                        currentValidatedUrl = committedValidatedUrl;
                        pendingFailedUrl = committedValidatedUrl;
                        hostView.setText(committedHostname);
                        showBanner(check.message);
                    }
                    return true;
                }
                if (request.isRedirect()) {
                    redirectChain.add(SourceUrlPolicy.canonicalLoopKey(check.url));
                } else {
                    redirectChain.clear();
                    redirectChain.add(SourceUrlPolicy.canonicalLoopKey(check.url));
                }
                currentValidatedUrl = check.url;
                pendingFailedUrl = check.url;
                hostView.setText(check.hostname);
                return false;
            }

            @Nullable
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                if (request.isForMainFrame()) {
                    String target = request.getUrl() != null ? request.getUrl().toString() : "";
                    if (!"about:blank".equals(target) && !SourceUrlPolicy.resolvePublicUrl(target).allowed) {
                        return new WebResourceResponse(
                                "text/plain",
                                "utf-8",
                                403,
                                "Blocked",
                                null,
                                new ByteArrayInputStream(new byte[0])
                        );
                    }
                }
                return super.shouldInterceptRequest(view, request);
            }

            @Override
            public void onPageStarted(WebView view, String url, Bitmap favicon) {
                if (url != null && !"about:blank".equals(url)) {
                    SourceUrlPolicy.ValidationResult check = SourceUrlPolicy.resolvePublicUrl(url);
                    if (!check.allowed) {
                        view.stopLoading();
                        showErrorState("链接已拦截", check.message);
                        return;
                    }
                    currentValidatedUrl = check.url;
                    hostView.setText(check.hostname);
                }
                super.onPageStarted(view, url, favicon);
            }

            @Override
            public void doUpdateVisitedHistory(WebView view, String url, boolean isReload) {
                if (!hasLoadError && url != null && !"about:blank".equals(url)) {
                    SourceUrlPolicy.ValidationResult check = SourceUrlPolicy.resolvePublicUrl(url);
                    if (!check.allowed) {
                        view.stopLoading();
                        showErrorState("链接已拦截", check.message);
                        return;
                    }
                    currentValidatedUrl = check.url;
                    committedValidatedUrl = check.url;
                    committedHostname = check.hostname;
                    pendingFailedUrl = check.url;
                    hostView.setText(check.hostname);
                }
                super.doUpdateVisitedHistory(view, url, isReload);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                redirectChain.clear();
                progressBar.setVisibility(View.GONE);
                if (!hasLoadError && url != null && !"about:blank".equals(url)) {
                    SourceUrlPolicy.ValidationResult check = SourceUrlPolicy.resolvePublicUrl(url);
                    if (!check.allowed) {
                        showErrorState("链接已拦截", check.message);
                        return;
                    }
                    hasCommittedMainPage = true;
                    currentValidatedUrl = check.url;
                    committedValidatedUrl = check.url;
                    committedHostname = check.hostname;
                    pendingFailedUrl = check.url;
                    hostView.setText(check.hostname);
                    errorPanel.setVisibility(View.GONE);
                    webView.setVisibility(View.VISIBLE);
                    if (clearHistoryOnNextFinish) {
                        clearHistoryOnNextFinish = false;
                        webView.clearHistory();
                    }
                }
                super.onPageFinished(view, url);
            }

            @Override
            public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
                handler.cancel();
                String failedSslUrl = error != null ? error.getUrl() : null;
                String activeWebUrl = view != null ? view.getUrl() : null;
                if (isMainDocumentSslFailure(hasCommittedMainPage, failedSslUrl, currentValidatedUrl, activeWebUrl)) {
                    pendingFailedUrl = currentValidatedUrl;
                    showErrorState("安全证书校验失败", "目标站点 TLS 证书异常，已拒绝继续加载。");
                }
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) {
                    String url = request.getUrl() != null ? request.getUrl().toString() : currentValidatedUrl;
                    SourceUrlPolicy.ValidationResult check = SourceUrlPolicy.resolvePublicUrl(url);
                    pendingFailedUrl = check.allowed ? check.url : currentValidatedUrl;
                    CharSequence desc = error != null ? error.getDescription() : "";
                    String msg = (desc != null && desc.length() > 0)
                            ? "无法加载原文页面（" + desc + "），请检查网络后在当前页重试。"
                            : "无法加载原文页面，请检查网络后在当前页重试。";
                    showErrorState("原文页面加载失败", msg);
                }
            }
        });
    }

    private void bindBackPressed() {
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (hasCommittedMainPage && webView != null && webView.canGoBack()) {
                    hasLoadError = false;
                    errorPanel.setVisibility(View.GONE);
                    webView.setVisibility(View.VISIBLE);
                    webView.goBack();
                } else {
                    finish();
                }
            }
        });
    }

    private void loadValidatedUrl(String url, boolean resetHistoryOnFinish) {
        hasLoadError = false;
        if (!hasCommittedMainPage && resetHistoryOnFinish) {
            clearHistoryOnNextFinish = true;
        }
        redirectChain.clear();
        redirectChain.add(SourceUrlPolicy.canonicalLoopKey(url));
        pendingFailedUrl = url;
        bannerView.setVisibility(View.GONE);
        errorPanel.setVisibility(View.GONE);
        webView.setVisibility(View.VISIBLE);
        progressBar.setVisibility(View.VISIBLE);
        webView.loadUrl(url);
    }

    private void retryFromErrorPage() {
        SourceUrlPolicy.ValidationResult check = SourceUrlPolicy.resolvePublicUrl(
                !pendingFailedUrl.isEmpty() ? pendingFailedUrl : originalValidatedUrl
        );
        if (!check.allowed) {
            showBanner("来源地址无效，无法重试加载。");
            return;
        }
        loadValidatedUrl(check.url, !hasCommittedMainPage);
    }

    static boolean isMainDocumentSslFailure(
            boolean committed,
            @Nullable String sslErrorUrl,
            @Nullable String currentUrl,
            @Nullable String activeWebUrl
    ) {
        if (sslErrorUrl == null || sslErrorUrl.isEmpty()) {
            return !committed;
        }
        String sslKey = stripFragment(SourceUrlPolicy.canonicalLoopKey(sslErrorUrl));
        if (currentUrl != null && !currentUrl.isEmpty()
                && sslKey.equals(stripFragment(SourceUrlPolicy.canonicalLoopKey(currentUrl)))) {
            return true;
        }
        return activeWebUrl != null && !activeWebUrl.isEmpty()
                && sslKey.equals(stripFragment(SourceUrlPolicy.canonicalLoopKey(activeWebUrl)));
    }

    private static String stripFragment(String url) {
        int hash = url.indexOf('#');
        return hash >= 0 ? url.substring(0, hash) : url;
    }

    private void showErrorState(String title, String message) {
        hasLoadError = true;
        progressBar.setVisibility(View.GONE);
        webView.setVisibility(View.GONE);
        errorTitleView.setText(title);
        errorMessageView.setText(message);
        errorPanel.setVisibility(View.VISIBLE);
    }

    private void showBanner(String message) {
        bannerView.setText(message);
        bannerView.setVisibility(View.VISIBLE);
    }

    private void copyOriginalUrl() {
        SourceUrlPolicy.ValidationResult check = SourceUrlPolicy.resolvePublicUrl(originalValidatedUrl);
        if (!check.allowed) {
            showBanner("来源地址无效，无法复制。");
            return;
        }
        ClipboardManager clipboard = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
        if (clipboard == null) {
            showBanner("系统剪贴板不可用，请长按页面下方地址手动复制。");
            return;
        }
        clipboard.setPrimaryClip(ClipData.newPlainText("official_source_url", check.url));
        showBanner("已复制官方链接。");
    }

    private void openOriginalInSystemBrowser() {
        SourceUrlPolicy.ValidationResult check = SourceUrlPolicy.resolvePublicUrl(originalValidatedUrl);
        if (!check.allowed) {
            showBanner("来源地址无效，禁止通过系统浏览器打开。");
            return;
        }
        Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(check.url));
        intent.addCategory(Intent.CATEGORY_BROWSABLE);
        try {
            startActivity(intent);
        } catch (ActivityNotFoundException ex) {
            showBanner("未找到可用的系统浏览器应用，请先复制链接手动访问。");
        }
    }

    @Override
    protected void onDestroy() {
        if (webView != null) {
            webView.stopLoading();
            if (webView.getParent() instanceof ViewGroup parent) {
                parent.removeView(webView);
            }
            webView.destroy();
        }
        super.onDestroy();
    }
}
