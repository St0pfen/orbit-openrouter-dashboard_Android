package de.st0pfen.openroutermobile

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.webkit.WebView
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Channel
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.UUID

@InvokeArg
class SetEventHandlerArgs {
  lateinit var handler: Channel
}

// Receives ACTION_SEND intents, copies image streams into the app cache and
// persists the pending share until the webview pulls it with takePendingShare.
@TauriPlugin
class ShareTargetPlugin(private val activity: Activity) : Plugin(activity) {
  companion object {
    private const val PREFS = "orbit_share"
    private const val KEY_PENDING = "pending"
    private const val MAX_IMAGE_BYTES = 15L * 1024 * 1024
    private const val MAX_TEXT_CHARS = 100_000
  }

  private var channel: Channel? = null

  @Command
  fun setEventHandler(invoke: Invoke) {
    val args = invoke.parseArgs(SetEventHandlerArgs::class.java)
    channel = args.handler
    invoke.resolve()
  }

  override fun load(webView: WebView) {
    super.load(webView)
    // Cold start via share: persist only; the webview is not listening yet.
    captureIntent(activity.intent, notify = false)
  }

  override fun onNewIntent(intent: Intent) {
    captureIntent(intent, notify = true)
  }

  @Command
  fun takePendingShare(invoke: Invoke) {
    val ret = JSObject()
    val prefs = activity.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    val raw = prefs.getString(KEY_PENDING, null)
    prefs.edit().remove(KEY_PENDING).apply()
    val images = JSArray()
    var text = ""
    if (raw != null) {
      try {
        val obj = JSONObject(raw)
        text = obj.optString("text", "")
        val arr = obj.optJSONArray("images") ?: JSONArray()
        for (i in 0 until arr.length()) {
          val name = arr.optString(i, "")
          if (name.isNotEmpty()) images.put(name)
        }
      } catch (_: Exception) {
        text = ""
      }
    }
    ret.put("text", text)
    ret.put("images", images)
    invoke.resolve(ret)
  }

  private fun captureIntent(intent: Intent?, notify: Boolean) {
    if (intent == null || intent.action != Intent.ACTION_SEND) return
    val type = intent.type ?: ""
    val isText = type.startsWith("text/")
    val isImage = type.startsWith("image/")
    if (!isText && !isImage) return

    val text = if (isText) {
      intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()?.trim()?.take(MAX_TEXT_CHARS) ?: ""
    } else {
      ""
    }

    val images = mutableListOf<String>()
    if (isImage) {
      val uri = intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM)
      if (uri != null) {
        copyToCache(uri)?.let { images.add(it) }
      }
    }
    if (text.isEmpty() && images.isEmpty()) return

    val obj = JSONObject()
    obj.put("text", text)
    val arr = JSONArray()
    images.forEach { arr.put(it) }
    obj.put("images", arr)
    activity.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
      .edit()
      .putString(KEY_PENDING, obj.toString())
      .apply()

    if (notify) {
      val event = JSObject()
      event.put("pending", true)
      channel?.send(event)
    }
  }

  // Copies a content URI stream into cacheDir/shared and returns the file name.
  // Previous share files are removed so stale copies do not accumulate.
  private fun copyToCache(uri: Uri): String? {
    val dir = File(activity.cacheDir, "shared")
    if (!dir.exists() && !dir.mkdirs()) return null
    dir.listFiles()?.forEach { it.delete() }
    val name = "share-" + UUID.randomUUID().toString() + ".img"
    val dest = File(dir, name)
    return try {
      val input = activity.contentResolver.openInputStream(uri) ?: return null
      input.use { inp ->
        dest.outputStream().use { out ->
          val buf = ByteArray(64 * 1024)
          var total = 0L
          while (true) {
            val n = inp.read(buf)
            if (n < 0) break
            total += n
            if (total > MAX_IMAGE_BYTES) {
              dest.delete()
              return null
            }
            out.write(buf, 0, n)
          }
        }
      }
      if (dest.length() == 0L) {
        dest.delete()
        null
      } else {
        name
      }
    } catch (_: Exception) {
      dest.delete()
      null
    }
  }
}
