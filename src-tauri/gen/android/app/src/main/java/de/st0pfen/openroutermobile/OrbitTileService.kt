package de.st0pfen.openroutermobile

import android.app.PendingIntent
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Build
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService
import java.util.Locale

/** Quick Settings tile: shows Orbit + today's spend from the last snapshot; tap opens the app. */
class OrbitTileService : TileService() {
  override fun onStartListening() {
    super.onStartListening()
    val tile = qsTile ?: return
    tile.label = getString(R.string.tile_label)
    val snapshot = OrbitShortcuts.tileSnapshot(this)
    val today = snapshot?.optDouble("today", Double.NaN) ?: Double.NaN
    val subtitle = if (today.isFinite()) {
      "Today " + String.format(Locale.US, "\$%.2f", today)
    } else {
      "Today —"
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      tile.subtitle = subtitle
    }
    tile.state = Tile.STATE_ACTIVE
    tile.updateTile()
  }

  override fun onClick() {
    super.onClick()
    val intent = Intent(this, MainActivity::class.java).apply {
      action = Intent.ACTION_MAIN
      addCategory(Intent.CATEGORY_LAUNCHER)
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
      val pending = PendingIntent.getActivity(
        this,
        0,
        intent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      )
      startActivityAndCollapse(pending)
    } else {
      @Suppress("DEPRECATION")
      startActivityAndCollapse(intent)
    }
  }

  companion object {
    /** Ask the system to rebind the tile so onStartListening picks up a fresh snapshot. */
    fun refresh(context: Context) {
      try {
        TileService.requestListeningState(context, ComponentName(context, OrbitTileService::class.java))
      } catch (_: Throwable) {
      }
    }
  }
}
