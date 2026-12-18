package app.hehuoda.preview;

import java.net.IDN;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 公开原文地址统一规则（与客户端 source-url.ts、ADR 0011 第 2 节一致）。
 * 首跳必须为绝对公开 HTTPS 地址；后续相对跳转基于已验页面解析（含仅查询串 `?page=2`），
 * 完成后重新校验并检测重定向循环。
 */
public final class SourceUrlPolicy {
    public static final int MAX_REDIRECT_HOPS = 10;

    private static final Pattern SCHEME_PREFIX = Pattern.compile("^([a-zA-Z][a-zA-Z0-9+.-]*):(.*)$");
    private static final Pattern HTTPS_URL = Pattern.compile("^https://([^/?#]+)([/?#].*)?$", Pattern.CASE_INSENSITIVE);
    private static final Pattern HOST_LABEL = Pattern.compile("^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$");
    private static final Pattern NUMERIC_LABEL = Pattern.compile("^(?:0x[0-9a-f]+|0[0-7]*|\\d+)$", Pattern.CASE_INSENSITIVE);
    private static final Pattern IPV4_DOTTED = Pattern.compile("^\\d+(?:\\.\\d+){0,3}$");

    private static final Set<String> RESERVED_HOSTS = new HashSet<>(Arrays.asList(
            "localhost",
            "local",
            "home.arpa",
            "ip6-localhost",
            "ip6-loopback",
            "broadcasthost"
    ));

    private static final List<String> RESERVED_SUFFIXES = Arrays.asList(
            ".internal",
            ".intranet",
            ".lan",
            ".local",
            ".localhost",
            ".localdomain",
            ".home",
            ".corp",
            ".private",
            ".test",
            ".invalid",
            ".example",
            ".onion",
            ".arpa"
    );

    private static final List<Pattern> LOOPBACK_AND_PRIVATE = Arrays.asList(
            Pattern.compile("^10\\."),
            Pattern.compile("^127\\."),
            Pattern.compile("^169\\.254\\."),
            Pattern.compile("^172\\.(1[6-9]|2\\d|3[01])\\."),
            Pattern.compile("^192\\.168\\."),
            Pattern.compile("^100\\.(6[4-9]|[7-9]\\d|1[01]\\d|12[0-7])\\."),
            Pattern.compile("^0\\.")
    );

    private SourceUrlPolicy() {}

    public static final class ValidationResult {
        public final boolean allowed;
        public final String url;
        public final String hostname;
        public final String reason;
        public final String message;

        private ValidationResult(boolean allowed, String url, String hostname, String reason, String message) {
            this.allowed = allowed;
            this.url = url;
            this.hostname = hostname;
            this.reason = reason;
            this.message = message;
        }

        public static ValidationResult ok(String url, String hostname) {
            return new ValidationResult(true, url, hostname, "", "");
        }

        public static ValidationResult blocked(String reason, String message) {
            return new ValidationResult(false, "", "", reason, message);
        }
    }

    /** 校验首跳及完整 URL 是否符合公开 HTTPS 规则。 */
    public static ValidationResult resolvePublicUrl(String raw) {
        if (raw == null || hasForbiddenChars(raw)) {
            return ValidationResult.blocked("invalid", "来源地址无效，无法在应用内打开。");
        }
        Matcher urlMatch = HTTPS_URL.matcher(raw);
        if (!urlMatch.matches()) {
            return ValidationResult.blocked("blocked", "仅支持公开 HTTPS 官方地址。");
        }
        String authorityRaw = urlMatch.group(1);
        if (authorityRaw == null || authorityRaw.contains("@") || authorityRaw.contains("[") || authorityRaw.contains("]")) {
            return ValidationResult.blocked("blocked", "来源地址不能包含账号凭据。");
        }
        int colon = authorityRaw.indexOf(':');
        if (colon >= 0 && authorityRaw.indexOf(':', colon + 1) >= 0) {
            return ValidationResult.blocked("blocked", "来源主机格式无效。");
        }
        String hostRaw = colon >= 0 ? authorityRaw.substring(0, colon) : authorityRaw;
        String port = colon >= 0 ? authorityRaw.substring(colon + 1) : "";
        if (hostRaw.isEmpty() || hostRaw.endsWith(".")) {
            return ValidationResult.blocked("blocked", "来源主机格式无效。");
        }
        if (colon >= 0) {
            int portNum = parsePort(port);
            if (portNum < 0) {
                return ValidationResult.blocked("invalid", "端口号无效。");
            }
            if (portNum != 443) {
                return ValidationResult.blocked("blocked", "仅允许标准 HTTPS 默认端口。");
            }
        }
        String hostname;
        try {
            hostname = IDN.toASCII(hostRaw, IDN.ALLOW_UNASSIGNED).toLowerCase(Locale.ROOT);
        } catch (IllegalArgumentException ex) {
            return ValidationResult.blocked("blocked", "来源主机格式无效。");
        }
        if (!isPublicDnsHost(hostname)) {
            return ValidationResult.blocked("blocked", "目标主机不属于公开 DNS 域名。");
        }
        return ValidationResult.ok(raw, hostname);
    }

