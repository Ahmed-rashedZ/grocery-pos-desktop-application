package ly.nivo.stock;

import android.app.Activity;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.journeyapps.barcodescanner.ScanOptions;
import com.journeyapps.barcodescanner.ScanIntentResult;

import java.net.URL;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;

@CapacitorPlugin(name = "Stock")
public class StockPlugin extends Plugin {
    @PluginMethod
    public void scan(PluginCall call) {
        boolean pair = call.getBoolean("pair", false);
        ScanOptions options = new ScanOptions();
        options.setOrientationLocked(false);
        options.setBeepEnabled(true);
        options.setPrompt(pair ? "امسح رمز الربط من شاشة NIVO" : "ضع باركود المنتج داخل الإطار");
        if (pair) options.setDesiredBarcodeFormats(ScanOptions.QR_CODE);
        else options.setDesiredBarcodeFormats(ScanOptions.ONE_D_CODE_TYPES);
        startActivityForResult(call, options.createScanIntent(getContext()), "onScan");
    }

    @ActivityCallback
    private void onScan(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK) {
            call.resolve(new JSObject().put("code", ""));
            return;
        }
        ScanIntentResult decoded = ScanIntentResult.parseActivityResult(result.getResultCode(), result.getData());
        call.resolve(new JSObject().put("code", decoded.getContents()));
    }

    // Only a private IPv4 address and the exact leaf certificate in the local QR are trusted.
    static boolean local(String host) {
        if (!host.matches("[0-9]{1,3}(\\.[0-9]{1,3}){3}")) return false;
        String[] octets = host.split("\\.");
        for (String s : octets)
            if (Integer.parseInt(s) > 255 || (s.length() > 1 && s.startsWith("0"))) return false;
        int a = Integer.parseInt(octets[0]), b = Integer.parseInt(octets[1]);
        return a == 10 || (a == 192 && b == 168) || (a == 172 && b >= 16 && b < 32);
    }

    private static SSLContext pinned(String hex) throws Exception {
        final byte[] expected = new byte[32];
        for (int i = 0; i < expected.length; i++)
            expected[i] = (byte) Integer.parseInt(hex.substring(i * 2, i * 2 + 2), 16);
        X509TrustManager trust = new X509TrustManager() {
            public void checkServerTrusted(X509Certificate[] chain, String type) throws CertificateException {
                if (chain == null || chain.length == 0) throw new CertificateException();
                chain[0].checkValidity();
                try {
                    byte[] actual = MessageDigest.getInstance("SHA-256").digest(chain[0].getEncoded());
                    if (!MessageDigest.isEqual(expected, actual)) throw new CertificateException();
                } catch (java.security.NoSuchAlgorithmException e) {
                    throw new CertificateException(e);
                }
            }
            public void checkClientTrusted(X509Certificate[] chain, String type) throws CertificateException {
                throw new CertificateException();
            }
            public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
        };
        SSLContext ctx = SSLContext.getInstance("TLS");
        ctx.init(null, new TrustManager[] {trust}, null);
        return ctx;
    }

    @PluginMethod
    public void send(PluginCall call) {
        String host = call.getString("host", "");
        String pin = call.getString("pin", "");
        String token = call.getString("token", "");
        String route = call.getString("route", "");
        int port = call.getInt("port", 0);
        if (!local(host) || port < 1 || port > 65535 || !pin.matches("[0-9a-f]{64}")
                || !token.matches("[0-9a-f]{64}") || !route.matches("pair|ping|count|sync")) {
            call.reject("رمز الربط غير صالح");
            return;
        }
        byte[] body = call.getObject("body", new JSObject()).toString().getBytes(StandardCharsets.UTF_8);
        getBridge().execute(() -> {
            HttpsURLConnection connection = null;
            try {
                URL url = new URL("https://" + host + ":" + port + "/" + route);
                connection = (HttpsURLConnection) url.openConnection(java.net.Proxy.NO_PROXY);
                connection.setSSLSocketFactory(pinned(pin).getSocketFactory());
                connection.setInstanceFollowRedirects(false);
                connection.setConnectTimeout(4500);
                connection.setReadTimeout(12000);
                connection.setRequestMethod("POST");
                connection.setRequestProperty("Authorization", "Bearer " + token);
                connection.setRequestProperty("Content-Type", "application/json");
                connection.setDoOutput(true);
                connection.setFixedLengthStreamingMode(body.length);
                try (OutputStream out = connection.getOutputStream()) { out.write(body); }
                try (InputStream in = connection.getInputStream();
                     ByteArrayOutputStream bytes = new ByteArrayOutputStream()) {
                    byte[] chunk = new byte[16384];
                    int n;
                    while ((n = in.read(chunk)) != -1) {
                        if (bytes.size() + n > 16000000) throw new java.io.IOException();
                        bytes.write(chunk, 0, n);
                    }
                    call.resolve(new JSObject(bytes.toString("UTF-8")));
                }
            } catch (Exception e) {
                call.reject("تعذر الاتصال. راجع شبكة المحل، وقت الهاتف، وحالة الربط");
            } finally {
                if (connection != null) connection.disconnect();
            }
        });
    }
}
