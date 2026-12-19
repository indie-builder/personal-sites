package cn.lovemyrmb.personalsite.ui.components

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import androidx.browser.customtabs.CustomTabsClient
import androidx.browser.customtabs.CustomTabsIntent
import androidx.core.net.toUri

private val ALLOWED_SCHEMES = setOf("http", "https")

/** 外链统一走 Chrome Custom Tabs；无 Custom Tabs 服务时回退系统浏览器。 */
fun openExternally(context: Context, url: String) {
    val uri = url.toUri()
    if (uri.scheme?.lowercase() !in ALLOWED_SCHEMES) return
    val intent = CustomTabsIntent.Builder()
        .setShowTitle(true)
        .build()
    intent.intent.`package` = CustomTabsClient.getPackageName(context, null)
    try {
        intent.launchUrl(context, uri)
    } catch (_: Exception) {
        // Custom Tabs 不可用（无浏览器等）时退回普通 VIEW intent。
        try {
            context.startActivity(Intent(Intent.ACTION_VIEW, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        } catch (_: ActivityNotFoundException) {
            // 无可处理 HTTP(S) 的应用时静默忽略，避免崩溃。
        }
    }
}