    /**
     * 解析并校验后续导航或重定向目标。
     * 显式按 RFC 3986 处理 `?page=2` 仅查询串跳转，避免 `java.net.URI.resolve` 丢失文件名。
     */
    public static ValidationResult resolveNext(String currentValidatedUrl, String target, Set<String> redirectChain) {
        ValidationResult base = resolvePublicUrl(currentValidatedUrl);
        if (!base.allowed) {
            return ValidationResult.blocked("invalid-base", "当前页面来源地址无效。");
        }
        if (target == null || hasForbiddenChars(target)) {
            return ValidationResult.blocked("invalid-target", "目标链接格式无效，已阻止打开。");
        }
        Matcher schemeMatcher = SCHEME_PREFIX.matcher(target);
        if (schemeMatcher.matches()) {
            String scheme = schemeMatcher.group(1).toLowerCase(Locale.ROOT);
            if (!"https".equals(scheme)) {
                return ValidationResult.blocked("blocked", "该链接不是 https 官方地址，已阻止在应用内打开。");
            }
            return validateAndCheckLoop(target, redirectChain);
        }

        String resolved = resolveRelativeReference(base.url, target);
        if (resolved == null) {
            return ValidationResult.blocked("invalid-target", "目标链接解析失败，已阻止打开。");
        }
        return validateAndCheckLoop(resolved, redirectChain);
    }

    /** 归一化重定向环检测键：小写主机、去除默认 :443、空路径补 `/`。 */
    public static String canonicalLoopKey(String url) {
        if (url == null) return "";
        Matcher urlMatch = HTTPS_URL.matcher(url);
        if (!urlMatch.matches()) return url;
        String authorityRaw = urlMatch.group(1);
        String tail = urlMatch.group(2);
        int colon = authorityRaw.indexOf(':');
        String hostRaw = colon >= 0 ? authorityRaw.substring(0, colon) : authorityRaw;
        String portPart = (colon >= 0 && parsePort(authorityRaw.substring(colon + 1)) != 443)
                ? ":" + authorityRaw.substring(colon + 1)
                : "";
        String asciiHost;
        try {
            asciiHost = IDN.toASCII(hostRaw, IDN.ALLOW_UNASSIGNED).toLowerCase(Locale.ROOT);
        } catch (IllegalArgumentException ex) {
            asciiHost = hostRaw.toLowerCase(Locale.ROOT);
        }
        if (tail == null || tail.isEmpty()) {
            tail = "/";
        } else if (tail.startsWith("?") || tail.startsWith("#")) {
            tail = "/" + tail;
        }
        return "https://" + asciiHost + portPart + tail;
    }

    private static int parsePort(String port) {
        if (port.isEmpty()) return -1;
        int value = 0;
        for (int i = 0; i < port.length(); i++) {
            char ch = port.charAt(i);
            if (ch < '0' || ch > '9') return -1;
            value = Math.min(70000, value * 10 + (ch - '0'));
        }
        return (value >= 1 && value <= 65535) ? value : -1;
    }

    private static ValidationResult validateAndCheckLoop(String candidate, Set<String> redirectChain) {
        ValidationResult result = resolvePublicUrl(candidate);
        if (!result.allowed) {
            return result;
        }
        if (redirectChain != null) {
            String key = canonicalLoopKey(result.url);
            boolean seenBefore = false;
            for (String item : redirectChain) {
                if (key.equals(canonicalLoopKey(item))) {
                    seenBefore = true;
                    break;
                }
            }
            if (seenBefore || redirectChain.size() >= MAX_REDIRECT_HOPS) {
                return ValidationResult.blocked("redirect-loop", "页面重定向次数过多或存在循环，已停止加载。");
            }
        }
        return result;
    }

