package de.st0pfen.openroutermobile

import android.app.Activity
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin

@InvokeArg
class UpdateTileStateArgs {
  var snapshotJson: String = ""
}

/** Minimal Tauri mobile plugin registered from Rust as "orbit-shortcuts". */
@TauriPlugin
class ShortcutPlugin(private val activity: Activity) : Plugin(activity) {
  @Command
  fun getPendingShortcut(invoke: Invoke) {
    val res = JSObject()
    val target = OrbitShortcuts.pendingTarget(activity)
    if (target != null) res.put("target", target)
    invoke.resolve(res)
  }

  @Command
  fun clearShortcut(invoke: Invoke) {
    OrbitShortcuts.clearPending(activity)
    invoke.resolve()
  }

  @Command
  fun updateTileState(invoke: Invoke) {
    val args = invoke.parseArgs(UpdateTileStateArgs::class.java)
    OrbitShortcuts.saveTileSnapshot(activity, args.snapshotJson)
    OrbitTileService.refresh(activity)
    invoke.resolve()
  }
}
