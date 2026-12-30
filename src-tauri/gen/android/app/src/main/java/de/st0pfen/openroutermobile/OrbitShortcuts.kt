package de.st0pfen.openroutermobile

import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import org.json.JSONObject

/**
 * SharedPreferences bridge between Android entry points (launcher shortcuts,
 * quick-settings tile) and the Tauri web UI. All values stay app-private.
 */
object OrbitShortcuts {
  const val ACTION = "de.st0pfen.openroutermobile.SHORTCUT"
  const val EXTRA_TARGET = "target"
  const val PREFS = "orbit_native"
  private const val KEY_PENDING = "pending_shortcut"
  private const val KEY_TILE_SNAPSHOT = "tile_snapshot"
  private val TARGETS = setOf("new_chat", "activity", "logs", "credits")

  private fun prefs(context: Context): SharedPreferences =
    context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  /** Persist a shortcut target from a launch or new intent; ignores unknown actions/targets. */
  fun capture(context: Context, intent: Intent?) {
    if (intent == null || intent.action != ACTION) return
    val target = intent.getStringExtra(EXTRA_TARGET) ?: return
    if (target !in TARGETS) return
    prefs(context).edit().putString(KEY_PENDING, target).apply()
  }

  fun pendingTarget(context: Context): String? =
    prefs(context).getString(KEY_PENDING, null)?.takeIf { it in TARGETS }

  fun clearPending(context: Context) {
    prefs(context).edit().remove(KEY_PENDING).apply()
  }

  fun saveTileSnapshot(context: Context, raw: String) {
    prefs(context).edit().putString(KEY_TILE_SNAPSHOT, raw).apply()
  }

  fun tileSnapshot(context: Context): JSONObject? {
    val raw = prefs(context).getString(KEY_TILE_SNAPSHOT, null) ?: return null
    return try {
      JSONObject(raw)
    } catch (_: Exception) {
      null
    }
  }
}
