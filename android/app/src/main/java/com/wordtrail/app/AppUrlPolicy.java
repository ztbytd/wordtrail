package com.wordtrail.app;

import java.net.URI;

final class AppUrlPolicy {
    static final String ORIGIN = "https://112.74.52.169";
    static final String START_URL = ORIGIN + "/wordtrail/";

    static boolean isAppUrl(String value) {
        try {
            URI uri = new URI(value);
            if (!"https".equalsIgnoreCase(uri.getScheme()) || !"112.74.52.169".equals(uri.getHost())
                    || uri.getUserInfo() != null || (uri.getPort() != -1 && uri.getPort() != 443)) return false;
            String path = uri.getPath();
            return path != null && (path.equals("/wordtrail") || path.startsWith("/wordtrail/"))
                    && path.equals(uri.normalize().getPath()) && !path.contains("\\")
                    && !path.contains("/../") && !path.endsWith("/..");
        } catch (Exception ignored) { return false; }
    }

    static boolean isExternalWebUrl(String value) {
        try {
            URI uri = new URI(value);
            return uri.getHost() != null && uri.getUserInfo() == null
                    && ("https".equalsIgnoreCase(uri.getScheme()) || "http".equalsIgnoreCase(uri.getScheme()));
        } catch (Exception ignored) { return false; }
    }
}
