package com.wordtrail.app;

import org.junit.Test;
import static org.junit.Assert.*;

public class AppUrlPolicyTest {
    @Test public void allowsOnlyTheExactAppOriginAndPath() {
        for (String url : new String[]{AppUrlPolicy.START_URL, AppUrlPolicy.ORIGIN + "/wordtrail",
                AppUrlPolicy.ORIGIN + ":443/wordtrail/?x=1#reset=token"}) assertTrue(url, AppUrlPolicy.isAppUrl(url));
        for (String url : new String[]{"http://112.74.52.169/wordtrail/", "https://112.74.52.169:444/wordtrail/",
                "https://112.74.52.169.evil.example/wordtrail/", "https://evil.example/wordtrail/",
                "https://user@112.74.52.169/wordtrail/", AppUrlPolicy.ORIGIN + "/quiz/",
                AppUrlPolicy.ORIGIN + "/wordtrailer/", AppUrlPolicy.ORIGIN + "/wordtrail/../quiz/",
                AppUrlPolicy.ORIGIN + "/wordtrail/%2e%2e/quiz/", "file:///wordtrail/",
                "javascript:alert(1)", "intent://app", "data:text/html,test", "not a url"}) {
            assertFalse(url, AppUrlPolicy.isAppUrl(url));
        }
    }
    @Test public void externalNavigationCannotOpenLocalOrIntentSchemes() {
        assertTrue(AppUrlPolicy.isExternalWebUrl("https://github.com/ztbytd/wordtrail"));
        for (String url : new String[]{"intent://app", "javascript:alert(1)", "file:///sdcard/private", "content://x", "https://user:pass@example.com"}) {
            assertFalse(url, AppUrlPolicy.isExternalWebUrl(url));
        }
    }
}