    private static String resolveRelativeReference(String baseUrl, String target) {
        if (target.startsWith("///")) {
            return null;
        }
        if (target.startsWith("//")) {
            return "https:" + target;
        }
        int schemeEnd = baseUrl.indexOf("://");
        if (schemeEnd < 0) return null;
        int afterScheme = schemeEnd + 3;
        int pathStart = indexOfAny(baseUrl, afterScheme, "/?#");
        String origin = pathStart < 0 ? baseUrl : baseUrl.substring(0, pathStart);
        String tail = pathStart < 0 ? "" : baseUrl.substring(pathStart);

        int fragIndex = tail.indexOf('#');
        String tailNoFrag = fragIndex < 0 ? tail : tail.substring(0, fragIndex);
        int queryIndex = tailNoFrag.indexOf('?');
        String basePath = queryIndex < 0 ? tailNoFrag : tailNoFrag.substring(0, queryIndex);
        if (basePath.isEmpty()) basePath = "/";

        if (target.startsWith("#")) {
            return origin + tailNoFrag + target;
        }
        if (target.startsWith("?")) {
            // RFC 3986 §5.2.2: 仅查询串引用保留 base 的完整路径（包括文件名 article.htm）
            return origin + basePath + target;
        }

        int tFrag = target.indexOf('#');
        String tNoFrag = tFrag < 0 ? target : target.substring(0, tFrag);
        String tFragPart = tFrag < 0 ? "" : target.substring(tFrag);
        int tQuery = tNoFrag.indexOf('?');
        String tPath = tQuery < 0 ? tNoFrag : tNoFrag.substring(0, tQuery);
        String tQueryPart = tQuery < 0 ? "" : tNoFrag.substring(tQuery);

        String mergedPath;
        if (tPath.startsWith("/")) {
            mergedPath = removeDotSegments(tPath);
        } else {
            int lastSlash = basePath.lastIndexOf('/');
            String dir = lastSlash < 0 ? "/" : basePath.substring(0, lastSlash + 1);
            mergedPath = removeDotSegments(dir + tPath);
        }
        return origin + mergedPath + tQueryPart + tFragPart;
    }

    private static String removeDotSegments(String path) {
        boolean trailingSlash = path.endsWith("/") || path.endsWith("/.") || path.endsWith("/..") || ".".equals(path) || "..".equals(path);
        String[] parts = path.split("/", -1);
        List<String> output = new ArrayList<>();
        for (String part : parts) {
            if (part.isEmpty() || ".".equals(part)) {
                continue;
            }
            if ("..".equals(part)) {
                if (!output.isEmpty()) {
                    output.remove(output.size() - 1);
                }
            } else {
                output.add(part);
            }
        }
        String joined = "/" + String.join("/", output);
        if (trailingSlash && !joined.endsWith("/")) {
            joined += "/";
        }
        return joined;
    }

    private static int indexOfAny(String value, int from, String chars) {
        for (int i = from; i < value.length(); i++) {
            if (chars.indexOf(value.charAt(i)) >= 0) return i;
        }
        return -1;
    }

    private static boolean hasForbiddenChars(String value) {
        if (value.isEmpty() || value.length() > 2000) return true;
        if (!value.equals(value.trim())) return true;
        for (int i = 0; i < value.length(); i++) {
            char ch = value.charAt(i);
            if (ch < 32 || ch == 127 || Character.isWhitespace(ch)) return true;
            if (ch == '\\' || ch == '<' || ch == '>' || ch == '"' || ch == '`') return true;
        }
        return !hasValidPercentEncoding(value);
    }

    private static boolean hasValidPercentEncoding(String value) {
        int i = 0;
        while (i < value.length()) {
            if (value.charAt(i) != '%') {
                i++;
                continue;
            }
            List<Byte> bytes = new ArrayList<>();
            while (i < value.length() && value.charAt(i) == '%') {
                if (i + 2 >= value.length()) return false;
                int hi = Character.digit(value.charAt(i + 1), 16);
                int lo = Character.digit(value.charAt(i + 2), 16);
                if (hi < 0 || lo < 0) return false;
                bytes.add((byte) ((hi << 4) | lo));
                i += 3;
            }
            byte[] arr = new byte[bytes.size()];
            for (int j = 0; j < bytes.size(); j++) arr[j] = bytes.get(j);
            try {
                StandardCharsets.UTF_8.newDecoder()
                        .onMalformedInput(CodingErrorAction.REPORT)
                        .onUnmappableCharacter(CodingErrorAction.REPORT)
                        .decode(ByteBuffer.wrap(arr));
            } catch (CharacterCodingException ex) {
                return false;
            }
        }
        return true;
    }

    private static boolean isPublicDnsHost(String hostname) {
        if (hostname.isEmpty() || hostname.length() > 253 || RESERVED_HOSTS.contains(hostname)) {
            return false;
        }
        if (hostname.startsWith("[") || IPV4_DOTTED.matcher(hostname).matches()) {
            return false;
        }
        for (Pattern pattern : LOOPBACK_AND_PRIVATE) {
            if (pattern.matcher(hostname).find()) return false;
        }
        String[] labels = hostname.split("\\.", -1);
        if (labels.length < 2) return false;
        boolean allNumeric = true;
        for (String label : labels) {
            if (!HOST_LABEL.matcher(label).matches()) return false;
            if (!NUMERIC_LABEL.matcher(label).matches()) allNumeric = false;
        }
        if (allNumeric) return false;
        String top = labels[labels.length - 1];
        if (top.length() < 2 || NUMERIC_LABEL.matcher(top).matches()) return false;
        for (String suffix : RESERVED_SUFFIXES) {
            if (hostname.endsWith(suffix) || hostname.equals(suffix.substring(1))) return false;
        }
        return true;
    }
}
