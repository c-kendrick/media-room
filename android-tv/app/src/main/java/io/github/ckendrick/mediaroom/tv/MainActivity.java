package io.github.ckendrick.mediaroom.tv;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.inputmethod.InputMethodManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

public final class MainActivity extends Activity {
    private static final String TV_HOST = "c-kendrick.github.io";
    private static final String TV_PATH = "/media-room/tv";
    private static final String TV_URL = "https://" + TV_HOST + TV_PATH + "/";
    private static final String EDITABLE_FOCUSED = """
        document.activeElement?.matches(
          'input:not([readonly]):not([disabled]):not([type]), input:is([type=text], [type=search], [type=email], [type=password]):not([readonly]):not([disabled]), textarea:not([readonly]):not([disabled])'
        ) === true
        """;

    private FrameLayout screen;
    private LinearLayout status;
    private TextView statusText;
    private Button retry;
    private WebView webView;
    private boolean pageFailed;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        screen = new FrameLayout(this);
        screen.setBackgroundColor(getColor(R.color.paper));
        setContentView(screen);
        createStatus();
        loadSite();
        enterFullscreen();
    }

    private void createStatus() {
        status = new LinearLayout(this);
        status.setOrientation(LinearLayout.VERTICAL);
        status.setGravity(Gravity.CENTER);
        status.setBackgroundColor(getColor(R.color.paper));
        statusText = new TextView(this);
        statusText.setTextColor(getColor(R.color.walnut));
        statusText.setTextSize(24);
        statusText.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        status.addView(statusText);
        retry = new Button(this);
        retry.setText(R.string.retry);
        retry.setAllCaps(false);
        retry.setTextSize(18);
        retry.setTextColor(getColorStateList(R.color.retry_text));
        retry.setBackgroundResource(R.drawable.retry_background);
        retry.setOnClickListener(view -> loadSite());
        LinearLayout.LayoutParams retryLayout = new LinearLayout.LayoutParams(dp(150), dp(46));
        retryLayout.topMargin = dp(18);
        status.addView(retry, retryLayout);
        screen.addView(status, new FrameLayout.LayoutParams(-1, -1));
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private void loadSite() {
        pageFailed = false;
        statusText.setText(R.string.loading);
        retry.setVisibility(View.GONE);
        status.setVisibility(View.VISIBLE);
        if (webView == null) {
            webView = new WebView(this);
            webView.setBackgroundColor(getColor(R.color.paper));
            webView.setFocusableInTouchMode(true);
            WebSettings settings = webView.getSettings();
            settings.setJavaScriptEnabled(true);
            settings.setDomStorageEnabled(true);
            settings.setAllowFileAccess(false);
            settings.setAllowContentAccess(false);
            settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
            webView.setWebViewClient(new TvWebViewClient());
            screen.addView(webView, 0, new FrameLayout.LayoutParams(-1, -1));
        }
        webView.loadUrl(TV_URL);
    }

    private void showLoadFailure() {
        pageFailed = true;
        statusText.setText(R.string.load_failed);
        status.setVisibility(View.VISIBLE);
        retry.setVisibility(View.VISIBLE);
        retry.requestFocus();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) enterFullscreen();
    }

    private void enterFullscreen() {
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            WindowInsetsController controller = getWindow().getInsetsController();
            if (controller != null) {
                controller.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                controller.hide(WindowInsets.Type.systemBars());
            }
        } else {
            getWindow().getDecorView().setSystemUiVisibility(
                View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_FULLSCREEN
                | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY);
        }
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        WebView focusedWebView = webView;
        if (focusedWebView == null || !focusedWebView.hasFocus()) return super.dispatchKeyEvent(event);

        int key = event.getKeyCode();
        if (key == KeyEvent.KEYCODE_DPAD_CENTER || key == KeyEvent.KEYCODE_BUTTON_A) {
            // Give the website the same Enter event it handles on a desktop keyboard.
            event = new KeyEvent(event.getDownTime(), event.getEventTime(), event.getAction(),
                KeyEvent.KEYCODE_ENTER, event.getRepeatCount(), event.getMetaState());
            key = KeyEvent.KEYCODE_ENTER;
        }
        boolean handled = super.dispatchKeyEvent(event);
        if (key == KeyEvent.KEYCODE_ENTER && event.getAction() == KeyEvent.ACTION_UP) {
            // TV search becomes editable on Enter. Ask for the IME once the page has handled the key.
            focusedWebView.evaluateJavascript(EDITABLE_FOCUSED, editable -> {
                if ("true".equals(editable) && webView == focusedWebView && focusedWebView.hasFocus()) {
                    getSystemService(InputMethodManager.class).showSoftInput(focusedWebView, InputMethodManager.SHOW_IMPLICIT);
                }
            });
        }
        return handled;
    }

    @Override
    public void onBackPressed() {
        if (status.getVisibility() == View.GONE && webView != null && isTvPage(Uri.parse(webView.getUrl()))) {
            // Use the same Back handling as a desktop remote. WebView history can skip
            // same-document entries created by the website's browser Back guard.
            webView.evaluateJavascript("""
                (document.activeElement || document).dispatchEvent(new KeyboardEvent('keydown', {
                    key: 'Escape', code: 'Escape', bubbles: true, cancelable: true
                }))
                """, null);
        } else {
            super.onBackPressed();
        }
    }

    @Override
    protected void onDestroy() {
        disposeWebView();
        super.onDestroy();
    }

    private void disposeWebView() {
        if (webView == null) return;
        screen.removeView(webView);
        webView.destroy();
        webView = null;
    }

    private static boolean isTvPage(Uri uri) {
        return "https".equals(uri.getScheme()) && TV_HOST.equalsIgnoreCase(uri.getHost())
            && (uri.getPort() == -1 || uri.getPort() == 443)
            && (TV_PATH.equals(uri.getEncodedPath()) || (TV_PATH + "/").equals(uri.getEncodedPath()));
    }

    private final class TvWebViewClient extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            if (!request.isForMainFrame() || isTvPage(request.getUrl())) return false;
            if ("https".equals(request.getUrl().getScheme()) && request.hasGesture() && !request.isRedirect()) {
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, request.getUrl()).addCategory(Intent.CATEGORY_BROWSABLE));
                } catch (ActivityNotFoundException unavailable) {
                    Toast.makeText(MainActivity.this, R.string.external_link_unavailable, Toast.LENGTH_SHORT).show();
                }
            }
            return true;
        }

        @Override
        public void onPageCommitVisible(WebView view, String url) {
            if (!pageFailed && isTvPage(Uri.parse(url))) {
                status.setVisibility(View.GONE);
                view.requestFocus();
            }
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (request.isForMainFrame()) showLoadFailure();
        }

        @Override
        public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
            if (request.isForMainFrame()) showLoadFailure();
        }

        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            disposeWebView();
            showLoadFailure();
            return true;
        }
    }
}
