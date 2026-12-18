package app.hehuoda.preview.auth;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.concurrent.RejectedExecutionException;

/**
 * 异步原生安全存储 Capacitor 插件：暴露串行、核验后的 Keystore 凭据操作给会话层。
 */
@CapacitorPlugin(name = "SecureAuthStorage")
public class SecureAuthStoragePlugin extends Plugin {

    private volatile AuthStorageEngine engine;

    @Override
    public void load() {
        super.load();
        engine = new AuthStorageEngine(new AndroidStorageBackend(getContext()));
    }

    @Override
    protected void handleOnDestroy() {
        super.handleOnDestroy();
        if (engine != null) {
            engine.shutdown();
            engine = null;
        }
    }

    @PluginMethod
    public void readToken(PluginCall call) {
        String requestId = requireRequestId(call);
        if (requestId == null) return;
        long generation = readGeneration(call);
        if (generation < 0) return;
        runWithEngine(call, current -> current.read(requestId, generation, result -> resolveResult(call, result)));
    }

    @PluginMethod
    public void writeToken(PluginCall call) {
        String requestId = requireRequestId(call);
        if (requestId == null) return;
        long generation = readGeneration(call);
        if (generation < 0) return;
        String token = call.getString("token");
        if (token == null || token.trim().isEmpty()) {
            call.reject("Missing token", "STORAGE_IO_FAILED");
            return;
        }
        runWithEngine(call, current -> current.write(token, requestId, generation, result -> resolveResult(call, result)));
    }

    @PluginMethod
    public void beginRefresh(PluginCall call) {
        String requestId = requireRequestId(call);
        if (requestId == null) return;
        long generation = readGeneration(call);
        if (generation < 0) return;
        String roundId = call.getString("roundId");
        if (roundId == null || roundId.trim().isEmpty()) {
            call.reject("Missing roundId", "STORAGE_IO_FAILED");
            return;
        }
        runWithEngine(call, current -> current.beginRefresh(roundId, requestId, generation, result -> resolveResult(call, result)));
    }

    @PluginMethod
    public void commitRefresh(PluginCall call) {
        String requestId = requireRequestId(call);
        if (requestId == null) return;
        long generation = readGeneration(call);
        if (generation < 0) return;
        String token = call.getString("token");
        String roundId = call.getString("roundId");
        if (token == null || token.trim().isEmpty() || roundId == null || roundId.trim().isEmpty()) {
            call.reject("Missing token or roundId", "STORAGE_IO_FAILED");
            return;
        }
        runWithEngine(call, current -> current.commitRefresh(token, roundId, requestId, generation, result -> resolveResult(call, result)));
    }

    @PluginMethod
    public void abortRefresh(PluginCall call) {
        String requestId = requireRequestId(call);
        if (requestId == null) return;
        long generation = readGeneration(call);
        if (generation < 0) return;
        String roundId = call.getString("roundId");
        boolean resultUnknown = Boolean.TRUE.equals(call.getBoolean("resultUnknown", true));
        if (roundId == null || roundId.trim().isEmpty()) {
            call.reject("Missing roundId", "STORAGE_IO_FAILED");
            return;
        }
        runWithEngine(call, current -> current.abortRefresh(roundId, resultUnknown, requestId, generation, result -> resolveResult(call, result)));
    }

    @PluginMethod
    public void beginLogout(PluginCall call) {
        String requestId = requireRequestId(call);
        if (requestId == null) return;
        long generation = readGeneration(call);
        if (generation < 0) return;
        runWithEngine(call, current -> current.beginLogout(requestId, generation, result -> resolveResult(call, result)));
    }

    @PluginMethod
    public void completeLogout(PluginCall call) {
        String requestId = requireRequestId(call);
        if (requestId == null) return;
        long generation = readGeneration(call);
        if (generation < 0) return;
        runWithEngine(call, current -> current.completeLogout(requestId, generation, result -> resolveResult(call, result)));
    }

    @PluginMethod
    public void invalidateGeneration(PluginCall call) {
        String requestId = requireRequestId(call);
        if (requestId == null) return;
        long generation = readGeneration(call);
        if (generation < 0) return;
        runWithEngine(call, current -> current.invalidateGeneration(requestId, generation, result -> resolveResult(call, result)));
    }

    private interface EngineAction {
        void run(AuthStorageEngine current);
    }

    private void runWithEngine(PluginCall call, EngineAction action) {
        AuthStorageEngine current = engine;
        if (current == null) {
            call.reject("Storage engine unavailable", "STORAGE_IO_FAILED");
            return;
        }
        try {
            action.run(current);
        } catch (RejectedExecutionException e) {
            call.reject("Storage engine shut down", "STORAGE_IO_FAILED");
        }
    }

    private String requireRequestId(PluginCall call) {
        String requestId = call.getString("requestId");
        if (requestId == null || requestId.trim().isEmpty()) {
            call.reject("Missing requestId", "BRIDGE_MISMATCH");
            return null;
        }
        return requestId;
    }

    private long readGeneration(PluginCall call) {
        Integer genInt = call.getInt("generation");
        if (genInt == null || genInt < 0) {
            call.reject("Missing or invalid generation", "BRIDGE_MISMATCH");
            return -1L;
        }
        return genInt.longValue();
    }

    private void resolveResult(PluginCall call, AuthStorageEngine.StorageResult result) {
        JSObject payload = new JSObject();
        payload.put("ok", result.ok);
        payload.put("operation", result.operation);
        payload.put("phase", result.phase);
        payload.put("status", result.status);
        payload.put("requestId", result.requestId);
        payload.put("generation", result.generation);
        if (result.value != null) {
            payload.put("value", result.value);
        }
        if (result.errorCode != null) {
            payload.put("errorCode", result.errorCode);
        }
        if (result.diagnostic != null) {
            payload.put("diagnostic", result.diagnostic);
        }
        payload.put("markerCleared", result.markerCleared);
        payload.put("keyRevoked", result.keyRevoked);
        payload.put("hadPendingLogout", result.hadPendingLogout);
        call.resolve(payload);
    }
}
